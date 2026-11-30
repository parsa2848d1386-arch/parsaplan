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
} from '../types';
import { TOTAL_DAYS, MOTIVATIONAL_QUOTES, DAILY_ROUTINE } from '../constants';
import { addDays, toIsoString, getDiffDays, getFullShamsiDate, soundFX } from '../utils';
import { StorageManager, AppDataV1 } from '../utils/StorageManager';
import { AppShellSkeleton } from '../components/Skeleton';
import { calculateLevelInfo, getXpReward, XP_REWARDS } from '../utils/xpSystem';
import { buildStudyMinutesByDate, calculateStreak, getLogicalDateKey } from '../utils/streakEngine';
import {
    CLIENT_INSTANCE_ID,
    isCloudSyncAllowed,
    isFirestorePermissionDenied,
    mergeLocalAndCloudState,
    syncEngine,
    type OutboxOpType,
} from '../services/syncEngine';
import { backendCache } from '../services/backendApi';
import { backupImportSchema } from '../utils/schemas';
import { DEFAULT_FREE_GEMINI_MODEL, normalizeGeminiModelId } from '../utils/aiClient';
import { SynergyCompletionResult } from '../services/synergyBridge';

import { doc, onSnapshot, Firestore } from 'firebase/firestore';
import { AuthProvider, useAuth } from './AuthContext';
import { ThemeProvider, useTheme } from './ThemeContext';
import { UIProvider, useUI, ShowToastOptions } from './UIContext';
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

    // API Key (local-only)
    geminiApiKey: string;
    setGeminiApiKey: (key: string) => void;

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
        updateFirebaseConfig,
        removeFirebaseConfig,
    } = useAuth();
    const { darkMode, viewMode, showQuotes, toggleDarkMode, setDarkMode, setViewMode, toggleShowQuotes } = useTheme();
    const { toasts, showToast, removeToast, confirmState, askConfirm, closeConfirm } = useUI();

    const detectedStart = toIsoString(new Date());

    // --- CORE STATE ---
    const [userName, setUserNameState] = useState('');
    const [currentDay, setCurrentDayState] = useState(1);
    const [todayDayId, setTodayDayId] = useState(1);
    const [startDate, setStartDateState] = useState(detectedStart);
    const [tasks, setTasks] = useState<SubjectTask[]>([]);
    const [completedRoutine, setCompletedRoutine] = useState<string[]>([]);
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

    const [xp, setXp] = useState(0);
    const [auditLog, setAuditLog] = useState<LogEntry[]>([]);
    const [moods, setMoods] = useState<Record<string, MoodType>>({});
    const [studyHoursLog, setStudyHoursLog] = useState<Record<string, number>>({});
    const [perfectDates, setPerfectDates] = useState<Record<string, boolean>>({});

    // --- SETTINGS ---
    const [stream, setStream] = useState<StreamType>('life');
    const [geminiModel, setGeminiModel] = useState<string>(DEFAULT_FREE_GEMINI_MODEL);
    const [geminiApiKey, setGeminiApiKeyState] = useState<string>(() => StorageManager.loadLocalGeminiKey());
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
        (includeLocalKey: boolean): AppSettings => ({
            darkMode,
            viewMode,
            showQuotes,
            stream,
            notifications: true,
            soundEnabled: true,
            language: 'fa',
            geminiModel,
            ...(includeLocalKey ? { geminiApiKey } : {}),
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
            geminiModel,
            geminiApiKey,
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
            if (s.darkMode !== undefined && s.darkMode !== darkMode) toggleDarkMode();
            if (s.viewMode !== undefined && s.viewMode !== viewMode) setViewMode(s.viewMode);
            if (s.showQuotes !== undefined && s.showQuotes !== showQuotes) toggleShowQuotes();
            if (s.stream) setStream(s.stream);
            if (s.geminiModel) setGeminiModel(normalizeGeminiModelId(s.geminiModel));
            if (s.geminiApiKey && !StorageManager.loadLocalGeminiKey()) {
                StorageManager.saveLocalGeminiKey(s.geminiApiKey);
                setGeminiApiKeyState(s.geminiApiKey);
            }
            if (s.bioTheme !== undefined) setBioTheme(s.bioTheme);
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
        [darkMode, viewMode, showQuotes, toggleDarkMode, setViewMode, toggleShowQuotes]
    );

    // --- APP DATA INITIALIZATION ---
    useEffect(() => {
        const initApp = async () => {
            setIsInitialized(false);
            try {
                const backupUserId = userId || 'parsaplan_local_user';
                let [data, pending, deadLetters] = await Promise.all([
                    StorageManager.load(backupUserId),
                    syncEngine.getQueue(backupUserId),
                    syncEngine.getDeadLetters(backupUserId),
                ]);

                if (!data && backupUserId !== 'parsaplan_local_user') {
                    const guestData = await StorageManager.load('parsaplan_local_user');
                    if (
                        guestData &&
                        ((guestData.tasks && guestData.tasks.length > 0) ||
                            guestData.xp > 0 ||
                            (guestData.sessions && guestData.sessions.length > 0))
                    ) {
                        data = guestData;
                        await StorageManager.save(guestData, backupUserId);
                        const opsToQueue: Array<{ type: OutboxOpType; entityId: string; payload?: unknown }> = [];
                        (guestData.tasks || []).forEach((t) => {
                            if (t.id) opsToQueue.push({ type: 'upsert_task', entityId: t.id, payload: t });
                        });
                        (guestData.sessions || []).forEach((s) => {
                            if (s.id) opsToQueue.push({ type: 'upsert_session', entityId: s.id, payload: s });
                        });
                        (guestData.flashcards || []).forEach((c) => {
                            if (c.id) opsToQueue.push({ type: 'upsert_flashcard', entityId: c.id, payload: c });
                        });
                        (guestData.notebookPages || []).forEach((p) => {
                            if (p.id) opsToQueue.push({ type: 'upsert_page', entityId: p.id, payload: p });
                        });
                        if (opsToQueue.length > 0) {
                            await syncEngine.enqueueMany(backupUserId, opsToQueue);
                            pending = await syncEngine.getQueue(backupUserId);
                        }
                        showToast('اطلاعات محلی شما با موفقیت به حساب کاربری منتقل و در صف همگام‌سازی قرار گرفت', 'success');
                    }
                }

                if (data) {
                    if (data.tasks) setTasks(data.tasks);
                    if (data.userName) setUserNameState(data.userName);
                    if (data.routine) setCompletedRoutine(data.routine);
                    if (data.routineTemplate) setRoutineTemplateState(data.routineTemplate);
                    if (data.notes) setDailyNotes(data.notes);
                    if (data.xp !== undefined) setXp(data.xp);
                    if (data.logs) setAuditLog(data.logs);
                    if (data.moods) setMoods(data.moods);
                    if (data.totalDays) setTotalDaysState(data.totalDays);
                    if (data.archivedPlans) setArchivedPlans(data.archivedPlans);
                    if (data.flashcards) setFlashcards(data.flashcards);
                    if (data.studyHoursLog) setStudyHoursLog(data.studyHoursLog);
                    if (data.sessions) setSessions(data.sessions);
                    if (data.notebookPages) setNotebookPages(data.notebookPages);
                    if (data.stylusStrokes) setStylusStrokes(data.stylusStrokes);
                    if (data.perfectDates) setPerfectDates(data.perfectDates);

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

                // Cloud Hydration on Startup / Cross-Device Login:
                // If authenticated, flush any pending offline changes first, then pull newer cloud state.
                if (isCloudSyncAllowed(db, userId, user) && db) {
                    try {
                        if (pending.length > 0 && (typeof navigator === 'undefined' || navigator.onLine)) {
                            const flushRes = await syncEngine.flushOutbox(db, userId, user);
                            setSyncQueueCount(flushRes.remaining);
                        }
                        const cloudData = await syncEngine.loadFullState(db, userId);
                        if (cloudData) {
                            const [remainingQueue, tombstones] = await Promise.all([
                                syncEngine.getQueue(userId),
                                syncEngine.getTombstones(userId),
                            ]);
                            const mergedState = mergeLocalAndCloudState(data, cloudData, remainingQueue, tombstones);
                            ignoreSyncUntilRef.current = Date.now() + 2500;
                            applyCloudData(mergedState);
                            const cloudTs = Number(mergedState.lastUpdated || cloudData.lastUpdated || Date.now());
                            lastSyncTimeRef.current = cloudTs;
                            setLastSyncTime(cloudTs);
                            await StorageManager.save(mergedState as AppDataV1, backupUserId);
                            cloudPermissionBlockedRef.current = false;
                            reportCloudStatus('connected');
                        }
                    } catch (cloudErr) {
                        if (isFirestorePermissionDenied(cloudErr)) {
                            handleCloudPermissionError('StartupHydrate', cloudErr);
                        } else {
                            console.warn('[StartupHydrate] Failed to pull initial cloud state:', cloudErr);
                        }
                    }
                }
            } catch (error) {
                console.error('Error during app initialization, loading defaults:', error);
                loadDefaultPlan();
            }

            setDailyQuote(MOTIVATIONAL_QUOTES[Math.floor(Math.random() * MOTIVATIONAL_QUOTES.length)]);
            setIsInitialized(true);

            // Create rolling backup lazily after mount to avoid blocking initial UI render
            const backupUid = userId || 'parsaplan_local_user';
            setTimeout(() => {
                StorageManager.createBackup(backupUid).catch(() => {});
            }, 1500);
        };

        if (userId) initApp();
    }, [userId, db, user]);

    const loadDefaultPlan = () => {
        const start = toIsoString(new Date());
        setStartDateState(start);
        setTasks([]);
        setSessions([]);
        setNotebookPages([]);
        setStylusStrokes([]);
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
            settings: buildSettingsObject(includeLocalKey),
            lastUpdated: Date.now(),
        }),
        [
            tasks,
            userName,
            completedRoutine,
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
            buildSettingsObject,
        ]
    );

    // --- LOCAL PERSISTENCE (FAST AUTO-SAVE + PAGEHIDE FLUSH SO REFRESH NEVER LOSES STATE) ---
    const localSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const latestSnapshotRef = useRef<ReturnType<typeof buildDataSnapshot> | null>(null);
    latestSnapshotRef.current = buildDataSnapshot(false);

    useEffect(() => {
        if (!isInitialized) return;
        let cancelled = false;
        setSaveStatus('saving');
        if (localSaveTimerRef.current) clearTimeout(localSaveTimerRef.current);
        localSaveTimerRef.current = setTimeout(() => {
            StorageManager.save(buildDataSnapshot(false), userId || 'parsaplan_local_user').then((ok) => {
                if (!cancelled) setSaveStatus(ok ? 'saved' : 'error');
            });
        }, 45);
        return () => {
            cancelled = true;
            if (localSaveTimerRef.current) clearTimeout(localSaveTimerRef.current);
        };
    }, [buildDataSnapshot, isInitialized, userId]);

    useEffect(() => {
        if (!isInitialized) return;
        const flushLocalNow = () => {
            if (latestSnapshotRef.current) {
                void StorageManager.save(latestSnapshotRef.current, userId || 'parsaplan_local_user');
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
        if (!isCloudSyncAllowed(db, userId, user) || !db || cloudPermissionBlockedRef.current) return;
        if (fastFlushTimerRef.current) clearTimeout(fastFlushTimerRef.current);
        fastFlushTimerRef.current = setTimeout(async () => {
            if (!db || !isCloudSyncAllowed(db, userId, user) || cloudPermissionBlockedRef.current) return;
            if (typeof navigator !== 'undefined' && !navigator.onLine) return;
            const res = await syncEngine.flushOutbox(db, userId, user);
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
            }
        }, 120);
    }, [db, userId, user, reportCloudStatus]);

    // --- AUTO-SYNC PROFILE METADATA + INCREMENTAL OUTBOX FLUSH (HIGH-SCALE ARCHITECTURE) ---
    const syncTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const ignoreSyncUntilRef = useRef(0);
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
        if (!isInitialized || !isCloudSyncAllowed(db, userId, user) || !db) return;
        if (Date.now() < ignoreSyncUntilRef.current) return;

        if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);

        syncTimeoutRef.current = setTimeout(async () => {
            await syncEngine.enqueue(userId, {
                type: 'save_profile',
                entityId: userId,
                payload: {
                    userName,
                    xp,
                    routine: completedRoutine,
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
                    lastUpdated: Date.now(),
                    schemaVersion: 3,
                },
            });

            if (cloudPermissionBlockedRef.current || (typeof navigator !== 'undefined' && !navigator.onLine)) {
                const q = await syncEngine.getQueue(userId);
                setSyncQueueCount(q.length);
                return;
            }

            const res = await syncEngine.flushOutbox(db, userId, user);
            setSyncQueueCount(res.remaining);
            const dead = await syncEngine.getDeadLetters(userId);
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
        }, 2500);

        return () => {
            if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);
        };
    }, [profileSignature, tasks.length, sessions.length, isInitialized, db, userId, user, handleCloudPermissionError, reportCloudStatus]);

    // --- ONLINE RECONNECT FLUSH ---
    useEffect(() => {
        const handleOnline = async () => {
            if (!isCloudSyncAllowed(db, userId, user) || !db || cloudPermissionBlockedRef.current) return;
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

    // --- REAL-TIME FIRESTORE LISTENER (Using Ref to avoid Stale Closure) ---
    useEffect(() => {
        if (!isCloudSyncAllowed(db, userId, user) || !db) return;

        const unsubscribe = onSnapshot(
            doc(db, 'users', userId),
            async (docSnap) => {
                cloudPermissionBlockedRef.current = false;
                reportCloudStatus('connected');
                if (!docSnap.exists()) return;
                const data = docSnap.data();
                if (data.lastClientId === CLIENT_INSTANCE_ID) return;
                const remoteLastUpdated = Number(data.lastUpdated || 0);
                const localLastUpdated = lastSyncTimeRef.current || 0;
                if (remoteLastUpdated > localLastUpdated) {
                    ignoreSyncUntilRef.current = Date.now() + 2500;
                    const [fullCloud, pendingQueue, tombstones, localSaved] = await Promise.all([
                        syncEngine.loadFullState(db, userId).catch(() => null),
                        syncEngine.getQueue(userId),
                        syncEngine.getTombstones(userId),
                        StorageManager.load(userId),
                    ]);
                    const remoteState = fullCloud || (data as Partial<AppDataV1>);
                    const merged = mergeLocalAndCloudState(localSaved, remoteState, pendingQueue, tombstones);
                    applyCloudData(merged);
                    lastSyncTimeRef.current = remoteLastUpdated;
                    setLastSyncTime(remoteLastUpdated);
                }
            },
            (error) => {
                if (isFirestorePermissionDenied(error)) {
                    handleCloudPermissionError('Firestore Listener', error);
                    return;
                }
                console.warn('[Firestore Listener]:', error);
            }
        );
        return () => unsubscribe();
    }, [db, userId, user, handleCloudPermissionError, reportCloudStatus]);

    const applyCloudData = (data: Partial<AppDataV1>) => {
        if (data.tasks) setTasks(data.tasks);
        if (data.userName) setUserNameState(data.userName);
        if (data.routine) setCompletedRoutine(data.routine);
        if (data.routineTemplate) setRoutineTemplateState(data.routineTemplate);
        if (data.notes) setDailyNotes(data.notes);
        if (data.stylusStrokes) setStylusStrokes(data.stylusStrokes);
        if (data.xp !== undefined) setXp(data.xp);
        if (data.moods) setMoods(data.moods);
        if (data.totalDays) setTotalDaysState(data.totalDays);
        if (data.subjects) setSubjects(data.subjects);
        if (data.archivedPlans) setArchivedPlans(data.archivedPlans);
        if (data.flashcards) setFlashcards(data.flashcards);
        if (data.studyHoursLog) setStudyHoursLog(data.studyHoursLog);
        if (data.sessions) setSessions(data.sessions);
        if (data.notebookPages) setNotebookPages(data.notebookPages);
        if (data.perfectDates) setPerfectDates(data.perfectDates);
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
                ignoreSyncUntilRef.current = Date.now() + 2500;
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
    const setUserName = (name: string) => {
        setUserNameState(name);
        showToast('نام ذخیره شد', 'success');
    };
    const setTotalDays = (days: number) => {
        if (days >= 7 && days <= 60) setTotalDaysState(days);
    };
    const setCurrentDay = (day: number) => {
        if (day >= 1 && day <= totalDays) setCurrentDayState(day);
    };
    const goToToday = () => {
        setCurrentDay(todayDayId);
        showToast('بازگشت به امروز', 'info');
    };

    const setStartDate = (newStartDate: string) => {
        setStartDateState(newStartDate);
        const updatedTasks: SubjectTask[] = [];
        const nextTasks = tasks.map((t) => {
            if (t.dayId > 0 && !t.isCustom) {
                const updated = { ...t, date: toIsoString(addDays(newStartDate, t.dayId - 1)) };
                updatedTasks.push(updated);
                return updated;
            }
            return t;
        });
        setTasks(nextTasks);
        if (updatedTasks.length > 0 && isCloudSyncAllowed(db, userId, user)) {
            syncEngine
                .enqueueMany(
                    userId,
                    updatedTasks.map((t) => ({ type: 'upsert_task' as const, entityId: t.id, payload: t }))
                )
                .then(setSyncQueueCount);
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
        setSessions((prev) => [session, ...prev]);
        if (isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_session', entityId: session.id, payload: session }).then(setSyncQueueCount);
        }
    };

    const deleteStudySession = (sessionId: string) => {
        setSessions((prev) => prev.filter((s) => s.id !== sessionId));
        if (isCloudSyncAllowed(db, userId, user)) {
            void syncEngine.recordTombstone(userId, 'sessions', sessionId);
            syncEngine.enqueue(userId, { type: 'delete_session', entityId: sessionId }).then(setSyncQueueCount);
        }
    };

    const completeFocusSynergy = useCallback(
        (result: SynergyCompletionResult) => {
            setSessions((prev) => [result.session, ...prev]);

            const dateKey = result.session.logicalDate;
            setStudyHoursLog((prev) => {
                const currentHours = prev[dateKey] || 0;
                return {
                    ...prev,
                    [dateKey]: Math.round((currentHours + result.addedMinutes / 60) * 100) / 100,
                };
            });

            if (result.updatedTask) {
                const uTask = result.updatedTask;
                setTasks((prev) => prev.map((t) => (t.id === uTask.id ? uTask : t)));
                if (isCloudSyncAllowed(db, userId, user)) {
                    syncEngine.enqueue(userId, { type: 'upsert_task', entityId: uTask.id, payload: uTask }).then(setSyncQueueCount);
                }
            }

            if (result.xpEarned > 0) {
                addXp(result.xpEarned);
            }

            if (isCloudSyncAllowed(db, userId, user)) {
                syncEngine
                    .enqueue(userId, {
                        type: 'upsert_session',
                        entityId: result.session.id,
                        payload: result.session,
                    })
                    .then(setSyncQueueCount);
            }

            logAction('focus_session', `${result.session.subjectName}: ${result.addedMinutes} دقیقه تمرکز`);
        },
        [db, userId, user, addXp]
    );

    // --- NOTEBOOK PAGES ---
    const createNotebookPage = (pageInput: Omit<NotebookPage, 'id' | 'createdAt' | 'updatedAt'>): NotebookPage => {
        const now = new Date().toISOString();
        const page: NotebookPage = {
            ...pageInput,
            id: crypto.randomUUID(),
            createdAt: now,
            updatedAt: now,
        };
        setNotebookPages((prev) => [...prev, page]);
        if (isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_page', entityId: page.id, payload: page }).then(setSyncQueueCount);
        }
        return page;
    };

    const updateNotebookPage = (id: string, updates: Partial<NotebookPage>) => {
        const nextPages = notebookPages.map((p) =>
            p.id === id ? { ...p, ...updates, updatedAt: new Date().toISOString() } : p
        );
        setNotebookPages(nextPages);
        const target = nextPages.find((p) => p.id === id);
        if (target && isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_page', entityId: id, payload: target }).then(setSyncQueueCount);
        }
    };

    const deleteNotebookPage = (id: string) => {
        const toRemove = new Set<string>([id]);
        let changed = true;
        while (changed) {
            changed = false;
            for (const p of notebookPages) {
                if (p.parentId && toRemove.has(p.parentId) && !toRemove.has(p.id)) {
                    toRemove.add(p.id);
                    changed = true;
                }
            }
        }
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
                .then(setSyncQueueCount);
        }
    };

    // --- ARCHIVE ---
    const archiveCurrentPlan = (title: string) => {
        const endDate = toIsoString(addDays(startDate, totalDays - 1));
        const completedCount = tasks.filter((t) => t.isCompleted).length;
        const newArchive: ArchivedPlan = {
            id: crypto.randomUUID(),
            title: title || `برنامه ${getFullShamsiDate(new Date(startDate))}`,
            startDate,
            endDate,
            totalTasks: tasks.length,
            completedTasks: completedCount,
            tasks: [...tasks],
            stream,
        };
        setArchivedPlans((prev) => [newArchive, ...prev]);
        logAction('archive_plan', `آرشیو برنامه: ${newArchive.title}`);
        setTasks([]);
        setCompletedRoutine([]);
        setDailyNotes({});
        setMoods({});
        showToast('برنامه با موفقیت آرشیو شد', 'success');
    };
    const deleteArchivedPlan = (planId: string) => {
        setArchivedPlans((prev) => prev.filter((p) => p.id !== planId));
        showToast('حذف شد', 'info');
    };

    // --- FLASHCARDS (Leitner System) ---
    const addFlashcard = (cardData: Omit<Flashcard, 'id' | 'boxId' | 'nextReviewDate' | 'createdAt'>) => {
        const newCard: Flashcard = {
            ...cardData,
            id: crypto.randomUUID(),
            boxId: 1,
            createdAt: toIsoString(new Date()),
            nextReviewDate: toIsoString(addDays(new Date(), 1)),
        };
        setFlashcards((prev) => [...prev, newCard]);
        if (isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_flashcard', entityId: newCard.id, payload: newCard }).then(setSyncQueueCount);
        }
        showToast('به جعبه لایتنر اضافه شد (جعبه ۱)', 'success');
        addXp(10);
    };

    const reviewFlashcard = (id: string, success: boolean) => {
        let updatedCard: Flashcard | undefined;
        const nextCards = flashcards.map((c) => {
            if (c.id === id) {
                let newBox = c.boxId;
                let daysToNext = 1;

                if (success) {
                    newBox = c.boxId < 5 ? c.boxId + 1 : 5;
                    const intervals: Record<number, number> = { 1: 1, 2: 2, 3: 4, 4: 8, 5: 15 };
                    daysToNext = intervals[newBox] || 1;
                    addXp(15);
                    showToast(`کارت به جعبه ${newBox} منتقل شد`, 'success');
                } else {
                    newBox = 1;
                    daysToNext = 1;
                    showToast('کارت به جعبه ۱ برگشت', 'warning');
                }

                updatedCard = {
                    ...c,
                    boxId: newBox,
                    lastReviewedDate: toIsoString(new Date()),
                    nextReviewDate: toIsoString(addDays(new Date(), daysToNext)),
                };
                return updatedCard;
            }
            return c;
        });
        setFlashcards(nextCards);
        if (updatedCard && isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_flashcard', entityId: id, payload: updatedCard }).then(setSyncQueueCount);
        }
    };

    const deleteFlashcard = (id: string) => {
        setFlashcards((prev) => prev.filter((c) => c.id !== id));
        if (isCloudSyncAllowed(db, userId, user)) {
            void syncEngine.recordTombstone(userId, 'flashcards', id);
            syncEngine.enqueue(userId, { type: 'delete_flashcard', entityId: id }).then(setSyncQueueCount);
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
            };
        },
        [startDate, currentDay]
    );

    const addTask = (task: SubjectTask) => {
        const newTask = normalizeTaskPayload(task);
        ensureSubjectsExist([newTask.subject]);
        setTasks((prev) => [...prev, newTask]);
        if (isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_task', entityId: newTask.id, payload: newTask }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        }
        logAction('add_task', `افزودن تسک: ${newTask.subject}`);
        showToast('تسک اضافه شد', 'success');
    };

    const addTasksBatch = (incomingTasks: SubjectTask[], sourceLabel = 'افزودن خودکار') => {
        if (!incomingTasks || incomingTasks.length === 0) return;
        const normalizedList = incomingTasks.map(normalizeTaskPayload);
        ensureSubjectsExist(normalizedList.map((t) => t.subject));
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
        }
        logAction('batch_add_tasks', `${sourceLabel}: ${normalizedList.length} تسک`);
        showToast(`${normalizedList.length} تسک اضافه شد`, 'success');
    };

    const updateTask = (updatedTask: SubjectTask) => {
        let finalDate = updatedTask.date;
        let finalDayId = updatedTask.dayId;
        const oldTask = tasks.find((t) => t.id === updatedTask.id);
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
        };
        setTasks((prev) => prev.map((t) => (t.id === updatedTask.id ? normalized : t)));
        if (isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_task', entityId: normalized.id, payload: normalized }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        }
        logAction('update_task', `ویرایش: ${updatedTask.subject}`);
    };

    const deleteTask = (taskId: string) => {
        const taskIndex = tasks.findIndex((t) => t.id === taskId);
        if (taskIndex === -1) return;
        const deletedTask = tasks[taskIndex];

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
                    setTasks((prev) => {
                        if (prev.some((t) => t.id === deletedTask.id)) return prev;
                        const next = [...prev];
                        const insertAt = Math.min(taskIndex, next.length);
                        next.splice(insertAt, 0, deletedTask);
                        return next;
                    });
                    if (isCloudSyncAllowed(db, userId, user)) {
                        void syncEngine.clearTombstone(userId, 'tasks', deletedTask.id);
                        syncEngine
                            .enqueue(userId, { type: 'upsert_task', entityId: deletedTask.id, payload: deletedTask })
                            .then((c) => {
                                setSyncQueueCount(c);
                                scheduleFastCloudFlush();
                            });
                    }
                    logAction('restore_task', `بازگردانی: ${deletedTask.subject}`);
                    showToast('بازگردانی شد', 'success', { durationMs: 1800 });
                },
            },
        });
    };

    const toggleTask = (taskId: string) => {
        let completedDateToCheck: string | null = null;
        let wasCompleted = false;

        const nextTasks = tasks.map((t) => {
            if (t.id === taskId) {
                const newState = !t.isCompleted;
                wasCompleted = newState;
                completedDateToCheck = t.date;
                let rewardType: keyof typeof XP_REWARDS = 'COMPLETE_TASK';
                if (t.studyType === 'exam') rewardType = 'COMPLETE_EXAM';
                else if (t.studyType === 'analysis' || t.studyType === 'review') rewardType = 'COMPLETE_ANALYSIS';

                const reward = getXpReward(rewardType, streakStats.currentStreak);
                newState ? addXp(reward) : addXp(-reward);
                if (newState) {
                    soundFX.playSuccess();
                } else {
                    soundFX.playClick();
                }
                return {
                    ...t,
                    isCompleted: newState,
                    status: newState ? ('completed' as TaskStatus) : ('todo' as TaskStatus),
                };
            }
            return t;
        });

        setTasks(nextTasks);

        const toggledTask = nextTasks.find((t) => t.id === taskId);
        if (toggledTask && isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_task', entityId: toggledTask.id, payload: toggledTask }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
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
        let updated: SubjectTask | undefined;
        setTasks((prev) =>
            prev.map((t) => {
                if (t.id === taskId) {
                    updated = { ...t, blocks };
                    return updated;
                }
                return t;
            })
        );
        if (updated && isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_task', entityId: taskId, payload: updated }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        }
    };

    const toggleTaskMIT = (taskId: string) => {
        let updated: SubjectTask | undefined;
        setTasks((prev) =>
            prev.map((t) => {
                if (t.id === taskId) {
                    updated = { ...t, isMIT: !t.isMIT };
                    return updated;
                }
                return t;
            })
        );
        if (updated && isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_task', entityId: taskId, payload: updated }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        }
    };

    const updateTaskStatus = (taskId: string, status: TaskStatus) => {
        let targetTask: SubjectTask | undefined;
        const nextTasks = tasks.map((t) => {
            if (t.id !== taskId) return t;
            const isCompleted = status === 'completed';
            if (isCompleted !== t.isCompleted) {
                const reward = getXpReward('COMPLETE_TASK', streakStats.currentStreak);
                isCompleted ? addXp(reward) : addXp(-reward);
                if (isCompleted) soundFX.playSuccess();
            }
            const res = { ...t, status, isCompleted };
            targetTask = res;
            return res;
        });
        setTasks(nextTasks);

        if (targetTask && isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_task', entityId: taskId, payload: targetTask }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        }
    };

    const moveTaskToDate = (taskId: string, newIsoDate: string) => {
        let targetTask: SubjectTask | undefined;
        const nextTasks = tasks.map((t) => {
            if (t.id === taskId) {
                const res = { ...t, date: newIsoDate, dayId: 0, isCustom: true };
                targetTask = res;
                return res;
            }
            return t;
        });
        setTasks(nextTasks);

        if (targetTask && isCloudSyncAllowed(db, userId, user)) {
            syncEngine.enqueue(userId, { type: 'upsert_task', entityId: taskId, payload: targetTask }).then((c) => {
                setSyncQueueCount(c);
                scheduleFastCloudFlush();
            });
        }
        showToast('تسک منتقل شد', 'success');
    };

    const scheduleReview = (taskId: string, daysLater: number) => {
        const task = tasks.find((t) => t.id === taskId);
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
        };
        addTask(reviewTask);
        showToast(`مرور برای ${daysLater} روز دیگر تنظیم شد`, 'success');
    };

    const shiftIncompleteTasks = () => {
        askConfirm('انتقال به فردا', 'تسک‌های انجام نشده امروز به فردا منتقل شوند؟', () => {
            const todayStr = getDayDate(currentDay);
            const tomorrowStr = toIsoString(addDays(todayStr, 1));
            const moved: SubjectTask[] = [];
            const nextTasks = tasks.map((t) => {
                if (t.date === todayStr && !t.isCompleted) {
                    const updated = { ...t, date: tomorrowStr, dayId: 0, isCustom: true };
                    moved.push(updated);
                    return updated;
                }
                return t;
            });
            setTasks(nextTasks);
            if (moved.length > 0 && isCloudSyncAllowed(db, userId, user)) {
                syncEngine
                    .enqueueMany(
                        userId,
                        moved.map((t) => ({ type: 'upsert_task' as const, entityId: t.id, payload: t }))
                    )
                    .then(setSyncQueueCount);
            }
            showToast('تسک‌ها منتقل شدند', 'success');
        });
    };

    const rebalancePlan = () => {
        const todayStr = getLogicalDateKey(new Date(), dayCutoffHour);
        const overdueTasks = tasks.filter((t) => !t.isCompleted && t.date < todayStr);
        if (overdueTasks.length === 0) {
            showToast('شما هیچ تسک عقب‌افتاده‌ای ندارید!', 'info');
            return;
        }

        const remainingDays = Math.max(1, totalDays - todayDayId);
        askConfirm(
            'تعادل دوباره (Rebalance)',
            `${overdueTasks.length} تسک عقب‌افتاده پیدا شد. آیا می‌خواهید آنها را روی ${remainingDays} روز آینده پخش کنید؟`,
            () => {
                const newTasks = [...tasks];
                const rebalanced: SubjectTask[] = [];
                overdueTasks.forEach((overdueT, idx) => {
                    const offset = idx % remainingDays;
                    const newDateStr = toIsoString(addDays(todayStr, offset));
                    const taskIndex = newTasks.findIndex((t) => t.id === overdueT.id);
                    if (taskIndex !== -1) {
                        const updated = { ...newTasks[taskIndex], date: newDateStr, dayId: 0, isCustom: true };
                        newTasks[taskIndex] = updated;
                        rebalanced.push(updated);
                    }
                });
                setTasks(newTasks);
                if (rebalanced.length > 0 && isCloudSyncAllowed(db, userId, user)) {
                    syncEngine
                        .enqueueMany(
                            userId,
                            rebalanced.map((t) => ({ type: 'upsert_task' as const, entityId: t.id, payload: t }))
                        )
                        .then(setSyncQueueCount);
                }
                showToast('تسک‌های عقب‌افتاده با موفقیت پخش شدند', 'success');
                logAction('rebalance', 'پخش دوباره تسک‌های عقب‌افتاده');
            }
        );
    };

    // --- ROUTINE ---
    const toggleRoutineSlot = (dayId: number, slotId: number) => {
        const key = `${dayId}-${slotId}`;
        setCompletedRoutine((prev) => {
            const exists = prev.includes(key);
            const reward = getXpReward('COMPLETE_ROUTINE');
            exists ? addXp(-reward) : addXp(reward);
            return exists ? prev.filter((k) => k !== key) : [...prev, key];
        });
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

    const setMood = (date: string, mood: MoodType) => setMoods((prev) => ({ ...prev, [date]: mood }));
    const logStudyHours = (date: string, hours: number) => setStudyHoursLog((prev) => ({ ...prev, [date]: hours }));
    const getStudyHoursForDate = (date: string) => studyHoursLog[date] ?? -1;
    const saveDailyNote = (date: string, note: string) => {
        setDailyNotes((prev) => ({ ...prev, [date]: note }));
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
                    ? ({ ...safeData.settings, geminiApiKey: undefined } as AppSettings)
                    : undefined;
            askConfirm(
                'بازگردانی',
                'اطلاعات فعلی حذف می‌شود. ادامه می‌دهید؟',
                () => {
                    if (safeData.tasks) setTasks(safeData.tasks);
                    if (safeData.userName) setUserNameState(safeData.userName);
                    if (safeData.routine) setCompletedRoutine(safeData.routine);
                    if (safeData.routineTemplate) setRoutineTemplateState(safeData.routineTemplate);
                    if (safeData.notes) setDailyNotes(safeData.notes);
                    if (safeData.xp !== undefined) setXp(Math.min(5_000_000, Math.max(0, safeData.xp)));
                    if (safeData.moods) setMoods(safeData.moods);
                    if (safeData.subjects && safeData.subjects.length > 0) setSubjects(safeData.subjects);
                    if (safeData.totalDays) setTotalDaysState(safeData.totalDays);
                    if (safeData.archivedPlans) setArchivedPlans(safeData.archivedPlans);
                    if (safeData.flashcards) setFlashcards(safeData.flashcards);
                    if (safeData.logs) setAuditLog(safeData.logs);
                    if (safeData.studyHoursLog) setStudyHoursLog(safeData.studyHoursLog);
                    if (safeData.sessions) setSessions(safeData.sessions);
                    if (safeData.notebookPages) setNotebookPages(safeData.notebookPages);
                    if (safeData.stylusStrokes) setStylusStrokes(safeData.stylusStrokes);
                    if (safeData.startDate) {
                        setStartDateState(safeData.startDate);
                        recalcToday(safeData.startDate, safeData.totalDays || totalDays);
                    }
                    applySettingsPayload(safeSettings);
                    showToast('اطلاعات بازگردانی شد', 'success');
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
                await StorageManager.clearAll(userId || 'parsaplan_local_user');
                localStorage.clear();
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
            if (newSettings.darkMode !== undefined) setDarkMode(newSettings.darkMode);

            if (newSettings.stream && newSettings.stream !== stream) {
                setStream(newSettings.stream);
                const newDefaultSubjects = seedDefaultSubjectsForStream(newSettings.stream);
                setSubjects((prev) => {
                    const customSubs = prev.filter((s) => !SUBJECT_LISTS[stream]?.includes(s.name));
                    return [...newDefaultSubjects, ...customSubs];
                });
            } else if (newSettings.stream) {
                setStream(newSettings.stream);
            }

            if (newSettings.geminiModel) setGeminiModel(normalizeGeminiModelId(newSettings.geminiModel));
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
        },
        [setDarkMode, stream]
    );

    const setGeminiApiKey = useCallback(
        (key: string) => {
            StorageManager.saveLocalGeminiKey(key);
            setGeminiApiKeyState(key);
            showToast(key ? 'API Key به‌صورت محلی در دستگاه ذخیره شد ✓' : 'API Key حذف شد', key ? 'success' : 'info');
        },
        [showToast]
    );

    const currentSettings = useMemo(() => buildSettingsObject(true), [buildSettingsObject]);

    const syncStatusRef = useRef<StoreSyncStatusContextType>({
        saveStatus,
        isSyncing,
        syncQueueCount,
        deadLetterCount,
        lastSyncTime,
    });
    syncStatusRef.current = {
        saveStatus,
        isSyncing,
        syncQueueCount,
        deadLetterCount,
        lastSyncTime,
    };

    const syncStatusValue = useMemo<StoreSyncStatusContextType>(
        () => ({
            saveStatus,
            isSyncing,
            syncQueueCount,
            deadLetterCount,
            lastSyncTime,
        }),
        [saveStatus, isSyncing, syncQueueCount, deadLetterCount, lastSyncTime]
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
            setViewMode,
            showQuotes,
            toggleShowQuotes,
            toasts,
            showToast,
            removeToast,
            confirmState,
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
            geminiApiKey,
            setGeminiApiKey,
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
            toasts,
            confirmState,
            tasks,
            currentDay,
            startDate,
            routineTemplate,
            completedRoutine,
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
            isTimerOpen,
            showConfetti,
            isCommandPaletteOpen,
            isAiPanelOpen,
            sidebarCollapsed,
            currentSettings,
            geminiApiKey,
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
        };
    }
    throw new Error('useStoreSyncStatus must be used within StoreProvider');
};
