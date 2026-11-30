import crypto from 'node:crypto';

/**
 * ParsaPlan Production Security Core (Azar 1405 / Nov 2026)
 * Shared identically across Vercel Serverless (/api/*) and Express (server.ts).
 *
 * Implements:
 * - RFC 9457 Problem Details (application/problem+json) with traceId
 * - Firebase ID Token RS256 JWKS verification (zero-IAM, Spark-plan compatible, Fail-Closed)
 * - Trusted Edge IP extraction (anti X-Forwarded-For spoofing)
 * - Distributed Sliding-Window Rate Limiter (Upstash Redis REST + fail-closed/fallback)
 * - Atomic Idempotency-Key guard (IETF draft-09: payload hash, 409/422/replay)
 * - Structured JSON Telemetry with automatic PII/Secret redaction
 * - Tamper-evident Hash-Chained Audit Log (A09:2025)
 * - Circuit Breaker for upstream resilience (SRE)
 */

const GOOGLE_CERTS_URL =
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

const DEFAULT_FIREBASE_PROJECT_ID =
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    process.env.VITE_FIREBASE_PROJECT_ID?.trim() ||
    'smart-planer-2';

let cachedCerts = null;
let cachedCertsExpiresAt = 0;

// --- TRACE ID & SAFE TIMING ---
export function generateTraceId() {
    return `tr_${crypto.randomBytes(12).toString('hex')}`;
}

export function timingSafeEqualStr(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

// --- PII & SECRET REDACTION (A09:2025 / LLM02:2026) ---
const SECRET_PATTERNS = [
    /\bAIza[0-9A-Za-z\-_]{20,}\b/g,
    /\bsk-[0-9A-Za-z\-_]{16,}\b/g,
    /\bgh[pousr]_[0-9A-Za-z]{20,}\b/g,
    /\beyJ[A-Za-z0-9\-_]{10,}\.[A-Za-z0-9\-_]{10,}\.[A-Za-z0-9\-_]{10,}\b/g,
    /-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+PRIVATE KEY-----/g,
    /\bBearer\s+[A-Za-z0-9\-._~+/]+=*\b/gi,
];

const PII_PATTERNS = [
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    /(?:\+98|0098|0)9\d{9}\b/g,
    /\b\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}\b/g,
];

export function redactSecrets(text) {
    if (typeof text !== 'string') return '';
    let out = text;
    for (const pattern of SECRET_PATTERNS) {
        out = out.replace(pattern, '[REDACTED_SECRET]');
    }
    return out;
}

export function redactPiiAndSecrets(text) {
    if (typeof text !== 'string') return '';
    let out = redactSecrets(text);
    for (const pattern of PII_PATTERNS) {
        out = out.replace(pattern, '[REDACTED_PII]');
    }
    return out;
}

export function sanitizeLogValue(val, depth = 0) {
    if (depth > 4) return '[MAX_DEPTH]';
    if (val === null || val === undefined) return val;
    if (typeof val === 'string') return redactPiiAndSecrets(val).slice(0, 500);
    if (typeof val === 'number' || typeof val === 'boolean') return val;
    if (Array.isArray(val)) return val.slice(0, 20).map((item) => sanitizeLogValue(item, depth + 1));
    if (typeof val === 'object') {
        const clean = {};
        for (const [k, v] of Object.entries(val)) {
            if (/pass|secret|token|authorization|apikey|api_key|cookie|credential/i.test(k)) {
                clean[k] = '[REDACTED]';
            } else {
                clean[k] = sanitizeLogValue(v, depth + 1);
            }
        }
        return clean;
    }
    return String(val);
}

export function logStructured(level, event, meta = {}) {
    if (process.env.NODE_ENV === 'test' && process.env.ENABLE_TEST_LOGS !== 'true') {
        return;
    }
    const entry = {
        ts: new Date().toISOString(),
        level,
        service: 'parsaplan-api',
        event,
        ...sanitizeLogValue(meta),
    };
    const line = JSON.stringify(entry);
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.info(line);
}

// --- TAMPER-EVIDENT HASH-CHAINED AUDIT LOG (A09:2025) ---
const auditChain = [];
const MAX_AUDIT_ENTRIES = 1000;
const GENESIS_HASH = '0'.repeat(64);

function canonicalize(obj) {
    if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
    if (Array.isArray(obj)) return `[${obj.map(canonicalize).join(',')}]`;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`).join(',')}}`;
}

export function computeAuditHash(prevHash, recordBody) {
    return crypto
        .createHash('sha256')
        .update(`${prevHash}|${canonicalize(recordBody)}`, 'utf8')
        .digest('hex');
}

export function appendAuditEvent({ event, actorUid = 'anonymous', traceId, status, details = {} }) {
    const prev = auditChain.length > 0 ? auditChain[auditChain.length - 1] : null;
    const prevHash = prev ? prev.rowHash : GENESIS_HASH;
    const seq = prev ? prev.seq + 1 : 1;
    const body = {
        seq,
        ts: Date.now(),
        event: String(event).slice(0, 80),
        actorUid: String(actorUid || 'anonymous').slice(0, 128),
        traceId: String(traceId || generateTraceId()).slice(0, 64),
        status: String(status || 'ok').slice(0, 40),
        details: sanitizeLogValue(details),
    };
    const rowHash = computeAuditHash(prevHash, body);
    const entry = { ...body, prevHash, rowHash };
    auditChain.push(entry);
    if (auditChain.length > MAX_AUDIT_ENTRIES) {
        auditChain.shift();
    }
    return entry;
}

export function verifyAuditChain(entries = auditChain) {
    if (!Array.isArray(entries) || entries.length === 0) {
        return { valid: true, checked: 0 };
    }
    for (let i = 0; i < entries.length; i++) {
        const current = entries[i];
        const expectedPrev = i === 0 ? current.prevHash : entries[i - 1].rowHash;
        if (i === 0 && current.seq === 1 && current.prevHash !== GENESIS_HASH) {
            return { valid: false, brokenAtSeq: current.seq, reason: 'genesis_hash_mismatch' };
        }
        if (current.prevHash !== expectedPrev) {
            return { valid: false, brokenAtSeq: current.seq, reason: 'prev_hash_broken' };
        }
        const { prevHash, rowHash, ...body } = current;
        const recomputed = computeAuditHash(prevHash, body);
        if (!timingSafeEqualStr(rowHash, recomputed)) {
            return { valid: false, brokenAtSeq: current.seq, reason: 'row_hash_tampered' };
        }
    }
    return { valid: true, checked: entries.length };
}

export function getAuditChainSnapshot() {
    return auditChain.map((e) => ({ ...e }));
}

export function resetAuditChainForTests() {
    auditChain.length = 0;
}

// --- API SECURITY HEADERS & STRICT ORIGIN CHECK (A02:2025 / CSRF) ---
export function applyApiSecurityHeaders(res, traceId) {
    if (!res || typeof res.setHeader !== 'function') return;
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Vary', 'Origin, Authorization');
    if (traceId) {
        res.setHeader('X-Trace-Id', traceId);
    }
}

function getAllowedOrigins(req) {
    const allowed = new Set();
    const hostHeader = req?.headers?.['x-forwarded-host'] || req?.headers?.host;
    const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
    if (host && typeof host === 'string') {
        const cleanHost = host.split(',')[0].trim().toLowerCase();
        allowed.add(`https://${cleanHost}`);
        allowed.add(`http://${cleanHost}`);
    }
    if (process.env.VERCEL_URL) {
        allowed.add(`https://${process.env.VERCEL_URL.trim().toLowerCase()}`);
    }
    const envOrigins = (process.env.ALLOWED_ORIGINS || '').split(',');
    for (const raw of envOrigins) {
        const clean = raw.trim().toLowerCase().replace(/\/+$/, '');
        if (clean) allowed.add(clean);
    }
    return allowed;
}

export function validateOrigin(req) {
    const originHeader = req?.headers?.origin;
    const origin = (Array.isArray(originHeader) ? originHeader[0] : originHeader || '').trim();
    if (!origin) {
        // Same-origin non-browser or server-to-server requests have no Origin header
        return { ok: true };
    }
    let normalized;
    try {
        const parsed = new URL(origin);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            return { ok: false, reason: 'invalid_origin_protocol' };
        }
        normalized = `${parsed.protocol}//${parsed.host}`.toLowerCase();
    } catch {
        return { ok: false, reason: 'malformed_origin' };
    }

    const allowed = getAllowedOrigins(req);
    if (allowed.size === 0 || allowed.has(normalized)) {
        return { ok: true, origin: normalized };
    }
    // Allow AI Studio preview and Vercel deployments only if explicitly on same host
    return { ok: false, reason: 'origin_not_allowed', origin: normalized };
}

export function applyCorsOriginHeader(req, res, originCheck) {
    if (!res || typeof res.setHeader !== 'function') return;
    if (originCheck?.ok && originCheck.origin) {
        res.setHeader('Access-Control-Allow-Origin', originCheck.origin);
        res.setHeader('Access-Control-Allow-Credentials', 'false');
    }
}

export function handleCorsPreflight(req, res, traceId = generateTraceId()) {
    const originCheck = validateOrigin(req);
    if (!originCheck.ok) {
        sendProblem(res, {
            status: 403,
            type: 'origin-denied',
            title: 'Origin Not Allowed',
            detail: 'مبدأ درخواست مجاز نیست.',
            code: 'ORIGIN_NOT_ALLOWED',
            instance: req?.url || '/api',
            traceId,
        });
        return;
    }
    if (originCheck.origin && typeof res.setHeader === 'function') {
        res.setHeader('Access-Control-Allow-Origin', originCheck.origin);
    }
    if (typeof res.setHeader === 'function') {
        res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key');
        res.setHeader('Access-Control-Max-Age', '600');
    }
    res.statusCode = 204;
    if (typeof res.end === 'function') {
        res.end();
    }
}

// --- RFC 9457 PROBLEM DETAILS & JSON RESPONSES ---
export function sendJson(res, statusCode, payload, extraHeaders = {}) {
    if (res && typeof res.setHeader === 'function') {
        for (const [k, v] of Object.entries(extraHeaders)) {
            if (v !== undefined && v !== null) res.setHeader(k, String(v));
        }
    }
    if (res && typeof res.status === 'function' && typeof res.json === 'function') {
        res.status(statusCode).json(payload);
        return;
    }
    res.statusCode = statusCode;
    if (res && typeof res.setHeader === 'function') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    res.end(JSON.stringify(payload));
}

export function sendProblem(
    res,
    {
        status = 500,
        type = 'about:blank',
        title = 'Request Failed',
        detail = 'خطایی در پردازش درخواست رخ داد.',
        code = 'INTERNAL_ERROR',
        instance,
        traceId = generateTraceId(),
        retryAfterSec,
        errors,
    },
    extraHeaders = {}
) {
    const headers = {
        'Content-Type': 'application/problem+json; charset=utf-8',
        'X-Trace-Id': traceId,
        ...(retryAfterSec ? { 'Retry-After': String(Math.max(1, Math.ceil(retryAfterSec))) } : {}),
        ...extraHeaders,
    };
    const problemPayload = {
        type: type.startsWith('http') || type === 'about:blank' ? type : `https://parsaplan.app/problems/${type}`,
        title,
        status,
        detail,
        error: detail, // Backward-compatible alias for existing ParsaPlan clients
        code,
        traceId,
        ...(instance ? { instance } : {}),
        ...(retryAfterSec !== undefined ? { retryAfterSec } : {}),
        ...(Array.isArray(errors) && errors.length > 0 ? { errors } : {}),
    };

    if (res && typeof res.setHeader === 'function') {
        for (const [k, v] of Object.entries(headers)) {
            res.setHeader(k, String(v));
        }
    }
    if (res && typeof res.status === 'function' && typeof res.json === 'function') {
        res.status(status).json(problemPayload);
        return;
    }
    res.statusCode = status;
    res.end(JSON.stringify(problemPayload));
}

// --- TRUSTED CLIENT IP (ANTI X-FORWARDED-FOR SPOOFING) ---
export function getTrustedClientIp(req) {
    const isVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
    if (isVercel) {
        const vercelIp = req?.headers?.['x-vercel-forwarded-for'] || req?.headers?.['x-real-ip'];
        if (typeof vercelIp === 'string' && vercelIp.trim()) {
            return vercelIp.split(',')[0].trim();
        }
    }
    if (process.env.TRUST_PROXY_HEADER === 'true') {
        const realIp = req?.headers?.['x-real-ip'];
        if (typeof realIp === 'string' && realIp.trim()) {
            return realIp.split(',')[0].trim();
        }
    }
    const socketAddr = req?.socket?.remoteAddress || req?.ip || '';
    if (typeof socketAddr === 'string' && socketAddr.trim()) {
        return socketAddr.trim();
    }
    return '127.0.0.1';
}

// --- FIREBASE ID TOKEN VERIFIER (RS256 JWKS, ZERO-IAM, FAIL-CLOSED) ---
function base64UrlDecode(segment) {
    const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (normalized.length % 4)) % 4;
    return Buffer.from(normalized + '='.repeat(padLen), 'base64');
}

async function fetchGooglePublicCerts(customCerts) {
    if (customCerts && typeof customCerts === 'object') {
        return customCerts;
    }
    const now = Date.now();
    if (cachedCerts && now < cachedCertsExpiresAt) {
        return cachedCerts;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
        const resp = await fetch(GOOGLE_CERTS_URL, {
            method: 'GET',
            signal: controller.signal,
            headers: { Accept: 'application/json' },
        });
        if (!resp.ok) {
            throw new Error(`GOOGLE_CERTS_HTTP_${resp.status}`);
        }
        const certs = await resp.json();
        const cc = resp.headers.get('cache-control') || '';
        const match = cc.match(/max-age=(\d+)/i);
        const maxAgeSec = match ? Math.min(21600, Math.max(60, Number(match[1]))) : 3600;
        cachedCerts = certs;
        cachedCertsExpiresAt = now + maxAgeSec * 1000;
        return certs;
    } finally {
        clearTimeout(timeout);
    }
}

export async function verifyFirebaseIdToken(token, options = {}) {
    if (typeof token !== 'string' || !token.trim()) {
        return { ok: false, reason: 'missing_token' };
    }
    const parts = token.trim().split('.');
    if (parts.length !== 3) {
        return { ok: false, reason: 'malformed_jwt' };
    }
    const [headerB64, payloadB64, sigB64] = parts;

    let header;
    let payload;
    try {
        header = JSON.parse(base64UrlDecode(headerB64).toString('utf8'));
        payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));
    } catch {
        return { ok: false, reason: 'invalid_jwt_encoding' };
    }

    // Strict algorithm pinning — reject alg=none, HS256, etc.
    if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
        return { ok: false, reason: 'unsupported_jwt_alg' };
    }

    const projectId = options.projectId || DEFAULT_FIREBASE_PROJECT_ID;
    const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);

    if (typeof payload?.sub !== 'string' || payload.sub.length < 1 || payload.sub.length > 128) {
        return { ok: false, reason: 'invalid_sub' };
    }
    if (payload.aud !== projectId) {
        return { ok: false, reason: 'invalid_aud' };
    }
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
        return { ok: false, reason: 'invalid_iss' };
    }
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
        return { ok: false, reason: 'token_expired' };
    }
    if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
        return { ok: false, reason: 'invalid_iat' };
    }
    if (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + 300) {
        return { ok: false, reason: 'invalid_auth_time' };
    }

    let certs;
    try {
        certs = await fetchGooglePublicCerts(options.certsOverride);
    } catch {
        return { ok: false, reason: 'jwks_unavailable' };
    }

    const certPem = certs?.[header.kid];
    if (!certPem || typeof certPem !== 'string') {
        return { ok: false, reason: 'unknown_kid' };
    }

    try {
        const verifier = crypto.createVerify('RSA-SHA256');
        verifier.update(`${headerB64}.${payloadB64}`);
        verifier.end();
        const sigBuf = base64UrlDecode(sigB64);
        const isValid = verifier.verify(certPem, sigBuf);
        if (!isValid) {
            return { ok: false, reason: 'invalid_signature' };
        }
    } catch {
        return { ok: false, reason: 'signature_verification_error' };
    }

    const signInProvider = payload?.firebase?.sign_in_provider || 'unknown';
    return {
        ok: true,
        uid: payload.sub,
        email: typeof payload.email === 'string' ? payload.email : undefined,
        emailVerified: Boolean(payload.email_verified),
        signInProvider,
        isAnonymous: signInProvider === 'anonymous',
    };
}

export function isProductionRuntime() {
    return (
        process.env.NODE_ENV === 'production' ||
        process.env.VERCEL_ENV === 'production' ||
        process.env.REQUIRE_AUTH_FOR_AI === 'true'
    );
}

export async function authenticateApiRequest(req, options = {}) {
    const authHeaderRaw = req?.headers?.authorization || req?.headers?.Authorization;
    const authHeader = Array.isArray(authHeaderRaw) ? authHeaderRaw[0] : authHeaderRaw;

    if (typeof authHeader === 'string' && authHeader.trim().length > 0) {
        const match = authHeader.trim().match(/^Bearer\s+(.+)$/i);
        if (!match) {
            return { ok: false, status: 401, code: 'INVALID_AUTH_HEADER', reason: 'malformed_bearer' };
        }
        const verified = await verifyFirebaseIdToken(match[1], options);
        if (!verified.ok) {
            return { ok: false, status: 401, code: 'INVALID_ID_TOKEN', reason: verified.reason };
        }
        if (options.requireNonAnonymous && verified.isAnonymous) {
            return {
                ok: false,
                status: 403,
                code: 'ANONYMOUS_NOT_ALLOWED',
                reason: 'anonymous_account_restricted',
            };
        }
        return {
            ok: true,
            authenticated: true,
            uid: verified.uid,
            isAnonymous: verified.isAnonymous,
            signInProvider: verified.signInProvider,
        };
    }

    const requireAuth = options.requireAuth ?? isProductionRuntime();
    if (requireAuth) {
        return { ok: false, status: 401, code: 'AUTH_REQUIRED', reason: 'missing_bearer_token' };
    }

    // Controlled dev/preview guest identity keyed strictly on trusted IP
    return {
        ok: true,
        authenticated: false,
        uid: `guest:${getTrustedClientIp(req)}`,
        isAnonymous: true,
        signInProvider: 'guest_preview',
    };
}

// --- DISTRIBUTED RATE LIMITER (UPSTASH REDIS REST + SLIDING WINDOW FALLBACK) ---
const localRateBuckets = new Map();
const localDailyBudgets = new Map();

function getUtcDayKey() {
    return new Date().toISOString().slice(0, 10);
}

async function runUpstashWindowIncr(key, windowSec, limit, weight = 1) {
    const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
    const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
    if (!url || !token) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    try {
        // Atomic Lua script using REDIS TIME for clock-skew-free sliding window
        const lua = `
            local key = KEYS[1]
            local limit = tonumber(ARGV[1])
            local window = tonumber(ARGV[2])
            local weight = tonumber(ARGV[3])
            local now = redis.call('TIME')[1]
            local bucket = math.floor(now / window)
            local fullKey = key .. ':' .. bucket
            local current = redis.call('INCRBY', fullKey, weight)
            if current == weight then
                redis.call('EXPIRE', fullKey, window + 2)
            end
            local ttl = redis.call('TTL', fullKey)
            return {current, limit, ttl}
        `;
        const resp = await fetch(`${url.replace(/\/+$/, '')}/eval`, {
            method: 'POST',
            signal: controller.signal,
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify([lua, 1, key, limit, windowSec, weight]),
        });
        if (!resp.ok) throw new Error(`UPSTASH_HTTP_${resp.status}`);
        const json = await resp.json();
        if (!Array.isArray(json?.result)) throw new Error('UPSTASH_MALFORMED');
        const [current, maxLimit, ttl] = json.result.map(Number);
        return {
            allowed: current <= maxLimit,
            remaining: Math.max(0, maxLimit - current),
            limit: maxLimit,
            resetSec: Math.max(1, ttl || windowSec),
        };
    } finally {
        clearTimeout(timer);
    }
}

function checkLocalSlidingWindow(key, windowMs, limit, weight = 1) {
    const now = Date.now();
    const list = (localRateBuckets.get(key) || []).filter((entry) => now - entry.ts < windowMs);
    const used = list.reduce((sum, item) => sum + item.w, 0);

    if (used + weight > limit) {
        const oldest = list[0]?.ts ?? now;
        const resetSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
        localRateBuckets.set(key, list);
        return { allowed: false, remaining: 0, limit, resetSec };
    }

    list.push({ ts: now, w: weight });
    localRateBuckets.set(key, list);

    if (localRateBuckets.size > 2000) {
        for (const [k, entries] of localRateBuckets.entries()) {
            if (entries.length === 0 || now - entries[entries.length - 1].ts >= windowMs) {
                localRateBuckets.delete(k);
            }
        }
    }

    return {
        allowed: true,
        remaining: Math.max(0, limit - (used + weight)),
        limit,
        resetSec: Math.ceil(windowMs / 1000),
    };
}

export async function checkDistributedRateLimit({
    namespace,
    identityKey,
    limitPerMinute = 12,
    limitPerHour = 100,
    weight = 1,
    failClosed = false,
}) {
    const safeKey = `rl:${namespace}:${identityKey}`;
    const hasUpstash = Boolean(
        process.env.UPSTASH_REDIS_REST_URL?.trim() && process.env.UPSTASH_REDIS_REST_TOKEN?.trim()
    );

    if (hasUpstash) {
        try {
            const minRes = await runUpstashWindowIncr(`${safeKey}:m`, 60, limitPerMinute, weight);
            if (minRes && !minRes.allowed) {
                const jitter = Math.floor(Math.random() * 3);
                return {
                    allowed: false,
                    code: 'RATE_LIMITED',
                    retryAfterSec: minRes.resetSec + jitter,
                    headers: {
                        'RateLimit-Limit': String(minRes.limit),
                        'RateLimit-Remaining': '0',
                        'RateLimit-Reset': String(minRes.resetSec),
                    },
                    message: `تعداد درخواست‌های شما در این دقیقه زیاد بود. لطفاً ${minRes.resetSec} ثانیه دیگر تلاش کنید.`,
                };
            }
            const hrRes = await runUpstashWindowIncr(`${safeKey}:h`, 3600, limitPerHour, weight);
            if (hrRes && !hrRes.allowed) {
                return {
                    allowed: false,
                    code: 'RATE_LIMITED_HOURLY',
                    retryAfterSec: hrRes.resetSec,
                    headers: {
                        'RateLimit-Limit': String(hrRes.limit),
                        'RateLimit-Remaining': '0',
                        'RateLimit-Reset': String(hrRes.resetSec),
                    },
                    message: 'سقف استفاده ساعتی پر شده است. لطفاً کمی بعد دوباره تلاش کنید.',
                };
            }
            return {
                allowed: true,
                headers: {
                    'RateLimit-Limit': String(minRes?.limit ?? limitPerMinute),
                    'RateLimit-Remaining': String(minRes?.remaining ?? limitPerMinute),
                    'RateLimit-Reset': String(minRes?.resetSec ?? 60),
                },
            };
        } catch (err) {
            logStructured('warn', 'rate_limit_upstash_error', {
                namespace,
                error: err instanceof Error ? err.message : String(err),
                failClosed,
            });
            if (failClosed) {
                return {
                    allowed: false,
                    code: 'RATE_LIMITER_UNAVAILABLE',
                    retryAfterSec: 15,
                    headers: {},
                    message: 'سرویس کنترل نرخ موقتاً در دسترس نیست. لطفاً چند لحظه بعد تلاش کنید.',
                };
            }
        }
    }

    const minLocal = checkLocalSlidingWindow(`${safeKey}:m`, 60_000, limitPerMinute, weight);
    if (!minLocal.allowed) {
        return {
            allowed: false,
            code: 'RATE_LIMITED',
            retryAfterSec: minLocal.resetSec,
            headers: {
                'RateLimit-Limit': String(minLocal.limit),
                'RateLimit-Remaining': '0',
                'RateLimit-Reset': String(minLocal.resetSec),
            },
            message: `تعداد درخواست‌های شما در این دقیقه زیاد بود. لطفاً ${minLocal.resetSec} ثانیه دیگر تلاش کنید.`,
        };
    }

    const hrLocal = checkLocalSlidingWindow(`${safeKey}:h`, 3_600_000, limitPerHour, weight);
    if (!hrLocal.allowed) {
        return {
            allowed: false,
            code: 'RATE_LIMITED_HOURLY',
            retryAfterSec: hrLocal.resetSec,
            headers: {
                'RateLimit-Limit': String(hrLocal.limit),
                'RateLimit-Remaining': '0',
                'RateLimit-Reset': String(hrLocal.resetSec),
            },
            message: 'سقف استفاده ساعتی پر شده است. لطفاً کمی بعد دوباره تلاش کنید.',
        };
    }

    return {
        allowed: true,
        headers: {
            'RateLimit-Limit': String(minLocal.limit),
            'RateLimit-Remaining': String(minLocal.remaining),
            'RateLimit-Reset': String(minLocal.resetSec),
        },
    };
}

// --- DENIAL OF WALLET DAILY BUDGET GUARD (LLM06:2026) ---
export function consumeDailyAiBudget({ identityKey, estimatedTokens, userDailyCap = 120_000, globalDailyCap = 2_500_000 }) {
    const day = getUtcDayKey();
    const userKey = `u:${day}:${identityKey}`;
    const globalKey = `g:${day}`;

    const userUsed = localDailyBudgets.get(userKey) || 0;
    const globalUsed = localDailyBudgets.get(globalKey) || 0;

    if (userUsed + estimatedTokens > userDailyCap) {
        return {
            allowed: false,
            code: 'USER_DAILY_BUDGET_EXCEEDED',
            message: 'سقف مصرف روزانه هوش مصنوعی حساب شما تکمیل شده است. فردا دوباره تلاش کنید.',
        };
    }
    if (globalUsed + estimatedTokens > globalDailyCap) {
        return {
            allowed: false,
            code: 'GLOBAL_DAILY_BUDGET_EXCEEDED',
            message: 'سقف مصرف روزانه سرویس هوش مصنوعی موقتاً تکمیل شده است.',
        };
    }

    localDailyBudgets.set(userKey, userUsed + estimatedTokens);
    localDailyBudgets.set(globalKey, globalUsed + estimatedTokens);

    if (localDailyBudgets.size > 5000) {
        for (const k of localDailyBudgets.keys()) {
            if (!k.includes(day)) localDailyBudgets.delete(k);
        }
    }
    return { allowed: true, remainingUserTokens: userDailyCap - (userUsed + estimatedTokens) };
}

function getUpstashConfig() {
    const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
    const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
    if (!url || !token) return null;
    return { url: url.replace(/\/+$/, ''), token };
}

async function runUpstashCommand(commandArray, timeoutMs = 1500) {
    const cfg = getUpstashConfig();
    if (!cfg) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const resp = await fetch(cfg.url, {
            method: 'POST',
            signal: controller.signal,
            headers: {
                Authorization: `Bearer ${cfg.token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(commandArray),
        });
        if (!resp.ok) throw new Error(`UPSTASH_HTTP_${resp.status}`);
        const json = await resp.json();
        return json?.result;
    } finally {
        clearTimeout(timer);
    }
}

export async function consumeDistributedDailyAiBudget({
    identityKey,
    estimatedTokens,
    userDailyCap = 120_000,
    globalDailyCap = 2_500_000,
}) {
    const cfg = getUpstashConfig();
    if (cfg) {
        const day = getUtcDayKey();
        const userKey = `ai_budget:u:${day}:${identityKey}`;
        const globalKey = `ai_budget:g:${day}`;
        const lua = `
            local uKey = KEYS[1]
            local gKey = KEYS[2]
            local cost = tonumber(ARGV[1])
            local uCap = tonumber(ARGV[2])
            local gCap = tonumber(ARGV[3])
            local uUsed = tonumber(redis.call('GET', uKey) or '0')
            local gUsed = tonumber(redis.call('GET', gKey) or '0')
            if uUsed + cost > uCap then return {0, 1, uUsed} end
            if gUsed + cost > gCap then return {0, 2, gUsed} end
            local nextU = redis.call('INCRBY', uKey, cost)
            if nextU == cost then redis.call('EXPIRE', uKey, 90000) end
            local nextG = redis.call('INCRBY', gKey, cost)
            if nextG == cost then redis.call('EXPIRE', gKey, 90000) end
            return {1, 0, uCap - nextU}
        `;
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 1500);
            try {
                const resp = await fetch(`${cfg.url}/eval`, {
                    method: 'POST',
                    signal: controller.signal,
                    headers: {
                        Authorization: `Bearer ${cfg.token}`,
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify([lua, 2, userKey, globalKey, estimatedTokens, userDailyCap, globalDailyCap]),
                });
                if (!resp.ok) throw new Error(`UPSTASH_HTTP_${resp.status}`);
                const json = await resp.json();
                if (Array.isArray(json?.result) && json.result.length >= 3) {
                    const [okFlag, reasonFlag, remaining] = json.result.map(Number);
                    if (okFlag === 1) {
                        return { allowed: true, remainingUserTokens: Math.max(0, remaining), backend: 'upstash' };
                    }
                    if (reasonFlag === 2) {
                        return {
                            allowed: false,
                            code: 'GLOBAL_DAILY_BUDGET_EXCEEDED',
                            message: 'سقف مصرف روزانه سرویس هوش مصنوعی موقتاً تکمیل شده است.',
                            backend: 'upstash',
                        };
                    }
                    return {
                        allowed: false,
                        code: 'USER_DAILY_BUDGET_EXCEEDED',
                        message: 'سقف مصرف روزانه هوش مصنوعی حساب شما تکمیل شده است. فردا دوباره تلاش کنید.',
                        backend: 'upstash',
                    };
                }
            } finally {
                clearTimeout(timer);
            }
        } catch (err) {
            logStructured('warn', 'daily_budget_upstash_fallback', {
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    return consumeDailyAiBudget({ identityKey, estimatedTokens, userDailyCap, globalDailyCap });
}

export function resetRateLimitsForTests() {
    localRateBuckets.clear();
    localDailyBudgets.clear();
}

// --- IDEMPOTENCY-KEY STORE (IETF draft-09) ---
const idempotencyStore = new Map();
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const IDEMPOTENCY_KEY_REGEX = /^[a-zA-Z0-9_\-:.]{8,128}$/;

export function hashPayload(payload) {
    return crypto.createHash('sha256').update(canonicalize(payload)).digest('hex');
}

export function beginIdempotency(req, actorKey, payload) {
    const rawKey = req?.headers?.['idempotency-key'] || req?.headers?.['Idempotency-Key'];
    const key = (Array.isArray(rawKey) ? rawKey[0] : rawKey || '').trim();
    if (!key) return { status: 'none' };

    if (!IDEMPOTENCY_KEY_REGEX.test(key)) {
        return {
            status: 'invalid',
            message: 'فرمت هدر Idempotency-Key نامعتبر است (باید ۸ تا ۱۲۸ کاراکتر مجاز باشد).',
        };
    }

    const now = Date.now();
    const compositeKey = `${actorKey}::${key}`;
    const payloadHash = hashPayload(payload);
    const existing = idempotencyStore.get(compositeKey);

    if (existing && now - existing.createdAt < IDEMPOTENCY_TTL_MS) {
        if (!timingSafeEqualStr(existing.payloadHash, payloadHash)) {
            return {
                status: 'mismatch',
                message: 'کلید Idempotency-Key قبلاً با بدنه درخواست متفاوت استفاده شده است.',
            };
        }
        if (existing.state === 'in_progress') {
            return {
                status: 'in_progress',
                message: 'این درخواست هم‌اکنون در حال پردازش است. لطفاً چند لحظه صبر کنید.',
            };
        }
        return {
            status: 'replay',
            responseStatus: existing.responseStatus,
            responseBody: existing.responseBody,
        };
    }

    idempotencyStore.set(compositeKey, {
        state: 'in_progress',
        payloadHash,
        createdAt: now,
    });

    if (idempotencyStore.size > 2000) {
        for (const [k, v] of idempotencyStore.entries()) {
            if (now - v.createdAt >= IDEMPOTENCY_TTL_MS) idempotencyStore.delete(k);
        }
    }

    return { status: 'acquired', compositeKey };
}

export function completeIdempotency(compositeKey, responseStatus, responseBody) {
    if (!compositeKey) return;
    const existing = idempotencyStore.get(compositeKey);
    if (!existing) return;
    idempotencyStore.set(compositeKey, {
        ...existing,
        state: 'completed',
        responseStatus,
        responseBody,
    });
}

export function abortIdempotency(compositeKey) {
    if (!compositeKey) return;
    idempotencyStore.delete(compositeKey);
}

export async function beginDistributedIdempotency(req, actorKey, payload) {
    const rawKey = req?.headers?.['idempotency-key'] || req?.headers?.['Idempotency-Key'];
    const key = (Array.isArray(rawKey) ? rawKey[0] : rawKey || '').trim();
    if (!key) return { status: 'none' };
    if (!IDEMPOTENCY_KEY_REGEX.test(key)) {
        return {
            status: 'invalid',
            message: 'فرمت هدر Idempotency-Key نامعتبر است (باید ۸ تا ۱۲۸ کاراکتر مجاز باشد).',
        };
    }

    const cfg = getUpstashConfig();
    if (cfg) {
        const redisKey = `idem:${actorKey}:${key}`;
        const payloadHash = hashPayload(payload);
        const lockVal = JSON.stringify({ state: 'in_progress', payloadHash, createdAt: Date.now() });
        try {
            const setRes = await runUpstashCommand(['SET', redisKey, lockVal, 'NX', 'PX', String(IDEMPOTENCY_TTL_MS)]);
            if (setRes === 'OK') {
                return { status: 'acquired', compositeKey: redisKey, backend: 'upstash' };
            }
            const rawExisting = await runUpstashCommand(['GET', redisKey]);
            if (typeof rawExisting === 'string') {
                const existing = JSON.parse(rawExisting);
                if (!timingSafeEqualStr(existing.payloadHash, payloadHash)) {
                    return {
                        status: 'mismatch',
                        message: 'کلید Idempotency-Key قبلاً با بدنه درخواست متفاوت استفاده شده است.',
                    };
                }
                if (existing.state === 'in_progress') {
                    return {
                        status: 'in_progress',
                        message: 'این درخواست هم‌اکنون در حال پردازش است. لطفاً چند لحظه صبر کنید.',
                    };
                }
                return {
                    status: 'replay',
                    responseStatus: existing.responseStatus,
                    responseBody: existing.responseBody,
                    backend: 'upstash',
                };
            }
        } catch (err) {
            logStructured('warn', 'idempotency_upstash_fallback', {
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }

    return beginIdempotency(req, actorKey, payload);
}

export async function completeDistributedIdempotency(compositeKey, responseStatus, responseBody, payloadHashHint) {
    if (!compositeKey) return;
    if (getUpstashConfig() && compositeKey.startsWith('idem:')) {
        try {
            const rawExisting = await runUpstashCommand(['GET', compositeKey]);
            const existing = typeof rawExisting === 'string' ? JSON.parse(rawExisting) : {};
            const completedVal = JSON.stringify({
                ...existing,
                payloadHash: existing.payloadHash || payloadHashHint || '',
                state: 'completed',
                responseStatus,
                responseBody,
            });
            await runUpstashCommand(['SET', compositeKey, completedVal, 'XX', 'PX', String(IDEMPOTENCY_TTL_MS)]);
            return;
        } catch (err) {
            logStructured('warn', 'idempotency_complete_upstash_error', {
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    completeIdempotency(compositeKey, responseStatus, responseBody);
}

export async function abortDistributedIdempotency(compositeKey) {
    if (!compositeKey) return;
    if (getUpstashConfig() && compositeKey.startsWith('idem:')) {
        try {
            await runUpstashCommand(['DEL', compositeKey]);
            return;
        } catch {
            // Fall through to local cleanup
        }
    }
    abortIdempotency(compositeKey);
}

export function resetIdempotencyForTests() {
    idempotencyStore.clear();
}

// --- CIRCUIT BREAKER (SRE RESILIENCE) ---
export class CircuitBreaker {
    constructor({ failureThreshold = 5, resetTimeoutMs = 30_000 } = {}) {
        this.failureThreshold = failureThreshold;
        this.resetTimeoutMs = resetTimeoutMs;
        this.consecutiveFailures = 0;
        this.openedAt = 0;
    }

    canRequest(now = Date.now()) {
        if (this.openedAt === 0) return true;
        if (now - this.openedAt >= this.resetTimeoutMs) {
            return true; // Half-open probe
        }
        return false;
    }

    recordSuccess() {
        this.consecutiveFailures = 0;
        this.openedAt = 0;
    }

    recordFailure(now = Date.now()) {
        this.consecutiveFailures += 1;
        if (this.consecutiveFailures >= this.failureThreshold) {
            this.openedAt = now;
        }
    }

    reset() {
        this.consecutiveFailures = 0;
        this.openedAt = 0;
    }
}
