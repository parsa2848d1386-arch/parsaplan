# ParsaPlan Security & Backend Engineering Guardrails

These invariants are mandatory for every human engineer and AI coding agent modifying this repository. Never disable, bypass, or weaken any invariant below to fix a build error, CORS issue, runtime exception, or failing test.

## 1. Fail-Closed Authentication & Authorization (OWASP A01 / A07)
- **Server-side token verification**: All protected routes in `/api/*` and `server.ts` MUST verify Firebase ID tokens cryptographically (`RS256`, `aud`, `iss`, `exp`, `iat`, `sub`) via `verifyFirebaseIdToken` / `authenticateApiRequest` in `api/_shared/securityCore.js`. Never decode JWTs without verifying signatures, and never accept `alg: "none"` or `HS256`.
- **Production fail-closed**: In production (`NODE_ENV=production`, `VERCEL_ENV=production`, or `REQUIRE_AUTH_FOR_AI=true`), unauthenticated requests to `/api/gemini/*` and `/api/gamification/*` MUST return `401 Unauthorized` (RFC 9457 `application/problem+json`).
- **No client-supplied API keys in production**: Never re-introduce UI inputs for `GEMINI_API_KEY` or store secrets in `localStorage`. Never accept `x-gemini-api-key` in production unless explicitly opted in via `ALLOW_BYOK_HEADER=true`.
- **No account enumeration**: Authentication errors (including password reset) MUST return uniform, non-enumerating messages.

## 2. Zero-Trust AI & Prompt Boundary (OWASP LLM01–LLM06 / EU AI Act)
- **Server-owned prompts only**: Clients MUST send structured `intent` (`chat_coach`, `brain_dump`, `voice_parse`, `macro_plan`, `proactive_nudge`) and bounded `context`. Any client request containing `systemInstruction` MUST be rejected with `400 INVALID_SYSTEM_INSTRUCTION`.
- **Untrusted input framing**: User prompts and text attachments MUST be wrapped in `<untrusted_user_input>` / `<untrusted_user_attachment>` delimiters via `api/_shared/aiPrompts.js`.
- **5-stage attachment inspection**: All uploaded attachments MUST pass `inspectAndParseAttachments` in `api/_shared/fileInspector.js` (filename sanitization, MIME allow-list, Magic Bytes check, polyglot blocking, and `<= 10000px` dimension bounds).
- **SSE & Cost Bounding**: Streaming endpoints (`/api/gemini/stream`) MUST disable proxy buffering (`X-Accel-Buffering: no`), abort upstream Gemini calls immediately on client disconnect (`close`/`aborted`), apply `redactSecrets` to every chunk, enforce sliding-window rate limits + daily token budgets, and honor `Idempotency-Key` on non-streaming mutations.
- **XSS/SSRF defense**: All AI markdown links and rendered media attachments MUST pass through `sanitizeMarkdownUrl` / `sanitizeMediaUrl` (never render raw `javascript:`, `data:image/svg+xml`, or arbitrary third-party image URLs).

## 3. Firestore Security Rules Parity (`firestore.rules`)
- Default deny at root (`match /{document=**} { allow read, write: if false; }`).
- Public leaderboard and study room writes require `isVerifiedUser()` (blocking anonymous accounts).
- Private `study_rooms` members and messages MUST remain Master-Gated via `canAccessRoom(roomId)`. Never change `members` or `messages` to `allow read: if isAuthenticated()`.
- Never apply `isValidId(id)` to `allow list` rules (collection queries do not bind document IDs).
- Enforce monotonic XP jump cap (`<= +5000` per write), absolute XP cap (`5_000_000`), and realistic daily study cap (`<= 57600s` = 16h/day).

## 4. Zero-Silent-Data-Loss Offline Sync & Account Isolation
- **Strict account isolation**: `StorageManager` MUST NEVER fall back to a shared global backup key for authenticated users. On logout or `userId` switch, clear sensitive local state and caches immediately.
- **CRDT-inspired merge + Tombstones**: Cloud hydration and `onSnapshot` listeners MUST merge via `mergeLocalAndCloudState` respecting pending outbox mutations and recorded tombstones (`parsaplan_tombstones_<uid>`). Never overwrite pending local edits with stale cloud snapshots, and never silently drop outbox transactions on overflow (spill to DLQ).

## 5. Cross-Route Parity & Safe Errors
- Keep Vercel Serverless handlers (`/api/*`) and Express (`server.ts`) in strict route, header, CSP (zero inline scripts), HSTS, and RFC 9457 error parity.
- Never leak raw SDK error messages, stack traces, secrets, or PII in HTTP responses or logs. Always include `X-Trace-Id` and use `redactPiiAndSecrets`.
