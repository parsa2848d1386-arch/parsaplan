import type { ApiRequestLike, ApiResponseLike } from '../_shared/geminiHandler.ts';
import { handleGeminiGenerate } from '../_shared/geminiHandler.ts';

export default async function handler(req: ApiRequestLike, res: ApiResponseLike) {
    return handleGeminiGenerate(req, res);
}
