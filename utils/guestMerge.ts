import { AppDataV1 } from './StorageManager';
import {
    createEmptyTombstones,
    mergeLocalAndCloudStateWithConflicts,
    OutboxOpType,
    OutboxTransaction,
} from '../services/syncEngine';
import { SyncConflictEvent } from '../types';
import type { ChatSession } from '../components/AIChat/ChatSidebar';
import { isSyncableChatSession } from '../services/chatSyncService';

const DEFAULT_GUEST_NAMES = new Set([
    '',
    'کاربر محلی',
    'مهمان',
    'کاربر مهمان',
    'کاربر پارساپلن',
    'کاربر پارسا پلن',
    'دوست من',
]);

export interface GuestMergeSummary {
    guestUserName?: string;
    cloudUserName?: string;
    nameChanged: boolean;
    tasksCount: number;
    sessionsCount: number;
    flashcardsCount: number;
    pagesCount: number;
    routineCount: number;
    chatsCount?: number;
    settingsChanged: boolean;
    mutationsCount: number;
}

export interface PendingGuestMerge {
    targetUid: string;
    guestData: Partial<AppDataV1>;
    guestMutations: OutboxTransaction[];
    guestChats?: ChatSession[];
    summary: GuestMergeSummary;
}

export interface GuestMergeExecutionResult {
    mergedState: Partial<AppDataV1>;
    conflicts: SyncConflictEvent[];
    upsertsToEnqueue: Array<Omit<OutboxTransaction, 'id' | 'clientCommandId' | 'timestamp' | 'retryCount'>>;
}

export function isDefaultGuestName(name?: string | null): boolean {
    if (!name) return true;
    return DEFAULT_GUEST_NAMES.has(name.trim());
}

/**
 * Inspects guest local storage + staged guest mutations and determines whether
 * the user has meaningful offline/guest edits that warrant an explicit merge dialog.
 */
export function buildPendingGuestMerge(
    targetUid: string,
    guestData: Partial<AppDataV1> | null | undefined,
    guestMutations: OutboxTransaction[] = [],
    accountData?: Partial<AppDataV1> | null,
    authDisplayName?: string | null,
    guestChats: ChatSession[] = []
): PendingGuestMerge | null {
    if (!targetUid || targetUid === 'parsaplan_local_user') return null;

    const safeGuest: Partial<AppDataV1> = guestData ? { ...guestData } : {};
    const safeMutations = Array.isArray(guestMutations) ? guestMutations : [];
    const syncableGuestChats = Array.isArray(guestChats)
        ? guestChats.filter((c) => c && isSyncableChatSession(c))
        : [];

    const tasksCount = Array.isArray(safeGuest.tasks) ? safeGuest.tasks.length : 0;
    const sessionsCount = Array.isArray(safeGuest.sessions) ? safeGuest.sessions.length : 0;
    const flashcardsCount = Array.isArray(safeGuest.flashcards) ? safeGuest.flashcards.length : 0;
    const pagesCount = Array.isArray(safeGuest.notebookPages) ? safeGuest.notebookPages.length : 0;
    const routineCount = Array.isArray(safeGuest.routine) ? safeGuest.routine.length : 0;
    const chatsCount = syncableGuestChats.length;

    const rawGuestName = typeof safeGuest.userName === 'string' ? safeGuest.userName.trim() : '';
    const hasCustomGuestName = !isDefaultGuestName(rawGuestName);
    const hasNameMutation = safeMutations.some(
        (m) => m.type === 'save_profile' && m.entityId === 'userName'
    );
    const guestUserName = hasCustomGuestName || hasNameMutation ? rawGuestName || undefined : undefined;

    const cloudUserName =
        (typeof accountData?.userName === 'string' && accountData.userName.trim()) ||
        (typeof authDisplayName === 'string' && authDisplayName.trim()) ||
        undefined;

    const nameChanged = Boolean(guestUserName && guestUserName !== cloudUserName);
    const settingsChanged = safeMutations.some(
        (m) => m.type === 'save_profile' && m.entityId === 'settings'
    );

    const hasAnyMeaningfulChange =
        safeMutations.length > 0 ||
        hasCustomGuestName ||
        tasksCount > 0 ||
        sessionsCount > 0 ||
        flashcardsCount > 0 ||
        pagesCount > 0 ||
        routineCount > 0 ||
        chatsCount > 0;

    if (!hasAnyMeaningfulChange) return null;

    return {
        targetUid,
        guestData: safeGuest,
        guestMutations: safeMutations,
        guestChats: syncableGuestChats,
        summary: {
            guestUserName,
            cloudUserName,
            nameChanged,
            tasksCount,
            sessionsCount,
            flashcardsCount,
            pagesCount,
            routineCount,
            chatsCount,
            settingsChanged,
            mutationsCount: safeMutations.length,
        },
    };
}

/**
 * Merges confirmed guest/offline edits into the authenticated user's cloud account state
 * using field-level LWW while protecting explicitly edited guest fields (such as display name)
 * from being reverted by older Google/cloud metadata.
 */
export function mergeGuestIntoAccountState(
    targetUid: string,
    guestData: Partial<AppDataV1>,
    guestMutations: OutboxTransaction[],
    accountState: Partial<AppDataV1> | null | undefined
): GuestMergeExecutionResult {
    const now = Date.now();
    const guestFieldTs: Record<string, number> = { ...(guestData.fieldUpdatedAt || {}) };

    // Ensure every staged guest mutation is reflected in synthetic pending queue & field timestamps
    const syntheticPending: OutboxTransaction[] = guestMutations.map((m) => ({
        ...m,
        timestamp: Number(m.timestamp || guestData.lastUpdated || now),
    }));

    const nameMutation = guestMutations.find(
        (m) => m.type === 'save_profile' && m.entityId === 'userName'
    );
    const guestName = typeof guestData.userName === 'string' ? guestData.userName.trim() : '';
    const hasCustomGuestName = !isDefaultGuestName(guestName);

    if (hasCustomGuestName) {
        const guestNameTs = Math.max(
            Number(guestFieldTs.userName || 0),
            Number(nameMutation?.timestamp || 0),
            Number(guestData.lastUpdated || 0),
            now
        );
        guestFieldTs.userName = guestNameTs;
        if (!syntheticPending.some((tx) => tx.type === 'save_profile')) {
            syntheticPending.push({
                id: 'guest_merge_profile',
                clientCommandId: 'guest_merge_profile_cmd',
                type: 'save_profile',
                entityId: targetUid,
                timestamp: guestNameTs,
                retryCount: 0,
            });
        }
    }

    // Ensure guest entities without explicit mutation entries are still marked dirty for merge
    const queuedTaskIds = new Set(syntheticPending.filter((t) => t.type === 'upsert_task').map((t) => t.entityId));
    for (const t of guestData.tasks || []) {
        if (t?.id && !queuedTaskIds.has(t.id)) {
            syntheticPending.push({
                id: `guest_task_${t.id}`,
                clientCommandId: `guest_task_cmd_${t.id}`,
                type: 'upsert_task',
                entityId: t.id,
                payload: t,
                timestamp: Number(t.updatedAt || guestData.lastUpdated || now),
                retryCount: 0,
            });
        }
    }

    const queuedSessionIds = new Set(syntheticPending.filter((t) => t.type === 'upsert_session').map((t) => t.entityId));
    for (const s of guestData.sessions || []) {
        if (s?.id && !queuedSessionIds.has(s.id)) {
            syntheticPending.push({
                id: `guest_session_${s.id}`,
                clientCommandId: `guest_session_cmd_${s.id}`,
                type: 'upsert_session',
                entityId: s.id,
                payload: s,
                timestamp: Number(s.updatedAt || guestData.lastUpdated || now),
                retryCount: 0,
            });
        }
    }

    const queuedCardIds = new Set(syntheticPending.filter((t) => t.type === 'upsert_flashcard').map((t) => t.entityId));
    for (const c of guestData.flashcards || []) {
        if (c?.id && !queuedCardIds.has(c.id)) {
            syntheticPending.push({
                id: `guest_card_${c.id}`,
                clientCommandId: `guest_card_cmd_${c.id}`,
                type: 'upsert_flashcard',
                entityId: c.id,
                payload: c,
                timestamp: Number(c.updatedAt || guestData.lastUpdated || now),
                retryCount: 0,
            });
        }
    }

    const queuedPageIds = new Set(syntheticPending.filter((t) => t.type === 'upsert_page').map((t) => t.entityId));
    for (const p of guestData.notebookPages || []) {
        if (p?.id && !queuedPageIds.has(p.id)) {
            const parsedTs = typeof p.updatedAt === 'string' ? Date.parse(p.updatedAt) : Number(p.updatedAt || 0);
            syntheticPending.push({
                id: `guest_page_${p.id}`,
                clientCommandId: `guest_page_cmd_${p.id}`,
                type: 'upsert_page',
                entityId: p.id,
                payload: p,
                timestamp: Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : Number(guestData.lastUpdated || now),
                retryCount: 0,
            });
        }
    }

    const normalizedGuest: Partial<AppDataV1> = {
        ...guestData,
        userName: hasCustomGuestName ? guestName : undefined,
        fieldUpdatedAt: guestFieldTs,
        lastUpdated: Math.max(Number(guestData.lastUpdated || 0), now),
    };

    const baseAccount: Partial<AppDataV1> = accountState ? { ...accountState } : {};
    const { state: mergedState, conflicts } = mergeLocalAndCloudStateWithConflicts(
        normalizedGuest,
        baseAccount,
        syntheticPending,
        createEmptyTombstones()
    );

    // Prepare cloud outbox operations for all entities introduced/updated by the guest merge
    const upsertsToEnqueue: Array<Omit<OutboxTransaction, 'id' | 'clientCommandId' | 'timestamp' | 'retryCount'>> = [];

    const accountTaskMap = new Map((baseAccount.tasks || []).map((t) => [t.id, t]));
    for (const task of mergedState.tasks || []) {
        const existing = accountTaskMap.get(task.id);
        if (!existing || JSON.stringify(existing) !== JSON.stringify(task)) {
            upsertsToEnqueue.push({ type: 'upsert_task' as OutboxOpType, entityId: task.id, payload: task });
        }
    }

    const accountSessionMap = new Map((baseAccount.sessions || []).map((s) => [s.id, s]));
    for (const session of mergedState.sessions || []) {
        const existing = accountSessionMap.get(session.id);
        if (!existing || JSON.stringify(existing) !== JSON.stringify(session)) {
            upsertsToEnqueue.push({ type: 'upsert_session' as OutboxOpType, entityId: session.id, payload: session });
        }
    }

    const accountCardMap = new Map((baseAccount.flashcards || []).map((c) => [c.id, c]));
    for (const card of mergedState.flashcards || []) {
        const existing = accountCardMap.get(card.id);
        if (!existing || JSON.stringify(existing) !== JSON.stringify(card)) {
            upsertsToEnqueue.push({ type: 'upsert_flashcard' as OutboxOpType, entityId: card.id, payload: card });
        }
    }

    const accountPageMap = new Map((baseAccount.notebookPages || []).map((p) => [p.id, p]));
    for (const page of mergedState.notebookPages || []) {
        const existing = accountPageMap.get(page.id);
        if (!existing || JSON.stringify(existing) !== JSON.stringify(page)) {
            upsertsToEnqueue.push({ type: 'upsert_page' as OutboxOpType, entityId: page.id, payload: page });
        }
    }

    upsertsToEnqueue.push({
        type: 'save_profile',
        entityId: targetUid,
        payload: {
            userName: mergedState.userName || '',
            xp: mergedState.xp ?? 0,
            routine: mergedState.routine || [],
            routineState: mergedState.routineState || {},
            routineTemplate: mergedState.routineTemplate || [],
            notes: mergedState.notes || {},
            stylusStrokes: (mergedState.stylusStrokes || []).slice(-500),
            logs: (mergedState.logs || []).slice(0, 50),
            moods: mergedState.moods || {},
            studyHoursLog: mergedState.studyHoursLog || {},
            perfectDates: mergedState.perfectDates || {},
            startDate: mergedState.startDate,
            totalDays: mergedState.totalDays,
            subjects: mergedState.subjects || [],
            archivedPlans: mergedState.archivedPlans || [],
            settings: mergedState.settings,
            fieldUpdatedAt: mergedState.fieldUpdatedAt || {},
            subcollectionsMigrated: true,
            lastUpdated: Date.now(),
            schemaVersion: 3,
        },
    });

    return {
        mergedState,
        conflicts,
        upsertsToEnqueue,
    };
}
