import React from 'react';

/**
 * Shared route chunk importers, retry wrapper, and idle/hover prefetching.
 * Ensures switching between tabs and lazy-loaded views recovers seamlessly from transient chunk/Vite fetch errors.
 */
export const routeImporters = {
    '/': () => import('../pages/Dashboard'),
    '/planner': () => import('../pages/VisualPlanner'),
    '/analysis': () => import('../pages/Analysis'),
    '/leaderboard': () => import('../pages/Leaderboard'),
    '/settings': () => import('../pages/Settings'),
    '/subjects': () => import('../pages/Subjects'),
    '/history': () => import('../pages/History'),
    '/ai-chat': () => import('../pages/AIChat'),
    '/welcome': () => import('../pages/Welcome'),
} as const;

type RoutePath = keyof typeof routeImporters;

const CHUNK_RELOAD_STORAGE_KEY = 'iterplan_chunk_recovery_ts';
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

export function isChunkLoadError(error: unknown): boolean {
    if (!error) return false;
    const msg =
        error instanceof Error
            ? `${error.name} ${error.message}`
            : typeof error === 'string'
              ? error
              : String(error);
    const normalized = msg.toLowerCase();
    return (
        normalized.includes('failed to fetch dynamically imported module') ||
        normalized.includes('importing a module script failed') ||
        normalized.includes('error loading dynamically imported module') ||
        normalized.includes('loading chunk') ||
        normalized.includes('chunkloaderror') ||
        normalized.includes('unable to preload css')
    );
}

async function purgeCachesSafely(): Promise<void> {
    if (typeof window === 'undefined' || !('caches' in window) || !window.caches) return;
    try {
        const names = await window.caches.keys();
        await Promise.all(names.map((name) => window.caches.delete(name)));
    } catch {
        // Ignore CacheStorage cleanup errors
    }
}

function canTriggerChunkReload(): boolean {
    if (typeof window === 'undefined') return false;
    if ((import.meta as unknown as { env?: { VITEST?: unknown } })?.env?.VITEST) return false;
    try {
        const rawTs = window.sessionStorage?.getItem(CHUNK_RELOAD_STORAGE_KEY);
        const lastTs = rawTs ? Number(rawTs) : 0;
        const now = Date.now();
        if (Number.isFinite(lastTs) && lastTs > 0 && now - lastTs < CHUNK_RELOAD_COOLDOWN_MS) {
            return false;
        }
        window.sessionStorage?.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
        return true;
    } catch {
        return false;
    }
}

export async function loadModuleWithRetry<T>(
    importer: () => Promise<T>,
    maxRetries = 2
): Promise<T> {
    let lastError: unknown;
    const backoffMs = [250, 650, 1200];

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            return await importer();
        } catch (err) {
            lastError = err;
            if (!isChunkLoadError(err)) {
                throw err;
            }
            if (attempt < maxRetries) {
                await new Promise((resolve) => setTimeout(resolve, backoffMs[attempt] ?? 650));
            }
        }
    }

    if (isChunkLoadError(lastError) && canTriggerChunkReload()) {
        await purgeCachesSafely();
        window.location.reload();
        // Hold pending briefly while the browser reloads cleanly so ErrorBoundary doesn't flash unnecessarily
        return new Promise<T>(() => {});
    }

    throw lastError;
}

export function lazyWithRetry<T extends React.ComponentType<any>>(
    importer: () => Promise<{ default: T }>
): React.LazyExoticComponent<T> {
    return React.lazy(() => loadModuleWithRetry(importer));
}

const prefetchedPaths = new Set<string>();

export function prefetchRoute(path: string): void {
    const normalized = (path === '/' ? '/' : `/${path.replace(/^\/+/, '').split('?')[0]}`) as RoutePath;
    if (prefetchedPaths.has(normalized)) return;
    const importer = routeImporters[normalized];
    if (!importer) return;
    prefetchedPaths.add(normalized);
    void importer().catch(() => {
        prefetchedPaths.delete(normalized);
    });
}

export function prefetchCoreRoutesOnIdle(): () => void {
    if (typeof window === 'undefined') return () => {};

    const coreRoutes: RoutePath[] = ['/', '/planner', '/analysis', '/leaderboard', '/settings', '/ai-chat'];
    let cancelled = false;

    const runPrefetch = () => {
        if (cancelled) return;
        for (const path of coreRoutes) {
            prefetchRoute(path);
        }
    };

    const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
    };

    if (typeof win.requestIdleCallback === 'function') {
        const idleId = win.requestIdleCallback(runPrefetch, { timeout: 1200 });
        return () => {
            cancelled = true;
            win.cancelIdleCallback?.(idleId);
        };
    }

    const timerId = window.setTimeout(runPrefetch, 450);
    return () => {
        cancelled = true;
        window.clearTimeout(timerId);
    };
}
