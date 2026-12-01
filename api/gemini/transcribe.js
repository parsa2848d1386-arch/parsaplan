import { handleGeminiTranscribe } from '../_shared/geminiHandler.js';

export const config = {
    maxDuration: 60,
    api: {
        bodyParser: {
            sizeLimit: '12mb',
        },
    },
};

export default async function handler(req, res) {
    return handleGeminiTranscribe(req, res);
}
