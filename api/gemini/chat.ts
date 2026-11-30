import type { ApiRequestLike, ApiResponseLike } from '../_shared/geminiHandler.ts';
import { handleGeminiChat } from '../_shared/geminiHandler.ts';

export default async function handler(req: ApiRequestLike, res: ApiResponseLike) {
    return handleGeminiChat(req, res);
}
