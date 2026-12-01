# ParsaPlan Phased Remediation Plan (`REMEDIATION_PLAN.md`)

**Execution Rule:** Every milestone is self-contained, verified with typecheck/lint/build/tests before advancing, and tracked in `AUDIT_PROGRESS.md`.

---

## Milestone 1: Security Hardening, Secret Hygiene & Backend Parity
**Objective:** Eliminate client secret leakage, remove hardcoded Firebase project ID fallback, harden auth errors, align Vercel serverless configs, and fix anti-fraud fail-open behavior.
- **Files:**
  - `api/_shared/securityCore.js` (remove `'smart-planer-2'` fallback; fail closed in prod when project ID missing)
  - `api/_shared/geminiHandler.js` (disable `x-gemini-api-key` fallback unless explicitly opted in via `ALLOW_BYOK_HEADER=true`)
  - `api/gemini/chat.js`, `api/gemini/generate.js`, `api/gemini/transcribe.js` (add `config` matching `stream.js` `maxDuration` / `sizeLimit`)
  - `utils/StorageManager.ts`, `utils/aiClient.ts`, `types.ts` (remove `parsaplan_local_gemini_key` / `geminiApiKey` / `x-gemini-api-key` header)
  - `context/AuthContext.tsx` (uniform non-enumerating auth errors; handle `updateProfile` errors; remove unsafe `localStorage` Firebase config injection in prod)
  - `services/backendApi.ts` (remove fail-open write on explicit anti-fraud rejection; partition `BackendCache` keys by `userId`)
- **Verification:** `lint_applet`, `compile_applet`, unit tests for `securityCore` & `StorageManager`.
- **Rollback:** Revert changes to the 6 backend/auth files; no Firestore schema migration required yet.

---

## Milestone 2: Multi-Tenant Isolation, Atomic Logout & Cross-Tab Sync
**Objective:** Permanently close Probe 4 (cross-account leakage) by partitioning all storage/caches by `userId`, implementing atomic logout teardown, Service Worker cache purging, and `BroadcastChannel` multi-tab logout sync.
- **Files:**
  - `context/AuthContext.tsx` (atomic logout coordinator: freeze auto-saves, clear caches, clear Firestore persistence, trigger SW purge, broadcast `LOGOUT` across tabs)
  - `context/StoreContext.tsx` (`sessionEpochRef` + `isTearingDownRef` guards; synchronous state reset on account change/logout; stop writing User A's memory into `parsaplan_local_user`)
  - `context/FocusContext.tsx` (scope `parsaplan_active_room_code` per `userId`; reset timer/room state on logout)
  - `context/ThemeContext.tsx`, `public/theme-init.js` (decouple device-local theme keys from account sync so theme persists cleanly per device without leaking or reverting)
  - `services/backendApi.ts`, `services/liveRoomService.ts` (user-partitioned cache keys + `resetUserSessionCaches()`)
  - `components/AIChat/useProactiveAI.ts` (remove unscoped `gemini_chat_sessions` fallback)
  - `services/pwaManager.ts`, `vite.config.ts` (`CLEAR_USER_CACHES` SW handler + explicit `NetworkOnly` for Firebase Auth/Firestore endpoints)
  - `App.tsx`, `components/AuthModal.tsx` (scope `parsaplan_onboarded` per `userId`)
- **Verification:** Multi-account switch test (User A -> Logout -> User B verifies zero leaked tasks, rooms, chats, or profile name; multi-tab logout test).
- **Rollback:** Revert context/cache scoping commits; existing IndexedDB keys remain readable via one-way migration helper.

---

## Milestone 3: Concurrency Engine, OCC Versioning & Atomic Outbox (Fixes Probe 1)
**Objective:** Guarantee deterministic convergence across devices under concurrent task/routine/session edits with zero lost updates.
- **Files:**
  - `types.ts` (add `updatedAt`, `version`, `clientMutationId`, `deletedAt` to entities; add `fieldUpdatedAt` & `routineState` to profile/settings)
  - `services/syncEngine.ts` (per-user outbox mutex lock; ID-targeted post-commit queue pruning; `clientMutationId` stamped on Firestore payloads; field-level LWW merge returning structured `ConflictEvent[]`; fix `routine` uncheck sync; fix `loadFullState` empty-subcollection legacy resurrection; record guest changes cleanly)
  - `context/StoreContext.tsx` (functional `prev => ...` updates for all task/session/flashcard/page mutations; stamp `updatedAt`/`version` locally; add real-time `onSnapshot` listeners for `users/{uid}/tasks` and `users/{uid}/sessions`; remove blind 2500ms `ignoreSyncUntilRef` drop window; deterministic aggregate counters; surface conflict notifications)
  - `firestore.rules`, `firebase-blueprint.json` (add version/timestamp validation helpers, add `users/{uid}/chats/{chatId}` rules, align allowed root keys)
- **Verification:** Automated concurrency simulation tests (Device A checks 3 tasks while Device B unchecks 1 task concurrently -> both converge to identical count and completion bitset; mid-flight outbox enqueue during `flushOutbox` never dropped; routine uncheck converges).
- **Rollback:** Fall back to `schemaVersion: 3` merge branch in `syncEngine.ts` while retaining backward-compatible optional fields.

---

## Milestone 4: Offline/Guest Identity Merge Flow & Conflict UI (Fixes Probe 2)
**Objective:** Preserve offline/guest edits (display name, tasks, sessions, settings) on Google login via an explicit confirmation modal and field-level LWW reconciliation.
- **Files:**
  - `components/GuestMergeModal.tsx` (new Persian confirmation dialog showing guest diff summary: Merge vs Discard)
  - `context/AuthContext.tsx`, `context/StoreContext.tsx` (unify `userName` source of truth; detect non-empty guest changes when signing into a Google account even if that Google account already has local/cloud data; trigger `GuestMergeModal` instead of silently ignoring or silently merging)
  - `components/NotificationBell.tsx` (surface offline status, pending outbox count, DLQ errors, and field conflict alerts)
- **Verification:** Offline guest edits `userName` + adds task -> signs into existing Google account -> confirmation modal appears -> choosing "Merge" persists new `userName` & task both locally and to Firestore without old server value reverting it; choosing "Discard" cleanly loads Google account state.
- **Rollback:** Disable modal trigger while keeping field-level `fieldUpdatedAt` protection.

---

## Milestone 5: Cloud AI Chat Persistence & Cross-Device Sync (Fixes Probe 3)
**Objective:** Persist AI chat sessions and messages in Firestore (`users/{uid}/chats/{chatId}`) with real-time cross-device sync, offline outbox support, and strict account isolation.
- **Files:**
  - `services/chatSyncService.ts` (new dedicated chat repository: IndexedDB `parsaplan_chat_sessions_v2_<uid>` + Firestore `users/{uid}/chats` `onSnapshot` + outbox integration + tombstone handling + attachment payload bounding)
  - `pages/AIChat.tsx` (migrate from local-only `idb-keyval` to `chatSyncService`; fix unmount/account-switch flush races; handle empty session deletion cleanly)
  - `components/AIChat/useProactiveAI.ts` (write proactive messages via `chatSyncService` for the active `userId` only)
- **Verification:** Send AI message on Device A -> verify immediate Firestore persistence & real-time appearance on Device B; delete session on Device B -> disappears on Device A; logout clears local chat cache completely.
- **Rollback:** Toggle cloud chat sync flag off to fall back to user-scoped IndexedDB.

---

## Milestone 6: Durable Settings Persistence & Sibling Integrity Fixes (Fixes Probe 5 + Siblings)
**Objective:** Guarantee every setting persists durably across reloads and syncs across devices (except device-local theme), eliminate silent catches, and fix sibling data-integrity bugs.
- **Files:**
  - `pages/Settings.tsx` (controlled `userName` input inside `<form onSubmit>`; wire `hapticsEnabled`, `notifications`, `soundEnabled`; display real save/sync/offline status instead of static labels; remove drifted `FIRESTORE_RULES_GUIDE` mismatch)
  - `context/StoreContext.tsx` (immediate outbox enqueue for settings changes; fix `applySettingsPayload` stale-closure boolean toggles; keep theme device-local; fix `archiveCurrentPlan`, `importData`, and `resetProgress` cloud parity)
  - `context/FocusContext.tsx` (persist `strictLockActive` via `updateSettings({ strictLockEnabled })`; stop swallowing room presence errors)
  - `utils/haptics.ts` (sync toggle with `AppSettings.hapticsEnabled` and expose reactive setter)
  - `pages/Leaderboard.tsx`, `services/liveRoomService.ts` (fix `cheersReceived: 0` heartbeat bug causing `permission-denied` every 45s; handle presence errors cleanly)
- **Verification:** Modify every setting in Settings & FocusTimer -> reload within 500ms -> all values persist; sign in on second device -> all functional settings match while second device preserves its own theme; archive plan / import / reset / study room heartbeat all succeed without `permission-denied` or task resurrection.
- **Rollback:** Per-file surgical revert; all settings fields are backward-compatible.

---

## Milestone 7: End-to-End Verification, Security Regression Suite & Final Audit
**Objective:** Prove all 5 original probes, sibling bugs, security invariants, and build/lint gates pass with zero silent errors.
- **Files:**
  - Automated unit/integration test suite (Vitest / Node test runner covering: Outbox mutex & concurrency convergence, Guest-to-Google merge & `userName` preservation, Cross-account isolation & logout teardown, Settings persistence & device-local theme independence, AI chat sync merge, SecurityCore fail-closed verification)
  - `AUDIT_PROGRESS.md` (final signed-off status)
- **Verification:** `compile_applet`, `lint_applet`, full test suite pass, live dev server browser verification across desktop/mobile flows.
