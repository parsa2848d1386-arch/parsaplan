import { StorageManager } from './StorageManager';

export interface GeminiApiResponse {
    text?: string;
    modelUsed?: string;
    error?: string;
    detail?: string;
    code?: string;
    traceId?: string;
}

export type AiIntent = 'chat_coach' | 'brain_dump' | 'voice_parse' | 'macro_plan' | 'proactive_nudge';

export interface FreeTierModelOption {
    id: string;
    label: string;
    badge?: string;
    desc: string;
}

// Active Google Gemini API Free Tier models as of Nov/Dec 2026 (آذر ۱۴۰۵)
export const DEFAULT_FREE_GEMINI_MODEL = 'gemini-4-hydrogen';

export const FREE_TIER_GEMINI_MODELS: readonly FreeTierModelOption[] = [
    {
        id: 'gemini-4-hydrogen',
        label: 'Gemini 4 Hydrogen',
        badge: 'پیشنهادی · نسل ۴',
        desc: 'تنها مدل رایگان نسل ۴؛ پنجره ۱ میلیونی یکپارچه با استدلال دقیق برای برنامه‌ریزی',
    },
    {
        id: 'gemini-3.8-flash',
        label: 'Gemini 3.8 Flash',
        badge: 'جایگزین 2.5 Pro',
        desc: 'مدل Flash پیشنهادی نسل ۳.۸ برای تحلیل درسی و مکالمه چندرسانه‌ای',
    },
    {
        id: 'gemini-3.6-flash',
        label: 'Gemini 3.6 Flash',
        desc: 'پایدار و مناسب تحلیل فایل پیوست و برنامه‌ریزی با کش رایگان',
    },
    {
        id: 'gemini-3.5-flash-lite',
        label: 'Gemini 3.5 Flash-Lite',
        badge: 'پرسرعت',
        desc: 'سریع‌ترین مدل سبک نسل ۳.۵ و جایگزین رسمی 2.5 Flash',
    },
    {
        id: 'gemini-3.1-flash-lite',
        label: 'Gemini 3.1 Flash-Lite',
        desc: 'بسیار سبک و کم‌مصرف برای استخراج ساختاریافته و فرمان صوتی',
    },
] as const;

const FREE_TIER_MODEL_IDS = new Set(FREE_TIER_GEMINI_MODELS.map((m) => m.id));

/**
 * Normalizes stored user model preferences to active Nov/Dec 2026 Free-Tier endpoints
 * (explicitly migrating legacy 2.5-pro -> 3.8-flash and 2.5-flash -> 3.5-flash-lite).
 */
export function normalizeGeminiModelId(raw?: string | null): string {
    const normalized = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (normalized && FREE_TIER_MODEL_IDS.has(normalized)) {
        return normalized;
    }
    if (normalized === 'gemini-2.5-pro') {
        return 'gemini-3.8-flash';
    }
    if (
        normalized === 'gemini-2.5-flash' ||
        normalized === 'gemini-2.0-flash' ||
        normalized === 'gemini-2.0-flash-lite' ||
        normalized === 'gemini-1.5-flash'
    ) {
        return 'gemini-3.5-flash-lite';
    }
    return DEFAULT_FREE_GEMINI_MODEL;
}

function sanitizeHeaderApiKey(raw?: string | null): string {
    if (!raw) return '';
    const trimmed = raw.trim().replace(/^["']+|["']+$/g, '');
    if (!trimmed) return '';
    // HTTP headers only accept ISO-8859-1 printable characters; strip invalid chars to avoid fetch() TypeError
    if (/[^\x20-\x7E]/.test(trimmed)) {
        return '';
    }
    return trimmed;
}

function generateIdempotencyKey(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `idem_${crypto.randomUUID()}`;
    }
    return `idem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Synchronous header builder (preserved for backward compatibility).
 */
export function buildGeminiHeaders(explicitKey?: string | null): Record<string, string> {
    const key = sanitizeHeaderApiKey(explicitKey) || sanitizeHeaderApiKey(StorageManager.loadLocalGeminiKey());
    return {
        'Content-Type': 'application/json',
        ...(key ? { 'x-gemini-api-key': key } : {}),
    };
}

/**
 * Hardened async header builder attaching Firebase ID Token (RS256 Bearer)
 * and a unique IETF draft-09 Idempotency-Key for safe retries.
 */
export async function buildAuthGeminiHeaders(options?: {
    idempotencyKey?: string;
    includeIdempotency?: boolean;
}): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
    };

    if (options?.includeIdempotency !== false) {
        headers['Idempotency-Key'] = options?.idempotencyKey || generateIdempotencyKey();
    }

    try {
        const [{ getApps }, { getAuth }] = await Promise.all([import('firebase/app'), import('firebase/auth')]);
        if (getApps().length > 0) {
            const currentUser = getAuth().currentUser;
            if (currentUser) {
                const token = await currentUser.getIdToken();
                if (token) {
                    headers.Authorization = `Bearer ${token}`;
                }
            }
        }
    } catch {
        // Offline or non-Firebase test environment: proceed without Bearer token
    }

    return headers;
}

export async function parseGeminiResponse(response: Response): Promise<GeminiApiResponse> {
    const rawText = await response.text().catch(() => '');
    let data: GeminiApiResponse | null = null;

    if (rawText) {
        try {
            data = JSON.parse(rawText) as GeminiApiResponse;
        } catch {
            data = null;
        }
    }

    if (!response.ok) {
        const msg = data?.detail || data?.error;
        if (msg) {
            throw new Error(msg);
        }
        if (response.status === 401) {
            throw new Error('برای استفاده از دستیار هوشمند، ابتدا وارد حساب کاربری خود شوید.');
        }
        if (response.status === 429) {
            throw new Error('سقف درخواست‌های هوش مصنوعی موقتاً پر شده است. لطفاً کمی بعد دوباره تلاش کنید.');
        }
        if (response.status === 503) {
            throw new Error('سرویس هوش مصنوعی روی سرور پیکربندی نشده یا موقتاً در دسترس نیست.');
        }
        if (response.status >= 500) {
            throw new Error(
                `سرور هوش مصنوعی موقتاً در دسترس نیست (کد ${response.status}). لطفاً چند لحظه دیگر دوباره تلاش کنید.`
            );
        }
        throw new Error(`درخواست هوش مصنوعی ناموفق بود (کد ${response.status}).`);
    }

    if (!data) {
        throw new Error('پاسخ دریافتی از سرور هوش مصنوعی ساختار معتبری نداشت.');
    }

    return data;
}

/**
 * End-to-End SSE streaming client for /api/gemini/stream with AbortSignal cancellation
 * and automatic JSON fallback if the server responds without SSE framing.
 */
export async function streamGeminiChat(
    payload: Record<string, unknown>,
    options: {
        signal?: AbortSignal;
        onDelta: (accumulatedText: string, delta: string) => void;
    }
): Promise<string> {
    const headers = await buildAuthGeminiHeaders({ includeIdempotency: false });
    headers.Accept = 'text/event-stream, application/json';

    const response = await fetch('/api/gemini/stream', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: options.signal,
    });

    if (!response.ok) {
        await parseGeminiResponse(response);
        return '';
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('text/event-stream') || !response.body) {
        const data = await parseGeminiResponse(response);
        const full = data.text || '';
        if (full) options.onDelta(full, full);
        return full;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let accumulated = '';

    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            const events = buffer.split('\n\n');
            buffer = events.pop() || '';

            for (const block of events) {
                const lines = block.split('\n');
                let eventType = 'message';
                let dataStr = '';
                for (const line of lines) {
                    if (line.startsWith(':')) continue; // Keep-alive comment
                    if (line.startsWith('event:')) {
                        eventType = line.slice(6).trim();
                    } else if (line.startsWith('data:')) {
                        dataStr += line.slice(5).trim();
                    }
                }
                if (!dataStr) continue;

                let parsed: Record<string, unknown>;
                try {
                    parsed = JSON.parse(dataStr) as Record<string, unknown>;
                } catch {
                    continue;
                }

                if (eventType === 'delta' && typeof parsed.text === 'string') {
                    accumulated += parsed.text;
                    options.onDelta(accumulated, parsed.text);
                } else if (eventType === 'error') {
                    throw new Error(String(parsed.detail || 'خطایی در دریافت جریان پاسخ هوش مصنوعی رخ داد.'));
                }
            }
        }
    } finally {
        try {
            reader.releaseLock();
        } catch {
            // ignore
        }
    }

    return accumulated;
}
