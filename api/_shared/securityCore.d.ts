import type { IncomingMessage, ServerResponse } from 'node:http';

export declare function resolveFirebaseProjectId(override?: string): string;
export declare function generateTraceId(): string;
export declare function timingSafeEqualStr(a: string, b: string): boolean;
export declare function redactSecrets(text: string): string;
export declare function redactPiiAndSecrets(text: string): string;
export declare function sanitizeLogValue(val: unknown, depth?: number): unknown;
export declare function logStructured(level: 'info' | 'warn' | 'error', event: string, meta?: Record<string, unknown>): void;
export declare function computeAuditHash(prevHash: string, recordBody: Record<string, unknown>): string;
export declare function appendAuditEvent(params: {
    event: string;
    actorUid?: string;
    traceId?: string;
    status?: string;
    details?: Record<string, unknown>;
}): {
    seq: number;
    ts: number;
    event: string;
    actorUid: string;
    traceId: string;
    status: string;
    details: unknown;
    prevHash: string;
    rowHash: string;
};
export declare function verifyAuditChain(entries?: unknown[]): {
    valid: boolean;
    checked?: number;
    brokenAtSeq?: number;
    reason?: string;
};
export declare function getAuditChainSnapshot(): Array<Record<string, unknown>>;
export declare function resetAuditChainForTests(): void;
export declare function applyApiSecurityHeaders(res: ServerResponse, traceId?: string): void;
export declare function validateOrigin(req: IncomingMessage): { ok: boolean; reason?: string; origin?: string };
export declare function applyCorsOriginHeader(
    req: IncomingMessage,
    res: ServerResponse,
    originCheck: { ok: boolean; reason?: string; origin?: string }
): void;
export declare function handleCorsPreflight(req: IncomingMessage, res: ServerResponse, traceId?: string): void;
export declare function sendJson(
    res: ServerResponse,
    statusCode: number,
    payload: unknown,
    extraHeaders?: Record<string, string>
): void;
export declare function sendProblem(
    res: ServerResponse,
    problem: {
        status?: number;
        type?: string;
        title?: string;
        detail?: string;
        code?: string;
        instance?: string;
        traceId?: string;
        retryAfterSec?: number;
        errors?: Array<Record<string, unknown>>;
    },
    extraHeaders?: Record<string, string>
): void;
export declare function getTrustedClientIp(req: IncomingMessage & { ip?: string }): string;
export declare function verifyFirebaseIdToken(
    token: string,
    options?: {
        projectId?: string;
        nowMs?: number;
        certsOverride?: Record<string, string>;
    }
): Promise<
    | {
          ok: true;
          uid: string;
          email?: string;
          emailVerified: boolean;
          signInProvider: string;
          isAnonymous: boolean;
      }
    | { ok: false; reason: string }
>;
export declare function isProductionRuntime(): boolean;
export declare function authenticateApiRequest(
    req: IncomingMessage & { ip?: string },
    options?: {
        requireAuth?: boolean;
        requireNonAnonymous?: boolean;
        projectId?: string;
        certsOverride?: Record<string, string>;
    }
): Promise<
    | {
          ok: true;
          authenticated: boolean;
          uid: string;
          isAnonymous: boolean;
          signInProvider: string;
      }
    | { ok: false; status: number; code: string; reason: string }
>;
export declare function checkDistributedRateLimit(params: {
    namespace: string;
    identityKey: string;
    limitPerMinute?: number;
    limitPerHour?: number;
    weight?: number;
    failClosed?: boolean;
}): Promise<{
    allowed: boolean;
    code?: string;
    retryAfterSec?: number;
    headers: Record<string, string>;
    message?: string;
}>;
export declare function consumeDailyAiBudget(params: {
    identityKey: string;
    estimatedTokens: number;
    userDailyCap?: number;
    globalDailyCap?: number;
}): { allowed: boolean; code?: string; message?: string; remainingUserTokens?: number };
export declare function consumeDistributedDailyAiBudget(params: {
    identityKey: string;
    estimatedTokens: number;
    userDailyCap?: number;
    globalDailyCap?: number;
}): Promise<{ allowed: boolean; code?: string; message?: string; remainingUserTokens?: number; backend?: string }>;
export declare function resetRateLimitsForTests(): void;
export declare function hashPayload(payload: unknown): string;
export declare function beginIdempotency(
    req: IncomingMessage,
    actorKey: string,
    payload: unknown
):
    | { status: 'none' }
    | { status: 'invalid' | 'mismatch' | 'in_progress'; message: string }
    | { status: 'replay'; responseStatus: number; responseBody: unknown }
    | { status: 'acquired'; compositeKey: string };
export declare function completeIdempotency(compositeKey: string | null, responseStatus: number, responseBody: unknown): void;
export declare function abortIdempotency(compositeKey: string | null): void;
export declare function beginDistributedIdempotency(
    req: IncomingMessage,
    actorKey: string,
    payload: unknown
): Promise<
    | { status: 'none' }
    | { status: 'invalid' | 'mismatch' | 'in_progress'; message: string }
    | { status: 'replay'; responseStatus: number; responseBody: unknown; backend?: string }
    | { status: 'acquired'; compositeKey: string; backend?: string }
>;
export declare function completeDistributedIdempotency(
    compositeKey: string | null,
    responseStatus: number,
    responseBody: unknown,
    payloadHashHint?: string
): Promise<void>;
export declare function abortDistributedIdempotency(compositeKey: string | null): Promise<void>;
export declare function resetIdempotencyForTests(): void;
export declare class CircuitBreaker {
    constructor(options?: { failureThreshold?: number; resetTimeoutMs?: number });
    canRequest(now?: number): boolean;
    recordSuccess(): void;
    recordFailure(now?: number): void;
    reset(): void;
}
