import { handleGeminiGenerate } from '../_shared/geminiHandler.js';

export default async function handler(req, res) {
    return handleGeminiGenerate(req, res);
}
