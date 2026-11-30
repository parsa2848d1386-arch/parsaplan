import { sendJson } from './_shared/geminiHandler.js';

export default function handler(req, res) {
    if (req?.method && req.method !== 'GET') {
        sendJson(res, 405, { error: 'Method Not Allowed' });
        return;
    }
    sendJson(res, 200, {
        ok: true,
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
        runtime: 'vercel-serverless',
    });
}
