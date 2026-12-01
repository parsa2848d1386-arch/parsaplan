import { formatToPersianDigits } from '../../utils';

export const MAX_VOICE_AUDIO_BYTES = 6 * 1024 * 1024;
export const VOICE_AUDIO_ACCEPT_LIST = 'audio/mpeg,audio/mp3,audio/wav,audio/ogg,audio/mp4,audio/m4a,audio/webm,.mp3,.wav,.ogg,.m4a,.webm';

export const ALLOWED_CLIENT_AUDIO_MIMES = new Set([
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

export function inferAudioMimeType(file: { name?: string; type?: string }): string {
    const rawType = typeof file.type === 'string' ? file.type.split(';')[0].trim().toLowerCase() : '';
    if (rawType && ALLOWED_CLIENT_AUDIO_MIMES.has(rawType)) {
        return rawType;
    }
    const name = (file.name || '').toLowerCase();
    if (name.endsWith('.mp3')) return 'audio/mpeg';
    if (name.endsWith('.wav')) return 'audio/wav';
    if (name.endsWith('.ogg')) return 'audio/ogg';
    if (name.endsWith('.m4a')) return 'audio/mp4';
    if (name.endsWith('.webm')) return 'audio/webm';
    return '';
}

export function isAudioFile(file: { name?: string; type?: string }): boolean {
    return inferAudioMimeType(file).length > 0;
}

export function pickPreferredRecorderMimeType(): string {
    if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
        return '';
    }
    const candidates = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/ogg;codecs=opus',
        'audio/mp4',
    ];
    for (const mime of candidates) {
        if (MediaRecorder.isTypeSupported(mime)) {
            return mime;
        }
    }
    return '';
}

export function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(new Error('خطا در خواندن فایل صوتی'));
        reader.readAsDataURL(blob);
    });
}

export function downmixToMono(audioBuffer: AudioBuffer): Float32Array {
    const { numberOfChannels, length } = audioBuffer;
    if (numberOfChannels === 1) {
        return new Float32Array(audioBuffer.getChannelData(0));
    }
    const mono = new Float32Array(length);
    for (let ch = 0; ch < numberOfChannels; ch++) {
        const chData = audioBuffer.getChannelData(ch);
        for (let i = 0; i < length; i++) {
            mono[i] += chData[i] / numberOfChannels;
        }
    }
    return mono;
}

/**
 * Decodes an uploaded or recorded audio Blob into 16kHz Mono Float32 PCM
 * suitable for Whisper ONNX inference (WebGPU / WASM).
 */
export async function decodeBlobToFloat32Pcm16k(blob: Blob): Promise<Float32Array> {
    const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

    if (!AudioCtxCtor) {
        throw new Error('مرورگر شما از پردازش صوتی Web Audio API پشتیبانی نمی‌کند.');
    }

    const arrayBuffer = await blob.arrayBuffer();
    const audioCtx = new AudioCtxCtor();
    try {
        const decoded = await audioCtx.decodeAudioData(arrayBuffer);
        const targetSampleRate = 16_000;

        if (decoded.sampleRate === targetSampleRate) {
            return downmixToMono(decoded);
        }

        const OfflineCtx =
            window.OfflineAudioContext ||
            (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;

        if (OfflineCtx) {
            const targetLength = Math.max(1, Math.ceil(decoded.duration * targetSampleRate));
            const offlineCtx = new OfflineCtx(1, targetLength, targetSampleRate);
            const source = offlineCtx.createBufferSource();
            source.buffer = decoded;
            source.connect(offlineCtx.destination);
            source.start(0);
            const resampled = await offlineCtx.startRendering();
            return new Float32Array(resampled.getChannelData(0));
        }

        // Fallback linear resampler when OfflineAudioContext is unavailable
        const mono = downmixToMono(decoded);
        const ratio = decoded.sampleRate / targetSampleRate;
        const outLength = Math.max(1, Math.floor(mono.length / ratio));
        const resampled = new Float32Array(outLength);
        for (let i = 0; i < outLength; i++) {
            const srcIdx = i * ratio;
            const lo = Math.floor(srcIdx);
            const hi = Math.min(mono.length - 1, lo + 1);
            const frac = srcIdx - lo;
            resampled[i] = mono[lo] * (1 - frac) + mono[hi] * frac;
        }
        return resampled;
    } finally {
        await audioCtx.close().catch(() => {});
    }
}

export function formatRecordingDuration(totalSeconds: number): string {
    const clamped = Math.max(0, Math.floor(totalSeconds));
    const mins = Math.floor(clamped / 60);
    const secs = clamped % 60;
    const raw = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    return formatToPersianDigits(raw);
}
