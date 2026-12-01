import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';
import type { Flashcard, NotebookPage, StudySession, SubjectTask } from '../../types';

// ============================================================================
// Virtual Browser + Virtual Cloud Firestore Multi-User Simulator
// ============================================================================

const virtualIdb = new Map<string, unknown>();

vi.mock('idb-keyval', () => ({
    get: vi.fn(async (key: string) => {
        const val = virtualIdb.get(key);
        return val === undefined ? undefined : JSON.parse(JSON.stringify(val));
    }),
    set: vi.fn(async (key: string, val: unknown) => {
        virtualIdb.set(key, JSON.parse(JSON.stringify(val)));
    }),
    del: vi.fn(async (key: string) => {
        virtualIdb.delete(key);
    }),
}));

// Stateful Virtual Cloud Firestore storing documents by path:
// e.g. "users/uid_sara", "users/uid_sara/tasks/t1", "users/uid_sara/flashcards/fc1"
const virtualFirestore = new Map<string, Record<string, unknown>>();

interface VirtualFaultConfig {
    delayMs?: number;
    failNextCommits?: number;
    onBeforeCommit?: () => Promise<void> | void;
}
const faultByUser = new Map<string, VirtualFaultConfig>();

function extractUidFromPath(docPath: string): string | null {
    const parts = docPath.split('/');
    if (parts[0] === 'users' && parts[1]) return parts[1];
    return null;
}

function deepClone<T>(v: T): T {
    return JSON.parse(JSON.stringify(v));
}

function applyDocSet(docPath: string, data: Record<string, unknown>, opts?: { merge?: boolean }) {
    const cloned = deepClone(data);
    if (opts?.merge && virtualFirestore.has(docPath)) {
        const prev = virtualFirestore.get(docPath)!;
        virtualFirestore.set(docPath, { ...prev, ...cloned });
    } else {
        virtualFirestore.set(docPath, cloned);
    }
}

async function runFaultHooksForPaths(paths: string[]) {
    const uids = new Set(paths.map(extractUidFromPath).filter(Boolean) as string[]);
    for (const uid of uids) {
        const fault = faultByUser.get(uid);
        if (!fault) continue;
        if (fault.onBeforeCommit) {
            const hook = fault.onBeforeCommit;
            fault.onBeforeCommit = undefined;
            await hook();
        }
        if (fault.delayMs && fault.delayMs > 0) {
            await new Promise((r) => setTimeout(r, fault.delayMs));
        }
        if (fault.failNextCommits && fault.failNextCommits > 0) {
            fault.failNextCommits -= 1;
            const err = new Error('Simulated transient network disconnect');
            (err as Error & { code?: string }).code = 'unavailable';
            throw err;
        }
    }
}

vi.mock('firebase/firestore', () => ({
    collection: vi.fn((_db: unknown, ...segments: string[]) => ({
        __type: 'collection',
        path: segments.join('/'),
    })),
    doc: vi.fn((_db: unknown, ...segments: string[]) => ({
        __type: 'doc',
        path: segments.join('/'),
    })),
    limit: vi.fn((n: number) => ({ __type: 'limit', n })),
    query: vi.fn((col: { path: string }, ...rest: Array<{ __type?: string; n?: number }>) => ({
        __type: 'query',
        path: col.path,
        limit: rest.find((r) => r?.__type === 'limit')?.n,
    })),
    setDoc: vi.fn(async (ref: { path: string }, data: Record<string, unknown>, opts?: { merge?: boolean }) => {
        await runFaultHooksForPaths([ref.path]);
        applyDocSet(ref.path, data, opts);
    }),
    getDoc: vi.fn(async (ref: { path: string }) => {
        const found = virtualFirestore.get(ref.path);
        return {
            id: ref.path.split('/').pop() || '',
            exists: () => found !== undefined,
            data: () => (found !== undefined ? deepClone(found) : undefined),
        };
    }),
    getDocs: vi.fn(async (target: { path: string; limit?: number }) => {
        const prefix = `${target.path}/`;
        const matched: Array<{ id: string; data: () => Record<string, unknown> }> = [];
        for (const [key, val] of virtualFirestore.entries()) {
            if (key.startsWith(prefix)) {
                const rest = key.slice(prefix.length);
                // Direct child document only (no nested subcollections)
                if (!rest.includes('/')) {
                    const snapshotVal = deepClone(val);
                    matched.push({
                        id: rest,
                        data: () => snapshotVal,
                    });
                }
            }
        }
        const bounded = typeof target.limit === 'number' ? matched.slice(0, target.limit) : matched;
        return {
            docs: bounded,
            forEach: (cb: (d: { id: string; data: () => Record<string, unknown> }) => void) => bounded.forEach(cb),
        };
    }),
    writeBatch: vi.fn(() => {
        const ops: Array<
            | { kind: 'set'; path: string; data: Record<string, unknown>; opts?: { merge?: boolean } }
            | { kind: 'delete'; path: string }
        > = [];
        return {
            set: (ref: { path: string }, data: Record<string, unknown>, opts?: { merge?: boolean }) => {
                ops.push({ kind: 'set', path: ref.path, data: deepClone(data), opts });
            },
            delete: (ref: { path: string }) => {
                ops.push({ kind: 'delete', path: ref.path });
            },
            commit: async () => {
                await runFaultHooksForPaths(ops.map((o) => o.path));
                for (const op of ops) {
                    if (op.kind === 'set') {
                        applyDocSet(op.path, op.data, op.opts);
                    } else {
                        virtualFirestore.delete(op.path);
                    }
                }
            },
        };
    }),
}));

vi.mock('../../services/pwaManager', () => ({
    purgeUserRuntimeCaches: vi.fn(async () => {}),
}));

import {
    syncEngine,
    mergeLocalAndCloudStateWithConflicts,
    sanitizeSnapshotForCloud,
    createEmptyTombstones,
} from '../../services/syncEngine';
import { StorageManager, type AppDataV1 } from '../../utils/StorageManager';
import { buildPendingGuestMerge, mergeGuestIntoAccountState } from '../../utils/guestMerge';
import {
    beginSessionTeardown,
    endSessionTeardown,
    purgeAccountLocalData,
    getActiveRoomStorageKey,
    resetSessionIsolationForTests,
} from '../../utils/sessionIsolation';

// ============================================================================
// Entity Builders
// ============================================================================

const fakeDb = {} as Firestore;

function authUser(uid: string, displayName: string) {
    return { uid, isAnonymous: false, displayName };
}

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
        clientMutationId: `mut_${id}`,
        ...overrides,
    };
}

function makeSession(id: string, overrides: Partial<StudySession> = {}): StudySession {
    return {
        id,
        subjectId: 'sub_phys',
        subjectName: 'فیزیک',
        taskTitle: `جلسه ${id}`,
        durationSeconds: 1800,
        startedAt: '2026-12-01T10:00:00.000Z',
        endedAt: '2026-12-01T10:30:00.000Z',
        logicalDate: '2026-12-01',
        mode: 'stopwatch',
        updatedAt: 2800,
        version: 1,
        clientMutationId: `smut_${id}`,
        ...overrides,
    };
}

function makeFlashcard(id: string, overrides: Partial<Flashcard> = {}): Flashcard {
    return {
        id,
        subject: 'شیمی',
        topic: 'مفاهیم پایه',
        question: `سوال ${id}`,
        answer: `پاسخ ${id}`,
        boxId: 1,
        nextReviewDate: '2026-12-02',
        createdAt: '2026-12-01T09:00:00.000Z',
        updatedAt: 2000,
        version: 1,
        clientMutationId: `fmut_${id}`,
        ...overrides,
    };
}

function makePage(id: string, overrides: Partial<NotebookPage> = {}): NotebookPage {
    return {
        id,
        parentId: null,
        title: `جزوه ${id}`,
        icon: '📝',
        sortOrder: 0,
        blocks: [],
        createdAt: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-01T10:05:00.000Z',
        version: 1,
        clientMutationId: `pmut_${id}`,
        ...overrides,
    };
}

function makeAccountSnapshot(userName: string, overrides: Partial<AppDataV1> = {}): Partial<AppDataV1> {
    return {
        schemaVersion: 3,
        subcollectionsMigrated: true,
        userName,
        xp: 120,
        tasks: [],
        sessions: [],
        flashcards: [],
        notebookPages: [],
        routine: [],
        routineState: {},
        routineTemplate: [],
        notes: {},
        stylusStrokes: [],
        logs: [],
        moods: {},
        studyHoursLog: {},
        perfectDates: {},
        startDate: '2026-11-20',
        totalDays: 30,
        subjects: [
            { id: 'sub_math', name: 'ریاضی', icon: '📐', color: 'blue' },
            { id: 'sub_phys', name: 'فیزیک', icon: '⚛️', color: 'violet' },
        ],
        archivedPlans: [],
        settings: {
            darkMode: false,
            bioTheme: false,
            viewMode: 'normal',
            showQuotes: true,
            stream: 'riazi',
            notifications: true,
            soundEnabled: true,
            hapticsEnabled: true,
            language: 'fa',
            geminiModel: 'gemini-3.8-flash',
            dayCutoffHour: 5,
            dailyCapacityMinutes: 240,
        },
        fieldUpdatedAt: { userName: 1000 },
        lastUpdated: 1000,
        ...overrides,
    };
}

// ============================================================================
// Phase 4.5 Mid-Remediation Audit & Multi-User Realistic Simulation
// ============================================================================

describe('Phase 4.5 — Mid-Remediation Audit & 6-User Concurrent Real-World Simulation', () => {
    beforeEach(() => {
        virtualIdb.clear();
        virtualFirestore.clear();
        faultByUser.clear();
        localStorage.clear();
        resetSessionIsolationForTests();
        vi.clearAllMocks();
    });

    it('User 1 (سارا — Dual-Device Phone + Laptop): converges task toggles, routine unchecks, AND offline cross-device deletions without resurrection', async () => {
        const uid = 'uid_sara';
        const user = authUser(uid, 'سارا');

        // Seed initial synced cloud state (5 tasks, 2 routine slots completed)
        const initialTasks = [
            makeTask('t1', { isCompleted: false, updatedAt: 1000, version: 1 }),
            makeTask('t2', { isCompleted: false, updatedAt: 1000, version: 1 }),
            makeTask('t3', { isCompleted: true, updatedAt: 1000, version: 1 }),
            makeTask('t_delete', { topic: 'حذف‌شده در لپ‌تاپ', updatedAt: 1000, version: 1 }),
            makeTask('t_edit', { topic: 'نسخه اولیه', updatedAt: 1000, version: 1 }),
        ];
        const initialState = makeAccountSnapshot('سارا', {
            tasks: initialTasks,
            routine: ['1-1', '1-2'],
            routineState: {
                '1-1': { completed: true, updatedAt: 1000 },
                '1-2': { completed: true, updatedAt: 1000 },
            },
            lastUpdated: 1000,
        });

        await syncEngine.syncFullState(fakeDb, uid, initialState as AppDataV1);

        // Both Laptop and Phone start hydrated with identical state
        let phoneLocal: Partial<AppDataV1> = deepClone(initialState);
        let laptopLocal: Partial<AppDataV1> = deepClone(initialState);

        // --- Laptop works online: edits t_edit, adds t_laptop, DELETES t_delete ---
        const laptopEdited = makeTask('t_edit', { topic: 'نسخه لپ‌تاپ', isCompleted: true, updatedAt: 2000, version: 2 });
        const laptopAdded = makeTask('t_laptop', { topic: 'تسک جدید لپ‌تاپ', updatedAt: 2100, version: 1 });
        laptopLocal.tasks = [
            initialTasks[0],
            initialTasks[1],
            initialTasks[2],
            laptopEdited,
            laptopAdded,
        ];
        await syncEngine.enqueueMany(uid, [
            { type: 'upsert_task', entityId: laptopEdited.id, payload: laptopEdited },
            { type: 'upsert_task', entityId: laptopAdded.id, payload: laptopAdded },
            { type: 'delete_task', entityId: 't_delete' },
        ]);
        const laptopFlush = await syncEngine.flushOutbox(fakeDb, uid, user);
        expect(laptopFlush.remaining).toBe(0);

        // --- Phone was OFFLINE: checks t1 & t2, adds t_phone, UNCHECKS routine slot 1-2 ---
        const phoneT1 = makeTask('t1', { isCompleted: true, updatedAt: 2500, version: 2 });
        const phoneT2 = makeTask('t2', { isCompleted: true, updatedAt: 2510, version: 2 });
        const phoneAdded = makeTask('t_phone', { topic: 'تسک آفلاین گوشی', updatedAt: 2520, version: 1 });
        phoneLocal = {
            ...phoneLocal,
            tasks: [phoneT1, phoneT2, initialTasks[2], initialTasks[3], initialTasks[4], phoneAdded],
            routine: ['1-1'],
            routineState: {
                '1-1': { completed: true, updatedAt: 1000 },
                '1-2': { completed: false, updatedAt: 2600 },
            },
            lastUpdated: 2600,
        };

        // Phone reconnects: enqueues its offline edits, flushes, then hydrates authoritative cloud state
        await syncEngine.enqueueMany(uid, [
            { type: 'upsert_task', entityId: phoneT1.id, payload: phoneT1 },
            { type: 'upsert_task', entityId: phoneT2.id, payload: phoneT2 },
            { type: 'upsert_task', entityId: phoneAdded.id, payload: phoneAdded },
            {
                type: 'save_profile',
                entityId: uid,
                payload: sanitizeSnapshotForCloud(phoneLocal),
            },
        ]);
        const phoneFlush = await syncEngine.flushOutbox(fakeDb, uid, user);
        expect(phoneFlush.remaining).toBe(0);

        // Both devices pull authoritative cloud state (matching StoreContext.initApp after Audit Bug #3/#6 fix)
        const cloudAfterBoth = await syncEngine.loadFullState(fakeDb, uid);
        expect(cloudAfterBoth).not.toBeNull();

        const phoneMerged = mergeLocalAndCloudStateWithConflicts(
            phoneLocal,
            cloudAfterBoth!,
            await syncEngine.getQueue(uid),
            await syncEngine.getTombstones(uid),
            { authoritativeCloudCollections: true }
        ).state;

        const laptopMerged = mergeLocalAndCloudStateWithConflicts(
            laptopLocal,
            cloudAfterBoth!,
            await syncEngine.getQueue(uid),
            await syncEngine.getTombstones(uid),
            { authoritativeCloudCollections: true }
        ).state;

        // Verify 100% convergence on BOTH devices
        const sortIds = (arr?: SubjectTask[]) => (arr || []).map((t) => `${t.id}:${t.isCompleted}`).sort();
        expect(sortIds(phoneMerged.tasks)).toEqual(sortIds(laptopMerged.tasks));

        // Crucially: t_delete (deleted on Laptop while Phone was offline) MUST NOT resurrect on Phone!
        expect(phoneMerged.tasks?.some((t) => t.id === 't_delete')).toBe(false);
        expect(laptopMerged.tasks?.some((t) => t.id === 't_delete')).toBe(false);

        // Completed count must be identical (t1, t2, t3, t_edit = 4 completed out of 6 tasks)
        const phoneDone = (phoneMerged.tasks || []).filter((t) => t.isCompleted).length;
        const laptopDone = (laptopMerged.tasks || []).filter((t) => t.isCompleted).length;
        expect(phoneDone).toBe(4);
        expect(laptopDone).toBe(4);
        expect(phoneMerged.tasks?.length).toBe(6);

        // Routine uncheck on Phone must hold on BOTH devices (never resurrected by union)
        expect(phoneMerged.routine).toEqual(['1-1']);
        expect(laptopMerged.routine).toEqual(['1-1']);
    });

    it('User 2 (پارسا — Offline Guest -> Google Login): merges display name + tasks/flashcards/pages AND purges rolling _backup so reload never re-triggers modal', async () => {
        const uid = 'uid_parsa';
        const user = authUser(uid, 'Old Google Name');

        // Existing cloud account for Parsa with old Google name and 1 existing task
        const cloudAccount = makeAccountSnapshot('Old Google Name', {
            tasks: [makeTask('t_cloud_old', { topic: 'تسک قبلی ابری', updatedAt: 1000, version: 1 })],
            fieldUpdatedAt: { userName: 1000 },
            lastUpdated: 1000,
        });
        await syncEngine.syncFullState(fakeDb, uid, cloudAccount as AppDataV1);

        // User uses app offline as Guest, renames to 'پارسا ویرایش‌شده', creates task + session + flashcard + page
        const guestTask = makeTask('t_guest_1', { topic: 'تسک مهمان', updatedAt: 5000, version: 1 });
        const guestSession = makeSession('s_guest_1', { updatedAt: 5050 });
        const guestCard = makeFlashcard('fc_guest_1', { updatedAt: 5100 });
        const guestPage = makePage('pg_guest_1', { updatedAt: '2026-12-01T12:00:00.000Z' });

        const guestData = makeAccountSnapshot('پارسا ویرایش‌شده', {
            tasks: [guestTask],
            sessions: [guestSession],
            flashcards: [guestCard],
            notebookPages: [guestPage],
            fieldUpdatedAt: { userName: 5200 },
            lastUpdated: 5200,
        }) as AppDataV1;

        await StorageManager.save(guestData, 'parsaplan_local_user');
        // Simulate StoreContext's 1.5s rolling backup timer (Audit Bug #2!)
        await StorageManager.createBackup('parsaplan_local_user');

        await syncEngine.recordGuestMutation({
            type: 'save_profile',
            entityId: 'userName',
            payload: { userName: 'پارسا ویرایش‌شده' },
        });
        await syncEngine.recordGuestMutation({ type: 'upsert_task', entityId: guestTask.id, payload: guestTask });

        // User signs into Google -> StoreContext checks for pending guest merge
        const loadedCloud = await syncEngine.loadFullState(fakeDb, uid);
        const loadedGuest = await StorageManager.load('parsaplan_local_user');
        const guestMutations = await syncEngine.getGuestMutations();

        const pendingMerge = buildPendingGuestMerge(uid, loadedGuest, guestMutations, loadedCloud, 'Old Google Name');
        expect(pendingMerge).not.toBeNull();
        expect(pendingMerge!.summary.nameChanged).toBe(true);
        expect(pendingMerge!.summary.guestUserName).toBe('پارسا ویرایش‌شده');
        expect(pendingMerge!.summary.tasksCount).toBe(1);
        expect(pendingMerge!.summary.flashcardsCount).toBe(1);
        expect(pendingMerge!.summary.pagesCount).toBe(1);

        // User clicks "Merge" in GuestMergeModal
        const mergeResult = mergeGuestIntoAccountState(
            uid,
            pendingMerge!.guestData,
            pendingMerge!.guestMutations,
            loadedCloud
        );

        expect(mergeResult.mergedState.userName).toBe('پارسا ویرایش‌شده');
        expect(mergeResult.mergedState.tasks?.map((t) => t.id).sort()).toEqual(['t_cloud_old', 't_guest_1']);
        expect(mergeResult.mergedState.sessions?.map((s) => s.id)).toEqual(['s_guest_1']);
        expect(mergeResult.mergedState.flashcards?.map((c) => c.id)).toEqual(['fc_guest_1']);
        expect(mergeResult.mergedState.notebookPages?.map((p) => p.id)).toEqual(['pg_guest_1']);

        // Enqueue and flush merged state to cloud
        await syncEngine.enqueueMany(uid, mergeResult.upsertsToEnqueue);
        const flushRes = await syncEngine.flushOutbox(fakeDb, uid, user);
        expect(flushRes.remaining).toBe(0);

        // Clear guest scope after confirmed merge
        await StorageManager.clearAll('parsaplan_local_user');
        await syncEngine.clearGuestMutations();

        // Verify cloud actually persisted display name + ALL 4 collections (including flashcard & page — Audit Bug #5!)
        const refreshedCloud = await syncEngine.loadFullState(fakeDb, uid);
        expect(refreshedCloud?.userName).toBe('پارسا ویرایش‌شده');
        expect(refreshedCloud?.tasks?.map((t) => t.id).sort()).toEqual(['t_cloud_old', 't_guest_1']);
        expect(refreshedCloud?.sessions?.map((s) => s.id)).toEqual(['s_guest_1']);
        expect(refreshedCloud?.flashcards?.map((c) => c.id)).toEqual(['fc_guest_1']);
        expect(refreshedCloud?.notebookPages?.map((p) => p.id)).toEqual(['pg_guest_1']);

        // Reload simulation: StorageManager.load('parsaplan_local_user') MUST return null (rolling _backup purged — Audit Bug #2!)
        const guestAfterReload = await StorageManager.load('parsaplan_local_user');
        const guestMutsAfterReload = await syncEngine.getGuestMutations();
        expect(guestAfterReload).toBeNull();
        expect(guestMutsAfterReload).toEqual([]);
        expect(buildPendingGuestMerge(uid, guestAfterReload, guestMutsAfterReload, refreshedCloud, 'Old Google Name')).toBeNull();
    });

    it('Users 3 & 4 (علی & مریم — Shared Browser Switch): atomic logout wipes actual syncEngine IDB keys, preserves theme, and guarantees ZERO leakage', async () => {
        const uidAli = 'uid_ali';
        const uidMaryam = 'uid_maryam';

        // Device-local theme set on shared browser
        localStorage.setItem('theme', 'dark');
        localStorage.setItem('parsaplan_theme_pref', 'dark');

        // Ali logs in and populates StorageManager, outbox, tombstones, dead-letter queue, active room, and AI chat cache
        const aliData = makeAccountSnapshot('علی رضایی', {
            tasks: [makeTask('ali_secret_task', { topic: 'برنامه محرمانه علی' })],
        }) as AppDataV1;
        await StorageManager.save(aliData, uidAli);
        await StorageManager.createBackup(uidAli);
        await syncEngine.enqueue(uidAli, {
            type: 'upsert_task',
            entityId: 'ali_secret_task',
            payload: aliData.tasks[0],
        });
        await syncEngine.recordTombstone(uidAli, 'tasks', 'ali_deleted_task');
        virtualIdb.set(`parsaplan_deadletter_${uidAli}`, [{ id: 'dlq_1', entityId: 'ali_dlq' }]);
        virtualIdb.set(`gemini_chat_sessions_${uidAli}`, [{ id: 'chat_ali', title: 'چت خصوصی علی' }]);
        localStorage.setItem(getActiveRoomStorageKey(uidAli), 'ROOM_ALI_99');

        // Verify data exists before logout
        expect((await syncEngine.getQueue(uidAli)).length).toBe(1);
        expect(Object.keys((await syncEngine.getTombstones(uidAli)).tasks)).toContain('ali_deleted_task');
        expect((await syncEngine.getDeadLetters(uidAli)).length).toBe(1);

        // Ali logs out atomically
        const teardownFired = vi.fn();
        beginSessionTeardown(uidAli);
        teardownFired();
        await purgeAccountLocalData(uidAli);
        endSessionTeardown();

        // Audit Bug #1 regression check: ALL actual syncEngine keys for Ali MUST be purged
        expect(teardownFired).toHaveBeenCalledTimes(1);
        expect(await StorageManager.load(uidAli)).toBeNull();
        expect(await syncEngine.getQueue(uidAli)).toEqual([]);
        expect(await syncEngine.getDeadLetters(uidAli)).toEqual([]);
        expect((await syncEngine.getTombstones(uidAli)).tasks).toEqual({});
        expect(virtualIdb.has(`parsaplan_outbox_${uidAli}`)).toBe(false);
        expect(virtualIdb.has(`parsaplan_deadletter_${uidAli}`)).toBe(false);
        expect(virtualIdb.has(`parsaplan_tombstones_${uidAli}`)).toBe(false);
        expect(virtualIdb.has(`gemini_chat_sessions_${uidAli}`)).toBe(false);
        expect(localStorage.getItem(getActiveRoomStorageKey(uidAli))).toBeNull();

        // Device-local theme MUST remain intact
        expect(localStorage.getItem('theme')).toBe('dark');
        expect(localStorage.getItem('parsaplan_theme_pref')).toBe('dark');

        // Maryam logs into the same browser
        const maryamCloud = makeAccountSnapshot('مریم احمدی', {
            tasks: [makeTask('maryam_task_1', { topic: 'زیست‌شناسی فصل ۲' })],
        });
        await syncEngine.syncFullState(fakeDb, uidMaryam, maryamCloud as AppDataV1);

        const maryamLoaded = await syncEngine.loadFullState(fakeDb, uidMaryam);
        const maryamLocal = await StorageManager.load(uidMaryam);
        expect(maryamLocal).toBeNull();
        expect(maryamLoaded?.userName).toBe('مریم احمدی');
        expect(maryamLoaded?.tasks?.map((t) => t.id)).toEqual(['maryam_task_1']);
        expect(JSON.stringify(maryamLoaded)).not.toContain('ali_secret_task');
        expect(JSON.stringify(maryamLoaded)).not.toContain('علی رضایی');
    });

    it('User 5 (نگار — Flaky Network Chaos): preserves mid-flight enqueues, recovers dead letters, and preserves mid-flight tombstones during syncFullState', async () => {
        const uid = 'uid_negar';
        const user = authUser(uid, 'نگار');

        // 1. High-frequency parallel enqueue burst (12 concurrent writes)
        await Promise.all(
            Array.from({ length: 12 }, (_, idx) =>
                syncEngine.enqueue(uid, {
                    type: 'upsert_task',
                    entityId: `burst_${idx}`,
                    payload: makeTask(`burst_${idx}`, { updatedAt: 1000 + idx }),
                })
            )
        );
        expect((await syncEngine.getQueue(uid)).length).toBe(12);

        // 2. Slow commit while 3 new mutations arrive mid-flight
        faultByUser.set(uid, {
            delayMs: 25,
            onBeforeCommit: async () => {
                await Promise.all([
                    syncEngine.enqueue(uid, {
                        type: 'upsert_task',
                        entityId: 'midflight_a',
                        payload: makeTask('midflight_a', { updatedAt: 3000 }),
                    }),
                    syncEngine.enqueue(uid, {
                        type: 'upsert_task',
                        entityId: 'midflight_b',
                        payload: makeTask('midflight_b', { updatedAt: 3001 }),
                    }),
                    syncEngine.enqueue(uid, {
                        type: 'upsert_task',
                        entityId: 'midflight_c',
                        payload: makeTask('midflight_c', { updatedAt: 3002 }),
                    }),
                ]);
            },
        });

        const firstFlush = await syncEngine.flushOutbox(fakeDb, uid, user);
        expect(firstFlush.flushed).toBe(12);
        expect(firstFlush.remaining).toBe(3);

        // Flush remaining 3 mid-flight mutations
        faultByUser.delete(uid);
        const secondFlush = await syncEngine.flushOutbox(fakeDb, uid, user);
        expect(secondFlush.flushed).toBe(3);
        expect(secondFlush.remaining).toBe(0);

        // 3. Repeated transient network outages push a task to DLQ, then retryDeadLetters recovers it
        await syncEngine.enqueue(uid, {
            type: 'upsert_task',
            entityId: 'dlq_recovered_task',
            payload: makeTask('dlq_recovered_task', { topic: 'بازیابی‌شده از DLQ', updatedAt: 4000 }),
        });
        // Each failed flush triggers batch commit + single fallback commit (2 failures per attempt × 5 attempts = 10)
        faultByUser.set(uid, { failNextCommits: 12 });

        for (let attempt = 0; attempt < 5; attempt++) {
            await syncEngine.flushOutbox(fakeDb, uid, user);
        }
        expect((await syncEngine.getQueue(uid)).length).toBe(0);
        expect((await syncEngine.getDeadLetters(uid)).map((d) => d.entityId)).toEqual(['dlq_recovered_task']);

        // Network recovers -> user retries DLQ from NotificationBell
        faultByUser.delete(uid);
        const retryRes = await syncEngine.retryDeadLetters(fakeDb, uid, user);
        expect(retryRes.flushed).toBe(1);
        expect(retryRes.remaining).toBe(0);
        expect((await syncEngine.getDeadLetters(uid)).length).toBe(0);

        // 4. Audit Bug #4b check: mid-flight tombstone recorded during syncFullState MUST survive
        await syncEngine.recordTombstone(uid, 'tasks', 'tomb_before_sync');
        faultByUser.set(uid, {
            onBeforeCommit: async () => {
                await syncEngine.recordTombstone(uid, 'tasks', 'tomb_during_sync');
            },
        });

        await syncEngine.syncFullState(
            fakeDb,
            uid,
            makeAccountSnapshot('نگار', {
                tasks: [makeTask('dlq_recovered_task', { updatedAt: 4000 })],
            }) as AppDataV1
        );

        const remainingTombs = await syncEngine.getTombstones(uid);
        expect(remainingTombs.tasks['tomb_before_sync']).toBeUndefined();
        expect(remainingTombs.tasks['tomb_during_sync']).toBeDefined();
    });

    it('User 6 (کیان — Same-Field Conflict + Device-Local Theme Isolation + <= 28 Root Keys): resolves conflicts deterministically while keeping themes local', () => {
        // Laptop (dark + bioTheme: true) vs Phone (light + bioTheme: false) concurrently edit SAME task & dailyCapacityMinutes
        const laptopState = makeAccountSnapshot('کیان', {
            tasks: [
                makeTask('shared_t1', {
                    topic: 'ویرایش لپ‌تاپ',
                    isCompleted: false,
                    updatedAt: 5000,
                    version: 2,
                    clientMutationId: 'mut_laptop',
                }),
            ],
            settings: {
                darkMode: true,
                bioTheme: true,
                viewMode: 'normal',
                showQuotes: true,
                stream: 'riazi',
                notifications: true,
                soundEnabled: true,
                hapticsEnabled: true,
                language: 'fa',
                geminiModel: 'gemini-3.8-flash',
                dayCutoffHour: 5,
                dailyCapacityMinutes: 300,
            },
            fieldUpdatedAt: {
                userName: 1000,
                'settings.dailyCapacityMinutes': 5000,
            },
            lastUpdated: 5000,
        });

        const phoneState = makeAccountSnapshot('کیان', {
            tasks: [
                makeTask('shared_t1', {
                    topic: 'ویرایش جدیدتر گوشی',
                    isCompleted: true,
                    updatedAt: 9000,
                    version: 3,
                    clientMutationId: 'mut_phone',
                }),
            ],
            settings: {
                darkMode: false,
                bioTheme: false,
                viewMode: 'normal',
                showQuotes: true,
                stream: 'riazi',
                notifications: true,
                soundEnabled: true,
                hapticsEnabled: true,
                language: 'fa',
                geminiModel: 'gemini-3.8-flash',
                dayCutoffHour: 5,
                dailyCapacityMinutes: 420,
            },
            fieldUpdatedAt: {
                userName: 1000,
                'settings.dailyCapacityMinutes': 9000,
            },
            lastUpdated: 9000,
        });

        // Laptop has unsynced offline mutations queued in its outbox when Phone's newer cloud state arrives
        const laptopPendingOutbox = [
            {
                id: 'tx_laptop_task',
                clientCommandId: 'cmd_laptop_task',
                type: 'upsert_task' as const,
                entityId: 'shared_t1',
                payload: laptopState.tasks![0],
                timestamp: 5000,
                retryCount: 0,
            },
            {
                id: 'tx_laptop_profile',
                clientCommandId: 'cmd_laptop_profile',
                type: 'save_profile' as const,
                entityId: 'uid_kian',
                payload: { settings: laptopState.settings },
                timestamp: 5000,
                retryCount: 0,
            },
        ];

        // Laptop reconciles against Phone's newer cloud snapshot
        const laptopReconciled = mergeLocalAndCloudStateWithConflicts(
            laptopState,
            phoneState,
            laptopPendingOutbox,
            createEmptyTombstones()
        );
        // Phone reconciles against Laptop's older snapshot
        const phoneReconciled = mergeLocalAndCloudStateWithConflicts(
            phoneState,
            laptopState,
            [],
            createEmptyTombstones()
        );

        // Newer Phone edits win on BOTH devices
        expect(laptopReconciled.state.tasks?.[0].topic).toBe('ویرایش جدیدتر گوشی');
        expect(phoneReconciled.state.tasks?.[0].topic).toBe('ویرایش جدیدتر گوشی');
        expect(laptopReconciled.state.settings?.dailyCapacityMinutes).toBe(420);
        expect(phoneReconciled.state.settings?.dailyCapacityMinutes).toBe(420);

        // Laptop receives structured conflict notifications for BOTH task & setting (while Phone with no conflicting newer remote gets 0)
        expect(laptopReconciled.conflicts.some((c) => c.entityType === 'task' && c.entityId === 'shared_t1')).toBe(true);
        expect(
            laptopReconciled.conflicts.some(
                (c) => c.entityType === 'settings' && c.field === 'settings.dailyCapacityMinutes'
            )
        ).toBe(true);
        expect(phoneReconciled.conflicts).toEqual([]);

        // Device-local theme preferences stay strictly isolated per device!
        expect(laptopReconciled.state.settings?.darkMode).toBe(true);
        expect(laptopReconciled.state.settings?.bioTheme).toBe(true);
        expect(phoneReconciled.state.settings?.darkMode).toBe(false);
        expect(phoneReconciled.state.settings?.bioTheme).toBe(false);

        // Audit Bug #4a check: sanitizeSnapshotForCloud strips subcollection arrays & secrets and stays <= 28 keys
        const cloudPayload = sanitizeSnapshotForCloud({
            ...laptopReconciled.state,
            settings: {
                ...laptopReconciled.state.settings!,
                geminiApiKey: 'AIzaSySECRET_SHOULD_BE_STRIPPED',
            } as AppDataV1['settings'],
        });
        expect(Object.keys(cloudPayload).length).toBeLessThanOrEqual(28);
        expect('tasks' in cloudPayload).toBe(false);
        expect('sessions' in cloudPayload).toBe(false);
        expect('flashcards' in cloudPayload).toBe(false);
        expect('notebookPages' in cloudPayload).toBe(false);
        expect('geminiApiKey' in ((cloudPayload.settings as Record<string, unknown>) || {})).toBe(false);
        expect('darkMode' in ((cloudPayload.settings as Record<string, unknown>) || {})).toBe(false);
        expect('bioTheme' in ((cloudPayload.settings as Record<string, unknown>) || {})).toBe(false);
    });

    it('6-User Concurrent Stress Simulation: runs 6 real users simultaneously with zero cross-tenant bleed and 100% cloud convergence', async () => {
        const users = [
            { uid: 'sim_user_1', name: 'سارا', taskCount: 5, deleteLast: true },
            { uid: 'sim_user_2', name: 'پارسا', taskCount: 4, deleteLast: false },
            { uid: 'sim_user_3', name: 'علی', taskCount: 6, deleteLast: true },
            { uid: 'sim_user_4', name: 'مریم', taskCount: 3, deleteLast: false },
            { uid: 'sim_user_5', name: 'نگار', taskCount: 5, deleteLast: true },
            { uid: 'sim_user_6', name: 'کیان', taskCount: 4, deleteLast: false },
        ];

        // Interleave all 6 users concurrently in parallel
        await Promise.all(
            users.map(async (u, userIdx) => {
                const firebaseUser = authUser(u.uid, u.name);
                const tasks = Array.from({ length: u.taskCount }, (_, idx) =>
                    makeTask(`${u.uid}_task_${idx}`, {
                        topic: `تسک ${idx} برای ${u.name}`,
                        isCompleted: idx % 2 === 0,
                        updatedAt: 2000 + userIdx * 100 + idx,
                        version: 1,
                    })
                );
                const session = makeSession(`${u.uid}_sess_1`, {
                    taskTitle: `مطالعه ${u.name}`,
                    updatedAt: 3000 + userIdx,
                });
                const card = makeFlashcard(`${u.uid}_card_1`, {
                    question: `کارت ${u.name}`,
                    updatedAt: 3100 + userIdx,
                });
                const page = makePage(`${u.uid}_page_1`, {
                    title: `صفحه ${u.name}`,
                });

                // Initial profile + entity writes via outbox
                await syncEngine.enqueueMany(u.uid, [
                    {
                        type: 'save_profile',
                        entityId: u.uid,
                        payload: sanitizeSnapshotForCloud(
                            makeAccountSnapshot(u.name, {
                                xp: 100 * (userIdx + 1),
                                routine: [`1-${userIdx + 1}`],
                                routineState: { [`1-${userIdx + 1}`]: { completed: true, updatedAt: 2500 } },
                            })
                        ),
                    },
                    ...tasks.map((t) => ({ type: 'upsert_task' as const, entityId: t.id, payload: t })),
                    { type: 'upsert_session' as const, entityId: session.id, payload: session },
                    { type: 'upsert_flashcard' as const, entityId: card.id, payload: card },
                    { type: 'upsert_page' as const, entityId: page.id, payload: page },
                ]);

                const flush1 = await syncEngine.flushOutbox(fakeDb, u.uid, firebaseUser);
                expect(flush1.remaining).toBe(0);

                // Toggle first task and optionally delete last task
                const toggled = {
                    ...tasks[0],
                    isCompleted: !tasks[0].isCompleted,
                    updatedAt: 5000 + userIdx,
                    version: 2,
                };
                await syncEngine.enqueue(u.uid, { type: 'upsert_task', entityId: toggled.id, payload: toggled });

                if (u.deleteLast) {
                    const lastId = tasks[tasks.length - 1].id;
                    await syncEngine.recordTombstone(u.uid, 'tasks', lastId);
                    await syncEngine.enqueue(u.uid, { type: 'delete_task', entityId: lastId });
                }

                const flush2 = await syncEngine.flushOutbox(fakeDb, u.uid, firebaseUser);
                expect(flush2.remaining).toBe(0);
            })
        );

        // Verify strict tenant isolation, Firestore root key bounds, and exact convergence for ALL 6 users
        for (const u of users) {
            const rootDoc = virtualFirestore.get(`users/${u.uid}`);
            expect(rootDoc).toBeDefined();
            expect(Object.keys(rootDoc!).length).toBeLessThanOrEqual(28);
            expect('tasks' in rootDoc!).toBe(false);
            expect('sessions' in rootDoc!).toBe(false);
            expect('flashcards' in rootDoc!).toBe(false);
            expect('notebookPages' in rootDoc!).toBe(false);

            const hydrated = await syncEngine.loadFullState(fakeDb, u.uid);
            expect(hydrated).not.toBeNull();
            expect(hydrated!.userName).toBe(u.name);

            const expectedTaskCount = u.deleteLast ? u.taskCount - 1 : u.taskCount;
            expect(hydrated!.tasks?.length).toBe(expectedTaskCount);
            expect(hydrated!.sessions?.length).toBe(1);
            expect(hydrated!.flashcards?.length).toBe(1);
            expect(hydrated!.notebookPages?.length).toBe(1);

            // Every entity MUST belong strictly to this user (zero cross-tenant bleed)
            for (const t of hydrated!.tasks || []) {
                expect(t.id.startsWith(`${u.uid}_`)).toBe(true);
            }
            for (const s of hydrated!.sessions || []) {
                expect(s.id.startsWith(`${u.uid}_`)).toBe(true);
            }
            for (const c of hydrated!.flashcards || []) {
                expect(c.id.startsWith(`${u.uid}_`)).toBe(true);
            }
            for (const p of hydrated!.notebookPages || []) {
                expect(p.id.startsWith(`${u.uid}_`)).toBe(true);
            }
        }
    });
});
