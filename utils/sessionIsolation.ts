import { del } from 'idb-keyval';
import { StorageManager } from './StorageManager';
import { backendCache, leaderboardApi } from '../services/backendApi';
import { liveRoomService } from '../services/liveRoomService';
import { purgeUserRuntimeCaches } from '../services/pwaManager';

export type SessionTeardownHandler = (exitingUid: string) => void;

const LOGOUT_CHANNEL_NAME = 'parsaplan_auth_lifecycle';
const LOGOUT_STORAGE_EVENT_KEY = 'parsaplan_auth_logout_event';
const LEGACY_ONBOARDED_KEY = 'parsaplan_onboarded';
const LEGACY_ACTIVE_ROOM_KEY = 'parsaplan_active_room_code';
const LEGACY_CHAT_SESSIONS_KEY = 'gemini_chat_sessions';

const teardownHandlers = new Set<SessionTeardownHandler>();
let sessionEpoch = 0;
let teardownInProgress = false;
let activeBroadcastChannel: BroadcastChannel | null = null;
const instanceTabId = `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

export function getSessionEpoch(): number {
    return sessionEpoch;
}

export function bumpSessionEpoch(): number {
    sessionEpoch += 1;
    return sessionEpoch;
}

export function isSessionTeardownInProgress(): boolean {
    return teardownInProgress;
}

export function registerSessionTeardown(handler: SessionTeardownHandler): () => void {
    teardownHandlers.add(handler);
    return () => {
        teardownHandlers.delete(handler);
    };
}

/**
 * Synchronously freezes auto-saves, detaches listeners, and resets in-memory React contexts
 * BEFORE Firebase signOut or account transitions occur. Prevents User A state from ever
 * being flushed into parsaplan_local_user or User B.
 */
export function beginSessionTeardown(exitingUid: string): number {
    teardownInProgress = true;
    const nextEpoch = bumpSessionEpoch();
    for (const handler of teardownHandlers) {
        try {
            handler(exitingUid);
        } catch (err) {
            console.warn('[SessionIsolation] Teardown handler warning:', err);
        }
    }
    return nextEpoch;
}

export function endSessionTeardown(): void {
    teardownInProgress = false;
}

export function getActiveRoomStorageKey(userId?: string | null): string {
    const scope = userId && userId.trim() ? userId.trim() : 'parsaplan_local_user';
    return `parsaplan_active_room_code_${scope}`;
}

export function getOnboardingStorageKey(userId?: string | null): string {
    const scope = userId && userId.trim() ? userId.trim() : 'parsaplan_local_user';
    return `parsaplan_onboarded_${scope}`;
}

export function markUserOnboarded(userId?: string | null): void {
    try {
        localStorage.setItem(getOnboardingStorageKey(userId), '1');
    } catch {
        // Ignore storage restrictions
    }
}

export function isUserOnboarded(userId?: string | null): boolean {
    try {
        const scoped = localStorage.getItem(getOnboardingStorageKey(userId));
        if (scoped === '1') return true;
        // One-way legacy fallback ONLY for local guest scope
        if (!userId || userId === 'parsaplan_local_user') {
            return localStorage.getItem(LEGACY_ONBOARDED_KEY) === '1';
        }
        return false;
    } catch {
        return false;
    }
}

/**
 * Purges ALL locally persisted data, caches, outboxes, tombstones, AI chats, room codes,
 * and runtime SW caches belonging to the exiting account.
 * Preserves strictly device-local visual theme preferences (themePreference / darkMode / themePalette).
 */
export async function purgeAccountLocalData(uid: string): Promise<void> {
    const safeUid = uid && uid.trim() ? uid.trim() : 'parsaplan_local_user';

    // 1. Clear in-memory caches and throttle maps
    backendCache.clear();
    leaderboardApi.clearSessionState();
    liveRoomService.clearSessionState();
    StorageManager.clearSensitiveLocalState();

    // 2. Purge account-scoped StorageManager records (IndexedDB + localStorage mirrors)
    try {
        await StorageManager.clearAll(safeUid);
    } catch (err) {
        console.warn('[SessionIsolation] Failed clearing StorageManager for account:', err);
    }

    // 3. Purge account-scoped IndexedDB keys (actual syncEngine keys + legacy versioned keys + AI chat sessions)
    const idbKeysToDelete = [
        `parsaplan_outbox_${safeUid}`,
        `parsaplan_deadletter_${safeUid}`,
        `parsaplan_tombstones_${safeUid}`,
        `parsaplan_outbox_v2_${safeUid}`,
        `parsaplan_dlq_v2_${safeUid}`,
        `parsaplan_tombstones_v1_${safeUid}`,
        `parsaplan_outbox_v3_${safeUid}`,
        `parsaplan_dlq_v3_${safeUid}`,
        `parsaplan_tombstones_v3_${safeUid}`,
        `gemini_chat_sessions_${safeUid}`,
        `parsaplan_chat_sessions_v2_${safeUid}`,
        // Clean legacy unscoped chat key so it can never leak into another account
        LEGACY_CHAT_SESSIONS_KEY,
    ];
    if (safeUid === 'parsaplan_local_user') {
        idbKeysToDelete.push('parsaplan_guest_changes');
    }

    await Promise.all(
        idbKeysToDelete.map((key) =>
            del(key).catch((err) => {
                console.warn(`[SessionIsolation] Failed deleting IDB key ${key}:`, err);
            })
        )
    );

    // 4. Purge account-scoped localStorage keys (leaving device-local theme keys untouched)
    try {
        const localKeysToRemove = [
            getActiveRoomStorageKey(safeUid),
            LEGACY_ACTIVE_ROOM_KEY,
            `parsaplan_last_proactive_check_${safeUid}`,
            getOnboardingStorageKey(safeUid),
            `gemini_chat_sessions_${safeUid}`,
            LEGACY_CHAT_SESSIONS_KEY,
            `parsaplan_view_mode_${safeUid}`,
            `parsaplan_show_quotes_${safeUid}`,
        ];
        if (safeUid === 'parsaplan_local_user') {
            localKeysToRemove.push(LEGACY_ONBOARDED_KEY);
        }
        for (const key of localKeysToRemove) {
            localStorage.removeItem(key);
        }
    } catch {
        // Ignore private browsing storage restrictions
    }

    // 5. Purge Service Worker user runtime caches
    await purgeUserRuntimeCaches();
}

function getLogoutChannel(): BroadcastChannel | null {
    if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
        return null;
    }
    if (!activeBroadcastChannel) {
        try {
            activeBroadcastChannel = new BroadcastChannel(LOGOUT_CHANNEL_NAME);
        } catch {
            return null;
        }
    }
    return activeBroadcastChannel;
}

/**
 * Broadcasts logout event to all other open tabs of the same origin via BroadcastChannel
 * with a localStorage storage-event fallback for older browsers.
 */
export function broadcastSessionLogout(exitingUid: string): void {
    const payload = {
        type: 'LOGOUT' as const,
        uid: exitingUid,
        senderTabId: instanceTabId,
        ts: Date.now(),
    };

    const channel = getLogoutChannel();
    if (channel) {
        try {
            channel.postMessage(payload);
        } catch {
            // Fall through to storage event
        }
    }

    try {
        localStorage.setItem(LOGOUT_STORAGE_EVENT_KEY, JSON.stringify(payload));
        localStorage.removeItem(LOGOUT_STORAGE_EVENT_KEY);
    } catch {
        // Ignore storage restrictions
    }
}

export function subscribeCrossTabLogout(onRemoteLogout: (exitingUid: string) => void): () => void {
    if (typeof window === 'undefined') return () => {};

    let lastHandledTs = 0;
    const handlePayload = (raw: unknown) => {
        if (!raw || typeof raw !== 'object') return;
        const msg = raw as { type?: string; uid?: string; senderTabId?: string; ts?: number };
        if (msg.type !== 'LOGOUT') return;
        if (msg.senderTabId === instanceTabId) return;
        const ts = Number(msg.ts || 0);
        if (ts > 0 && ts <= lastHandledTs) return;
        lastHandledTs = ts || Date.now();
        onRemoteLogout(msg.uid || 'parsaplan_local_user');
    };

    const channel = getLogoutChannel();
    const onChannelMessage = (event: MessageEvent) => {
        handlePayload(event.data);
    };
    channel?.addEventListener('message', onChannelMessage);

    const onStorage = (event: StorageEvent) => {
        if (event.key !== LOGOUT_STORAGE_EVENT_KEY || !event.newValue) return;
        try {
            handlePayload(JSON.parse(event.newValue));
        } catch {
            // Ignore malformed payload
        }
    };
    window.addEventListener('storage', onStorage);

    return () => {
        channel?.removeEventListener('message', onChannelMessage);
        window.removeEventListener('storage', onStorage);
    };
}

export function resetSessionIsolationForTests(): void {
    teardownHandlers.clear();
    teardownInProgress = false;
    sessionEpoch = 0;
}
