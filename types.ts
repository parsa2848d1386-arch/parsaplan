
export type StreamType = 'life' | 'work' | 'general' | 'riazi' | 'tajrobi' | 'ensani';
export type StudyType =
    | 'task'
    | 'project'
    | 'habit'
    | 'health'
    | 'meeting'
    | 'creative'
    | 'exam'
    | 'analysis'
    | 'test_educational'
    | 'test_speed'
    | 'review'
    | 'study'
    | (string & {});

export interface CustomActivityType {
    id: string;
    label: string;
    icon?: string;
}
export type TaskPriority = 'urgent' | 'high' | 'medium' | 'low';
export type TaskStatus = 'todo' | 'in_progress' | 'completed' | 'cancelled';
export type EnergyLevel = 'high' | 'medium' | 'low';

export type BlockType =
    | 'text'
    | 'heading1'
    | 'heading2'
    | 'heading3'
    | 'checklist'
    | 'toggle'
    | 'callout'
    | 'code'
    | 'math'
    | 'quote'
    | 'divider';

export interface BlockNote {
    id: string;
    type: BlockType;
    content: string;
    checked?: boolean;
    collapsed?: boolean;
    children?: BlockNote[];
    language?: string;
    color?: string;
}

export interface SubTask {
    id: string;
    subject: string;
    topic: string;
    testStats?: TestStats;
}

// Categories by Workspace Mode (Life, Work, General Learning & Academic)
export const SUBJECT_LISTS: Record<StreamType, string[]> = {
    life: [
        'کار و پروژه',
        'توسعه فردی',
        'ورزش و سلامت',
        'مالی و بودجه',
        'خانواده و روابط',
        'مطالعه و کتاب',
        'خرید و کارهای منزل',
        'تفریح و استراحت',
        'شخصی',
    ],
    work: [
        'کار و پروژه',
        'مهارت و کدنویسی',
        'جلسات و هماهنگی',
        'مالی و بودجه',
        'بازاریابی و محتوا',
        'مطالعه و کتاب',
        'توسعه فردی',
        'شخصی',
    ],
    riazi: [
        'ریاضیات', 'هندسه', 'آمار و احتمال', 'ریاضیات گسسته', 'فیزیک', 'شیمی',
        'ادبیات فارسی', 'نگارش', 'دین و زندگی', 'عربی', 'زبان انگلیسی', 'سلامت و بهداشت', 'مدیریت خانواده', 'آمادگی دفاعی', 'هویت اجتماعی', 'تفکر و سواد رسانه‌ای',
        'آزمایشگاه علوم تجربی'
    ],
    tajrobi: [
        'زیست‌شناسی',
        'شیمی',
        'فیزیک',
        'ریاضیات',
        'زمین‌شناسی',
        'ادبیات فارسی',
        'نگارش',
        'دین و زندگی',
        'عربی',
        'زبان انگلیسی',
        'سلامت و بهداشت',
        'هویت اجتماعی',
        'مدیریت خانواده',
        'تفکر و سواد رسانه‌ای',
        'آمادگی دفاعی',
        'آزمایشگاه علوم تجربی',
    ],
    ensani: [
        'ریاضی و آمار', 'علوم و فنون ادبی', 'عربی اختصاصی', 'تاریخ', 'جغرافیا', 'جامعه‌شناسی', 'فلسفه', 'منطق', 'اقتصاد', 'روان‌شناسی',
        'ادبیات فارسی', 'نگارش', 'دین و زندگی', 'عربی', 'زبان انگلیسی', 'سلامت و بهداشت', 'مدیریت خانواده', 'آمادگی دفاعی', 'هویت اجتماعی', 'تفکر و سواد رسانه‌ای'
    ],
    general: [
        'مطالعه و کتاب', 'زبان انگلیسی', 'مهارت و کدنویسی', 'ادبیات فارسی', 'توسعه فردی', 'کار و پروژه', 'شخصی'
    ]
};

export enum Subject {
    Biology = 'زیست‌شناسی',
    Physics = 'فیزیک',
    Chemistry = 'شیمی',
    Math = 'ریاضیات',
    Custom = 'شخصی',
}

// Subject icons mapping
const COLORS = ['rose', 'lime', 'green', 'red', 'emerald', 'orange', 'stone', 'sky', 'cyan', 'violet', 'blue', 'amber', 'teal', 'purple', 'pink', 'indigo', 'slate', 'zinc', 'yellow', 'fuchsia', 'gray'];

// Safelist for Tailwind Scanner
// bg-rose-50 bg-rose-100 bg-rose-500 text-rose-500 text-rose-600 text-rose-800 dark:bg-rose-500/20 dark:text-rose-300 dark:text-rose-400 border-rose-200 border-rose-300 dark:border-rose-700 hover:bg-rose-100 dark:hover:bg-rose-900/30
// bg-lime-50 bg-lime-100 bg-lime-500 text-lime-500 text-lime-600 text-lime-800 dark:bg-lime-500/20 dark:text-lime-300 dark:text-lime-400 border-lime-200 border-lime-300 dark:border-lime-700 hover:bg-lime-100 dark:hover:bg-lime-900/30
// bg-green-50 bg-green-100 bg-green-500 text-green-500 text-green-600 text-green-800 dark:bg-green-500/20 dark:text-green-300 dark:text-green-400 border-green-200 border-green-300 dark:border-green-700 hover:bg-green-100 dark:hover:bg-green-900/30
// bg-red-50 bg-red-100 bg-red-500 text-red-500 text-red-600 text-red-800 dark:bg-red-500/20 dark:text-red-300 dark:text-red-400 border-red-200 border-red-300 dark:border-red-700 hover:bg-red-100 dark:hover:bg-red-900/30
// bg-emerald-50 bg-emerald-100 bg-emerald-500 text-emerald-500 text-emerald-600 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300 dark:text-emerald-400 border-emerald-200 border-emerald-300 dark:border-emerald-700 hover:bg-emerald-100 dark:hover:bg-emerald-900/30
// bg-orange-50 bg-orange-100 bg-orange-500 text-orange-500 text-orange-600 text-orange-800 dark:bg-orange-500/20 dark:text-orange-300 dark:text-orange-400 border-orange-200 border-orange-300 dark:border-orange-700 hover:bg-orange-100 dark:hover:bg-orange-900/30
// bg-stone-50 bg-stone-100 bg-stone-500 text-stone-500 text-stone-600 text-stone-800 dark:bg-stone-500/20 dark:text-stone-300 dark:text-stone-400 border-stone-200 border-stone-300 dark:border-stone-700 hover:bg-stone-100 dark:hover:bg-stone-900/30
// bg-sky-50 bg-sky-100 bg-sky-500 text-sky-500 text-sky-600 text-sky-800 dark:bg-sky-500/20 dark:text-sky-300 dark:text-sky-400 border-sky-200 border-sky-300 dark:border-sky-700 hover:bg-sky-100 dark:hover:bg-sky-900/30
// bg-cyan-50 bg-cyan-100 bg-cyan-500 text-cyan-500 text-cyan-600 text-cyan-800 dark:bg-cyan-500/20 dark:text-cyan-300 dark:text-cyan-400 border-cyan-200 border-cyan-300 dark:border-cyan-700 hover:bg-cyan-100 dark:hover:bg-cyan-900/30
// bg-violet-50 bg-violet-100 bg-violet-500 text-violet-500 text-violet-600 text-violet-800 dark:bg-violet-500/20 dark:text-violet-300 dark:text-violet-400 border-violet-200 border-violet-300 dark:border-violet-700 hover:bg-violet-100 dark:hover:bg-violet-900/30
// bg-blue-50 bg-blue-100 bg-blue-500 text-blue-500 text-blue-600 text-blue-800 dark:bg-blue-500/20 dark:text-blue-300 dark:text-blue-400 border-blue-200 border-blue-300 dark:border-blue-700 hover:bg-blue-100 dark:hover:bg-blue-900/30
// bg-amber-50 bg-amber-100 bg-amber-500 text-amber-500 text-amber-600 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300 dark:text-amber-400 border-amber-200 border-amber-300 dark:border-amber-700 hover:bg-amber-100 dark:hover:bg-amber-900/30
// bg-teal-50 bg-teal-100 bg-teal-500 text-teal-500 text-teal-600 text-teal-800 dark:bg-teal-500/20 dark:text-teal-300 dark:text-teal-400 border-teal-200 border-teal-300 dark:border-teal-700 hover:bg-teal-100 dark:hover:bg-teal-900/30
// bg-purple-50 bg-purple-100 bg-purple-500 text-purple-500 text-purple-600 text-purple-800 dark:bg-purple-500/20 dark:text-purple-300 dark:text-purple-400 border-purple-200 border-purple-300 dark:border-purple-700 hover:bg-purple-100 dark:hover:bg-purple-900/30
// bg-pink-50 bg-pink-100 bg-pink-500 text-pink-500 text-pink-600 text-pink-800 dark:bg-pink-500/20 dark:text-pink-300 dark:text-pink-400 border-pink-200 border-pink-300 dark:border-pink-700 hover:bg-pink-100 dark:hover:bg-pink-900/30
// bg-indigo-50 bg-indigo-100 bg-indigo-500 text-indigo-500 text-indigo-600 text-indigo-800 dark:bg-indigo-500/20 dark:text-indigo-300 dark:text-indigo-400 border-indigo-200 border-indigo-300 dark:border-indigo-700 hover:bg-indigo-100 dark:hover:bg-indigo-900/30
// bg-slate-50 bg-slate-100 bg-slate-500 text-slate-500 text-slate-600 text-slate-800 dark:bg-slate-500/20 dark:text-slate-300 dark:text-slate-400 border-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-900/30
// bg-zinc-50 bg-zinc-100 bg-zinc-500 text-zinc-500 text-zinc-600 text-zinc-800 dark:bg-zinc-500/20 dark:text-zinc-300 dark:text-zinc-400 border-zinc-200 border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-900/30
// bg-yellow-50 bg-yellow-100 bg-yellow-500 text-yellow-500 text-yellow-600 text-yellow-800 dark:bg-yellow-500/20 dark:text-yellow-300 dark:text-yellow-400 border-yellow-200 border-yellow-300 dark:border-yellow-700 hover:bg-yellow-100 dark:hover:bg-yellow-900/30
// bg-fuchsia-50 bg-fuchsia-100 bg-fuchsia-500 text-fuchsia-500 text-fuchsia-600 text-fuchsia-800 dark:bg-fuchsia-500/20 dark:text-fuchsia-300 dark:text-fuchsia-400 border-fuchsia-200 border-fuchsia-300 dark:border-fuchsia-700 hover:bg-fuchsia-100 dark:hover:bg-fuchsia-900/30
// bg-gray-50 bg-gray-100 bg-gray-500 text-gray-500 text-gray-600 text-gray-800 dark:bg-gray-500/20 dark:text-gray-300 dark:text-gray-400 border-gray-200 border-gray-300 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-900/30

export const SUBJECT_ICONS: Record<string, { icon: string; color: string; bgColor: string }> = {
    // Universal Life & Work Categories
    'کار و پروژه': { icon: '💼', color: 'indigo', bgColor: 'bg-indigo-50 dark:bg-indigo-500/20' },
    'توسعه فردی': { icon: '🌱', color: 'emerald', bgColor: 'bg-emerald-50 dark:bg-emerald-500/20' },
    'ورزش و سلامت': { icon: '🏋️', color: 'rose', bgColor: 'bg-rose-50 dark:bg-rose-500/20' },
    'مالی و بودجه': { icon: '💳', color: 'amber', bgColor: 'bg-amber-50 dark:bg-amber-500/20' },
    'خانواده و روابط': { icon: '🏡', color: 'pink', bgColor: 'bg-pink-50 dark:bg-pink-500/20' },
    'مطالعه و کتاب': { icon: '📖', color: 'blue', bgColor: 'bg-blue-50 dark:bg-blue-500/20' },
    'مهارت و کدنویسی': { icon: '💻', color: 'cyan', bgColor: 'bg-cyan-50 dark:bg-cyan-500/20' },
    'جلسات و هماهنگی': { icon: '🤝', color: 'violet', bgColor: 'bg-violet-50 dark:bg-violet-500/20' },
    'بازاریابی و محتوا': { icon: '🎨', color: 'purple', bgColor: 'bg-purple-50 dark:bg-purple-500/20' },
    'خرید و کارهای منزل': { icon: '🛒', color: 'orange', bgColor: 'bg-orange-50 dark:bg-orange-500/20' },
    'تفریح و استراحت': { icon: '☕', color: 'teal', bgColor: 'bg-teal-50 dark:bg-teal-500/20' },

    // Common (عمومی)
    'ادبیات فارسی': { icon: '📜', color: 'rose', bgColor: 'bg-rose-50 dark:bg-rose-500/20' },
    'نگارش': { icon: '✍️', color: 'rose', bgColor: 'bg-rose-50 dark:bg-rose-500/20' },
    'عربی': { icon: '🕌', color: 'lime', bgColor: 'bg-lime-50 dark:bg-lime-500/20' },
    'دین و زندگی': { icon: '☪️', color: 'green', bgColor: 'bg-green-50 dark:bg-green-500/20' },
    'زبان انگلیسی': { icon: '🇬🇧', color: 'red', bgColor: 'bg-red-50 dark:bg-red-500/20' },
    'سلامت و بهداشت': { icon: '🏥', color: 'emerald', bgColor: 'bg-emerald-50 dark:bg-emerald-500/20' },
    'مدیریت خانواده': { icon: '👨‍👩‍👧‍👦', color: 'orange', bgColor: 'bg-orange-50 dark:bg-orange-500/20' },
    'آمادگی دفاعی': { icon: '🛡️', color: 'stone', bgColor: 'bg-stone-50 dark:bg-stone-500/20' },
    'هویت اجتماعی': { icon: '🆔', color: 'sky', bgColor: 'bg-sky-50 dark:bg-sky-500/20' },
    'تفکر و سواد رسانه‌ای': { icon: '📺', color: 'cyan', bgColor: 'bg-cyan-50 dark:bg-cyan-500/20' },

    // Experimental Sciences (تجربی)
    'زیست‌شناسی': { icon: '🧬', color: 'emerald', bgColor: 'bg-emerald-50 dark:bg-emerald-500/20' },
    'فیزیک': { icon: '⚛️', color: 'violet', bgColor: 'bg-violet-50 dark:bg-violet-500/20' },
    'شیمی': { icon: '🧪', color: 'orange', bgColor: 'bg-orange-50 dark:bg-orange-500/20' },
    'ریاضیات': { icon: '📐', color: 'blue', bgColor: 'bg-blue-50 dark:bg-blue-500/20' },
    'زمین‌شناسی': { icon: '🌍', color: 'amber', bgColor: 'bg-amber-50 dark:bg-amber-500/20' },
    'آزمایشگاه علوم تجربی': { icon: '🔬', color: 'teal', bgColor: 'bg-teal-50 dark:bg-teal-500/20' },

    // Math field (ریاضی)
    'هندسه': { icon: '📏', color: 'cyan', bgColor: 'bg-cyan-50 dark:bg-cyan-500/20' },
    'حسابان': { icon: '∫', color: 'purple', bgColor: 'bg-purple-50 dark:bg-purple-500/20' },
    'آمار و احتمال': { icon: '📊', color: 'pink', bgColor: 'bg-pink-50 dark:bg-pink-500/20' },
    'گسسته': { icon: '🔢', color: 'indigo', bgColor: 'bg-indigo-50 dark:bg-indigo-500/20' },

    // Humanities (انسانی)
    'ریاضی و آمار': { icon: '📈', color: 'blue', bgColor: 'bg-blue-50 dark:bg-blue-500/20' },
    'علوم و فنون ادبی': { icon: '📖', color: 'rose', bgColor: 'bg-rose-50 dark:bg-rose-500/20' },
    'عربی اختصاصی': { icon: '🕌', color: 'lime', bgColor: 'bg-lime-50 dark:bg-lime-500/20' },
    'جامعه‌شناسی': { icon: '👥', color: 'sky', bgColor: 'bg-sky-50 dark:bg-sky-500/20' },
    'تاریخ': { icon: '🏛️', color: 'stone', bgColor: 'bg-stone-50 dark:bg-stone-500/20' },
    'جغرافیا': { icon: '🗺️', color: 'emerald', bgColor: 'bg-emerald-50 dark:bg-emerald-500/20' },
    'روان‌شناسی': { icon: '🧠', color: 'fuchsia', bgColor: 'bg-fuchsia-50 dark:bg-fuchsia-500/20' },
    'فلسفه': { icon: '💭', color: 'slate', bgColor: 'bg-slate-50 dark:bg-slate-500/20' },
    'منطق': { icon: '🔗', color: 'zinc', bgColor: 'bg-zinc-50 dark:bg-zinc-500/20' },
    'اقتصاد': { icon: '💰', color: 'yellow', bgColor: 'bg-yellow-50 dark:bg-yellow-500/20' },

    // Default for custom
    'شخصی': { icon: '📌', color: 'gray', bgColor: 'bg-gray-50 dark:bg-gray-500/20' },
};

// Get subject styling
export const getSubjectStyle = (subjectName: string) => {
    return SUBJECT_ICONS[subjectName] || { icon: '📚', color: 'gray', bgColor: 'bg-gray-50 dark:bg-gray-500/20' };
};

// Custom Subject interface for user-defined subjects
export interface CustomSubject {
    id: string;
    name: string;
    icon: string;
    color: string;
}

export interface DailyRoutineSlot {
    id: number;
    time: string;
    title: string;
    description: string;
    icon: string;
    type: 'test' | 'review' | 'rest' | 'class';
}

export interface TestStats {
    correct: number;
    wrong: number;
    total: number;
}

export interface SubjectTask {
    id: string;
    dayId: number;
    date: string;
    subject: string;
    topic: string;
    details: string;
    testRange?: string;
    isCompleted: boolean;
    note?: string;
    isCustom?: boolean;

    // New Analysis Metrics
    actualDuration?: number;
    qualityRating?: number;
    testStats?: TestStats;

    // New Fields for Exam/Study Types
    studyType?: StudyType;
    subTasks?: SubTask[];

    // New Feature: Tags
    tags?: string[];

    // Phase 2+ Upgrade: Timeblocking, Notion Blocks & Synergy Bridge
    startTime?: string; // "HH:mm"
    durationMinutes?: number;
    priority?: TaskPriority;
    status?: TaskStatus;
    isMIT?: boolean;
    energyLevel?: EnergyLevel;
    blocks?: BlockNote[];
    sessionsCount?: number;
    lastStudiedAt?: string;

    // Concurrency & OCC Metadata (Milestone 3)
    updatedAt?: number;
    version?: number;
    clientMutationId?: string;
    deletedAt?: number | null;
}

export type TimerMode = 'stopwatch' | 'pomodoro' | 'exam' | 'countdown';
export type AmbientSoundType = 'none' | 'white' | 'pink' | 'brown' | 'ocean' | 'rain' | 'fireplace' | 'binaural';

export interface StudySessionSegment {
    startedAt: string; // ISO datetime
    endedAt: string; // ISO datetime
}

export interface StudySession {
    id: string;
    subjectId: string;
    subjectName: string;
    taskId?: string;
    taskTitle?: string;
    durationSeconds: number;
    startedAt: string; // ISO datetime
    endedAt: string; // ISO datetime
    activeSegments?: StudySessionSegment[];
    logicalDate: string; // YYYY-MM-DD using dayCutoffHour (default 05:00 AM)
    mode: TimerMode;
    laps?: number[];
    interruptionCount?: number;
    interruptionSeconds?: number;
    notes?: string;
    updatedAt?: number;
    version?: number;
    clientMutationId?: string;
    deletedAt?: number | null;
}

export interface DDayTarget {
    title: string;
    targetDate: string; // YYYY-MM-DD
}

export interface StreakResult {
    currentStreak: number;
    longestStreak: number;
    lastStudyDate?: string;
}

export interface HeatmapDayEntry {
    date: string; // YYYY-MM-DD
    totalMinutes: number;
    intensityLevel: 0 | 1 | 2 | 3 | 4;
}

export interface StylusPoint {
    x: number;
    y: number;
}

export interface StylusStroke {
    id: string;
    tool: 'pen' | 'highlighter' | 'eraser';
    color: string;
    width: number;
    points: StylusPoint[];
}

export interface NotebookPage {
    id: string;
    parentId: string | null;
    title: string;
    icon: string;
    sortOrder: number;
    blocks: BlockNote[];
    stylusStrokes?: StylusStroke[];
    isArchived?: boolean;
    createdAt: string;
    updatedAt: string;
    version?: number;
    clientMutationId?: string;
    deletedAt?: number | null;
}

export type LiveRoomPresenceStatus = 'STUDYING' | 'RESTING' | 'OFFLINE';

export interface LiveRoomPeer {
    uid: string;
    displayName: string;
    avatar: string;
    status: LiveRoomPresenceStatus;
    activeSubject?: string;
    activeTopic?: string;
    elapsedSeconds: number;
    dailyStudySeconds: number;
    cheersReceived: number;
    lastPing: number;
}

export interface LiveRoomMessage {
    id: string;
    senderId: string;
    senderName: string;
    text: string;
    createdAt: number;
}

export interface LiveRoomInfo {
    id: string;
    code: string;
    name: string;
    creatorId: string;
    creatorName?: string;
    category: string;
    description?: string;
    targetHours: number;
    maxMembers: number;
    isPublic: boolean;
    chatEnabled: boolean;
    dailyMessageQuota: number;
    createdAt: number;
    updatedAt?: number;
}

export interface PublicProfileSummary {
    id: string;
    userName: string;
    xp: number;
    level: number;
    progress: number;
    tasksCompleted: number;
    totalTasks: number;
    lastActive: number;
    examAverage?: number;
}

export interface PublicProfileDetail extends PublicProfileSummary {
    tasks?: Pick<SubjectTask, 'id' | 'subject' | 'topic' | 'isCompleted' | 'date'>[];
}

// New Feature: Audit Log
export interface LogEntry {
    id: string;
    timestamp: number;
    action: string;
    details: string;
}

// New Feature: Mood Tracking
export type MoodType =
    | 'excellent'
    | 'high-energy'
    | 'normal'
    | 'tired'
    | 'exhausted'
    | 'happy'
    | 'neutral'
    | 'sad'
    | 'energetic';
export interface MoodEntry {
    date: string;
    mood: MoodType;
}

// System Archive (سیستم خفن!)
export interface ArchivedPlan {
    id: string;
    title: string;
    startDate: string;
    endDate: string;
    totalTasks: number;
    completedTasks: number;
    averageQuality?: number;
    tasks: SubjectTask[];
    stream: StreamType;
}

// New Feature: Leitner Flashcards (Phase 6)
export interface Flashcard {
    id: string;
    question: string;
    answer: string;
    subject: string;
    topic: string;
    boxId: number; // 1 to 5
    nextReviewDate: string; // ISO Date String
    lastReviewedDate?: string;
    createdAt: string;
    updatedAt?: number;
    version?: number;
    clientMutationId?: string;
    deletedAt?: number | null;
}

export interface RoutineSlotState {
    completed: boolean;
    updatedAt: number;
}

export interface SyncConflictEvent {
    id: string;
    entityType: 'task' | 'session' | 'flashcard' | 'page' | 'profile' | 'settings' | 'routine';
    entityId: string;
    field: string;
    label: string;
    winner: 'local' | 'remote';
    localValue?: unknown;
    remoteValue?: unknown;
    resolvedAt: number;
}

// New Feature: Routine Templates
export interface RoutineTemplate {
    id: string;
    name: string;
    slots: DailyRoutineSlot[];
}

// New Feature: Smart Notifications
export type ToastType = 'success' | 'error' | 'info' | 'warning';
export interface ToastAction {
    label: string;
    onClick: () => void;
}
export interface ToastMessage {
    id: string;
    message: string;
    type: ToastType;
    action?: ToastAction;
    durationMs?: number;
}

export interface ConfirmDialogState {
    isOpen: boolean;
    message: string;
    title: string;
    onConfirm: () => void;
    onCancel: () => void;
    type: 'danger' | 'info';
}

export interface FirebaseConfig {
    apiKey: string;
    authDomain: string;
    projectId: string;
    storageBucket: string;
    messagingSenderId: string;
    appId: string;
    firestoreDatabaseId?: string;
}

export type BlobatarShape =
    | 'boxy'
    | 'round'
    | 'organic'
    | 'capsule'
    | 'nub'
    | 'cloud'
    | 'droplet'
    | 'hexagon'
    | 'sun'
    | 'triangle';

export type BlobatarExpression =
    | 'idle'
    | 'happy'
    | 'focused'
    | 'thinking'
    | 'smug'
    | 'energetic'
    | 'celebrating'
    | 'sleepy'
    | 'fire'
    | 'genius'
    | 'zen'
    | 'determined';

export type BlobatarAnimationStyle = 'auto' | 'float' | 'bounce' | 'pulse' | 'wiggle' | 'none';

export interface BlobatarConfig {
    seed?: string;
    shape?: BlobatarShape | 'auto';
    hue?: number | 'auto';
    expression?: BlobatarExpression | 'auto';
    animation?: BlobatarAnimationStyle;
}

export type GeminiThinkingLevel = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export interface AppSettings {
    darkMode: boolean;
    bioTheme?: boolean;
    viewMode: 'normal' | 'compact';
    showQuotes: boolean;
    stream: StreamType;
    notifications: boolean;
    soundEnabled: boolean;
    hapticsEnabled?: boolean;
    language: 'fa' | 'en';
    geminiModel: string;
    geminiThinkingLevel?: GeminiThinkingLevel;
    hasUnreadAiMessage?: boolean;
    dayCutoffHour?: number; // Default 5 (05:00 AM YPT cycle)
    pomodoroWorkMinutes?: number; // Default 25
    pomodoroBreakMinutes?: number; // Default 5
    dailyCapacityMinutes?: number; // Default 360 (6 hours)
    strictLockEnabled?: boolean;
    anonymizedLeaderboard?: boolean;
    targetExamTitle?: string;
    targetExamDate?: string; // YYYY-MM-DD
    chronotype?: 'early_bird' | 'balanced' | 'night_owl';
    blobatar?: BlobatarConfig;
    customActivityTypes?: CustomActivityType[];
    hiddenActivityTypes?: string[];
}

export interface AppState {
    userName: string;
    tasks: SubjectTask[];
    completedRoutineIds: string[];
    currentDayIndex: number;
    archivedPlans: ArchivedPlan[];
    flashcards: Flashcard[];
    sessions?: StudySession[];
    notebookPages?: NotebookPage[];
}

export const SPECIALIZED_SUBJECTS: Record<StreamType, string[]> = {
    life: [],
    work: [],
    riazi: ['ریاضیات', 'هندسه', 'آمار و احتمال', 'ریاضیات گسسته', 'فیزیک', 'شیمی'],
    tajrobi: ['زیست‌شناسی', 'ریاضیات', 'فیزیک', 'شیمی', 'زمین‌شناسی', 'آزمایشگاه علوم تجربی'],
    ensani: ['ریاضی و آمار', 'علوم و فنون ادبی', 'عربی اختصاصی', 'تاریخ', 'جغرافیا', 'جامعه‌شناسی', 'فلسفه', 'منطق', 'اقتصاد', 'روان‌شناسی'],
    general: []
};

export const isSpecializedSubject = (stream: StreamType, subjectName: string): boolean => {
    if (stream === 'life' || stream === 'work' || stream === 'general') return true;
    const list = SPECIALIZED_SUBJECTS[stream] || [];
    return list.includes(subjectName);
};

/* ----------------------------------------------------------------
   Strict Web Speech API & Chat Session Types (Eliminates `any`)
   ---------------------------------------------------------------- */
export interface SpeechRecognitionAlternativeLike {
    transcript: string;
    confidence: number;
}

export interface SpeechRecognitionResultLike {
    readonly length: number;
    readonly isFinal: boolean;
    [index: number]: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionResultListLike {
    readonly length: number;
    [index: number]: SpeechRecognitionResultLike;
}

export interface SpeechRecognitionEventLike {
    readonly resultIndex: number;
    readonly results: SpeechRecognitionResultListLike;
}

export interface SpeechRecognitionErrorEventLike {
    readonly error: string;
    readonly message?: string;
}

export interface SpeechRecognitionInstance {
    lang: string;
    continuous: boolean;
    interimResults: boolean;
    start(): void;
    stop(): void;
    abort(): void;
    onstart: (() => void) | null;
    onend: (() => void) | null;
    onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
    onresult: ((event: SpeechRecognitionEventLike) => void | Promise<void>) | null;
}

export type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

export interface WindowWithSpeechRecognition extends Window {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
}

export interface StoredChatAttachment {
    type: 'image' | 'video' | 'file';
    url?: string;
    name: string;
}

export interface StoredChatMessage {
    id: string;
    text: string;
    sender: 'user' | 'ai';
    timestamp: Date | string;
    isError?: boolean;
    retryText?: string;
    pendingTasks?: Array<{
        id?: string;
        title: string;
        subject: string;
        topic: string;
        details: string;
        testRange?: string;
        tags?: string[];
        date: string;
        startTime?: string;
        durationMinutes?: number;
        priority?: TaskPriority;
        studyType?: StudyType;
        subTasks?: { subject: string; topic: string }[];
        isCompleted?: boolean;
    }>;
    tasksApplied?: boolean;
    attachments?: StoredChatAttachment[];
}


