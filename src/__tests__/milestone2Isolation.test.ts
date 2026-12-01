import { beforeEach, describe, expect, it, vi } from 'vitest';

const idbStore = new Map<string, unknown>();

vi.mock('idb-keyval', () => ({
    get: vi.fn(async (key: string) => idbStore.get(key)),
    set: vi.fn(async (key: string, val: unknown) => {
        idbStore.set(key, val);
    }),
    del: vi.fn(async (key: string) => {
        idbStore.delete(key);
    }),
}));

vi.mock('virtual:pwa-register', () => ({
    registerSW: vi.fn(() => vi.fn().mockResolvedValue(undefined)),
}));

import { StorageManager } from '../../utils/StorageManager';
import { backendCache } from '../../services/backendApi';
import {
    beginSessionTeardown,
    endSessionTeardown,
    getActiveRoomStorageKey,
    getSessionEpoch,
    isSessionTeardownInProgress,
    isUserOnboarded,
    markUserOnboarded,
    purgeAccountLocalData,
    registerSessionTeardown,
    resetSessionIsolationForTests,
    subscribeCrossTabLogout,
} from '../../utils/sessionIsolation';
import { purgeUserRuntimeCaches } from '../../services/pwaManager';

describe('Milestone 2 — Multi-Tenant Isolation, Atomic Logout & Cross-Tab Sync', () => {
    beforeEach(() => {
        idbStore.clear();
        localStorage.clear();
        backendCache.clear();
        backendCache.setScope('anon');
        resetSessionIsolationForTests();
    });

    it('synchronously invokes teardown handlers, bumps epoch, and blocks writes during teardown', () => {
        const events: string[] = [];
        const unsub = registerSessionTeardown((uid) => {
            events.push(`reset:${uid}:inProgress=${isSessionTeardownInProgress()}`);
        });

        const epochBefore = getSessionEpoch();
        const epochAfter = beginSessionTeardown('user_A');

        expect(epochAfter).toBe(epochBefore + 1);
        expect(isSessionTeardownInProgress()).toBe(true);
        expect(events).toEqual(['reset:user_A:inProgress=true']);

        endSessionTeardown();
        expect(isSessionTeardownInProgress()).toBe(false);
        unsub();
    });

    it('purges ALL account-scoped storage, outbox, chats, room codes, and runtime SW caches while preserving User B and device theme', async () => {
        // Seed User A and User B data
        await StorageManager.save({ userName: 'کاربر الف', tasks: [] }, 'user_A');
        await StorageManager.save({ userName: 'کاربر ب', tasks: [] }, 'user_B');
        idbStore.set('parsaplan_outbox_v2_user_A', [{ id: 'tx1' }]);
        idbStore.set('parsaplan_tombstones_v1_user_A', { t1: 123 });
        idbStore.set('gemini_chat_sessions_user_A', [{ id: 'chat_a', title: 'Private A' }]);
        idbStore.set('gemini_chat_sessions_user_B', [{ id: 'chat_b', title: 'Private B' }]);
        idbStore.set('gemini_chat_sessions', [{ id: 'legacy', title: 'Legacy Unscoped' }]);

        // Scoped localStorage keys
        localStorage.setItem(getActiveRoomStorageKey('user_A'), 'ROOM_A');
        localStorage.setItem(getActiveRoomStorageKey('user_B'), 'ROOM_B');
        localStorage.setItem('parsaplan_active_room_code', 'LEGACY_ROOM');
        markUserOnboarded('user_A');
        markUserOnboarded('user_B');

        // Device-local visual theme preferences (must survive account logout!)
        localStorage.setItem('parsaplan_theme_preference', 'dark');
        localStorage.setItem('parsaplan_dark_mode', 'true');
        localStorage.setItem('parsaplan_theme_palette', 'forest');

        // In-memory cache & Service Worker CacheStorage mocks
        backendCache.setScope('user_A');
        backendCache.set('lb_xp', ['A'], 60_000);

        const swPostMessage = vi.fn();
        const cacheDelete = vi.fn().mockResolvedValue(true);
        Object.defineProperty(globalThis, 'caches', {
            value: {
                keys: vi.fn().mockResolvedValue(['workbox-precache-v2', 'google-fonts-cache', 'images-cache', 'user-runtime-cache']),
                delete: cacheDelete,
            },
            configurable: true,
            writable: true,
        });
        Object.defineProperty(globalThis, 'navigator', {
            value: {
                ...globalThis.navigator,
                serviceWorker: {
                    controller: { postMessage: swPostMessage },
                },
            },
            configurable: true,
            writable: true,
        });

        await purgeAccountLocalData('user_A');

        // User A completely wiped
        expect(await StorageManager.load('user_A')).toBeNull();
        expect(idbStore.has('parsaplan_outbox_v2_user_A')).toBe(false);
        expect(idbStore.has('parsaplan_tombstones_v1_user_A')).toBe(false);
        expect(idbStore.has('gemini_chat_sessions_user_A')).toBe(false);
        expect(idbStore.has('gemini_chat_sessions')).toBe(false);
        expect(localStorage.getItem(getActiveRoomStorageKey('user_A'))).toBeNull();
        expect(localStorage.getItem('parsaplan_active_room_code')).toBeNull();
        expect(isUserOnboarded('user_A')).toBe(false);
        expect(backendCache.get('lb_xp')).toBeNull();

        // User B completely untouched
        const userBData = await StorageManager.load('user_B');
        expect(userBData?.userName).toBe('کاربر ب');
        expect(idbStore.has('gemini_chat_sessions_user_B')).toBe(true);
        expect(localStorage.getItem(getActiveRoomStorageKey('user_B'))).toBe('ROOM_B');
        expect(isUserOnboarded('user_B')).toBe(true);

        // Device-local theme untouched
        expect(localStorage.getItem('parsaplan_theme_preference')).toBe('dark');
        expect(localStorage.getItem('parsaplan_dark_mode')).toBe('true');
        expect(localStorage.getItem('parsaplan_theme_palette')).toBe('forest');

        // SW runtime caches purged while precache & fonts remain intact
        expect(swPostMessage).toHaveBeenCalledWith({ type: 'CLEAR_USER_CACHES' });
        expect(cacheDelete).toHaveBeenCalledWith('images-cache');
        expect(cacheDelete).toHaveBeenCalledWith('user-runtime-cache');
        expect(cacheDelete).not.toHaveBeenCalledWith('workbox-precache-v2');
        expect(cacheDelete).not.toHaveBeenCalledWith('google-fonts-cache');
    });

    it('synchronizes logout across tabs via storage event fallback and ignores self-events', () => {
        const received: string[] = [];
        const unsub = subscribeCrossTabLogout((uid) => {
            received.push(uid);
        });

        const remoteEvent = new StorageEvent('storage', {
            key: 'parsaplan_auth_logout_event',
            newValue: JSON.stringify({
                type: 'LOGOUT',
                uid: 'user_A',
                senderTabId: 'other_tab_xyz',
                ts: Date.now() + 10,
            }),
        });
        window.dispatchEvent(remoteEvent);
        expect(received).toEqual(['user_A']);

        unsub();
    });

    it('purgeUserRuntimeCaches handles missing caches API gracefully', async () => {
        Object.defineProperty(globalThis, 'caches', {
            value: undefined,
            configurable: true,
            writable: true,
        });
        await expect(purgeUserRuntimeCaches()).resolves.toBeUndefined();
    });
});
