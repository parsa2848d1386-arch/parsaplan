import { handleGeminiChat } from '../_shared/geminiHandler.js';

export default async function handler(req, res) {
    return handleGeminiChat(req, res);
}
