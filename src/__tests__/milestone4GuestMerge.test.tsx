import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';

import {
    buildPendingGuestMerge,
    isDefaultGuestName,
    mergeGuestIntoAccountState,
    type PendingGuestMerge,
} from '../../utils/guestMerge';
import type { SubjectTask, SyncConflictEvent } from '../../types';
import type { OutboxTransaction } from '../../services/syncEngine';

// Mock store & UI hooks for component tests
const mockResolveGuestMerge = vi.fn();
const mockDismissSyncConflict = vi.fn();
const mockClearSyncConflicts = vi.fn();
const mockRetryDeadLetters = vi.fn();
const mockShowToast = vi.fn();

let mockPendingGuestMerge: PendingGuestMerge | null = null;
let mockSyncConflicts: SyncConflictEvent[] = [];
let mockDeadLetterCount = 0;
let mockSyncQueueCount = 0;

vi.mock('../../context/StoreContext', () => ({
    useStore: () => ({
        pendingGuestMerge: mockPendingGuestMerge,
        isResolvingGuestMerge: false,
        resolveGuestMerge: mockResolveGuestMerge,
        dismissSyncConflict: mockDismissSyncConflict,
        clearSyncConflicts: mockClearSyncConflicts,
        retryDeadLetters: mockRetryDeadLetters,
    }),
    useStoreSyncStatus: () => ({
        saveStatus: 'saved',
        isSyncing: false,
        syncQueueCount: mockSyncQueueCount,
        deadLetterCount: mockDeadLetterCount,
        lastSyncTime: null,
        syncConflicts: mockSyncConflicts,
    }),
}));

vi.mock('../../context/UIContext', () => ({
    useUIActions: () => ({
        showToast: mockShowToast,
    }),
}));

vi.mock('../../services/pwaManager', () => ({
    forceUpdatePwa: vi.fn(async () => {}),
}));

import { GuestMergeModal } from '../../components/GuestMergeModal';
import { NotificationBell } from '../../components/NotificationBell';

function makeTask(id: string, overrides: Partial<SubjectTask> = {}): SubjectTask {
    return {
        id,
        dayId: 1,
        date: '1405-09-10',
        subject: 'فیزیک',
        topic: `تسک ${id}`,
        details: '',
        isCompleted: false,
        updatedAt: 2000,
        version: 1,
        clientMutationId: `mut_${id}`,
        ...overrides,
    };
}

describe('Milestone 4 — Offline/Guest Identity Merge Flow & Conflict UI (Probe 2)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockPendingGuestMerge = null;
        mockSyncConflicts = [];
        mockDeadLetterCount = 0;
        mockSyncQueueCount = 0;
    });

    it('1. buildPendingGuestMerge ignores empty/default guest state and detects meaningful offline edits on existing Google accounts', () => {
        expect(isDefaultGuestName('')).toBe(true);
        expect(isDefaultGuestName('کاربر محلی')).toBe(true);
        expect(isDefaultGuestName('مهمان')).toBe(true);
        expect(isDefaultGuestName('پارسا')).toBe(false);

        // Default untouched guest session -> no prompt
        expect(
            buildPendingGuestMerge(
                'uid_google_1',
                { userName: 'کاربر محلی', tasks: [], sessions: [] },
                [],
                { userName: 'Old Google Name' },
                'Old Google Name'
            )
        ).toBeNull();

        // Guest edited display name + added a task offline before signing into existing Google account
        const guestMutations: OutboxTransaction[] = [
            {
                id: 'gtx_1',
                clientCommandId: 'gcmd_1',
                type: 'save_profile',
                entityId: 'userName',
                payload: { userName: 'پارسا جدید', updatedAt: 5000 },
                timestamp: 5000,
                retryCount: 0,
            },
            {
                id: 'gtx_2',
                clientCommandId: 'gcmd_2',
                type: 'upsert_task',
                entityId: 'guest_task_1',
                timestamp: 5100,
                retryCount: 0,
            },
        ];

        const pending = buildPendingGuestMerge(
            'uid_google_1',
            {
                userName: 'پارسا جدید',
                tasks: [makeTask('guest_task_1', { updatedAt: 5100 })],
                sessions: [],
                lastUpdated: 5100,
                fieldUpdatedAt: { userName: 5000 },
            },
            guestMutations,
            {
                userName: 'Old Google Name',
                tasks: [makeTask('cloud_task_1', { updatedAt: 1000 })],
                lastUpdated: 1000,
            },
            'Old Google Name'
        );

        expect(pending).not.toBeNull();
        expect(pending?.summary.guestUserName).toBe('پارسا جدید');
        expect(pending?.summary.cloudUserName).toBe('Old Google Name');
        expect(pending?.summary.nameChanged).toBe(true);
        expect(pending?.summary.tasksCount).toBe(1);
        expect(pending?.summary.mutationsCount).toBe(2);
    });

    it('2. mergeGuestIntoAccountState preserves offline-edited userName over older Google name and enqueues merged cloud upserts', () => {
        const guestMutations: OutboxTransaction[] = [
            {
                id: 'gtx_name',
                clientCommandId: 'gcmd_name',
                type: 'save_profile',
                entityId: 'userName',
                payload: { userName: 'پارسا آفلاین', updatedAt: 6000 },
                timestamp: 6000,
                retryCount: 0,
            },
        ];

        const result = mergeGuestIntoAccountState(
            'uid_google_existing',
            {
                userName: 'پارسا آفلاین',
                tasks: [makeTask('t_guest', { updatedAt: 6100 })],
                fieldUpdatedAt: { userName: 6000 },
                lastUpdated: 6100,
            },
            guestMutations,
            {
                userName: 'Old Google Account Name',
                tasks: [makeTask('t_cloud_existing', { updatedAt: 1000 })],
                fieldUpdatedAt: { userName: 1000 },
                lastUpdated: 1000,
            }
        );

        // Probe 2 core invariant: offline edited name survives Google sign-in merge!
        expect(result.mergedState.userName).toBe('پارسا آفلاین');

        // Both guest and cloud tasks are preserved together
        const mergedIds = (result.mergedState.tasks || []).map((t) => t.id).sort();
        expect(mergedIds).toEqual(['t_cloud_existing', 't_guest']);

        // Enqueues task upsert and profile save for immediate Firestore upload
        expect(result.upsertsToEnqueue.some((op) => op.type === 'upsert_task' && op.entityId === 't_guest')).toBe(true);
        const profileOp = result.upsertsToEnqueue.find((op) => op.type === 'save_profile');
        expect(profileOp).toBeDefined();
        expect((profileOp?.payload as { userName?: string })?.userName).toBe('پارسا آفلاین');
    });

    it('3. GuestMergeModal renders offline summary and invokes merge or discard decisions explicitly', () => {
        mockPendingGuestMerge = {
            targetUid: 'uid_google_1',
            guestData: { userName: 'پارسا جدید' },
            guestMutations: [],
            summary: {
                guestUserName: 'پارسا جدید',
                cloudUserName: 'Old Google Name',
                nameChanged: true,
                tasksCount: 3,
                sessionsCount: 1,
                flashcardsCount: 0,
                pagesCount: 0,
                routineCount: 0,
                settingsChanged: true,
                mutationsCount: 4,
            },
        };

        render(<GuestMergeModal />);

        expect(screen.getByText('ادغام تغییرات حالت آفلاین')).toBeTruthy();
        expect(screen.getByText('پارسا جدید')).toBeTruthy();
        expect(screen.getByText('Old Google Name')).toBeTruthy();
        expect(screen.getByText('تسک و برنامه')).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: /ادغام با حساب من/i }));
        expect(mockResolveGuestMerge).toHaveBeenCalledWith('merge');

        fireEvent.click(screen.getByRole('button', { name: /صرف‌نظر و حذف داده‌های مهمان/i }));
        expect(mockResolveGuestMerge).toHaveBeenCalledWith('discard');
    });

    it('4. NotificationBell surfaces multi-device sync conflicts and dead-letter retry button', () => {
        mockDeadLetterCount = 2;
        mockSyncConflicts = [
            {
                id: 'cfl_test_1',
                entityType: 'task',
                entityId: 'task_99',
                field: 'topic',
                label: 'فصل ۳ فیزیک',
                winner: 'remote',
                resolvedAt: Date.now(),
            },
        ];

        render(<NotificationBell />);

        // Open desktop popover
        fireEvent.click(screen.getByRole('button', { name: 'اعلان‌ها' }));

        expect(screen.getByText(/تعارض همگام‌سازی: فصل ۳ فیزیک/)).toBeTruthy();
        expect(screen.getByText(/ویرایش جدیدتر از دستگاه دیگر برای این مورد اعمال شد/)).toBeTruthy();
        expect(screen.getByText(/مورد در همگام‌سازی ابری خطا داشت/)).toBeTruthy();

        // Dismiss conflict
        fireEvent.click(screen.getByRole('button', { name: 'بستن اعلان تعارض' }));
        expect(mockDismissSyncConflict).toHaveBeenCalledWith('cfl_test_1');

        // Retry dead-letter queue
        fireEvent.click(screen.getByRole('button', { name: /تلاش مجدد همگام‌سازی/i }));
        expect(mockRetryDeadLetters).toHaveBeenCalledTimes(1);
    });

    it('5. Settings uses controlled display name input and AuthContext never blindly overwrites edited userName on Google login', () => {
        const settingsSrc = fs.readFileSync(path.resolve(process.cwd(), 'pages/Settings.tsx'), 'utf-8');
        expect(settingsSrc).not.toContain('defaultValue={userName}');
        expect(settingsSrc).toContain('value={nameInput}');

        const authSrc = fs.readFileSync(path.resolve(process.cwd(), 'context/AuthContext.tsx'), 'utf-8');
        expect(authSrc).toContain('syncAuthDisplayName');
        expect(authSrc).toContain('if (cred?.user?.displayName && !userNameRef.current)');
    });
});
