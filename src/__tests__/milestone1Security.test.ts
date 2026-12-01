import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    authenticateApiRequest,
    resolveFirebaseProjectId,
    verifyFirebaseIdToken,
} from '../../api/_shared/securityCore.js';
import { getAiClient } from '../../api/_shared/geminiHandler.js';
import { config as chatConfig } from '../../api/gemini/chat.js';
import { config as generateConfig } from '../../api/gemini/generate.js';
import { config as streamConfig } from '../../api/gemini/stream.js';
import { config as transcribeConfig } from '../../api/gemini/transcribe.js';
import { StorageManager } from '../../utils/StorageManager';
import { buildGeminiHeaders } from '../../utils/aiClient';
import { backendCache } from '../../services/backendApi';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

function b64url(v: string | Buffer): string {
    return Buffer.from(v).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function makeSignedToken(projectId: string): string {
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'kid1' }));
    const payload = b64url(
        JSON.stringify({
            sub: 'user_m1',
            aud: projectId,
            iss: `https://securetoken.google.com/${projectId}`,
            iat: now - 30,
            exp: now + 3600,
            firebase: { sign_in_provider: 'google.com' },
        })
    );
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(`${header}.${payload}`);
    signer.end();
    return `${header}.${payload}.${b64url(signer.sign(privateKey))}`;
}

describe('Milestone 1 — Security Hardening, Secret Hygiene & Backend Parity', () => {
    const origEnv = { ...process.env };

    beforeEach(() => {
        delete process.env.FIREBASE_PROJECT_ID;
        delete process.env.VITE_FIREBASE_PROJECT_ID;
        delete process.env.GEMINI_API_KEY;
        delete process.env.ALLOW_BYOK_HEADER;
        localStorage.clear();
        backendCache.clear();
        backendCache.setScope('anon');
    });

    afterEach(() => {
        process.env = { ...origEnv };
    });

    it('fails closed when FIREBASE_PROJECT_ID is unconfigured (no hardcoded fallback)', async () => {
        expect(resolveFirebaseProjectId()).toBe('');
        const token = makeSignedToken('smart-planer-2');
        const verified = await verifyFirebaseIdToken(token, { certsOverride: { kid1: publicKey } });
        expect(verified.ok).toBe(false);
        if ('reason' in verified) {
            expect(verified.reason).toBe('missing_project_id_config');
        }

        const authRes = await authenticateApiRequest(
            { headers: { authorization: `Bearer ${token}` } } as unknown as IncomingMessage,
            { certsOverride: { kid1: publicKey } }
        );
        expect(authRes.ok).toBe(false);
        if ('status' in authRes && 'code' in authRes) {
            expect(authRes.status).toBe(503);
            expect(authRes.code).toBe('AUTH_CONFIG_ERROR');
        }
    });

    it('accepts valid RS256 token when FIREBASE_PROJECT_ID is explicitly configured', async () => {
        process.env.FIREBASE_PROJECT_ID = 'parsaplan-prod-custom';
        const token = makeSignedToken('parsaplan-prod-custom');
        const verified = await verifyFirebaseIdToken(token, { certsOverride: { kid1: publicKey } });
        expect(verified.ok).toBe(true);
    });

    it('rejects x-gemini-api-key header unless ALLOW_BYOK_HEADER=true is explicitly set', () => {
        const fakeReq = {
            headers: { 'x-gemini-api-key': 'AIzaSyClientSuppliedKey123456' },
        } as unknown as Parameters<typeof getAiClient>[0];
        expect(() => getAiClient(fakeReq)).toThrow('MISSING_GEMINI_API_KEY');

        process.env.ALLOW_BYOK_HEADER = 'true';
        expect(() => getAiClient(fakeReq)).not.toThrow();
    });

    it('actively purges legacy Gemini API keys from localStorage and never attaches header', () => {
        localStorage.setItem('parsaplan_local_gemini_key', 'AIzaSyLegacyLeak');
        localStorage.setItem('gemini_api_key', 'AIzaSyLegacyLeak2');

        expect(StorageManager.loadLocalGeminiKey()).toBe('');
        expect(localStorage.getItem('parsaplan_local_gemini_key')).toBeNull();
        expect(localStorage.getItem('gemini_api_key')).toBeNull();

        StorageManager.saveLocalGeminiKey('AIzaSyShouldNotPersist');
        expect(localStorage.getItem('parsaplan_local_gemini_key')).toBeNull();

        const headers = buildGeminiHeaders();
        expect(headers).toEqual({ 'Content-Type': 'application/json' });
    });

    it('enforces Vercel serverless maxDuration and 12mb sizeLimit parity across all /api/gemini/* handlers', () => {
        for (const cfg of [chatConfig, generateConfig, streamConfig, transcribeConfig]) {
            expect(cfg.maxDuration).toBe(60);
            expect(cfg.api.bodyParser.sizeLimit).toBe('12mb');
        }
    });

    it('isolates BackendCache entries across user scopes and discards cross-scope in-flight writes', async () => {
        backendCache.setScope('user_a');
        backendCache.set('lb_xp', { items: ['A'] }, 60_000);
        expect(backendCache.get('lb_xp')).toEqual({ items: ['A'] });

        let resolveSlow!: (v: string) => void;
        const slowPromise = new Promise<string>((r) => {
            resolveSlow = r;
        });
        const inFlight = backendCache.getOrFetch('private_key', 60_000, () => slowPromise);

        // Switch account mid-flight
        backendCache.setScope('user_b');
        expect(backendCache.get('lb_xp')).toBeNull();

        resolveSlow('user_a_secret');
        await inFlight;
        // User B must never see User A's in-flight response cached under User B's scope
        expect(backendCache.get('private_key')).toBeNull();
    });
});
