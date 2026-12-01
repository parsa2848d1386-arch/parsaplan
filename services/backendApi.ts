import {
    collection,
    doc,
    Firestore,
    getDoc,
    getDocs,
    limit,
    orderBy,
    query,
    QueryDocumentSnapshot,
    startAfter,
    writeBatch,
    DocumentData,
} from 'firebase/firestore';
import { PublicProfileDetail, PublicProfileSummary, SubjectTask } from '../types';

export type BackendErrorCode =
    | 'unauthenticated'
    | 'permission-denied'
    | 'not-found'
    | 'already-exists'
    | 'resource-exhausted'
    | 'unavailable'
    | 'validation-error'
    | 'rate-limited'
    | 'unknown';

export interface BackendError {
    code: BackendErrorCode;
    message: string;
    retryable: boolean;
}

export type ApiResponse<T> =
    | { ok: true; data: T; cached?: boolean; error?: undefined }
    | { ok: false; error: BackendError; data?: undefined; cached?: undefined };

export const ROOM_CATEGORIES = [
    'عمومی و زندگی',
    'کار و پروژه',
    'برنامه‌نویسی',
    'مطالعه و یادگیری',
    'زبان',
    'سلامت و عادت‌ها',
] as const;

/**
 * Normalizes Firebase/Firestore errors into standardized ApiResponse errors.
 */
export function normalizeBackendError(err: unknown): BackendError {
    const rawCode = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: string }).code) : '';
    const msg = err instanceof Error ? err.message : String(err || '');

    if (rawCode.includes('permission-denied')) {
        return { code: 'permission-denied', message: 'دسترسی غیرمجاز یا خطای مجوز سرور', retryable: false };
    }
    if (rawCode.includes('unauthenticated')) {
        return { code: 'unauthenticated', message: 'ابتدا وارد حساب کاربری خود شوید', retryable: false };
    }
    if (rawCode.includes('not-found')) {
        return { code: 'not-found', message: 'مورد درخواستی در سرور پیدا نشد', retryable: false };
    }
    if (rawCode.includes('already-exists')) {
        return { code: 'already-exists', message: 'این شناسه یا رکورد قبلاً ثبت شده است', retryable: false };
    }
    if (rawCode.includes('resource-exhausted')) {
        return { code: 'resource-exhausted', message: 'تعداد درخواست‌ها زیاد است؛ کمی صبر کنید', retryable: true };
    }
    if (rawCode.includes('unavailable') || rawCode.includes('deadline-exceeded') || msg.toLowerCase().includes('network')) {
        return { code: 'unavailable', message: 'ارتباط با سرور موقتاً برقرار نیست', retryable: true };
    }

    return { code: 'unknown', message: msg || 'خطای غیرمنتظره سرور', retryable: true };
}

export async function withApiEnvelope<T>(fn: () => Promise<T>): Promise<ApiResponse<T>> {
    try {
        const data = await fn();
        return { ok: true, data };
    } catch (err) {
        return { ok: false, error: normalizeBackendError(err) };
    }
}

/**
 * In-memory TTL cache + in-flight request deduplication to eliminate redundant Firestore reads.
 */
class BackendCache {
    private store = new Map<string, { value: unknown; expiresAt: number }>();
    private inFlight = new Map<string, Promise<unknown>>();
    private throttles = new Map<string, number>();
    private generation = new Map<string, number>();
    private activeScope = 'anon';

    private scopedKey(key: string): string {
        return `${this.activeScope}::${key}`;
    }

    setScope(userId?: string | null): void {
        const nextScope = userId && userId.trim() ? userId.trim() : 'anon';
        if (nextScope !== this.activeScope) {
            this.clear();
            this.activeScope = nextScope;
        }
    }

    getScope(): string {
        return this.activeScope;
    }

    get<T>(key: string): T | null {
        const sKey = this.scopedKey(key);
        const entry = this.store.get(sKey);
        if (!entry) return null;
        if (Date.now() > entry.expiresAt) {
            this.store.delete(sKey);
            return null;
        }
        return entry.value as T;
    }

    set<T>(key: string, value: T, ttlMs: number): void {
        this.store.set(this.scopedKey(key), { value, expiresAt: Date.now() + ttlMs });
    }

    async getOrFetch<T>(key: string, ttlMs: number, fetcher: () => Promise<T>, forceRefresh = false): Promise<{ data: T; cached: boolean }> {
        if (!forceRefresh) {
            const hit = this.get<T>(key);
            if (hit !== null) return { data: hit, cached: true };
        }

        const sKey = this.scopedKey(key);
        const startScope = this.activeScope;
        const existing = this.inFlight.get(sKey);
        if (existing) {
            const data = (await existing) as T;
            return { data, cached: false };
        }

        const startGen = this.generation.get(sKey) || 0;
        const promise = fetcher()
            .then((val) => {
                // Only write to cache if scope didn't switch and query wasn't cancelled/invalidated mid-flight
                if (this.activeScope === startScope && (this.generation.get(sKey) || 0) === startGen) {
                    this.store.set(sKey, { value: val, expiresAt: Date.now() + ttlMs });
                }
                return val;
            })
            .finally(() => {
                if (this.inFlight.get(sKey) === promise) {
                    this.inFlight.delete(sKey);
                }
            });

        this.inFlight.set(sKey, promise);
        const data = await promise;
        return { data, cached: false };
    }

    /**
     * Cancels in-flight cache deduplication & bumps generation for matching keys
     * so stale network responses won't populate the cache after an optimistic mutation.
     */
    cancelInFlight(prefix: string): void {
        const scopedPrefix = this.scopedKey(prefix);
        for (const k of this.inFlight.keys()) {
            if (k.startsWith(scopedPrefix)) {
                this.inFlight.delete(k);
                this.generation.set(k, (this.generation.get(k) || 0) + 1);
            }
        }
        for (const k of this.store.keys()) {
            if (k.startsWith(scopedPrefix)) {
                this.generation.set(k, (this.generation.get(k) || 0) + 1);
            }
        }
    }

    invalidate(prefix: string): void {
        const scopedPrefix = this.scopedKey(prefix);
        for (const k of this.store.keys()) {
            if (k.startsWith(scopedPrefix)) this.store.delete(k);
        }
        this.cancelInFlight(prefix);
    }

    canProceed(actionKey: string, cooldownMs: number): boolean {
        const now = Date.now();
        const sKey = this.scopedKey(actionKey);
        const prev = this.throttles.get(sKey) || 0;
        if (now - prev < cooldownMs) return false;
        this.throttles.set(sKey, now);
        return true;
    }

    clear(): void {
        this.store.clear();
        this.inFlight.clear();
        this.throttles.clear();
        this.generation.clear();
    }
}

export const backendCache = new BackendCache();

export interface LeaderboardPageResult {
    items: PublicProfileSummary[];
    nextCursor: QueryDocumentSnapshot<DocumentData> | null;
    hasMore: boolean;
}

class LeaderboardApiService {
    private lastPublishedHashes = new Map<string, string>();

    clearSessionState(): void {
        this.lastPublishedHashes.clear();
    }

    /**
     * Fetches a bounded, indexed page of public leaderboard summaries (excludes heavy nested tasks arrays).
     */
    async fetchPage(
        db: Firestore,
        options: {
            sortBy: 'xp' | 'exam';
            pageSize?: number;
            cursor?: QueryDocumentSnapshot<DocumentData> | null;
            forceRefresh?: boolean;
        }
    ): Promise<ApiResponse<LeaderboardPageResult>> {
        const pageSize = Math.min(50, Math.max(5, options.pageSize ?? 25));
        const sortField = options.sortBy === 'exam' ? 'examAverage' : 'xp';
        const cacheKey = `lb_${sortField}_${pageSize}_${options.cursor?.id || 'first'}`;

        return withApiEnvelope(async () => {
            const { data } = await backendCache.getOrFetch(
                cacheKey,
                45_000,
                async () => {
                    const baseRef = collection(db, 'publicProfiles');
                    const q = options.cursor
                        ? query(baseRef, orderBy(sortField, 'desc'), startAfter(options.cursor), limit(pageSize + 1))
                        : query(baseRef, orderBy(sortField, 'desc'), limit(pageSize + 1));

                    const snap = await getDocs(q);
                    const docs = snap.docs;
                    const hasMore = docs.length > pageSize;
                    const pageDocs = hasMore ? docs.slice(0, pageSize) : docs;

                    const items: PublicProfileSummary[] = pageDocs.map((d) => {
                        const raw = d.data() as PublicProfileSummary;
                        return {
                            id: raw.id || d.id,
                            userName: raw.userName || 'کاربر',
                            xp: Number(raw.xp || 0),
                            level: Number(raw.level || 1),
                            progress: Number(raw.progress || 0),
                            tasksCompleted: Number(raw.tasksCompleted || 0),
                            totalTasks: Number(raw.totalTasks || 0),
                            lastActive: Number(raw.lastActive || Date.now()),
                            examAverage: Number(raw.examAverage || 0),
                        };
                    });

                    return {
                        items,
                        nextCursor: hasMore ? pageDocs[pageDocs.length - 1] : null,
                        hasMore,
                    };
                },
                options.forceRefresh
            );
            return data;
        });
    }

    /**
     * Checks if user's own leaderboard doc currently exists (1 single doc read instead of scanning whole collection).
     */
    async checkIsPublic(db: Firestore, uid: string): Promise<boolean> {
        try {
            const snap = await getDoc(doc(db, 'publicProfiles', uid));
            return snap.exists();
        } catch {
            return false;
        }
    }

    async isProfilePublic(db: Firestore, uid: string): Promise<boolean> {
        return this.checkIsPublic(db, uid);
    }

    /**
     * Lazily loads profile task preview ONLY when inspecting a specific user's card.
     */
    async fetchProfileDetail(db: Firestore, targetUid: string): Promise<ApiResponse<PublicProfileDetail | null>> {
        return withApiEnvelope(async () => {
            const { data } = await backendCache.getOrFetch(`lb_detail_${targetUid}`, 90_000, async () => {
                const detailSnap = await getDoc(doc(db, 'publicProfileDetails', targetUid));
                if (detailSnap.exists()) {
                    return detailSnap.data() as PublicProfileDetail;
                }
                const summarySnap = await getDoc(doc(db, 'publicProfiles', targetUid));
                if (summarySnap.exists()) {
                    return summarySnap.data() as PublicProfileDetail;
                }
                return null;
            });
            return data;
        });
    }

    async publishProfile(
        db: Firestore,
        uid: string,
        summary: PublicProfileSummary,
        tasks: SubjectTask[]
    ): Promise<ApiResponse<void>> {
        return withApiEnvelope(async () => {
            const safeSummary: PublicProfileSummary = {
                id: uid,
                userName: (summary.userName || 'کاربر').trim().slice(0, 60),
                xp: Math.min(5_000_000, Math.max(0, Number(summary.xp || 0))),
                level: Math.min(100, Math.max(1, Number(summary.level || 1))),
                progress: Math.min(100, Math.max(0, Number(summary.progress || 0))),
                tasksCompleted: Math.max(0, Number(summary.tasksCompleted || 0)),
                totalTasks: Math.max(0, Number(summary.totalTasks || 0)),
                lastActive: Date.now(),
                examAverage: Math.min(100, Math.max(0, Number(summary.examAverage || 0))),
            };

            // Server-side anti-fraud validation gate when running in browser with active Firebase Auth.
            // Hard-blocks explicit 401/403/422 rejections; falls back to strict Firestore rules on transient network/5xx errors.
            if (typeof fetch === 'function' && typeof window !== 'undefined') {
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), 5000);
                try {
                    const { getAuth } = await import('firebase/auth');
                    const { getApps } = await import('firebase/app');
                    const activeUser = getApps().length > 0 ? getAuth().currentUser : null;
                    const idToken = activeUser ? await activeUser.getIdToken().catch(() => '') : '';
                    if (idToken) {
                        const valResp = await fetch('/api/gamification/validate', {
                            method: 'POST',
                            signal: controller.signal,
                            headers: {
                                'Content-Type': 'application/json',
                                Authorization: `Bearer ${idToken}`,
                            },
                            body: JSON.stringify({
                                xp: safeSummary.xp,
                                level: safeSummary.level,
                                progress: safeSummary.progress,
                                tasksCompleted: safeSummary.tasksCompleted,
                                totalTasks: safeSummary.totalTasks,
                                examAverage: safeSummary.examAverage,
                            }),
                        });
                        if (valResp.status >= 400 && valResp.status < 500) {
                            const problem = (await valResp.json().catch(() => ({}))) as {
                                detail?: string;
                                error?: string;
                                code?: string;
                            };
                            const err = new Error(
                                problem.detail || problem.error || 'امتیاز ارسالی توسط سیستم ضدتقلب رد شد.'
                            ) as Error & { code?: string };
                            if (valResp.status === 401) {
                                err.code = 'unauthenticated';
                            } else if (valResp.status === 429) {
                                err.code = 'resource-exhausted';
                            } else {
                                err.code = 'permission-denied';
                            }
                            throw err;
                        }
                    }
                } catch (gateErr) {
                    const gateCode =
                        typeof gateErr === 'object' && gateErr !== null && 'code' in gateErr
                            ? String((gateErr as { code?: string }).code)
                            : '';
                    if (
                        gateCode === 'permission-denied' ||
                        gateCode === 'unauthenticated' ||
                        gateCode === 'resource-exhausted'
                    ) {
                        throw gateErr;
                    }
                    console.warn('[LeaderboardApi] Anti-fraud endpoint temporarily unreachable; enforcing Firestore rules.');
                } finally {
                    clearTimeout(timer);
                }
            }

            const trimmedTasks = tasks.slice(0, 30).map((t) => ({
                id: t.id,
                subject: t.subject,
                topic: t.topic,
                isCompleted: Boolean(t.isCompleted),
                date: t.date,
            }));

            const batch = writeBatch(db);
            batch.set(doc(db, 'publicProfiles', uid), safeSummary, { merge: true });
            batch.set(
                doc(db, 'publicProfileDetails', uid),
                { ...safeSummary, tasks: trimmedTasks },
                { merge: true }
            );
            await batch.commit();

            this.lastPublishedHashes.set(
                uid,
                `${safeSummary.xp}:${safeSummary.progress}:${safeSummary.tasksCompleted}:${safeSummary.userName}:${safeSummary.examAverage}`
            );
            backendCache.invalidate('lb_');
        });
    }

    async unpublishProfile(db: Firestore, uid: string): Promise<ApiResponse<void>> {
        return withApiEnvelope(async () => {
            const batch = writeBatch(db);
            batch.delete(doc(db, 'publicProfiles', uid));
            batch.delete(doc(db, 'publicProfileDetails', uid));
            await batch.commit();
            this.lastPublishedHashes.delete(uid);
            backendCache.invalidate('lb_');
        });
    }

    /**
     * Background stat sync guarded by dirty-hash check + 30s throttle so high user counts do not spam Firestore.
     */
    async syncStatsIfDirty(
        db: Firestore,
        uid: string,
        summary: PublicProfileSummary,
        tasks: SubjectTask[]
    ): Promise<void> {
        const hash = `${summary.xp}:${summary.progress}:${summary.tasksCompleted}:${summary.userName}:${summary.examAverage}`;
        if (this.lastPublishedHashes.get(uid) === hash) return;
        if (!backendCache.canProceed(`pub_sync_${uid}`, 30_000)) return;
        await this.publishProfile(db, uid, summary, tasks);
    }
}

export const leaderboardApi = new LeaderboardApiService();
