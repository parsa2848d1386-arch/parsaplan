import { z } from 'zod';
import {
    appendAuditEvent,
    applyApiSecurityHeaders,
    applyCorsOriginHeader,
    authenticateApiRequest,
    checkDistributedRateLimit,
    generateTraceId,
    getTrustedClientIp,
    handleCorsPreflight,
    sendJson,
    sendProblem,
    validateOrigin,
} from './securityCore.js';

/**
 * Real-Time Anti-Fraud Engine for Leaderboard & Study Rooms (Domain 5 — Azar 1405)
 * Synchronous risk scoring (<50ms budget):
 * - Three-way decision: 'allow' | 'review' | 'block' with transparent reason_codes
 * - Deterministic XP <-> Level parity check
 * - Velocity & Plausibility check against realistic daily ceilings
 * - Strict rejection of anonymous/unverified accounts on public competitive endpoints
 */

const BASE_XP_PER_LEVEL = 200;
const XP_MULTIPLIER = 150;
const MAX_LEVEL = 100;
const MAX_REALISTIC_DAILY_STUDY_SECONDS = 16 * 3600; // 57,600s (16h/day cap)
const MAX_SINGLE_SYNC_XP_JUMP = 5_000;

const velocityHistory = new Map();

export function computeExpectedLevel(totalXp) {
    let level = 1;
    let xp = Math.max(0, Math.floor(Number(totalXp) || 0));
    while (level < MAX_LEVEL) {
        const required = BASE_XP_PER_LEVEL + level * XP_MULTIPLIER;
        if (xp >= required) {
            xp -= required;
            level += 1;
        } else {
            break;
        }
    }
    return level;
}

export const gamificationClaimSchema = z.object({
    xp: z.number().finite().min(0).max(5_000_000),
    level: z.number().int().min(1).max(MAX_LEVEL),
    progress: z.number().finite().min(0).max(100),
    tasksCompleted: z.number().int().min(0).max(100_000),
    totalTasks: z.number().int().min(0).max(100_000),
    examAverage: z.number().finite().min(0).max(100),
    dailyStudySeconds: z.number().finite().min(0).max(86_400).optional().default(0),
    totalFocusMinutes: z.number().finite().min(0).max(1_000_000).optional().default(0),
    streakDays: z.number().int().min(0).max(3650).optional().default(0),
});

export function evaluateGamificationRisk({ uid, isAnonymous, claim, nowMs = Date.now() }) {
    const reasonCodes = [];
    let riskScore = 0;

    if (isAnonymous) {
        reasonCodes.push('ANONYMOUS_ACCOUNT_DISALLOWED');
        riskScore += 100;
    }

    const parsed = gamificationClaimSchema.safeParse(claim);
    if (!parsed.success) {
        return {
            decision: 'block',
            riskScore: 100,
            reasonCodes: ['SCHEMA_VALIDATION_FAILED'],
            sanitizedClaim: null,
        };
    }

    const data = parsed.data;

    // 1. Deterministic Level <-> XP parity
    const expectedLevel = computeExpectedLevel(data.xp);
    if (data.level !== expectedLevel) {
        reasonCodes.push('LEVEL_XP_MISMATCH');
        riskScore += 65;
    }

    // 2. Task count consistency
    if (data.tasksCompleted > data.totalTasks) {
        reasonCodes.push('COMPLETED_EXCEEDS_TOTAL_TASKS');
        riskScore += 70;
    }

    // 3. Progress consistency
    if (data.totalTasks > 0) {
        const expectedProgress = Math.round((data.tasksCompleted / data.totalTasks) * 100);
        if (Math.abs(data.progress - expectedProgress) > 3) {
            reasonCodes.push('PROGRESS_RATIO_MISMATCH');
            riskScore += 40;
        }
    } else if (data.progress > 0) {
        reasonCodes.push('NONZERO_PROGRESS_WITHOUT_TASKS');
        riskScore += 50;
    }

    // 4. Daily study seconds physical plausibility (max 16h/day)
    if (data.dailyStudySeconds > MAX_REALISTIC_DAILY_STUDY_SECONDS) {
        reasonCodes.push('DAILY_STUDY_SECONDS_EXCEEDS_HUMAN_CAP');
        riskScore += 80;
    }

    // 5. XP plausibility ceiling vs real activity
    const maxPlausibleXp =
        data.tasksCompleted * 500 +
        Math.max(data.totalFocusMinutes, Math.ceil(data.dailyStudySeconds / 60)) * 5 +
        data.streakDays * 250 +
        2_500;
    if (data.xp > maxPlausibleXp) {
        reasonCodes.push('XP_EXCEEDS_ACTIVITY_CEILING');
        riskScore += 85;
    }

    // 6. Velocity anomaly detection (rapid XP jumps within sliding window)
    const prev = velocityHistory.get(uid);
    if (prev) {
        const elapsedSec = Math.max(1, (nowMs - prev.ts) / 1000);
        const xpDelta = data.xp - prev.xp;
        if (xpDelta > MAX_SINGLE_SYNC_XP_JUMP && elapsedSec < 3600) {
            reasonCodes.push('XP_VELOCITY_ANOMALY');
            riskScore += 80;
        } else if (xpDelta > 1200 && elapsedSec < 60) {
            reasonCodes.push('XP_BURST_REVIEW');
            riskScore += 45;
        }
    }

    const decision = riskScore >= 70 ? 'block' : riskScore >= 35 ? 'review' : 'allow';

    if (decision !== 'block') {
        velocityHistory.set(uid, { xp: data.xp, ts: nowMs });
        if (velocityHistory.size > 5000) {
            const firstKey = velocityHistory.keys().next().value;
            if (firstKey) velocityHistory.delete(firstKey);
        }
    }

    return {
        decision,
        riskScore: Math.min(100, riskScore),
        reasonCodes,
        sanitizedClaim:
            decision === 'block'
                ? null
                : {
                      ...data,
                      level: expectedLevel,
                      dailyStudySeconds: Math.min(MAX_REALISTIC_DAILY_STUDY_SECONDS, Math.round(data.dailyStudySeconds)),
                  },
    };
}

export function resetAntiFraudStateForTests() {
    velocityHistory.clear();
}

async function readJsonBody(req) {
    if (req?.body && typeof req.body === 'object' && !Array.isArray(req.body) && !Buffer.isBuffer(req.body)) {
        return req.body;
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

export async function handleGamificationValidate(req, res) {
    const traceId = generateTraceId();
    applyApiSecurityHeaders(res, traceId);

    if (req?.method === 'OPTIONS') {
        handleCorsPreflight(req, res, traceId);
        return;
    }

    if (req?.method && req.method !== 'POST') {
        sendProblem(res, {
            status: 405,
            type: 'method-not-allowed',
            title: 'Method Not Allowed',
            detail: 'فقط متد POST برای این مسیر مجاز است.',
            code: 'METHOD_NOT_ALLOWED',
            instance: '/api/gamification/validate',
            traceId,
        });
        return;
    }

    const originCheck = validateOrigin(req);
    if (!originCheck.ok) {
        sendProblem(res, {
            status: 403,
            type: 'origin-denied',
            title: 'Origin Not Allowed',
            detail: 'مبدأ درخواست مجاز نیست.',
            code: 'ORIGIN_NOT_ALLOWED',
            instance: '/api/gamification/validate',
            traceId,
        });
        return;
    }
    applyCorsOriginHeader(req, res, originCheck);

    const authResult = await authenticateApiRequest(req, { requireNonAnonymous: true });
    if (!authResult.ok) {
        sendProblem(res, {
            status: authResult.status,
            type: 'unauthorized',
            title: authResult.status === 403 ? 'Forbidden' : 'Unauthorized',
            detail:
                authResult.code === 'ANONYMOUS_NOT_ALLOWED'
                    ? 'برای ثبت امتیاز در لیگ عمومی، ابتدا با ایمیل یا حساب گوگل وارد شوید.'
                    : 'برای ثبت امتیاز، احراز هویت معتبر الزامی است.',
            code: authResult.code,
            instance: '/api/gamification/validate',
            traceId,
        });
        return;
    }

    const rate = await checkDistributedRateLimit({
        namespace: 'gamification',
        identityKey: authResult.authenticated ? authResult.uid : getTrustedClientIp(req),
        limitPerMinute: 10,
        limitPerHour: 120,
        failClosed: true,
    });

    if (!rate.allowed) {
        sendProblem(
            res,
            {
                status: 429,
                type: 'rate-limited',
                title: 'Too Many Requests',
                detail: rate.message,
                code: rate.code,
                retryAfterSec: rate.retryAfterSec,
                instance: '/api/gamification/validate',
                traceId,
            },
            rate.headers
        );
        return;
    }

    const body = await readJsonBody(req);
    const evaluation = evaluateGamificationRisk({
        uid: authResult.uid,
        isAnonymous: authResult.isAnonymous,
        claim: body,
    });

    appendAuditEvent({
        event: 'gamification_risk_evaluated',
        actorUid: authResult.uid,
        traceId,
        status: evaluation.decision,
        details: {
            riskScore: evaluation.riskScore,
            reasonCodes: evaluation.reasonCodes,
        },
    });

    if (evaluation.decision === 'block') {
        sendProblem(
            res,
            {
                status: 422,
                type: 'anti-fraud-blocked',
                title: 'Gamification Claim Rejected',
                detail: 'مقادیر امتیاز یا زمان مطالعه ارسالی با الگوی واقعی فعالیت سازگار نیست و مسدود شد.',
                code: 'ANTI_FRAUD_BLOCKED',
                instance: '/api/gamification/validate',
                traceId,
                errors: evaluation.reasonCodes.map((reason) => ({ pointer: '/claim', reason })),
            },
            rate.headers
        );
        return;
    }

    sendJson(
        res,
        200,
        {
            decision: evaluation.decision,
            riskScore: evaluation.riskScore,
            reasonCodes: evaluation.reasonCodes,
            sanitizedClaim: evaluation.sanitizedClaim,
            traceId,
        },
        rate.headers
    );
}
