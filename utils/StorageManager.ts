import {
    SubjectTask,
    DailyRoutineSlot,
    LogEntry,
    MoodType,
    CustomSubject,
    AppSettings,
    ArchivedPlan,
    Flashcard,
    StudySession,
    NotebookPage,
    StylusStroke,
    RoutineSlotState,
} from '../types';
import { get, set, del } from 'idb-keyval';

export interface AppDataV1 {
    tasks: SubjectTask[];
    userName: string;
    routine: string[];
    routineState?: Record<string, RoutineSlotState>;
    routineTemplate: DailyRoutineSlot[];
    notes: Record<string, string>;
    xp: number;
    logs: LogEntry[];
    moods: Record<string, MoodType>;
    startDate: string;
    totalDays?: number;
    subjects?: CustomSubject[];
    customSubjects?: CustomSubject[];
    archivedPlans?: ArchivedPlan[];
    flashcards?: Flashcard[];
    studyHoursLog?: Record<string, number>;
    sessions?: StudySession[];
    notebookPages?: NotebookPage[];
    stylusStrokes?: StylusStroke[];
    perfectDates?: Record<string, boolean>;
    settings: AppSettings;
    fieldUpdatedAt?: Record<string, number>;
    subcollectionsMigrated?: boolean;
    lastUpdated: number;
    schemaVersion?: number;
}

const CURRENT_SCHEMA_VERSION = 3;
const KEY_PREFIX = 'parsaplan_v4_';
const KEY_BACKUP = 'parsaplan_backup_v4';
const KEY_DATA_DEFAULT = KEY_PREFIX + 'full_data';
const KEY_LOCAL_GEMINI = 'parsaplan_local_gemini_key';

export interface StorageQuotaInfo {
    usageBytes: number;
    quotaBytes: number;
    percentUsed: number;
}

export class StorageManager {
    private static persistenceRequested = false;

    /**
     * Requests persistent IndexedDB storage so Safari/mobile browsers don't evict user plans after 7 days.
     */
    static async ensurePersistentStorage(): Promise<boolean> {
        if (this.persistenceRequested) return true;
        this.persistenceRequested = true;
        try {
            if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
                return await navigator.storage.persist();
            }
        } catch {
            // Ignore unsupported environments
        }
        return false;
    }

    /**
     * Inspects current origin storage usage and quota for QuotaExceededError prevention.
     */
    static async checkStorageQuota(): Promise<StorageQuotaInfo | null> {
        try {
            if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
                const est = await navigator.storage.estimate();
                const usageBytes = est.usage ?? 0;
                const quotaBytes = est.quota ?? 0;
                const percentUsed = quotaBytes > 0 ? Math.min(100, Math.round((usageBytes / quotaBytes) * 100)) : 0;
                return { usageBytes, quotaBytes, percentUsed };
            }
        } catch {
            // Ignore unsupported environments
        }
        return null;
    }

    private static isGuestScope(userId: string | undefined): boolean {
        return !userId || userId === 'parsaplan_local_user' || userId === 'parsaplan_main_user';
    }

    private static getScopedKey(userId: string | undefined): string {
        if (this.isGuestScope(userId)) {
            return KEY_DATA_DEFAULT;
        }
        return `${KEY_PREFIX}user_${userId}_data`;
    }

    /**
     * Security invariant: Gemini API keys must never be stored in browser storage.
     * Any legacy keys left over from older versions are actively purged.
     */
    static saveLocalGeminiKey(_key?: string): void {
        this.clearSensitiveLocalState();
    }

    static loadLocalGeminiKey(): string {
        this.clearSensitiveLocalState();
        return '';
    }

    /**
     * Clears sensitive transient secrets from browser storage (e.g., on logout).
     */
    static clearSensitiveLocalState(): void {
        try {
            localStorage.removeItem(KEY_LOCAL_GEMINI);
            localStorage.removeItem('gemini_api_key');
        } catch {
            // Ignore private mode restrictions
        }
    }

    static async save(data: Partial<AppDataV1>, userId?: string): Promise<boolean> {
        try {
            void this.ensurePersistentStorage();
            const quota = await this.checkStorageQuota();
            if (quota && quota.percentUsed >= 95) {
                console.warn('[StorageManager] Storage quota nearly full:', quota.percentUsed, '%');
            }
            const dataToSave = {
                ...data,
                schemaVersion: CURRENT_SCHEMA_VERSION,
                lastUpdated: Date.now(),
            };
            const key = this.getScopedKey(userId);
            await set(key, dataToSave);
            return true;
        } catch (e) {
            console.error('Storage Save Failed:', e);
            return false;
        }
    }

    /**
     * Strictly per-account rolling backup (prevents cross-account data leakage on shared browsers).
     */
    static async createBackup(userId?: string): Promise<boolean> {
        try {
            const key = this.getScopedKey(userId);
            const currentData = await get(key);
            if (currentData) {
                await set(key + '_backup', currentData);
                // Only guest/local scope touches the legacy unscoped backup key
                if (this.isGuestScope(userId)) {
                    await set(KEY_BACKUP, currentData);
                }
                return true;
            }
            return false;
        } catch (e) {
            console.error('Backup Failed:', e);
            return false;
        }
    }

    static async load(userId?: string): Promise<AppDataV1 | null> {
        try {
            const key = this.getScopedKey(userId);
            let parsedData = await get(key);

            if (!parsedData) {
                const localRaw = localStorage.getItem(key);
                if (localRaw) {
                    try {
                        parsedData = JSON.parse(localRaw);
                        await set(key, parsedData);
                    } catch (e) {
                        console.error('Failed to migrate localStorage data', e);
                    }
                }
            }

            if (parsedData) {
                return this.migrateDataIfNeeded(parsedData);
            }

            return await this.loadBackup(userId);
        } catch (e) {
            console.error('Storage Load Failed:', e);
            return null;
        }
    }

    private static async loadBackup(userId?: string): Promise<AppDataV1 | null> {
        try {
            const key = this.getScopedKey(userId);
            const backupKey = key + '_backup';
            const isGuest = this.isGuestScope(userId);

            // Security invariant (Cross-Account Isolation):
            // Authenticated accounts NEVER fall back to the unscoped global KEY_BACKUP.
            let parsedBackup = (await get(backupKey)) || (isGuest ? await get(KEY_BACKUP) : undefined);

            if (!parsedBackup) {
                const localBackupRaw = localStorage.getItem(backupKey) || (isGuest ? localStorage.getItem(KEY_BACKUP) : null);
                if (localBackupRaw) {
                    parsedBackup = JSON.parse(localBackupRaw);
                    await set(backupKey, parsedBackup);
                }
            }

            if (parsedBackup) {
                return this.migrateDataIfNeeded(parsedBackup);
            }
        } catch (e) {
            console.error('Backup load failed:', e);
        }
        return null;
    }

    private static migrateDataIfNeeded(rawData: unknown): AppDataV1 {
        const data = (typeof rawData === 'object' && rawData !== null ? { ...rawData } : {}) as Partial<AppDataV1> & Record<string, unknown>;
        const version = typeof data.schemaVersion === 'number' ? data.schemaVersion : 1;
        if (version < 2) {
            data.schemaVersion = 2;
        }
        if (version < 3) {
            // Normalize tasks for Phase 2+ multi-view & Notion block fields
            if (Array.isArray(data.tasks)) {
                data.tasks = data.tasks.map((t: SubjectTask) => ({
                    ...t,
                    status: t.status || (t.isCompleted ? 'completed' : 'todo'),
                    priority: t.priority || 'medium',
                    durationMinutes: t.durationMinutes ?? 60,
                    blocks: Array.isArray(t.blocks) ? t.blocks : [],
                }));
            }
            if (!Array.isArray(data.sessions)) data.sessions = [];
            if (!Array.isArray(data.notebookPages)) data.notebookPages = [];
            if (!Array.isArray(data.stylusStrokes)) data.stylusStrokes = [];
            if (data.settings) {
                data.settings.dayCutoffHour = data.settings.dayCutoffHour ?? 5;
                data.settings.pomodoroWorkMinutes = data.settings.pomodoroWorkMinutes ?? 25;
                data.settings.pomodoroBreakMinutes = data.settings.pomodoroBreakMinutes ?? 5;
                data.settings.dailyCapacityMinutes = data.settings.dailyCapacityMinutes ?? 360;
                // Security invariant: strip any legacy client-side geminiApiKey instead of storing in localStorage
                const settingsRecord = data.settings as unknown as Record<string, unknown>;
                if ('geminiApiKey' in settingsRecord) {
                    delete settingsRecord.geminiApiKey;
                }
                this.clearSensitiveLocalState();
            }
            data.schemaVersion = CURRENT_SCHEMA_VERSION;
        }
        return data as AppDataV1;
    }

    static async clearAll(userId?: string) {
        if (userId && !this.isGuestScope(userId)) {
            const key = this.getScopedKey(userId);
            await del(key);
            await del(key + '_backup');
            localStorage.removeItem(key);
            localStorage.removeItem(key + '_backup');
        } else {
            await del(KEY_DATA_DEFAULT);
            await del(KEY_DATA_DEFAULT + '_backup');
            await del(KEY_BACKUP);
            localStorage.removeItem(KEY_DATA_DEFAULT);
            localStorage.removeItem(KEY_DATA_DEFAULT + '_backup');
            localStorage.removeItem(KEY_BACKUP);
        }
    }
}
