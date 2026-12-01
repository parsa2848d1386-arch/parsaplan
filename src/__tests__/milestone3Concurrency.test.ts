import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// In-memory IndexedDB mock for idb-keyval
const mockIdbStore = new Map<string, unknown>();

vi.mock('idb-keyval', () => ({
    get: vi.fn(async (key: string) => {
        const val = mockIdbStore.get(key);
        return val === undefined ? undefined : JSON.parse(JSON.stringify(val));
    }),
    set: vi.fn(async (key: string, val: unknown) => {
        mockIdbStore.set(key, JSON.parse(JSON.stringify(val)));
    }),
    del: vi.fn(async (key: string) => {
        mockIdbStore.delete(key);
    }),
}));

// Controlled Firestore mock for slow mid-flight commit & loadFullState tests
const mockBatchSet = vi.fn();
const mockBatchDelete = vi.fn();
let batchCommitImpl: () => Promise<void> = async () => {};
const mockBatchCommit = vi.fn(async () => batchCommitImpl());

const mockGetDoc = vi.fn();
const mockGetDocs = vi.fn();

vi.mock('firebase/firestore', () => ({
    collection: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
    doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
    limit: vi.fn((n: number) => ({ limit: n })),
    query: vi.fn((col: unknown, ...rest: unknown[]) => ({ col, rest })),
    setDoc: vi.fn(async () => {}),
    getDoc: (...args: unknown[]) => mockGetDoc(...args),
    getDocs: (...args: unknown[]) => mockGetDocs(...args),
    writeBatch: vi.fn(() => ({
        set: mockBatchSet,
        delete: mockBatchDelete,
        commit: mockBatchCommit,
    })),
}));

import {
    syncEngine,
    mergeLocalAndCloudStateWithConflicts,
    mergeRemoteEntityCollection,
    sanitizeSnapshotForCloud,
    createEmptyTombstones,
    type OutboxTransaction,
} from '../../services/syncEngine';
import type { SubjectTask } from '../../types';
import type { Firestore } from 'firebase/firestore';

function makeTask(id: string, overrides: Partial<SubjectTask> = {}): SubjectTask {
    return {
        id,
        dayId: 1,
        date: '1405-09-10',
        subject: 'ریاضی',
        topic: `مبحث ${id}`,
        details: '',
        isCompleted: false,
        updatedAt: 1000,
        version: 1,
        clientMutationId: `mut_init_${id}`,
        ...overrides,
    };
}

function emptyQuerySnapshot() {
    return {
        docs: [],
        forEach: () => {},
    };
}

describe('Milestone 3 — Concurrency Engine, OCC Versioning & Atomic Outbox (Probe 1)', () => {
    beforeEach(() => {
        mockIdbStore.clear();
        vi.clearAllMocks();
        batchCommitImpl = async () => {};
    });

    it('1. Concurrent multi-device task toggles converge deterministically to identical completion set and count', () => {
        // Initial shared state: 4 tasks, t4 is completed, t1/t2/t3 are incomplete (version 1, ts=1000)
        const baseTasks = [
            makeTask('t1', { isCompleted: false, updatedAt: 1000, version: 1 }),
            makeTask('t2', { isCompleted: false, updatedAt: 1000, version: 1 }),
            makeTask('t3', { isCompleted: false, updatedAt: 1000, version: 1 }),
            makeTask('t4', { isCompleted: true, updatedAt: 1000, version: 1 }),
        ];

        // Device A checks t1, t2, t3 at ts=2000..2002 (version 2)
        const deviceATasks = baseTasks.map((t) => {
            if (t.id === 't1') return { ...t, isCompleted: true, updatedAt: 2000, version: 2, clientMutationId: 'mut_a1' };
            if (t.id === 't2') return { ...t, isCompleted: true, updatedAt: 2001, version: 2, clientMutationId: 'mut_a2' };
            if (t.id === 't3') return { ...t, isCompleted: true, updatedAt: 2002, version: 2, clientMutationId: 'mut_a3' };
            return t;
        });

        // Device B concurrently unchecks t4 at ts=2005 (version 2)
        const deviceBTasks = baseTasks.map((t) =>
            t.id === 't4' ? { ...t, isCompleted: false, updatedAt: 2005, version: 2, clientMutationId: 'mut_b4' } : t
        );

        // Device A reconciles with Device B's cloud state (while A's mutations are synced or in flight)
        const mergedOnA = mergeLocalAndCloudStateWithConflicts(
            { tasks: deviceATasks, lastUpdated: 2002 },
            { tasks: deviceBTasks, lastUpdated: 2005 },
            [],
            createEmptyTombstones()
        ).state;

        // Device B reconciles with Device A's cloud state
        const mergedOnB = mergeLocalAndCloudStateWithConflicts(
            { tasks: deviceBTasks, lastUpdated: 2005 },
            { tasks: deviceATasks, lastUpdated: 2002 },
            [],
            createEmptyTombstones()
        ).state;

        const completedIdsA = (mergedOnA.tasks || []).filter((t) => t.isCompleted).map((t) => t.id).sort();
        const completedIdsB = (mergedOnB.tasks || []).filter((t) => t.isCompleted).map((t) => t.id).sort();

        expect(completedIdsA).toEqual(['t1', 't2', 't3']);
        expect(completedIdsB).toEqual(['t1', 't2', 't3']);
        expect(completedIdsA.length).toBe(3);
        expect(completedIdsB.length).toBe(3);
    });

    it('2. Mid-flight enqueue during slow flushOutbox batch.commit is NEVER dropped (ID-targeted reconciliation)', async () => {
        const uid = 'uid_midflight_test';
        const fakeDb = {} as Firestore;
        const fakeUser = { uid };

        // Enqueue tx1 before flush starts
        await syncEngine.enqueue(uid, {
            type: 'upsert_task',
            entityId: 'task_1',
            payload: makeTask('task_1', { isCompleted: true, updatedAt: 2000, version: 2 }),
        });

        // Pause batch.commit() so we can enqueue task_2 mid-flight
        let releaseCommit!: () => void;
        const commitStarted = new Promise<void>((resolve) => {
            batchCommitImpl = () =>
                new Promise<void>((done) => {
                    releaseCommit = done;
                    resolve();
                });
        });

        const flushPromise = syncEngine.flushOutbox(fakeDb, uid, fakeUser);
        await commitStarted;

        // Enqueue task_2 while batch.commit() is still awaiting network
        await syncEngine.enqueue(uid, {
            type: 'upsert_task',
            entityId: 'task_2',
            payload: makeTask('task_2', { isCompleted: true, updatedAt: 2500, version: 2 }),
        });

        releaseCommit();
        const firstResult = await flushPromise;

        expect(firstResult.flushed).toBe(1);
        expect(firstResult.remaining).toBe(1);

        const queueAfterFirst = await syncEngine.getQueue(uid);
        expect(queueAfterFirst.map((tx) => tx.entityId)).toEqual(['task_2']);

        // Next flush drains task_2 cleanly
        batchCommitImpl = async () => {};
        const secondResult = await syncEngine.flushOutbox(fakeDb, uid, fakeUser);
        expect(secondResult.flushed).toBe(1);
        expect(secondResult.remaining).toBe(0);
        expect(await syncEngine.getQueue(uid)).toEqual([]);
    });

    it('3. Per-user outbox mutex serializes parallel enqueue calls without losing any transactions', async () => {
        const uid = 'uid_mutex_parallel';
        const ops = Array.from({ length: 20 }, (_, i) =>
            syncEngine.enqueue(uid, {
                type: 'upsert_task',
                entityId: `task_parallel_${i}`,
                payload: makeTask(`task_parallel_${i}`, { updatedAt: 3000 + i, version: 1 }),
            })
        );

        await Promise.all(ops);
        const queue = await syncEngine.getQueue(uid);
        expect(queue).toHaveLength(20);
        const ids = new Set(queue.map((q) => q.entityId));
        expect(ids.size).toBe(20);
    });

    it('4. Routine uncheck converges across devices via routineState timestamps (no grow-only resurrection)', () => {
        // Device A still has slot 1-2 checked at ts=1000
        const deviceALocal = {
            routine: ['1-1', '1-2'],
            routineState: {
                '1-1': { completed: true, updatedAt: 1000 },
                '1-2': { completed: true, updatedAt: 1000 },
            },
            lastUpdated: 1000,
        };

        // Device B unchecked slot 1-2 at ts=2000
        const deviceBCloud = {
            routine: ['1-1'],
            routineState: {
                '1-1': { completed: true, updatedAt: 1000 },
                '1-2': { completed: false, updatedAt: 2000 },
            },
            lastUpdated: 2000,
        };

        const merged = mergeLocalAndCloudStateWithConflicts(deviceALocal, deviceBCloud, [], createEmptyTombstones()).state;
        expect(merged.routine).toEqual(['1-1']);
        expect(merged.routineState?.['1-2']).toEqual({ completed: false, updatedAt: 2000 });

        // Also test when Device A only had legacy routine array without routineState (ts=0)
        const legacyMerged = mergeLocalAndCloudStateWithConflicts(
            { routine: ['1-1', '1-2'], lastUpdated: 1000 },
            deviceBCloud,
            [],
            createEmptyTombstones()
        ).state;
        expect(legacyMerged.routine).toEqual(['1-1']);
    });

    it('5. loadFullState on migrated schemaVersion >= 3 returns empty tasks [] and NEVER resurrects legacy profileData.tasks', async () => {
        const fakeDb = {} as Firestore;
        const uid = 'uid_no_resurrect';

        mockGetDoc.mockResolvedValueOnce({
            exists: () => true,
            data: () => ({
                userName: 'سارا',
                schemaVersion: 3,
                subcollectionsMigrated: true,
                // Stale legacy array sitting on root profile doc
                tasks: [makeTask('ghost_legacy_task')],
                sessions: [{ id: 'ghost_session', subjectName: 'زیست', durationSeconds: 600, logicalDate: '1405-09-10' }],
            }),
        });

        // Empty subcollections (user deleted their final task/session)
        mockGetDocs.mockResolvedValue(emptyQuerySnapshot());

        const loaded = await syncEngine.loadFullState(fakeDb, uid);
        expect(loaded).not.toBeNull();
        expect(loaded?.tasks).toEqual([]);
        expect(loaded?.sessions).toEqual([]);

        // Contrast: legacy schemaVersion 2 without subcollectionsMigrated still falls back safely
        mockGetDoc.mockResolvedValueOnce({
            exists: () => true,
            data: () => ({
                userName: 'کاربر قدیمی',
                schemaVersion: 2,
                tasks: [makeTask('legacy_v2_task')],
            }),
        });
        mockGetDocs.mockResolvedValue(emptyQuerySnapshot());

        const legacyLoaded = await syncEngine.loadFullState(fakeDb, uid);
        expect(legacyLoaded?.tasks?.map((t) => t.id)).toEqual(['legacy_v2_task']);
    });

    it('6. Field-level LWW resolves concurrent same-entity conflict, emits SyncConflictEvent, and keeps device-local theme isolated', () => {
        const dirtyQueue: OutboxTransaction[] = [
            {
                id: 'tx_dirty_1',
                clientCommandId: 'cmd_1',
                type: 'upsert_task',
                entityId: 't_conflict',
                timestamp: 2000,
                retryCount: 0,
            },
            {
                id: 'tx_dirty_profile',
                clientCommandId: 'cmd_2',
                type: 'save_profile',
                entityId: 'profile',
                timestamp: 2000,
                retryCount: 0,
            },
        ];

        const localTask = makeTask('t_conflict', {
            topic: 'فصل اول (آفلاین)',
            isCompleted: true,
            updatedAt: 2000,
            version: 2,
            clientMutationId: 'mut_local_device',
        });
        const remoteNewerTask = makeTask('t_conflict', {
            topic: 'فصل دوم (دستگاه دیگر)',
            isCompleted: false,
            updatedAt: 3500,
            version: 3,
            clientMutationId: 'mut_remote_device',
        });

        const result = mergeLocalAndCloudStateWithConflicts(
            {
                tasks: [localTask],
                userName: 'نام قدیمی دستگاه A',
                settings: {
                    darkMode: true,
                    bioTheme: false,
                    viewMode: 'normal',
                    showQuotes: true,
                    stream: 'tajrobi',
                    notifications: true,
                    soundEnabled: true,
                    language: 'fa',
                    geminiModel: 'gemini-3.5-flash-lite',
                    dailyCapacityMinutes: 240,
                },
                fieldUpdatedAt: {
                    userName: 2000,
                    'settings.dailyCapacityMinutes': 2000,
                },
                lastUpdated: 2000,
            },
            {
                tasks: [remoteNewerTask],
                userName: 'نام جدید دستگاه B',
                settings: {
                    // Even if cloud somehow had light mode, device-local darkMode MUST survive
                    darkMode: false,
                    bioTheme: true,
                    viewMode: 'compact',
                    showQuotes: true,
                    stream: 'tajrobi',
                    notifications: true,
                    soundEnabled: false,
                    language: 'fa',
                    geminiModel: 'gemini-3.5-flash-lite',
                    dailyCapacityMinutes: 360,
                },
                fieldUpdatedAt: {
                    userName: 3500,
                    'settings.dailyCapacityMinutes': 3500,
                },
                lastUpdated: 3500,
            },
            dirtyQueue,
            createEmptyTombstones()
        );

        // Newer remote task wins and emits a conflict notification
        expect(result.state.tasks?.[0].isCompleted).toBe(false);
        expect(result.state.tasks?.[0].topic).toBe('فصل دوم (دستگاه دیگر)');
        expect(result.conflicts.some((c) => c.entityType === 'task' && c.entityId === 't_conflict' && c.winner === 'remote')).toBe(
            true
        );

        // Newer remote functional setting & userName win with conflict events
        expect(result.state.userName).toBe('نام جدید دستگاه B');
        expect(result.state.settings?.dailyCapacityMinutes).toBe(360);
        expect(result.conflicts.some((c) => c.field === 'userName')).toBe(true);
        expect(result.conflicts.some((c) => c.field === 'settings.dailyCapacityMinutes')).toBe(true);

        // Device-local theme preferences MUST stay untouched
        expect(result.state.settings?.darkMode).toBe(true);
        expect(result.state.settings?.bioTheme).toBe(false);

        // Cloud sanitization strips theme keys and geminiApiKey before upload
        const cloudPayload = sanitizeSnapshotForCloud({
            userName: 'تست',
            settings: {
                darkMode: true,
                bioTheme: true,
                viewMode: 'normal',
                showQuotes: true,
                stream: 'tajrobi',
                notifications: true,
                soundEnabled: true,
                language: 'fa',
                geminiModel: 'gemini-3.5-flash-lite',
                dailyCapacityMinutes: 360,
                geminiApiKey: 'AIzaSyFakeSecret12345',
            } as unknown as import('../../types').AppSettings,
        });
        const uploadedSettings = cloudPayload.settings as Record<string, unknown>;
        expect(uploadedSettings.dailyCapacityMinutes).toBe(360);
        expect(uploadedSettings.darkMode).toBeUndefined();
        expect(uploadedSettings.bioTheme).toBeUndefined();
        expect(uploadedSettings.geminiApiKey).toBeUndefined();
    });

    it('7. mergeRemoteEntityCollection applies remote deletions unless local has a pending upsert', () => {
        const localTasks = [makeTask('t_keep'), makeTask('t_deleted_remotely'), makeTask('t_dirty_local')];
        const remoteTasks = [makeTask('t_keep', { isCompleted: true, updatedAt: 4000, version: 2 })];
        const remoteRemoved = new Set(['t_deleted_remotely', 't_dirty_local']);
        const pendingQueue: OutboxTransaction[] = [
            {
                id: 'tx_dirty',
                clientCommandId: 'cmd_dirty',
                type: 'upsert_task',
                entityId: 't_dirty_local',
                timestamp: 4100,
                retryCount: 0,
            },
        ];

        const merged = mergeRemoteEntityCollection(
            'task',
            localTasks,
            remoteTasks,
            remoteRemoved,
            pendingQueue,
            createEmptyTombstones()
        );

        const ids = merged.items.map((t) => t.id).sort();
        expect(ids).toEqual(['t_dirty_local', 't_keep']);
        expect(merged.items.find((t) => t.id === 't_keep')?.isCompleted).toBe(true);
        expect(merged.changed).toBe(true);
    });

    it('8. firestore.rules enforces OCC monotonic version checks and owner-only private AI chats subcollection', () => {
        const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
        const rulesContent = fs.readFileSync(rulesPath, 'utf-8');

        expect(rulesContent).toContain('function isValidOccMeta(data)');
        expect(rulesContent).toContain('function isMonotonicVersion(incoming, existing)');
        expect(rulesContent).toContain('incoming.version >= existing.version');
        expect(rulesContent).toContain('function isValidChatDoc(data)');
        expect(rulesContent).toContain('match /chats/{chatId}');
        expect(rulesContent).toContain('isMonotonicVersion(request.resource.data, resource.data)');
        // Existing guardrails must remain intact
        expect(rulesContent).toContain('data.keys().size() <= 25');
        expect(rulesContent).toContain('request.resource.data.keys().size() <= 28');
        expect(rulesContent).toContain('allow read, write: if false;');
    });
});
