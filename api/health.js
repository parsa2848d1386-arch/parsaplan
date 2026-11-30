import { applyApiSecurityHeaders, generateTraceId, sendJson, sendProblem } from './_shared/securityCore.js';

export default function handler(req, res) {
    const traceId = generateTraceId();
    applyApiSecurityHeaders(res, traceId);

    if (req?.method && req.method !== 'GET') {
        sendProblem(res, {
            status: 405,
            type: 'method-not-allowed',
            title: 'Method Not Allowed',
            detail: 'فقط متد GET برای این مسیر مجاز است.',
            code: 'METHOD_NOT_ALLOWED',
            instance: '/api/health',
            traceId,
        });
        return;
    }

    const configured = Boolean(process.env.GEMINI_API_KEY?.trim());
    sendJson(res, 200, {
        ok: true,
        aiConfigured: configured,
        geminiConfigured: configured,
        runtime: 'vercel-serverless',
        traceId,
    });
}
