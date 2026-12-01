import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Firestore } from 'firebase/firestore';

const idbStore = vi.hoisted(() => new Map<string, unknown>());
const firestoreDocs = vi.hoisted(() => new Map<string, Record<string, unknown>>());

vi.mock('idb-keyval', () => ({
    get: vi.fn(async (key: string) => idbStore.get(key)),
    set: vi.fn(async (key: string, val: unknown) => {
        idbStore.set(key, JSON.parse(JSON.stringify(val)));
    }),
    del: vi.fn(async (key: string) => {
        idbStore.delete(key);
    }),
}));

vi.mock('firebase/firestore', async () => {
    const actual = await vi.importActual<typeof import('firebase/firestore')>('firebase/firestore');
    return {
        ...actual,
        doc: vi.fn((_db: unknown, ...segments: string[]) => ({
            path: segments.join('/'),
            id: segments[segments.length - 1],
        })),
        getDoc: vi.fn(async (ref: { path: string }) => {
            const data = firestoreDocs.get(ref.path);
            return {
                exists: () => data !== undefined,
                data: () => (data ? JSON.parse(JSON.stringify(data)) : undefined),
            };
        }),
        setDoc: vi.fn(async (ref: { path: string }, payload: Record<string, unknown>, opts?: { merge?: boolean }) => {
            const existing = firestoreDocs.get(ref.path);
            // Enforce firestore.rules:275-282 for study_rooms/*/members/*
            if (/^study_rooms\/[^/]+\/members\/[^/]+$/.test(ref.path)) {
                if (existing) {
                    const touchedCheers = 'cheersReceived' in payload || 'lastCheerAt' in payload;
                    if (touchedCheers) {
                        const err = Object.assign(new Error('Missing or insufficient permissions'), {
                            code: 'permission-denied',
                        });
                        throw err;
                    }
                } else if (payload.cheersReceived !== 0) {
                    const err = Object.assign(new Error('Missing or insufficient permissions'), {
                        code: 'permission-denied',
                    });
                    throw err;
                }
            }
            const next =
                opts?.merge && existing
                    ? { ...existing, ...JSON.parse(JSON.stringify(payload)) }
                    : JSON.parse(JSON.stringify(payload));
            firestoreDocs.set(ref.path, next);
        }),
        updateDoc: vi.fn(async (ref: { path: string }, payload: Record<string, unknown>) => {
            const existing = firestoreDocs.get(ref.path);
            if (!existing) {
                const err = Object.assign(new Error('No document to update'), { code: 'not-found' });
                throw err;
            }
            // Enforce firestore.rules:279 owner update restriction on cheersReceived/lastCheerAt
            if (/^study_rooms\/[^/]+\/members\/[^/]+$/.test(ref.path)) {
                const isOnlyCheerUpdate =
                    Object.keys(payload).every((k) => k === 'cheersReceived' || k === 'lastCheerAt');
                if (!isOnlyCheerUpdate && ('cheersReceived' in payload || 'lastCheerAt' in payload)) {
                    const err = Object.assign(new Error('Missing or insufficient permissions'), {
                        code: 'permission-denied',
                    });
                    throw err;
                }
            }
            firestoreDocs.set(ref.path, { ...existing, ...JSON.parse(JSON.stringify(payload)) });
        }),
    };
});

import {
    mergeLocalAndCloudStateWithConflicts,
    sanitizeSnapshotForCloud,
    syncEngine,
} from '../../services/syncEngine';
import { StorageManager } from '../../utils/StorageManager';
import { liveRoomService } from '../../services/liveRoomService';
import { purgeAccountLocalData } from '../../utils/sessionIsolation';
import { isHapticsEnabled, setHapticsEnabled } from '../../utils/haptics';
import type { AppSettings, SubjectTask } from '../../types';

const mockUpdateSettings = vi.fn();
const mockSyncStatus = {
    saveStatus: 'saved' as 'saved' | 'saving' | 'error',
    isSyncing: false,
    syncQueueCount: 0,
    deadLetterCount: 0,
    lastSyncTime: null as number | null,
    syncConflicts: [] as unknown[],
};
const mockStoreState = {
    user: { uid: 'uid-settings-1', email: 'student@example.com', displayName: 'سارا' },
    userId: 'uid-settings-1',
    userName: 'سارا',
    setUserName: vi.fn(),
    startDate: '2026-03-21',
    setStartDate: vi.fn(),
    totalDays: 30,
    setTotalDays: vi.fn(),
    firebaseConfig: null,
    syncData: vi.fn(),
    loadFromCloud: vi.fn(),
    retryDeadLetters: vi.fn(),
    logout: vi.fn(),
    exportData: vi.fn(),
    importData: vi.fn(),
    resetProgress: vi.fn(),
    viewMode: 'normal' as const,
    setViewMode: vi.fn(),
    showToast: vi.fn(),
    showQuotes: true,
    toggleShowQuotes: vi.fn(),
    cloudStatus: 'connected' as 'connected' | 'error' | 'connecting' | 'local',
    settings: {
        darkMode: false,
        bioTheme: false,
        viewMode: 'normal',
        showQuotes: true,
        stream: 'life',
        notifications: true,
        soundEnabled: true,
        hapticsEnabled: true,
        chronotype: 'balanced',
        language: 'fa',
        geminiModel: 'gemini-2.5-flash',
        pomodoroWorkMinutes: 25,
        pomodoroBreakMinutes: 5,
        dailyCapacityMinutes: 360,
        strictLockEnabled: false,
        anonymizedLeaderboard: false,
        targetExamTitle: '',
        targetExamDate: '',
    } as AppSettings,
    updateSettings: mockUpdateSettings,
    archiveCurrentPlan: vi.fn(),
    level: 3,
    streakStats: { currentStreak: 4, longestStreak: 7 },
};

vi.mock('../../context/StoreContext', () => ({
    useStore: () => mockStoreState,
    useStoreSyncStatus: () => mockSyncStatus,
}));

vi.mock('../../context/ThemeContext', () => ({
    useTheme: () => ({
        themePalette: 'indigo',
        setThemePalette: vi.fn(),
        themePreference: 'system',
        setThemePreference: vi.fn(),
    }),
}));

import Settings from '../../pages/Settings';

const fakeDb = {} as Firestore;

describe('Milestone 6 — Durable Settings Persistence (Probe 5) & Sibling Fixes', () => {
    beforeEach(() => {
        idbStore.clear();
        firestoreDocs.clear();
        localStorage.clear();
        mockUpdateSettings.mockClear();
        mockSyncStatus.saveStatus = 'saved';
        mockSyncStatus.isSyncing = false;
        mockSyncStatus.syncQueueCount = 0;
        mockSyncStatus.deadLetterCount = 0;
        mockStoreState.cloudStatus = 'connected';
        setHapticsEnabled(true);
    });

    it('Probe 5A: persists all functional settings locally & to cloud while keeping theme strictly device-local', async () => {
        const uid = 'uid-probe5-settings';
        const customSettings: AppSettings = {
            darkMode: true,
            bioTheme: true,
            viewMode: 'compact',
            showQuotes: false,
            stream: 'tajrobi',
            notifications: false,
            soundEnabled: false,
            hapticsEnabled: false,
            chronotype: 'night_owl',
            language: 'fa',
            geminiModel: 'gemini-2.5-flash',
            pomodoroWorkMinutes: 50,
            pomodoroBreakMinutes: 10,
            dailyCapacityMinutes: 480,
            strictLockEnabled: true,
            anonymizedLeaderboard: true,
            targetExamTitle: 'آزمون جامع خرداد',
            targetExamDate: '2026-06-15',
        };

        await StorageManager.save(
            {
                tasks: [],
                userName: 'سارا',
                routine: [],
                notes: {},
                xp: 120,
                logs: [],
                moods: {},
                startDate: '2026-03-21',
                totalDays: 30,
                subjects: [],
                settings: customSettings,
                lastUpdated: 2000,
                fieldUpdatedAt: {
                    'settings.notifications': 2000,
                    'settings.soundEnabled': 2000,
                    'settings.hapticsEnabled': 2000,
                    'settings.strictLockEnabled': 2000,
                    'settings.chronotype': 2000,
                    'settings.pomodoroWorkMinutes': 2000,
                },
            },
            uid
        );

        const reloaded = await StorageManager.load(uid);
        expect(reloaded?.settings?.notifications).toBe(false);
        expect(reloaded?.settings?.soundEnabled).toBe(false);
        expect(reloaded?.settings?.hapticsEnabled).toBe(false);
        expect(reloaded?.settings?.strictLockEnabled).toBe(true);
        expect(reloaded?.settings?.chronotype).toBe('night_owl');
        expect(reloaded?.settings?.pomodoroWorkMinutes).toBe(50);
        expect(reloaded?.settings?.viewMode).toBe('compact');
        expect(reloaded?.settings?.showQuotes).toBe(false);

        const cloudPayload = sanitizeSnapshotForCloud({
            userName: 'سارا',
            settings: {
                ...customSettings,
                geminiApiKey: 'AIzaSySecretMustBeStripped',
            } as unknown as AppSettings,
        });
        const cloudSettings = cloudPayload.settings as Record<string, unknown>;
        // Functional settings sync across devices
        expect(cloudSettings.notifications).toBe(false);
        expect(cloudSettings.soundEnabled).toBe(false);
        expect(cloudSettings.hapticsEnabled).toBe(false);
        expect(cloudSettings.strictLockEnabled).toBe(true);
        expect(cloudSettings.chronotype).toBe('night_owl');
        expect(cloudSettings.pomodoroWorkMinutes).toBe(50);
        // Device-local theme keys and secrets NEVER leave the device
        expect(cloudSettings.darkMode).toBeUndefined();
        expect(cloudSettings.bioTheme).toBeUndefined();
        expect(cloudSettings.geminiApiKey).toBeUndefined();
    });

    it('Probe 5B: merges concurrent functional settings across two devices field-by-field while preserving local darkMode', () => {
        const localSettings: AppSettings = {
            darkMode: true,
            bioTheme: true,
            viewMode: 'compact',
            showQuotes: false,
            stream: 'life',
            notifications: false,
            soundEnabled: true,
            hapticsEnabled: true,
            chronotype: 'balanced',
            language: 'fa',
            geminiModel: 'gemini-2.5-flash',
            pomodoroWorkMinutes: 25,
            pomodoroBreakMinutes: 5,
            dailyCapacityMinutes: 360,
            strictLockEnabled: true,
        };
        const cloudSettings: AppSettings = {
            darkMode: false,
            bioTheme: false,
            viewMode: 'normal',
            showQuotes: true,
            stream: 'life',
            notifications: true,
            soundEnabled: false,
            hapticsEnabled: false,
            chronotype: 'early_bird',
            language: 'fa',
            geminiModel: 'gemini-2.5-flash',
            pomodoroWorkMinutes: 50,
            pomodoroBreakMinutes: 10,
            dailyCapacityMinutes: 480,
            strictLockEnabled: false,
        };

        const { state } = mergeLocalAndCloudStateWithConflicts(
            {
                lastUpdated: 5000,
                settings: localSettings,
                fieldUpdatedAt: {
                    'settings.notifications': 6000,
                    'settings.strictLockEnabled': 6000,
                    'settings.viewMode': 6000,
                    'settings.soundEnabled': 1000,
                    'settings.pomodoroWorkMinutes': 1000,
                },
            },
            {
                lastUpdated: 5500,
                settings: cloudSettings,
                fieldUpdatedAt: {
                    'settings.notifications': 1000,
                    'settings.strictLockEnabled': 1000,
                    'settings.viewMode': 1000,
                    'settings.soundEnabled': 5500,
                    'settings.hapticsEnabled': 5500,
                    'settings.pomodoroWorkMinutes': 5500,
                    'settings.chronotype': 5500,
                },
            },
            []
        );

        expect(state.settings?.notifications).toBe(false);
        expect(state.settings?.strictLockEnabled).toBe(true);
        expect(state.settings?.viewMode).toBe('compact');
        expect(state.settings?.soundEnabled).toBe(false);
        expect(state.settings?.hapticsEnabled).toBe(false);
        expect(state.settings?.pomodoroWorkMinutes).toBe(50);
        expect(state.settings?.chronotype).toBe('early_bird');
        // Device-local visual theme MUST stay local
        expect(state.settings?.darkMode).toBe(true);
        expect(state.settings?.bioTheme).toBe(true);
    });

    it('Sibling Fix #1: liveRoomService heartbeat & rejoin never touch cheersReceived and obey firestore.rules:279', async () => {
        const roomCode = 'ROOM99';
        const uid = 'uid-live-member';
        const memberPath = `study_rooms/${roomCode}/members/${uid}`;

        // 1. Initial join creates member doc with cheersReceived: 0
        await liveRoomService.upsertMemberPresence(fakeDb, roomCode, {
            uid,
            displayName: 'پارسا',
            avatar: '🎓',
            status: 'STUDYING',
            activeSubject: 'فیزیک',
            elapsedSeconds: 0,
            dailyStudySeconds: 1200,
            lastPing: 1000,
        });
        expect(firestoreDocs.get(memberPath)?.cheersReceived).toBe(0);

        // 2. Peer cheers the member (cheersReceived becomes 5)
        firestoreDocs.set(memberPath, {
            ...firestoreDocs.get(memberPath)!,
            cheersReceived: 5,
            lastCheerAt: 1500,
        });

        // 3. 45-second heartbeat updates study telemetry WITHOUT touching cheersReceived -> NO permission-denied!
        await expect(
            liveRoomService.heartbeatMemberPresence(fakeDb, roomCode, {
                uid,
                displayName: 'پارسا',
                avatar: '🎓',
                status: 'STUDYING',
                activeSubject: 'فیزیک',
                elapsedSeconds: 45,
                dailyStudySeconds: 1245,
                lastPing: 2000,
            })
        ).resolves.toBeUndefined();

        expect(firestoreDocs.get(memberPath)?.cheersReceived).toBe(5);
        expect(firestoreDocs.get(memberPath)?.elapsedSeconds).toBe(45);
        expect(firestoreDocs.get(memberPath)?.dailyStudySeconds).toBe(1245);

        // 4. Re-joining the room via upsertMemberPresence also preserves peer cheers without permission-denied
        await expect(
            liveRoomService.upsertMemberPresence(fakeDb, roomCode, {
                uid,
                displayName: 'پارسا',
                avatar: '🎓',
                status: 'RESTING',
                activeSubject: 'ریاضی',
                elapsedSeconds: 0,
                dailyStudySeconds: 1245,
                lastPing: 3000,
            })
        ).resolves.toBeUndefined();

        expect(firestoreDocs.get(memberPath)?.cheersReceived).toBe(5);
        expect(firestoreDocs.get(memberPath)?.status).toBe('RESTING');

        // 5. Heartbeat on a missing doc falls back to creation with cheersReceived: 0
        const freshUid = 'uid-new-member';
        await liveRoomService.heartbeatMemberPresence(fakeDb, roomCode, {
            uid: freshUid,
            displayName: 'نگار',
            avatar: '🎓',
            status: 'STUDYING',
            activeSubject: 'شیمی',
            elapsedSeconds: 10,
            dailyStudySeconds: 10,
            lastPing: 4000,
        });
        expect(firestoreDocs.get(`study_rooms/${roomCode}/members/${freshUid}`)?.cheersReceived).toBe(0);
    });

    it('Sibling Fix #2: batch tombstones prevent archived/reset tasks from resurrecting and purge preserves device-local theme', async () => {
        const uid = 'uid-archive-reset';
        await syncEngine.recordTombstonesBatch(uid, 'tasks', ['t-archived-1', 't-archived-2']);
        const tombstones = await syncEngine.getTombstones(uid);

        const staleCloudTask: SubjectTask = {
            id: 't-archived-1',
            dayId: 1,
            date: '2026-03-21',
            subject: 'فیزیک',
            topic: 'فصل ۱',
            details: '',
            isCompleted: false,
            updatedAt: Date.now() - 10_000,
            version: 1,
        };

        const { state } = mergeLocalAndCloudStateWithConflicts(
            { tasks: [], lastUpdated: Date.now() },
            { tasks: [staleCloudTask], lastUpdated: Date.now() - 5000 },
            [],
            tombstones
        );
        expect(state.tasks).toEqual([]);

        // Verify resetProgress purge preserves device-local theme preferences while wiping account keys
        localStorage.setItem('parsaplan_theme_preference', 'dark');
        localStorage.setItem('parsaplan_theme_palette', 'forest');
        localStorage.setItem(`parsaplan_active_room_code_${uid}`, 'ROOM99');
        await purgeAccountLocalData(uid);

        expect(localStorage.getItem('parsaplan_theme_preference')).toBe('dark');
        expect(localStorage.getItem('parsaplan_theme_palette')).toBe('forest');
        expect(localStorage.getItem(`parsaplan_active_room_code_${uid}`)).toBeNull();
    });

    it('Settings UI renders honest real-time save/sync indicators and persists sound/notifications/haptics toggles', () => {
        mockSyncStatus.saveStatus = 'saving';
        mockSyncStatus.deadLetterCount = 2;

        const { rerender } = render(
            <MemoryRouter>
                <Settings />
            </MemoryRouter>
        );

        expect(screen.getByText(/در حال ذخیره/)).toBeInTheDocument();
        expect(screen.getByText(/خطا در همگام‌سازی/)).toBeInTheDocument();

        mockSyncStatus.saveStatus = 'saved';
        mockSyncStatus.deadLetterCount = 0;
        rerender(
            <MemoryRouter>
                <Settings />
            </MemoryRouter>
        );
        expect(screen.getByText(/ذخیره‌شده روی دستگاه/)).toBeInTheDocument();
        expect(screen.getByText('همگام ابری')).toBeInTheDocument();

        // Switch to Appearance tab and open Advanced Appearance & Focus Toggles
        fireEvent.click(screen.getByRole('tab', { name: /ظاهر و بات/ }));
        fireEvent.click(screen.getByRole('button', { name: /تنظیمات پیشرفته ظاهر و تمرکز/ }));

        fireEvent.click(screen.getByRole('switch', { name: /صدای پایان تایمر/ }));
        expect(mockUpdateSettings).toHaveBeenCalledWith({ soundEnabled: false });

        fireEvent.click(screen.getByRole('switch', { name: /اعلان‌های هوشمند/ }));
        expect(mockUpdateSettings).toHaveBeenCalledWith({ notifications: false });

        fireEvent.click(screen.getByRole('switch', { name: /بازخورد لمسی/ }));
        expect(mockUpdateSettings).toHaveBeenCalledWith({ hapticsEnabled: false });
        expect(isHapticsEnabled()).toBe(false);
    });
});
