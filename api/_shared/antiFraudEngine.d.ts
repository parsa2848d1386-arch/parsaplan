import type { ApiRequestLike, ApiResponseLike } from './geminiHandler.js';

export interface GamificationRiskResult {
    decision: 'allow' | 'review' | 'block';
    riskScore: number;
    reasonCodes: string[];
    sanitizedClaim: Record<string, unknown> | null;
}

export declare function computeExpectedLevel(totalXp: number): number;
export declare function evaluateGamificationRisk(params: {
    uid: string;
    isAnonymous: boolean;
    claim: unknown;
    nowMs?: number;
}): GamificationRiskResult;
export declare function resetAntiFraudStateForTests(): void;
export declare function handleGamificationValidate(req: ApiRequestLike, res: ApiResponseLike): Promise<void>;
