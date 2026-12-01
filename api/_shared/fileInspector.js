import { wrapUntrustedAttachmentText } from './aiPrompts.js';

/**
 * 5-Stage Hardened Attachment Inspector (OWASP A05:2025 / ASVS V5.2)
 * - Sanitizes filenames (removes null bytes, path separators, control chars, Unicode RTL overrides)
 * - Enforces strict allow-list of MIME types & byte size limits
 * - Verifies Magic Bytes on decoded binary payloads (never trusts client MIME)
 * - Rejects polyglot HTML/SVG/XML disguised as images
 * - Rejects image decompression bombs (> 10,000 x 10,000 pixels)
 */

export const ALLOWED_ATTACHMENT_MIMES = new Set([
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif',
    'application/pdf',
    'text/plain',
    'text/markdown',
    'text/csv',
    'application/json',
]);

export const MAX_ATTACHMENTS = 4;
export const MAX_TOTAL_ATTACHMENT_BYTES = 6 * 1024 * 1024;
export const MAX_TEXT_ATTACHMENT_CHARS = 40_000;
const MAX_IMAGE_DIMENSION = 10_000;

export function sanitizeAttachmentFilename(rawName) {
    const base = typeof rawName === 'string' ? rawName : 'attachment';
    const cleaned = base
        .normalize('NFC')
        // Remove null bytes, control chars, Unicode Bidi / RTL override (U+202E etc.)
        .replace(/[\x00-\x1F\x7F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
        // Strip path separators & traversal dots
        .replace(/[/\\]/g, '_')
        .replace(/\.\.+/g, '.')
        .replace(/["<>|`$]/g, '')
        .trim()
        .slice(0, 120);
    return cleaned || 'attachment';
}

export function verifyMagicBytes(mimeType, buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 4) return false;

    switch (mimeType) {
        case 'image/png':
            return (
                buf.length >= 8 &&
                buf[0] === 0x89 &&
                buf[1] === 0x50 &&
                buf[2] === 0x4e &&
                buf[3] === 0x47 &&
                buf[4] === 0x0d &&
                buf[5] === 0x0a &&
                buf[6] === 0x1a &&
                buf[7] === 0x0a
            );
        case 'image/jpeg':
            return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
        case 'image/gif': {
            const sig = buf.subarray(0, 6).toString('ascii');
            return sig === 'GIF87a' || sig === 'GIF89a';
        }
        case 'image/webp':
            return (
                buf.length >= 12 &&
                buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
                buf.subarray(8, 12).toString('ascii') === 'WEBP'
            );
        case 'application/pdf':
            return buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
        default:
            return false;
    }
}

function hasDangerousPolyglotPrefix(buf) {
    const head = buf.subarray(0, 256).toString('utf8').toLowerCase();
    return (
        head.includes('<svg') ||
        head.includes('<script') ||
        head.includes('<!doctype html') ||
        head.includes('<html')
    );
}

function checkImageDimensionsSafe(mimeType, buf) {
    try {
        if (mimeType === 'image/png' && buf.length >= 24) {
            const width = buf.readUInt32BE(16);
            const height = buf.readUInt32BE(20);
            return width > 0 && height > 0 && width <= MAX_IMAGE_DIMENSION && height <= MAX_IMAGE_DIMENSION;
        }
        if (mimeType === 'image/gif' && buf.length >= 10) {
            const width = buf.readUInt16LE(6);
            const height = buf.readUInt16LE(8);
            return width > 0 && height > 0 && width <= MAX_IMAGE_DIMENSION && height <= MAX_IMAGE_DIMENSION;
        }
        if (mimeType === 'image/jpeg' && buf.length >= 4) {
            let offset = 2;
            while (offset + 9 < buf.length) {
                if (buf[offset] !== 0xff) break;
                const marker = buf[offset + 1];
                const segmentLen = buf.readUInt16BE(offset + 2);
                if (segmentLen < 2) break;
                // SOF0..SOF3 markers contain image dimensions
                if (marker >= 0xc0 && marker <= 0xc3 && offset + 9 <= buf.length) {
                    const height = buf.readUInt16BE(offset + 5);
                    const width = buf.readUInt16BE(offset + 7);
                    return width > 0 && height > 0 && width <= MAX_IMAGE_DIMENSION && height <= MAX_IMAGE_DIMENSION;
                }
                offset += 2 + segmentLen;
            }
            return true;
        }
        return true;
    } catch {
        return false;
    }
}

export function inspectAndParseAttachments(rawAttachments) {
    if (!Array.isArray(rawAttachments) || rawAttachments.length === 0) {
        return { ok: true, parts: [] };
    }

    if (rawAttachments.length > MAX_ATTACHMENTS) {
        return { ok: false, code: 'TOO_MANY_ATTACHMENTS', error: `حداکثر ${MAX_ATTACHMENTS} فایل در هر پیام مجاز است.` };
    }

    const parts = [];
    let totalDecodedBytes = 0;

    for (const item of rawAttachments) {
        if (!item || typeof item !== 'object') {
            return { ok: false, code: 'INVALID_ATTACHMENT', error: 'فرمت یکی از فایل‌های پیوست نامعتبر است.' };
        }

        const mimeType = typeof item.mimeType === 'string' ? item.mimeType.trim().toLowerCase() : '';
        const safeName = sanitizeAttachmentFilename(item.name);

        if (!ALLOWED_ATTACHMENT_MIMES.has(mimeType)) {
            return {
                ok: false,
                code: 'UNSUPPORTED_MEDIA_TYPE',
                error: `فرمت فایل «${safeName}» پشتیبانی نمی‌شود. (فقط PNG، JPEG، WebP، GIF، PDF و متن ساده مجاز است)`,
            };
        }

        if ((typeof item.textContent === 'string' && mimeType.startsWith('text/')) || mimeType === 'application/json') {
            const normalizedText = item.textContent.normalize('NFC').replace(/\0/g, '');
            const clipped = normalizedText.slice(0, MAX_TEXT_ATTACHMENT_CHARS);
            totalDecodedBytes += Buffer.byteLength(clipped, 'utf8');
            if (totalDecodedBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
                return {
                    ok: false,
                    code: 'ATTACHMENT_TOO_LARGE',
                    error: 'مجموع حجم فایل‌های پیوست از سقف مجاز ۶ مگابایت بیشتر است.',
                };
            }
            parts.push({
                text: wrapUntrustedAttachmentText(safeName, clipped),
            });
        } else if (typeof item.base64Data === 'string' && item.base64Data.length > 0) {
            const cleanBase64 = (
                item.base64Data.includes(',') ? item.base64Data.split(',').slice(1).join(',') : item.base64Data
            ).replace(/\s+/g, '');

            if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleanBase64)) {
                return {
                    ok: false,
                    code: 'INVALID_BASE64',
                    error: `کدگذاری فایل «${safeName}» نامعتبر است.`,
                };
            }

            const estimatedBytes = Math.ceil((cleanBase64.length * 3) / 4);
            totalDecodedBytes += estimatedBytes;
            if (totalDecodedBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
                return {
                    ok: false,
                    code: 'ATTACHMENT_TOO_LARGE',
                    error: 'مجموع حجم فایل‌های پیوست از سقف مجاز ۶ مگابایت بیشتر است.',
                };
            }

            // Decode head (up to 64KB) for Magic Bytes, polyglot & dimension verification
            const headerSliceB64 = cleanBase64.slice(0, 88_000);
            const padNeeded = (4 - (headerSliceB64.length % 4)) % 4;
            const headBuf = Buffer.from(headerSliceB64 + '='.repeat(padNeeded), 'base64');

            if (!verifyMagicBytes(mimeType, headBuf)) {
                return {
                    ok: false,
                    code: 'MAGIC_BYTES_MISMATCH',
                    error: `محتوای واقعی فایل «${safeName}» با فرمت اعلام‌شده مطابقت ندارد و مسدود شد.`,
                };
            }

            if (hasDangerousPolyglotPrefix(headBuf)) {
                return {
                    ok: false,
                    code: 'POLYGLOT_BLOCKED',
                    error: `فایل «${safeName}» حاوی ساختار مشکوک است و پذیرفته نشد.`,
                };
            }

            if (mimeType.startsWith('image/') && !checkImageDimensionsSafe(mimeType, headBuf)) {
                return {
                    ok: false,
                    code: 'IMAGE_DIMENSION_EXCEEDED',
                    error: `ابعاد تصویر «${safeName}» بیش از سقف مجاز (${MAX_IMAGE_DIMENSION}px) است.`,
                };
            }

            parts.push({
                inlineData: {
                    mimeType,
                    data: cleanBase64,
                },
            });
        } else {
            return { ok: false, code: 'UNREADABLE_ATTACHMENT', error: `محتوای فایل «${safeName}» قابل خواندن نیست.` };
        }
    }

    return { ok: true, parts };
}

export const MAX_AUDIO_BYTES = 6 * 1024 * 1024;
export const ALLOWED_AUDIO_MIMES = new Set([
    'audio/webm',
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'audio/x-wav',
    'audio/ogg',
    'audio/mp4',
    'audio/m4a',
    'audio/x-m4a',
]);

export function normalizeAudioMimeType(rawMime) {
    const base = typeof rawMime === 'string' ? rawMime.split(';')[0].trim().toLowerCase() : '';
    if (base === 'audio/x-wav') return 'audio/wav';
    if (base === 'audio/mp3') return 'audio/mpeg';
    if (base === 'audio/m4a' || base === 'audio/x-m4a') return 'audio/mp4';
    return base;
}

export function verifyAudioMagicBytes(canonicalMime, buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 4) return false;

    switch (canonicalMime) {
        case 'audio/webm':
            return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
        case 'audio/wav':
            return (
                buf.length >= 12 &&
                buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
                buf.subarray(8, 12).toString('ascii') === 'WAVE'
            );
        case 'audio/ogg':
            return buf.subarray(0, 4).toString('ascii') === 'OggS';
        case 'audio/mp4':
            return buf.length >= 8 && buf.subarray(4, 8).toString('ascii') === 'ftyp';
        case 'audio/mpeg': {
            const isId3 = buf.subarray(0, 3).toString('ascii') === 'ID3';
            const isMpegFrameSync = buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0;
            return isId3 || isMpegFrameSync;
        }
        default:
            return false;
    }
}

export function inspectAudioPayload(rawAudio) {
    if (!rawAudio || typeof rawAudio !== 'object') {
        return { ok: false, code: 'INVALID_AUDIO', error: 'داده صوتی نامعتبر است.' };
    }

    const safeName = sanitizeAttachmentFilename(rawAudio.name || 'voice.webm');
    const rawMime = typeof rawAudio.mimeType === 'string' ? rawAudio.mimeType.split(';')[0].trim().toLowerCase() : '';
    if (!ALLOWED_AUDIO_MIMES.has(rawMime)) {
        return {
            ok: false,
            code: 'UNSUPPORTED_AUDIO_TYPE',
            error: `فرمت صوتی فایل «${safeName}» پشتیبانی نمی‌شود. (فرمت‌های مجاز: MP3, WAV, OGG, M4A, WebM)`,
        };
    }

    const canonicalMime = normalizeAudioMimeType(rawMime);
    if (typeof rawAudio.base64Data !== 'string' || rawAudio.base64Data.trim().length === 0) {
        return { ok: false, code: 'UNREADABLE_AUDIO', error: 'محتوای فایل صوتی خالی یا ناخوانا است.' };
    }

    const cleanBase64 = (
        rawAudio.base64Data.includes(',') ? rawAudio.base64Data.split(',').slice(1).join(',') : rawAudio.base64Data
    ).replace(/\s+/g, '');

    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleanBase64)) {
        return {
            ok: false,
            code: 'INVALID_BASE64',
            error: `کدگذاری فایل صوتی «${safeName}» نامعتبر است.`,
        };
    }

    const estimatedBytes = Math.ceil((cleanBase64.length * 3) / 4);
    if (estimatedBytes > MAX_AUDIO_BYTES) {
        return {
            ok: false,
            code: 'AUDIO_TOO_LARGE',
            error: 'حجم فایل صوتی نباید بیشتر از ۶ مگابایت باشد.',
        };
    }

    const headerSliceB64 = cleanBase64.slice(0, 88_000);
    const padNeeded = (4 - (headerSliceB64.length % 4)) % 4;
    const headBuf = Buffer.from(headerSliceB64 + '='.repeat(padNeeded), 'base64');

    if (hasDangerousPolyglotPrefix(headBuf)) {
        return {
            ok: false,
            code: 'POLYGLOT_BLOCKED',
            error: `فایل صوتی «${safeName}» حاوی ساختار مشکوک است و مسدود شد.`,
        };
    }

    if (!verifyAudioMagicBytes(canonicalMime, headBuf)) {
        return {
            ok: false,
            code: 'MAGIC_BYTES_MISMATCH',
            error: `محتوای واقعی فایل صوتی «${safeName}» با فرمت اعلام‌شده مطابقت ندارد و مسدود شد.`,
        };
    }

    const geminiMime = canonicalMime === 'audio/mpeg' ? 'audio/mp3' : canonicalMime;
    return {
        ok: true,
        safeName,
        canonicalMime,
        estimatedBytes,
        part: {
            inlineData: {
                mimeType: geminiMime,
                data: cleanBase64,
            },
        },
    };
}

