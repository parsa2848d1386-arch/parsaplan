import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import type { ChatSession } from '../../components/AIChat/ChatSidebar';
import type { SubjectTask } from '../../types';

// ============================================================================
// Rules-Enforcing Virtual IndexedDB + Virtual Multi-Tenant Cloud Firestore
// Mirrors production firestore.rules invariants:
//   - isMonotonicVersion on tasks/sessions/flashcards/pages/chats
//   - isValidChatDoc (<= 14 keys, <= 200 messages, no data:/javascript: URLs)
//   - Root profile doc <= 28 keys, no geminiApiKey, no theme keys in settings
//   - study_rooms/{roomId}/members/{uid}: owner create requires cheersReceived==0,
//     owner update cannot mutate cheersReceived (firestore.rules:279),
//     peer cheer update ONLY increments cheersReceived by +1 (firestore.rules:287)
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

const virtualFirestore = new Map<string, Record<string, unknown>>();
let activeCallerUid = 'uid_system';
const ruleViolations: string[] = [];

function deepClone<T>(v: T): T {
    return JSON.parse(JSON.stringify(v));
}

function makeFsError(code: string, message: string): Error & { code: string } {
    const err = new Error(message) as Error & { code: string };
    err.code = code;
    return err;
}

function resolveIncrements(
    existing: Record<string, unknown> | undefined,
    incoming: Record<string, unknown>
): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(incoming)) {
        if (v && typeof v === 'object' && (v as { __op?: string }).__op === 'increment') {
            const delta = Number((v as { delta: number }).delta || 0);
            const prev = existing ? existing[k] : undefined;
            if (typeof prev !== 'number') {
                // Mirrors firestore.rules: resource.data.cheersReceived is number
                throw makeFsError('permission-denied', `Increment target "${k}" is not a number on existing doc`);
            }
            out[k] = prev + delta;
        } else {
            out[k] = deepClone(v);
        }
    }
    return out;
}

function enforceFirestoreRulesOnWrite(
    path: string,
    incomingPatch: Record<string, unknown>,
    opts: { merge?: boolean; isUpdateOnly?: boolean } = {}
): Record<string, unknown> {
    const existing = virtualFirestore.get(path);
    if (opts.isUpdateOnly && !existing) {
        throw makeFsError('not-found', `Document not found at ${path}`);
    }

    const resolvedPatch = resolveIncrements(existing, incomingPatch);
    const nextDoc: Record<string, unknown> =
        existing && (opts.merge || opts.isUpdateOnly)
            ? { ...deepClone(existing), ...resolvedPatch }
            : resolvedPatch;

    const parts = path.split('/');

    // 1. User root profile doc: users/{uid}
    if (parts.length === 2 && parts[0] === 'users') {
        const keyCount = Object.keys(nextDoc).length;
        if (keyCount > 28) {
            const msg = `Root doc ${path} exceeds 28 keys (${keyCount})`;
            ruleViolations.push(msg);
            throw makeFsError('permission-denied', msg);
        }
        const settings = nextDoc.settings as Record<string, unknown> | undefined;
        if (settings) {
            if ('geminiApiKey' in settings) {
                const msg = `Root doc ${path} leaked geminiApiKey`;
                ruleViolations.push(msg);
                throw makeFsError('permission-denied', msg);
            }
            for (const themeKey of ['darkMode', 'bioTheme', 'themePreference', 'themePalette']) {
                if (themeKey in settings) {
                    const msg = `Root doc ${path} leaked device-local theme key "${themeKey}"`;
                    ruleViolations.push(msg);
                    throw makeFsError('permission-denied', msg);
                }
            }
        }
    }

    // 2. User subcollections: users/{uid}/{tasks|sessions|flashcards|pages|chats}/{docId}
    if (parts.length === 4 && parts[0] === 'users') {
        const subcol = parts[2];
        if (['tasks', 'sessions', 'flashcards', 'pages', 'chats'].includes(subcol)) {
            if (existing && typeof existing.version === 'number') {
                const nextVer = Number(nextDoc.version ?? 0);
                if (nextVer < existing.version) {
                    const msg = `Monotonic version violation at ${path}: ${nextVer} < ${existing.version}`;
                    ruleViolations.push(msg);
                    throw makeFsError('permission-denied', msg);
                }
            }
        }
        if (subcol === 'chats') {
            if (Object.keys(nextDoc).length > 14) {
                const msg = `Chat doc ${path} exceeds 14 keys`;
                ruleViolations.push(msg);
                throw makeFsError('permission-denied', msg);
            }
            const msgs = Array.isArray(nextDoc.messages) ? nextDoc.messages : [];
            if (msgs.length > 200) {
                const msg = `Chat doc ${path} exceeds 200 messages`;
                ruleViolations.push(msg);
                throw makeFsError('permission-denied', msg);
            }
            for (const m of msgs as Array<{ attachments?: Array<{ url?: string }> }>) {
                for (const att of m.attachments || []) {
                    const u = String(att?.url || '').trim().toLowerCase();
                    if (u.startsWith('data:') || u.startsWith('javascript:')) {
                        const msg = `Chat doc ${path} leaked unsafe attachment URL`;
                        ruleViolations.push(msg);
                        throw makeFsError('permission-denied', msg);
                    }
                }
            }
        }
    }

    // 3. Live study room members: study_rooms/{roomId}/members/{memberUid}
    if (parts.length === 4 && parts[0] === 'study_rooms' && parts[2] === 'members') {
        const memberUid = parts[3];
        if (!existing) {
            if (activeCallerUid !== memberUid) {
                throw makeFsError('permission-denied', 'Only owner can create own member presence');
            }
            if (typeof nextDoc.cheersReceived !== 'number' || nextDoc.cheersReceived !== 0) {
                const msg = `Member create at ${path} missing cheersReceived === 0`;
                ruleViolations.push(msg);
                throw makeFsError('permission-denied', msg);
            }
        } else if (activeCallerUid === memberUid) {
            // Mirrors firestore.rules:279: owner update MUST NOT alter cheersReceived
            if (nextDoc.cheersReceived !== existing.cheersReceived) {
                const msg = `Owner update at ${path} mutated cheersReceived (${String(existing.cheersReceived)} -> ${String(nextDoc.cheersReceived)})`;
                ruleViolations.push(msg);
                throw makeFsError('permission-denied', msg);
            }
        } else {
            // Mirrors firestore.rules:285-290: peer cheer ONLY updates cheersReceived (+1) and lastCheerAt
            const touchedKeys = Object.keys(resolvedPatch).filter(
                (k) => k !== 'cheersReceived' && k !== 'lastCheerAt'
            );
            if (touchedKeys.length > 0 || !('cheersReceived' in resolvedPatch)) {
                const msg = `Peer update at ${path} touched disallowed fields: ${Object.keys(resolvedPatch).join(',')}`;
                ruleViolations.push(msg);
                throw makeFsError('permission-denied', msg);
            }
            if (
                typeof existing.cheersReceived !== 'number' ||
                nextDoc.cheersReceived !== existing.cheersReceived + 1
            ) {
                const msg = `Peer cheer at ${path} invalid increment`;
                ruleViolations.push(msg);
                throw makeFsError('permission-denied', msg);
            }
        }
    }

    return nextDoc;
}

function getCollectionDocs(colPath: string) {
    const prefix = `${colPath}/`;
    const matched: Array<{ id: string; data: () => Record<string, unknown> }> = [];
    for (const [key, val] of virtualFirestore.entries()) {
        if (key.startsWith(prefix)) {
            const rest = key.slice(prefix.length);
            if (!rest.includes('/')) {
                const copy = deepClone(val);
                matched.push({ id: rest, data: () => copy });
            }
        }
    }
    return matched;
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
    orderBy: vi.fn((f: string) => ({ __type: 'orderBy', f })),
    where: vi.fn((f: string, op: string, v: unknown) => ({ __type: 'where', f, op, v })),
    query: vi.fn((col: { path: string }, ...rest: Array<{ __type?: string; n?: number }>) => ({
        __type: 'query',
        path: col.path,
        limit: rest.find((r) => r?.__type === 'limit')?.n,
    })),
    increment: vi.fn((delta: number) => ({ __op: 'increment', delta })),
    setDoc: vi.fn(async (ref: { path: string }, data: Record<string, unknown>, opts?: { merge?: boolean }) => {
        const next = enforceFirestoreRulesOnWrite(ref.path, data, { merge: opts?.merge });
        virtualFirestore.set(ref.path, next);
    }),
    updateDoc: vi.fn(async (ref: { path: string }, data: Record<string, unknown>) => {
        const next = enforceFirestoreRulesOnWrite(ref.path, data, { isUpdateOnly: true });
        virtualFirestore.set(ref.path, next);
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
        const docs = getCollectionDocs(target.path);
        const sliced = target.limit ? docs.slice(0, target.limit) : docs;
        return {
            docs: sliced,
            forEach: (cb: (d: { id: string; data: () => Record<string, unknown> }) => void) => sliced.forEach(cb),
            size: sliced.length,
            empty: sliced.length === 0,
        };
    }),
    deleteDoc: vi.fn(async (ref: { path: string }) => {
        virtualFirestore.delete(ref.path);
    }),
    addDoc: vi.fn(async (col: { path: string }, data: Record<string, unknown>) => {
        const id = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        virtualFirestore.set(`${col.path}/${id}`, deepClone(data));
        return { id };
    }),
    onSnapshot: vi.fn(() => () => {}),
    writeBatch: vi.fn(() => {
        const ops: Array<() => void> = [];
        return {
            set: (ref: { path: string }, data: Record<string, unknown>, opts?: { merge?: boolean }) => {
                ops.push(() => {
                    const next = enforceFirestoreRulesOnWrite(ref.path, data, { merge: opts?.merge });
                    virtualFirestore.set(ref.path, next);
                });
            },
            delete: (ref: { path: string }) => {
                ops.push(() => {
                    virtualFirestore.delete(ref.path);
                });
            },
            commit: async () => {
                for (const op of ops) op();
            },
        };
    }),
}));

// Import real production modules AFTER mocks are installed
import {
    clearLocalChats,
    fetchCloudChats,
    hydrateAndSyncChats,
    loadLocalChats,
    mergeChatSessions,
    persistChatUpsert,
    sanitizeChatSessionForCloud,
    saveLocalChats,
} from '../../services/chatSyncService';
import {
    createEmptyTombstones,
    mergeLocalAndCloudStateWithConflicts,
    sanitizeSnapshotForCloud,
    syncEngine,
} from '../../services/syncEngine';
import { buildPendingGuestMerge, mergeGuestIntoAccountState } from '../../utils/guestMerge';
import { liveRoomService } from '../../services/liveRoomService';
import { StorageManager, AppDataV1 } from '../../utils/StorageManager';
import {
    beginSessionTeardown,
    endSessionTeardown,
    getActiveRoomStorageKey,
    purgeAccountLocalData,
    resetSessionIsolationForTests,
} from '../../utils/sessionIsolation';
const THEME_STORAGE_KEY = 'parsaplan_theme_preference';
const THEME_PALETTE_STORAGE_KEY = 'parsaplan_theme_palette';

const mockDb = {} as Firestore;

function makeVerifiedUser(uid: string, displayName: string): User {
    return {
        uid,
        displayName,
        isAnonymous: false,
        email: `${uid}@parsaplan.test`,
    } as unknown as User;
}

function makeChat(id: string, title: string, msgs: Array<{ id: string; role: 'user' | 'model'; text: string; ts: number }>, version = 1): ChatSession {
    const lastTs = msgs[msgs.length - 1]?.ts ?? 1000;
    return {
        id,
        title,
        timestamp: lastTs,
        createdAt: msgs[0]?.ts ?? 1000,
        updatedAt: lastTs,
        version,
        messages: msgs.map((m) => ({
            id: m.id,
            sender: m.role === 'user' ? ('user' as const) : ('ai' as const),
            text: m.text,
            timestamp: new Date(m.ts),
        })),
    };
}

function makeTask(id: string, topic: string, updatedAt = 1000, version = 1): SubjectTask {
    return {
        id,
        dayId: 1,
        date: '2026-12-01',
        subject: 'ریاضیات',
        topic,
        details: '',
        studyType: 'study',
        isCompleted: false,
        updatedAt,
        version,
    };
}

describe('Phase 7.5 Final Audit — 6-User Concurrent Production Simulation (M4.5–M7)', () => {
    beforeEach(() => {
        virtualIdb.clear();
        virtualFirestore.clear();
        ruleViolations.length = 0;
        activeCallerUid = 'uid_system';
        localStorage.clear();
        resetSessionIsolationForTests();
        liveRoomService.clearSessionState();
    });

    it('simulates 6 real users concurrently exercising AI chat sync, guest merge, live study rooms, full reset, settings convergence, and account isolation with 0 rule violations', async () => {
        // ====================================================================
        // USER 1 (سارا): Dual-device concurrent offline AI chat replies
        //                + syncFullState chat outbox/tombstone preservation
        // ====================================================================
        const runUser1Sara = async () => {
            const uid = 'uid_sara';
            const user = makeVerifiedUser(uid, 'سارا');

            // Laptop already pushed v2 of chat_sara_math to Firestore while Phone was offline
            const laptopChatV2 = makeChat(
                'chat_sara_math',
                'رفع اشکال مشتق',
                [
                    { id: 'm1', role: 'user', text: 'مشتق سینوس چیه؟', ts: 1000 },
                    { id: 'm2_laptop', role: 'model', text: 'کسینوس ایکس است.', ts: 2000 },
                ],
                2
            );
            virtualFirestore.set(
                `users/${uid}/chats/chat_sara_math`,
                sanitizeChatSessionForCloud(laptopChatV2) as unknown as Record<string, unknown>
            );

            // Phone was offline and appended its own message m2_phone (also at v2!)
            const phoneChatV2 = makeChat(
                'chat_sara_math',
                'رفع اشکال مشتق',
                [
                    { id: 'm1', role: 'user', text: 'مشتق سینوس چیه؟', ts: 1000 },
                    { id: 'm2_phone', role: 'user', text: 'مثال کاربردی هم بزن', ts: 2500 },
                ],
                2
            );
            await saveLocalChats(uid, [phoneChatV2]);
            await syncEngine.enqueue(uid, {
                type: 'upsert_chat',
                entityId: 'chat_sara_math',
                payload: sanitizeChatSessionForCloud(phoneChatV2),
            });

            // Phone reconnects -> hydrateAndSyncChats MUST pull BEFORE flushing,
            // merge BOTH replies, and monotonically bump version to v3 so firestore.rules:170 passes!
            const converged = await hydrateAndSyncChats(mockDb, uid, user);
            const mergedMath = converged.find((c) => c.id === 'chat_sara_math');
            expect(mergedMath).toBeDefined();
            expect(mergedMath!.messages.map((m) => m.id)).toEqual(['m1', 'm2_laptop', 'm2_phone']);
            expect(mergedMath!.version).toBe(3);

            // Cloud Firestore MUST now hold v3 with ALL 3 messages!
            const cloudAfter = await fetchCloudChats(mockDb, uid);
            expect(cloudAfter).toHaveLength(1);
            expect(cloudAfter[0].version).toBe(3);
            expect(cloudAfter[0].messages.map((m) => m.id)).toEqual(['m1', 'm2_laptop', 'm2_phone']);

            // Now test Bug #4 fix: queue a brand-new offline chat + tombstone an old cloud chat,
            // then run manual syncFullState -> MUST NOT drop queued upsert_chat AND MUST delete tombstoned cloud chat!
            const staleChat = makeChat('chat_sara_deleted', 'حذف شده', [{ id: 'x1', role: 'user', text: 'قدیمی', ts: 500 }], 1);
            virtualFirestore.set(
                `users/${uid}/chats/chat_sara_deleted`,
                sanitizeChatSessionForCloud(staleChat) as unknown as Record<string, unknown>
            );
            await syncEngine.recordTombstone(uid, 'chats', 'chat_sara_deleted');

            const pendingOfflineChat = makeChat(
                'chat_sara_physics',
                'دینامیک',
                [{ id: 'p1', role: 'user', text: 'قانون دوم نیوتن', ts: 3000 }],
                1
            );
            await syncEngine.enqueue(uid, {
                type: 'upsert_chat',
                entityId: 'chat_sara_physics',
                payload: sanitizeChatSessionForCloud(pendingOfflineChat),
            });

            const fullSyncOps = await syncEngine.syncFullState(mockDb, uid, {
                userName: 'سارا',
                tasks: [makeTask('t_sara_1', 'تست مشتق', 3000, 1)],
                sessions: [],
                flashcards: [],
                notebookPages: [],
            });
            expect(fullSyncOps).toBeGreaterThan(0);

            // Tombstoned cloud chat MUST be deleted by syncFullState!
            expect(virtualFirestore.has(`users/${uid}/chats/chat_sara_deleted`)).toBe(false);

            // Queued upsert_chat MUST still remain in outbox (NOT silently pruned!) and flush cleanly!
            const remainingOutbox = await syncEngine.getQueue(uid);
            expect(remainingOutbox.some((tx) => tx.type === 'upsert_chat' && tx.entityId === 'chat_sara_physics')).toBe(true);
            await syncEngine.flushOutbox(mockDb, uid, user);
            expect(virtualFirestore.has(`users/${uid}/chats/chat_sara_physics`)).toBe(true);
        };

        // ====================================================================
        // USER 2 (امیر): Guest offline AI chat + display name + settings -> Google Login Merge
        // ====================================================================
        const runUser2Amir = async () => {
            const uid = 'uid_amir';
            const user = makeVerifiedUser(uid, 'Amir Google');

            const guestData: Partial<AppDataV1> = {
                userName: 'امیرحسین',
                tasks: [makeTask('t_guest_1', 'مرور شیمی آلی', 4000, 1)],
                settings: {
                    darkMode: true, // Device-local theme: must NOT leak into cloud settings
                    soundEnabled: false,
                    notifications: false,
                    stream: 'tajrobi',
                    viewMode: 'compact',
                    showQuotes: false,
                    language: 'fa',
                    geminiModel: 'gemini-3.8-flash',
                },
                fieldUpdatedAt: {
                    userName: 4000,
                    'settings.soundEnabled': 4000,
                    'settings.notifications': 4000,
                },
                lastUpdated: 4000,
            };
            const guestChat = makeChat(
                'chat_guest_amir',
                'برنامه جمع‌بندی',
                [{ id: 'g1', role: 'user', text: 'چطور شیمی بخونم؟', ts: 4100 }],
                1
            );
            await StorageManager.save(guestData as AppDataV1, 'parsaplan_local_user');
            await saveLocalChats('parsaplan_local_user', [guestChat]);
            await syncEngine.recordGuestMutation({
                type: 'save_profile',
                entityId: 'userName',
                payload: { userName: 'امیرحسین', updatedAt: 4000 },
            });

            // Detection: MUST surface GuestMergeModal with chatsCount === 1
            const [loadedGuestData, loadedGuestMutations, loadedGuestChats] = await Promise.all([
                StorageManager.load('parsaplan_local_user'),
                syncEngine.getGuestMutations(),
                loadLocalChats('parsaplan_local_user'),
            ]);
            const pending = buildPendingGuestMerge(
                uid,
                loadedGuestData,
                loadedGuestMutations,
                { userName: 'Amir Cloud', tasks: [] },
                user.displayName,
                loadedGuestChats
            );
            expect(pending).not.toBeNull();
            expect(pending!.summary.guestUserName).toBe('امیرحسین');
            expect(pending!.summary.chatsCount).toBe(1);
            expect(pending!.summary.tasksCount).toBe(1);
            expect(pending!.guestChats).toHaveLength(1);

            // Confirm Merge (mirrors StoreContext.resolveGuestMerge('merge'))
            const { mergedState, upsertsToEnqueue } = mergeGuestIntoAccountState(
                uid,
                pending!.guestData,
                pending!.guestMutations,
                { userName: 'Amir Cloud', tasks: [], fieldUpdatedAt: { userName: 1000 } }
            );
            expect(mergedState.userName).toBe('امیرحسین');
            expect(mergedState.settings?.soundEnabled).toBe(false);
            expect(mergedState.settings?.notifications).toBe(false);

            const mergedChats = mergeChatSessions(pending!.guestChats || [], [], [], createEmptyTombstones());
            await saveLocalChats(uid, mergedChats);
            const allUpserts = [
                ...upsertsToEnqueue,
                ...mergedChats.map((c) => ({
                    type: 'upsert_chat' as const,
                    entityId: c.id,
                    payload: sanitizeChatSessionForCloud(c),
                })),
            ];
            await syncEngine.enqueueMany(uid, allUpserts);
            const flushRes = await syncEngine.flushOutbox(mockDb, uid, user);
            expect(flushRes.remaining).toBe(0);
            expect(flushRes.permissionDenied).toBeFalsy();

            // Verify cloud received guest chat + guest task + custom name (WITHOUT leaking darkMode)
            expect(virtualFirestore.has(`users/${uid}/chats/chat_guest_amir`)).toBe(true);
            expect(virtualFirestore.has(`users/${uid}/tasks/t_guest_1`)).toBe(true);
            expect(virtualFirestore.get(`users/${uid}`)?.userName).toBe('امیرحسین');

            // Wipe guest scope -> re-running buildPendingGuestMerge MUST return null (zero modal loop!)
            await StorageManager.clearAll('parsaplan_local_user');
            await clearLocalChats('parsaplan_local_user');
            await syncEngine.clearGuestMutations();

            const afterCleanup = buildPendingGuestMerge(
                uid,
                await StorageManager.load('parsaplan_local_user'),
                await syncEngine.getGuestMutations(),
                mergedState,
                user.displayName,
                await loadLocalChats('parsaplan_local_user')
            );
            expect(afterCleanup).toBeNull();
        };

        // ====================================================================
        // USER 3 (مینا و رضا): Live Study Room peer cheers, heartbeats & Focus status
        // ====================================================================
        const runUser3MinaAndReza = async () => {
            const roomCode = 'ROOM99';
            const minaUid = 'uid_mina';
            const rezaUid = 'uid_reza';

            // 1. FocusContext triggers updateMemberStatus BEFORE Mina has joined room:
            //    MUST NOT create a broken partial member doc missing cheersReceived!
            activeCallerUid = minaUid;
            await liveRoomService.updateMemberStatus(
                mockDb,
                roomCode,
                minaUid,
                'STUDYING',
                'فیزیک',
                'موج',
                120
            );
            expect(virtualFirestore.has(`study_rooms/${roomCode}/members/${minaUid}`)).toBe(false);

            // 2. Mina & Reza join room via upsertMemberPresence -> creates member docs with cheersReceived: 0
            await liveRoomService.upsertMemberPresence(mockDb, roomCode, {
                uid: minaUid,
                displayName: 'مینا',
                avatar: '🎓',
                status: 'STUDYING',
                activeSubject: 'فیزیک',
                activeTopic: 'نوسان',
                elapsedSeconds: 60,
                dailyStudySeconds: 3600,
                lastPing: Date.now(),
            });
            expect(virtualFirestore.get(`study_rooms/${roomCode}/members/${minaUid}`)?.cheersReceived).toBe(0);

            activeCallerUid = rezaUid;
            await liveRoomService.upsertMemberPresence(mockDb, roomCode, {
                uid: rezaUid,
                displayName: 'رضا',
                avatar: '🚀',
                status: 'STUDYING',
                activeSubject: 'ریاضی',
                activeTopic: 'حد',
                elapsedSeconds: 30,
                dailyStudySeconds: 1800,
                lastPing: Date.now(),
            });

            // 3. Reza cheers Mina 3 times spaced 1.5s apart -> cheersReceived increments strictly +1 each time
            let cheerClock = Date.now() + 5000;
            const cheerNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => {
                cheerClock += 1500;
                return cheerClock;
            });
            try {
                for (let i = 1; i <= 3; i++) {
                    const cheerRes = await liveRoomService.sendCheer(mockDb, roomCode, minaUid);
                    expect(cheerRes.throttled).toBe(false);
                    expect(virtualFirestore.get(`study_rooms/${roomCode}/members/${minaUid}`)?.cheersReceived).toBe(i);
                }
            } finally {
                cheerNowSpy.mockRestore();
            }

            // 4. Mina sends 45s heartbeat, changes status to RESTING, AND rejoins via upsertMemberPresence:
            //    ALL MUST succeed under firestore.rules:279 AND preserve cheersReceived === 3!
            activeCallerUid = minaUid;
            await liveRoomService.heartbeatMemberPresence(mockDb, roomCode, {
                uid: minaUid,
                displayName: 'مینا',
                avatar: '🎓',
                status: 'STUDYING',
                activeSubject: 'فیزیک',
                activeTopic: 'نوسان',
                elapsedSeconds: 105,
                dailyStudySeconds: 3645,
                lastPing: Date.now(),
            });

            await liveRoomService.updateMemberStatus(mockDb, roomCode, minaUid, 'RESTING', 'فیزیک', 'استراحت', 0);

            await liveRoomService.upsertMemberPresence(mockDb, roomCode, {
                uid: minaUid,
                displayName: 'مینا',
                avatar: '🎓',
                status: 'STUDYING',
                activeSubject: 'زیست',
                activeTopic: 'ژنتیک',
                elapsedSeconds: 0,
                dailyStudySeconds: 3645,
                lastPing: Date.now(),
            });
            expect(virtualFirestore.get(`study_rooms/${roomCode}/members/${minaUid}`)?.cheersReceived).toBe(3);
            expect(virtualFirestore.get(`study_rooms/${roomCode}/members/${minaUid}`)?.activeSubject).toBe('زیست');
        };

        // ====================================================================
        // USER 4 (کیان): Full Reset cloud AI chat + task deletion & device-local theme survival
        // ====================================================================
        const runUser4Kian = async () => {
            const uid = 'uid_kian';
            const user = makeVerifiedUser(uid, 'کیان');

            // Set device-local theme preferences (MUST survive full reset!)
            localStorage.setItem(THEME_STORAGE_KEY, 'dark');
            localStorage.setItem(THEME_PALETTE_STORAGE_KEY, 'forest');

            // Seed cloud tasks & cloud AI chats for Kian
            const kianTask = makeTask('t_kian_1', 'ادبیات', 5000, 1);
            const kianChat = makeChat('chat_kian_1', 'تحلیل آزمون', [{ id: 'k1', role: 'user', text: 'تراز ۶۵۰۰', ts: 5000 }], 1);
            await saveLocalChats(uid, [kianChat]);
            await persistChatUpsert(mockDb, uid, user, kianChat);
            await syncEngine.enqueue(uid, { type: 'upsert_task', entityId: kianTask.id, payload: kianTask });
            await syncEngine.flushOutbox(mockDb, uid, user);

            expect(virtualFirestore.has(`users/${uid}/tasks/t_kian_1`)).toBe(true);
            expect(virtualFirestore.has(`users/${uid}/chats/chat_kian_1`)).toBe(true);

            // Execute full reset convergence (mirrors StoreContext.resetProgress)
            const [localChats, cloudChats] = await Promise.all([
                loadLocalChats(uid),
                fetchCloudChats(mockDb, uid),
            ]);
            const activeChatIds = Array.from(new Set([...localChats, ...cloudChats].map((c) => c.id)));
            await Promise.all([
                syncEngine.recordTombstonesBatch(uid, 'tasks', ['t_kian_1']),
                syncEngine.recordTombstonesBatch(uid, 'chats', activeChatIds),
            ]);
            await syncEngine.enqueueMany(uid, [
                { type: 'delete_task', entityId: 't_kian_1' },
                ...activeChatIds.map((id) => ({ type: 'delete_chat' as const, entityId: id })),
                {
                    type: 'save_profile',
                    entityId: uid,
                    payload: { userName: 'کیان', xp: 0, routine: [], subcollectionsMigrated: true, lastUpdated: Date.now() },
                },
            ]);
            await syncEngine.flushOutbox(mockDb, uid, user);
            await purgeAccountLocalData(uid);

            // Zero tasks & zero AI chats remain in Firestore OR local cache
            expect(virtualFirestore.has(`users/${uid}/tasks/t_kian_1`)).toBe(false);
            expect(virtualFirestore.has(`users/${uid}/chats/chat_kian_1`)).toBe(false);
            expect(await loadLocalChats(uid)).toEqual([]);

            // Device-local theme preferences MUST remain completely intact!
            expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
            expect(localStorage.getItem(THEME_PALETTE_STORAGE_KEY)).toBe('forest');
        };

        // ====================================================================
        // USER 5 (نگار): Multi-device functional settings convergence vs theme isolation
        // ====================================================================
        const runUser5Negar = async () => {
            const phoneLocal: Partial<AppDataV1> = {
                userName: 'نگار',
                settings: {
                    darkMode: false,
                    bioTheme: false,
                    viewMode: 'normal',
                    showQuotes: true,
                    notifications: false,
                    soundEnabled: false,
                    hapticsEnabled: false,
                    strictLockEnabled: true,
                    pomodoroWorkMinutes: 25,
                    stream: 'riazi',
                    language: 'fa',
                    geminiModel: 'gemini-3.8-flash',
                },
                fieldUpdatedAt: {
                    'settings.notifications': 2500,
                    'settings.soundEnabled': 2500,
                    'settings.hapticsEnabled': 2500,
                    'settings.strictLockEnabled': 2500,
                    'settings.pomodoroWorkMinutes': 1000,
                },
                lastUpdated: 2500,
            };

            const laptopCloud: Partial<AppDataV1> = {
                userName: 'نگار',
                settings: {
                    darkMode: true,
                    bioTheme: true,
                    viewMode: 'normal',
                    showQuotes: true,
                    notifications: true,
                    soundEnabled: true,
                    hapticsEnabled: true,
                    strictLockEnabled: false,
                    pomodoroWorkMinutes: 50,
                    stream: 'riazi',
                    language: 'fa',
                    geminiModel: 'gemini-3.8-flash',
                },
                fieldUpdatedAt: {
                    'settings.notifications': 1500,
                    'settings.soundEnabled': 1500,
                    'settings.hapticsEnabled': 1500,
                    'settings.strictLockEnabled': 1500,
                    'settings.pomodoroWorkMinutes': 2600,
                },
                lastUpdated: 2600,
            };

            const { state: converged } = mergeLocalAndCloudStateWithConflicts(
                phoneLocal,
                laptopCloud,
                [],
                createEmptyTombstones()
            );

            // Functional settings converge field-by-field to newest edit on each device!
            expect(converged.settings?.notifications).toBe(false);
            expect(converged.settings?.soundEnabled).toBe(false);
            expect(converged.settings?.hapticsEnabled).toBe(false);
            expect(converged.settings?.strictLockEnabled).toBe(true);
            expect(converged.settings?.pomodoroWorkMinutes).toBe(50);

            // Phone's local visual theme MUST NOT be overwritten by Laptop's dark theme
            expect(converged.settings?.darkMode).toBe(false);
            expect(converged.settings?.bioTheme).toBe(false);

            // Cloud payload sanitization MUST strip all theme keys & secrets
            const sanitized = sanitizeSnapshotForCloud({
                ...converged,
                settings: {
                    ...converged.settings,
                    geminiApiKey: 'AIzaSyFakeSecretNeverUpload',
                } as unknown as AppDataV1['settings'],
            });
            const cloudSettings = sanitized.settings as Record<string, unknown>;
            expect(cloudSettings.darkMode).toBeUndefined();
            expect(cloudSettings.bioTheme).toBeUndefined();
            expect(cloudSettings.geminiApiKey).toBeUndefined();
            expect(cloudSettings.strictLockEnabled).toBe(true);
            expect(cloudSettings.pomodoroWorkMinutes).toBe(50);
        };

        // ====================================================================
        // USER 6 (آرش -> الهام): Shared-browser atomic logout & strict account isolation
        // ====================================================================
        const runUser6ArashToElham = async () => {
            const arashUid = 'uid_arash';
            const elhamUid = 'uid_elham';
            const arashUser = makeVerifiedUser(arashUid, 'آرش');
            const elhamUser = makeVerifiedUser(elhamUid, 'الهام');

            // Arash populates local storage, chats, active room, and cloud data
            const arashChat = makeChat('chat_arash_secret', 'محرمانه آرش', [{ id: 'a1', role: 'user', text: 'برنامه خصوصی آرش', ts: 6000 }], 1);
            await StorageManager.save({ userName: 'آرش', tasks: [makeTask('t_arash_1', 'تسک خصوصی آرش', 6000, 1)] } as AppDataV1, arashUid);
            await saveLocalChats(arashUid, [arashChat]);
            await persistChatUpsert(mockDb, arashUid, arashUser, arashChat);
            localStorage.setItem(getActiveRoomStorageKey(arashUid), 'ARASH7');
            localStorage.setItem(`parsaplan_last_proactive_check_${arashUid}`, '2026-12-01');

            // Arash logs out atomically
            beginSessionTeardown(arashUid);
            await purgeAccountLocalData(arashUid);
            endSessionTeardown();

            // Verify Arash's local footprint is 100% purged
            expect(await StorageManager.load(arashUid)).toBeNull();
            expect(await loadLocalChats(arashUid)).toEqual([]);
            expect(await syncEngine.getQueue(arashUid)).toEqual([]);
            expect(localStorage.getItem(getActiveRoomStorageKey(arashUid))).toBeNull();
            expect(localStorage.getItem(`parsaplan_last_proactive_check_${arashUid}`)).toBeNull();

            // Elham logs into the exact same browser
            const elhamChats = await hydrateAndSyncChats(mockDb, elhamUid, elhamUser);
            expect(elhamChats).toEqual([]);
            expect(await StorageManager.load(elhamUid)).toBeNull();
            expect(localStorage.getItem(getActiveRoomStorageKey(elhamUid))).toBeNull();

            // Arash's cloud data remains safely stored ONLY under uid_arash (isolated from uid_elham)
            expect(virtualFirestore.has(`users/${arashUid}/chats/chat_arash_secret`)).toBe(true);
            expect(virtualFirestore.has(`users/${elhamUid}/chats/chat_arash_secret`)).toBe(false);
        };

        // Run independent users concurrently (Note: User 3 mutates activeCallerUid for peer rule checks,
        // while Users 1, 2, 4, 5, 6 exercise concurrent Firestore/IDB/Storage operations)
        await Promise.all([
            runUser1Sara(),
            runUser2Amir(),
            runUser4Kian(),
            runUser5Negar(),
            runUser6ArashToElham(),
        ]);
        // Run User 3 (multi-peer live study room with strict caller identity switching)
        await runUser3MinaAndReza();

        // Final invariant: ZERO Firestore rule violations across the entire 6-user simulation!
        expect(ruleViolations).toEqual([]);
    });
});
