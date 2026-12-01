import React, { createContext, useContext, useState, useEffect, ReactNode, useRef, useMemo, useCallback } from 'react';
import {
    SubjectTask,
    LogEntry,
    MoodType,
    DailyRoutineSlot,
    ToastMessage,
    ToastType,
    ConfirmDialogState,
    FirebaseConfig,
    CustomSubject,
    CustomActivityType,
    AppSettings,
    StreamType,
    ArchivedPlan,
    SUBJECT_LISTS,
    getSubjectStyle,
    Flashcard,
    StudySession,
    NotebookPage,
    StylusStroke,
    StreakResult,
    BlockNote,
    TaskStatus,
    GeminiThinkingLevel,
    RoutineSlotState,
    SyncConflictEvent,
} from '../types';
import { TOTAL_DAYS, MOTIVATIONAL_QUOTES, DAILY_ROUTINE } from '../constants';
import { addDays, toIsoString, getDiffDays, getFullShamsiDate, soundFX } from '../utils';
import { StorageManager, AppDataV1 } from '../utils/StorageManager';
import { AppShellSkeleton } from '../components/Skeleton';
import { calculateLevelInfo, getXpReward, XP_REWARDS } from '../utils/xpSystem';
import { buildStudyMinutesByDate, calculateStreak, getLogicalDateKey } from '../utils/streakEngine';
import {
    CLIENT_INSTANCE_ID,
    createMutationId,
    isCloudSyncAllowed,
    isFirestorePermissionDenied,
    mergeLocalAndCloudStateWithConflicts,
    mergeRemoteEntityCollection,
    syncEngine,
} from '../services/syncEngine';
import { backendCache } from '../services/backendApi';
import { backupImportSchema } from '../utils/schemas';
import {
    DEFAULT_FREE_GEMINI_MODEL,
    normalizeGeminiModelId,
    normalizeThinkingLevelForModel,
} from '../utils/aiClient';
import { SynergyCompletionResult } from '../services/synergyBridge';
import {
    getSessionEpoch,
    isSessionTeardownInProgress,
    purgeAccountLocalData,
    registerSessionTeardown,
} from '../utils/sessionIsolation';
import { isHapticsEnabled, setHapticsEnabled } from '../utils/haptics';
import {
    buildPendingGuestMerge,
    mergeGuestIntoAccountState,
    PendingGuestMerge,
} from '../utils/guestMerge';
import {
    clearLocalChats,
    fetchCloudChats,
    loadLocalChats,
    mergeChatSessions,
    sanitizeChatSessionForCloud,
    saveLocalChats,
} from '../services/chatSyncService';

import { collection, doc, limit, onSnapshot, query, Firestore } from 'firebase/firestore';
import { AuthProvider, useAuth } from './AuthContext';
import { ThemeProvider, useTheme } from './ThemeContext';
import { UIProvider, useUIActions, ShowToastOptions } from './UIContext';
import { User } from 'firebase/auth';

interface StoreContextType {
    user: User | null;
    db: Firestore | null;
    userName: string;
    setUserName: (name: string) => void;
    currentDay: number;
    setCurrentDay: (day: number) => void;
    startDate: string;
    setStartDate: (date: string) => void;
    tasks: SubjectTask[];
    toggleTask: (taskId: string) => void;
    addTask: (task: SubjectTask) => void;
    addTasksBatch: (newTasks: SubjectTask[], sourceLabel?: string) => void;
    updateTask: (task: SubjectTask) => void;
    deleteTask: (taskId: string) => void;
    moveTaskToDate: (taskId: string, newIsoDate: string) => void;
    scheduleReview: (taskId: string, daysLater: number) => void;
    updateTaskBlocks: (taskId: string, blocks: BlockNote[]) => void;
    toggleTaskMIT: (taskId: string) => void;
    updateTaskStatus: (taskId: string, status: TaskStatus) => void;
    toggleRoutineSlot: (dayId: number, slotId: number) => void;
    isRoutineSlotCompleted: (dayId: number, slotId: number) => boolean;
    getTasksForDay: (dayId: number) => SubjectTask[];
    getDayDate: (dayId: number) => string;
    getTasksByDate: (isoDate: string) => SubjectTask[];
    getProgress: () => number;
    resetProgress: () => void;
    goToToday: () => void;
    todayDayId: number;
    autoFixDate: () => void;
    shiftIncompleteTasks: () => void;
    rebalancePlan: () => void;
    totalDays: number;
    setTotalDays: (days: number) => void;

    // Sessions & Synergy Bridge
    sessions: StudySession[];
    addStudySession: (session: StudySession) => void;
    deleteStudySession: (sessionId: string) => void;
    completeFocusSynergy: (result: SynergyCompletionResult) => void;
    streakStats: StreakResult;
    studyMinutesByDate: Record<string, number>;

    // Notebook Pages & Stylus
    notebookPages: NotebookPage[];
    createNotebookPage: (page: Omit<NotebookPage, 'id' | 'createdAt' | 'updatedAt'>) => NotebookPage;
    updateNotebookPage: (id: string, updates: Partial<NotebookPage>) => void;
    deleteNotebookPage: (id: string) => void;
    stylusStrokes: StylusStroke[];
    setStylusStrokes: (strokes: StylusStroke[]) => void;

    // Notes
    dailyNotes: Record<string, string>;
    saveDailyNote: (isoDate: string, note: string) => void;
    getDailyNote: (isoDate: string) => string;

    // Backup & Sync
    exportData: () => void;
    importData: (jsonData: string) => boolean;
    syncData: () => Promise<void>;
    loadFromCloud: () => Promise<void>;
    isSyncing: boolean;
    lastSyncTime: number | null;
    syncQueueCount: number;
    deadLetterCount: number;
    retryDeadLetters: () => Promise<void>;
    syncConflicts: SyncConflictEvent[];
    dismissSyncConflict: (id: string) => void;
    clearSyncConflicts: () => void;
    pendingGuestMerge: PendingGuestMerge | null;
    isResolvingGuestMerge: boolean;
    resolveGuestMerge: (decision: 'merge' | 'discard') => Promise<void>;
    fieldUpdatedAt: Record<string, number>;
    cloudStatus: 'disconnected' | 'connected' | 'error';
    cloudError?: string | null;
    userId: string;

    // Demo Mode Management
    hasRealActivity: boolean;
    isDemoActive: boolean;
    dismissDemoMode: () => void;

    // Auth Methods
    authError?: string | null;
    clearAuthError?: () => void;
    login: (u: string, p: string) => Promise<boolean>;
    register: (u: string, p: string, name: string) => Promise<boolean>;
    loginWithGoogle: () => Promise<boolean>;
    resetPassword: (email: string) => Promise<boolean>;
    loginAsGuest: () => Promise<boolean>;
    loginOffline: () => void;
    logout: () => Promise<void>;

    // Firebase Config Management
    firebaseConfig: FirebaseConfig | null;
    updateFirebaseConfig: (config: FirebaseConfig) => void;
    removeFirebaseConfig: () => void;

    // UI State
    darkMode: boolean;
    toggleDarkMode: () => void;
    viewMode: 'normal' | 'compact';
    setViewMode: (mode: 'normal' | 'compact') => void;
    showQuotes: boolean;
    toggleShowQuotes: () => void;
    isTimerOpen: boolean;
    setIsTimerOpen: (isOpen: boolean) => void;
    showConfetti: boolean;
    setShowConfetti: (show: boolean) => void;
    isCommandPaletteOpen: boolean;
    setIsCommandPaletteOpen: (isOpen: boolean) => void;
    isAiPanelOpen: boolean;
    setIsAiPanelOpen: (isOpen: boolean) => void;
    saveStatus: 'saved' | 'saving' | 'error';
    sidebarCollapsed: boolean;
    setSidebarCollapsed: (collapsed: boolean) => void;

    // Settings
    settings: AppSettings;
    updateSettings: (newSettings: Partial<AppSettings>) => void;

    // Gamification
    xp: number;
    addXp: (amount: number) => void;
    level: number;
    currentLevelXp: number;
    xpForNextLevel: number;
    progressPercent: number;
    dailyQuote: string;

    // Data
    auditLog: LogEntry[];
    moods: Record<string, MoodType>;
    setMood: (date: string, mood: MoodType) => void;
    studyHoursLog: Record<string, number>;
    logStudyHours: (date: string, hours: number) => void;
    getStudyHoursForDate: (date: string) => number;
    routineTemplate: DailyRoutineSlot[];
    setRoutineTemplate: (slots: DailyRoutineSlot[]) => void;
    updateRoutineIcon: (slotId: number, newIcon: string) => void;
    resetRoutineToDefault: () => void;
    addRoutineSlot: (slot: DailyRoutineSlot) => void;
    updateRoutineSlot: (slot: DailyRoutineSlot) => void;
    deleteRoutineSlot: (slotId: number) => void;

    // Subjects Management
    subjects: CustomSubject[];
    addSubject: (subject: CustomSubject) => void;
    updateSubject: (subject: CustomSubject) => void;
    deleteSubject: (subjectId: string) => void;
    reorderSubjects: (newOrder: CustomSubject[]) => void;

    // Feedback System
    toasts: ToastMessage[];
    showToast: (message: string, type?: ToastType, options?: ShowToastOptions) => void;
    removeToast: (id: string) => void;
    confirmState: ConfirmDialogState;
    askConfirm: (title: string, message: string, onConfirm: () => void, type?: 'danger' | 'info') => void;
    closeConfirm: () => void;

    // Archive System
    archivedPlans: ArchivedPlan[];
    archiveCurrentPlan: (title: string) => void;
    deleteArchivedPlan: (planId: string) => void;

    // New user onboarding
    isNewUser: boolean;
    setIsNewUser: (v: boolean) => void;

    // Flashcards (Leitner)
    flashcards: Flashcard[];
    addFlashcard: (card: Omit<Flashcard, 'id' | 'boxId' | 'nextReviewDate' | 'createdAt'>) => void;
    reviewFlashcard: (id: string, success: boolean) => void;
    deleteFlashcard: (id: string) => void;
}

export interface StoreSyncStatusContextType {
    saveStatus: 'saved' | 'saving' | 'error';
    isSyncing: boolean;
    syncQueueCount: number;
    deadLetterCount: number;
    lastSyncTime: number | null;
    syncConflicts: SyncConflictEvent[];
}

const DataContext = createContext<Partial<StoreContextType> | undefined>(undefined);
const StoreSyncStatusContext = createContext<StoreSyncStatusContextType | undefined>(undefined);

const DataProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const {
        user,
        userId,
        db,
        firebaseConfig,
        cloudStatus,
        cloudError,
        reportCloudStatus,
        authError,
        clearAuthError,
        login,
        register,
        loginWithGoogle,
        resetPassword,
        loginAsGuest,
        loginOffline,
        logout,
        syncAuthDisplayName,
        updateFirebaseConfig,
        removeFirebaseConfig,
    } = useAuth();
    const { darkMode, viewMode, showQuotes, toggleDarkMode, setDarkMode, setViewMode, setShowQuotes, toggleShowQuotes } =
        useTheme();
    const { showToast, removeToast, askConfirm, closeConfirm, uiStateRef } = useUIActions();

    const detectedStart = toIsoString(new Date());
    const [pendingGuestMerge, setPendingGuestMerge] = useState<PendingGuestMerge | null>(null);
    const [isResolvingGuestMerge, setIsResolvingGuestMerge] = useState(false);

    // --- CORE STATE ---
    const [userName, setUserNameState] = useState('');
    const [currentDay, setCurrentDayState] = useState(1);
    const [todayDayId, setTodayDayId] = useState(1);
    const [startDate, setStartDateState] = useState(detectedStart);
    const [tasks, setTasks] = useState<SubjectTask[]>([]);
    const [completedRoutine, setCompletedRoutine] = useState<string[]>([]);
    const [routineState, setRoutineState] = useState<Record<string, RoutineSlotState>>({});
    const [routineTemplate, setRoutineTemplateState] = useState<DailyRoutineSlot[]>(DAILY_ROUTINE);
    const [dailyNotes, setDailyNotes] = useState<Record<string, string>>({});
    const [subjects, setSubjects] = useState<CustomSubject[]>([]);
    const [totalDays, setTotalDaysState] = useState(TOTAL_DAYS);
    const [archivedPlans, setArchivedPlans] = useState<ArchivedPlan[]>([]);
    const [isNewUser, setIsNewUser] = useState(false);
    const [flashcards, setFlashcards] = useState<Flashcard[]>([]);
    const [sessions, setSessions] = useState<StudySession[]>([]);
    const [notebookPages, setNotebookPages] = useState<NotebookPage[]>([]);
    const [stylusStrokes, setStylusStrokes] = useState<StylusStroke[]>([]);
    const [fieldUpdatedAt, setFieldUpdatedAt] = useState<Record<string, number>>({});

    const [xp, setXp] = useState(0);
    const [auditLog, setAuditLog] = useState<LogEntry[]>([]);
    const [moods, setMoods] = useState<Record<string, MoodType>>({});
    const [studyHoursLog, setStudyHoursLog] = useState<Record<string, number>>({});
    const [perfectDates, setPerfectDates] = useState<Record<string, boolean>>({});

    // Synchronous entity refs prevent stale-closure overwrites when multiple mutations occur in the same tick
    const tasksRef = useRef<SubjectTask[]>(tasks);
    tasksRef.current = tasks;
    const sessionsRef = useRef<StudySession[]>(sessions);
    sessionsRef.current = sessions;
    const flashcardsRef = useRef<Flashcard[]>(flashcards);
    flashcardsRef.current = flashcards;
    const notebookPagesRef = useRef<NotebookPage[]>(notebookPages);
    notebookPagesRef.current = notebookPages;
    const routineStateRef = useRef<Record<string, RoutineSlotState>>(routineState);
    routineStateRef.current = routineState;
    const completedRoutineRef = useRef<string[]>(completedRoutine);
    completedRoutineRef.current = completedRoutine;
    const fieldUpdatedAtRef = useRef<Record<string, number>>(fieldUpdatedAt);
    fieldUpdatedAtRef.current = fieldUpdatedAt;

    // --- SETTINGS ---
    const [stream, setStream] = useState<StreamType>('life');
    const [notifications, setNotifications] = useState<boolean>(true);
    const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
    const soundEnabledRef = useRef<boolean>(soundEnabled);
    soundEnabledRef.current = soundEnabled;
    const [hapticsEnabled, setHapticsEnabledState] = useState<boolean>(() => isHapticsEnabled());
    const [chronotype, setChronotype] = useState<AppSettings['chronotype']>('balanced');
    const [geminiModel, setGeminiModel] = useState<string>(DEFAULT_FREE_GEMINI_MODEL);
    const [geminiThinkingLevel, setGeminiThinkingLevel] = useState<GeminiThinkingLevel>('medium');
    const [bioTheme, setBioTheme] = useState<boolean>(false);
    const [hasUnreadAiMessage, setHasUnreadAiMessage] = useState<boolean>(false);
    const [dayCutoffHour, setDayCutoffHour] = useState<number>(5);
    const [pomodoroWorkMinutes, setPomodoroWorkMinutes] = useState<number>(25);
    const [pomodoroBreakMinutes, setPomodoroBreakMinutes] = useState<number>(5);
    const [dailyCapacityMinutes, setDailyCapacityMinutes] = useState<number>(360);
    const [strictLockEnabled, setStrictLockEnabled] = useState<boolean>(false);
    const [anonymizedLeaderboard, setAnonymizedLeaderboard] = useState<boolean>(false);
    const [targetExamTitle, setTargetExamTitle] = useState<string>('');
    const [targetExamDate, setTargetExamDate] = useState<string>('');
    const [blobatar, setBlobatar] = useState<AppSettings['blobatar']>({ shape: 'boxy', hue: 'auto', expression: 'auto' });
    const [customActivityTypes, setCustomActivityTypes] = useState<CustomActivityType[]>([]);
    const [hiddenActivityTypes, setHiddenActivityTypes] = useState<string[]>([]);

    // --- SYNC & UI STATE ---
    const [isInitialized, setIsInitialized] = useState(false);
    const [isSyncing, setIsSyncing] = useState(false);
    const [lastSyncTime, setLastSyncTime] = useState<number | null>(null);
    const lastSyncTimeRef = useRef<number>(0);
    const [syncQueueCount, setSyncQueueCount] = useState<number>(0);
    const [deadLetterCount, setDeadLetterCount] = useState<number>(0);
    const [syncConflicts, setSyncConflicts] = useState<SyncConflictEvent[]>([]);
    const dismissSyncConflict = useCallback((id: string) => {
        setSyncConflicts((prev) => prev.filter((c) => c.id !== id));
    }, []);
    const clearSyncConflicts = useCallback(() => {
        setSyncConflicts([]);
    }, []);
    const recordSyncConflicts = useCallback(
        (incoming: SyncConflictEvent[]) => {
            if (!incoming || incoming.length === 0) return;
            setSyncConflicts((prev) => [...incoming, ...prev].slice(0, 25));
            const first = incoming[0];
            const message =
                incoming.length === 1
                    ? `تعارض همگام‌سازی در «${first.label}» با جدیدترین تغییر حل شد`
                    : `${incoming.length} تعارض همگام‌سازی با جدیدترین تغییرات فیلدبه‌فیلد حل شد`;
            showToast(message, 'info', { durationMs: 4500 });
        },
        [showToast]
    );

    const stampFields = useCallback((keys: string[], ts = Date.now()) => {
        const next = { ...fieldUpdatedAtRef.current };
        for (const k of keys) next[k] = ts;
        fieldUpdatedAtRef.current = next;
        setFieldUpdatedAt(next);
    }, []);

    const [demoDismissed, setDemoDismissed] = useState<boolean>(() => {
        try {
            return localStorage.getItem(`parsaplan_demo_dismissed_${userId || 'parsaplan_local_user'}`) === '1';
        } catch {
            return false;
        }
    });

    const [isTimerOpen, setIsTimerOpen] = useState(false);
    const [showConfetti, setShowConfetti] = useState(false);
    const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
    const [isAiPanelOpen, setIsAiPanelOpen] = useState(false);
    const [dailyQuote, setDailyQuote] = useState('');
    const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'error'>('saved');
    const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

    const hasRealActivity = useMemo(
        () =>
            tasks.length > 0 ||
            sessions.length > 0 ||
            Object.values(studyHoursLog).some((h) => h > 0) ||
            xp > 0,
        [tasks.length, sessions.length, studyHoursLog, xp]
    );

    const isDemoActive = useMemo(() => !hasRealActivity && !demoDismissed, [hasRealActivity, demoDismissed]);

    const dismissDemoMode = useCallback(() => {
        setDemoDismissed(true);
        try {
            localStorage.setItem(`parsaplan_demo_dismissed_${userId || 'parsaplan_local_user'}`, '1');
        } catch {}
    }, [userId]);

    // Sync demoDismissed flag when active account changes
    useEffect(() => {
        try {
            setDemoDismissed(localStorage.getItem(`parsaplan_demo_dismissed_${userId || 'parsaplan_local_user'}`) === '1');
        } catch {
            setDemoDismissed(false);
        }
    }, [userId]);

    // Derived Streak, Heatmap Minutes, Level
    const studyMinutesByDate = useMemo(
        () => buildStudyMinutesByDate(sessions, studyHoursLog, tasks, dayCutoffHour),
        [sessions, studyHoursLog, tasks, dayCutoffHour]
    );

    const streakStats = useMemo(() => {
        const activeDates = Object.entries(studyMinutesByDate)
            .filter(([, mins]) => mins > 0)
            .map(([dateKey]) => dateKey);
        return calculateStreak(activeDates, new Date(), dayCutoffHour);
    }, [studyMinutesByDate, dayCutoffHour]);

    const { level, currentLevelXp, xpForNextLevel, progressPercent } = calculateLevelInfo(xp);

    const prevLevelRef = useRef(level);
    useEffect(() => {
        if (isInitialized && level > prevLevelRef.current && prevLevelRef.current > 0) {
            showToast(`تبریک! به سطح ${level} رسیدید! 🎉`, 'success');
            logAction('level_up', `ارتقا به سطح ${level}`);
        }
        prevLevelRef.current = level;
    }, [level, isInitialized]);

    const logAction = (action: string, details: string) => {
        const newLog: LogEntry = { id: crypto.randomUUID(), timestamp: Date.now(), action, details };
        setAuditLog((prev) => [newLog, ...prev].slice(0, 50));
    };

    const seedDefaultSubjectsForStream = (targetStream: StreamType): CustomSubject[] => {
        const defaultList = SUBJECT_LISTS[targetStream] || SUBJECT_LISTS['life'];
        return defaultList.map((name) => {
            const style = getSubjectStyle(name);
            return { id: name, name, icon: style.icon, color: style.color };
        });
    };

    const buildSettingsObject = useCallback(
        (_includeLocalKey?: boolean): AppSettings => ({
            darkMode,
            viewMode,
            showQuotes,
            stream,
            notifications,
            soundEnabled,
            hapticsEnabled,
            chronotype,
            language: 'fa',
            geminiModel,
            geminiThinkingLevel,
            bioTheme,
            hasUnreadAiMessage,
            dayCutoffHour,
            pomodoroWorkMinutes,
            pomodoroBreakMinutes,
            dailyCapacityMinutes,
            strictLockEnabled,
            anonymizedLeaderboard,
            targetExamTitle,
            targetExamDate,
            blobatar,
            customActivityTypes,
            hiddenActivityTypes,
        }),
        [
            darkMode,
            viewMode,
            showQuotes,
            stream,
            notifications,
            soundEnabled,
            hapticsEnabled,
            chronotype,
            geminiModel,
            geminiThinkingLevel,
            bioTheme,
            hasUnreadAiMessage,
            dayCutoffHour,
            pomodoroWorkMinutes,
            pomodoroBreakMinutes,
            dailyCapacityMinutes,
            strictLockEnabled,
            anonymizedLeaderboard,
            targetExamTitle,
            targetExamDate,
            blobatar,
            customActivityTypes,
            hiddenActivityTypes,
        ]
    );

    const applySettingsPayload = useCallback(
        (s: Partial<AppSettings> | undefined) => {
            if (!s) return;
            // Product policy: Theme preferences (darkMode/themePreference/themePalette) are strictly device-local
            // and must NEVER be overwritten by cloud or account hydration.
            if (s.viewMode !== undefined) setViewMode(s.viewMode);
            if (s.showQuotes !== undefined) setShowQuotes(Boolean(s.showQuotes));
            if (s.stream) setStream(s.stream);
            if (s.notifications !== undefined) setNotifications(Boolean(s.notifications));
            if (s.soundEnabled !== undefined) {
                const nextSound = Boolean(s.soundEnabled);
                soundEnabledRef.current = nextSound;
                setSoundEnabled(nextSound);
            }
            if (s.hapticsEnabled !== undefined) {
                const nextHaptics = Boolean(s.hapticsEnabled);
                setHapticsEnabledState(nextHaptics);
                setHapticsEnabled(nextHaptics);
            }
            if (s.chronotype !== undefined) setChronotype(s.chronotype);
            const resolvedModel = s.geminiModel ? normalizeGeminiModelId(s.geminiModel) : geminiModel;
            if (s.geminiModel) setGeminiModel(resolvedModel);
            if (s.geminiThinkingLevel) {
                setGeminiThinkingLevel(normalizeThinkingLevelForModel(resolvedModel, s.geminiThinkingLevel));
            } else if (s.geminiModel) {
                setGeminiThinkingLevel((prev) => normalizeThinkingLevelForModel(resolvedModel, prev));
            }
            StorageManager.clearSensitiveLocalState();
            if (s.dayCutoffHour !== undefined) setDayCutoffHour(s.dayCutoffHour);
            if (s.pomodoroWorkMinutes !== undefined) setPomodoroWorkMinutes(s.pomodoroWorkMinutes);
            if (s.pomodoroBreakMinutes !== undefined) setPomodoroBreakMinutes(s.pomodoroBreakMinutes);
            if (s.dailyCapacityMinutes !== undefined) setDailyCapacityMinutes(s.dailyCapacityMinutes);
            if (s.strictLockEnabled !== undefined) setStrictLockEnabled(s.strictLockEnabled);
            if (s.anonymizedLeaderboard !== undefined) setAnonymizedLeaderboard(s.anonymizedLeaderboard);
            if (s.targetExamTitle !== undefined) setTargetExamTitle(s.targetExamTitle);
            if (s.targetExamDate !== undefined) setTargetExamDate(s.targetExamDate);
            if (s.blobatar !== undefined) setBlobatar(s.blobatar);
            if (s.customActivityTypes !== undefined) setCustomActivityTypes(s.customActivityTypes);
            if (s.hiddenActivityTypes !== undefined) setHiddenActivityTypes(s.hiddenActivityTypes);
        },
        [geminiModel, setViewMode, setShowQuotes]
    );

    const activeUserIdRef = useRef<string>(userId || 'parsaplan_local_user');
    const localSessionEpochRef = useRef<number>(getSessionEpoch());
    const snapshotUnsubsRef = useRef<Array<() => void>>([]);
    const suppressNextProfileAutoSyncRef = useRef<boolean>(false);

    const detachSnapshotListeners = useCallback(() => {
        for (const unsub of snapshotUnsubsRef.current) {
            try {
                unsub();
            } catch {
                // Ignore unsubscribe errors during teardown
            }
        }
        snapshotUnsubsRef.current = [];
    }, []);

    const resetInMemoryAccountState = useCallback(() => {
        const start = toIsoString(new Date());
        setUserNameState('');
        tasksRef.current = [];
        setTasks([]);
        completedRoutineRef.current = [];
        setCompletedRoutine([]);
        routineStateRef.current = {};
        setRoutineState({});
        setRoutineTemplateState([]);
        setDailyNotes({});
        setXp(0);
        setAuditLog([]);
        setMoods({});
        setStudyHoursLog({});
        setPerfectDates({});
        setArchivedPlans([]);
        flashcardsRef.current = [];
        setFlashcards([]);
        sessionsRef.current = [];
        setSessions([]);
        notebookPagesRef.current = [];
        setNotebookPages([]);
        setStylusStrokes([]);
        fieldUpdatedAtRef.current = {};
        setFieldUpdatedAt({});
        // Reset account-scoped functional settings (keep device-local theme untouched)
        setStream('life');
        setNotifications(true);
        soundEnabledRef.current = true;
        setSoundEnabled(true);
        setChronotype('balanced');
        setGeminiModel(DEFAULT_FREE_GEMINI_MODEL);
        setGeminiThinkingLevel('medium');
        setHasUnreadAiMessage(false);
        setDayCutoffHour(5);
        setPomodoroWorkMinutes(25);
        setPomodoroBreakMinutes(5);
        setDailyCapacityMinutes(360);
        setStrictLockEnabled(false);
        setAnonymizedLeaderboard(false);
        setTargetExamTitle('');
        setTargetExamDate('');
        setBlobatar({ shape: 'boxy', hue: 'auto', expression: 'auto' });
        setCustomActivityTypes([]);
        setHiddenActivityTypes([]);
        setSubjects(seedDefaultSubjectsForStream('life'));
        setStartDateState(start);
        setTotalDaysState(TOTAL_DAYS);
        setSyncQueueCount(0);
        setDeadLetterCount(0);
        setSyncConflicts([]);
        setPendingGuestMerge(null);
        setIsResolvingGuestMerge(false);
        setLastSyncTime(null);
        lastSyncTimeRef.current = 0;
        setIsNewUser(false);
        setIsInitialized(false);
    }, []);

    // --- APP DATA INITIALIZATION ---
    const cloudSyncActive = isCloudSyncAllowed(db, userId, user);
    useEffect(() => {
        let effectCancelled = false;
        const initApp = async () => {
            const targetUid = userId || 'parsaplan_local_user';
            const initEpoch = getSessionEpoch();
            localSessionEpochRef.current = initEpoch;
            activeUserIdRef.current = targetUid;
            setIsInitialized(false);
            latestSnapshotRef.current = null;
            if (localSaveTimerRef.current) {
                clearTimeout(localSaveTimerRef.current);
                localSaveTimerRef.current = null;
            }
            if (fastFlushTimerRef.current) {
                clearTimeout(fastFlushTimerRef.current);
                fastFlushTimerRef.current = null;
            }
            if (syncTimeoutRef.current) {
                clearTimeout(syncTimeoutRef.current);
                syncTimeoutRef.current = null;
            }

            const isStale = () =>
                effectCancelled ||
                isSessionTeardownInProgress() ||
                getSessionEpoch() !== initEpoch ||
                activeUserIdRef.current !== targetUid;

            try {
                const backupUserId = targetUid;
                const [data, pending, deadLetters] = await Promise.all([
                    StorageManager.load(backupUserId),
                    syncEngine.getQueue(backupUserId),
                    syncEngine.getDeadLetters(backupUserId),
                ]);

                if (isStale()) return;

                // Security invariant (Cross-Account Isolation):
                // Never silently copy parsaplan_local_user data into an authenticated account.
                // (Explicit user-confirmed guest merge flow is added in Milestone 4.)

                if (data) {
                    tasksRef.current = data.tasks || [];
                    setTasks(data.tasks || []);
                    setUserNameState(data.userName || '');
                    completedRoutineRef.current = data.routine || [];
                    setCompletedRoutine(data.routine || []);
                    routineStateRef.current = data.routineState || {};
                    setRoutineState(data.routineState || {});
                    setRoutineTemplateState(data.routineTemplate || []);
                    setDailyNotes(data.notes || {});
                    setXp(data.xp ?? 0);
                    setAuditLog(data.logs || []);
                    setMoods(data.moods || {});
                    setTotalDaysState(data.totalDays || TOTAL_DAYS);
                    setArchivedPlans(data.archivedPlans || []);
                    flashcardsRef.current = data.flashcards || [];
                    setFlashcards(data.flashcards || []);
                    setStudyHoursLog(data.studyHoursLog || {});
                    sessionsRef.current = data.sessions || [];
                    setSessions(data.sessions || []);
                    notebookPagesRef.current = data.notebookPages || [];
                    setNotebookPages(data.notebookPages || []);
                    setStylusStrokes(data.stylusStrokes || []);
                    setPerfectDates(data.perfectDates || {});
                    fieldUpdatedAtRef.current = data.fieldUpdatedAt || {};
                    setFieldUpdatedAt(data.fieldUpdatedAt || {});

                    if (data.subjects && data.subjects.length > 0) {
                        setSubjects(data.subjects);
                    } else {
                        const targetStream = data.settings?.stream || 'life';
                        const defaultSubjects = seedDefaultSubjectsForStream(targetStream);
                        const oldCustoms = data.customSubjects || [];
                        setSubjects([...defaultSubjects, ...oldCustoms]);
                    }

                    // Upgrade legacy empty seed date ('2026-01-31') to today cleanly when workspace has no user tasks/sessions
                    const hasUserActivity = (data.tasks?.length || 0) > 0 || (data.sessions?.length || 0) > 0;
                    const effectiveStart =
                        data.startDate && !(data.startDate === '2026-01-31' && !hasUserActivity)
                            ? data.startDate
                            : detectedStart;
                    setStartDateState(effectiveStart);
                    recalcToday(effectiveStart, data.totalDays || TOTAL_DAYS);

                    applySettingsPayload(data.settings);
                } else {
                    loadDefaultPlan();
                }

                setSyncQueueCount(pending.length);
                setDeadLetterCount(deadLetters.length);

                let effectiveAccountState: Partial<AppDataV1> | null = data ? { ...data } : null;

                // Cloud Hydration on Startup / Cross-Device Login:
                // If authenticated, flush any pending offline changes first, then pull newer cloud state.
                if (isCloudSyncAllowed(db, targetUid, user) && db) {
                    try {
                        if (pending.length > 0 && (typeof navigator === 'undefined' || navigator.onLine)) {
                            const flushRes = await syncEngine.flushOutbox(db, targetUid, user);
                            if (isStale()) return;
                            setSyncQueueCount(flushRes.remaining);
                        }
                        const cloudData = await syncEngine.loadFullState(db, targetUid);
                        if (isStale()) return;
                        if (cloudData) {
                            const [remainingQueue, tombstones] = await Promise.all([
                                syncEngine.getQueue(targetUid),
                                syncEngine.getTombstones(targetUid),
                            ]);
                            if (isStale()) return;
                            const { state: mergedState, conflicts } = mergeLocalAndCloudStateWithConflicts(
                                data,
                                cloudData,
                                remainingQueue,
                                tombstones,
                                {
                                    authoritativeCloudCollections: Boolean(
                                        cloudData.subcollectionsMigrated || Number(cloudData.schemaVersion || 0) >= 3
                                    ),
                                }
                            );
                            effectiveAccountState = mergedState;
                            suppressNextProfileAutoSyncRef.current = true;
                            applyCloudData(mergedState);
                            recordSyncConflicts(conflicts);
                            const cloudTs = Number(mergedState.lastUpdated || cloudData.lastUpdated || Date.now());
                            lastSyncTimeRef.current = cloudTs;
                            setLastSyncTime(cloudTs);
                            await StorageManager.save(mergedState as AppDataV1, backupUserId);
                            cloudPermissionBlockedRef.current = false;
                            reportCloudStatus('connected');
                        }
                    } catch (cloudErr) {
                        if (isStale()) return;
                        if (isFirestorePermissionDenied(cloudErr)) {
                            handleCloudPermissionError('StartupHydrate', cloudErr);
                        } else {
                            console.warn('[StartupHydrate] Failed to pull initial cloud state:', cloudErr);
                        }
                    }

                    // Explicit Guest -> Authenticated Merge Detection (NEVER auto-merge silently):
                    // If the user made offline/guest edits before logging in, surface GuestMergeModal.
                    try {
                        const [guestData, guestMutations, guestChats] = await Promise.all([
                            StorageManager.load('parsaplan_local_user'),
                            syncEngine.getGuestMutations(),
                            loadLocalChats('parsaplan_local_user'),
                        ]);
                        if (isStale()) return;
                        const pendingMerge = buildPendingGuestMerge(
                            targetUid,
                            guestData,
                            guestMutations,
                            effectiveAccountState,
                            user?.displayName,
                            guestChats
                        );
                        if (pendingMerge) {
                            setPendingGuestMerge(pendingMerge);
                        } else {
                            setPendingGuestMerge(null);
                        }

                        // Seed display name from Auth provider ONLY for accounts without a saved userName
                        // and without a pending guest display name edit.
                        const hasSavedAccountName = Boolean(effectiveAccountState?.userName?.trim());
                        const hasPendingGuestName = Boolean(pendingMerge?.summary.guestUserName);
                        if (!hasSavedAccountName && !hasPendingGuestName && user?.displayName?.trim()) {
                            suppressNextProfileAutoSyncRef.current = true;
                            setUserNameState(user.displayName.trim().slice(0, 80));
                        }
                    } catch (guestCheckErr) {
                        console.warn('[StartupHydrate] Guest merge check skipped:', guestCheckErr);
                    }
                } else {
                    setPendingGuestMerge(null);
                }
            } catch (error) {
                if (isStale()) return;
                console.error('Error during app initialization, loading defaults:', error);
                loadDefaultPlan();
            }

            if (isStale()) return;
            setDailyQuote(MOTIVATIONAL_QUOTES[Math.floor(Math.random() * MOTIVATIONAL_QUOTES.length)]);
            setIsInitialized(true);

            // Create rolling backup lazily after mount to avoid blocking initial UI render
            const backupUid = targetUid;
            setTimeout(() => {
                if (getSessionEpoch() !== initEpoch || isSessionTeardownInProgress() || activeUserIdRef.current !== backupUid) {
                    return;
                }
                StorageManager.createBackup(backupUid).catch(() => {});
            }, 1500);
        };

        if (userId) initApp();
        return () => {
            effectCancelled = true;
        };
    }, [userId, db, cloudSyncActive]);

    const loadDefaultPlan = () => {
        const start = toIsoString(new Date());
        setUserNameState('');
        setStartDateState(start);
        tasksRef.current = [];
        setTasks([]);
        completedRoutineRef.current = [];
        setCompletedRoutine([]);
        routineStateRef.current = {};
        setRoutineState({});
        setDailyNotes({});
        setXp(0);
        setAuditLog([]);
        setMoods({});
        setStudyHoursLog({});
        setPerfectDates({});
        setArchivedPlans([]);
        flashcardsRef.current = [];
        setFlashcards([]);
        sessionsRef.current = [];
        setSessions([]);
        notebookPagesRef.current = [];
        setNotebookPages([]);
        setStylusStrokes([]);
        fieldUpdatedAtRef.current = {};
        setFieldUpdatedAt({});
        setRoutineTemplateState([]);
        setSubjects(seedDefaultSubjectsForStream('life'));
        setIsNewUser(true);
        recalcToday(start, TOTAL_DAYS);
    };

    const buildDataSnapshot = useCallback(
        (includeLocalKey = false) => ({
            tasks,
            userName,
            routine: completedRoutine,
            routineState,
            routineTemplate,
            notes: dailyNotes,
            xp,
            logs: auditLog,
            moods,
            studyHoursLog,
            startDate,
            totalDays,
            subjects,
            archivedPlans,
            flashcards,
            sessions,
            notebookPages,
            stylusStrokes,
            perfectDates,
            fieldUpdatedAt,
            subcollectionsMigrated: true,
            settings: buildSettingsObject(includeLocalKey),
            lastUpdated: Date.now(),
        }),
        [
            tasks,
            userName,
            completedRoutine,
            routineState,
            routineTemplate,
            dailyNotes,
            xp,
            auditLog,
            moods,
            studyHoursLog,
            startDate,
            totalDays,
            subjects,
            archivedPlans,
            flashcards,
            sessions,
            notebookPages,
            stylusStrokes,
            perfectDates,
            fieldUpdatedAt,
            buildSettingsObject,
        ]
    );

    // --- LOCAL PERSISTENCE (FAST AUTO-SAVE + PAGEHIDE FLUSH SO REFRESH NEVER LOSES STATE) ---
    const localSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const latestSnapshotRef = useRef<ReturnType<typeof buildDataSnapshot> | null>(null);
    latestSnapshotRef.current = isInitialized && !isSessionTeardownInProgress() ? buildDataSnapshot(false) : null;

    // Register synchronous session teardown handler BEFORE signOut or account switch
    useEffect(() => {
        return registerSessionTeardown(() => {
            if (localSaveTimerRef.current) {
                clearTimeout(localSaveTimerRef.current);
                localSaveTimerRef.current = null;
            }
            if (fastFlushTimerRef.current) {
                clearTimeout(fastFlushTimerRef.current);
                fastFlushTimerRef.current = null;
            }
            if (syncTimeoutRef.current) {
                clearTimeout(syncTimeoutRef.current);
                syncTimeoutRef.current = null;
            }
            detachSnapshotListeners();
            latestSnapshotRef.current = null;
            localSessionEpochRef.current = getSessionEpoch();
            resetInMemoryAccountState();
        });
    }, [detachSnapshotListeners, resetInMemoryAccountState]);

    useEffect(() => {
        if (!isInitialized || isSessionTeardownInProgress()) return;
        const targetUid = userId || 'parsaplan_local_user';
        if (activeUserIdRef.current !== targetUid) return;
        const saveEpoch = getSessionEpoch();
        let cancelled = false;
        setSaveStatus('saving');
        if (localSaveTimerRef.current) clearTimeout(localSaveTimerRef.current);
        localSaveTimerRef.current = setTimeout(() => {
            if (
                cancelled ||
                isSessionTeardownInProgress() ||
                getSessionEpoch() !== saveEpoch ||
                activeUserIdRef.current !== targetUid
            ) {
                return;
            }
            StorageManager.save(buildDataSnapshot(false), targetUid).then((ok) => {
                if (!cancelled && !isSessionTeardownInProgress() && getSessionEpoch() === saveEpoch) {
                    setSaveStatus(ok ? 'saved' : 'error');
                }
            });
        }, 45);
        return () => {
            cancelled = true;
            if (localSaveTimerRef.current) clearTimeout(localSaveTimerRef.current);
        };
    }, [buildDataSnapshot, isInitialized, userId]);

    useEffect(() => {
        if (!isInitialized) return;
        const targetUid = userId || 'parsaplan_local_user';
        const flushLocalNow = () => {
            if (isSessionTeardownInProgress() || activeUserIdRef.current !== targetUid) return;
            if (latestSnapshotRef.current) {
                void StorageManager.save(latestSnapshotRef.current, targetUid);
            }
        };
        const onVisChange = () => {
            if (document.visibilityState === 'hidden') flushLocalNow();
        };
        window.addEventListener('pagehide', flushLocalNow);
        window.addEventListener('beforeunload', flushLocalNow);
        document.addEventListener('visibilitychange', onVisChange);
        return () => {
            window.removeEventListener('pagehide', flushLocalNow);
            window.removeEventListener('beforeunload', flushLocalNow);
            document.removeEventListener('visibilitychange', onVisChange);
        };
    }, [isInitialized, userId]);

    // Fast background outbox flush helper so task completions/edits sync to Firestore within ~150ms
    const fastFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const scheduleFastCloudFlush = useCallback(() => {
        if (isSessionTeardownInProgress()) return;
        if (!isCloudSyncAllowed(db, userId, user) || !db || cloudPermissionBlockedRef.current) return;
        const targetUid = userId;
        const flushEpoch = getSessionEpoch();
        if (fastFlushTimerRef.current) clearTimeout(fastFlushTimerRef.current);
        fastFlushTimerRef.current = setTimeout(async () => {
            if (
                isSessionTeardownInProgress() ||
                getSessionEpoch() !== flushEpoch ||
                activeUserIdRef.current !== targetUid
            ) {
                return;
            }
            if (!db || !isCloudSyncAllowed(db, targetUid, user) || cloudPermissionBlockedRef.current) return;
            if (typeof navigator !== 'undefined' && !navigator.onLine) return;
            const res = await syncEngine.flushOutbox(db, targetUid, user);
            if (isSessionTeardownInProgress() || getSessionEpoch() !== flushEpoch) return;
            setSyncQueueCount(res.remaining);
            if (res.permissionDenied) {
                handleCloudPermissionError('FastFlush');
                return;
            }
            if (res.flushed > 0) {
                cloudPermissionBlockedRef.current = false;
                reportCloudStatus('connected');
                const ts = Date.now();
                lastSyncTimeRef.current = ts;
                setLastSyncTime(ts);
                // Drain follow-up mutations enqueued mid-flight while the previous batch was committing
                if (res.remaining > 0) {
                    scheduleFastCloudFlush();
                }
            }
        }, 120);
    }, [db, userId, user, reportCloudStatus]);

    // --- AUTO-SYNC PROFILE METADATA + INCREMENTAL OUTBOX FLUSH (HIGH-SCALE ARCHITECTURE) ---
    const syncTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const cloudPermissionBlockedRef = useRef(false);
    const permissionToastShownRef = useRef(false);

    const handleCloudPermissionError = useCallback(
        (source: string, error?: unknown) => {
            const wasBlocked = cloudPermissionBlockedRef.current;
            cloudPermissionBlockedRef.current = true;
            const diagnosticMsg =
                'قوانین امنیتی Firestore در پروژه فایربیس شما هنوز منتشر نشده است (permission-denied). فایل firestore.rules را در کنسول فایربیس Publish کنید.';
            reportCloudStatus('error', diagnosticMsg);
            if (!wasBlocked) {
                console.warn(`[${source}] Firestore permission-denied — staying in local mode until rules are published.`, error);
            }
            if (!permissionToastShownRef.current) {
                permissionToastShownRef.current = true;
                showToast(
                    'همگام‌سازی ابری به دلیل محدودیت قوانین Firestore متوقف شد. قوانین firestore.rules را در کنسول فایربیس منتشر کنید؛ فعلاً اطلاعات شما محلی ذخیره می‌شود.',
                    'warning'
                );
            }
        },
        [reportCloudStatus, showToast]
    );

    useEffect(() => {
        cloudPermissionBlockedRef.current = false;
        permissionToastShownRef.current = false;
        backendCache.clear();
    }, [userId]);

    const profileSignature = useMemo(
        () =>
            JSON.stringify({
                userName,
                xp,
                completedRoutine,
                routineState,
                routineTemplate,
                dailyNotes,
                stylusStrokesCount: stylusStrokes.length,
                moods,
                studyHoursLog,
                perfectDates,
                startDate,
                totalDays,
                subjects,
                archivedPlans,
                settings: buildSettingsObject(false),
            }),
        [
            userName,
            xp,
            completedRoutine,
            routineState,
            routineTemplate,
            dailyNotes,
            stylusStrokes.length,
            moods,
            studyHoursLog,
            perfectDates,
            startDate,
            totalDays,
            subjects,
            archivedPlans,
            buildSettingsObject,
        ]
    );

    useEffect(() => {
        if (!isInitialized || isSessionTeardownInProgress() || !isCloudSyncAllowed(db, userId, user) || !db) return;
        // Skip only the single render triggered by applying a remote snapshot (never drop user edits for 2.5s)
        if (suppressNextProfileAutoSyncRef.current) {
            suppressNextProfileAutoSyncRef.current = false;
            return;
        }

        const targetUid = userId;
        const syncEpoch = getSessionEpoch();
        if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);

        syncTimeoutRef.current = setTimeout(async () => {
            if (
                isSessionTeardownInProgress() ||
                getSessionEpoch() !== syncEpoch ||
                activeUserIdRef.current !== targetUid
            ) {
                return;
            }
            await syncEngine.enqueue(targetUid, {
                type: 'save_profile',
                entityId: targetUid,
                payload: {
                    userName,
                    xp,
                    routine: completedRoutine,
                    routineState: routineStateRef.current,
                    routineTemplate,
                    notes: dailyNotes,
                    stylusStrokes: stylusStrokes.slice(-500),
                    logs: auditLog.slice(0, 50),
                    moods,
                    studyHoursLog,
                    perfectDates,
                    startDate,
                    totalDays,
                    subjects,
                    archivedPlans,
                    settings: buildSettingsObject(false),
                    fieldUpdatedAt: fieldUpdatedAtRef.current,
                    subcollectionsMigrated: true,
                    lastUpdated: Date.now(),
                    schemaVersion: 3,
                },
            });

            if (cloudPermissionBlockedRef.current || (typeof navigator !== 'undefined' && !navigator.onLine)) {
                const q = await syncEngine.getQueue(targetUid);
                setSyncQueueCount(q.length);
                return;
            }

            const res = await syncEngine.flushOutbox(db, targetUid, user);
            if (isSessionTeardownInProgress() || getSessionEpoch() !== syncEpoch) return;
            setSyncQueueCount(res.remaining);
            const dead = await syncEngine.getDeadLetters(targetUid);
            setDeadLetterCount(dead.length);
            if (res.permissionDenied) {
                handleCloudPermissionError('AutoSync');
                return;
            }
            if (res.flushed > 0) {
                cloudPermissionBlockedRef.current = false;
                reportCloudStatus('connected');
                const ts = Date.now();
                lastSyncTimeRef.current = ts;
                setLastSyncTime(ts);
            }
        }, 800);

        return () => {
            if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);
        };
    }, [profileSignature, isInitialized, db, userId, user, handleCloudPermissionError, reportCloudStatus]);

    // --- ONLINE RECONNECT FLUSH ---
    useEffect(() => {
        const handleOnline = async () => {
            if (isSessionTeardownInProgress() || !isCloudSyncAllowed(db, userId, user) || !db || cloudPermissionBlockedRef.current) return;
            const res = await syncEngine.flushOutbox(db, userId, user);
            setSyncQueueCount(res.remaining);
            const dead = await syncEngine.getDeadLetters(userId);
            setDeadLetterCount(dead.length);
            if (res.permissionDenied) {
                handleCloudPermissionError('OnlineReconnect');
                return;
            }
            if (res.flushed > 0) {
                reportCloudStatus('connected');
                showToast(`${res.flushed} تغییر آفلاین با ابر همگام‌سازی شد ☁️`, 'success');
            }
        };
        window.addEventListener('online', handleOnline);
        const unsubscribePeer = syncEngine.subscribeToPeerSync((msg) => {
            if (msg.userId === userId && (msg.type === 'outbox_updated' || msg.type === 'flush_completed')) {
                setSyncQueueCount(msg.count);
            }
        });
        return () => {
            window.removeEventListener('online', handleOnline);
            unsubscribePeer();
        };
    }, [db, userId, user, showToast, handleCloudPermissionError, reportCloudStatus]);

    // --- REAL-TIME FIRESTORE LISTENERS (Profile + Tasks Subcollection + Sessions Subcollection) ---
    useEffect(() => {
        if (!isCloudSyncAllowed(db, userId, user) || !db) return;
        const listenerEpoch = getSessionEpoch();
        const listenerUid = userId;
        const isStaleListener = () =>
            isSessionTeardownInProgress() ||
            getSessionEpoch() !== listenerEpoch ||
            activeUserIdRef.current !== listenerUid;

        const handleListenerError = (label: string) => (error: unknown) => {
            if (isStaleListener()) return;
            if (isFirestorePermissionDenied(error)) {
                handleCloudPermissionError(label, error);
                return;
            }
            console.warn(`[${label}]:`, error);
        };

        // 1. Root Profile & Settings Listener
        const unsubProfile = onSnapshot(
            doc(db, 'users', listenerUid),
            async (docSnap) => {
                if (isStaleListener()) return;
                cloudPermissionBlockedRef.current = false;
                reportCloudStatus('connected');
                if (!docSnap.exists() || docSnap.metadata?.hasPendingWrites) return;
                const data = docSnap.data() as Partial<AppDataV1> & { lastClientId?: string };
                if (data.lastClientId === CLIENT_INSTANCE_ID) return;
                const remoteLastUpdated = Number(data.lastUpdated || 0);
                const localLastUpdated = lastSyncTimeRef.current || 0;
                if (remoteLastUpdated >= localLastUpdated) {
                    const [pendingQueue, tombstones, localSaved] = await Promise.all([
                        syncEngine.getQueue(listenerUid),
                        syncEngine.getTombstones(listenerUid),
                        StorageManager.load(listenerUid),
                    ]);
                    if (isStaleListener()) return;
                    const currentLocal: Partial<AppDataV1> = {
                        ...(localSaved || {}),
                        tasks: tasksRef.current,
                        sessions: sessionsRef.current,
                        flashcards: flashcardsRef.current,
                        notebookPages: notebookPagesRef.current,
                        routine: completedRoutineRef.current,
                        routineState: routineStateRef.current,
                        fieldUpdatedAt: fieldUpdatedAtRef.current,
                    };
                    // Profile doc does not carry authoritative subcollections; preserve live subcollection arrays
                    const remoteProfileOnly: Partial<AppDataV1> = {
                        ...data,
                        tasks: tasksRef.current,
                        sessions: sessionsRef.current,
                        flashcards: flashcardsRef.current,
                        notebookPages: notebookPagesRef.current,
                    };
                    const { state: merged, conflicts } = mergeLocalAndCloudStateWithConflicts(
                        currentLocal,
                        remoteProfileOnly,
                        pendingQueue,
                        tombstones
                    );
                    suppressNextProfileAutoSyncRef.current = true;
                    applyCloudData(merged);
                    recordSyncConflicts(conflicts);
                    lastSyncTimeRef.current = Math.max(remoteLastUpdated, localLastUpdated);
                    setLastSyncTime(lastSyncTimeRef.current);
                }
            },
            handleListenerError('Firestore Profile Listener')
        );

        // 2. Real-Time Tasks Subcollection Listener (handles remote creates, updates, toggles, and deletions)
        const unsubTasks = onSnapshot(
            query(collection(db, 'users', listenerUid, 'tasks'), limit(1500)),
            async (querySnap) => {
                if (isStaleListener()) return;
                if (querySnap.metadata?.hasPendingWrites) return;
                cloudPermissionBlockedRef.current = false;
                reportCloudStatus('connected');

                const remoteTasks: SubjectTask[] = [];
                querySnap.forEach((d) => remoteTasks.push(d.data() as SubjectTask));
                const remoteRemovedIds = new Set<string>();
                if (typeof querySnap.docChanges === 'function') {
                    for (const change of querySnap.docChanges()) {
                        if (change.type === 'removed') remoteRemovedIds.add(change.doc.id);
                    }
                }

                const [pendingQueue, tombstones] = await Promise.all([
                    syncEngine.getQueue(listenerUid),
                    syncEngine.getTombstones(listenerUid),
                ]);
                if (isStaleListener()) return;

                const { items, conflicts, changed } = mergeRemoteEntityCollection<SubjectTask>(
                    'task',
                    tasksRef.current,
                    remoteTasks,
                    remoteRemovedIds,
                    pendingQueue,
                    tombstones
                );
                if (changed) {
                    tasksRef.current = items;
                    setTasks(items);
                    const ts = Date.now();
                    lastSyncTimeRef.current = Math.max(lastSyncTimeRef.current, ts);
                    setLastSyncTime(lastSyncTimeRef.current);
                }
                recordSyncConflicts(conflicts);
            },
            handleListenerError('Firestore Tasks Listener')
        );

        // 3. Real-Time Study Sessions Subcollection Listener
        const unsubSessions = onSnapshot(
            query(collection(db, 'users', listenerUid, 'sessions'), limit(1500)),
            async (querySnap) => {
                if (isStaleListener()) return;
                if (querySnap.metadata?.hasPendingWrites) return;
                const remoteSessions: StudySession[] = [];
                querySnap.forEach((d) => remoteSessions.push(d.data() as StudySession));
                const remoteRemovedIds = new Set<string>();
                if (typeof querySnap.docChanges === 'function') {
                    for (const change of querySnap.docChanges()) {
                        if (change.type === 'removed') remoteRemovedIds.add(change.doc.id);
                    }
                }

                const [pendingQueue, tombstones] = await Promise.all([
                    syncEngine.getQueue(listenerUid),
                    syncEngine.getTombstones(listenerUid),
                ]);
                if (isStaleListener()) return;

                const { items, conflicts, changed } = mergeRemoteEntityCollection<StudySession>(
                    'session',
                    sessionsRef.current,
                    remoteSessions,
                    remoteRemovedIds,
                    pendingQueue,
                    tombstones
                );
                if (changed) {
                    sessionsRef.current = items;
                    setSessions(items);
                    const ts = Date.now();
                    lastSyncTimeRef.current = Math.max(lastSyncTimeRef.current, ts);
                    setLastSyncTime(lastSyncTimeRef.current);
                }
                recordSyncConflicts(conflicts);
            },
            handleListenerError('Firestore Sessions Listener')
        );

        // 4. Real-Time Flashcards Subcollection Listener
        const unsubFlashcards = onSnapshot(
            query(collection(db, 'users', listenerUid, 'flashcards'), limit(500)),
            async (querySnap) => {
                if (isStaleListener()) return;
                if (querySnap.metadata?.hasPendingWrites) return;
                const remoteCards: Flashcard[] = [];
                querySnap.forEach((d) => remoteCards.push(d.data() as Flashcard));
                const remoteRemovedIds = new Set<string>();
                if (typeof querySnap.docChanges === 'function') {
                    for (const change of querySnap.docChanges()) {
                        if (change.type === 'removed') remoteRemovedIds.add(change.doc.id);
                    }
                }

                const [pendingQueue, tombstones] = await Promise.all([
                    syncEngine.getQueue(listenerUid),
                    syncEngine.getTombstones(listenerUid),
                ]);
                if (isStaleListener()) return;

                const { items, conflicts, changed } = mergeRemoteEntityCollection<Flashcard>(
                    'flashcard',
                    flashcardsRef.current,
                    remoteCards,
                    remoteRemovedIds,
                    pendingQueue,
                    tombstones
                );
                if (changed) {
                    flashcardsRef.current = items;
                    setFlashcards(items);
                    const ts = Date.now();
                    lastSyncTimeRef.current = Math.max(lastSyncTimeRef.current, ts);
                    setLastSyncTime(lastSyncTimeRef.current);
                }
                recordSyncConflicts(conflicts);
            },
            handleListenerError('Firestore Flashcards Listener')
        );

        // 5. Real-Time Notebook Pages Subcollection Listener
        const unsubPages = onSnapshot(
            query(collection(db, 'users', listenerUid, 'pages'), limit(300)),
            async (querySnap) => {
                if (isStaleListener()) return;
                if (querySnap.metadata?.hasPendingWrites) return;
                const remotePages: NotebookPage[] = [];
                querySnap.forEach((d) => remotePages.push(d.data() as NotebookPage));
                const remoteRemovedIds = new Set<string>();
                if (typeof querySnap.docChanges === 'function') {
                    for (const change of querySnap.docChanges()) {
                        if (change.type === 'removed') remoteRemovedIds.add(change.doc.id);
                    }
                }

                const [pendingQueue, tombstones] = await Promise.all([
                    syncEngine.getQueue(listenerUid),
                    syncEngine.getTombstones(listenerUid),
                ]);
                if (isStaleListener()) return;

                const { items, conflicts, changed } = mergeRemoteEntityCollection<NotebookPage>(
                    'page',
                    notebookPagesRef.current,
                    remotePages,
                    remoteRemovedIds,
                    pendingQueue,
                    tombstones
                );
                if (changed) {
                    notebookPagesRef.current = items;
                    setNotebookPages(items);
                    const ts = Date.now();
                    lastSyncTimeRef.current = Math.max(lastSyncTimeRef.current, ts);
                    setLastSyncTime(lastSyncTimeRef.current);
                }
                recordSyncConflicts(conflicts);
            },
            handleListenerError('Firestore Pages Listener')
        );

        const activeUnsubs = [unsubProfile, unsubTasks, unsubSessions, unsubFlashcards, unsubPages];
        snapshotUnsubsRef.current = activeUnsubs;
        return () => {
            for (const unsub of activeUnsubs) {
                try {
                    unsub();
                } catch {
                    // Ignore
                }
            }
            if (snapshotUnsubsRef.current === activeUnsubs) {
                snapshotUnsubsRef.current = [];
            }
        };
    }, [db, userId, user, handleCloudPermissionError, reportCloudStatus, recordSyncConflicts]);

    const applyCloudData = (data: Partial<AppDataV1>) => {
        if (data.tasks) {
            tasksRef.current = data.tasks;
            setTasks(data.tasks);
        }
        if (data.userName) setUserNameState(data.userName);
        if (data.routine) {
            completedRoutineRef.current = data.routine;
            setCompletedRoutine(data.routine);
        }
        if (data.routineState) {
            routineStateRef.current = data.routineState;
            setRoutineState(data.routineState);
        }
        if (data.routineTemplate) setRoutineTemplateState(data.routineTemplate);
        if (data.notes) setDailyNotes(data.notes);
        if (data.stylusStrokes) setStylusStrokes(data.stylusStrokes);
        if (data.xp !== undefined) setXp(data.xp);
        if (data.moods) setMoods(data.moods);
        if (data.totalDays) setTotalDaysState(data.totalDays);
        if (data.subjects) setSubjects(data.subjects);
        if (data.archivedPlans) setArchivedPlans(data.archivedPlans);
        if (data.flashcards) {
            flashcardsRef.current = data.flashcards;
            setFlashcards(data.flashcards);
        }
        if (data.studyHoursLog) setStudyHoursLog(data.studyHoursLog);
        if (data.sessions) {
            sessionsRef.current = data.sessions;
            setSessions(data.sessions);
        }
        if (data.notebookPages) {
            notebookPagesRef.current = data.notebookPages;
            setNotebookPages(data.notebookPages);
        }
        if (data.perfectDates) setPerfectDates(data.perfectDates);
        if (data.fieldUpdatedAt) {
            fieldUpdatedAtRef.current = data.fieldUpdatedAt;
            setFieldUpdatedAt(data.fieldUpdatedAt);
        }
        if (data.startDate) {
            setStartDateState(data.startDate);
            recalcToday(data.startDate, data.totalDays || totalDays);
        }
        applySettingsPayload(data.settings);
    };

    const syncData = async () => {
        if (!isCloudSyncAllowed(db, userId, user) || !db) {
            showToast('برای همگام‌سازی ابری وارد حساب آنلاین خود شوید (حالت فعلی: محلی)', 'warning');
            return;
        }
        setIsSyncing(true);
        cloudPermissionBlockedRef.current = false;
        permissionToastShownRef.current = false;
        try {
            const flushRes = await syncEngine.flushOutbox(db, userId, user);
            if (flushRes.permissionDenied) {
                handleCloudPermissionError('ManualSync');
                return;
            }
            const snapshot = buildDataSnapshot(false);
            const syncedTs = await syncEngine.syncFullState(db, userId, snapshot);
            reportCloudStatus('connected');
            lastSyncTimeRef.current = syncedTs;
            setLastSyncTime(syncedTs);
            setSyncQueueCount(0);
            const dead = await syncEngine.getDeadLetters(userId);
            setDeadLetterCount(dead.length);
            showToast('اطلاعات با موفقیت در فضای ابری ذخیره شد ☁️', 'success');
        } catch (e) {
            if (isFirestorePermissionDenied(e)) {
                handleCloudPermissionError('ManualSync', e);
            } else {
                console.warn('[ManualSync] Cloud sync error:', e);
                showToast('خطا در اتصال به سرور — تغییرات در صف آفلاین ذخیره ماندند', 'error');
            }
        } finally {
            setIsSyncing(false);
        }
    };

    const retryDeadLetters = async () => {
        if (!isCloudSyncAllowed(db, userId, user) || !db) {
            showToast('ابتدا وارد حساب آنلاین خود شوید', 'warning');
            return;
        }
        setIsSyncing(true);
        cloudPermissionBlockedRef.current = false;
        permissionToastShownRef.current = false;
        try {
            const res = await syncEngine.retryDeadLetters(db, userId, user);
            setSyncQueueCount(res.remaining);
            const dead = await syncEngine.getDeadLetters(userId);
            setDeadLetterCount(dead.length);
            if (res.permissionDenied) {
                handleCloudPermissionError('RetryDeadLetters');
            } else if (dead.length === 0) {
                reportCloudStatus('connected');
                showToast('تمامی موارد ناموفق همگام‌سازی مجدد و ارسال شدند ✅', 'success');
            } else {
                showToast(`همگام‌سازی انجام شد؛ ${dead.length} مورد همچنان خطا دارد`, 'warning');
            }
        } finally {
            setIsSyncing(false);
        }
    };

    const loadFromCloud = async () => {
        if (!isCloudSyncAllowed(db, userId, user) || !db) {
            showToast('ابتدا وارد حساب آنلاین خود شوید', 'warning');
            return;
        }
        setIsSyncing(true);
        cloudPermissionBlockedRef.current = false;
        permissionToastShownRef.current = false;
        try {
            const data = await syncEngine.loadFullState(db, userId);
            reportCloudStatus('connected');
            if (data) {
                suppressNextProfileAutoSyncRef.current = true;
                applyCloudData(data);
                const ts = Number(data.lastUpdated || Date.now());
                lastSyncTimeRef.current = ts;
                setLastSyncTime(ts);
                showToast('اطلاعات از سرور دریافت شد', 'success');
            } else {
                showToast('هیچ اطلاعاتی در سرور یافت نشد', 'warning');
            }
        } catch (e) {
            if (isFirestorePermissionDenied(e)) {
                handleCloudPermissionError('LoadFromCloud', e);
            } else {
                console.warn('[LoadFromCloud] Cloud fetch error:', e);
                showToast('خطا در دریافت اطلاعات', 'error');
            }
        } finally {
            setIsSyncing(false);
        }
    };

    // --- LOGIC HELPERS ---
    const isGuestSession = () => !userId || userId === 'parsaplan_local_user' || !isCloudSyncAllowed(db, userId, user);

    const resolveGuestMerge = useCallback(
        async (decision: 'merge' | 'discard') => {
            const pending = pendingGuestMerge;
            if (!pending || isResolvingGuestMerge) return;
            const targetUid = pending.targetUid;
            const resolveEpoch = getSessionEpoch();
            setIsResolvingGuestMerge(true);
            try {
                if (decision === 'merge') {
                    const currentAccountSnapshot = buildDataSnapshot(false);
                    const { mergedState, conflicts, upsertsToEnqueue } = mergeGuestIntoAccountState(
                        targetUid,
                        pending.guestData,
                        pending.guestMutations,
                        currentAccountSnapshot
                    );
                    if (isSessionTeardownInProgress() || getSessionEpoch() !== resolveEpoch) return;

                    suppressNextProfileAutoSyncRef.current = true;
                    applyCloudData(mergedState);
                    recordSyncConflicts(conflicts);

                    await StorageManager.save(mergedState as AppDataV1, targetUid);

                    const allUpserts = [...upsertsToEnqueue];
                    if (pending.guestChats && pending.guestChats.length > 0) {
                        const existingAccountChats = await loadLocalChats(targetUid);
                        const mergedChats = mergeChatSessions(
                            pending.guestChats,
                            existingAccountChats,
                            [],
                            undefined
                        );
                        await saveLocalChats(targetUid, mergedChats);
                        const guestChatIds = new Set(pending.guestChats.map((c) => c.id));
                        for (const mergedChat of mergedChats) {
                            if (guestChatIds.has(mergedChat.id)) {
                                allUpserts.push({
                                    type: 'upsert_chat',
                                    entityId: mergedChat.id,
                                    payload: sanitizeChatSessionForCloud(mergedChat),
                                });
                            }
                        }
                    }

                    if (mergedState.userName?.trim()) {
                        void syncAuthDisplayName(mergedState.userName.trim());
                    }

                    if (isCloudSyncAllowed(db, targetUid, user) && db && allUpserts.length > 0) {
                        const count = await syncEngine.enqueueMany(targetUid, allUpserts);
                        setSyncQueueCount(count);
                        if (typeof navigator === 'undefined' || navigator.onLine) {
                            const flushRes = await syncEngine.flushOutbox(db, targetUid, user);
                            if (!isSessionTeardownInProgress() && getSessionEpoch() === resolveEpoch) {
                                setSyncQueueCount(flushRes.remaining);
                                if (flushRes.permissionDenied) {
                                    handleCloudPermissionError('GuestMerge');
                                } else if (flushRes.flushed > 0) {
                                    const ts = Date.now();
                                    lastSyncTimeRef.current = ts;
                                    setLastSyncTime(ts);
                                    reportCloudStatus('connected');
                                }
                            }
                        }
                    }

                    await StorageManager.clearAll('parsaplan_local_user');
                    await clearLocalChats('parsaplan_local_user');
                    await syncEngine.clearGuestMutations();
                    showToast('تغییرات حالت آفلاین با حساب شما ادغام و همگام‌سازی شد ☁️', 'success');
                } else {
                    await StorageManager.clearAll('parsaplan_local_user');
                    await clearLocalChats('parsaplan_local_user');
                    await syncEngine.clearGuestMutations();
                    if (!userName.trim() && user?.displayName?.trim()) {
                        suppressNextProfileAutoSyncRef.current = true;
                        setUserNameState(user.displayName.trim().slice(0, 80));
                    }
                    showToast('داده‌های حالت مهمان پاک‌سازی شد و اطلاعات حساب شما حفظ گردید', 'info');
                }
                setPendingGuestMerge(null);
            } catch (err) {
                console.error('[GuestMerge] Resolution failed:', err);
                showToast('خطا در پردازش داده‌های مهمان — لطفاً دوباره تلاش کنید', 'error');
            } finally {
                setIsResolvingGuestMerge(false);
            }
        },
        [
            pendingGuestMerge,
            isResolvingGuestMerge,
            buildDataSnapshot,
            recordSyncConflicts,
            syncAuthDisplayName,
            db,
            user,
            userName,
            handleCloudPermissionError,
            reportCloudStatus,
            showToast,
        ]
    );

    const setUserName = (name: string) => {
        const trimmed = name.trim().slice(0, 80);
        if (!trimmed) return;
        const now = Date.now();
        setUserNameState(trimmed);
        stampFields(['userName'], now);
        const targetUid = userId || 'parsaplan_local_user';
        if (isInitialized && !isSessionTeardownInProgress() && activeUserIdRef.current === targetUid) {
            const immediateSnapshot: AppDataV1 = {
                ...buildDataSnapshot(false),
                tasks: tasksRef.current,
                sessions: sessionsRef.current,
                flashcards: flashcardsRef.current,
                notebookPages: notebookPagesRef.current,
                routine: completedRoutineRef.current,
                routineState: routineStateRef.current,
                userName: trimmed,
                fieldUpdatedAt: { ...fieldUpdatedAtRef.current, userName: now },
                lastUpdated: now,
            };
            void StorageManager.save(immediateSnapshot, targetUid);
        }
        if (isGuestSession()) {
            void syncEngine.recordGuestMutation({
                type: 'save_profile',
                entityId: 'userName',
                payload: { userName: trimmed, updatedAt: now },
            });
        } else if (isCloudSyncAllowed(db, userId, user)) {
            void syncAuthDisplayName(trimmed);
            const nextFieldUpdatedAt = { ...fieldUpdatedAtRef.current, userName: now };
            syncEngine
                .enqueue(userId, {
                    type: 'save_profile',
                    entityId: userId,
                    payload: {
                        userName: trimmed,
                        fieldUpdatedAt: nextFieldUpdatedAt,
                        lastUpdated: now,
                        schemaVersion: 3,
                        subcollectionsMigrated: true,
                    },
                })
                .then((c) => {
                    setSyncQueueCount(c);
                    scheduleFastCloudFlush();
                });
        }
        showToast('نام ذخیره شد', 'success');
    };
    const setTotalDays = (days: number) => {
        if (days >= 7 && days <= 60) {
            setTotalDaysState(days);
            stampFields(['totalDays']);
        }
    };
    const setCurrentDay = (day: number) => {
        if (day >= 1 && day <= totalDays) setCurrentDayState(day);
    };
    const goToToday = () => {
        setCurrentDay(todayDayId);
        showToast('بازگشت به امروز', 'info');
    };

    const setStartDate = (newStartDate: string) => {
        const now = Date.now();
        setStartDateState(newStartDate);
        stampFields(['startDate'], now);
        const updatedTasks: SubjectTask[] = [];
        const nextTasks = tasksRef.current.map((t) => {
            if (t.dayId > 0 && !t.isCustom) {
                const updated: SubjectTask = {
                    ...t,
                    date: toIsoString(addDays(newStartDate, t.dayId - 1)),
                    updatedAt: now,
                    version: (typeof t.version === 'number' ? t.version : 0) + 1,
                    clientMutationId: createMutationId(),
                };
                updatedTasks.push(updated);
                return updated;
            }
            return t;
        });
        tasksRef.current = nextTasks;
        setTasks(nextTasks);
        if (updatedTasks.length > 0 && isCloudSyncAllowed(db, userId, user)) {
            syncEngine
                .enqueueMany(
                    userId,
                    updatedTasks.map((t) => ({ type: 'upsert_task' as const, entityId: t.id, payload: t }))
                )
                .then((c) => {
                    setSyncQueueCount(c);
                    scheduleFastCloudFlush();
                });
        }
        recalcToday(newStartDate);
        showToast('تاریخ شروع تغییر کرد', 'success');
    };

    const autoFixDate = () => setStartDate(toIsoString(new Date()));

    const recalcToday = (start: string, days?: number) => {
        const effectiveTotalDays = days ?? totalDays;
        const todayStr = getLogicalDateKey(new Date(), dayCutoffHour);
        const dayDiff = getDiffDays(start, todayStr);
        const detectedDay = dayDiff + 1;
        let targetDay = 1;
        if (detectedDay >= 1 && detectedDay <= effectiveTotalDays) targetDay = detectedDay;
        else if (detectedDay > effectiveTotalDays) targetDay = effectiveTotalDays;
        setTodayDayId(targetDay);
        setCurrentDayState(targetDay);
    };

    const addXp = useCallback((amount: number) => setXp((prev) => Math.max(0, prev + amount)), []);

    // --- SESSIONS & SYNERGY BRIDGE ---
    const addStudySession = (session: StudySession) => {
        const now = Date.now();
        const stamped: StudySession = {
            ...session,
            updatedAt: session.updatedAt || now,
            version: (typeof session.version === 'number' ? session.version : 0) + 1,
            clientMutationId: createMutationId(),
        };
        const nextSessions = [stamped, ...sessionsRef.current];
        sessionsRef.current = nextSessions;
        setSessions((prev) => [stamped, ...prev]);
        if (isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_session', entityId: stamped.id, payload: stamped }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        } else {
            void syncEngine.recordGuestMutation({ type: 'upsert_session', entityId: stamped.id, payload: stamped });
        }
    };

    const deleteStudySession = (sessionId: string) => {
        sessionsRef.current = sessionsRef.current.filter((s) => s.id !== sessionId);
        setSessions((prev) => prev.filter((s) => s.id !== sessionId));
        if (isCloudSyncAllowed(db, userId, user)) {
            void syncEngine.recordTombstone(userId, 'sessions', sessionId);
            syncEngine.enqueue(userId, { type: 'delete_session', entityId: sessionId }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        }
    };

    const completeFocusSynergy = useCallback(
        (result: SynergyCompletionResult) => {
            const now = Date.now();
            const stampedSession: StudySession = {
                ...result.session,
                updatedAt: result.session.updatedAt || now,
                version: (typeof result.session.version === 'number' ? result.session.version : 0) + 1,
                clientMutationId: createMutationId(),
            };
            sessionsRef.current = [stampedSession, ...sessionsRef.current];
            setSessions((prev) => [stampedSession, ...prev]);

            const dateKey = stampedSession.logicalDate;
            setStudyHoursLog((prev) => {
                const currentHours = prev[dateKey] || 0;
                return {
                    ...prev,
                    [dateKey]: Math.round((currentHours + result.addedMinutes / 60) * 100) / 100,
                };
            });

            if (result.updatedTask) {
                const existingTask = tasksRef.current.find((t) => t.id === result.updatedTask!.id);
                const uTask: SubjectTask = {
                    ...result.updatedTask,
                    updatedAt: now,
                    version: (typeof existingTask?.version === 'number' ? existingTask.version : 0) + 1,
                    clientMutationId: createMutationId(),
                };
                tasksRef.current = tasksRef.current.map((t) => (t.id === uTask.id ? uTask : t));
                setTasks((prev) => prev.map((t) => (t.id === uTask.id ? uTask : t)));
                if (isCloudSyncAllowed(db, userId, user)) {
                    syncEngine.enqueue(userId, { type: 'upsert_task', entityId: uTask.id, payload: uTask }).then((c) => {
                        setSyncQueueCount(c);
                        scheduleFastCloudFlush();
                    });
                } else {
                    void syncEngine.recordGuestMutation({ type: 'upsert_task', entityId: uTask.id, payload: uTask });
                }
            }

            if (result.xpEarned > 0) {
                addXp(result.xpEarned);
            }

            if (isCloudSyncAllowed(db, userId, user)) {
                syncEngine
                    .enqueue(userId, {
                        type: 'upsert_session',
                        entityId: stampedSession.id,
                        payload: stampedSession,
                    })
                    .then((c) => {
                        setSyncQueueCount(c);
                        scheduleFastCloudFlush();
                    });
            } else {
                void syncEngine.recordGuestMutation({
                    type: 'upsert_session',
                    entityId: stampedSession.id,
                    payload: stampedSession,
                });
            }

            logAction('focus_session', `${stampedSession.subjectName}: ${result.addedMinutes} دقیقه تمرکز`);
        },
        [db, userId, user, addXp, scheduleFastCloudFlush]
    );

    // --- NOTEBOOK PAGES ---
    const createNotebookPage = (pageInput: Omit<NotebookPage, 'id' | 'createdAt' | 'updatedAt'>): NotebookPage => {
        const now = new Date().toISOString();
        const page: NotebookPage = {
            ...pageInput,
            id: crypto.randomUUID(),
            createdAt: now,
            updatedAt: now,
            version: 1,
            clientMutationId: createMutationId(),
        };
        notebookPagesRef.current = [...notebookPagesRef.current, page];
        setNotebookPages((prev) => [...prev, page]);
        if (isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_page', entityId: page.id, payload: page }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        } else {
            void syncEngine.recordGuestMutation({ type: 'upsert_page', entityId: page.id, payload: page });
        }
        return page;
    };

    const updateNotebookPage = (id: string, updates: Partial<NotebookPage>) => {
        const nowIso = new Date().toISOString();
        let target: NotebookPage | undefined;
        const nextPages = notebookPagesRef.current.map((p) => {
            if (p.id !== id) return p;
            target = {
                ...p,
                ...updates,
                updatedAt: nowIso,
                version: (typeof p.version === 'number' ? p.version : 0) + 1,
                clientMutationId: createMutationId(),
            };
            return target;
        });
        if (!target) return;
        notebookPagesRef.current = nextPages;
        const updatedTarget = target;
        setNotebookPages((prev) => prev.map((p) => (p.id === id ? updatedTarget : p)));
        if (isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_page', entityId: id, payload: updatedTarget }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        } else {
            void syncEngine.recordGuestMutation({ type: 'upsert_page', entityId: id, payload: updatedTarget });
        }
    };

    const deleteNotebookPage = (id: string) => {
        const toRemove = new Set<string>([id]);
        let changed = true;
        while (changed) {
            changed = false;
            for (const p of notebookPagesRef.current) {
                if (p.parentId && toRemove.has(p.parentId) && !toRemove.has(p.id)) {
                    toRemove.add(p.id);
                    changed = true;
                }
            }
        }
        notebookPagesRef.current = notebookPagesRef.current.filter((p) => !toRemove.has(p.id));
        setNotebookPages((prev) => prev.filter((p) => !toRemove.has(p.id)));
        if (isCloudSyncAllowed(db, userId, user)) {
            Array.from(toRemove).forEach((pageId) => {
                void syncEngine.recordTombstone(userId, 'pages', pageId);
            });
            syncEngine
                .enqueueMany(
                    userId,
                    Array.from(toRemove).map((pageId) => ({ type: 'delete_page' as const, entityId: pageId }))
                )
                .then((c) => {
                    setSyncQueueCount(c);
                    scheduleFastCloudFlush();
                });
        }
    };

    // --- ARCHIVE ---
    const archiveCurrentPlan = (title: string) => {
        const now = Date.now();
        const currentTasks = tasksRef.current;
        const archivedTaskIds = currentTasks.map((t) => t.id).filter(Boolean);
        const endDate = toIsoString(addDays(startDate, totalDays - 1));
        const completedCount = currentTasks.filter((t) => t.isCompleted).length;
        const newArchive: ArchivedPlan = {
            id: crypto.randomUUID(),
            title: title || `برنامه ${getFullShamsiDate(new Date(startDate))}`,
            startDate,
            endDate,
            totalTasks: currentTasks.length,
            completedTasks: completedCount,
            tasks: [...currentTasks],
            stream,
        };
        const nextArchivedPlans = [newArchive, ...archivedPlans];

        tasksRef.current = [];
        completedRoutineRef.current = [];
        routineStateRef.current = {};
        stampFields(['archivedPlans', 'routine', 'notes', 'moods'], now);

        setArchivedPlans(nextArchivedPlans);
        logAction('archive_plan', `آرشیو برنامه: ${newArchive.title}`);
        setTasks([]);
        setCompletedRoutine([]);
        setRoutineState({});
        setDailyNotes({});
        setMoods({});

        const targetUid = userId || 'parsaplan_local_user';
        const archivedSnapshot: AppDataV1 = {
            ...buildDataSnapshot(false),
            tasks: [],
            routine: [],
            routineState: {},
            notes: {},
            moods: {},
            archivedPlans: nextArchivedPlans,
            fieldUpdatedAt: fieldUpdatedAtRef.current,
            lastUpdated: now,
        };
        void StorageManager.save(archivedSnapshot, targetUid);

        if (isCloudSyncAllowed(db, userId, user)) {
            void syncEngine.recordTombstonesBatch(userId, 'tasks', archivedTaskIds).then(async () => {
                const ops = [
                    ...archivedTaskIds.map((taskId) => ({ type: 'delete_task' as const, entityId: taskId })),
                    {
                        type: 'save_profile' as const,
                        entityId: userId,
                        payload: {
                            ...archivedSnapshot,
                            subcollectionsMigrated: true,
                            schemaVersion: 3,
                        },
                    },
                ];
                const c = await syncEngine.enqueueMany(userId, ops);
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        } else {
            void syncEngine.recordGuestMutation({
                type: 'save_profile',
                entityId: 'archive_plan',
                payload: { archiveId: newArchive.id, updatedAt: now },
            });
        }

        showToast('برنامه با موفقیت آرشیو شد', 'success');
    };
    const deleteArchivedPlan = (planId: string) => {
        setArchivedPlans((prev) => prev.filter((p) => p.id !== planId));
        showToast('حذف شد', 'info');
    };

    // --- FLASHCARDS (Leitner System) ---
    const addFlashcard = (cardData: Omit<Flashcard, 'id' | 'boxId' | 'nextReviewDate' | 'createdAt'>) => {
        const now = Date.now();
        const newCard: Flashcard = {
            ...cardData,
            id: crypto.randomUUID(),
            boxId: 1,
            createdAt: toIsoString(new Date()),
            nextReviewDate: toIsoString(addDays(new Date(), 1)),
            updatedAt: now,
            version: 1,
            clientMutationId: createMutationId(),
        };
        flashcardsRef.current = [...flashcardsRef.current, newCard];
        setFlashcards((prev) => [...prev, newCard]);
        if (isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_flashcard', entityId: newCard.id, payload: newCard }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        } else {
            void syncEngine.recordGuestMutation({ type: 'upsert_flashcard', entityId: newCard.id, payload: newCard });
        }
        showToast('به جعبه لایتنر اضافه شد (جعبه ۱)', 'success');
        addXp(10);
    };

    const reviewFlashcard = (id: string, success: boolean) => {
        const now = Date.now();
        let updatedCard: Flashcard | undefined;
        let xpGain = 0;
        let toastMsg = '';
        let toastType: ToastType = 'success';

        const nextCards = flashcardsRef.current.map((c) => {
            if (c.id === id) {
                let newBox = c.boxId;
                let daysToNext = 1;

                if (success) {
                    newBox = c.boxId < 5 ? c.boxId + 1 : 5;
                    const intervals: Record<number, number> = { 1: 1, 2: 2, 3: 4, 4: 8, 5: 15 };
                    daysToNext = intervals[newBox] || 1;
                    xpGain = 15;
                    toastMsg = `کارت به جعبه ${newBox} منتقل شد`;
                    toastType = 'success';
                } else {
                    newBox = 1;
                    daysToNext = 1;
                    toastMsg = 'کارت به جعبه ۱ برگشت';
                    toastType = 'warning';
                }

                updatedCard = {
                    ...c,
                    boxId: newBox,
                    lastReviewedDate: toIsoString(new Date()),
                    nextReviewDate: toIsoString(addDays(new Date(), daysToNext)),
                    updatedAt: now,
                    version: (typeof c.version === 'number' ? c.version : 0) + 1,
                    clientMutationId: createMutationId(),
                };
                return updatedCard;
            }
            return c;
        });
        if (!updatedCard) return;
        const committedCard = updatedCard;
        flashcardsRef.current = nextCards;
        setFlashcards((prev) => prev.map((c) => (c.id === id ? committedCard : c)));
        if (xpGain > 0) addXp(xpGain);
        if (toastMsg) showToast(toastMsg, toastType);
        if (isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_flashcard', entityId: id, payload: committedCard }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        }
    };

    const deleteFlashcard = (id: string) => {
        flashcardsRef.current = flashcardsRef.current.filter((c) => c.id !== id);
        setFlashcards((prev) => prev.filter((c) => c.id !== id));
        if (isCloudSyncAllowed(db, userId, user)) {
            void syncEngine.recordTombstone(userId, 'flashcards', id);
            syncEngine.enqueue(userId, { type: 'delete_flashcard', entityId: id }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        }
        showToast('کارت مرور حذف شد', 'info');
    };

    // --- TASKS ---
    const ensureSubjectsExist = useCallback((candidateNames: string[]) => {
        const cleaned = Array.from(new Set(candidateNames.map((n) => n.trim()).filter(Boolean)));
        if (cleaned.length === 0) return;
        setSubjects((prev) => {
            const existing = new Set(prev.map((s) => s.name));
            const additions = cleaned
                .filter((name) => !existing.has(name))
                .map((name) => {
                    const style = getSubjectStyle(name);
                    return { id: name, name, icon: style.icon, color: style.color };
                });
            return additions.length > 0 ? [...prev, ...additions] : prev;
        });
    }, []);

    const normalizeTaskPayload = useCallback(
        (task: SubjectTask): SubjectTask => {
            const now = Date.now();
            let finalDate = task.date;
            if (!finalDate && task.dayId > 0) {
                finalDate = toIsoString(addDays(startDate, task.dayId - 1));
            }
            if (!finalDate) {
                finalDate = getDayDate(currentDay);
            }
            const syncedDayId = Math.max(1, getDiffDays(startDate, finalDate) + 1);
            return {
                ...task,
                subject: (task.subject || 'شخصی').trim(),
                date: finalDate,
                dayId: task.dayId && task.dayId > 0 && !task.date ? task.dayId : syncedDayId,
                id: task.id || crypto.randomUUID(),
                status: task.status || (task.isCompleted ? 'completed' : 'todo'),
                priority: task.priority || 'medium',
                durationMinutes: task.durationMinutes ?? 60,
                blocks: task.blocks || [],
                updatedAt: task.updatedAt || now,
                version: typeof task.version === 'number' && task.version >= 1 ? task.version : 1,
                clientMutationId: task.clientMutationId || createMutationId(),
            };
        },
        [startDate, currentDay]
    );

    const addTask = (task: SubjectTask) => {
        const newTask = normalizeTaskPayload(task);
        ensureSubjectsExist([newTask.subject]);
        tasksRef.current = [...tasksRef.current, newTask];
        setTasks((prev) => [...prev, newTask]);
        if (isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_task', entityId: newTask.id, payload: newTask }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        } else {
            void syncEngine.recordGuestMutation({ type: 'upsert_task', entityId: newTask.id, payload: newTask });
        }
        logAction('add_task', `افزودن تسک: ${newTask.subject}`);
        showToast('تسک اضافه شد', 'success');
    };

    const addTasksBatch = (incomingTasks: SubjectTask[], sourceLabel = 'افزودن خودکار') => {
        if (!incomingTasks || incomingTasks.length === 0) return;
        const normalizedList = incomingTasks.map(normalizeTaskPayload);
        ensureSubjectsExist(normalizedList.map((t) => t.subject));
        tasksRef.current = [...tasksRef.current, ...normalizedList];
        setTasks((prev) => [...prev, ...normalizedList]);
        if (isCloudSyncAllowed(db, userId, user)) {
            syncEngine
                .enqueueMany(
                    userId,
                    normalizedList.map((t) => ({ type: 'upsert_task' as const, entityId: t.id, payload: t }))
                )
                .then((c) => {
                    setSyncQueueCount(c);
                    scheduleFastCloudFlush();
                });
        } else {
            normalizedList.forEach((t) => {
                void syncEngine.recordGuestMutation({ type: 'upsert_task', entityId: t.id, payload: t });
            });
        }
        logAction('batch_add_tasks', `${sourceLabel}: ${normalizedList.length} تسک`);
        showToast(`${normalizedList.length} تسک اضافه شد`, 'success');
    };

    const updateTask = (updatedTask: SubjectTask) => {
        const now = Date.now();
        let finalDate = updatedTask.date;
        let finalDayId = updatedTask.dayId;
        const oldTask = tasksRef.current.find((t) => t.id === updatedTask.id);
        if (oldTask && oldTask.dayId !== updatedTask.dayId && updatedTask.dayId > 0) {
            finalDate = toIsoString(addDays(startDate, updatedTask.dayId - 1));
        } else if (finalDate) {
            finalDayId = Math.max(1, getDiffDays(startDate, finalDate) + 1);
        }
        const normalized: SubjectTask = {
            ...updatedTask,
            dayId: finalDayId,
            date: finalDate,
            status: updatedTask.isCompleted ? 'completed' : updatedTask.status === 'completed' ? 'todo' : updatedTask.status || 'todo',
            updatedAt: now,
            version: (typeof oldTask?.version === 'number' ? oldTask.version : typeof updatedTask.version === 'number' ? updatedTask.version : 0) + 1,
            clientMutationId: createMutationId(),
        };
        tasksRef.current = tasksRef.current.map((t) => (t.id === updatedTask.id ? normalized : t));
        setTasks((prev) => prev.map((t) => (t.id === updatedTask.id ? normalized : t)));
        if (isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_task', entityId: normalized.id, payload: normalized }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        } else {
            void syncEngine.recordGuestMutation({ type: 'upsert_task', entityId: normalized.id, payload: normalized });
        }
        logAction('update_task', `ویرایش: ${updatedTask.subject}`);
    };

    const deleteTask = (taskId: string) => {
        const taskIndex = tasksRef.current.findIndex((t) => t.id === taskId);
        if (taskIndex === -1) return;
        const deletedTask = tasksRef.current[taskIndex];

        tasksRef.current = tasksRef.current.filter((t) => t.id !== taskId);
        setTasks((prev) => prev.filter((t) => t.id !== taskId));
        if (isCloudSyncAllowed(db, userId, user)) {
            void syncEngine.recordTombstone(userId, 'tasks', taskId);
            syncEngine.enqueue(userId, { type: 'delete_task', entityId: taskId }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        }
        logAction('delete_task', `حذف: ${deletedTask.subject}`);

        showToast(`«${deletedTask.topic || deletedTask.subject}» حذف شد`, 'warning', {
            durationMs: 4500,
            action: {
                label: 'بازگردانی',
                onClick: () => {
                    const restoredTask: SubjectTask = {
                        ...deletedTask,
                        updatedAt: Date.now(),
                        version: (typeof deletedTask.version === 'number' ? deletedTask.version : 0) + 1,
                        clientMutationId: createMutationId(),
                    };
                    if (!tasksRef.current.some((t) => t.id === restoredTask.id)) {
                        const nextRef = [...tasksRef.current];
                        nextRef.splice(Math.min(taskIndex, nextRef.length), 0, restoredTask);
                        tasksRef.current = nextRef;
                    }
                    setTasks((prev) => {
                        if (prev.some((t) => t.id === restoredTask.id)) return prev;
                        const next = [...prev];
                        const insertAt = Math.min(taskIndex, next.length);
                        next.splice(insertAt, 0, restoredTask);
                        return next;
                    });
                    if (isCloudSyncAllowed(db, userId, user)) {
                        void syncEngine.clearTombstone(userId, 'tasks', restoredTask.id);
                        syncEngine
                            .enqueue(userId, { type: 'upsert_task', entityId: restoredTask.id, payload: restoredTask })
                            .then((c) => {
                                setSyncQueueCount(c);
                                scheduleFastCloudFlush();
                            });
                    }
                    logAction('restore_task', `بازگردانی: ${restoredTask.subject}`);
                    showToast('بازگردانی شد', 'success', { durationMs: 1800 });
                },
            },
        });
    };

    const toggleTask = (taskId: string) => {
        const now = Date.now();
        let completedDateToCheck: string | null = null;
        let wasCompleted = false;
        let xpDelta = 0;
        let toggledTask: SubjectTask | undefined;

        const nextTasks = tasksRef.current.map((t) => {
            if (t.id === taskId) {
                const newState = !t.isCompleted;
                wasCompleted = newState;
                completedDateToCheck = t.date;
                let rewardType: keyof typeof XP_REWARDS = 'COMPLETE_TASK';
                if (t.studyType === 'exam') rewardType = 'COMPLETE_EXAM';
                else if (t.studyType === 'analysis' || t.studyType === 'review') rewardType = 'COMPLETE_ANALYSIS';

                const reward = getXpReward(rewardType, streakStats.currentStreak);
                xpDelta = newState ? reward : -reward;
                toggledTask = {
                    ...t,
                    isCompleted: newState,
                    status: newState ? ('completed' as TaskStatus) : ('todo' as TaskStatus),
                    updatedAt: now,
                    version: (typeof t.version === 'number' ? t.version : 0) + 1,
                    clientMutationId: createMutationId(),
                };
                return toggledTask;
            }
            return t;
        });

        if (!toggledTask) return;
        const committedTask = toggledTask;
        tasksRef.current = nextTasks;
        setTasks((prev) => prev.map((t) => (t.id === taskId ? committedTask : t)));

        if (xpDelta !== 0) addXp(xpDelta);
        if (soundEnabledRef.current) {
            if (wasCompleted) {
                soundFX.playSuccess();
            } else {
                soundFX.playClick();
            }
        }

        if (isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_task', entityId: committedTask.id, payload: committedTask }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        } else {
            void syncEngine.recordGuestMutation({ type: 'upsert_task', entityId: committedTask.id, payload: committedTask });
        }

        // Award PERFECT_DAY_BONUS once per date when all tasks on that date become completed
        if (wasCompleted && completedDateToCheck && !perfectDates[completedDateToCheck]) {
            const dayTasks = nextTasks.filter((t) => t.date === completedDateToCheck);
            if (dayTasks.length >= 2 && dayTasks.every((t) => t.isCompleted)) {
                setPerfectDates((prev) => ({ ...prev, [completedDateToCheck!]: true }));
                addXp(XP_REWARDS.PERFECT_DAY_BONUS);
                showToast(`پاداش روز کامل! +${XP_REWARDS.PERFECT_DAY_BONUS} XP 🏆`, 'success');
                setShowConfetti(true);
            }
        }
    };

    const updateTaskBlocks = (taskId: string, blocks: BlockNote[]) => {
        const now = Date.now();
        let updated: SubjectTask | undefined;
        const nextTasks = tasksRef.current.map((t) => {
            if (t.id === taskId) {
                updated = {
                    ...t,
                    blocks,
                    updatedAt: now,
                    version: (typeof t.version === 'number' ? t.version : 0) + 1,
                    clientMutationId: createMutationId(),
                };
                return updated;
            }
            return t;
        });
        if (!updated) return;
        const committed = updated;
        tasksRef.current = nextTasks;
        setTasks((prev) => prev.map((t) => (t.id === taskId ? committed : t)));
        if (isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_task', entityId: taskId, payload: committed }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        }
    };

    const toggleTaskMIT = (taskId: string) => {
        const now = Date.now();
        let updated: SubjectTask | undefined;
        const nextTasks = tasksRef.current.map((t) => {
            if (t.id === taskId) {
                updated = {
                    ...t,
                    isMIT: !t.isMIT,
                    updatedAt: now,
                    version: (typeof t.version === 'number' ? t.version : 0) + 1,
                    clientMutationId: createMutationId(),
                };
                return updated;
            }
            return t;
        });
        if (!updated) return;
        const committed = updated;
        tasksRef.current = nextTasks;
        setTasks((prev) => prev.map((t) => (t.id === taskId ? committed : t)));
        if (isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_task', entityId: taskId, payload: committed }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        }
    };

    const updateTaskStatus = (taskId: string, status: TaskStatus) => {
        const now = Date.now();
        let targetTask: SubjectTask | undefined;
        let xpDelta = 0;
        let becameCompleted = false;
        const nextTasks = tasksRef.current.map((t) => {
            if (t.id !== taskId) return t;
            const isCompleted = status === 'completed';
            if (isCompleted !== t.isCompleted) {
                const reward = getXpReward('COMPLETE_TASK', streakStats.currentStreak);
                xpDelta = isCompleted ? reward : -reward;
                becameCompleted = isCompleted;
            }
            const res: SubjectTask = {
                ...t,
                status,
                isCompleted,
                updatedAt: now,
                version: (typeof t.version === 'number' ? t.version : 0) + 1,
                clientMutationId: createMutationId(),
            };
            targetTask = res;
            return res;
        });
        if (!targetTask) return;
        const committed = targetTask;
        tasksRef.current = nextTasks;
        setTasks((prev) => prev.map((t) => (t.id === taskId ? committed : t)));
        if (xpDelta !== 0) addXp(xpDelta);
        if (becameCompleted && soundEnabledRef.current) soundFX.playSuccess();

        if (isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_task', entityId: taskId, payload: committed }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        } else {
            void syncEngine.recordGuestMutation({ type: 'upsert_task', entityId: taskId, payload: committed });
        }
    };

    const moveTaskToDate = (taskId: string, newIsoDate: string) => {
        const now = Date.now();
        let targetTask: SubjectTask | undefined;
        const nextTasks = tasksRef.current.map((t) => {
            if (t.id === taskId) {
                const res: SubjectTask = {
                    ...t,
                    date: newIsoDate,
                    dayId: 0,
                    isCustom: true,
                    updatedAt: now,
                    version: (typeof t.version === 'number' ? t.version : 0) + 1,
                    clientMutationId: createMutationId(),
                };
                targetTask = res;
                return res;
            }
            return t;
        });
        if (!targetTask) return;
        const committed = targetTask;
        tasksRef.current = nextTasks;
        setTasks((prev) => prev.map((t) => (t.id === taskId ? committed : t)));

        if (isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_task', entityId: taskId, payload: committed }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        } else {
            void syncEngine.recordGuestMutation({ type: 'upsert_task', entityId: taskId, payload: committed });
        }
        showToast('تسک منتقل شد', 'success');
    };

    const scheduleReview = (taskId: string, daysLater: number) => {
        const task = tasksRef.current.find((t) => t.id === taskId);
        if (!task) return;
        const reviewDate = addDays(task.date, daysLater);
        const reviewTask: SubjectTask = {
            ...task,
            id: crypto.randomUUID(),
            date: toIsoString(reviewDate),
            dayId: 0,
            isCustom: true,
            isCompleted: false,
            status: 'todo',
            studyType: 'review',
            topic: `مرور: ${task.topic}`,
            updatedAt: Date.now(),
            version: 1,
            clientMutationId: createMutationId(),
        };
        addTask(reviewTask);
        showToast(`مرور برای ${daysLater} روز دیگر تنظیم شد`, 'success');
    };

    const shiftIncompleteTasks = () => {
        askConfirm('انتقال به فردا', 'تسک‌های انجام نشده امروز به فردا منتقل شوند؟', () => {
            const now = Date.now();
            const todayStr = getDayDate(currentDay);
            const tomorrowStr = toIsoString(addDays(todayStr, 1));
            const moved: SubjectTask[] = [];
            const nextTasks = tasksRef.current.map((t) => {
                if (t.date === todayStr && !t.isCompleted) {
                    const updated: SubjectTask = {
                        ...t,
                        date: tomorrowStr,
                        dayId: 0,
                        isCustom: true,
                        updatedAt: now,
                        version: (typeof t.version === 'number' ? t.version : 0) + 1,
                        clientMutationId: createMutationId(),
                    };
                    moved.push(updated);
                    return updated;
                }
                return t;
            });
            tasksRef.current = nextTasks;
            setTasks(nextTasks);
            if (moved.length > 0 && isCloudSyncAllowed(db, userId, user)) {
                syncEngine
                    .enqueueMany(
                        userId,
                        moved.map((t) => ({ type: 'upsert_task' as const, entityId: t.id, payload: t }))
                    )
                    .then((c) => {
                        setSyncQueueCount(c);
                        scheduleFastCloudFlush();
                    });
            }
            showToast('تسک‌ها منتقل شدند', 'success');
        });
    };

    const rebalancePlan = () => {
        const todayStr = getLogicalDateKey(new Date(), dayCutoffHour);
        const overdueTasks = tasksRef.current.filter((t) => !t.isCompleted && t.date < todayStr);
        if (overdueTasks.length === 0) {
            showToast('شما هیچ تسک عقب‌افتاده‌ای ندارید!', 'info');
            return;
        }

        const remainingDays = Math.max(1, totalDays - todayDayId);
        askConfirm(
            'تعادل دوباره (Rebalance)',
            `${overdueTasks.length} تسک عقب‌افتاده پیدا شد. آیا می‌خواهید آنها را روی ${remainingDays} روز آینده پخش کنید؟`,
            () => {
                const now = Date.now();
                const newTasks = [...tasksRef.current];
                const rebalanced: SubjectTask[] = [];
                overdueTasks.forEach((overdueT, idx) => {
                    const offset = idx % remainingDays;
                    const newDateStr = toIsoString(addDays(todayStr, offset));
                    const taskIndex = newTasks.findIndex((t) => t.id === overdueT.id);
                    if (taskIndex !== -1) {
                        const prevTask = newTasks[taskIndex];
                        const updated: SubjectTask = {
                            ...prevTask,
                            date: newDateStr,
                            dayId: 0,
                            isCustom: true,
                            updatedAt: now,
                            version: (typeof prevTask.version === 'number' ? prevTask.version : 0) + 1,
                            clientMutationId: createMutationId(),
                        };
                        newTasks[taskIndex] = updated;
                        rebalanced.push(updated);
                    }
                });
                tasksRef.current = newTasks;
                setTasks(newTasks);
                if (rebalanced.length > 0 && isCloudSyncAllowed(db, userId, user)) {
                    syncEngine
                        .enqueueMany(
                            userId,
                            rebalanced.map((t) => ({ type: 'upsert_task' as const, entityId: t.id, payload: t }))
                        )
                        .then((c) => {
                            setSyncQueueCount(c);
                            scheduleFastCloudFlush();
                        });
                }
                showToast('تسک‌های عقب‌افتاده با موفقیت پخش شدند', 'success');
                logAction('rebalance', 'پخش دوباره تسک‌های عقب‌افتاده');
            }
        );
    };

    // --- ROUTINE ---
    const toggleRoutineSlot = (dayId: number, slotId: number) => {
        const key = `${dayId}-${slotId}`;
        const now = Date.now();
        const exists = completedRoutineRef.current.includes(key);
        const nextCompleted = !exists;
        const nextList = exists
            ? completedRoutineRef.current.filter((k) => k !== key)
            : [...completedRoutineRef.current, key];
        const nextRoutineState: Record<string, RoutineSlotState> = {
            ...routineStateRef.current,
            [key]: { completed: nextCompleted, updatedAt: now },
        };

        completedRoutineRef.current = nextList;
        routineStateRef.current = nextRoutineState;
        setCompletedRoutine(nextList);
        setRoutineState(nextRoutineState);
        stampFields([`routine.${key}`], now);
        if (!isCloudSyncAllowed(db, userId, user)) {
            void syncEngine.recordGuestMutation({
                type: 'save_profile',
                entityId: `routine.${key}`,
                payload: { routine: nextList, routineState: nextRoutineState },
            });
        }

        const reward = getXpReward('COMPLETE_ROUTINE');
        exists ? addXp(-reward) : addXp(reward);
    };
    const isRoutineSlotCompleted = (d: number, s: number) => completedRoutine.includes(`${d}-${s}`);
    const setRoutineTemplate = (slots: DailyRoutineSlot[]) => setRoutineTemplateState(slots);
    const updateRoutineIcon = (id: number, icon: string) =>
        setRoutineTemplateState((prev) => prev.map((s) => (s.id === id ? { ...s, icon } : s)));
    const resetRoutineToDefault = () => setRoutineTemplate([]);
    const addRoutineSlot = (slot: DailyRoutineSlot) => {
        setRoutineTemplateState((prev) => [...prev, slot]);
        showToast('اسلات اضافه شد', 'success');
    };
    const updateRoutineSlot = (updated: DailyRoutineSlot) => {
        setRoutineTemplateState((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
        showToast('ویرایش شد', 'success');
    };
    const deleteRoutineSlot = (slotId: number) => {
        askConfirm('حذف اسلات', 'مطمئنید؟', () => {
            setRoutineTemplateState((prev) => prev.filter((s) => s.id !== slotId));
            showToast('حذف شد', 'warning');
        });
    };

    const setMood = (date: string, mood: MoodType) => {
        setMoods((prev) => ({ ...prev, [date]: mood }));
        stampFields([`moods.${date}`]);
    };
    const logStudyHours = (date: string, hours: number) => {
        setStudyHoursLog((prev) => ({ ...prev, [date]: hours }));
        stampFields([`studyHoursLog.${date}`]);
    };
    const getStudyHoursForDate = (date: string) => studyHoursLog[date] ?? -1;
    const saveDailyNote = (date: string, note: string) => {
        setDailyNotes((prev) => ({ ...prev, [date]: note }));
        stampFields([`notes.${date}`]);
        showToast('یادداشت ذخیره شد', 'success');
    };
    const getDayDate = useCallback(
        (dayId: number) => toIsoString(addDays(startDate, dayId - 1)),
        [startDate]
    );

    const tasksByDateMap = useMemo(() => {
        const map = new Map<string, SubjectTask[]>();
        for (const t of tasks) {
            const list = map.get(t.date);
            if (list) list.push(t);
            else map.set(t.date, [t]);
        }
        return map;
    }, [tasks]);

    const EMPTY_TASKS: SubjectTask[] = useMemo(() => [], []);
    const getTasksByDate = useCallback(
        (date: string) => tasksByDateMap.get(date) ?? EMPTY_TASKS,
        [tasksByDateMap, EMPTY_TASKS]
    );
    const getTasksForDay = useCallback(
        (dayId: number) => getTasksByDate(getDayDate(dayId)),
        [getTasksByDate, getDayDate]
    );
    const getProgress = useCallback(
        () => (tasks.length > 0 ? Math.round((tasks.filter((t) => t.isCompleted).length / tasks.length) * 100) : 0),
        [tasks]
    );
    const getDailyNote = useCallback((date: string) => dailyNotes[date] || '', [dailyNotes]);

    const exportData = () => {
        const blob = new Blob([JSON.stringify(buildDataSnapshot(false), null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `parsaplan_backup_${toIsoString(new Date())}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    };

    const importData = (json: string) => {
        try {
            const raw: unknown = JSON.parse(json);
            const validated = backupImportSchema.safeParse(raw);
            if (!validated.success) throw new Error('Invalid backup structure');
            const safeData = validated.data as unknown as Partial<AppDataV1> & {
                tasks: SubjectTask[];
                routine?: string[];
            };
            const safeSettings =
                safeData.settings && typeof safeData.settings === 'object'
                    ? (({ geminiApiKey: _removed, ...rest }) => rest as AppSettings)(
                          safeData.settings as AppSettings & { geminiApiKey?: unknown }
                      )
                    : undefined;
            askConfirm(
                'بازگردانی',
                'اطلاعات فعلی حذف می‌شود. ادامه می‌دهید؟',
                async () => {
                    const now = Date.now();
                    const prevTaskIds = tasksRef.current.map((t) => t.id).filter(Boolean);
                    const prevSessionIds = sessionsRef.current.map((s) => s.id).filter(Boolean);
                    const prevFlashcardIds = flashcardsRef.current.map((f) => f.id).filter(Boolean);
                    const prevPageIds = notebookPagesRef.current.map((p) => p.id).filter(Boolean);

                    const nextTasks: SubjectTask[] = (safeData.tasks || []).map((t) => ({
                        ...t,
                        updatedAt: now,
                        version: (t.version || 0) + 1,
                        clientMutationId: createMutationId(),
                        deletedAt: null,
                    }));
                    const nextSessions: StudySession[] = (safeData.sessions || sessionsRef.current).map((s) => ({
                        ...s,
                        updatedAt: now,
                        version: (s.version || 0) + 1,
                        clientMutationId: createMutationId(),
                        deletedAt: null,
                    }));
                    const nextFlashcards: Flashcard[] = (safeData.flashcards || flashcardsRef.current).map((f) => ({
                        ...f,
                        updatedAt: now,
                        version: (f.version || 0) + 1,
                        clientMutationId: createMutationId(),
                        deletedAt: null,
                    }));
                    const nextPages: NotebookPage[] = (safeData.notebookPages || notebookPagesRef.current).map((p) => ({
                        ...p,
                        updatedAt: new Date(now).toISOString(),
                        version: (p.version || 0) + 1,
                        clientMutationId: createMutationId(),
                        deletedAt: null,
                    }));

                    const nextRoutine = safeData.routine ?? completedRoutineRef.current;
                    const nextRoutineState: Record<string, RoutineSlotState> = {};
                    for (const slotId of nextRoutine) {
                        nextRoutineState[slotId] = { completed: true, updatedAt: now };
                    }
                    const nextXp =
                        safeData.xp !== undefined ? Math.min(5_000_000, Math.max(0, safeData.xp)) : xp;
                    const nextUserName = safeData.userName ?? userName;
                    const nextNotes = safeData.notes ?? dailyNotes;
                    const nextMoods = safeData.moods ?? moods;
                    const nextSubjects =
                        safeData.subjects && safeData.subjects.length > 0 ? safeData.subjects : subjects;
                    const nextArchivedPlans = safeData.archivedPlans ?? archivedPlans;
                    const nextRoutineTemplate = safeData.routineTemplate ?? routineTemplate;
                    const nextTotalDays = safeData.totalDays ?? totalDays;
                    const nextStartDate = safeData.startDate ?? startDate;
                    const nextLogs = safeData.logs ?? auditLog;
                    const nextStudyHoursLog = safeData.studyHoursLog ?? studyHoursLog;
                    const nextStylusStrokes = safeData.stylusStrokes ?? stylusStrokes;

                    // Synchronously update refs before React re-render
                    tasksRef.current = nextTasks;
                    sessionsRef.current = nextSessions;
                    flashcardsRef.current = nextFlashcards;
                    notebookPagesRef.current = nextPages;
                    completedRoutineRef.current = nextRoutine;
                    routineStateRef.current = nextRoutineState;

                    const fieldsToStamp = ['userName', 'xp', 'routine', 'notes', 'moods', 'subjects', 'archivedPlans'];
                    if (safeSettings) {
                        for (const k of Object.keys(safeSettings)) {
                            if (k !== 'darkMode' && k !== 'bioTheme') fieldsToStamp.push(`settings.${k}`);
                        }
                    }
                    stampFields(fieldsToStamp, now);

                    setTasks(nextTasks);
                    if (safeData.userName) setUserNameState(safeData.userName);
                    if (safeData.routine) {
                        setCompletedRoutine(nextRoutine);
                        setRoutineState(nextRoutineState);
                    }
                    if (safeData.routineTemplate) setRoutineTemplateState(safeData.routineTemplate);
                    if (safeData.notes) setDailyNotes(safeData.notes);
                    if (safeData.xp !== undefined) setXp(nextXp);
                    if (safeData.moods) setMoods(safeData.moods);
                    if (safeData.subjects && safeData.subjects.length > 0) setSubjects(safeData.subjects);
                    if (safeData.totalDays) setTotalDaysState(safeData.totalDays);
                    if (safeData.archivedPlans) setArchivedPlans(safeData.archivedPlans);
                    if (safeData.flashcards) setFlashcards(nextFlashcards);
                    if (safeData.logs) setAuditLog(safeData.logs);
                    if (safeData.studyHoursLog) setStudyHoursLog(safeData.studyHoursLog);
                    if (safeData.sessions) setSessions(nextSessions);
                    if (safeData.notebookPages) setNotebookPages(nextPages);
                    if (safeData.stylusStrokes) setStylusStrokes(safeData.stylusStrokes);
                    if (safeData.startDate) {
                        setStartDateState(safeData.startDate);
                        recalcToday(safeData.startDate, safeData.totalDays || totalDays);
                    }
                    applySettingsPayload(safeSettings);

                    const mergedSettings: AppSettings = {
                        ...buildSettingsObject(false),
                        ...(safeSettings || {}),
                        darkMode,
                        bioTheme,
                    };
                    const targetUid = userId || 'parsaplan_local_user';
                    const importedSnapshot: AppDataV1 = {
                        ...buildDataSnapshot(false),
                        tasks: nextTasks,
                        sessions: nextSessions,
                        flashcards: nextFlashcards,
                        notebookPages: nextPages,
                        userName: nextUserName,
                        routine: nextRoutine,
                        routineState: nextRoutineState,
                        routineTemplate: nextRoutineTemplate,
                        notes: nextNotes,
                        xp: nextXp,
                        logs: nextLogs,
                        moods: nextMoods,
                        studyHoursLog: nextStudyHoursLog,
                        startDate: nextStartDate,
                        totalDays: nextTotalDays,
                        subjects: nextSubjects,
                        archivedPlans: nextArchivedPlans,
                        stylusStrokes: nextStylusStrokes,
                        settings: mergedSettings,
                        fieldUpdatedAt: fieldUpdatedAtRef.current,
                        lastUpdated: now,
                    };
                    await StorageManager.save(importedSnapshot, targetUid);

                    if (isCloudSyncAllowed(db, userId, user) && db) {
                        const importedTaskIds = new Set(nextTasks.map((t) => t.id));
                        const importedSessionIds = new Set(nextSessions.map((s) => s.id));
                        const importedFlashcardIds = new Set(nextFlashcards.map((f) => f.id));
                        const importedPageIds = new Set(nextPages.map((p) => p.id));

                        const removedTaskIds = prevTaskIds.filter((id) => !importedTaskIds.has(id));
                        const removedSessionIds = prevSessionIds.filter((id) => !importedSessionIds.has(id));
                        const removedFlashcardIds = prevFlashcardIds.filter((id) => !importedFlashcardIds.has(id));
                        const removedPageIds = prevPageIds.filter((id) => !importedPageIds.has(id));

                        await Promise.all([
                            syncEngine.recordTombstonesBatch(userId, 'tasks', removedTaskIds),
                            syncEngine.recordTombstonesBatch(userId, 'sessions', removedSessionIds),
                            syncEngine.recordTombstonesBatch(userId, 'flashcards', removedFlashcardIds),
                            syncEngine.recordTombstonesBatch(userId, 'pages', removedPageIds),
                        ]);

                        const ops = [
                            ...removedTaskIds.map((id) => ({ type: 'delete_task' as const, entityId: id })),
                            ...removedSessionIds.map((id) => ({ type: 'delete_session' as const, entityId: id })),
                            ...removedFlashcardIds.map((id) => ({ type: 'delete_flashcard' as const, entityId: id })),
                            ...removedPageIds.map((id) => ({ type: 'delete_page' as const, entityId: id })),
                            ...nextTasks.map((t) => ({ type: 'upsert_task' as const, entityId: t.id, payload: t })),
                            ...nextSessions.map((s) => ({ type: 'upsert_session' as const, entityId: s.id, payload: s })),
                            ...nextFlashcards.map((f) => ({ type: 'upsert_flashcard' as const, entityId: f.id, payload: f })),
                            ...nextPages.map((p) => ({ type: 'upsert_page' as const, entityId: p.id, payload: p })),
                            {
                                type: 'save_profile' as const,
                                entityId: userId,
                                payload: {
                                    ...importedSnapshot,
                                    subcollectionsMigrated: true,
                                    schemaVersion: 3,
                                },
                            },
                        ];
                        const count = await syncEngine.enqueueMany(userId, ops);
                        setSyncQueueCount(count);
                        scheduleFastCloudFlush();
                    }

                    showToast('اطلاعات بازگردانی و همگام‌سازی شد', 'success');
                },
                'danger'
            );
            return true;
        } catch {
            showToast('فایل نامعتبر', 'error');
            return false;
        }
    };

    const resetProgress = () => {
        askConfirm(
            'ریست کامل',
            'همه چیز پاک می‌شود!',
            async () => {
                const targetUid = userId || 'parsaplan_local_user';
                const now = Date.now();
                const activeTaskIds = tasksRef.current.map((t) => t.id).filter(Boolean);
                const activeSessionIds = sessionsRef.current.map((s) => s.id).filter(Boolean);
                const activeFlashcardIds = flashcardsRef.current.map((f) => f.id).filter(Boolean);
                const activePageIds = notebookPagesRef.current.map((p) => p.id).filter(Boolean);

                if (isCloudSyncAllowed(db, targetUid, user) && db) {
                    try {
                        const [localChats, cloudChats] = await Promise.all([
                            loadLocalChats(targetUid).catch(() => []),
                            fetchCloudChats(db, targetUid).catch(() => []),
                        ]);
                        const activeChatIds = Array.from(
                            new Set([...localChats, ...cloudChats].map((c) => c?.id).filter(Boolean))
                        );
                        await Promise.all([
                            syncEngine.recordTombstonesBatch(targetUid, 'tasks', activeTaskIds),
                            syncEngine.recordTombstonesBatch(targetUid, 'sessions', activeSessionIds),
                            syncEngine.recordTombstonesBatch(targetUid, 'flashcards', activeFlashcardIds),
                            syncEngine.recordTombstonesBatch(targetUid, 'pages', activePageIds),
                            syncEngine.recordTombstonesBatch(targetUid, 'chats', activeChatIds),
                        ]);
                        const resetOps = [
                            ...activeTaskIds.map((id) => ({ type: 'delete_task' as const, entityId: id })),
                            ...activeSessionIds.map((id) => ({ type: 'delete_session' as const, entityId: id })),
                            ...activeFlashcardIds.map((id) => ({ type: 'delete_flashcard' as const, entityId: id })),
                            ...activePageIds.map((id) => ({ type: 'delete_page' as const, entityId: id })),
                            ...activeChatIds.map((id) => ({ type: 'delete_chat' as const, entityId: id })),
                            {
                                type: 'save_profile' as const,
                                entityId: targetUid,
                                payload: {
                                    userName,
                                    xp: 0,
                                    routine: [],
                                    routineState: {},
                                    routineTemplate: DAILY_ROUTINE,
                                    notes: {},
                                    stylusStrokes: [],
                                    logs: [],
                                    moods: {},
                                    studyHoursLog: {},
                                    perfectDates: {},
                                    startDate: toIsoString(new Date()),
                                    totalDays: TOTAL_DAYS,
                                    subjects: seedDefaultSubjectsForStream('life'),
                                    archivedPlans: [],
                                    settings: {
                                        ...buildSettingsObject(false),
                                        stream: 'life' as StreamType,
                                        targetExamTitle: '',
                                        targetExamDate: '',
                                    },
                                    fieldUpdatedAt: {
                                        xp: now,
                                        routine: now,
                                        notes: now,
                                        moods: now,
                                        archivedPlans: now,
                                        subjects: now,
                                    },
                                    subcollectionsMigrated: true,
                                    lastUpdated: now,
                                    schemaVersion: 3,
                                },
                            },
                        ];
                        await syncEngine.enqueueMany(targetUid, resetOps);
                        await syncEngine.flushOutbox(db, targetUid, user);
                    } catch (err) {
                        console.warn('[StoreContext] Cloud reset failed before reload:', err);
                    }
                }

                // Purge account-scoped local data while preserving device-local theme preferences
                await purgeAccountLocalData(targetUid);
                window.location.reload();
            },
            'danger'
        );
    };

    // --- SUBJECT MANAGEMENT ---
    const addSubject = (subject: CustomSubject) => {
        setSubjects((prev) => [...prev, subject]);
        showToast('دسته‌بندی جدید اضافه شد', 'success');
    };
    const updateSubject = (subject: CustomSubject) => {
        setSubjects((prev) => prev.map((s) => (s.id === subject.id ? subject : s)));
        showToast('دسته‌بندی ویرایش شد', 'success');
    };
    const deleteSubject = (id: string) => {
        setSubjects((prev) => prev.filter((s) => s.id !== id));
        showToast('دسته‌بندی حذف شد', 'warning');
    };
    const reorderSubjects = useCallback((newOrder: CustomSubject[]) => {
        setSubjects(newOrder);
    }, []);

    // --- SETTINGS UPDATE ---
    const updateSettings = useCallback(
        (newSettings: Partial<AppSettings>) => {
            const now = Date.now();
            const stampedSettingKeys: string[] = [];
            for (const key of Object.keys(newSettings)) {
                if (key !== 'darkMode' && key !== 'bioTheme') {
                    stampedSettingKeys.push(`settings.${key}`);
                }
            }
            if (stampedSettingKeys.length > 0) {
                stampFields(stampedSettingKeys, now);
                if (!isCloudSyncAllowed(db, userId, user)) {
                    void syncEngine.recordGuestMutation({
                        type: 'save_profile',
                        entityId: 'settings',
                        payload: { keys: stampedSettingKeys, updatedAt: now },
                    });
                }
            }

            if (newSettings.darkMode !== undefined) setDarkMode(newSettings.darkMode);
            if (newSettings.viewMode !== undefined) setViewMode(newSettings.viewMode);
            if (newSettings.showQuotes !== undefined) setShowQuotes(Boolean(newSettings.showQuotes));
            if (newSettings.notifications !== undefined) setNotifications(Boolean(newSettings.notifications));
            if (newSettings.soundEnabled !== undefined) {
                const nextSound = Boolean(newSettings.soundEnabled);
                soundEnabledRef.current = nextSound;
                setSoundEnabled(nextSound);
            }
            if (newSettings.hapticsEnabled !== undefined) {
                const nextHaptics = Boolean(newSettings.hapticsEnabled);
                setHapticsEnabledState(nextHaptics);
                setHapticsEnabled(nextHaptics);
            }
            if (newSettings.chronotype !== undefined) setChronotype(newSettings.chronotype);

            let nextSubjects = subjects;
            if (newSettings.stream && newSettings.stream !== stream) {
                setStream(newSettings.stream);
                const newDefaultSubjects = seedDefaultSubjectsForStream(newSettings.stream);
                const customSubs = subjects.filter((s) => !SUBJECT_LISTS[stream]?.includes(s.name));
                nextSubjects = [...newDefaultSubjects, ...customSubs];
                setSubjects(nextSubjects);
            } else if (newSettings.stream) {
                setStream(newSettings.stream);
            }

            const nextModel = newSettings.geminiModel
                ? normalizeGeminiModelId(newSettings.geminiModel)
                : geminiModel;
            const nextThinking = newSettings.geminiThinkingLevel
                ? normalizeThinkingLevelForModel(nextModel, newSettings.geminiThinkingLevel)
                : newSettings.geminiModel
                  ? normalizeThinkingLevelForModel(nextModel, geminiThinkingLevel)
                  : geminiThinkingLevel;

            if (newSettings.geminiModel) setGeminiModel(nextModel);
            if (newSettings.geminiThinkingLevel || newSettings.geminiModel) {
                setGeminiThinkingLevel(nextThinking);
            }
            if (newSettings.bioTheme !== undefined) setBioTheme(newSettings.bioTheme);
            if (newSettings.hasUnreadAiMessage !== undefined) setHasUnreadAiMessage(newSettings.hasUnreadAiMessage);
            if (newSettings.dayCutoffHour !== undefined) setDayCutoffHour(newSettings.dayCutoffHour);
            if (newSettings.pomodoroWorkMinutes !== undefined) setPomodoroWorkMinutes(newSettings.pomodoroWorkMinutes);
            if (newSettings.pomodoroBreakMinutes !== undefined) setPomodoroBreakMinutes(newSettings.pomodoroBreakMinutes);
            if (newSettings.dailyCapacityMinutes !== undefined) setDailyCapacityMinutes(newSettings.dailyCapacityMinutes);
            if (newSettings.strictLockEnabled !== undefined) setStrictLockEnabled(newSettings.strictLockEnabled);
            if (newSettings.anonymizedLeaderboard !== undefined) setAnonymizedLeaderboard(newSettings.anonymizedLeaderboard);
            if (newSettings.targetExamTitle !== undefined) setTargetExamTitle(newSettings.targetExamTitle);
            if (newSettings.targetExamDate !== undefined) setTargetExamDate(newSettings.targetExamDate);
            if (newSettings.blobatar !== undefined) setBlobatar(newSettings.blobatar);
            if (newSettings.customActivityTypes !== undefined) setCustomActivityTypes(newSettings.customActivityTypes);
            if (newSettings.hiddenActivityTypes !== undefined) setHiddenActivityTypes(newSettings.hiddenActivityTypes);

            // Immediately persist updated settings locally and enqueue cloud sync so rapid reloads never revert settings
            const nextSettings: AppSettings = {
                ...buildSettingsObject(false),
                ...newSettings,
                geminiModel: nextModel,
                geminiThinkingLevel: nextThinking,
            };
            const targetUid = userId || 'parsaplan_local_user';
            if (isInitialized && !isSessionTeardownInProgress() && activeUserIdRef.current === targetUid) {
                const immediateSnapshot: AppDataV1 = {
                    ...buildDataSnapshot(false),
                    tasks: tasksRef.current,
                    sessions: sessionsRef.current,
                    flashcards: flashcardsRef.current,
                    notebookPages: notebookPagesRef.current,
                    routine: completedRoutineRef.current,
                    routineState: routineStateRef.current,
                    subjects: nextSubjects,
                    settings: nextSettings,
                    fieldUpdatedAt: fieldUpdatedAtRef.current,
                    lastUpdated: now,
                };
                setSaveStatus('saving');
                void StorageManager.save(immediateSnapshot, targetUid).then((ok) => {
                    if (!isSessionTeardownInProgress()) {
                        setSaveStatus(ok ? 'saved' : 'error');
                    }
                });

                if (stampedSettingKeys.length > 0 && isCloudSyncAllowed(db, userId, user)) {
                    if (syncTimeoutRef.current) {
                        clearTimeout(syncTimeoutRef.current);
                        syncTimeoutRef.current = null;
                    }
                    void syncEngine
                        .enqueue(userId, {
                            type: 'save_profile',
                            entityId: userId,
                            payload: {
                                userName,
                                xp,
                                routine: completedRoutineRef.current,
                                routineState: routineStateRef.current,
                                routineTemplate,
                                notes: dailyNotes,
                                stylusStrokes: stylusStrokes.slice(-500),
                                logs: auditLog.slice(0, 50),
                                moods,
                                studyHoursLog,
                                perfectDates,
                                startDate,
                                totalDays,
                                subjects: nextSubjects,
                                archivedPlans,
                                settings: nextSettings,
                                fieldUpdatedAt: fieldUpdatedAtRef.current,
                                subcollectionsMigrated: true,
                                lastUpdated: now,
                                schemaVersion: 3,
                            },
                        })
                        .then((c) => {
                            setSyncQueueCount(c);
                            scheduleFastCloudFlush();
                        });
                }
            }
        },
        [
            setDarkMode,
            setViewMode,
            setShowQuotes,
            stream,
            subjects,
            geminiModel,
            geminiThinkingLevel,
            stampFields,
            buildSettingsObject,
            buildDataSnapshot,
            scheduleFastCloudFlush,
            isInitialized,
            db,
            userId,
            user,
            userName,
            xp,
            routineTemplate,
            dailyNotes,
            stylusStrokes,
            auditLog,
            moods,
            studyHoursLog,
            perfectDates,
            startDate,
            totalDays,
            archivedPlans,
        ]
    );

    const handleSetViewMode = useCallback(
        (mode: 'normal' | 'compact') => {
            updateSettings({ viewMode: mode });
        },
        [updateSettings]
    );

    const handleToggleShowQuotes = useCallback(() => {
        updateSettings({ showQuotes: !showQuotes });
    }, [showQuotes, updateSettings]);

    const currentSettings = useMemo(() => buildSettingsObject(false), [buildSettingsObject]);

    const syncStatusRef = useRef<StoreSyncStatusContextType>({
        saveStatus,
        isSyncing,
        syncQueueCount,
        deadLetterCount,
        lastSyncTime,
        syncConflicts,
    });
    syncStatusRef.current = {
        saveStatus,
        isSyncing,
        syncQueueCount,
        deadLetterCount,
        lastSyncTime,
        syncConflicts,
    };

    const syncStatusValue = useMemo<StoreSyncStatusContextType>(
        () => ({
            saveStatus,
            isSyncing,
            syncQueueCount,
            deadLetterCount,
            lastSyncTime,
            syncConflicts,
        }),
        [saveStatus, isSyncing, syncQueueCount, deadLetterCount, lastSyncTime, syncConflicts]
    );

    // Memoized core store value: excludes high-frequency persistence/sync status updates
    // (saveStatus, isSyncing, syncQueueCount, deadLetterCount, lastSyncTime) from invalidating
    // the core context reference while preserving 100% backward-compatible property access via getters.
    const contextValue = useMemo<StoreContextType>(
        () => ({
            user,
            db,
            authError,
            clearAuthError,
            login,
            register,
            loginWithGoogle,
            resetPassword,
            loginAsGuest,
            loginOffline,
            logout,
            userName,
            setUserName,
            userId,
            cloudStatus,
            cloudError,
            hasRealActivity,
            isDemoActive,
            dismissDemoMode,
            firebaseConfig,
            updateFirebaseConfig,
            removeFirebaseConfig,
            darkMode,
            toggleDarkMode,
            viewMode,
            setViewMode: handleSetViewMode,
            showQuotes,
            toggleShowQuotes: handleToggleShowQuotes,
            get toasts() {
                return uiStateRef.current.toasts;
            },
            showToast,
            removeToast,
            get confirmState() {
                return uiStateRef.current.confirmState;
            },
            askConfirm,
            closeConfirm,

            tasks,
            toggleTask,
            addTask,
            addTasksBatch,
            updateTask,
            deleteTask,
            moveTaskToDate,
            scheduleReview,
            updateTaskBlocks,
            toggleTaskMIT,
            updateTaskStatus,
            currentDay,
            setCurrentDay,
            startDate,
            setStartDate,
            routineTemplate,
            setRoutineTemplate,
            toggleRoutineSlot,
            isRoutineSlotCompleted,
            updateRoutineIcon,
            resetRoutineToDefault,
            addRoutineSlot,
            updateRoutineSlot,
            deleteRoutineSlot,
            getTasksForDay,
            getDayDate,
            getTasksByDate,
            getProgress,
            resetProgress,
            goToToday,
            todayDayId,
            autoFixDate,
            shiftIncompleteTasks,
            rebalancePlan,
            totalDays,
            setTotalDays,

            sessions,
            addStudySession,
            deleteStudySession,
            completeFocusSynergy,
            streakStats,
            studyMinutesByDate,

            notebookPages,
            createNotebookPage,
            updateNotebookPage,
            deleteNotebookPage,
            stylusStrokes,
            setStylusStrokes,

            dailyNotes,
            saveDailyNote,
            getDailyNote,
            exportData,
            importData,
            syncData,
            loadFromCloud,
            get isSyncing() {
                return syncStatusRef.current.isSyncing;
            },
            get lastSyncTime() {
                return syncStatusRef.current.lastSyncTime;
            },
            get syncQueueCount() {
                return syncStatusRef.current.syncQueueCount;
            },
            get deadLetterCount() {
                return syncStatusRef.current.deadLetterCount;
            },
            get syncConflicts() {
                return syncStatusRef.current.syncConflicts;
            },
            dismissSyncConflict,
            clearSyncConflicts,
            pendingGuestMerge,
            isResolvingGuestMerge,
            resolveGuestMerge,
            fieldUpdatedAt,
            retryDeadLetters,
            xp,
            addXp,
            level,
            currentLevelXp,
            xpForNextLevel,
            progressPercent,
            dailyQuote,
            subjects,
            addSubject,
            updateSubject,
            deleteSubject,
            reorderSubjects,
            auditLog,
            moods,
            setMood,
            studyHoursLog,
            logStudyHours,
            getStudyHoursForDate,
            isTimerOpen,
            setIsTimerOpen,
            showConfetti,
            setShowConfetti,
            isCommandPaletteOpen,
            setIsCommandPaletteOpen,
            isAiPanelOpen,
            setIsAiPanelOpen,
            get saveStatus() {
                return syncStatusRef.current.saveStatus;
            },
            sidebarCollapsed,
            setSidebarCollapsed,
            settings: currentSettings,
            updateSettings,
            archivedPlans,
            archiveCurrentPlan,
            deleteArchivedPlan,
            flashcards,
            addFlashcard,
            reviewFlashcard,
            deleteFlashcard,
            isNewUser,
            setIsNewUser,
        }),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [
            user,
            db,
            authError,
            userName,
            userId,
            cloudStatus,
            cloudError,
            hasRealActivity,
            isDemoActive,
            dismissDemoMode,
            firebaseConfig,
            darkMode,
            viewMode,
            showQuotes,
            tasks,
            currentDay,
            startDate,
            routineTemplate,
            completedRoutine,
            routineState,
            todayDayId,
            totalDays,
            sessions,
            completeFocusSynergy,
            streakStats,
            studyMinutesByDate,
            notebookPages,
            stylusStrokes,
            dailyNotes,
            xp,
            addXp,
            level,
            currentLevelXp,
            xpForNextLevel,
            progressPercent,
            dailyQuote,
            subjects,
            auditLog,
            moods,
            studyHoursLog,
            perfectDates,
            fieldUpdatedAt,
            dismissSyncConflict,
            clearSyncConflicts,
            pendingGuestMerge,
            isResolvingGuestMerge,
            resolveGuestMerge,
            isTimerOpen,
            showConfetti,
            isCommandPaletteOpen,
            isAiPanelOpen,
            sidebarCollapsed,
            currentSettings,
            archivedPlans,
            flashcards,
            isNewUser,
        ]
    );

    if (!isInitialized) return <AppShellSkeleton />;

    return (
        <DataContext.Provider value={contextValue}>
            <StoreSyncStatusContext.Provider value={syncStatusValue}>{children}</StoreSyncStatusContext.Provider>
        </DataContext.Provider>
    );
};

export const StoreProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    return (
        <UIProvider>
            <AuthProvider>
                <ThemeProvider>
                    <DataProvider>{children}</DataProvider>
                </ThemeProvider>
            </AuthProvider>
        </UIProvider>
    );
};

export const useStore = () => {
    const context = useContext(DataContext);
    if (!context) throw new Error('useStore must be used within StoreProvider');
    return context as StoreContextType;
};

export const useStoreSyncStatus = (): StoreSyncStatusContextType => {
    const syncCtx = useContext(StoreSyncStatusContext);
    const fallback = useContext(DataContext);
    if (syncCtx) return syncCtx;
    if (fallback) {
        return {
            saveStatus: fallback.saveStatus ?? 'saved',
            isSyncing: fallback.isSyncing ?? false,
            syncQueueCount: fallback.syncQueueCount ?? 0,
            deadLetterCount: fallback.deadLetterCount ?? 0,
            lastSyncTime: fallback.lastSyncTime ?? null,
            syncConflicts: fallback.syncConflicts ?? [],
        };
    }
    throw new Error('useStoreSyncStatus must be used within StoreProvider');
};
