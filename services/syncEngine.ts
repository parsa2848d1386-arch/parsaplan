import { get, set, del } from 'idb-keyval';
import {
    collection,
    doc,
    Firestore,
    getDoc,
    getDocs,
    limit,
    query,
    setDoc,
    writeBatch,
} from 'firebase/firestore';
import { AppDataV1 } from '../utils/StorageManager';
import {
    AppSettings,
    Flashcard,
    NotebookPage,
    RoutineSlotState,
    StudySession,
    SubjectTask,
    SyncConflictEvent,
} from '../types';

export type OutboxOpType =
    | 'upsert_task'
    | 'delete_task'
    | 'upsert_session'
    | 'delete_session'
    | 'upsert_flashcard'
    | 'delete_flashcard'
    | 'upsert_page'
    | 'delete_page'
    | 'upsert_chat'
    | 'delete_chat'
    | 'save_profile';

export type TombstoneCollection = 'tasks' | 'sessions' | 'flashcards' | 'pages' | 'chats';

export interface TombstoneMap {
    tasks: Record<string, number>;
    sessions: Record<string, number>;
    flashcards: Record<string, number>;
    pages: Record<string, number>;
    chats?: Record<string, number>;
}

export interface OutboxTransaction {
    id: string;
    clientCommandId: string;
    type: OutboxOpType;
    entityId: string;
    payload?: unknown;
    timestamp: number;
    retryCount: number;
    lastError?: string;
}

export interface MergeResult {
    state: Partial<AppDataV1>;
    conflicts: SyncConflictEvent[];
}

export interface RemoteCollectionMergeResult<T extends { id: string }> {
    items: T[];
    conflicts: SyncConflictEvent[];
    changed: boolean;
}

const getOutboxKey = (userId: string) => `parsaplan_outbox_${userId}`;
const getDeadLetterKey = (userId: string) => `parsaplan_deadletter_${userId}`;
const getTombstoneKey = (userId: string) => `parsaplan_tombstones_${userId}`;
export const GUEST_CHANGES_KEY = 'parsaplan_guest_changes';

const MAX_RETRY_COUNT = 5;
const MAX_OUTBOX_SIZE = 500;
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;
const JITTER_FACTOR = 0.5;
const SYNC_BROADCAST_CHANNEL = 'parsaplan_sync_channel';

const DEVICE_LOCAL_SETTING_KEYS = new Set(['darkMode', 'bioTheme', 'themePreference', 'themePalette']);
const TASK_KEY_LIMIT = 25;

function createSecureId(prefix: string): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    }
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
        const bytes = new Uint8Array(8);
        crypto.getRandomValues(bytes);
        const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
        return `${prefix}_${hex}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;
}

export function createMutationId(): string {
    return createSecureId('mut');
}

/**
 * Exponential backoff with +/-50% jitter to avoid thundering-herd retries on reconnect.
 */
export function calculateBackoff(attempt: number): number {
    const safeAttempt = Math.max(0, Math.min(10, Math.floor(attempt)));
    const delay = Math.min(INITIAL_BACKOFF_MS * 2 ** safeAttempt, MAX_BACKOFF_MS);
    const jitter = delay * JITTER_FACTOR * (Math.random() * 2 - 1);
    return Math.max(250, Math.floor(delay + jitter));
}

/**
 * Verifies real reachability beyond navigator.onLine (handles captive portals).
 */
export async function checkConnectivity(timeoutMs = 4000): Promise<boolean> {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return false;
    if (typeof fetch !== 'function') return true;
    try {
        const signal =
            typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
                ? AbortSignal.timeout(timeoutMs)
                : undefined;
        const response = await fetch('/api/health', {
            method: 'GET',
            cache: 'no-store',
            ...(signal ? { signal } : {}),
        });
        return response.ok;
    } catch {
        return false;
    }
}

/**
 * Cryptographically unique identifier per browser tab so Firestore listeners can skip self-echoes.
 */
export const CLIENT_INSTANCE_ID = createSecureId('cli');

/**
 * Strips client-only secrets, device-local theme keys, and bounds values before cloud persistence.
 */
export function sanitizeSnapshotForCloud(snapshot: Partial<AppDataV1>): Record<string, unknown> {
    const cloned = JSON.parse(JSON.stringify(snapshot)) as Record<string, unknown>;
    if (cloned.settings && typeof cloned.settings === 'object') {
        const settingsObj = cloned.settings as Record<string, unknown>;
        if ('geminiApiKey' in settingsObj) {
            delete settingsObj.geminiApiKey;
        }
        // Product policy: theme preferences stay strictly device-local and are never uploaded to cloud
        for (const themeKey of DEVICE_LOCAL_SETTING_KEYS) {
            if (themeKey in settingsObj) {
                delete settingsObj[themeKey];
            }
        }
    }
    if (typeof cloned.userName === 'string') {
        cloned.userName = cloned.userName.trim().slice(0, 80);
    }
    if (cloned.xp !== undefined) {
        const numericXp = Number(cloned.xp);
        cloned.xp = Number.isFinite(numericXp) ? Math.min(5_000_000, Math.max(0, numericXp)) : 0;
    }
    // Root profile doc must NEVER carry subcollection arrays (keeps root key count safely <= 28)
    delete cloned.tasks;
    delete cloned.sessions;
    delete cloned.flashcards;
    delete cloned.notebookPages;
    delete cloned.customSubjects;
    return cloned;
}

/**
 * Strips undefined/null optional fields and enforces Firestore document key bounds while stamping OCC metadata.
 */
function sanitizeEntityForCloud(
    payload: unknown,
    fallbackTs: number,
    fallbackMutationId: string,
    opType: OutboxOpType
): Record<string, unknown> | undefined {
    if (!payload || typeof payload !== 'object') return undefined;
    const raw = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;

    if (raw.deletedAt === null || raw.deletedAt === undefined) {
        delete raw.deletedAt;
    }

    if (opType === 'upsert_page') {
        if (typeof raw.updatedAt !== 'string' && typeof raw.updatedAt !== 'number') {
            raw.updatedAt = new Date(fallbackTs).toISOString();
        }
    } else if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt)) {
        raw.updatedAt = fallbackTs;
    }

    if (typeof raw.version !== 'number' || !Number.isFinite(raw.version) || raw.version < 1) {
        raw.version = 1;
    }

    if (typeof raw.clientMutationId !== 'string' || !raw.clientMutationId) {
        raw.clientMutationId = fallbackMutationId;
    }

    // Ensure task docs always obey firestore.rules data.keys().size() <= 25
    if (opType === 'upsert_task' && Object.keys(raw).length > TASK_KEY_LIMIT) {
        const trimmableEmptyKeys = ['note', 'testRange', 'startTime', 'lastStudiedAt', 'energyLevel'];
        for (const k of trimmableEmptyKeys) {
            if (Object.keys(raw).length <= TASK_KEY_LIMIT) break;
            if (raw[k] === '' || raw[k] === null) delete raw[k];
        }
        const trimmableEmptyArrays = ['blocks', 'tags', 'subTasks'];
        for (const k of trimmableEmptyArrays) {
            if (Object.keys(raw).length <= TASK_KEY_LIMIT) break;
            if (Array.isArray(raw[k]) && (raw[k] as unknown[]).length === 0) delete raw[k];
        }
    }

    return raw;
}

export function isCloudSyncAllowed(db: Firestore | null, userId: string | undefined, user: unknown): boolean {
    if (!db || !user || !userId || userId === 'parsaplan_local_user') return false;
    const uid = typeof user === 'object' && user !== null && 'uid' in user ? (user as { uid?: string }).uid : undefined;
    return !uid || uid === userId;
}

export function isFirestorePermissionDenied(err: unknown): boolean {
    const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: string }).code) : '';
    const msg = err instanceof Error ? err.message : String(err || '');
    return code.includes('permission-denied') || msg.includes('Missing or insufficient permissions');
}

export function createEmptyTombstones(): TombstoneMap {
    return { tasks: {}, sessions: {}, flashcards: {}, pages: {}, chats: {} };
}

function getEntityTimestamp(entity: unknown, fallbackTs = 0): number {
    if (!entity || typeof entity !== 'object') return fallbackTs;
    const record = entity as Record<string, unknown>;
    if (typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)) return record.updatedAt;
    if (typeof record.updatedAt === 'string') {
        const parsed = Date.parse(record.updatedAt);
        if (Number.isFinite(parsed)) return parsed;
    }
    if (typeof record.createdAt === 'number' && Number.isFinite(record.createdAt)) return record.createdAt;
    if (typeof record.createdAt === 'string') {
        const parsed = Date.parse(record.createdAt);
        if (Number.isFinite(parsed)) return parsed;
    }
    return fallbackTs;
}

function getEntityVersion(entity: unknown): number {
    if (!entity || typeof entity !== 'object') return 0;
    const record = entity as Record<string, unknown>;
    return typeof record.version === 'number' && Number.isFinite(record.version) ? record.version : 0;
}

function getEntityMutationId(entity: unknown): string | undefined {
    if (!entity || typeof entity !== 'object') return undefined;
    const record = entity as Record<string, unknown>;
    return typeof record.clientMutationId === 'string' && record.clientMutationId ? record.clientMutationId : undefined;
}

function valuesEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a === undefined || b === undefined || a === null || b === null) return false;
    if (typeof a !== typeof b) return false;
    if (typeof a === 'object') {
        try {
            return JSON.stringify(a) === JSON.stringify(b);
        } catch {
            return false;
        }
    }
    return false;
}

function pickWinningEntity<T extends { id: string }>(
    entityType: 'task' | 'session' | 'flashcard' | 'page',
    localItem: T,
    remoteItem: T,
    pendingTxTs: number | undefined,
    conflicts: SyncConflictEvent[]
): T {
    const localMut = getEntityMutationId(localItem);
    const remoteMut = getEntityMutationId(remoteItem);
    if (localMut && remoteMut && localMut === remoteMut) {
        return remoteItem;
    }

    const isLocalDirty = pendingTxTs !== undefined;
    // Use 0 fallback so unstamped legacy local records NEVER beat explicitly timestamped cloud updates;
    // for dirty local items, respect the outbox mutation timestamp (max of entity.updatedAt and tx.timestamp).
    const rawLocalTs = getEntityTimestamp(localItem, 0);
    const localTs = isLocalDirty ? Math.max(rawLocalTs, pendingTxTs) : rawLocalTs;
    const remoteTs = getEntityTimestamp(remoteItem, 0);
    const localVer = getEntityVersion(localItem);
    const remoteVer = getEntityVersion(remoteItem);

    let winner: 'local' | 'remote';
    if (isLocalDirty) {
        // Local has pending unsynced edit:
        // - If remote is older or equal -> Local Intent Protection keeps local edit.
        // - If remote is strictly newer -> Latest edit wins (field/entity LWW) + surface conflict notification.
        if (remoteTs > localTs) {
            winner = 'remote';
        } else if (remoteTs < localTs) {
            winner = 'local';
        } else if (remoteVer > localVer) {
            winner = 'remote';
        } else {
            winner = 'local';
        }
    } else {
        if (remoteTs > localTs) {
            winner = 'remote';
        } else if (localTs > remoteTs) {
            winner = 'local';
        } else if (remoteVer > localVer) {
            winner = 'remote';
        } else if (localVer > remoteVer) {
            winner = 'local';
        } else {
            // Deterministic tie-break: remote wins so all devices converge to the exact same state
            winner = 'remote';
        }
    }

    // Emit conflict notification ONLY on genuine concurrent same-entity conflict
    const isGenuineConcurrentConflict =
        isLocalDirty &&
        remoteTs > 0 &&
        localTs > 0 &&
        localMut !== remoteMut &&
        !valuesEqual(
            stripMetaForDiff(localItem as unknown as Record<string, unknown>),
            stripMetaForDiff(remoteItem as unknown as Record<string, unknown>)
        );

    if (isGenuineConcurrentConflict) {
        const localRec = localItem as unknown as Record<string, unknown>;
        const remoteRec = remoteItem as unknown as Record<string, unknown>;
        const changedField = findPrimaryChangedField(localRec, remoteRec);
        const displayLabel =
            typeof remoteRec.topic === 'string' && remoteRec.topic
                ? remoteRec.topic
                : typeof localRec.topic === 'string' && localRec.topic
                  ? localRec.topic
                  : typeof remoteRec.subjectName === 'string' && remoteRec.subjectName
                    ? remoteRec.subjectName
                    : typeof remoteRec.title === 'string' && remoteRec.title
                      ? remoteRec.title
                      : localItem.id;

        conflicts.push({
            id: createSecureId('cfl'),
            entityType,
            entityId: localItem.id,
            field: changedField,
            label: displayLabel,
            winner,
            localValue: localRec[changedField],
            remoteValue: remoteRec[changedField],
            resolvedAt: Date.now(),
        });
    }

    return winner === 'remote' ? remoteItem : localItem;
}

function stripMetaForDiff(rec: Record<string, unknown>): Record<string, unknown> {
    const copy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
        if (k === 'updatedAt' || k === 'version' || k === 'clientMutationId' || k === 'deletedAt') continue;
        if (v !== undefined) copy[k] = v;
    }
    return copy;
}

function findPrimaryChangedField(localRec: Record<string, unknown>, remoteRec: Record<string, unknown>): string {
    const priorityFields = ['isCompleted', 'status', 'topic', 'date', 'subject', 'details', 'title', 'boxId'];
    for (const f of priorityFields) {
        if (!valuesEqual(localRec[f], remoteRec[f])) return f;
    }
    const keys = new Set([...Object.keys(localRec), ...Object.keys(remoteRec)]);
    for (const k of keys) {
        if (k === 'updatedAt' || k === 'version' || k === 'clientMutationId' || k === 'deletedAt') continue;
        if (!valuesEqual(localRec[k], remoteRec[k])) return k;
    }
    return 'record';
}

function mergeEntityArray<T extends { id: string }>(
    entityType: 'task' | 'session' | 'flashcard' | 'page',
    localList: T[] | undefined,
    cloudList: T[] | undefined,
    dirtyUpsertTimestamps: Map<string, number>,
    deletedIds: Record<string, number>,
    conflicts: SyncConflictEvent[],
    remoteRemovedIds?: Set<string>,
    authoritativeCloud = false
): T[] {
    const mergedMap = new Map<string, T>();
    const localItems = Array.isArray(localList) ? localList : [];
    const cloudItems = Array.isArray(cloudList) ? cloudList : [];
    const cloudIdSet = authoritativeCloud ? new Set(cloudItems.map((c) => c?.id).filter(Boolean)) : null;

    for (const item of localItems) {
        if (!item?.id) continue;
        if (deletedIds[item.id]) continue;
        // If remote explicitly deleted this doc in a live snapshot, remove it unless local has a pending upsert
        if (remoteRemovedIds?.has(item.id) && !dirtyUpsertTimestamps.has(item.id)) continue;
        // When reconciling against an authoritative full cloud subcollection snapshot,
        // local items missing from cloud were deleted on another device unless we have an unsynced local upsert
        if (cloudIdSet && !cloudIdSet.has(item.id) && !dirtyUpsertTimestamps.has(item.id)) continue;
        mergedMap.set(item.id, item);
    }

    for (const remoteItem of cloudItems) {
        if (!remoteItem?.id) continue;
        const deletedAt = deletedIds[remoteItem.id];
        if (deletedAt) {
            const remoteUpdatedAt = getEntityTimestamp(remoteItem, 0);
            if (remoteUpdatedAt <= deletedAt) continue;
        }

        const existingLocal = mergedMap.get(remoteItem.id);
        if (!existingLocal) {
            mergedMap.set(remoteItem.id, remoteItem);
        } else {
            const winning = pickWinningEntity(
                entityType,
                existingLocal,
                remoteItem,
                dirtyUpsertTimestamps.get(remoteItem.id),
                conflicts
            );
            mergedMap.set(remoteItem.id, winning);
        }
    }

    return Array.from(mergedMap.values());
}

/**
 * Reconciles routine completion per slot with timestamps so unchecking on one device
 * never gets resurrected by an older checked state on another device.
 */
function mergeRoutineStates(
    localRoutine: string[] | undefined,
    localState: Record<string, RoutineSlotState> | undefined,
    cloudRoutine: string[] | undefined,
    cloudState: Record<string, RoutineSlotState> | undefined,
    hasPendingProfile: boolean,
    conflicts: SyncConflictEvent[]
): { routine: string[]; routineState: Record<string, RoutineSlotState> } {
    const mergedState: Record<string, RoutineSlotState> = {};

    // Seed legacy checked arrays at timestamp 0 so explicit timestamped toggles always win
    for (const key of cloudRoutine || []) {
        if (key) mergedState[key] = { completed: true, updatedAt: 0 };
    }
    for (const key of localRoutine || []) {
        if (key && !mergedState[key]) mergedState[key] = { completed: true, updatedAt: 0 };
    }

    const allKeys = new Set<string>([
        ...Object.keys(mergedState),
        ...Object.keys(cloudState || {}),
        ...Object.keys(localState || {}),
    ]);

    for (const key of allKeys) {
        const l = localState?.[key];
        const c = cloudState?.[key];
        if (l && c) {
            if (l.updatedAt > c.updatedAt) {
                mergedState[key] = l;
            } else if (c.updatedAt > l.updatedAt) {
                mergedState[key] = c;
                if (hasPendingProfile && l.completed !== c.completed && l.updatedAt > 0 && c.updatedAt > 0) {
                    conflicts.push({
                        id: createSecureId('cfl'),
                        entityType: 'routine',
                        entityId: key,
                        field: 'completed',
                        label: `روتین ${key}`,
                        winner: 'remote',
                        localValue: l.completed,
                        remoteValue: c.completed,
                        resolvedAt: Date.now(),
                    });
                }
            } else {
                // Exact timestamp tie -> deterministic remote wins
                mergedState[key] = c;
            }
        } else if (l) {
            mergedState[key] = l;
        } else if (c) {
            mergedState[key] = c;
        }
    }

    const routine = Object.entries(mergedState)
        .filter(([, entry]) => entry.completed)
        .map(([key]) => key)
        .sort();

    return { routine, routineState: mergedState };
}

function mergeFieldLWW<T>(
    fieldKey: string,
    label: string,
    localVal: T,
    cloudVal: T,
    localFieldUpdatedAt: Record<string, number>,
    cloudFieldUpdatedAt: Record<string, number>,
    fallbackLocalWins: boolean,
    hasPendingProfile: boolean,
    conflicts: SyncConflictEvent[],
    entityType: 'profile' | 'settings' = 'profile'
): { value: T; ts: number } {
    const lTs = Number(localFieldUpdatedAt[fieldKey] || 0);
    const cTs = Number(cloudFieldUpdatedAt[fieldKey] || 0);

    if (valuesEqual(localVal, cloudVal)) {
        return { value: localVal !== undefined ? localVal : cloudVal, ts: Math.max(lTs, cTs) };
    }

    if (lTs > 0 || cTs > 0) {
        if (lTs > cTs) {
            return { value: localVal, ts: lTs };
        }
        if (cTs > lTs) {
            if (hasPendingProfile && lTs > 0 && localVal !== undefined && cloudVal !== undefined) {
                conflicts.push({
                    id: createSecureId('cfl'),
                    entityType,
                    entityId: fieldKey,
                    field: fieldKey,
                    label,
                    winner: 'remote',
                    localValue: localVal,
                    remoteValue: cloudVal,
                    resolvedAt: Date.now(),
                });
            }
            return { value: cloudVal, ts: cTs };
        }
        // Equal explicit timestamps -> deterministic remote wins unless remote is undefined
        return { value: cloudVal !== undefined ? cloudVal : localVal, ts: cTs };
    }

    if (fallbackLocalWins) {
        return { value: localVal !== undefined ? localVal : cloudVal, ts: 0 };
    }
    return { value: cloudVal !== undefined ? cloudVal : localVal, ts: 0 };
}

function mergeSettingsLWW(
    localSettings: Partial<AppSettings> | undefined,
    cloudSettings: Partial<AppSettings> | undefined,
    localFieldTs: Record<string, number>,
    cloudFieldTs: Record<string, number>,
    fallbackLocalWins: boolean,
    hasPendingProfile: boolean,
    mergedFieldTs: Record<string, number>,
    conflicts: SyncConflictEvent[]
): AppSettings {
    const localObj = (localSettings || {}) as Record<string, unknown>;
    const cloudObj = (cloudSettings || {}) as Record<string, unknown>;
    const result: Record<string, unknown> = {};

    const keys = new Set([...Object.keys(cloudObj), ...Object.keys(localObj)]);
    for (const key of keys) {
        if (key === 'geminiApiKey') continue;
        // Device-local visual theme keys NEVER accept cloud values
        if (DEVICE_LOCAL_SETTING_KEYS.has(key)) {
            if (key in localObj) result[key] = localObj[key];
            continue;
        }
        const fieldKey = `settings.${key}`;
        const resolved = mergeFieldLWW(
            fieldKey,
            `تنظیم ${key}`,
            localObj[key],
            cloudObj[key],
            localFieldTs,
            cloudFieldTs,
            fallbackLocalWins,
            hasPendingProfile,
            conflicts,
            'settings'
        );
        if (resolved.value !== undefined) {
            result[key] = resolved.value;
        }
        if (resolved.ts > 0) {
            mergedFieldTs[fieldKey] = resolved.ts;
        }
    }

    return result as unknown as AppSettings;
}

/**
 * Field-Level LWW Local+Cloud State Merger with Conflict Reporting (Milestone 3):
 * - Protects all pending outbox entities ("Local Intent Protection") while resolving true
 *   concurrent same-field conflicts by newest timestamp + emitting structured SyncConflictEvent[]
 * - Respects tombstones so offline deletions are never resurrected
 * - Uses timestamped routineState so unchecking a routine slot converges across devices
 * - Merges profile & functional settings field-by-field via fieldUpdatedAt while keeping theme device-local
 */
export interface MergeOptions {
    /** When true, cloud subcollection arrays are authoritative full snapshots (absent clean local items were deleted remotely). */
    authoritativeCloudCollections?: boolean;
}

export function mergeLocalAndCloudStateWithConflicts(
    local: Partial<AppDataV1> | null | undefined,
    cloud: Partial<AppDataV1>,
    pendingQueue: OutboxTransaction[] = [],
    tombstones: TombstoneMap = createEmptyTombstones(),
    options: MergeOptions = {}
): MergeResult {
    const conflicts: SyncConflictEvent[] = [];

    if (!local) {
        const mergedRoutine = mergeRoutineStates(
            undefined,
            undefined,
            cloud.routine,
            cloud.routineState,
            false,
            conflicts
        );
        return {
            state: {
                ...cloud,
                routine: mergedRoutine.routine,
                routineState: mergedRoutine.routineState,
                tasks: (cloud.tasks || []).filter((t) => !tombstones.tasks[t.id]),
                sessions: (cloud.sessions || []).filter((s) => !tombstones.sessions[s.id]),
                flashcards: (cloud.flashcards || []).filter((c) => !tombstones.flashcards[c.id]),
                notebookPages: (cloud.notebookPages || []).filter((p) => !tombstones.pages[p.id]),
            },
            conflicts,
        };
    }

    const localTs = Number(local.lastUpdated || 0);
    const cloudTs = Number(cloud.lastUpdated || 0);
    const hasPendingProfile = pendingQueue.some((tx) => tx.type === 'save_profile');

    const dirtyTasks = new Map<string, number>();
    const dirtySessions = new Map<string, number>();
    const dirtyFlashcards = new Map<string, number>();
    const dirtyPages = new Map<string, number>();

    const effectiveTombstones: TombstoneMap = {
        tasks: { ...tombstones.tasks },
        sessions: { ...tombstones.sessions },
        flashcards: { ...tombstones.flashcards },
        pages: { ...tombstones.pages },
        chats: { ...(tombstones.chats || {}) },
    };

    for (const tx of pendingQueue) {
        const txTs = Number(tx.timestamp || 0);
        if (tx.type === 'upsert_task') dirtyTasks.set(tx.entityId, Math.max(dirtyTasks.get(tx.entityId) || 0, txTs));
        else if (tx.type === 'delete_task') effectiveTombstones.tasks[tx.entityId] = txTs;
        else if (tx.type === 'upsert_session') dirtySessions.set(tx.entityId, Math.max(dirtySessions.get(tx.entityId) || 0, txTs));
        else if (tx.type === 'delete_session') effectiveTombstones.sessions[tx.entityId] = txTs;
        else if (tx.type === 'upsert_flashcard') dirtyFlashcards.set(tx.entityId, Math.max(dirtyFlashcards.get(tx.entityId) || 0, txTs));
        else if (tx.type === 'delete_flashcard') effectiveTombstones.flashcards[tx.entityId] = txTs;
        else if (tx.type === 'upsert_page') dirtyPages.set(tx.entityId, Math.max(dirtyPages.get(tx.entityId) || 0, txTs));
        else if (tx.type === 'delete_page') effectiveTombstones.pages[tx.entityId] = txTs;
    }

    const preferLocalScalar = hasPendingProfile || localTs > cloudTs;
    const localFieldTs = local.fieldUpdatedAt || {};
    const cloudFieldTs = cloud.fieldUpdatedAt || {};
    const mergedFieldTs: Record<string, number> = { ...cloudFieldTs };
    for (const [k, v] of Object.entries(localFieldTs)) {
        mergedFieldTs[k] = Math.max(Number(mergedFieldTs[k] || 0), Number(v || 0));
    }

    const resolvedUserName = mergeFieldLWW(
        'userName',
        'نام کاربری',
        local.userName || undefined,
        cloud.userName || undefined,
        localFieldTs,
        cloudFieldTs,
        preferLocalScalar,
        hasPendingProfile,
        conflicts
    );
    if (resolvedUserName.ts > 0) mergedFieldTs.userName = resolvedUserName.ts;

    const resolvedStartDate = mergeFieldLWW(
        'startDate',
        'تاریخ شروع',
        local.startDate,
        cloud.startDate,
        localFieldTs,
        cloudFieldTs,
        preferLocalScalar,
        hasPendingProfile,
        conflicts
    );
    if (resolvedStartDate.ts > 0) mergedFieldTs.startDate = resolvedStartDate.ts;

    const resolvedTotalDays = mergeFieldLWW(
        'totalDays',
        'تعداد روزها',
        local.totalDays,
        cloud.totalDays,
        localFieldTs,
        cloudFieldTs,
        preferLocalScalar,
        hasPendingProfile,
        conflicts
    );
    if (resolvedTotalDays.ts > 0) mergedFieldTs.totalDays = resolvedTotalDays.ts;

    const mergedRoutine = mergeRoutineStates(
        local.routine,
        local.routineState,
        cloud.routine,
        cloud.routineState,
        hasPendingProfile,
        conflicts
    );

    const mergedSettings = mergeSettingsLWW(
        local.settings,
        cloud.settings,
        localFieldTs,
        cloudFieldTs,
        preferLocalScalar,
        hasPendingProfile,
        mergedFieldTs,
        conflicts
    );

    const mergedState: Partial<AppDataV1> = {
        ...cloud,
        ...(preferLocalScalar ? local : {}),
        userName: resolvedUserName.value || local.userName || cloud.userName || '',
        xp: Math.max(Number(local.xp || 0), Number(cloud.xp || 0)),
        startDate: resolvedStartDate.value || cloud.startDate || local.startDate,
        totalDays: resolvedTotalDays.value ?? cloud.totalDays ?? local.totalDays,
        routine: mergedRoutine.routine,
        routineState: mergedRoutine.routineState,
        routineTemplate: preferLocalScalar
            ? local.routineTemplate?.length
                ? local.routineTemplate
                : cloud.routineTemplate
            : cloud.routineTemplate?.length
              ? cloud.routineTemplate
              : local.routineTemplate,
        notes: preferLocalScalar
            ? { ...(cloud.notes || {}), ...(local.notes || {}) }
            : { ...(local.notes || {}), ...(cloud.notes || {}) },
        moods: preferLocalScalar
            ? { ...(cloud.moods || {}), ...(local.moods || {}) }
            : { ...(local.moods || {}), ...(cloud.moods || {}) },
        studyHoursLog: preferLocalScalar
            ? { ...(cloud.studyHoursLog || {}), ...(local.studyHoursLog || {}) }
            : { ...(local.studyHoursLog || {}), ...(cloud.studyHoursLog || {}) },
        perfectDates: { ...(cloud.perfectDates || {}), ...(local.perfectDates || {}) },
        stylusStrokes: preferLocalScalar
            ? local.stylusStrokes?.length
                ? local.stylusStrokes
                : cloud.stylusStrokes
            : cloud.stylusStrokes?.length
              ? cloud.stylusStrokes
              : local.stylusStrokes,
        subjects: preferLocalScalar
            ? local.subjects?.length
                ? local.subjects
                : cloud.subjects
            : cloud.subjects?.length
              ? cloud.subjects
              : local.subjects,
        archivedPlans: preferLocalScalar
            ? local.archivedPlans?.length
                ? local.archivedPlans
                : cloud.archivedPlans
            : cloud.archivedPlans?.length
              ? cloud.archivedPlans
              : local.archivedPlans,
        settings: mergedSettings,
        fieldUpdatedAt: mergedFieldTs,
        subcollectionsMigrated: true,
        tasks: mergeEntityArray(
            'task',
            local.tasks,
            cloud.tasks,
            dirtyTasks,
            effectiveTombstones.tasks,
            conflicts,
            undefined,
            Boolean(options.authoritativeCloudCollections)
        ),
        sessions: mergeEntityArray(
            'session',
            local.sessions,
            cloud.sessions,
            dirtySessions,
            effectiveTombstones.sessions,
            conflicts,
            undefined,
            Boolean(options.authoritativeCloudCollections)
        ),
        flashcards: mergeEntityArray(
            'flashcard',
            local.flashcards,
            cloud.flashcards,
            dirtyFlashcards,
            effectiveTombstones.flashcards,
            conflicts,
            undefined,
            Boolean(options.authoritativeCloudCollections)
        ),
        notebookPages: mergeEntityArray(
            'page',
            local.notebookPages,
            cloud.notebookPages,
            dirtyPages,
            effectiveTombstones.pages,
            conflicts,
            undefined,
            Boolean(options.authoritativeCloudCollections)
        ),
        lastUpdated: Math.max(localTs, cloudTs, Date.now()),
    };

    return { state: mergedState, conflicts };
}

/**
 * Backward-compatible wrapper returning only the merged state object.
 */
export function mergeLocalAndCloudState(
    local: Partial<AppDataV1> | null | undefined,
    cloud: Partial<AppDataV1>,
    pendingQueue: OutboxTransaction[] = [],
    tombstones: TombstoneMap = createEmptyTombstones()
): Partial<AppDataV1> {
    return mergeLocalAndCloudStateWithConflicts(local, cloud, pendingQueue, tombstones).state;
}

/**
 * Real-time subcollection snapshot merger (handles remote creates, updates, AND deletions cleanly).
 */
export function mergeRemoteEntityCollection<T extends { id: string }>(
    entityType: 'task' | 'session' | 'flashcard' | 'page',
    localList: T[],
    remoteList: T[],
    remoteRemovedIds: Set<string>,
    pendingQueue: OutboxTransaction[],
    tombstones: TombstoneMap
): RemoteCollectionMergeResult<T> {
    const conflicts: SyncConflictEvent[] = [];
    const dirtyTimestamps = new Map<string, number>();
    const upsertType: OutboxOpType =
        entityType === 'task'
            ? 'upsert_task'
            : entityType === 'session'
              ? 'upsert_session'
              : entityType === 'flashcard'
                ? 'upsert_flashcard'
                : 'upsert_page';
    const deleteType: OutboxOpType =
        entityType === 'task'
            ? 'delete_task'
            : entityType === 'session'
              ? 'delete_session'
              : entityType === 'flashcard'
                ? 'delete_flashcard'
                : 'delete_page';
    const tombstoneBucket: TombstoneCollection =
        entityType === 'task'
            ? 'tasks'
            : entityType === 'session'
              ? 'sessions'
              : entityType === 'flashcard'
                ? 'flashcards'
                : 'pages';

    const effectiveDeleted: Record<string, number> = { ...(tombstones[tombstoneBucket] || {}) };
    for (const tx of pendingQueue) {
        const txTs = Number(tx.timestamp || 0);
        if (tx.type === upsertType) dirtyTimestamps.set(tx.entityId, Math.max(dirtyTimestamps.get(tx.entityId) || 0, txTs));
        else if (tx.type === deleteType) effectiveDeleted[tx.entityId] = txTs;
    }

    const items = mergeEntityArray(
        entityType,
        localList,
        remoteList,
        dirtyTimestamps,
        effectiveDeleted,
        conflicts,
        remoteRemovedIds,
        true
    );

    const changed = JSON.stringify(localList) !== JSON.stringify(items);
    return { items, conflicts, changed };
}

class CloudSyncEngine {
    private activeFlushes = new Set<string>();
    private outboxLocks = new Map<string, Promise<unknown>>();
    private channel: BroadcastChannel | null = null;

    /**
     * Per-user async mutex serializing all IndexedDB outbox read-modify-write operations
     * so rapid concurrent enqueues and flush completions can never race or drop items.
     */
    private async withOutboxLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
        const previous = this.outboxLocks.get(userId) || Promise.resolve();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const chained = previous.then(() => gate);
        this.outboxLocks.set(userId, chained);

        await previous;
        try {
            return await fn();
        } finally {
            release();
            if (this.outboxLocks.get(userId) === chained) {
                this.outboxLocks.delete(userId);
            }
        }
    }

    private notifyPeers(event: { type: 'outbox_updated' | 'flush_completed'; userId: string; count: number }) {
        try {
            if (typeof BroadcastChannel === 'undefined') return;
            if (!this.channel) {
                this.channel = new BroadcastChannel(SYNC_BROADCAST_CHANNEL);
            }
            this.channel.postMessage({ ...event, senderId: CLIENT_INSTANCE_ID });
        } catch {
            // Ignore environments without BroadcastChannel support
        }
    }

    subscribeToPeerSync(onPeerEvent: (event: { type: string; userId: string; count: number }) => void): () => void {
        if (typeof BroadcastChannel === 'undefined') return () => {};
        try {
            const ch = new BroadcastChannel(SYNC_BROADCAST_CHANNEL);
            const handler = (ev: MessageEvent) => {
                const payload = ev.data as { senderId?: string; type?: string; userId?: string; count?: number } | null;
                if (!payload || payload.senderId === CLIENT_INSTANCE_ID) return;
                if (payload.type && payload.userId !== undefined) {
                    onPeerEvent({ type: payload.type, userId: payload.userId, count: payload.count ?? 0 });
                }
            };
            ch.addEventListener('message', handler);
            return () => {
                ch.removeEventListener('message', handler);
                ch.close();
            };
        } catch {
            return () => {};
        }
    }

    // --- ISOLATED GUEST CHANGE STAGING (for explicit Guest->Google Merge Modal) ---
    async recordGuestMutation(
        op: Omit<OutboxTransaction, 'id' | 'clientCommandId' | 'timestamp' | 'retryCount'>
    ): Promise<number> {
        return this.withOutboxLock('__guest__', async () => {
            const existing = await this.getGuestMutations();
            const filtered = existing.filter((q) => !(q.type === op.type && q.entityId === op.entityId));
            filtered.push({
                ...op,
                id: createSecureId('gtx'),
                clientCommandId: createSecureId('gcmd'),
                timestamp: Date.now(),
                retryCount: 0,
            });
            const bounded = filtered.slice(-MAX_OUTBOX_SIZE);
            await set(GUEST_CHANGES_KEY, bounded);
            return bounded.length;
        });
    }

    async getGuestMutations(): Promise<OutboxTransaction[]> {
        try {
            const items = await get<OutboxTransaction[]>(GUEST_CHANGES_KEY);
            return Array.isArray(items) ? items : [];
        } catch {
            return [];
        }
    }

    async clearGuestMutations(): Promise<void> {
        await this.withOutboxLock('__guest__', async () => {
            try {
                await del(GUEST_CHANGES_KEY);
            } catch {
                // Ignore
            }
        });
    }

    async getTombstones(userId: string): Promise<TombstoneMap> {
        if (!userId || userId === 'parsaplan_local_user') return createEmptyTombstones();
        try {
            const raw = await get<TombstoneMap>(getTombstoneKey(userId));
            if (!raw) return createEmptyTombstones();
            const now = Date.now();
            const prune = (map: Record<string, number> | undefined): Record<string, number> => {
                const next: Record<string, number> = {};
                if (!map) return next;
                for (const [id, ts] of Object.entries(map)) {
                    if (typeof ts === 'number' && now - ts < TOMBSTONE_TTL_MS) {
                        next[id] = ts;
                    }
                }
                return next;
            };
            return {
                tasks: prune(raw.tasks),
                sessions: prune(raw.sessions),
                flashcards: prune(raw.flashcards),
                pages: prune(raw.pages),
                chats: prune(raw.chats),
            };
        } catch {
            return createEmptyTombstones();
        }
    }

    async recordTombstone(userId: string, col: TombstoneCollection, entityId: string): Promise<void> {
        if (!userId || userId === 'parsaplan_local_user' || !entityId) return;
        await this.withOutboxLock(`tomb:${userId}`, async () => {
            const map = await this.getTombstones(userId);
            if (!map[col]) map[col] = {};
            map[col]![entityId] = Date.now();
            await set(getTombstoneKey(userId), map);
        });
    }

    async recordTombstonesBatch(userId: string, col: TombstoneCollection, entityIds: string[]): Promise<void> {
        if (!userId || userId === 'parsaplan_local_user' || !entityIds || entityIds.length === 0) return;
        await this.withOutboxLock(`tomb:${userId}`, async () => {
            const map = await this.getTombstones(userId);
            if (!map[col]) map[col] = {};
            const now = Date.now();
            for (const id of entityIds) {
                if (id) map[col]![id] = now;
            }
            await set(getTombstoneKey(userId), map);
        });
    }

    async clearTombstone(userId: string, col: TombstoneCollection, entityId: string): Promise<void> {
        if (!userId || userId === 'parsaplan_local_user' || !entityId) return;
        await this.withOutboxLock(`tomb:${userId}`, async () => {
            const map = await this.getTombstones(userId);
            const bucket = map[col];
            if (bucket && entityId in bucket) {
                delete bucket[entityId];
                await set(getTombstoneKey(userId), map);
            }
        });
    }

    async getQueue(userId: string): Promise<OutboxTransaction[]> {
        if (!userId || userId === 'parsaplan_local_user') return [];
        try {
            const items = await get<OutboxTransaction[]>(getOutboxKey(userId));
            return Array.isArray(items) ? items : [];
        } catch {
            return [];
        }
    }

    async getDeadLetters(userId: string): Promise<OutboxTransaction[]> {
        if (!userId || userId === 'parsaplan_local_user') return [];
        try {
            const items = await get<OutboxTransaction[]>(getDeadLetterKey(userId));
            return Array.isArray(items) ? items : [];
        } catch {
            return [];
        }
    }

    async retryDeadLetters(
        db: Firestore | null,
        userId: string,
        user: unknown
    ): Promise<{ flushed: number; remaining: number; permissionDenied?: boolean }> {
        const moved = await this.withOutboxLock(userId, async () => {
            const deadLetters = await this.getDeadLetters(userId);
            if (deadLetters.length === 0) return false;
            const resetItems = deadLetters.map((tx) => ({ ...tx, retryCount: 0, lastError: undefined }));
            const currentQueue = await this.getQueue(userId);
            await set(getOutboxKey(userId), [...currentQueue, ...resetItems]);
            await set(getDeadLetterKey(userId), []);
            return true;
        });
        if (!moved) {
            return { flushed: 0, remaining: (await this.getQueue(userId)).length };
        }
        return this.flushOutbox(db, userId, user);
    }

    private async persistBoundedQueue(userId: string, items: OutboxTransaction[]): Promise<OutboxTransaction[]> {
        if (items.length <= MAX_OUTBOX_SIZE) {
            await set(getOutboxKey(userId), items);
            return items;
        }
        // Zero-Silent-Data-Loss: overflowed items spill into Dead Letter Queue instead of silent eviction
        const overflowCount = items.length - MAX_OUTBOX_SIZE;
        const overflowed = items.slice(0, overflowCount).map((tx) => ({
            ...tx,
            lastError: tx.lastError || 'OUTBOX_OVERFLOW_ARCHIVED',
        }));
        const retained = items.slice(overflowCount);
        const existingDead = await this.getDeadLetters(userId);
        await set(getDeadLetterKey(userId), [...existingDead, ...overflowed].slice(-200));
        await set(getOutboxKey(userId), retained);
        return retained;
    }

    async enqueue(
        userId: string,
        op: Omit<OutboxTransaction, 'id' | 'clientCommandId' | 'timestamp' | 'retryCount'>
    ): Promise<number> {
        if (!userId || userId === 'parsaplan_local_user') return 0;
        const count = await this.withOutboxLock(userId, async () => {
            const queue = await this.getQueue(userId);
            // Coalesce conflicting operations on the same entity to keep queue minimal
            const filtered = queue.filter((q) => {
                if (q.type === op.type && q.entityId === op.entityId) return false;
                if (op.type === 'delete_task' && q.type === 'upsert_task' && q.entityId === op.entityId) return false;
                if (op.type === 'delete_session' && q.type === 'upsert_session' && q.entityId === op.entityId) return false;
                if (op.type === 'delete_flashcard' && q.type === 'upsert_flashcard' && q.entityId === op.entityId) return false;
                if (op.type === 'delete_page' && q.type === 'upsert_page' && q.entityId === op.entityId) return false;
                if (op.type === 'delete_chat' && q.type === 'upsert_chat' && q.entityId === op.entityId) return false;
                return true;
            });
            const txId = createSecureId('tx');
            filtered.push({
                ...op,
                id: txId,
                clientCommandId: createSecureId('cmd'),
                timestamp: Date.now(),
                retryCount: 0,
            });
            const bounded = await this.persistBoundedQueue(userId, filtered);
            return bounded.length;
        });
        this.notifyPeers({ type: 'outbox_updated', userId, count });
        return count;
    }

    async enqueueMany(
        userId: string,
        ops: Array<Omit<OutboxTransaction, 'id' | 'clientCommandId' | 'timestamp' | 'retryCount'>>
    ): Promise<number> {
        if (!userId || userId === 'parsaplan_local_user' || ops.length === 0) return 0;
        const count = await this.withOutboxLock(userId, async () => {
            const queue = await this.getQueue(userId);
            const incomingKeys = new Set(ops.map((o) => `${o.type}:${o.entityId}`));
            const filtered = queue.filter((q) => !incomingKeys.has(`${q.type}:${q.entityId}`));
            const now = Date.now();
            ops.forEach((op) => {
                filtered.push({
                    ...op,
                    id: createSecureId('tx'),
                    clientCommandId: createSecureId('cmd'),
                    timestamp: now,
                    retryCount: 0,
                });
            });
            const bounded = await this.persistBoundedQueue(userId, filtered);
            return bounded.length;
        });
        this.notifyPeers({ type: 'outbox_updated', userId, count });
        return count;
    }

    /**
     * Flushes queued delta operations in efficient Firestore writeBatches (up to 250 ops per batch).
     * Uses ID-targeted post-commit reconciliation under the per-user outbox mutex so transactions
     * enqueued mid-flight during network commits are NEVER overwritten or dropped.
     */
    async flushOutbox(
        db: Firestore | null,
        userId: string,
        user: unknown
    ): Promise<{ flushed: number; remaining: number; permissionDenied?: boolean }> {
        if (!isCloudSyncAllowed(db, userId, user) || !db) {
            return {
                flushed: 0,
                remaining: (await this.getQueue(userId)).length,
            };
        }
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            return {
                flushed: 0,
                remaining: (await this.getQueue(userId)).length,
            };
        }
        if (this.activeFlushes.has(userId)) {
            return {
                flushed: 0,
                remaining: (await this.getQueue(userId)).length,
            };
        }

        this.activeFlushes.add(userId);
        try {
            // Step A (locked): Snapshot queue to flush without blocking subsequent enqueues during network I/O
            const queue = await this.withOutboxLock(userId, () => this.getQueue(userId));
            if (queue.length === 0) {
                return { flushed: 0, remaining: 0 };
            }

            let flushed = 0;
            let permissionDenied = false;
            const committedIds = new Set<string>();
            const failedUpdates = new Map<string, OutboxTransaction>();
            const newDeadLetters: OutboxTransaction[] = [];
            const BATCH_LIMIT = 250;

            // Step B (unlocked): Execute Firestore network commits
            for (let i = 0; i < queue.length; i += BATCH_LIMIT) {
                const slice = queue.slice(i, i + BATCH_LIMIT);
                if (permissionDenied) {
                    for (const tx of slice) failedUpdates.set(tx.id, tx);
                    continue;
                }
                try {
                    const batch = writeBatch(db);
                    let touchesSubcollectionOnly = false;
                    let touchesProfile = false;
                    for (const tx of slice) {
                        this.addTxToBatch(batch, db, userId, tx);
                        if (tx.type === 'save_profile') touchesProfile = true;
                        else touchesSubcollectionOnly = true;
                    }
                    if (touchesSubcollectionOnly && !touchesProfile) {
                        batch.set(
                            doc(db, 'users', userId),
                            {
                                lastUpdated: Date.now(),
                                lastClientId: CLIENT_INSTANCE_ID,
                                subcollectionsMigrated: true,
                            },
                            { merge: true }
                        );
                    }
                    await batch.commit();
                    for (const tx of slice) committedIds.add(tx.id);
                    flushed += slice.length;
                } catch (batchErr) {
                    if (isFirestorePermissionDenied(batchErr)) {
                        permissionDenied = true;
                        console.warn('[SyncEngine] Firestore permission-denied; keeping ops queued locally.');
                        for (const tx of slice) failedUpdates.set(tx.id, tx);
                        continue;
                    }
                    console.warn('[SyncEngine] Batch flush fallback to single ops:', batchErr);
                    for (let j = 0; j < slice.length; j++) {
                        const tx = slice[j];
                        if (permissionDenied) {
                            failedUpdates.set(tx.id, tx);
                            continue;
                        }
                        try {
                            const singleBatch = writeBatch(db);
                            this.addTxToBatch(singleBatch, db, userId, tx);
                            await singleBatch.commit();
                            committedIds.add(tx.id);
                            flushed++;
                        } catch (err: unknown) {
                            if (isFirestorePermissionDenied(err)) {
                                permissionDenied = true;
                                console.warn('[SyncEngine] Outbox tx blocked by Firestore rules (permission-denied).');
                                failedUpdates.set(tx.id, tx);
                                continue;
                            }
                            console.warn('[SyncEngine] Outbox tx failed:', tx.type, err);
                            const errMsg = err instanceof Error ? err.message : String(err || 'Sync error');
                            if (tx.retryCount + 1 < MAX_RETRY_COUNT) {
                                failedUpdates.set(tx.id, {
                                    ...tx,
                                    retryCount: tx.retryCount + 1,
                                    lastError: errMsg,
                                });
                            } else {
                                committedIds.add(tx.id);
                                newDeadLetters.push({
                                    ...tx,
                                    retryCount: tx.retryCount + 1,
                                    lastError: errMsg,
                                });
                            }
                        }
                    }
                }
            }

            // Step C (locked): Reconcile ONLY committed/failed snapshot IDs against the latest persisted queue
            // Any new transactions enqueued mid-flight have new IDs and are preserved intact!
            const remainingCount = await this.withOutboxLock(userId, async () => {
                const latestQueue = await this.getQueue(userId);
                const reconciled: OutboxTransaction[] = [];
                for (const tx of latestQueue) {
                    if (committedIds.has(tx.id)) continue;
                    const updatedFailure = failedUpdates.get(tx.id);
                    reconciled.push(updatedFailure || tx);
                }
                await set(getOutboxKey(userId), reconciled);
                if (newDeadLetters.length > 0) {
                    const existingDead = await this.getDeadLetters(userId);
                    await set(getDeadLetterKey(userId), [...existingDead, ...newDeadLetters].slice(-200));
                }
                return reconciled.length;
            });

            this.notifyPeers({ type: 'flush_completed', userId, count: remainingCount });
            return permissionDenied
                ? { flushed, remaining: remainingCount, permissionDenied: true }
                : { flushed, remaining: remainingCount };
        } finally {
            this.activeFlushes.delete(userId);
        }
    }

    private addTxToBatch(
        batch: ReturnType<typeof writeBatch>,
        db: Firestore,
        userId: string,
        tx: OutboxTransaction
    ): void {
        const stampedPayload = sanitizeEntityForCloud(tx.payload, tx.timestamp, tx.clientCommandId, tx.type);

        switch (tx.type) {
            case 'upsert_task':
                batch.set(doc(db, 'users', userId, 'tasks', tx.entityId), stampedPayload, { merge: true });
                break;
            case 'delete_task':
                batch.delete(doc(db, 'users', userId, 'tasks', tx.entityId));
                break;
            case 'upsert_session':
                batch.set(doc(db, 'users', userId, 'sessions', tx.entityId), stampedPayload, { merge: true });
                break;
            case 'delete_session':
                batch.delete(doc(db, 'users', userId, 'sessions', tx.entityId));
                break;
            case 'upsert_flashcard':
                batch.set(doc(db, 'users', userId, 'flashcards', tx.entityId), stampedPayload, { merge: true });
                break;
            case 'delete_flashcard':
                batch.delete(doc(db, 'users', userId, 'flashcards', tx.entityId));
                break;
            case 'upsert_page':
                batch.set(doc(db, 'users', userId, 'pages', tx.entityId), stampedPayload, { merge: true });
                break;
            case 'delete_page':
                batch.delete(doc(db, 'users', userId, 'pages', tx.entityId));
                break;
            case 'upsert_chat':
                batch.set(doc(db, 'users', userId, 'chats', tx.entityId), stampedPayload, { merge: true });
                break;
            case 'delete_chat':
                batch.delete(doc(db, 'users', userId, 'chats', tx.entityId));
                break;
            case 'save_profile': {
                const rawProfile = tx.payload ? JSON.parse(JSON.stringify(tx.payload)) : {};
                const safeProfile = sanitizeSnapshotForCloud(rawProfile);
                safeProfile.lastClientId = CLIENT_INSTANCE_ID;
                safeProfile.lastUpdated = Date.now();
                safeProfile.subcollectionsMigrated = true;
                batch.set(doc(db, 'users', userId), safeProfile, { merge: true });
                break;
            }
        }
    }

    /**
     * Full snapshot cloud sync (explicit upload / migration) — includes routine, routineState,
     * fieldUpdatedAt, routineTemplate, notes, stylusStrokes and physically deletes tombstoned
     * offline deletions from Firestore so they never resurrect.
     */
    async syncFullState(db: Firestore, userId: string, snapshot: Partial<AppDataV1>): Promise<number> {
        const syncTs = Number(snapshot.lastUpdated || Date.now());
        const snapshotOutboxIds = new Set((await this.getQueue(userId)).map((tx) => tx.id));
        const tombstones = await this.getTombstones(userId);
        const safeProfile = sanitizeSnapshotForCloud({
            userName: snapshot.userName,
            xp: snapshot.xp,
            routine: snapshot.routine,
            routineState: snapshot.routineState,
            routineTemplate: snapshot.routineTemplate,
            notes: snapshot.notes,
            stylusStrokes: snapshot.stylusStrokes?.slice(-500),
            logs: snapshot.logs?.slice(0, 50),
            moods: snapshot.moods,
            studyHoursLog: snapshot.studyHoursLog,
            perfectDates: snapshot.perfectDates,
            startDate: snapshot.startDate,
            totalDays: snapshot.totalDays,
            subjects: snapshot.subjects,
            archivedPlans: snapshot.archivedPlans,
            settings: snapshot.settings,
            fieldUpdatedAt: snapshot.fieldUpdatedAt,
            subcollectionsMigrated: true,
            lastUpdated: syncTs,
            schemaVersion: 3,
        });
        safeProfile.lastClientId = CLIENT_INSTANCE_ID;

        await setDoc(doc(db, 'users', userId), safeProfile, { merge: true });

        const commitUpsertsInChunks = async (
            items: Array<{ col: string; id: string; data: unknown; opType: OutboxOpType }>
        ) => {
            const CHUNK_SIZE = 400;
            for (let i = 0; i < items.length; i += CHUNK_SIZE) {
                const batch = writeBatch(db);
                const slice = items.slice(i, i + CHUNK_SIZE);
                for (const item of slice) {
                    const clean = sanitizeEntityForCloud(item.data, syncTs, createMutationId(), item.opType);
                    batch.set(doc(db, 'users', userId, item.col, item.id), clean, { merge: true });
                }
                await batch.commit();
            }
        };

        const commitDeletesInChunks = async (items: Array<{ col: string; id: string }>) => {
            const CHUNK_SIZE = 400;
            for (let i = 0; i < items.length; i += CHUNK_SIZE) {
                const batch = writeBatch(db);
                const slice = items.slice(i, i + CHUNK_SIZE);
                for (const item of slice) {
                    batch.delete(doc(db, 'users', userId, item.col, item.id));
                }
                await batch.commit();
            }
        };

        const batchItems: Array<{ col: string; id: string; data: unknown; opType: OutboxOpType }> = [];
        for (const t of snapshot.tasks || []) {
            if (t.id && !tombstones.tasks[t.id]) {
                batchItems.push({ col: 'tasks', id: t.id, data: t, opType: 'upsert_task' });
            }
        }
        for (const s of snapshot.sessions || []) {
            if (s.id && !tombstones.sessions[s.id]) {
                batchItems.push({ col: 'sessions', id: s.id, data: s, opType: 'upsert_session' });
            }
        }
        for (const c of snapshot.flashcards || []) {
            if (c.id && !tombstones.flashcards[c.id]) {
                batchItems.push({ col: 'flashcards', id: c.id, data: c, opType: 'upsert_flashcard' });
            }
        }
        for (const p of snapshot.notebookPages || []) {
            if (p.id && !tombstones.pages[p.id]) {
                batchItems.push({ col: 'pages', id: p.id, data: p, opType: 'upsert_page' });
            }
        }

        if (batchItems.length > 0) {
            await commitUpsertsInChunks(batchItems);
        }

        const deleteItems: Array<{ col: TombstoneCollection; id: string; deletedAt: number }> = [];
        for (const [id, deletedAt] of Object.entries(tombstones.tasks)) deleteItems.push({ col: 'tasks', id, deletedAt });
        for (const [id, deletedAt] of Object.entries(tombstones.sessions)) deleteItems.push({ col: 'sessions', id, deletedAt });
        for (const [id, deletedAt] of Object.entries(tombstones.flashcards)) deleteItems.push({ col: 'flashcards', id, deletedAt });
        for (const [id, deletedAt] of Object.entries(tombstones.pages)) deleteItems.push({ col: 'pages', id, deletedAt });
        for (const [id, deletedAt] of Object.entries(tombstones.chats || {})) deleteItems.push({ col: 'chats', id, deletedAt });

        const deletedChatIds = new Set(deleteItems.filter((d) => d.col === 'chats').map((d) => d.id));

        if (deleteItems.length > 0) {
            await commitDeletesInChunks(deleteItems);
            // Atomic ID-targeted tombstone pruning (preserve newer tombstones recorded mid-flight)
            await this.withOutboxLock(`tomb:${userId}`, async () => {
                const latestTombstones = await this.getTombstones(userId);
                for (const item of deleteItems) {
                    const bucket = latestTombstones[item.col];
                    if (bucket && bucket[item.id] !== undefined && bucket[item.id] <= item.deletedAt) {
                        delete bucket[item.id];
                    }
                }
                await set(getTombstoneKey(userId), latestTombstones);
            });
        }

        // Prune only pre-existing non-chat outbox items (plus delete_chat ops that were just deleted).
        // Never silently drop queued upsert_chat ops since syncFullState does not upload AI chats.
        await this.withOutboxLock(userId, async () => {
            const latest = await this.getQueue(userId);
            const remaining = latest.filter((tx) => {
                if (!snapshotOutboxIds.has(tx.id)) return true;
                if (tx.type === 'upsert_chat') return true;
                if (tx.type === 'delete_chat' && !deletedChatIds.has(tx.entityId)) return true;
                return false;
            });
            await set(getOutboxKey(userId), remaining);
        });

        return syncTs;
    }

    /**
     * Loads user state from Firestore bounded subcollections.
     * Once a profile is migrated (subcollectionsMigrated === true or schemaVersion >= 3),
     * empty subcollections are authoritative and NEVER resurrect legacy root-doc arrays.
     */
    async loadFullState(db: Firestore, userId: string): Promise<Partial<AppDataV1> | null> {
        const profileSnap = await getDoc(doc(db, 'users', userId));
        if (!profileSnap.exists()) return null;

        const profileData = profileSnap.data() as Partial<AppDataV1>;

        const [tasksSnap, sessionsSnap, flashcardsSnap, pagesSnap] = await Promise.all([
            getDocs(query(collection(db, 'users', userId, 'tasks'), limit(1500))),
            getDocs(query(collection(db, 'users', userId, 'sessions'), limit(1500))),
            getDocs(query(collection(db, 'users', userId, 'flashcards'), limit(500))),
            getDocs(query(collection(db, 'users', userId, 'pages'), limit(300))),
        ]);

        const subTasks: SubjectTask[] = [];
        tasksSnap.forEach((d) => subTasks.push(d.data() as SubjectTask));

        const subSessions: StudySession[] = [];
        sessionsSnap.forEach((d) => subSessions.push(d.data() as StudySession));

        const subFlashcards: Flashcard[] = [];
        flashcardsSnap.forEach((d) => subFlashcards.push(d.data() as Flashcard));

        const subPages: NotebookPage[] = [];
        pagesSnap.forEach((d) => subPages.push(d.data() as NotebookPage));

        const usesSubcollections =
            profileData.subcollectionsMigrated === true || Number(profileData.schemaVersion || 0) >= 3;

        return {
            ...profileData,
            tasks: subTasks.length > 0 || usesSubcollections ? subTasks : profileData.tasks || [],
            sessions: subSessions.length > 0 || usesSubcollections ? subSessions : profileData.sessions || [],
            flashcards: subFlashcards.length > 0 || usesSubcollections ? subFlashcards : profileData.flashcards || [],
            notebookPages: subPages.length > 0 || usesSubcollections ? subPages : profileData.notebookPages || [],
        };
    }
}

export const syncEngine = new CloudSyncEngine();
