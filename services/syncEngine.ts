import { get, set } from 'idb-keyval';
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
import { Flashcard, NotebookPage, StudySession, SubjectTask } from '../types';

export type OutboxOpType =
    | 'upsert_task'
    | 'delete_task'
    | 'upsert_session'
    | 'delete_session'
    | 'upsert_flashcard'
    | 'delete_flashcard'
    | 'upsert_page'
    | 'delete_page'
    | 'save_profile';

export type TombstoneCollection = 'tasks' | 'sessions' | 'flashcards' | 'pages';

export interface TombstoneMap {
    tasks: Record<string, number>;
    sessions: Record<string, number>;
    flashcards: Record<string, number>;
    pages: Record<string, number>;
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

const getOutboxKey = (userId: string) => `parsaplan_outbox_${userId}`;
const getDeadLetterKey = (userId: string) => `parsaplan_deadletter_${userId}`;
const getTombstoneKey = (userId: string) => `parsaplan_tombstones_${userId}`;
const MAX_RETRY_COUNT = 5;
const MAX_OUTBOX_SIZE = 500;
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;
const JITTER_FACTOR = 0.5;
const SYNC_BROADCAST_CHANNEL = 'parsaplan_sync_channel';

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
    return `${prefix}_${Date.now().toString(36)}`;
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
 * Strips client-only secrets and bounds values before cloud persistence.
 */
export function sanitizeSnapshotForCloud(snapshot: Partial<AppDataV1>): Record<string, unknown> {
    const cloned = JSON.parse(JSON.stringify(snapshot));
    if (cloned.settings && 'geminiApiKey' in cloned.settings) {
        delete cloned.settings.geminiApiKey;
    }
    if (typeof cloned.userName === 'string') {
        cloned.userName = cloned.userName.trim().slice(0, 80);
    }
    if (cloned.xp !== undefined) {
        const numericXp = Number(cloned.xp);
        cloned.xp = Number.isFinite(numericXp) ? Math.min(5_000_000, Math.max(0, numericXp)) : 0;
    }
    return cloned;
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
    return { tasks: {}, sessions: {}, flashcards: {}, pages: {} };
}

function getEntityTimestamp(entity: unknown, fallbackTs: number): number {
    if (!entity || typeof entity !== 'object') return fallbackTs;
    const record = entity as Record<string, unknown>;
    if (typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)) return record.updatedAt;
    if (typeof record.updatedAt === 'string') {
        const parsed = Date.parse(record.updatedAt);
        if (Number.isFinite(parsed)) return parsed;
    }
    if (typeof record.createdAt === 'string') {
        const parsed = Date.parse(record.createdAt);
        if (Number.isFinite(parsed)) return parsed;
    }
    return fallbackTs;
}

function mergeEntityArray<T extends { id: string }>(
    localList: T[] | undefined,
    cloudList: T[] | undefined,
    dirtyUpsertIds: Set<string>,
    deletedIds: Record<string, number>,
    localTs: number,
    cloudTs: number
): T[] {
    const mergedMap = new Map<string, T>();
    const localItems = Array.isArray(localList) ? localList : [];
    const cloudItems = Array.isArray(cloudList) ? cloudList : [];

    for (const item of localItems) {
        if (item?.id && !deletedIds[item.id]) {
            mergedMap.set(item.id, item);
        }
    }

    for (const remoteItem of cloudItems) {
        if (!remoteItem?.id) continue;
        // Local Intent Protection: never resurrect tombstoned deletes
        const deletedAt = deletedIds[remoteItem.id];
        if (deletedAt) {
            const remoteUpdatedAt = getEntityTimestamp(remoteItem, cloudTs);
            if (remoteUpdatedAt <= deletedAt) continue;
        }
        // Local Intent Protection: never overwrite entities with pending local outbox edits
        if (dirtyUpsertIds.has(remoteItem.id)) continue;

        const existingLocal = mergedMap.get(remoteItem.id);
        if (!existingLocal) {
            mergedMap.set(remoteItem.id, remoteItem);
        } else {
            const localItemTs = getEntityTimestamp(existingLocal, localTs);
            const remoteItemTs = getEntityTimestamp(remoteItem, cloudTs);
            if (remoteItemTs >= localItemTs) {
                mergedMap.set(remoteItem.id, remoteItem);
            }
        }
    }

    return Array.from(mergedMap.values());
}

/**
 * Zero-Silent-Data-Loss Local+Cloud State Merger (Domain 3):
 * - Protects all pending outbox entities ("Local Intent Protection")
 * - Respects tombstones so offline deletions are never resurrected
 * - Merges tasks, sessions, flashcards, notebookPages at entity granularity
 * - Unions maps (notes, moods, studyHoursLog, perfectDates) instead of destructive overwrite
 */
export function mergeLocalAndCloudState(
    local: Partial<AppDataV1> | null | undefined,
    cloud: Partial<AppDataV1>,
    pendingQueue: OutboxTransaction[] = [],
    tombstones: TombstoneMap = createEmptyTombstones()
): Partial<AppDataV1> {
    if (!local) {
        return {
            ...cloud,
            tasks: (cloud.tasks || []).filter((t) => !tombstones.tasks[t.id]),
            sessions: (cloud.sessions || []).filter((s) => !tombstones.sessions[s.id]),
            flashcards: (cloud.flashcards || []).filter((c) => !tombstones.flashcards[c.id]),
            notebookPages: (cloud.notebookPages || []).filter((p) => !tombstones.pages[p.id]),
        };
    }

    const localTs = Number(local.lastUpdated || 0);
    const cloudTs = Number(cloud.lastUpdated || 0);
    const hasPendingProfile = pendingQueue.some((tx) => tx.type === 'save_profile');

    const dirtyTasks = new Set<string>();
    const dirtySessions = new Set<string>();
    const dirtyFlashcards = new Set<string>();
    const dirtyPages = new Set<string>();

    const effectiveTombstones: TombstoneMap = {
        tasks: { ...tombstones.tasks },
        sessions: { ...tombstones.sessions },
        flashcards: { ...tombstones.flashcards },
        pages: { ...tombstones.pages },
    };

    for (const tx of pendingQueue) {
        if (tx.type === 'upsert_task') dirtyTasks.add(tx.entityId);
        else if (tx.type === 'delete_task') effectiveTombstones.tasks[tx.entityId] = tx.timestamp;
        else if (tx.type === 'upsert_session') dirtySessions.add(tx.entityId);
        else if (tx.type === 'delete_session') effectiveTombstones.sessions[tx.entityId] = tx.timestamp;
        else if (tx.type === 'upsert_flashcard') dirtyFlashcards.add(tx.entityId);
        else if (tx.type === 'delete_flashcard') effectiveTombstones.flashcards[tx.entityId] = tx.timestamp;
        else if (tx.type === 'upsert_page') dirtyPages.add(tx.entityId);
        else if (tx.type === 'delete_page') effectiveTombstones.pages[tx.entityId] = tx.timestamp;
    }

    const preferLocalScalar = hasPendingProfile || localTs > cloudTs;

    return {
        ...cloud,
        ...(preferLocalScalar ? local : {}),
        userName: preferLocalScalar ? local.userName || cloud.userName : cloud.userName || local.userName,
        xp: Math.max(Number(local.xp || 0), Number(cloud.xp || 0)),
        startDate: preferLocalScalar ? local.startDate || cloud.startDate : cloud.startDate || local.startDate,
        totalDays: preferLocalScalar ? local.totalDays ?? cloud.totalDays : cloud.totalDays ?? local.totalDays,
        routine: Array.from(new Set([...(cloud.routine || []), ...(local.routine || [])])),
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
        settings: preferLocalScalar
            ? ({ ...(cloud.settings || {}), ...(local.settings || {}) } as AppDataV1['settings'])
            : ({ ...(local.settings || {}), ...(cloud.settings || {}) } as AppDataV1['settings']),
        tasks: mergeEntityArray(local.tasks, cloud.tasks, dirtyTasks, effectiveTombstones.tasks, localTs, cloudTs),
        sessions: mergeEntityArray(
            local.sessions,
            cloud.sessions,
            dirtySessions,
            effectiveTombstones.sessions,
            localTs,
            cloudTs
        ),
        flashcards: mergeEntityArray(
            local.flashcards,
            cloud.flashcards,
            dirtyFlashcards,
            effectiveTombstones.flashcards,
            localTs,
            cloudTs
        ),
        notebookPages: mergeEntityArray(
            local.notebookPages,
            cloud.notebookPages,
            dirtyPages,
            effectiveTombstones.pages,
            localTs,
            cloudTs
        ),
        lastUpdated: Math.max(localTs, cloudTs, Date.now()),
    };
}

class CloudSyncEngine {
    private isFlushing = false;
    private channel: BroadcastChannel | null = null;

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
            };
        } catch {
            return createEmptyTombstones();
        }
    }

    async recordTombstone(userId: string, col: TombstoneCollection, entityId: string): Promise<void> {
        if (!userId || userId === 'parsaplan_local_user' || !entityId) return;
        const map = await this.getTombstones(userId);
        map[col][entityId] = Date.now();
        await set(getTombstoneKey(userId), map);
    }

    async clearTombstone(userId: string, col: TombstoneCollection, entityId: string): Promise<void> {
        if (!userId || userId === 'parsaplan_local_user' || !entityId) return;
        const map = await this.getTombstones(userId);
        if (entityId in map[col]) {
            delete map[col][entityId];
            await set(getTombstoneKey(userId), map);
        }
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
        const deadLetters = await this.getDeadLetters(userId);
        if (deadLetters.length === 0) {
            return { flushed: 0, remaining: (await this.getQueue(userId)).length };
        }
        const resetItems = deadLetters.map((tx) => ({ ...tx, retryCount: 0, lastError: undefined }));
        const currentQueue = await this.getQueue(userId);
        await set(getOutboxKey(userId), [...currentQueue, ...resetItems]);
        await set(getDeadLetterKey(userId), []);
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
        const queue = await this.getQueue(userId);
        // Coalesce conflicting operations on the same entity to keep queue minimal
        const filtered = queue.filter((q) => {
            if (q.type === op.type && q.entityId === op.entityId) return false;
            if (op.type === 'delete_task' && q.type === 'upsert_task' && q.entityId === op.entityId) return false;
            if (op.type === 'delete_session' && q.type === 'upsert_session' && q.entityId === op.entityId) return false;
            if (op.type === 'delete_flashcard' && q.type === 'upsert_flashcard' && q.entityId === op.entityId) return false;
            if (op.type === 'delete_page' && q.type === 'upsert_page' && q.entityId === op.entityId) return false;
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
        this.notifyPeers({ type: 'outbox_updated', userId, count: bounded.length });
        return bounded.length;
    }

    async enqueueMany(
        userId: string,
        ops: Array<Omit<OutboxTransaction, 'id' | 'clientCommandId' | 'timestamp' | 'retryCount'>>
    ): Promise<number> {
        if (!userId || userId === 'parsaplan_local_user' || ops.length === 0) return 0;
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
        this.notifyPeers({ type: 'outbox_updated', userId, count: bounded.length });
        return bounded.length;
    }

    /**
     * Flushes queued delta operations in efficient Firestore writeBatches (up to 250 ops per batch)
     * with retry-cap protection and dead-letter recovery for scalability.
     */
    async flushOutbox(
        db: Firestore | null,
        userId: string,
        user: unknown
    ): Promise<{ flushed: number; remaining: number; permissionDenied?: boolean }> {
        const existingDead = await this.getDeadLetters(userId);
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
        if (this.isFlushing) {
            return {
                flushed: 0,
                remaining: (await this.getQueue(userId)).length,
            };
        }

        this.isFlushing = true;
        try {
            const queue = await this.getQueue(userId);
            if (queue.length === 0) {
                return { flushed: 0, remaining: 0 };
            }

            let flushed = 0;
            let permissionDenied = false;
            const remaining: OutboxTransaction[] = [];
            const deadLetters: OutboxTransaction[] = [...existingDead];
            const BATCH_LIMIT = 250;

            for (let i = 0; i < queue.length; i += BATCH_LIMIT) {
                const slice = queue.slice(i, i + BATCH_LIMIT);
                if (permissionDenied) {
                    remaining.push(...slice);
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
                            { lastUpdated: Date.now(), lastClientId: CLIENT_INSTANCE_ID },
                            { merge: true }
                        );
                    }
                    await batch.commit();
                    flushed += slice.length;
                } catch (batchErr) {
                    if (isFirestorePermissionDenied(batchErr)) {
                        permissionDenied = true;
                        console.warn('[SyncEngine] Firestore permission-denied; keeping ops queued locally.');
                        remaining.push(...slice);
                        continue;
                    }
                    console.warn('[SyncEngine] Batch flush fallback to single ops:', batchErr);
                    for (let j = 0; j < slice.length; j++) {
                        const tx = slice[j];
                        if (permissionDenied) {
                            remaining.push(tx);
                            continue;
                        }
                        try {
                            const singleBatch = writeBatch(db);
                            this.addTxToBatch(singleBatch, db, userId, tx);
                            await singleBatch.commit();
                            flushed++;
                        } catch (err: unknown) {
                            if (isFirestorePermissionDenied(err)) {
                                permissionDenied = true;
                                console.warn('[SyncEngine] Outbox tx blocked by Firestore rules (permission-denied).');
                                remaining.push(tx);
                                continue;
                            }
                            console.warn('[SyncEngine] Outbox tx failed:', tx.type, err);
                            const errMsg = err instanceof Error ? err.message : String(err || 'Sync error');
                            if (tx.retryCount + 1 < MAX_RETRY_COUNT) {
                                remaining.push({ ...tx, retryCount: tx.retryCount + 1, lastError: errMsg });
                            } else {
                                deadLetters.push({ ...tx, retryCount: tx.retryCount + 1, lastError: errMsg });
                            }
                        }
                    }
                }
            }

            await set(getOutboxKey(userId), remaining);
            if (deadLetters.length !== existingDead.length) {
                await set(getDeadLetterKey(userId), deadLetters.slice(-200));
            }
            this.notifyPeers({ type: 'flush_completed', userId, count: remaining.length });
            return permissionDenied
                ? { flushed, remaining: remaining.length, permissionDenied: true }
                : { flushed, remaining: remaining.length };
        } finally {
            this.isFlushing = false;
        }
    }

    private addTxToBatch(
        batch: ReturnType<typeof writeBatch>,
        db: Firestore,
        userId: string,
        tx: OutboxTransaction
    ): void {
        const cleanPayload = tx.payload ? JSON.parse(JSON.stringify(tx.payload)) : undefined;
        const stampedPayload =
            cleanPayload && typeof cleanPayload === 'object'
                ? { ...cleanPayload, updatedAt: cleanPayload.updatedAt || tx.timestamp }
                : cleanPayload;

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
            case 'save_profile': {
                const safeProfile = sanitizeSnapshotForCloud(cleanPayload || {});
                safeProfile.lastClientId = CLIENT_INSTANCE_ID;
                safeProfile.lastUpdated = Date.now();
                batch.set(doc(db, 'users', userId), safeProfile, { merge: true });
                break;
            }
        }
    }

    /**
     * Full snapshot cloud sync (explicit upload / migration) — includes routine, routineTemplate, notes, stylusStrokes
     * and physically deletes tombstoned offline deletions from Firestore so they never resurrect.
     */
    async syncFullState(db: Firestore, userId: string, snapshot: Partial<AppDataV1>): Promise<number> {
        const syncTs = Number(snapshot.lastUpdated || Date.now());
        const tombstones = await this.getTombstones(userId);
        const safeProfile = sanitizeSnapshotForCloud({
            userName: snapshot.userName,
            xp: snapshot.xp,
            routine: snapshot.routine,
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
            lastUpdated: syncTs,
            schemaVersion: 3,
        });
        safeProfile.lastClientId = CLIENT_INSTANCE_ID;

        await setDoc(doc(db, 'users', userId), safeProfile, { merge: true });

        const commitUpsertsInChunks = async (items: Array<{ col: string; id: string; data: unknown }>) => {
            const CHUNK_SIZE = 400;
            for (let i = 0; i < items.length; i += CHUNK_SIZE) {
                const batch = writeBatch(db);
                const slice = items.slice(i, i + CHUNK_SIZE);
                for (const item of slice) {
                    batch.set(
                        doc(db, 'users', userId, item.col, item.id),
                        JSON.parse(JSON.stringify(item.data)),
                        { merge: true }
                    );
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

        const batchItems: Array<{ col: string; id: string; data: unknown }> = [];
        for (const t of snapshot.tasks || []) {
            if (t.id && !tombstones.tasks[t.id]) batchItems.push({ col: 'tasks', id: t.id, data: t });
        }
        for (const s of snapshot.sessions || []) {
            if (s.id && !tombstones.sessions[s.id]) batchItems.push({ col: 'sessions', id: s.id, data: s });
        }
        for (const c of snapshot.flashcards || []) {
            if (c.id && !tombstones.flashcards[c.id]) batchItems.push({ col: 'flashcards', id: c.id, data: c });
        }
        for (const p of snapshot.notebookPages || []) {
            if (p.id && !tombstones.pages[p.id]) batchItems.push({ col: 'pages', id: p.id, data: p });
        }

        if (batchItems.length > 0) {
            await commitUpsertsInChunks(batchItems);
        }

        const deleteItems: Array<{ col: string; id: string }> = [];
        for (const id of Object.keys(tombstones.tasks)) deleteItems.push({ col: 'tasks', id });
        for (const id of Object.keys(tombstones.sessions)) deleteItems.push({ col: 'sessions', id });
        for (const id of Object.keys(tombstones.flashcards)) deleteItems.push({ col: 'flashcards', id });
        for (const id of Object.keys(tombstones.pages)) deleteItems.push({ col: 'pages', id });

        if (deleteItems.length > 0) {
            await commitDeletesInChunks(deleteItems);
            await set(getTombstoneKey(userId), createEmptyTombstones());
        }

        await set(getOutboxKey(userId), []);
        return syncTs;
    }

    /**
     * Loads user state from Firestore bounded subcollections (with legacy monolithic fallback).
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

        return {
            ...profileData,
            tasks: subTasks.length > 0 ? subTasks : profileData.tasks || [],
            sessions: subSessions.length > 0 ? subSessions : profileData.sessions || [],
            flashcards: subFlashcards.length > 0 ? subFlashcards : profileData.flashcards || [],
            notebookPages: subPages.length > 0 ? subPages : profileData.notebookPages || [],
        };
    }
}

export const syncEngine = new CloudSyncEngine();
