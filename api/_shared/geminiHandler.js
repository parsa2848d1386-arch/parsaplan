import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';

export const ALLOWED_MODELS = new Set([
    'gemini-3.8-flash',
    'gemini-3.5-flash-lite',
    'gemini-4-hydrogen',
    'gemini-3.1-flash-lite',
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
]);

export const DEFAULT_FREE_MODEL = 'gemini-3.8-flash';
export const FALLBACK_FREE_MODEL = 'gemini-3.5-flash-lite';
const AI_STUDIO_PRIMARY = 'gemini-4-hydrogen';
const AI_STUDIO_LITE = 'gemini-3.1-flash-lite';
const LIVE_FREE_FALLBACK_PRIMARY = 'gemini-2.5-flash';
const LIVE_FREE_FALLBACK_SECONDARY = 'gemini-2.5-flash-lite';

const ALLOWED_ATTACHMENT_MIMES = new Set([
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

const MAX_ATTACHMENTS = 4;
const MAX_TOTAL_ATTACHMENT_BYTES = 6 * 1024 * 1024;
const MAX_TEXT_ATTACHMENT_CHARS = 60_000;

const geminiGenerateRequestSchema = z.object({
    prompt: z
        .string({ error: 'متن درخواست الزامی است.' })
        .trim()
        .min(1, { error: 'متن درخواست الزامی است.' })
        .max(40_000, { error: 'طول متن ارسالی بیش از حد مجاز است.' }),
    model: z.string().max(80).optional(),
    systemInstruction: z.string().max(16_000).optional(),
    responseMimeType: z.string().max(80).optional(),
});

const geminiAttachmentSchema = z.object({
    name: z.string().max(120).optional(),
    mimeType: z.string().max(120).optional(),
    base64Data: z.string().optional(),
    textContent: z.string().optional(),
});

const geminiChatRequestSchema = z.object({
    message: z
        .string()
        .max(30_000, { error: 'طول پیام ارسالی بیش از حد مجاز است.' })
        .optional()
        .default(''),
    history: z.array(z.unknown()).max(60).optional(),
    systemInstruction: z.string().max(16_000).optional(),
    model: z.string().max(80).optional(),
    attachments: z.array(geminiAttachmentSchema).max(4, { error: 'حداکثر ۴ فایل در هر پیام مجاز است.' }).optional(),
});

const rateLimitBuckets = new Map();
const MINUTE_WINDOW_MS = 60 * 1000;
const HOUR_WINDOW_MS = 60 * 60 * 1000;
const MAX_REQ_PER_MINUTE = 15;
const MAX_REQ_PER_HOUR = 120;

export function sendJson(res, statusCode, payload) {
    if (res && typeof res.status === 'function' && typeof res.json === 'function') {
        res.status(statusCode).json(payload);
        return;
    }
    res.statusCode = statusCode;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(payload));
}

export async function readRequestBody(req) {
    if (req?.body && typeof req.body === 'object' && !Array.isArray(req.body) && !Buffer.isBuffer(req.body)) {
        return req.body;
    }
    if (Buffer.isBuffer(req?.body)) {
        const rawBuf = req.body.toString('utf8').trim();
        if (!rawBuf) return {};
        try {
            return JSON.parse(rawBuf);
        } catch {
            return {};
        }
    }
    if (typeof req?.body === 'string' && req.body.trim()) {
        try {
            return JSON.parse(req.body);
        } catch {
            return {};
        }
    }
    const chunks = [];
    if (req && Symbol.asyncIterator in req) {
        for await (const chunk of req) {
            chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
        }
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) return {};
    try {
        return JSON.parse(raw);
    } catch {
        return {};
    }
}

export function checkAiRateLimit(req) {
    const forwarded = req?.headers?.['x-forwarded-for'];
    const ipRaw = Array.isArray(forwarded)
        ? forwarded[0]
        : typeof forwarded === 'string'
          ? forwarded.split(',')[0]
          : req?.ip || req?.socket?.remoteAddress || 'unknown';
    const key = (ipRaw || 'unknown').trim() || 'unknown';
    const now = Date.now();

    const timestamps = (rateLimitBuckets.get(key) || []).filter((ts) => now - ts < HOUR_WINDOW_MS);
    const lastMinuteCount = timestamps.filter((ts) => now - ts < MINUTE_WINDOW_MS).length;

    if (lastMinuteCount >= MAX_REQ_PER_MINUTE) {
        const oldestMinute = timestamps.find((ts) => now - ts < MINUTE_WINDOW_MS) || now;
        const retryAfterSec = Math.max(1, Math.ceil((MINUTE_WINDOW_MS - (now - oldestMinute)) / 1000));
        rateLimitBuckets.set(key, timestamps);
        return {
            allowed: false,
            code: 'RATE_LIMITED',
            retryAfterSec,
            message: `تعداد درخواست‌های شما در این دقیقه زیاد بود. لطفاً ${retryAfterSec} ثانیه دیگر تلاش کنید.`,
        };
    }

    if (timestamps.length >= MAX_REQ_PER_HOUR) {
        const oldestHour = timestamps[0] || now;
        const retryAfterSec = Math.max(1, Math.ceil((HOUR_WINDOW_MS - (now - oldestHour)) / 1000));
        rateLimitBuckets.set(key, timestamps);
        return {
            allowed: false,
            code: 'RATE_LIMITED_HOURLY',
            retryAfterSec,
            message: 'سقف استفاده ساعتی پر شده است. لطفاً کمی بعد دوباره تلاش کنید.',
        };
    }

    timestamps.push(now);
    rateLimitBuckets.set(key, timestamps);

    if (rateLimitBuckets.size > 1000) {
        for (const [k, list] of rateLimitBuckets.entries()) {
            if (list.length === 0 || now - list[list.length - 1] >= HOUR_WINDOW_MS) {
                rateLimitBuckets.delete(k);
            }
        }
    }

    return { allowed: true };
}

export function resolveModel(requested) {
    if (requested && ALLOWED_MODELS.has(requested)) {
        return requested;
    }
    if (requested === 'gemini-1.5-flash' || requested === 'gemini-2.0-flash-lite') {
        return FALLBACK_FREE_MODEL;
    }
    return DEFAULT_FREE_MODEL;
}

function sanitizeApiKey(raw) {
    if (typeof raw !== 'string') return '';
    const cleaned = raw.trim().replace(/^["']+|["']+$/g, '');
    if (!cleaned || cleaned === 'undefined' || cleaned === 'null') return '';
    return cleaned;
}

export function getAiClient(req) {
    const headerKeyRaw = req?.headers?.['x-gemini-api-key'];
    const headerKey = sanitizeApiKey(Array.isArray(headerKeyRaw) ? headerKeyRaw[0] : headerKeyRaw || '');
    const envKey = sanitizeApiKey(process.env.GEMINI_API_KEY || '');
    const apiKey = headerKey || envKey;
    if (!apiKey) {
        throw new Error('MISSING_GEMINI_API_KEY');
    }
    return new GoogleGenAI({
        apiKey,
        httpOptions: {
            headers: {
                'User-Agent': 'aistudio-build',
            },
        },
    });
}

function isModelUnavailableError(err) {
    const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
    const status =
        typeof err === 'object' && err !== null && 'status' in err && typeof err.status === 'number' ? err.status : 0;
    return (
        status === 404 ||
        msg.includes('not found') ||
        msg.includes('not supported') ||
        msg.includes('does not exist') ||
        msg.includes('invalid model') ||
        msg.includes('unknown model') ||
        (status === 400 && msg.includes('model'))
    );
}

async function withFreeTierFallback(requestedModel, executor) {
    const isLite =
        requestedModel === FALLBACK_FREE_MODEL ||
        requestedModel === AI_STUDIO_LITE ||
        requestedModel === LIVE_FREE_FALLBACK_SECONDARY;

    const ordered = isLite
        ? [
              requestedModel,
              AI_STUDIO_LITE,
              LIVE_FREE_FALLBACK_SECONDARY,
              AI_STUDIO_PRIMARY,
              LIVE_FREE_FALLBACK_PRIMARY,
              FALLBACK_FREE_MODEL,
              DEFAULT_FREE_MODEL,
          ]
        : [
              requestedModel,
              AI_STUDIO_PRIMARY,
              LIVE_FREE_FALLBACK_PRIMARY,
              FALLBACK_FREE_MODEL,
              AI_STUDIO_LITE,
              LIVE_FREE_FALLBACK_SECONDARY,
              DEFAULT_FREE_MODEL,
          ];

    const candidates = Array.from(new Set(ordered));
    let lastError;
    for (let i = 0; i < candidates.length; i++) {
        try {
            return await executor(candidates[i]);
        } catch (err) {
            lastError = err;
            if (!isModelUnavailableError(err) || i === candidates.length - 1) {
                throw err;
            }
        }
    }
    throw lastError;
}

export function handleGeminiError(res, err) {
    const rawMessage = err instanceof Error ? err.message : String(err || 'Gemini API error');
    const lower = rawMessage.toLowerCase();

    if (rawMessage === 'MISSING_GEMINI_API_KEY') {
        sendJson(res, 503, {
            error: 'کلید سرور هوش مصنوعی تنظیم نشده است. لطفاً کلید اختصاصی جمینای خود را در بخش «تنظیمات ← تنظیمات پیشرفته» وارد کنید یا متغیر GEMINI_API_KEY را روی سرور تنظیم نمایید.',
            code: 'MISSING_GEMINI_API_KEY',
        });
        return;
    }

    const status =
        typeof err === 'object' && err !== null && 'status' in err && typeof err.status === 'number' ? err.status : 500;

    if (lower.includes('api_key_invalid') || lower.includes('api key not valid') || lower.includes('invalid api key')) {
        sendJson(res, 400, {
            error: 'کلید API جمینای نامعتبر است. لطفاً در بخش «تنظیمات ← تنظیمات پیشرفته» کلید معتبر Google AI Studio را وارد و ذخیره کنید.',
            code: 'INVALID_API_KEY',
        });
        return;
    }

    if (status === 403 || lower.includes('permission_denied')) {
        sendJson(res, 403, {
            error: 'دسترسی این کلید API به سرویس جمینای مجاز نیست. لطفاً وضعیت کلید خود را در Google AI Studio بررسی کنید.',
            code: 'PERMISSION_DENIED',
        });
        return;
    }

    if (status === 429 || lower.includes('resource_exhausted') || lower.includes('quota')) {
        sendJson(res, 429, {
            error: 'سقف استفاده رایگان (Quota) یا محدودیت تعداد درخواست جمینای پر شده است. لطفاً کمی بعد دوباره تلاش کنید.',
            code: 'QUOTA_EXCEEDED',
        });
        return;
    }

    if (lower.includes('location is not supported') || lower.includes('failed_precondition')) {
        sendJson(res, 400, {
            error: 'دسترسی به API جمینای از موقعیت جغرافیایی یا آی‌پی فعلی سرور محدود شده است.',
            code: 'LOCATION_NOT_SUPPORTED',
        });
        return;
    }

    sendJson(res, status >= 400 && status < 600 ? status : 500, {
        error: rawMessage || 'خطای غیرمنتظره در ارتباط با سرویس هوش مصنوعی رخ داد.',
    });
}

export function parseAttachmentsToParts(rawAttachments) {
    if (!Array.isArray(rawAttachments) || rawAttachments.length === 0) {
        return { ok: true, parts: [] };
    }

    if (rawAttachments.length > MAX_ATTACHMENTS) {
        return { ok: false, error: `حداکثر ${MAX_ATTACHMENTS} فایل در هر پیام مجاز است.` };
    }

    const parts = [];
    let totalDecodedBytes = 0;

    for (const item of rawAttachments) {
        if (!item || typeof item !== 'object') {
            return { ok: false, error: 'فرمت یکی از فایل‌های پیوست نامعتبر است.' };
        }

        const mimeType = typeof item.mimeType === 'string' ? item.mimeType.trim().toLowerCase() : '';
        const safeName = typeof item.name === 'string' ? item.name.slice(0, 120) : 'attachment';

        if (!ALLOWED_ATTACHMENT_MIMES.has(mimeType)) {
            return {
                ok: false,
                error: `فرمت فایل «${safeName}» پشتیبانی نمی‌شود. (فقط تصویر، PDF و فایل متنی مجاز است)`,
            };
        }

        if ((typeof item.textContent === 'string' && mimeType.startsWith('text/')) || mimeType === 'application/json') {
            const clipped = (item.textContent || '').slice(0, MAX_TEXT_ATTACHMENT_CHARS);
            totalDecodedBytes += Buffer.byteLength(clipped, 'utf8');
            if (totalDecodedBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
                return { ok: false, error: 'مجموع حجم فایل‌های پیوست از سقف مجاز ۶ مگابایت بیشتر است.' };
            }
            parts.push({
                text: `[فایل پیوست: ${safeName}]\n${clipped}`,
            });
        } else if (typeof item.base64Data === 'string' && item.base64Data.length > 0) {
            const cleanBase64 = item.base64Data.includes(',') ? item.base64Data.split(',')[1] : item.base64Data;
            const estimatedBytes = Math.ceil((cleanBase64.length * 3) / 4);
            totalDecodedBytes += estimatedBytes;
            if (totalDecodedBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
                return { ok: false, error: 'مجموع حجم فایل‌های پیوست از سقف مجاز ۶ مگابایت بیشتر است.' };
            }
            parts.push({
                inlineData: {
                    mimeType,
                    data: cleanBase64,
                },
            });
        } else {
            return { ok: false, error: `محتوای فایل «${safeName}» قابل خواندن نیست.` };
        }
    }

    return { ok: true, parts };
}

export async function handleGeminiGenerate(req, res) {
    if (req?.method && req.method !== 'POST') {
        sendJson(res, 405, { error: 'Method Not Allowed' });
        return;
    }

    const rate = checkAiRateLimit(req);
    if (!rate.allowed) {
        sendJson(res, 429, {
            error: rate.message,
            code: rate.code,
            retryAfterSec: rate.retryAfterSec,
        });
        return;
    }

    try {
        const body = await readRequestBody(req);
        const parsedBody = geminiGenerateRequestSchema.safeParse(body);
        if (!parsedBody.success) {
            sendJson(res, 400, { error: parsedBody.error.issues[0]?.message || 'درخواست نامعتبر است.' });
            return;
        }
        const { prompt, model, systemInstruction, responseMimeType } = parsedBody.data;
        const ai = getAiClient(req);
        const config = {};
        if (systemInstruction && systemInstruction.trim()) {
            config.systemInstruction = systemInstruction;
        }
        if (responseMimeType && responseMimeType.trim()) {
            config.responseMimeType = responseMimeType;
        }

        const primaryModel = resolveModel(model);
        const response = await withFreeTierFallback(primaryModel, (activeModel) =>
            ai.models.generateContent({
                model: activeModel,
                contents: prompt,
                ...(Object.keys(config).length > 0 ? { config } : {}),
            })
        );

        sendJson(res, 200, { text: response.text ?? '' });
    } catch (err) {
        handleGeminiError(res, err);
    }
}

export async function handleGeminiChat(req, res) {
    if (req?.method && req.method !== 'POST') {
        sendJson(res, 405, { error: 'Method Not Allowed' });
        return;
    }

    const rate = checkAiRateLimit(req);
    if (!rate.allowed) {
        sendJson(res, 429, {
            error: rate.message,
            code: rate.code,
            retryAfterSec: rate.retryAfterSec,
        });
        return;
    }

    try {
        const body = await readRequestBody(req);
        const parsedBody = geminiChatRequestSchema.safeParse(body);
        if (!parsedBody.success) {
            sendJson(res, 400, { error: parsedBody.error.issues[0]?.message || 'درخواست چت نامعتبر است.' });
            return;
        }
        const { message, history, systemInstruction, model, attachments } = parsedBody.data;
        const messageText = message.trim();

        const parsedAttachments = parseAttachmentsToParts(attachments);
        if (parsedAttachments.ok === false) {
            sendJson(res, 400, { error: parsedAttachments.error });
            return;
        }

        if (!messageText && parsedAttachments.parts.length === 0) {
            sendJson(res, 400, { error: 'پیام یا حداقل یک فایل پیوست الزامی است.' });
            return;
        }

        const ai = getAiClient(req);
        const formattedHistory = Array.isArray(history)
            ? history
                  .filter(
                      (item) =>
                          Boolean(item) &&
                          typeof item === 'object' &&
                          (item.role === 'user' || item.role === 'model') &&
                          typeof item.text === 'string' &&
                          item.text.trim().length > 0
                  )
                  .slice(-20)
                  .map((item) => ({
                      role: item.role,
                      parts: [{ text: item.text }],
                  }))
            : [];

        const messageParts = [...parsedAttachments.parts];
        if (messageText) {
            messageParts.push({ text: messageText });
        } else {
            messageParts.push({ text: 'لطفاً فایل پیوست‌شده را تحلیل کن و راهنمایی یا برنامه پیشنهادی بده.' });
        }

        const primaryModel = resolveModel(model);
        const response = await withFreeTierFallback(primaryModel, (activeModel) => {
            const chat = ai.chats.create({
                model: activeModel,
                config:
                    systemInstruction && systemInstruction.trim()
                        ? { systemInstruction }
                        : undefined,
                ...(formattedHistory.length > 0 ? { history: formattedHistory } : {}),
            });
            return chat.sendMessage({
                message: messageParts,
            });
        });

        sendJson(res, 200, { text: response.text ?? '' });
    } catch (err) {
        handleGeminiError(res, err);
    }
}
