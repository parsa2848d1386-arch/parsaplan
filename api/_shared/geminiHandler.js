import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { z } from 'zod';
import {
    ALLOWED_AI_INTENTS,
    buildServerSystemInstruction,
    wrapUntrustedUserInput,
} from './aiPrompts.js';
import { inspectAndParseAttachments, inspectAudioPayload } from './fileInspector.js';
import {
    CircuitBreaker,
    abortDistributedIdempotency,
    appendAuditEvent,
    applyApiSecurityHeaders,
    applyCorsOriginHeader,
    authenticateApiRequest,
    beginDistributedIdempotency,
    checkDistributedRateLimit,
    completeDistributedIdempotency,
    consumeDistributedDailyAiBudget,
    generateTraceId,
    getTrustedClientIp,
    handleCorsPreflight,
    isProductionRuntime,
    logStructured,
    redactPiiAndSecrets,
    sendJson,
    sendProblem,
    validateOrigin,
} from './securityCore.js';

export { sendJson };

// Active Google Gemini API Free Tier models (Nov/Dec 2026 — آذر ۱۴۰۵)
// Paid-only models (gemini-4-carbon, gemini-4-neon, gemini-4-argon, gemini-3.1-pro-preview, etc.)
// and deprecated/auto-routed 2.5-pro/2.5-flash endpoints are intentionally excluded.
export const ALLOWED_MODELS = new Set([
    'gemini-4-hydrogen',
    'gemini-3.8-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-2.5-flash-lite',
]);

export const DEFAULT_FREE_MODEL = 'gemini-3.5-flash-lite';
export const FALLBACK_FREE_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';
export const ALLOWED_TRANSCRIBE_MODELS = [
    DEFAULT_TRANSCRIBE_MODEL,
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-3.6-flash',
    'gemini-3.8-flash',
    'gemini-4-hydrogen',
];
const HYDROGEN_4_MODEL = 'gemini-4-hydrogen';
const FLASH_38_MODEL = 'gemini-3.8-flash';
const FLASH_36_MODEL = 'gemini-3.6-flash';
const FLASH_31_LITE_MODEL = 'gemini-3.1-flash-lite';
const LEGACY_25_LITE_MODEL = 'gemini-2.5-flash-lite';

const UPSTREAM_TIMEOUT_MS = 25_000;
const TRANSCRIBE_TIMEOUT_MS = 35_000;
const STREAM_TIMEOUT_MS = 60_000;
const MAX_TOTAL_INPUT_CHARS = 48_000;
const ALLOWED_RESPONSE_MIMES = new Set(['application/json', 'text/plain']);

const geminiCircuitBreaker = new CircuitBreaker({ failureThreshold: 5, resetTimeoutMs: 30_000 });

export function resetGeminiCircuitBreakerForTests() {
    geminiCircuitBreaker.reset();
}

const aiContextSchema = z
    .object({
        userName: z.string().max(80).optional(),
        todayIso: z.string().max(20).optional(),
        shamsiDate: z.string().max(80).optional(),
        calendarWindow: z.string().max(1500).optional(),
        subjects: z.array(z.string().max(60)).max(30).optional(),
        dailyTargetHours: z.number().finite().min(0.5).max(16).optional(),
    })
    .optional();

const thinkingLevelSchema = z.enum(['minimal', 'low', 'medium', 'high', 'xhigh']).optional();

const geminiGenerateRequestSchema = z
    .object({
        prompt: z
            .string({ error: 'متن درخواست الزامی است.' })
            .trim()
            .min(1, { error: 'متن درخواست الزامی است.' })
            .max(24_000, { error: 'طول متن ارسالی بیش از حد مجاز است.' }),
        intent: z
            .enum(['chat_coach', 'brain_dump', 'voice_parse', 'macro_plan', 'proactive_nudge'])
            .optional(),
        context: aiContextSchema,
        model: z.string().max(80).optional(),
        thinkingLevel: thinkingLevelSchema,
        systemInstruction: z.unknown().optional(),
        responseMimeType: z.string().max(80).optional(),
    })
    .strict();

const geminiAttachmentSchema = z.object({
    name: z.string().max(160).optional(),
    mimeType: z.string().max(120).optional(),
    base64Data: z.string().max(9_000_000).optional(),
    textContent: z.string().max(60_000).optional(),
});

const geminiHistoryItemSchema = z.object({
    role: z.enum(['user', 'model']),
    text: z.string().trim().min(1).max(4000),
});

const geminiChatRequestSchema = z
    .object({
        message: z
            .string()
            .max(16_000, { error: 'طول پیام ارسالی بیش از حد مجاز است.' })
            .optional()
            .default(''),
        intent: z.enum(['chat_coach']).optional().default('chat_coach'),
        context: aiContextSchema,
        history: z.array(geminiHistoryItemSchema).max(20).optional(),
        systemInstruction: z.unknown().optional(),
        model: z.string().max(80).optional(),
        thinkingLevel: thinkingLevelSchema,
        attachments: z.array(geminiAttachmentSchema).max(4, { error: 'حداکثر ۴ فایل در هر پیام مجاز است.' }).optional(),
    })
    .strict();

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

export async function checkAiRateLimit(req, identityKeyOverride) {
    const identityKey = identityKeyOverride || getTrustedClientIp(req);
    return checkDistributedRateLimit({
        namespace: 'gemini',
        identityKey,
        limitPerMinute: 12,
        limitPerHour: 100,
        failClosed: isProductionRuntime(),
    });
}

export function resolveModel(requested) {
    const normalized = typeof requested === 'string' ? requested.trim().toLowerCase() : '';
    if (normalized && ALLOWED_MODELS.has(normalized)) {
        return normalized;
    }
    // Dec 1, 2026 (۱۰ آذر ۱۴۰۵) Google mandatory auto-routing replacements
    if (normalized === 'gemini-2.5-pro') {
        return FLASH_38_MODEL;
    }
    if (
        normalized === 'gemini-2.5-flash' ||
        normalized === 'gemini-1.5-flash' ||
        normalized === 'gemini-2.0-flash' ||
        normalized === 'gemini-2.0-flash-lite'
    ) {
        return FALLBACK_FREE_MODEL;
    }
    return DEFAULT_FREE_MODEL;
}

/**
 * Builds model-safe ThinkingLevel configuration for Gemini 3 & 4 unified-context models.
 * - Gemini 4 Hydrogen supports LOW, MEDIUM, HIGH, XHIGH (MINIMAL returns HTTP 400 -> clamped to LOW).
 * - Gemini 3.x models support MINIMAL, LOW, MEDIUM, HIGH (XHIGH returns HTTP 400 -> clamped to HIGH).
 * - Gemini 2.5 Flash-Lite does not support thinkingLevel.
 * Never sets deprecated sampling params (temperature/topP/topK) or thinkingBudget.
 */
export function buildThinkingConfigForModel(model, intent = 'chat_coach', requestedThinkingLevel) {
    const normalizedLevel =
        typeof requestedThinkingLevel === 'string' ? requestedThinkingLevel.trim().toLowerCase() : '';

    if (model === HYDROGEN_4_MODEL) {
        if (normalizedLevel) {
            switch (normalizedLevel) {
                case 'minimal':
                case 'low':
                    return { thinkingLevel: ThinkingLevel.LOW };
                case 'high':
                    return { thinkingLevel: ThinkingLevel.HIGH };
                case 'xhigh':
                    return { thinkingLevel: ThinkingLevel.XHIGH };
                case 'medium':
                default:
                    return { thinkingLevel: ThinkingLevel.MEDIUM };
            }
        }
        switch (intent) {
            case 'voice_parse':
            case 'proactive_nudge':
            case 'brain_dump':
                return { thinkingLevel: ThinkingLevel.LOW };
            case 'macro_plan':
                return { thinkingLevel: ThinkingLevel.HIGH };
            case 'chat_coach':
            default:
                return { thinkingLevel: ThinkingLevel.MEDIUM };
        }
    }

    if (
        model === FLASH_38_MODEL ||
        model === FLASH_36_MODEL ||
        model === FALLBACK_FREE_MODEL ||
        model === FLASH_31_LITE_MODEL
    ) {
        if (normalizedLevel) {
            switch (normalizedLevel) {
                case 'minimal':
                    return { thinkingLevel: ThinkingLevel.MINIMAL };
                case 'low':
                    return { thinkingLevel: ThinkingLevel.LOW };
                case 'high':
                case 'xhigh':
                    return { thinkingLevel: ThinkingLevel.HIGH };
                case 'medium':
                default:
                    return { thinkingLevel: ThinkingLevel.MEDIUM };
            }
        }
        const isLite = model.includes('lite');
        switch (intent) {
            case 'voice_parse':
            case 'proactive_nudge':
                return { thinkingLevel: isLite ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW };
            case 'brain_dump':
                return { thinkingLevel: ThinkingLevel.LOW };
            case 'macro_plan':
                return { thinkingLevel: ThinkingLevel.HIGH };
            case 'chat_coach':
            default:
                return { thinkingLevel: ThinkingLevel.MEDIUM };
        }
    }

    return undefined;
}

function sanitizeApiKey(raw) {
    if (typeof raw !== 'string') return '';
    const cleaned = raw.trim().replace(/^["']+|["']+$/g, '');
    if (!cleaned || cleaned === 'undefined' || cleaned === 'null') return '';
    return cleaned;
}

export function getAiClient(req) {
    const envKey = sanitizeApiKey(process.env.GEMINI_API_KEY || '');
    // Security invariant: never accept client-supplied API keys unless explicitly opted in via ALLOW_BYOK_HEADER=true.
    const allowHeaderKey = process.env.ALLOW_BYOK_HEADER === 'true';
    const headerKeyRaw = allowHeaderKey ? req?.headers?.['x-gemini-api-key'] : '';
    const headerKey = sanitizeApiKey(Array.isArray(headerKeyRaw) ? headerKeyRaw[0] : headerKeyRaw || '');
    const apiKey = envKey || headerKey;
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

function isModelQuotaExhaustedError(err) {
    const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
    const status =
        typeof err === 'object' && err !== null && 'status' in err && typeof err.status === 'number' ? err.status : 0;
    return status === 429 || msg.includes('resource_exhausted') || msg.includes('quota exceeded') || msg.includes('rate limit');
}

function getOrderedCandidateModels(requestedModel) {
    const isLite =
        requestedModel === FALLBACK_FREE_MODEL ||
        requestedModel === FLASH_31_LITE_MODEL ||
        requestedModel === LEGACY_25_LITE_MODEL;

    const ordered = isLite
        ? [
              requestedModel,
              FALLBACK_FREE_MODEL,
              FLASH_31_LITE_MODEL,
              HYDROGEN_4_MODEL,
              FLASH_36_MODEL,
              FLASH_38_MODEL,
              LEGACY_25_LITE_MODEL,
          ]
        : [
              requestedModel,
              HYDROGEN_4_MODEL,
              FLASH_38_MODEL,
              FLASH_36_MODEL,
              FALLBACK_FREE_MODEL,
              FLASH_31_LITE_MODEL,
              LEGACY_25_LITE_MODEL,
          ];

    return Array.from(new Set(ordered));
}

async function withFreeTierFallback(requestedModel, executor, signal) {
    const candidates = getOrderedCandidateModels(requestedModel);
    let lastError;
    for (let i = 0; i < candidates.length; i++) {
        if (signal?.aborted) {
            const abortErr = new Error('REQUEST_ABORTED');
            abortErr.name = 'AbortError';
            throw abortErr;
        }
        const candidateModel = candidates[i];
        try {
            const result = await executor(candidateModel);
            geminiCircuitBreaker.recordSuccess();
            return { result, modelUsed: candidateModel };
        } catch (err) {
            lastError = err;
            if (err?.name === 'AbortError' || signal?.aborted) {
                throw err;
            }
            // Fail over across free-tier models on 404/unsupported OR per-model 429 RESOURCE_EXHAUSTED spikes
            const shouldFailover = isModelUnavailableError(err) || isModelQuotaExhaustedError(err);
            if (!shouldFailover || i === candidates.length - 1) {
                geminiCircuitBreaker.recordFailure();
                throw err;
            }
            logStructured('warn', 'gemini_free_tier_model_failover', {
                failedModel: candidateModel,
                nextModel: candidates[i + 1],
                reason: isModelQuotaExhaustedError(err) ? 'resource_exhausted' : 'model_unavailable',
            });
        }
    }
    throw lastError;
}

export function handleGeminiError(res, err, traceId = generateTraceId(), instance = '/api/gemini') {
    const rawMessage = err instanceof Error ? err.message : String(err || 'Gemini API error');
    const lower = rawMessage.toLowerCase();

    logStructured('error', 'gemini_handler_error', {
        traceId,
        instance,
        errorName: err instanceof Error ? err.name : 'UnknownError',
        message: rawMessage,
    });

    if (rawMessage === 'MISSING_GEMINI_API_KEY') {
        sendProblem(res, {
            status: 503,
            type: 'ai-not-configured',
            title: 'AI Service Unavailable',
            detail: 'سرویس هوش مصنوعی روی سرور پیکربندی نشده است. لطفاً متغیر GEMINI_API_KEY را در تنظیمات سرور قرار دهید.',
            code: 'MISSING_GEMINI_API_KEY',
            instance,
            traceId,
        });
        return;
    }

    if (err?.name === 'AbortError' || rawMessage === 'REQUEST_ABORTED' || lower.includes('timeout')) {
        sendProblem(res, {
            status: 504,
            type: 'upstream-timeout',
            title: 'Gateway Timeout',
            detail: 'زمان پاسخ‌گویی سرویس هوش مصنوعی به پایان رسید. لطفاً دوباره تلاش کنید.',
            code: 'UPSTREAM_TIMEOUT',
            instance,
            traceId,
        });
        return;
    }

    const status =
        typeof err === 'object' && err !== null && 'status' in err && typeof err.status === 'number' ? err.status : 500;

    if (lower.includes('api_key_invalid') || lower.includes('api key not valid') || lower.includes('invalid api key')) {
        sendProblem(res, {
            status: 502,
            type: 'upstream-auth-error',
            title: 'AI Upstream Configuration Error',
            detail: 'کلید اتصال سرور به سرویس هوش مصنوعی معتبر نیست. لطفاً به مدیر سیستم اطلاع دهید.',
            code: 'INVALID_API_KEY',
            instance,
            traceId,
        });
        return;
    }

    if (lower.includes('free_tier_verification_required') || lower.includes('free tier unavailable')) {
        sendProblem(res, {
            status: 502,
            type: 'upstream-free-tier-verification',
            title: 'AI Project Verification Required',
            detail: 'پروژه Gemini API در Google AI Studio نیازمند تأیید شماره موبایل (Project Verification) یا اتصال صورت‌حساب است.',
            code: 'FREE_TIER_VERIFICATION_REQUIRED',
            instance,
            traceId,
        });
        return;
    }

    if (status === 403 || lower.includes('permission_denied')) {
        sendProblem(res, {
            status: 502,
            type: 'upstream-permission-denied',
            title: 'AI Upstream Permission Denied',
            detail: 'دسترسی سرور به سرویس هوش مصنوعی محدود شده است. تنظیمات کلید و پروژه Google AI Studio را بررسی کنید.',
            code: 'PERMISSION_DENIED',
            instance,
            traceId,
        });
        return;
    }

    if (status === 429 || lower.includes('resource_exhausted') || lower.includes('quota')) {
        sendProblem(res, {
            status: 429,
            type: 'upstream-quota-exceeded',
            title: 'Too Many Requests',
            detail: 'سقف پویا در پلن رایگان تمام مدل‌های جایگزین Gemini موقتاً پر شده است (بازنشانی روزانه رأس نیمه‌شب وقت اقیانوس آرام؛ وضعیت دقیق در داشبورد Google AI Studio). لطفاً کمی بعد دوباره تلاش کنید.',
            code: 'QUOTA_EXCEEDED',
            retryAfterSec: 30,
            instance,
            traceId,
        });
        return;
    }

    if (lower.includes('location is not supported') || lower.includes('failed_precondition')) {
        sendProblem(res, {
            status: 503,
            type: 'upstream-region-restricted',
            title: 'Service Region Restricted',
            detail: 'دسترسی به سرویس هوش مصنوعی از موقعیت فعلی سرور محدود شده است.',
            code: 'LOCATION_NOT_SUPPORTED',
            instance,
            traceId,
        });
        return;
    }

    // Never echo raw SDK error strings to clients (OWASP A10:2025)
    sendProblem(res, {
        status: status >= 500 && status < 600 ? status : 502,
        type: 'upstream-error',
        title: 'AI Service Error',
        detail: 'خطایی در ارتباط با سرویس هوش مصنوعی رخ داد. لطفاً لحظاتی بعد دوباره تلاش کنید.',
        code: 'UPSTREAM_ERROR',
        instance,
        traceId,
    });
}

export function parseAttachmentsToParts(rawAttachments) {
    return inspectAndParseAttachments(rawAttachments);
}

async function runPreFlightSecurityChecks(req, res, { instance, traceId }) {
    if (req?.method === 'OPTIONS') {
        handleCorsPreflight(req, res, traceId);
        return { ok: false };
    }
    if (req?.method && req.method !== 'POST') {
        sendProblem(res, {
            status: 405,
            type: 'method-not-allowed',
            title: 'Method Not Allowed',
            detail: 'فقط متد POST برای این مسیر مجاز است.',
            code: 'METHOD_NOT_ALLOWED',
            instance,
            traceId,
        });
        return { ok: false };
    }

    const originCheck = validateOrigin(req);
    if (!originCheck.ok) {
        appendAuditEvent({
            event: 'ai_origin_rejected',
            actorUid: getTrustedClientIp(req),
            traceId,
            status: 'blocked',
            details: { reason: originCheck.reason },
        });
        sendProblem(res, {
            status: 403,
            type: 'origin-denied',
            title: 'Origin Not Allowed',
            detail: 'مبدأ درخواست مجاز نیست.',
            code: 'ORIGIN_NOT_ALLOWED',
            instance,
            traceId,
        });
        return { ok: false };
    }
    applyCorsOriginHeader(req, res, originCheck);

    const auth = await authenticateApiRequest(req);
    if (!auth.ok) {
        appendAuditEvent({
            event: 'ai_auth_rejected',
            actorUid: getTrustedClientIp(req),
            traceId,
            status: 'blocked',
            details: { code: auth.code, reason: auth.reason },
        });
        sendProblem(res, {
            status: auth.status,
            type: 'unauthorized',
            title: 'Unauthorized',
            detail: 'برای استفاده از هوش مصنوعی، احراز هویت معتبر الزامی است.',
            code: auth.code,
            instance,
            traceId,
        });
        return { ok: false };
    }

    const identityKey = auth.authenticated ? `uid:${auth.uid}` : `ip:${getTrustedClientIp(req)}`;
    const rate = await checkAiRateLimit(req, identityKey);
    if (!rate.allowed) {
        appendAuditEvent({
            event: 'ai_rate_limited',
            actorUid: auth.uid,
            traceId,
            status: 'blocked',
            details: { code: rate.code },
        });
        sendProblem(
            res,
            {
                status: 429,
                type: 'rate-limited',
                title: 'Too Many Requests',
                detail: rate.message,
                code: rate.code,
                retryAfterSec: rate.retryAfterSec,
                instance,
                traceId,
            },
            rate.headers
        );
        return { ok: false };
    }

    if (!geminiCircuitBreaker.canRequest()) {
        sendProblem(
            res,
            {
                status: 503,
                type: 'circuit-open',
                title: 'AI Temporarily Degraded',
                detail: 'سرویس هوش مصنوعی موقتاً با اختلال مواجه است. لطفاً ۳۰ ثانیه دیگر تلاش کنید.',
                code: 'AI_CIRCUIT_OPEN',
                retryAfterSec: 30,
                instance,
                traceId,
            },
            rate.headers
        );
        return { ok: false };
    }

    return { ok: true, auth, identityKey, rateHeaders: rate.headers || {} };
}

function estimateTokens(charCount, attachmentCount = 0) {
    return Math.ceil(charCount / 3) + attachmentCount * 600 + 400;
}

export async function handleGeminiGenerate(req, res) {
    const traceId = generateTraceId();
    const instance = '/api/gemini/generate';
    applyApiSecurityHeaders(res, traceId);

    const guard = await runPreFlightSecurityChecks(req, res, { instance, traceId });
    if (!guard.ok) return;

    let idempotencyKeyRef = null;
    try {
        const body = await readRequestBody(req);

        // Explicitly reject raw client systemInstruction overrides (anti Open-Proxy / Prompt Hijacking)
        if (body && typeof body === 'object' && 'systemInstruction' in body && body.systemInstruction !== undefined) {
            sendProblem(res, {
                status: 400,
                type: 'invalid-system-instruction',
                title: 'System Instruction Override Disallowed',
                detail: 'ارسال دستورالعمل سیستمی دلخواه از سمت کلاینت مجاز نیست. از فیلد intent استفاده کنید.',
                code: 'INVALID_SYSTEM_INSTRUCTION',
                instance,
                traceId,
            });
            return;
        }

        const parsedBody = geminiGenerateRequestSchema.safeParse(body);
        if (!parsedBody.success) {
            sendProblem(res, {
                status: 400,
                type: 'validation-error',
                title: 'Invalid Request Body',
                detail: parsedBody.error.issues[0]?.message || 'درخواست نامعتبر است.',
                code: 'VALIDATION_ERROR',
                instance,
                traceId,
            });
            return;
        }

        const { prompt, intent, context, model, thinkingLevel, responseMimeType } = parsedBody.data;
        if (!intent || !ALLOWED_AI_INTENTS.has(intent)) {
            sendProblem(res, {
                status: 400,
                type: 'invalid-intent',
                title: 'Invalid AI Intent',
                detail: 'نوع عملیات هوش مصنوعی (intent) نامعتبر یا ارسال نشده است.',
                code: 'INVALID_AI_INTENT',
                instance,
                traceId,
            });
            return;
        }

        if (responseMimeType && !ALLOWED_RESPONSE_MIMES.has(responseMimeType.trim())) {
            sendProblem(res, {
                status: 400,
                type: 'invalid-response-mime',
                title: 'Unsupported Response MIME Type',
                detail: 'فرمت خروجی درخواستی مجاز نیست.',
                code: 'INVALID_RESPONSE_MIME',
                instance,
                traceId,
            });
            return;
        }

        const budget = await consumeDistributedDailyAiBudget({
            identityKey: guard.identityKey,
            estimatedTokens: estimateTokens(prompt.length, 0),
        });
        if (!budget.allowed) {
            sendProblem(
                res,
                {
                    status: 429,
                    type: 'daily-budget-exceeded',
                    title: 'Daily AI Quota Exceeded',
                    detail: budget.message,
                    code: budget.code,
                    retryAfterSec: 3600,
                    instance,
                    traceId,
                },
                guard.rateHeaders
            );
            return;
        }

        const idem = await beginDistributedIdempotency(req, guard.identityKey, { intent, prompt, model, responseMimeType, context });
        if (idem.status === 'invalid') {
            sendProblem(res, {
                status: 400,
                type: 'invalid-idempotency-key',
                title: 'Invalid Idempotency-Key',
                detail: idem.message,
                code: 'INVALID_IDEMPOTENCY_KEY',
                instance,
                traceId,
            });
            return;
        }
        if (idem.status === 'mismatch') {
            sendProblem(res, {
                status: 422,
                type: 'idempotency-mismatch',
                title: 'Idempotency-Key Payload Mismatch',
                detail: idem.message,
                code: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
                instance,
                traceId,
            });
            return;
        }
        if (idem.status === 'in_progress') {
            sendProblem(res, {
                status: 409,
                type: 'idempotency-conflict',
                title: 'Request In Progress',
                detail: idem.message,
                code: 'IDEMPOTENCY_IN_PROGRESS',
                instance,
                traceId,
            });
            return;
        }
        if (idem.status === 'replay') {
            sendJson(res, idem.responseStatus, idem.responseBody, {
                ...guard.rateHeaders,
                'Idempotency-Replayed': 'true',
            });
            return;
        }
        if (idem.status === 'acquired') {
            idempotencyKeyRef = idem.compositeKey;
        }

        const ai = getAiClient(req);
        const serverInstruction = buildServerSystemInstruction(intent, context);
        const abortController = new AbortController();
        const timeoutTimer = setTimeout(() => abortController.abort(), UPSTREAM_TIMEOUT_MS);

        try {
            const primaryModel = resolveModel(model);
            const { result: response, modelUsed } = await withFreeTierFallback(
                primaryModel,
                (activeModel) => {
                    const thinkingConfig = buildThinkingConfigForModel(activeModel, intent, thinkingLevel);
                    // Preserve default 65,536/64,000 unified output ceiling (never cap low maxOutputTokens
                    // on Gemini 4/3 models where thinking tokens share the output budget).
                    const config = {
                        systemInstruction: serverInstruction,
                        abortSignal: abortController.signal,
                        ...(thinkingConfig ? { thinkingConfig } : {}),
                        ...(responseMimeType ? { responseMimeType: responseMimeType.trim() } : {}),
                    };
                    return ai.models.generateContent({
                        model: activeModel,
                        contents: wrapUntrustedUserInput(prompt),
                        config,
                    });
                },
                abortController.signal
            );

            const safeText = redactPiiAndSecrets(response.text ?? '');
            const payload = { text: safeText, modelUsed, traceId };
            await completeDistributedIdempotency(idempotencyKeyRef, 200, payload);
            appendAuditEvent({
                event: 'ai_generate_completed',
                actorUid: guard.auth.uid,
                traceId,
                status: 'ok',
                details: { intent, model: modelUsed, chars: safeText.length },
            });
            sendJson(res, 200, payload, guard.rateHeaders);
        } finally {
            clearTimeout(timeoutTimer);
        }
    } catch (err) {
        await abortDistributedIdempotency(idempotencyKeyRef);
        handleGeminiError(res, err, traceId, instance);
    }
}

function prepareValidatedChatPayload(body) {
    if (body && typeof body === 'object' && 'systemInstruction' in body && body.systemInstruction !== undefined) {
        return {
            ok: false,
            status: 400,
            code: 'INVALID_SYSTEM_INSTRUCTION',
            detail: 'ارسال دستورالعمل سیستمی دلخواه از سمت کلاینت مجاز نیست.',
        };
    }

    const parsedBody = geminiChatRequestSchema.safeParse(body);
    if (!parsedBody.success) {
        return {
            ok: false,
            status: 400,
            code: 'VALIDATION_ERROR',
            detail: parsedBody.error.issues[0]?.message || 'درخواست چت نامعتبر است.',
        };
    }

    const { message, intent, context, history, model, thinkingLevel, attachments } = parsedBody.data;
    const messageText = message.trim();

    const parsedAttachments = inspectAndParseAttachments(attachments);
    if (!parsedAttachments.ok) {
        return {
            ok: false,
            status: 400,
            code: parsedAttachments.code || 'INVALID_ATTACHMENT',
            detail: parsedAttachments.error,
        };
    }

    if (!messageText && parsedAttachments.parts.length === 0) {
        return {
            ok: false,
            status: 400,
            code: 'EMPTY_MESSAGE',
            detail: 'پیام یا حداقل یک فایل پیوست الزامی است.',
        };
    }

    const formattedHistory = Array.isArray(history)
        ? history.slice(-20).map((item) => ({
              role: item.role,
              parts: [{ text: redactPiiAndSecrets(item.text) }],
          }))
        : [];

    const totalChars =
        messageText.length +
        formattedHistory.reduce((sum, item) => sum + (item.parts[0]?.text?.length || 0), 0);

    if (totalChars > MAX_TOTAL_INPUT_CHARS) {
        return {
            ok: false,
            status: 400,
            code: 'INPUT_TOO_LARGE',
            detail: 'حجم کل مکالمه و پیام ارسالی بیش از سقف مجاز است.',
        };
    }

    const messageParts = [...parsedAttachments.parts];
    if (messageText) {
        messageParts.push({ text: wrapUntrustedUserInput(messageText) });
    } else {
        messageParts.push({ text: 'لطفاً فایل پیوست‌شده را تحلیل کن و راهنمایی یا برنامه پیشنهادی بده.' });
    }

    const serverInstruction = buildServerSystemInstruction(intent || 'chat_coach', context);

    return {
        ok: true,
        intent: intent || 'chat_coach',
        model: resolveModel(model),
        thinkingLevel,
        formattedHistory,
        messageParts,
        serverInstruction,
        totalChars,
        attachmentCount: parsedAttachments.parts.length,
    };
}

export async function handleGeminiChat(req, res) {
    const traceId = generateTraceId();
    const instance = '/api/gemini/chat';
    applyApiSecurityHeaders(res, traceId);

    const guard = await runPreFlightSecurityChecks(req, res, { instance, traceId });
    if (!guard.ok) return;

    let idempotencyKeyRef = null;
    try {
        const body = await readRequestBody(req);
        const prepared = prepareValidatedChatPayload(body);
        if (!prepared.ok) {
            sendProblem(res, {
                status: prepared.status,
                type: 'validation-error',
                title: 'Invalid Chat Request',
                detail: prepared.detail,
                code: prepared.code,
                instance,
                traceId,
            });
            return;
        }

        const budget = await consumeDistributedDailyAiBudget({
            identityKey: guard.identityKey,
            estimatedTokens: estimateTokens(prepared.totalChars, prepared.attachmentCount),
        });
        if (!budget.allowed) {
            sendProblem(
                res,
                {
                    status: 429,
                    type: 'daily-budget-exceeded',
                    title: 'Daily AI Quota Exceeded',
                    detail: budget.message,
                    code: budget.code,
                    retryAfterSec: 3600,
                    instance,
                    traceId,
                },
                guard.rateHeaders
            );
            return;
        }

        const idem = await beginDistributedIdempotency(req, guard.identityKey, {
            intent: prepared.intent,
            model: prepared.model,
            messageParts: prepared.messageParts,
            historyLen: prepared.formattedHistory.length,
        });
        if (idem.status === 'invalid') {
            sendProblem(res, {
                status: 400,
                type: 'invalid-idempotency-key',
                title: 'Invalid Idempotency-Key',
                detail: idem.message,
                code: 'INVALID_IDEMPOTENCY_KEY',
                instance,
                traceId,
            });
            return;
        }
        if (idem.status === 'mismatch') {
            sendProblem(res, {
                status: 422,
                type: 'idempotency-mismatch',
                title: 'Idempotency-Key Payload Mismatch',
                detail: idem.message,
                code: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
                instance,
                traceId,
            });
            return;
        }
        if (idem.status === 'in_progress') {
            sendProblem(res, {
                status: 409,
                type: 'idempotency-conflict',
                title: 'Request In Progress',
                detail: idem.message,
                code: 'IDEMPOTENCY_IN_PROGRESS',
                instance,
                traceId,
            });
            return;
        }
        if (idem.status === 'replay') {
            sendJson(res, idem.responseStatus, idem.responseBody, {
                ...guard.rateHeaders,
                'Idempotency-Replayed': 'true',
            });
            return;
        }
        if (idem.status === 'acquired') {
            idempotencyKeyRef = idem.compositeKey;
        }

        const ai = getAiClient(req);
        const abortController = new AbortController();
        const timeoutTimer = setTimeout(() => abortController.abort(), UPSTREAM_TIMEOUT_MS);

        try {
            const { result: response, modelUsed } = await withFreeTierFallback(
                prepared.model,
                (activeModel) => {
                    const thinkingConfig = buildThinkingConfigForModel(
                        activeModel,
                        prepared.intent,
                        prepared.thinkingLevel
                    );
                    const chat = ai.chats.create({
                        model: activeModel,
                        config: {
                            systemInstruction: prepared.serverInstruction,
                            abortSignal: abortController.signal,
                            ...(thinkingConfig ? { thinkingConfig } : {}),
                        },
                        ...(prepared.formattedHistory.length > 0 ? { history: prepared.formattedHistory } : {}),
                    });
                    return chat.sendMessage({
                        message: prepared.messageParts,
                    });
                },
                abortController.signal
            );

            const safeText = redactPiiAndSecrets(response.text ?? '');
            const payload = { text: safeText, modelUsed, traceId };
            await completeDistributedIdempotency(idempotencyKeyRef, 200, payload);
            appendAuditEvent({
                event: 'ai_chat_completed',
                actorUid: guard.auth.uid,
                traceId,
                status: 'ok',
                details: { model: modelUsed, attachments: prepared.attachmentCount, chars: safeText.length },
            });
            sendJson(res, 200, payload, guard.rateHeaders);
        } finally {
            clearTimeout(timeoutTimer);
        }
    } catch (err) {
        await abortDistributedIdempotency(idempotencyKeyRef);
        handleGeminiError(res, err, traceId, instance);
    }
}

/**
 * End-to-End SSE Streaming Chat Handler (Domain 3 / AI-Native Architecture)
 * - Disables proxy buffering (X-Accel-Buffering: no, Cache-Control: no-cache, no-transform)
 * - Heartbeats every 15s to keep connections alive through proxies/CDNs
 * - Listens to client disconnect ('close') and aborts upstream Gemini generation immediately
 * - Applies streaming output secret-redaction guardrail on every chunk
 */
export async function handleGeminiChatStream(req, res, options = {}) {
    const traceId = generateTraceId();
    const instance = '/api/gemini/stream';
    applyApiSecurityHeaders(res, traceId);

    const guard = await runPreFlightSecurityChecks(req, res, { instance, traceId });
    if (!guard.ok) return;

    const body = await readRequestBody(req);
    const prepared = prepareValidatedChatPayload(body);
    if (!prepared.ok) {
        sendProblem(res, {
            status: prepared.status,
            type: 'validation-error',
            title: 'Invalid Stream Request',
            detail: prepared.detail,
            code: prepared.code,
            instance,
            traceId,
        });
        return;
    }

    const budget = await consumeDistributedDailyAiBudget({
        identityKey: guard.identityKey,
        estimatedTokens: estimateTokens(prepared.totalChars, prepared.attachmentCount),
    });
    if (!budget.allowed) {
        sendProblem(
            res,
            {
                status: 429,
                type: 'daily-budget-exceeded',
                title: 'Daily AI Quota Exceeded',
                detail: budget.message,
                code: budget.code,
                retryAfterSec: 3600,
                instance,
                traceId,
            },
            guard.rateHeaders
        );
        return;
    }

    let ai;
    try {
        ai = options.aiClientOverride || getAiClient(req);
    } catch (err) {
        handleGeminiError(res, err, traceId, instance);
        return;
    }

    const abortController = new AbortController();
    const timeoutTimer = setTimeout(() => abortController.abort(), STREAM_TIMEOUT_MS);
    let clientDisconnected = false;

    const handleDisconnect = () => {
        if (!clientDisconnected) {
            clientDisconnected = true;
            abortController.abort();
            if (typeof options.onClientAbort === 'function') {
                options.onClientAbort();
            }
        }
    };

    if (req && typeof req.on === 'function') {
        req.on('close', handleDisconnect);
        req.on('aborted', handleDisconnect);
    }
    if (res && typeof res.on === 'function') {
        res.on('close', handleDisconnect);
    }

    // Set SSE headers before streaming
    if (typeof res.setHeader === 'function') {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        for (const [k, v] of Object.entries(guard.rateHeaders)) {
            res.setHeader(k, String(v));
        }
    }
    res.statusCode = 200;
    if (typeof res.flushHeaders === 'function') {
        res.flushHeaders();
    }

    const writeSseEvent = (eventId, eventName, dataObj) => {
        if (clientDisconnected || res.writableEnded) return;
        const payload = `id: ${eventId}\nevent: ${eventName}\ndata: ${JSON.stringify(dataObj)}\n\n`;
        res.write(payload);
    };

    const heartbeatTimer = setInterval(() => {
        if (!clientDisconnected && !res.writableEnded) {
            res.write(': keep-alive\n\n');
        }
    }, 15_000);
    if (typeof heartbeatTimer.unref === 'function') {
        heartbeatTimer.unref();
    }

    let eventSeq = 1;
    let totalChars = 0;

    try {
        const { result: streamResult, modelUsed } = await withFreeTierFallback(
            prepared.model,
            (activeModel) => {
                const thinkingConfig = buildThinkingConfigForModel(
                    activeModel,
                    prepared.intent,
                    prepared.thinkingLevel
                );
                const chat = ai.chats.create({
                    model: activeModel,
                    config: {
                        systemInstruction: prepared.serverInstruction,
                        abortSignal: abortController.signal,
                        ...(thinkingConfig ? { thinkingConfig } : {}),
                    },
                    ...(prepared.formattedHistory.length > 0 ? { history: prepared.formattedHistory } : {}),
                });
                return chat.sendMessageStream({
                    message: prepared.messageParts,
                });
            },
            abortController.signal
        );

        for await (const chunk of streamResult) {
            if (abortController.signal.aborted || clientDisconnected || res.writableEnded) {
                break;
            }
            const rawDelta = typeof chunk?.text === 'string' ? chunk.text : '';
            if (!rawDelta) continue;
            const safeDelta = redactPiiAndSecrets(rawDelta);
            totalChars += safeDelta.length;
            writeSseEvent(eventSeq++, 'delta', { text: safeDelta });
        }

        if (!clientDisconnected && !res.writableEnded) {
            writeSseEvent(eventSeq++, 'done', { done: true, modelUsed, traceId });
            appendAuditEvent({
                event: 'ai_stream_completed',
                actorUid: guard.auth.uid,
                traceId,
                status: 'ok',
                details: { model: modelUsed, chars: totalChars },
            });
            res.end();
        }
    } catch (err) {
        if (!clientDisconnected && !res.writableEnded) {
            const rawMsg = err instanceof Error ? err.message : String(err || '');
            const lower = rawMsg.toLowerCase();
            const isTimeout = err?.name === 'AbortError' || rawMsg === 'REQUEST_ABORTED';
            const isVerification =
                lower.includes('free_tier_verification_required') || lower.includes('free tier unavailable');
            const isQuota = isModelQuotaExhaustedError(err);

            const code = isTimeout
                ? 'UPSTREAM_TIMEOUT'
                : isVerification
                  ? 'FREE_TIER_VERIFICATION_REQUIRED'
                  : isQuota
                    ? 'QUOTA_EXCEEDED'
                    : 'UPSTREAM_ERROR';

            const detail = isTimeout
                ? 'زمان پاسخ‌گویی هوش مصنوعی به پایان رسید.'
                : isVerification
                  ? 'پروژه Gemini API در Google AI Studio نیازمند تأیید شماره موبایل (Project Verification) است.'
                  : isQuota
                    ? 'سقف پویا در پلن رایگان تمام مدل‌های جایگزین Gemini موقتاً پر شده است. لطفاً کمی بعد دوباره تلاش کنید.'
                    : 'خطایی در دریافت جریان پاسخ رخ داد. لطفاً دوباره تلاش کنید.';

            writeSseEvent(eventSeq++, 'error', {
                code,
                detail,
                traceId,
            });
            res.end();
        }
    } finally {
        clearTimeout(timeoutTimer);
        clearInterval(heartbeatTimer);
        if (req && typeof req.off === 'function') {
            req.off('close', handleDisconnect);
            req.off('aborted', handleDisconnect);
        }
        if (res && typeof res.off === 'function') {
            res.off('close', handleDisconnect);
        }
    }
}

const geminiTranscribeRequestSchema = z
    .object({
        audio: z
            .object({
                name: z.string().max(160).optional(),
                mimeType: z.string().max(120),
                base64Data: z.string().min(8).max(9_000_000),
            })
            .strict(),
        language: z.enum(['fa-IR', 'auto']).optional().default('fa-IR'),
    })
    .strict();

async function withCandidateListFallback(candidates, executor, signal) {
    let lastError;
    for (let i = 0; i < candidates.length; i++) {
        if (signal?.aborted) {
            const abortErr = new Error('REQUEST_ABORTED');
            abortErr.name = 'AbortError';
            throw abortErr;
        }
        const candidateModel = candidates[i];
        try {
            const result = await executor(candidateModel);
            geminiCircuitBreaker.recordSuccess();
            return { result, modelUsed: candidateModel };
        } catch (err) {
            lastError = err;
            if (err?.name === 'AbortError' || signal?.aborted) {
                throw err;
            }
            const shouldFailover = isModelUnavailableError(err) || isModelQuotaExhaustedError(err);
            if (!shouldFailover || i === candidates.length - 1) {
                geminiCircuitBreaker.recordFailure();
                throw err;
            }
            logStructured('warn', 'gemini_transcribe_model_failover', {
                failedModel: candidateModel,
                nextModel: candidates[i + 1],
                reason: isModelQuotaExhaustedError(err) ? 'resource_exhausted' : 'model_unavailable',
            });
        }
    }
    throw lastError;
}

/**
 * Layer 2 Free-Tier Speech-to-Text Endpoint Handler (/api/gemini/transcribe)
 * - Uses gemini-3.5-transcribe primary with free-tier failover
 * - Enforces Magic-Byte audio verification, daily budget, rate limiting, and PII redaction
 */
export async function handleGeminiTranscribe(req, res, options = {}) {
    const traceId = generateTraceId();
    const instance = '/api/gemini/transcribe';
    applyApiSecurityHeaders(res, traceId);

    const guard = await runPreFlightSecurityChecks(req, res, { instance, traceId });
    if (!guard.ok) return;

    try {
        const body = await readRequestBody(req);
        if (body && typeof body === 'object' && 'systemInstruction' in body && body.systemInstruction !== undefined) {
            sendProblem(res, {
                status: 400,
                type: 'invalid-system-instruction',
                title: 'System Instruction Override Disallowed',
                detail: 'ارسال دستورالعمل سیستمی از سمت کلاینت مجاز نیست.',
                code: 'INVALID_SYSTEM_INSTRUCTION',
                instance,
                traceId,
            });
            return;
        }

        const parsedBody = geminiTranscribeRequestSchema.safeParse(body);
        if (!parsedBody.success) {
            sendProblem(res, {
                status: 400,
                type: 'validation-error',
                title: 'Invalid Transcription Request',
                detail: parsedBody.error.issues[0]?.message || 'درخواست تبدیل صوت نامعتبر است.',
                code: 'VALIDATION_ERROR',
                instance,
                traceId,
            });
            return;
        }

        const audioCheck = inspectAudioPayload(parsedBody.data.audio);
        if (!audioCheck.ok) {
            sendProblem(res, {
                status: 400,
                type: 'invalid-audio-payload',
                title: 'Invalid Audio Payload',
                detail: audioCheck.error,
                code: audioCheck.code || 'INVALID_AUDIO',
                instance,
                traceId,
            });
            return;
        }

        const estimatedAudioTokens = 600 + Math.ceil(audioCheck.estimatedBytes / 1800);
        const budget = await consumeDistributedDailyAiBudget({
            identityKey: guard.identityKey,
            estimatedTokens: estimatedAudioTokens,
        });
        if (!budget.allowed) {
            sendProblem(
                res,
                {
                    status: 429,
                    type: 'daily-budget-exceeded',
                    title: 'Daily AI Quota Exceeded',
                    detail: budget.message,
                    code: budget.code,
                    retryAfterSec: 3600,
                    instance,
                    traceId,
                },
                guard.rateHeaders
            );
            return;
        }

        const ai = options.aiClientOverride || getAiClient(req);
        const abortController = new AbortController();
        const timeoutTimer = setTimeout(() => abortController.abort(), TRANSCRIBE_TIMEOUT_MS);

        const transcribePrompt =
            parsedBody.data.language === 'fa-IR'
                ? 'دقیقاً گفتار داخل این فایل صوتی را به زبان فارسی روان (محاوره‌ای یا رسمی مطابق لحن گوینده) با رعایت علائم نگارشی بنویس. اگر عبارات انگلیسی علمی یا روزمره هم گفت، دقیقاً بنویس. هیچ توضیح اضافه‌ای اضافه نکن و فقط متن پیاده‌سازی‌شده را برگردان.'
                : 'Transcribe the speech in this audio accurately in its spoken language, preserving natural punctuation. Return only the transcribed text without extra commentary.';

        try {
            const { result: response, modelUsed } = await withCandidateListFallback(
                ALLOWED_TRANSCRIBE_MODELS,
                (activeModel) =>
                    ai.models.generateContent({
                        model: activeModel,
                        contents: {
                            parts: [audioCheck.part, { text: transcribePrompt }],
                        },
                        config: {
                            abortSignal: abortController.signal,
                        },
                    }),
                abortController.signal
            );

            const safeText = redactPiiAndSecrets(String(response?.text ?? '').trim());
            const payload = { text: safeText, modelUsed, traceId };
            appendAuditEvent({
                event: 'ai_transcribe_completed',
                actorUid: guard.auth.uid,
                traceId,
                status: 'ok',
                details: { model: modelUsed, mime: audioCheck.canonicalMime, bytes: audioCheck.estimatedBytes },
            });
            sendJson(res, 200, payload, guard.rateHeaders);
        } finally {
            clearTimeout(timeoutTimer);
        }
    } catch (err) {
        handleGeminiError(res, err, traceId, instance);
    }
}

