import { useEffect, useState, type RefObject } from 'react';

const PAUSED_DATASET_KEY = 'appPaused';

function isPageActive(): boolean {
    if (typeof document === 'undefined') return true;
    return document.visibilityState !== 'hidden';
}

/**
 * Global lifecycle gate: pauses all CSS @keyframes animations across the document
 * whenever the browser tab is hidden or the window loses focus, slashing idle GPU waste
 * on thermal-constrained laptops (e.g. 12W Dell Latitude 7320 Detachable).
 */
export function setupGlobalAnimationPauseGate(): () => void {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        return () => {};
    }

    const root = document.documentElement;
    const syncPausedState = () => {
        if (isPageActive()) {
            delete root.dataset[PAUSED_DATASET_KEY];
        } else {
            root.dataset[PAUSED_DATASET_KEY] = 'true';
        }
    };

    const handleBlur = () => {
        root.dataset[PAUSED_DATASET_KEY] = 'true';
    };

    const handleFocus = () => {
        if (document.visibilityState !== 'hidden') {
            delete root.dataset[PAUSED_DATASET_KEY];
        }
    };

    syncPausedState();
    document.addEventListener('visibilitychange', syncPausedState);
    window.addEventListener('blur', handleBlur);
    window.addEventListener('focus', handleFocus);

    return () => {
        document.removeEventListener('visibilitychange', syncPausedState);
        window.removeEventListener('blur', handleBlur);
        window.removeEventListener('focus', handleFocus);
        delete root.dataset[PAUSED_DATASET_KEY];
    };
}

export interface AnimationVisibilityOptions {
    rootMargin?: string;
    enabled?: boolean;
}

/**
 * Coordinated element-level lifecycle gate (`resumeAnimationIfVisible` semantics):
 * returns `true` ONLY when the element is intersecting the viewport (within `rootMargin`)
 * AND the browser tab/window is active.
 */
export function useAnimationVisibility(
    ref: RefObject<Element | null>,
    options: AnimationVisibilityOptions = {}
): boolean {
    const { rootMargin = '200px', enabled = true } = options;
    const [isIntersecting, setIsIntersecting] = useState(true);
    const [pageActive, setPageActive] = useState<boolean>(() => isPageActive());

    useEffect(() => {
        if (!enabled || typeof window === 'undefined' || typeof document === 'undefined') {
            return;
        }

        const handleVisibility = () => {
            setPageActive(isPageActive());
        };
        const handleBlur = () => {
            setPageActive(false);
        };
        const handleFocus = () => {
            if (document.visibilityState !== 'hidden') {
                setPageActive(true);
            }
        };

        handleVisibility();
        document.addEventListener('visibilitychange', handleVisibility);
        window.addEventListener('blur', handleBlur);
        window.addEventListener('focus', handleFocus);

        return () => {
            document.removeEventListener('visibilitychange', handleVisibility);
            window.removeEventListener('blur', handleBlur);
            window.removeEventListener('focus', handleFocus);
        };
    }, [enabled]);

    useEffect(() => {
        if (!enabled) {
            setIsIntersecting(false);
            return;
        }
        const el = ref.current;
        if (!el || typeof IntersectionObserver === 'undefined') {
            setIsIntersecting(true);
            return;
        }

        const observer = new IntersectionObserver(
            (entries) => {
                const entry = entries[0];
                if (entry) {
                    setIsIntersecting(entry.isIntersecting);
                }
            },
            { rootMargin }
        );

        observer.observe(el);
        return () => observer.disconnect();
    }, [ref, rootMargin, enabled]);

    return enabled && isIntersecting && pageActive;
}

/**
 * Caps Canvas/WebGL backing-store DPR to prevent shared-memory bandwidth exhaustion
 * on high-DPI integrated GPUs (<= 1.5 on standard tier, 1.0 on low/balanced tiers).
 */
export function clampCanvasDpr(maxDpr = 1.5): number {
    if (typeof window === 'undefined') return 1;
    const tier = typeof document !== 'undefined' ? document.documentElement.dataset.perfTier : undefined;
    const effectiveCap = tier === 'balanced' || tier === 'eco' ? Math.min(maxDpr, 1) : maxDpr;
    return Math.min(Math.max(1, window.devicePixelRatio || 1), effectiveCap);
}
