# ParsaPlan Production Architecture & Remediation Specification (`SPEC.md`)

**Status:** Phase 1 Approved Design Draft (Pending User Sign-Off)  
**Scope:** Full-stack remediation across Auth/Security, Multi-Tenant Isolation, Multi-Device Concurrency & OCC, Offline-First Sync & Guest Merge, Cloud AI Chat Sync, Settings Persistence, and Study Room Presence.

---

## 1. Non-Negotiable Product Decisions (Confirmed by User)

| Decision Area | Binding Policy |
| :--- | :--- |
| **Offline / Guest -> Google Account Merge** | **Explicit Confirmation Dialog**: Never silently merge `parsaplan_local_user` edits into a Google account. When signing into Google with non-empty guest/offline edits, present a summary modal (counts of edited profile fields, tasks, sessions, settings, chats) allowing the user to **Merge (field-level LWW)** or **Discard guest edits**. |
| **Same-Field Multi-Device Conflict Rule** | **Field-Level LWW + Conflict Notification**: Reconcile entity and profile fields independently via `fieldUpdatedAt` / `updatedAt` and monotonic `version` counters. Whenever a genuine concurrent conflict on the same field is auto-resolved, surface a non-blocking Persian conflict notification (toast + notification center entry) showing what changed and offering a quick review/revert action where applicable. |
| **Cross-Device Cloud Sync Scope** | **Full Sync EXCEPT Device Theme**: Sync Tasks, Study Rooms & Live Presence, Study Sessions & Time Logs, Routine/Moods/Flashcards/Notebook Pages, AI Chat Sessions & Messages, and all Functional Settings (`userName`, `stream`, `viewMode`, `showQuotes`, `notifications`, `soundEnabled`, `hapticsEnabled`, `language`, `geminiModel`, `geminiThinkingLevel`, `dayCutoffHour`, `pomodoroWorkMinutes`, `pomodoroBreakMinutes`, `dailyCapacityMinutes`, `strictLockEnabled`, `anonymizedLeaderboard`, `targetExamTitle`, `targetExamDate`, `chronotype`, `blobatar`, `customActivityTypes`, `hiddenActivityTypes`). Keep **Theme Preferences** (`themePreference`: `system\|light\|dark`, `darkMode`, `themePalette`, `bioTheme`) strictly **device-local** so each device honors its own visual theme without cloud overwrites. |
| **Logout & Shared-Device Teardown** | **Full Account Cache & Local Memory Purge**: Atomic teardown that immediately freezes auto-save, resets all React Contexts, wipes account-scoped IndexedDB records (storage, outbox, DLQ, tombstones, AI chats), wipes in-memory caches (`BackendCache`, `lastPublishedHashes`, `dailyRoomMessageCounts`), clears `parsaplan_active_room_code`, clears Firestore local persistence (`clearIndexedDbPersistence` after `terminate` or scoped reset), instructs the Service Worker to purge runtime caches, broadcasts logout across all open tabs via `BroadcastChannel` + `storage` event, and lands cleanly on an empty unauthenticated state. |

---

## 2. Security & Authentication Invariants (`AGENTS.md` Compliant)

1. **Fail-Closed Auth**:
   - Remove hardcoded `'smart-planer-2'` fallback in `api/_shared/securityCore.js`. Resolve project ID strictly from `FIREBASE_PROJECT_ID || VITE_FIREBASE_PROJECT_ID`; in production (`NODE_ENV=production || VERCEL_ENV=production || REQUIRE_AUTH_FOR_AI=true`), fail closed with `503/401` if misconfigured.
   - Maintain cryptographic `RS256` Firebase ID token verification (`aud`, `iss`, `exp`, `iat`, `sub`).
2. **Eliminate Legacy Client API Key Paths**:
   - Remove all `localStorage` reads/writes for `parsaplan_local_gemini_key` / `gemini_api_key` and remove `geminiApiKey` from `AppSettings` / `StorageManager` / `aiClient.ts`.
   - Never send `x-gemini-api-key` from client code.
3. **Uniform Auth Errors & Profile Integrity**:
   - Replace enumerating `auth/email-already-in-use` details in `AuthContext.tsx` with uniform non-enumerating Persian copy.
   - Stop swallowing `updateProfile(...)` errors silently; surface or retry safely.
4. **Vercel Serverless Parity**:
   - Align `maxDuration` and `bodyParser.sizeLimit` across `/api/gemini/chat.js`, `/api/gemini/generate.js`, `/api/gemini/transcribe.js`, and `/api/gemini/stream.js`.
   - Fix `LeaderboardApiService` anti-fraud validation (`services/backendApi.ts`) so validation failures never fail-open on `4xx` / explicit rejections; log structured trace IDs on network errors and respect `firestore.rules` caps.

---

## 3. Multi-Tenant Isolation & Storage Partitioning

1. **Key Ownership Contract**:
   - **Account-Scoped Keys** (MANDATORY suffix `_<uid>` or `:<uid>`, wiped on logout):
     - `parsaplan_v5_storage_<uid>` (IndexedDB)
     - `parsaplan_outbox_v3_<uid>` (IndexedDB)
     - `parsaplan_dlq_v3_<uid>` (IndexedDB)
     - `parsaplan_tombstones_v3_<uid>` (IndexedDB)
     - `parsaplan_chat_sessions_v2_<uid>` (IndexedDB)
     - `parsaplan_active_room_code_<uid>` (`localStorage`)
     - `parsaplan_onboarded_<uid>` (`localStorage`)
     - `BackendCache` keys prefixed with `<uid>:` (or `anon:`)
   - **Device-Local Visual Keys** (Never synced to Firestore, never overwritten by cloud hydration, preserved per device):
     - `parsaplan_device_theme_preference` (`system | light | dark`)
     - `parsaplan_device_dark_mode` (`true | false`, synced with `theme-init.js`)
     - `parsaplan_device_theme_palette` (`indigo | forest | rosegold`)
     - `parsaplan_device_bio_theme` (`true | false`)
2. **Eliminate Cross-Account Leakage Vector**:
   - Introduce an explicit `sessionEpochRef` and `isTearingDownRef` in `StoreContext` and `AuthContext`.
   - Before `signOut(auth)` completes, freeze and cancel `localSaveTimerRef`, `fastFlushTimerRef`, `profileFlushTimerRef`, and detach all Firestore `onSnapshot` listeners.
   - Reset all in-memory state slices (`tasks`, `sessions`, `flashcards`, `notebookPages`, `userName`, `settings`, `xp`, `routine`, `moods`, `dailyNotes`, `archivedPlans`, `subjects`, `logs`, `AIChat sessions`, `FocusContext`) **synchronously** before switching `userId` to `'parsaplan_local_user'`.
   - Delete `components/AIChat/useProactiveAI.ts` fallback to unscoped `gemini_chat_sessions`.

---

## 4. Concurrency, Versioning (OCC) & Real-Time Subcollection Sync

1. **Entity Versioning & Timestamps (`types.ts`)**:
   - Add `updatedAt: number`, `version: number`, `clientMutationId?: string`, and `deletedAt?: number | null` to `SubjectTask`, `StudySession`, `Flashcard`, `NotebookPage`, and `AIChatSession`.
   - Add `fieldUpdatedAt?: Record<string, number>` and `routineState?: Record<string, { completed: boolean; updatedAt: number }>` to profile state so **every** profile/settings field and **every** routine toggle supports true field-level LWW (eliminating grow-only routine resurrection!).
   - Stamp `updatedAt: Date.now()` and `version: (prev.version ?? 0) + 1` synchronously inside **functional** React state updaters (`setTasks(prev => ...)`, never stale closures).
2. **Atomic Serialized Outbox Engine (`services/syncEngine.ts`)**:
   - Serialize all outbox reads/writes per `userId` through an in-memory promise mutex (`withOutboxLock(userId, fn)`).
   - `flushOutbox()` snapshots only the transaction IDs (`flushedIds`) being committed, and after commit removes **only** those committed IDs from the *latest* persisted queue — **never** overwriting transactions enqueued mid-flight!
   - Enable outbox & tombstone recording for `'parsaplan_local_user'` in an isolated guest outbox (`parsaplan_guest_changes`) so offline/guest edits carry exact `fieldUpdatedAt` and entity timestamps for the Google login merge dialog.
3. **Subcollection Real-Time Listeners & OCC Reconciliation**:
   - Subscribe via `onSnapshot` to:
     - `users/{uid}` (profile & functional settings)
     - `users/{uid}/tasks` (real-time task changes & deletions across devices)
     - `users/{uid}/sessions` (study time logs)
     - `users/{uid}/chats` (AI chat sessions & messages)
   - Use Firestore `runTransaction` (or version-checked batch writes) with `clientMutationId` idempotency and monotonic `version` checks in `firestore.rules`.
   - Remove the 2500ms blind `ignoreSyncUntilRef` suppression window; use per-entity pending-outbox tracking + `lastClientId`/`clientMutationId` matching instead.
   - Recompute derived aggregates (`tasksCompleted`, `totalTasks`, daily study totals, `perfectDates`) deterministically from the merged canonical collections rather than trusting stale scalar counters.
   - Fix `loadFullState` legacy fallback so deleting the final task in the subcollection never resurrects legacy `profileData.tasks`.

---

## 5. Cloud AI Chat Persistence Schema

- **Firestore Path**: `users/{userId}/chats/{chatId}`
- **Document Shape**:
  ```ts
  interface CloudChatSession {
    id: string;
    title: string;
    createdAt: number;
    updatedAt: number;
    version: number;
    deletedAt?: number | null;
    clientMutationId?: string;
    messages: StoredChatMessage[]; // Bounded & sanitized, media blobs stripped to metadata/safe URLs
    messageCount: number;
  }
  ```
- **Sync Lifecycle**:
  - Local IndexedDB (`parsaplan_chat_sessions_v2_<uid>`) provides instant offline rendering.
  - Every user message send, completed AI assistant response, rename, or delete enqueues an `upsert_chat` / `delete_chat` transaction in `syncEngine` and flushes immediately (no 2.5s drop risk).
  - Real-time `onSnapshot` on `users/{userId}/chats` merges remote sessions/messages by `session.updatedAt` and message `id` deduplication across devices.
- **`firestore.rules` & `firebase-blueprint.json`**:
  - Add `/users/{userId}/chats/{chatId}` with strict `isOwner(userId)`, schema validation, size bounds (`<= 800KB` / capped message list), and monotonic `version` / `updatedAt` guard.

---

## 6. Durable Settings Persistence & Sibling Fixes

1. **Single Source of Truth for `userName` & Settings**:
   - Consolidate `userName` ownership: `StoreContext` holds the canonical profile `userName` + `fieldUpdatedAt.userName`, synchronized bidirectionally with `AuthContext` only on explicit user edits (never silently overwritten by `cred.user.displayName` if a newer profile name exists).
   - Convert `pages/Settings.tsx` display name input from uncontrolled `defaultValue` to controlled React state inside a `<form onSubmit>` with explicit save feedback.
   - Flush setting changes to `localStorage`/IndexedDB and `syncEngine` immediately (or 250ms debounce with synchronous `localStorage` mirror for critical prefs + immediate `visibilitychange`/`pagehide` flush via `syncEngine`).
   - Fix `applySettingsPayload` stale-closure bug: use explicit setters (`setViewMode`, `setShowQuotes`, etc.) instead of `toggle*()` comparisons against closed-over values, and remove `darkMode` from cloud overwrite so device theme stays independent.
   - Wire `hapticsEnabled`, `notifications`, `soundEnabled`, and `FocusContext.strictLockActive` directly into canonical `AppSettings` (`updateSettings`).
   - Surface real `saveStatus` / `cloudStatus` / `offline` / `conflict` / `DLQ` indicators in Settings and `NotificationBell.tsx` instead of hardcoded `"ذخیره خودکار"` / `"همگام ابری"`.
2. **Sibling Data-Integrity Fixes**:
   - `archiveCurrentPlan`: Persist the archive record AND enqueue `delete_task` + tombstones for all archived tasks so they never resurrect.
   - `importData`: Enqueue imported entities to `syncEngine` and tombstone/delete replaced cloud tasks.
   - `resetProgress`: Delete only the active account's scoped local keys AND enqueue cloud reset/deletes (never `localStorage.clear()` globally).
   - `Leaderboard.tsx` (`pushPresence` / `handleJoinRoom`): Omit `cheersReceived` from member presence updates on existing documents so `firestore.rules:243` stops rejecting every 45s heartbeat with `permission-denied`.
   - `vite.config.ts` / `services/pwaManager.ts`: Add `NetworkOnly` rules for Firebase Auth/Firestore domains and a `CLEAR_USER_CACHES` Service Worker message invoked during atomic logout.
