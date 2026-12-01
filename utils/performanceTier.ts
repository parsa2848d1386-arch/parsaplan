export type PerformanceTier = 'full' | 'balanced' | 'eco';
export type CpuPressureState = 'nominal' | 'fair' | 'serious' | 'critical';

export interface PerformanceTierSignals {
    cpuPerformance?: number;
    hardwareConcurrency?: number;
    deviceMemory?: number;
    prefersReducedMotion?: boolean;
    saveData?: boolean;
    pressureState?: CpuPressureState;
}

interface NavigatorWithPerfHints extends Navigator {
    cpuPerformance?: number;
    deviceMemory?: number;
    connection?: {
        saveData?: boolean;
    };
}

interface PressureRecordLike {
    state?: CpuPressureState;
}

interface PressureObserverLike {
    observe: (source: 'cpu', options?: { sampleInterval?: number }) => Promise<void> | void;
    disconnect: () => void;
}

interface PressureObserverConstructorLike {
    new (callback: (records: PressureRecordLike[]) => void): PressureObserverLike;
}

/**
 * Pure, deterministic performance tier resolver combining static hardware tier,
 * dynamic Compute Pressure telemetry, Data-Saver hints, and prefers-reduced-motion.
 *
 * - `full`: Modern hardware under nominal/fair thermal pressure (full glass & ambient motion).
 * - `balanced`: Mid/legacy constrained hardware or `serious` CPU thermal pressure (swaps heavy
 *   backdrop-filter to layered translucent glass tint, caps Canvas DPR to 1.0, preserves all interactive motion).
 * - `eco`: Very constrained hardware (<=2 cores / <=2GB RAM / cpuPerformance<=1), `critical` CPU
 *   pressure, or `prefers-reduced-motion` (adds ambient decorative loop pause while keeping interactive UX snappy).
 */
export function resolvePerformanceTier(signals: PerformanceTierSignals): PerformanceTier {
    if (signals.prefersReducedMotion || signals.pressureState === 'critical') {
        return 'eco';
    }

    if (
        typeof signals.cpuPerformance === 'number' &&
        Number.isFinite(signals.cpuPerformance) &&
        signals.cpuPerformance > 0
    ) {
        if (signals.cpuPerformance <= 1) return 'eco';
        if (signals.cpuPerformance <= 2) return 'balanced';
    }

    const cores = signals.hardwareConcurrency;
    const ram = signals.deviceMemory;

    if (
        (typeof cores === 'number' && cores > 0 && cores <= 2) ||
        (typeof ram === 'number' && ram > 0 && ram <= 2)
    ) {
        return 'eco';
    }

    if (
        signals.pressureState === 'serious' ||
        signals.saveData ||
        (typeof cores === 'number' && cores > 0 && cores <= 4 && typeof ram === 'number' && ram > 0 && ram <= 4)
    ) {
        return 'balanced';
    }

    return 'full';
}

export function detectStaticHardwareSignals(): PerformanceTierSignals {
    if (typeof navigator === 'undefined') {
        return {};
    }
    const nav = navigator as NavigatorWithPerfHints;
    const prefersReducedMotion =
        typeof window !== 'undefined' && typeof window.matchMedia === 'function'
            ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
            : false;

    return {
        cpuPerformance: typeof nav.cpuPerformance === 'number' ? nav.cpuPerformance : undefined,
        hardwareConcurrency: typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : undefined,
        deviceMemory: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : undefined,
        saveData: Boolean(nav.connection?.saveData),
        prefersReducedMotion,
    };
}

/**
 * Installs adaptive hardware & thermal tiering on `document.documentElement.dataset.perfTier`.
 * Feature-detects Chromium Compute Pressure API (`PressureObserver`) safely with graceful fallback
 * so unsupported browsers or restricted iframes never throw.
 */
export function setupAdaptivePerformanceTier(onChange?: (tier: PerformanceTier) => void): () => void {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        return () => {};
    }

    const root = document.documentElement;
    let currentPressure: CpuPressureState = 'nominal';
    let lastTier: PerformanceTier | null = null;

    const applyTier = () => {
        const signals = {
            ...detectStaticHardwareSignals(),
            pressureState: currentPressure,
        };
        const nextTier = resolvePerformanceTier(signals);
        root.dataset.perfTier = nextTier;
        root.dataset.cpuPressure = currentPressure;
        if (nextTier !== lastTier) {
            lastTier = nextTier;
            onChange?.(nextTier);
        }
    };

    applyTier();

    // Listen to OS reduced-motion preference changes
    let reducedMotionMql: MediaQueryList | null = null;
    const handleReducedMotionChange = () => applyTier();
    if (typeof window.matchMedia === 'function') {
        reducedMotionMql = window.matchMedia('(prefers-reduced-motion: reduce)');
        if (typeof reducedMotionMql.addEventListener === 'function') {
            reducedMotionMql.addEventListener('change', handleReducedMotionChange);
        }
    }

    // Feature-detected Compute Pressure API (desktop Chromium 125+)
    let pressureObserver: PressureObserverLike | null = null;
    const PressureObserverCtor = (
        globalThis as unknown as { PressureObserver?: PressureObserverConstructorLike }
    ).PressureObserver;

    if (typeof PressureObserverCtor === 'function') {
        try {
            pressureObserver = new PressureObserverCtor((records) => {
                const latest = records[records.length - 1];
                if (latest?.state) {
                    currentPressure = latest.state;
                    applyTier();
                }
            });
            const maybePromise = pressureObserver.observe('cpu', { sampleInterval: 2000 });
            if (maybePromise && typeof (maybePromise as Promise<void>).catch === 'function') {
                (maybePromise as Promise<void>).catch(() => {
                    // Gracefully ignore permission-policy / iframe denials
                });
            }
        } catch {
            pressureObserver = null;
        }
    }

    return () => {
        if (reducedMotionMql && typeof reducedMotionMql.removeEventListener === 'function') {
            reducedMotionMql.removeEventListener('change', handleReducedMotionChange);
        }
        if (pressureObserver) {
            try {
                pressureObserver.disconnect();
            } catch {
                // ignore disconnect errors
            }
            pressureObserver = null;
        }
    };
}
