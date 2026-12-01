import type { IncomingMessage, ServerResponse } from 'node:http';
import type { GoogleGenAI, Part } from '@google/genai';

export interface ApiRequestLike extends IncomingMessage {
    body?: unknown;
    ip?: string;
}

export interface ApiResponseLike extends ServerResponse {
    status: (code: number) => ApiResponseLike;
    json: (payload: unknown) => void;
    flushHeaders?: () => void;
}

export declare const ALLOWED_MODELS: Set<string>;
export declare const DEFAULT_FREE_MODEL: string;
export declare const FALLBACK_FREE_MODEL: string;
export declare const DEFAULT_TRANSCRIBE_MODEL: string;
export declare const ALLOWED_TRANSCRIBE_MODELS: string[];

export declare function sendJson(
    res: ServerResponse,
    statusCode: number,
    payload: unknown,
    extraHeaders?: Record<string, string>
): void;
export declare function readRequestBody(req: ApiRequestLike): Promise<Record<string, unknown>>;
export declare function checkAiRateLimit(
    req: ApiRequestLike,
    identityKeyOverride?: string
): Promise<{
    allowed: boolean;
    code?: string;
    retryAfterSec?: number;
    message?: string;
    headers?: Record<string, string>;
}>;
export declare function resolveModel(requested?: string): string;
export declare function buildThinkingConfigForModel(
    model: string,
    intent?: string,
    requestedThinkingLevel?: string
): { thinkingLevel: string } | undefined;
export declare function getAiClient(req?: ApiRequestLike): GoogleGenAI;
export declare function handleGeminiError(
    res: ServerResponse,
    err: unknown,
    traceId?: string,
    instance?: string
): void;
export declare function parseAttachmentsToParts(
    rawAttachments: unknown
): { ok: true; parts: Part[] } | { ok: false; code?: string; error: string };
export declare function resetGeminiCircuitBreakerForTests(): void;
export declare function handleGeminiGenerate(req: ApiRequestLike, res: ApiResponseLike): Promise<void>;
export declare function handleGeminiChat(req: ApiRequestLike, res: ApiResponseLike): Promise<void>;
export declare function handleGeminiChatStream(
    req: ApiRequestLike,
    res: ApiResponseLike,
    options?: {
        aiClientOverride?: unknown;
        onClientAbort?: () => void;
    }
): Promise<void>;
export declare function handleGeminiTranscribe(
    req: ApiRequestLike,
    res: ApiResponseLike,
    options?: {
        aiClientOverride?: unknown;
    }
): Promise<void>;
