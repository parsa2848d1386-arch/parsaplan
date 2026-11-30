import { StorageManager } from './StorageManager';

export interface GeminiApiResponse {
    text?: string;
    error?: string;
    code?: string;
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

export function buildGeminiHeaders(explicitKey?: string | null): Record<string, string> {
    const key = sanitizeHeaderApiKey(explicitKey) || sanitizeHeaderApiKey(StorageManager.loadLocalGeminiKey());
    return {
        'Content-Type': 'application/json',
        ...(key ? { 'x-gemini-api-key': key } : {}),
    };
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
        if (data?.error) {
            throw new Error(data.error);
        }
        if (response.status === 429) {
            throw new Error('سقف درخواست‌های هوش مصنوعی موقتاً پر شده است. لطفاً کمی بعد دوباره تلاش کنید.');
        }
        if (response.status === 503) {
            throw new Error(
                'کلید سرور هوش مصنوعی تنظیم نشده است. لطفاً در «تنظیمات ← تنظیمات پیشرفته» کلید رایگان جمینای خود را وارد کنید.'
            );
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
