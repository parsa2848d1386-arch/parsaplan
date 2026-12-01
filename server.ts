import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  handleGeminiChat,
  handleGeminiChatStream,
  handleGeminiGenerate,
  handleGeminiTranscribe,
  type ApiRequestLike,
  type ApiResponseLike,
} from './api/_shared/geminiHandler.js';
import { handleGamificationValidate } from './api/_shared/antiFraudEngine.js';
import { applyApiSecurityHeaders, generateTraceId, handleCorsPreflight } from './api/_shared/securityCore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const HOST = '0.0.0.0';

async function startServer() {
  if (!process.env.FIREBASE_PROJECT_ID?.trim() && !process.env.VITE_FIREBASE_PROJECT_ID?.trim()) {
    try {
      const appletCfgPath = path.join(__dirname, 'firebase-applet-config.json');
      if (fs.existsSync(appletCfgPath)) {
        const parsed = JSON.parse(fs.readFileSync(appletCfgPath, 'utf8'));
        if (typeof parsed?.projectId === 'string' && parsed.projectId.trim()) {
          process.env.FIREBASE_PROJECT_ID = parsed.projectId.trim();
        }
      }
    } catch {
      // Ignore missing or unreadable applet config; securityCore stays fail-closed
    }
  }

  const app = express();
  app.disable('x-powered-by');

  // Route-scoped JSON body size limits (defense against payload DoS)
  const smallJsonParser = express.json({ limit: '16kb' });
  const textAiJsonParser = express.json({ limit: '128kb' });
  const mediaAiJsonParser = express.json({ limit: '12mb' });

  const isProduction =
    process.env.NODE_ENV === 'production' || process.env.npm_lifecycle_event === 'start';

  // Defense-in-depth security headers (parity with vercel.json)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), microphone=(self)');
    if (isProduction) {
      res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
      res.setHeader(
        'Content-Security-Policy',
        [
          "default-src 'self'",
          "script-src 'self' 'wasm-unsafe-eval' https://apis.google.com https://www.gstatic.com",
          "worker-src 'self' blob:",
          "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
          "font-src 'self' https://fonts.gstatic.com data:",
          "img-src 'self' data: blob: https:",
          "connect-src 'self' blob: https://*.googleapis.com https://*.firebaseio.com https://*.firebaseapp.com wss://*.firebaseio.com https://huggingface.co https://*.hf.co https://*.xethub.hf.co https://cdn.jsdelivr.net",
          "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com",
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'self'",
          "frame-ancestors 'none'",
        ].join('; ')
      );
    }
    next();
  });

  // Strict CORS preflight handler for API routes
  app.options('/api/{*splat}', (req, res) => {
    const traceId = generateTraceId();
    applyApiSecurityHeaders(res, traceId);
    handleCorsPreflight(req, res, traceId);
  });

  app.get('/api/health', (_req, res) => {
    const traceId = generateTraceId();
    applyApiSecurityHeaders(res, traceId);
    const configured = Boolean(process.env.GEMINI_API_KEY?.trim());
    res.json({
      ok: true,
      aiConfigured: configured,
      geminiConfigured: configured,
      runtime: 'express',
      traceId,
    });
  });

  app.post('/api/gemini/generate', textAiJsonParser, async (req, res) => {
    await handleGeminiGenerate(req as unknown as ApiRequestLike, res as unknown as ApiResponseLike);
  });

  app.post('/api/gemini/chat', mediaAiJsonParser, async (req, res) => {
    await handleGeminiChat(req as unknown as ApiRequestLike, res as unknown as ApiResponseLike);
  });

  app.post('/api/gemini/stream', mediaAiJsonParser, async (req, res) => {
    await handleGeminiChatStream(req as unknown as ApiRequestLike, res as unknown as ApiResponseLike);
  });

  app.post('/api/gemini/transcribe', mediaAiJsonParser, async (req, res) => {
    await handleGeminiTranscribe(req as unknown as ApiRequestLike, res as unknown as ApiResponseLike);
  });

  app.post('/api/gamification/validate', smallJsonParser, async (req, res) => {
    await handleGamificationValidate(req as unknown as ApiRequestLike, res as unknown as ApiResponseLike);
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, 'dist');
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        maxAge: '365d',
        immutable: true,
      })
    );
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (/\.(html|webmanifest)$/i.test(filePath) || /(sw|registerSW|workbox-.*)\.js$/i.test(filePath)) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          }
        },
      })
    );
    app.use((_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`ParsaPlan server listening on http://${HOST}:${PORT}`);
  });

  // Slowloris & hung-connection hardening + graceful shutdown
  server.headersTimeout = 15_000;
  server.requestTimeout = 70_000;

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.info(`Received ${signal}; draining connections...`);
    server.close(() => {
      process.exit(0);
    });
    const forceTimer = setTimeout(() => process.exit(1), 10_000);
    if (typeof forceTimer.unref === 'function') forceTimer.unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
