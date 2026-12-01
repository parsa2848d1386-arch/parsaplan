import { del, get, set } from 'idb-keyval';
import {
    collection,
    Firestore,
    getDocs,
    limit,
    onSnapshot,
    query,
    Unsubscribe,
} from 'firebase/firestore';
import type { ChatSession } from '../components/AIChat/ChatSidebar';
import type { StoredChatAttachment, StoredChatMessage } from '../types';
import {
    createMutationId,
    isCloudSyncAllowed,
    isFirestorePermissionDenied,
    OutboxTransaction,
    syncEngine,
    TombstoneMap,
} from './syncEngine';
import { isSessionTeardownInProgress } from '../utils/sessionIsolation';

const MAX_CLOUD_CHATS_FETCH = 100;
const MAX_MESSAGES_PER_CHAT = 200;
const MAX_MESSAGE_TEXT_LEN = 16_000;
const MAX_CHAT_TITLE_LEN = 200;
const MAX_CHAT_ID_LEN = 128;
const MAX_CLOUD_CHAT_BYTES = 450_000; // Safely well below Firestore 1 MiB document limit

export interface CloudChatDocument {
    id: string;
    title: string;
    messages: StoredChatMessage[];
    timestamp: number;
    createdAt: number;
    updatedAt: number;
    version: number;
    clientMutationId: string;
    messageCount: number;
}

export interface MergeChatsOptions {
    authoritativeCloud?: boolean;
    remoteRemovedIds?: Set<string>;
}

export function getChatStorageKey(userId?: string | null): string {
    const safeUid = userId && userId.trim() ? userId.trim() : 'parsaplan_local_user';
    return `gemini_chat_sessions_${safeUid}`;
}

function toTimestampMs(val: Date | string | number | undefined, fallback = 0): number {
    if (val instanceof Date) {
        const t = val.getTime();
        return Number.isFinite(t) ? t : fallback;
    }
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && val.trim()) {
        const parsed = Date.parse(val);
        if (Number.isFinite(parsed)) return parsed;
    }
    return fallback;
}

function sanitizeAttachmentForCloud(att: StoredChatAttachment): StoredChatAttachment {
    const clean: StoredChatAttachment = {
        type: att.type === 'image' || att.type === 'video' ? att.type : 'file',
        name: String(att.name || 'attachment').slice(0, 160),
    };
    // NEVER upload base64 data: URLs or unsafe schemes to Firestore (prevents 1MB bloat & XSS/SSRF)
    if (typeof att.url === 'string' && /^https:\/\//i.test(att.url.trim()) && att.url.length <= 2048) {
        clean.url = att.url.trim();
    }
    return clean;
}

function sanitizeMessageForCloud(msg: StoredChatMessage): StoredChatMessage {
    const isoTimestamp = new Date(toTimestampMs(msg.timestamp, Date.now())).toISOString();
    const clean: StoredChatMessage = {
        id: String(msg.id || createMutationId()).slice(0, 128),
        text: String(msg.text || '').slice(0, MAX_MESSAGE_TEXT_LEN),
        sender: msg.sender === 'user' ? 'user' : 'ai',
        timestamp: isoTimestamp,
    };
    if (msg.isError) clean.isError = true;
    if (typeof msg.retryText === 'string' && msg.retryText) {
        clean.retryText = msg.retryText.slice(0, 4000);
    }
    if (msg.tasksApplied) clean.tasksApplied = true;
    if (Array.isArray(msg.pendingTasks) && msg.pendingTasks.length > 0) {
        clean.pendingTasks = JSON.parse(JSON.stringify(msg.pendingTasks.slice(0, 30)));
    }
    if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
        clean.attachments = msg.attachments.slice(0, 10).map(sanitizeAttachmentForCloud);
    }
    return clean;
}

/**
 * Hydrates raw local or Firestore chat data into runtime ChatSession objects with Date timestamps.
 */
export function hydrateChatSession(raw: Partial<ChatSession> & { id?: string }): ChatSession | null {
    if (!raw || typeof raw !== 'object' || !raw.id) return null;
    const now = Date.now();
    const updatedAt = toTimestampMs(raw.updatedAt ?? raw.timestamp, now);
    const createdAt = toTimestampMs(raw.createdAt ?? raw.timestamp, updatedAt);
    const rawMessages = Array.isArray(raw.messages) ? raw.messages : [];
    const hydratedMessages: StoredChatMessage[] = rawMessages
        .filter((m): m is StoredChatMessage => Boolean(m && typeof m === 'object' && typeof m.text === 'string'))
        .map((m) => ({
            ...m,
            id: String(m.id || createMutationId()),
            sender: m.sender === 'user' ? 'user' : 'ai',
            timestamp: new Date(toTimestampMs(m.timestamp, updatedAt)),
        }));

    return {
        id: String(raw.id).slice(0, MAX_CHAT_ID_LEN),
        title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.slice(0, MAX_CHAT_TITLE_LEN) : 'چت جدید',
        messages: hydratedMessages,
        timestamp: toTimestampMs(raw.timestamp, updatedAt),
        createdAt,
        updatedAt,
        version: typeof raw.version === 'number' && Number.isFinite(raw.version) && raw.version >= 1 ? raw.version : 1,
        clientMutationId: typeof raw.clientMutationId === 'string' ? raw.clientMutationId : undefined,
        messageCount: hydratedMessages.length,
    };
}

/**
 * Produces a strict Firestore-compliant chat document obeying firestore.rules isValidChatDoc:
 * - <= 14 top-level keys (exact 9 keys)
 * - id <= 128 chars, title <= 200 chars, messageCount <= 500, messages <= 200
 * - OCC metadata: updatedAt >= 0, version >= 1, clientMutationId <= 128
 * - Strips base64 image data URIs and enforces <= 450KB payload cap
 */
export function sanitizeChatSessionForCloud(session: ChatSession): CloudChatDocument {
    const now = Date.now();
    const updatedAt = toTimestampMs(session.updatedAt ?? session.timestamp, now);
    const createdAt = toTimestampMs(session.createdAt ?? session.timestamp, updatedAt);
    const version =
        typeof session.version === 'number' && Number.isFinite(session.version) && session.version >= 1
            ? Math.floor(session.version)
            : 1;
    const clientMutationId =
        typeof session.clientMutationId === 'string' && session.clientMutationId.trim()
            ? session.clientMutationId.slice(0, 128)
            : createMutationId();

    const safeMessages = (Array.isArray(session.messages) ? session.messages : [])
        .slice(-MAX_MESSAGES_PER_CHAT)
        .map(sanitizeMessageForCloud);

    // Enforce byte budget by dropping oldest messages first if a huge chat exceeds 450 KB
    const boundedMessages = [...safeMessages];
    const baseDoc = {
        id: String(session.id || createMutationId()).slice(0, MAX_CHAT_ID_LEN),
        title: String(session.title || 'چت جدید').trim().slice(0, MAX_CHAT_TITLE_LEN) || 'چت جدید',
        timestamp: toTimestampMs(session.timestamp, updatedAt),
        createdAt,
        updatedAt,
        version,
        clientMutationId,
    };

    while (boundedMessages.length > 1) {
        const candidate: CloudChatDocument = {
            ...baseDoc,
            messages: boundedMessages,
            messageCount: Math.min(500, boundedMessages.length),
        };
        if (JSON.stringify(candidate).length <= MAX_CLOUD_CHAT_BYTES) {
            return candidate;
        }
        boundedMessages.shift();
    }

    return {
        ...baseDoc,
        messages: boundedMessages,
        messageCount: Math.min(500, boundedMessages.length),
    };
}

/**
 * Returns true if a chat session contains meaningful user/AI content worth syncing to cloud
 * (avoids cluttering Firestore with empty default 'چت جدید' placeholder tabs).
 */
export function isSyncableChatSession(session: ChatSession): boolean {
    if (!session?.id) return false;
    if (Array.isArray(session.messages) && session.messages.length > 0) return true;
    const trimmedTitle = (session.title || '').trim();
    if (trimmedTitle && trimmedTitle !== 'چت جدید') return true;
    // If the session was already synced before (e.g. cleared by the user), sync the clear!
    return Number(session.version || 0) > 1;
}

/**
 * Stamps monotonic OCC version/timestamp metadata onto a modified ChatSession.
 */
export function stampChatMutation(session: ChatSession, now = Date.now()): ChatSession {
    const prevVersion = typeof session.version === 'number' && Number.isFinite(session.version) ? session.version : 0;
    return {
        ...session,
        timestamp: now,
        createdAt: session.createdAt ?? session.timestamp ?? now,
        updatedAt: now,
        version: Math.max(1, prevVersion + 1),
        clientMutationId: createMutationId(),
        messageCount: Array.isArray(session.messages) ? session.messages.length : 0,
    };
}

/**
 * Merges messages from two concurrent versions of the SAME chat session without losing
 * messages appended independently on different offline devices.
 */
function mergeSessionMessages(
    localMessages: StoredChatMessage[],
    remoteMessages: StoredChatMessage[],
    localIsNewer: boolean
): StoredChatMessage[] {
    // If one side explicitly cleared the chat more recently (empty messages + higher timestamp/version),
    // respect the intentional clear unless the other side added messages AFTER the clear.
    const byId = new Map<string, StoredChatMessage>();

    const primary = localIsNewer ? remoteMessages : localMessages;
    const secondary = localIsNewer ? localMessages : remoteMessages;

    for (const msg of primary) {
        if (!msg?.id) continue;
        byId.set(msg.id, {
            ...msg,
            timestamp: new Date(toTimestampMs(msg.timestamp, Date.now())),
        });
    }

    for (const msg of secondary) {
        if (!msg?.id) continue;
        const existing = byId.get(msg.id);
        if (!existing) {
            byId.set(msg.id, {
                ...msg,
                timestamp: new Date(toTimestampMs(msg.timestamp, Date.now())),
            });
        } else {
            // Preserve local image previews if remote stripped data: URI, and preserve tasksApplied: true
            const mergedAttachments =
                existing.attachments && msg.attachments
                    ? msg.attachments.map((att, idx) => ({
                          ...att,
                          url: att.url || existing.attachments?.[idx]?.url,
                      }))
                    : msg.attachments || existing.attachments;

            byId.set(msg.id, {
                ...existing,
                ...msg,
                tasksApplied: Boolean(existing.tasksApplied || msg.tasksApplied),
                attachments: mergedAttachments,
                timestamp: new Date(
                    Math.max(toTimestampMs(existing.timestamp, 0), toTimestampMs(msg.timestamp, 0)) || Date.now()
                ),
            });
        }
    }

    return Array.from(byId.values())
        .sort((a, b) => toTimestampMs(a.timestamp, 0) - toTimestampMs(b.timestamp, 0))
        .slice(-MAX_MESSAGES_PER_CHAT);
}

/**
 * Conflict-safe multi-device chat session merger:
 * - Respects tombstones (`tombstones.chats`) and pending `delete_chat` outbox ops
 * - Respects remote deletions (`remoteRemovedIds` and `authoritativeCloud`) unless local has pending `upsert_chat`
 * - Preserves unsynced empty local placeholder tabs (not yet uploaded)
 * - Unions messages when two offline devices concurrently append to the same session
 */
export function mergeChatSessions(
    localSessions: ChatSession[],
    remoteSessions: ChatSession[],
    pendingQueue: OutboxTransaction[] = [],
    tombstones?: TombstoneMap,
    options: MergeChatsOptions = {}
): ChatSession[] {
    const dirtyUpsertTimestamps = new Map<string, number>();
    const effectiveDeleted: Record<string, number> = { ...(tombstones?.chats || {}) };

    for (const tx of pendingQueue) {
        const ts = Number(tx.timestamp || 0);
        if (tx.type === 'upsert_chat') {
            dirtyUpsertTimestamps.set(tx.entityId, Math.max(dirtyUpsertTimestamps.get(tx.entityId) || 0, ts));
        } else if (tx.type === 'delete_chat') {
            effectiveDeleted[tx.entityId] = Math.max(effectiveDeleted[tx.entityId] || 0, ts);
        }
    }

    const remoteIdSet = new Set(remoteSessions.map((r) => r.id));
    const mergedMap = new Map<string, ChatSession>();

    for (const localRaw of localSessions) {
        const local = hydrateChatSession(localRaw);
        if (!local) continue;
        if (effectiveDeleted[local.id]) continue;
        if (options.remoteRemovedIds?.has(local.id) && !dirtyUpsertTimestamps.has(local.id)) continue;

        const isLocalDirty = dirtyUpsertTimestamps.has(local.id);
        const isUnsyncedLocalDraft = !isSyncableChatSession(local);

        if (options.authoritativeCloud && !remoteIdSet.has(local.id) && !isLocalDirty && !isUnsyncedLocalDraft) {
            continue;
        }
        mergedMap.set(local.id, local);
    }

    for (const remoteRaw of remoteSessions) {
        const remote = hydrateChatSession(remoteRaw);
        if (!remote) continue;

        const deletedAt = effectiveDeleted[remote.id];
        const remoteTs = toTimestampMs(remote.updatedAt ?? remote.timestamp, 0);
        if (deletedAt && remoteTs <= deletedAt) continue;

        const existingLocal = mergedMap.get(remote.id);
        if (!existingLocal) {
            mergedMap.set(remote.id, remote);
            continue;
        }

        const pendingTs = dirtyUpsertTimestamps.get(remote.id) || 0;
        const localTs = Math.max(toTimestampMs(existingLocal.updatedAt ?? existingLocal.timestamp, 0), pendingTs);
        const localVer = Number(existingLocal.version || 1);
        const remoteVer = Number(remote.version || 1);

        const localIsNewer =
            localTs > remoteTs || (localTs === remoteTs && localVer > remoteVer);

        const winner = localIsNewer ? existingLocal : remote;
        const loser = localIsNewer ? remote : existingLocal;

        // If winner intentionally cleared the conversation (0 messages, higher version/timestamp than loser), keep empty;
        // otherwise merge messages chronologically so concurrent offline replies on two devices are never lost.
        const isIntentionalClear =
            winner.messages.length === 0 &&
            loser.messages.length > 0 &&
            Number(winner.version || 1) > Number(loser.version || 1) &&
            toTimestampMs(winner.updatedAt ?? winner.timestamp, 0) > toTimestampMs(loser.updatedAt ?? loser.timestamp, 0);

        const mergedMessages = isIntentionalClear
            ? []
            : mergeSessionMessages(existingLocal.messages, remote.messages, localIsNewer);

        const bestTitle =
            winner.title && winner.title !== 'چت جدید'
                ? winner.title
                : loser.title || 'چت جدید';

        const mergedUpdatedAt = Math.max(localTs, remoteTs);
        const localIds = new Set(existingLocal.messages.map((m) => m.id));
        const remoteIds = new Set(remote.messages.map((m) => m.id));
        const hasDistinctLocalMessages = existingLocal.messages.some((m) => !remoteIds.has(m.id));
        const hasDistinctRemoteMessages = remote.messages.some((m) => !localIds.has(m.id));
        const hadConcurrentDivergence = !isIntentionalClear && hasDistinctLocalMessages && hasDistinctRemoteMessages;
        const resolvedVersion = hadConcurrentDivergence
            ? Math.max(localVer, remoteVer) + 1
            : Math.max(localVer, remoteVer);

        mergedMap.set(remote.id, {
            ...winner,
            title: bestTitle,
            messages: mergedMessages,
            timestamp: mergedUpdatedAt,
            createdAt: Math.min(
                toTimestampMs(existingLocal.createdAt, mergedUpdatedAt),
                toTimestampMs(remote.createdAt, mergedUpdatedAt)
            ),
            updatedAt: hadConcurrentDivergence ? Math.max(mergedUpdatedAt, Date.now()) : mergedUpdatedAt,
            version: resolvedVersion,
            clientMutationId: hadConcurrentDivergence ? createMutationId() : winner.clientMutationId,
            messageCount: mergedMessages.length,
        });
    }

    return Array.from(mergedMap.values()).sort(
        (a, b) => toTimestampMs(b.updatedAt ?? b.timestamp, 0) - toTimestampMs(a.updatedAt ?? a.timestamp, 0)
    );
}

/**
 * Loads user-scoped AI chat sessions from IndexedDB (with legacy localStorage fallback ONLY for guest).
 */
export async function loadLocalChats(userId?: string | null): Promise<ChatSession[]> {
    if (isSessionTeardownInProgress()) return [];
    const safeUid = userId && userId.trim() ? userId.trim() : 'parsaplan_local_user';
    const storageKey = getChatStorageKey(safeUid);
    try {
        let raw = await get<unknown>(storageKey);
        if (!raw && safeUid === 'parsaplan_local_user') {
            const legacyRaw = localStorage.getItem('gemini_chat_sessions');
            if (legacyRaw) {
                raw = JSON.parse(legacyRaw);
            }
        }
        if (!Array.isArray(raw)) return [];
        return raw
            .map((item) => hydrateChatSession(item as Partial<ChatSession>))
            .filter((s): s is ChatSession => s !== null);
    } catch (err) {
        console.warn('[ChatSync] Failed loading local chats:', err);
        return [];
    }
}

/**
 * Saves user-scoped AI chat sessions to IndexedDB (skips if logout teardown is active).
 */
export async function saveLocalChats(userId: string | null | undefined, sessions: ChatSession[]): Promise<void> {
    if (isSessionTeardownInProgress()) return;
    const safeUid = userId && userId.trim() ? userId.trim() : 'parsaplan_local_user';
    const storageKey = getChatStorageKey(safeUid);
    try {
        await set(storageKey, sessions);
    } catch (err) {
        console.warn('[ChatSync] Failed saving local chats:', err);
    }
}

/**
 * Clears user-scoped AI chat sessions from IndexedDB (and legacy unscoped localStorage key for guest).
 */
export async function clearLocalChats(userId: string | null | undefined): Promise<void> {
    const safeUid = userId && userId.trim() ? userId.trim() : 'parsaplan_local_user';
    const storageKey = getChatStorageKey(safeUid);
    try {
        await del(storageKey);
        if (safeUid === 'parsaplan_local_user') {
            localStorage.removeItem('gemini_chat_sessions');
        }
    } catch (err) {
        console.warn('[ChatSync] Failed clearing local chats:', err);
    }
}

/**
 * Fetches all cloud AI chat sessions for the authenticated user from Firestore `users/{uid}/chats`.
 */
export async function fetchCloudChats(db: Firestore | null, userId: string): Promise<ChatSession[] | null> {
    if (!db || !userId || userId === 'parsaplan_local_user') return null;
    const snap = await getDocs(query(collection(db, 'users', userId, 'chats'), limit(MAX_CLOUD_CHATS_FETCH)));
    const list: ChatSession[] = [];
    snap.forEach((docSnap) => {
        const data = docSnap.data() as Partial<ChatSession>;
        const hydrated = hydrateChatSession({ ...data, id: data.id || docSnap.id });
        if (hydrated) list.push(hydrated);
    });
    return list;
}

/**
 * Subscribes to live Firestore updates on `users/{uid}/chats` for real-time cross-device sync.
 */
export function subscribeToCloudChats(
    db: Firestore | null,
    userId: string,
    onSnapshotData: (remoteSessions: ChatSession[], remoteRemovedIds: Set<string>) => void,
    onError?: (err: unknown) => void
): Unsubscribe {
    if (!db || !userId || userId === 'parsaplan_local_user') {
        return () => {};
    }
    return onSnapshot(
        query(collection(db, 'users', userId, 'chats'), limit(MAX_CLOUD_CHATS_FETCH)),
        (querySnap) => {
            if (querySnap.metadata?.hasPendingWrites) return;
            const remoteSessions: ChatSession[] = [];
            querySnap.forEach((d) => {
                const data = d.data() as Partial<ChatSession>;
                const hydrated = hydrateChatSession({ ...data, id: data.id || d.id });
                if (hydrated) remoteSessions.push(hydrated);
            });
            const remoteRemovedIds = new Set<string>();
            if (typeof querySnap.docChanges === 'function') {
                for (const change of querySnap.docChanges()) {
                    if (change.type === 'removed') remoteRemovedIds.add(change.doc.id);
                }
            }
            onSnapshotData(remoteSessions, remoteRemovedIds);
        },
        (err) => {
            if (isFirestorePermissionDenied(err)) {
                console.warn('[ChatSync] Firestore chats listener permission-denied.');
            } else {
                console.warn('[ChatSync] Firestore chats listener error:', err);
            }
            onError?.(err);
        }
    );
}

/**
 * Persists a chat session upsert to the durable cloud outbox and flushes when online.
 */
export async function persistChatUpsert(
    db: Firestore | null,
    userId: string | undefined,
    user: unknown,
    session: ChatSession
): Promise<void> {
    if (isSessionTeardownInProgress()) return;
    if (!isCloudSyncAllowed(db, userId, user) || !userId) return;
    if (!isSyncableChatSession(session)) return;

    const payload = sanitizeChatSessionForCloud(session);
    await syncEngine.clearTombstone(userId, 'chats', payload.id);
    await syncEngine.enqueue(userId, {
        type: 'upsert_chat',
        entityId: payload.id,
        payload,
    });
    if (db && (typeof navigator === 'undefined' || navigator.onLine)) {
        await syncEngine.flushOutbox(db, userId, user).catch((err) => {
            console.warn('[ChatSync] Deferred chat upsert flush:', err);
        });
    }
}

/**
 * Records a tombstone + durable outbox deletion for a deleted chat session so it never resurrects on any device.
 */
export async function persistChatDelete(
    db: Firestore | null,
    userId: string | undefined,
    user: unknown,
    chatId: string
): Promise<void> {
    if (isSessionTeardownInProgress()) return;
    if (!isCloudSyncAllowed(db, userId, user) || !userId || !chatId) return;

    await syncEngine.recordTombstone(userId, 'chats', chatId);
    await syncEngine.enqueue(userId, {
        type: 'delete_chat',
        entityId: chatId,
    });
    if (db && (typeof navigator === 'undefined' || navigator.onLine)) {
        await syncEngine.flushOutbox(db, userId, user).catch((err) => {
            console.warn('[ChatSync] Deferred chat delete flush:', err);
        });
    }
}

/**
 * Hydrates initial chats on sign-in/page load, migrating any pre-M5 non-empty local chats
 * into Firestore while converging with existing cloud chats and respecting tombstones.
 */
export async function hydrateAndSyncChats(
    db: Firestore | null,
    userId: string | undefined,
    user: unknown
): Promise<ChatSession[]> {
    const safeUid = userId && userId.trim() ? userId.trim() : 'parsaplan_local_user';
    const localSessions = await loadLocalChats(safeUid);
    if (isSessionTeardownInProgress()) return [];

    if (!isCloudSyncAllowed(db, safeUid, user) || !db) {
        return localSessions;
    }

    try {
        // Pull remote cloud chats FIRST before pushing queued offline chat edits so concurrent
        // messages appended on another device are merged with a monotonic version bump instead of
        // being overwritten or rejected by Firestore isMonotonicVersion rules.
        const [remoteSessions, pendingQueue, tombstones] = await Promise.all([
            fetchCloudChats(db, safeUid),
            syncEngine.getQueue(safeUid),
            syncEngine.getTombstones(safeUid),
        ]);

        if (isSessionTeardownInProgress() || remoteSessions === null) {
            return localSessions;
        }

        const isLegacyLocalMigration =
            remoteSessions.length === 0 &&
            localSessions.some((s) => isSyncableChatSession(s) && !tombstones.chats?.[s.id]);

        const merged = mergeChatSessions(localSessions, remoteSessions, pendingQueue, tombstones, {
            authoritativeCloud: !isLegacyLocalMigration,
        });

        await saveLocalChats(safeUid, merged);

        // Re-stage merged versions of any dirty queued chat upserts so outbox flush pushes
        // the combined message history with strictly monotonic version >= remote.version.
        const dirtyUpsertIds = new Set(
            pendingQueue.filter((tx) => tx.type === 'upsert_chat').map((tx) => tx.entityId)
        );
        const reStagedUpserts = merged
            .filter((s) => dirtyUpsertIds.has(s.id) && isSyncableChatSession(s) && !tombstones.chats?.[s.id])
            .map((s) => {
                const cloudDoc = sanitizeChatSessionForCloud(s);
                return {
                    type: 'upsert_chat' as const,
                    entityId: cloudDoc.id,
                    payload: cloudDoc,
                };
            });

        if (reStagedUpserts.length > 0) {
            await syncEngine.enqueueMany(safeUid, reStagedUpserts);
        }

        // Migrate legacy pre-M5 non-empty local chats to Firestore once
        if (isLegacyLocalMigration) {
            const toMigrate = merged
                .filter((s) => isSyncableChatSession(s) && !tombstones.chats?.[s.id] && !dirtyUpsertIds.has(s.id))
                .map((s) => {
                    const cloudDoc = sanitizeChatSessionForCloud(s);
                    return {
                        type: 'upsert_chat' as const,
                        entityId: cloudDoc.id,
                        payload: cloudDoc,
                    };
                });
            if (toMigrate.length > 0) {
                await syncEngine.enqueueMany(safeUid, toMigrate);
            }
        }

        // Now safely flush any queued chat upserts/deletes when online
        const postQueue = await syncEngine.getQueue(safeUid);
        if (
            postQueue.some((tx) => tx.type === 'upsert_chat' || tx.type === 'delete_chat') &&
            (typeof navigator === 'undefined' || navigator.onLine)
        ) {
            await syncEngine.flushOutbox(db, safeUid, user).catch(() => {});
        }

        return merged;
    } catch (err) {
        console.warn('[ChatSync] Cloud chat hydration failed, falling back to local cache:', err);
        return localSessions;
    }
}

/**
 * Appends a proactive AI nudge into the user's newest chat session (or creates one),
 * saves to user-scoped IndexedDB, and syncs to Firestore so all devices see it.
 */
export async function injectProactiveChatMessage(
    text: string,
    db: Firestore | null,
    userId: string | undefined,
    user: unknown
): Promise<ChatSession | null> {
    if (isSessionTeardownInProgress()) return null;
    const safeUid = userId && userId.trim() ? userId.trim() : 'parsaplan_local_user';
    const existing = await loadLocalChats(safeUid);
    if (isSessionTeardownInProgress()) return null;

    const now = Date.now();
    const newMsg: StoredChatMessage = {
        id: typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : createMutationId(),
        text,
        sender: 'ai',
        timestamp: new Date(now),
    };

    let targetSession: ChatSession;
    let nextSessions: ChatSession[];

    if (existing.length > 0) {
        const first = existing[0];
        targetSession = stampChatMutation(
            {
                ...first,
                messages: [...first.messages, newMsg],
            },
            now
        );
        nextSessions = [targetSession, ...existing.slice(1)];
    } else {
        targetSession = stampChatMutation(
            {
                id:
                    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
                        ? crypto.randomUUID()
                        : createMutationId(),
                title: 'دستیار پیش‌قدم',
                messages: [newMsg],
                timestamp: now,
                createdAt: now,
            },
            now
        );
        nextSessions = [targetSession];
    }

    await saveLocalChats(safeUid, nextSessions);
    await persistChatUpsert(db, safeUid, user, targetSession);
    return targetSession;
}
