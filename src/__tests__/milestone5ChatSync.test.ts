import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';
import type { ChatSession } from '../../components/AIChat/ChatSidebar';

// ============================================================================
// Stateful Virtual IndexedDB + Virtual Cloud Firestore (with live onSnapshot!)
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
type SnapshotListener = (snap: {
    metadata: { hasPendingWrites: boolean };
    forEach: (cb: (d: { id: string; data: () => Record<string, unknown> }) => void) => void;
    docChanges: () => Array<{ type: 'added' | 'modified' | 'removed'; doc: { id: string } }>;
}) => void;
const snapshotListeners = new Map<string, Set<SnapshotListener>>();

function deepClone<T>(v: T): T {
    return JSON.parse(JSON.stringify(v));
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

function emitCollectionSnapshot(colPath: string, removedIds: string[] = []) {
    const listeners = snapshotListeners.get(colPath);
    if (!listeners || listeners.size === 0) return;
    const docs = getCollectionDocs(colPath);
    const changes: Array<{ type: 'added' | 'modified' | 'removed'; doc: { id: string } }> = [
        ...docs.map((d) => ({ type: 'modified' as const, doc: { id: d.id } })),
        ...removedIds.map((id) => ({ type: 'removed' as const, doc: { id } })),
    ];
    for (const cb of listeners) {
        cb({
            metadata: { hasPendingWrites: false },
            forEach: (fn) => docs.forEach(fn),
            docChanges: () => changes,
        });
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
        const cloned = deepClone(data);
        if (opts?.merge && virtualFirestore.has(ref.path)) {
            virtualFirestore.set(ref.path, { ...virtualFirestore.get(ref.path)!, ...cloned });
        } else {
            virtualFirestore.set(ref.path, cloned);
        }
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
        const bounded = typeof target.limit === 'number' ? docs.slice(0, target.limit) : docs;
        return {
            docs: bounded,
            forEach: (cb: (d: { id: string; data: () => Record<string, unknown> }) => void) => bounded.forEach(cb),
        };
    }),
    onSnapshot: vi.fn((target: { path: string }, cb: SnapshotListener) => {
        let set = snapshotListeners.get(target.path);
        if (!set) {
            set = new Set();
            snapshotListeners.set(target.path, set);
        }
        set.add(cb);
        return () => {
            set?.delete(cb);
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
                const touchedCols = new Map<string, string[]>();
                for (const op of ops) {
                    const parts = op.path.split('/');
                    const parentCol = parts.length >= 3 ? parts.slice(0, -1).join('/') : null;
                    const docId = parts[parts.length - 1];
                    if (op.kind === 'set') {
                        if (op.opts?.merge && virtualFirestore.has(op.path)) {
                            virtualFirestore.set(op.path, { ...virtualFirestore.get(op.path)!, ...op.data });
                        } else {
                            virtualFirestore.set(op.path, op.data);
                        }
                        if (parentCol && !touchedCols.has(parentCol)) touchedCols.set(parentCol, []);
                    } else {
                        virtualFirestore.delete(op.path);
                        if (parentCol) {
                            const list = touchedCols.get(parentCol) || [];
                            list.push(docId);
                            touchedCols.set(parentCol, list);
                        }
                    }
                }
                for (const [colPath, removedIds] of touchedCols.entries()) {
                    emitCollectionSnapshot(colPath, removedIds);
                }
            },
        };
    }),
}));

vi.mock('../../services/pwaManager', () => ({
    purgeUserRuntimeCaches: vi.fn(async () => {}),
}));

import {
    hydrateAndSyncChats,
    injectProactiveChatMessage,
    loadLocalChats,
    mergeChatSessions,
    persistChatDelete,
    persistChatUpsert,
    sanitizeChatSessionForCloud,
    saveLocalChats,
    stampChatMutation,
    subscribeToCloudChats,
} from '../../services/chatSyncService';
import { syncEngine } from '../../services/syncEngine';
import {
    beginSessionTeardown,
    endSessionTeardown,
    purgeAccountLocalData,
    resetSessionIsolationForTests,
} from '../../utils/sessionIsolation';

const fakeDb = {} as Firestore;
const userA = { uid: 'uid_chat_a', isAnonymous: false, displayName: 'سارا' };
const userB = { uid: 'uid_chat_b', isAnonymous: false, displayName: 'علی' };

function makeChat(id: string, title: string, messages: ChatSession['messages'], overrides: Partial<ChatSession> = {}): ChatSession {
    const now = overrides.updatedAt ?? overrides.timestamp ?? 10_000;
    return {
        id,
        title,
        messages,
        timestamp: now,
        createdAt: now,
        updatedAt: now,
        version: 1,
        messageCount: messages.length,
        ...overrides,
    };
}

describe('Milestone 5 — Cloud AI Chat Persistence & Cross-Device Sync (Probe 3)', () => {
    beforeEach(() => {
        virtualIdb.clear();
        virtualFirestore.clear();
        snapshotListeners.clear();
        localStorage.clear();
        resetSessionIsolationForTests();
        vi.clearAllMocks();
    });

    it('1. Probe 3 Core: chat messages created on Device A persist to Firestore and hydrate seamlessly on Device B', async () => {
        // Device A sends user prompt + AI reply and persists via outbox
        const sessionOnA = stampChatMutation(
            makeChat('chat_physics_1', 'برنامه فیزیک دوازدهم', [
                { id: 'm1', sender: 'user', text: 'برای فیزیک فردا برنامه بده', timestamp: new Date('2026-12-01T08:00:00Z') },
                { id: 'm2', sender: 'ai', text: 'حتماً! ۲ ساعت حرکت‌شناسی بخوان.', timestamp: new Date('2026-12-01T08:00:05Z') },
            ]),
            20_000
        );

        await saveLocalChats(userA.uid, [sessionOnA]);
        await persistChatUpsert(fakeDb, userA.uid, userA, sessionOnA);

        // Verify persisted in Firestore subcollection users/{uid}/chats/{chatId}
        const storedDoc = virtualFirestore.get(`users/${userA.uid}/chats/chat_physics_1`);
        expect(storedDoc).toBeDefined();
        expect(storedDoc!.title).toBe('برنامه فیزیک دوازدهم');
        expect((storedDoc!.messages as unknown[]).length).toBe(2);

        // Simulate Device B (brand-new browser with empty IndexedDB) signing into the same account
        virtualIdb.clear();
        const hydratedOnB = await hydrateAndSyncChats(fakeDb, userA.uid, userA);

        expect(hydratedOnB.length).toBe(1);
        expect(hydratedOnB[0].id).toBe('chat_physics_1');
        expect(hydratedOnB[0].title).toBe('برنامه فیزیک دوازدهم');
        expect(hydratedOnB[0].messages.map((m) => m.text)).toEqual([
            'برای فیزیک فردا برنامه بده',
            'حتماً! ۲ ساعت حرکت‌شناسی بخوان.',
        ]);
        expect(hydratedOnB[0].messages[0].timestamp).toBeInstanceOf(Date);
    });

    it('2. Real-Time Live Convergence & Remote Deletion Non-Resurrection across open devices', async () => {
        const chat1 = stampChatMutation(
            makeChat('chat_keep', 'عنوان اولیه', [
                { id: 'm1', sender: 'user', text: 'سلام', timestamp: new Date(1000) },
            ]),
            10_000
        );
        const chat2 = stampChatMutation(
            makeChat('chat_remove', 'گفتگوی موقت', [
                { id: 'm2', sender: 'user', text: 'حذفم کن', timestamp: new Date(1500) },
            ]),
            11_000
        );

        await persistChatUpsert(fakeDb, userA.uid, userA, chat1);
        await persistChatUpsert(fakeDb, userA.uid, userA, chat2);

        // Device A holds both chats locally and subscribes to live Firestore updates
        let deviceASessions = await hydrateAndSyncChats(fakeDb, userA.uid, userA);
        expect(deviceASessions.map((s) => s.id).sort()).toEqual(['chat_keep', 'chat_remove']);

        const liveSnapshots: Array<{ sessions: ChatSession[]; removed: Set<string> }> = [];
        const unsub = subscribeToCloudChats(fakeDb, userA.uid, (remote, removedIds) => {
            liveSnapshots.push({ sessions: remote, removed: removedIds });
            deviceASessions = mergeChatSessions(deviceASessions, remote, [], undefined, {
                authoritativeCloud: true,
                remoteRemovedIds: removedIds,
            });
        });

        // Device B renames chat_keep and deletes chat_remove
        const renamed = stampChatMutation({ ...chat1, title: 'فصل دینامیک' }, 30_000);
        await persistChatUpsert(fakeDb, userA.uid, userA, renamed);
        await persistChatDelete(fakeDb, userA.uid, userA, 'chat_remove');

        unsub();

        expect(liveSnapshots.length).toBeGreaterThanOrEqual(2);
        expect(deviceASessions.map((s) => s.id)).toEqual(['chat_keep']);
        expect(deviceASessions[0].title).toBe('فصل دینامیک');

        // Reloading on Device A MUST NOT resurrect chat_remove
        await saveLocalChats(userA.uid, [chat1, chat2]); // Even if stale cache still had chat_remove
        const afterReload = await hydrateAndSyncChats(fakeDb, userA.uid, userA);
        expect(afterReload.map((s) => s.id)).toEqual(['chat_keep']);
    });

    it('3. Concurrent Offline Message Append Merge preserves messages from BOTH devices chronologically', () => {
        const baseMsg = { id: 'm0', sender: 'user' as const, text: 'شروع گفتگو', timestamp: new Date(1000) };

        // Device A offline appends mA1 at t=2000
        const deviceAChat = makeChat(
            'chat_shared',
            'مشاوره کنکور',
            [baseMsg, { id: 'mA1', sender: 'user', text: 'پیام آفلاین گوشی', timestamp: new Date(2000) }],
            { updatedAt: 2000, version: 2 }
        );

        // Device B offline appends mB1 at t=3000
        const deviceBChat = makeChat(
            'chat_shared',
            'مشاوره کنکور',
            [baseMsg, { id: 'mB1', sender: 'user', text: 'پیام آفلاین لپ‌تاپ', timestamp: new Date(3000) }],
            { updatedAt: 3000, version: 2 }
        );

        const merged = mergeChatSessions([deviceAChat], [deviceBChat]);
        expect(merged.length).toBe(1);
        expect(merged[0].messages.map((m) => m.id)).toEqual(['m0', 'mA1', 'mB1']);
        expect(merged[0].messageCount).toBe(3);
    });

    it('4. Firestore Security Rules & Payload Safety: strips base64 data URIs, bounds keys <= 14, messages <= 200, and size <= 450KB', () => {
        const hugeMessages = Array.from({ length: 240 }, (_, i) => ({
            id: `msg_${i}`,
            sender: (i % 2 === 0 ? 'user' : 'ai') as 'user' | 'ai',
            text: `پیام شماره ${i} ` + 'الف'.repeat(200),
            timestamp: new Date(10_000 + i * 1000),
            attachments:
                i === 239
                    ? [
                          { type: 'image' as const, name: 'photo.png', url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==' },
                          { type: 'file' as const, name: 'xss.svg', url: 'javascript:alert(1)' },
                          { type: 'image' as const, name: 'safe.png', url: 'https://cdn.example.com/safe.png' },
                      ]
                    : undefined,
        }));

        const rawChat = makeChat('chat_big', 'ت'.repeat(260), hugeMessages, { version: 3 });
        const cloudDoc = sanitizeChatSessionForCloud(rawChat);

        // Strictly obeys firestore.rules isValidChatDoc
        expect(Object.keys(cloudDoc).length).toBeLessThanOrEqual(14);
        expect(cloudDoc.id.length).toBeLessThanOrEqual(128);
        expect(cloudDoc.title.length).toBeLessThanOrEqual(200);
        expect(cloudDoc.messages.length).toBeLessThanOrEqual(200);
        expect(cloudDoc.messageCount).toBeLessThanOrEqual(500);
        expect(cloudDoc.version).toBe(3);
        expect(typeof cloudDoc.updatedAt).toBe('number');
        expect(typeof cloudDoc.clientMutationId).toBe('string');
        expect(JSON.stringify(cloudDoc).length).toBeLessThanOrEqual(450_000);

        // Base64 data: and javascript: URLs MUST be stripped; https: preserved
        const lastAttachments = cloudDoc.messages[cloudDoc.messages.length - 1].attachments!;
        expect(lastAttachments[0].url).toBeUndefined();
        expect(lastAttachments[0].name).toBe('photo.png');
        expect(lastAttachments[1].url).toBeUndefined();
        expect(lastAttachments[2].url).toBe('https://cdn.example.com/safe.png');
    });

    it('5. Pre-M5 Legacy Local Chat Migration uploads non-empty local chats to Firestore while skipping empty placeholders', async () => {
        const legacyRealChat = makeChat('legacy_1', 'سوال ریاضی', [
            { id: 'lm1', sender: 'user', text: 'انتگرال توضیح بده', timestamp: new Date(5000) },
        ]);
        const emptyPlaceholder = makeChat('empty_draft', 'چت جدید', []);

        await saveLocalChats(userA.uid, [legacyRealChat, emptyPlaceholder]);

        // Cloud currently has 0 chats -> first load should migrate legacy_1 and skip empty_draft
        const hydrated = await hydrateAndSyncChats(fakeDb, userA.uid, userA);
        expect(hydrated.some((s) => s.id === 'legacy_1')).toBe(true);

        expect(virtualFirestore.has(`users/${userA.uid}/chats/legacy_1`)).toBe(true);
        expect(virtualFirestore.has(`users/${userA.uid}/chats/empty_draft`)).toBe(false);
    });

    it('6. Multi-Tenant Account Isolation: logout wipes User A chats completely and User B sees ZERO leakage', async () => {
        const secretChat = stampChatMutation(
            makeChat('chat_secret_a', 'راز سارا', [
                { id: 'sa1', sender: 'user', text: 'اطلاعات خصوصی سارا', timestamp: new Date(9000) },
            ]),
            9000
        );
        await saveLocalChats(userA.uid, [secretChat]);
        await persistChatUpsert(fakeDb, userA.uid, userA, secretChat);

        // User A logs out atomically
        beginSessionTeardown(userA.uid);
        await purgeAccountLocalData(userA.uid);
        endSessionTeardown();

        expect(await loadLocalChats(userA.uid)).toEqual([]);
        expect(await syncEngine.getQueue(userA.uid)).toEqual([]);

        // User B logs in on the same browser
        const userBChats = await hydrateAndSyncChats(fakeDb, userB.uid, userB);
        expect(userBChats).toEqual([]);
        expect(JSON.stringify(userBChats)).not.toContain('راز سارا');
    });

    it('7. Proactive AI Nudge persists locally and syncs to Firestore so all user devices receive it', async () => {
        const created = await injectProactiveChatMessage(
            'عالی بود! امروز ۳ تسک زیست را کامل کردی.',
            fakeDb,
            userA.uid,
            userA
        );

        expect(created).not.toBeNull();
        expect(created!.messages.length).toBe(1);
        expect(created!.messages[0].text).toContain('زیست');

        // Verify pushed to Firestore
        const cloudDoc = virtualFirestore.get(`users/${userA.uid}/chats/${created!.id}`);
        expect(cloudDoc).toBeDefined();
        expect((cloudDoc!.messages as Array<{ text: string }>)[0].text).toContain('زیست');

        // Device B hydrates and sees the proactive nudge immediately
        virtualIdb.clear();
        const onDeviceB = await hydrateAndSyncChats(fakeDb, userA.uid, userA);
        expect(onDeviceB.length).toBe(1);
        expect(onDeviceB[0].messages[0].text).toContain('زیست');
    });
});
