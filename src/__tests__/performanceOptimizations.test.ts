import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    resolvePerformanceTier,
    setupAdaptivePerformanceTier,
    type CpuPressureState,
} from '../../utils/performanceTier';
import {
    setupGlobalAnimationPauseGate,
    clampCanvasDpr,
} from '../../hooks/useAnimationLifecycle';

describe('Performance Optimization Gates (Tracks A & D)', () => {
    afterEach(() => {
        delete document.documentElement.dataset.perfTier;
        delete document.documentElement.dataset.cpuPressure;
        delete document.documentElement.dataset.appPaused;
        vi.restoreAllMocks();
        // Clean up any test PressureObserver override
        delete (globalThis as unknown as { PressureObserver?: unknown }).PressureObserver;
    });

    it('resolves performance tiers deterministically from hardware, thermal pressure, and motion signals', () => {
        expect(
            resolvePerformanceTier({
                hardwareConcurrency: 8,
                deviceMemory: 16,
                pressureState: 'nominal',
                prefersReducedMotion: false,
            })
        ).toBe('full');

        expect(
            resolvePerformanceTier({
                hardwareConcurrency: 8,
                deviceMemory: 16,
                pressureState: 'serious',
            })
        ).toBe('balanced');

        expect(
            resolvePerformanceTier({
                hardwareConcurrency: 4,
                deviceMemory: 4,
                pressureState: 'nominal',
            })
        ).toBe('balanced');

        expect(
            resolvePerformanceTier({
                cpuPerformance: 0,
                hardwareConcurrency: 8,
                deviceMemory: 16,
            })
        ).toBe('full');

        expect(
            resolvePerformanceTier({
                cpuPerformance: 1,
            })
        ).toBe('eco');

        expect(
            resolvePerformanceTier({
                cpuPerformance: 2,
            })
        ).toBe('balanced');

        expect(
            resolvePerformanceTier({
                hardwareConcurrency: 8,
                deviceMemory: 16,
                pressureState: 'critical',
            })
        ).toBe('eco');

        expect(
            resolvePerformanceTier({
                hardwareConcurrency: 2,
                deviceMemory: 8,
            })
        ).toBe('eco');

        expect(
            resolvePerformanceTier({
                hardwareConcurrency: 8,
                deviceMemory: 16,
                prefersReducedMotion: true,
            })
        ).toBe('eco');
    });

    it('adapts document data-perf-tier dynamically via Compute Pressure API and cleans up on unmount', () => {
        let pressureCallback: ((records: Array<{ state: CpuPressureState }>) => void) | null = null;
        const disconnectSpy = vi.fn();
        const observeSpy = vi.fn();

        class FakePressureObserver {
            constructor(cb: (records: Array<{ state: CpuPressureState }>) => void) {
                pressureCallback = cb;
            }
            observe = observeSpy;
            disconnect = disconnectSpy;
        }

        (globalThis as unknown as { PressureObserver: unknown }).PressureObserver = FakePressureObserver;

        const tiers: string[] = [];
        const cleanup = setupAdaptivePerformanceTier((t) => tiers.push(t));

        expect(observeSpy).toHaveBeenCalledWith('cpu', { sampleInterval: 2000 });
        expect(document.documentElement.dataset.perfTier).toBeDefined();

        pressureCallback?.([{ state: 'serious' }]);
        expect(document.documentElement.dataset.perfTier).toBe('balanced');
        expect(document.documentElement.dataset.cpuPressure).toBe('serious');

        pressureCallback?.([{ state: 'critical' }]);
        expect(document.documentElement.dataset.perfTier).toBe('eco');

        pressureCallback?.([{ state: 'nominal' }]);
        expect(document.documentElement.dataset.cpuPressure).toBe('nominal');

        cleanup();
        expect(disconnectSpy).toHaveBeenCalledTimes(1);
    });

    it('pauses global CSS animations on window blur and resumes on focus, cleaning up symmetrically', () => {
        const cleanup = setupGlobalAnimationPauseGate();

        window.dispatchEvent(new Event('blur'));
        expect(document.documentElement.dataset.appPaused).toBe('true');

        window.dispatchEvent(new Event('focus'));
        expect(document.documentElement.dataset.appPaused).toBeUndefined();

        cleanup();
        expect(document.documentElement.dataset.appPaused).toBeUndefined();
    });

    it('clamps canvas DPR to <= 1.5 on full tier and 1.0 on balanced/eco tiers', () => {
        Object.defineProperty(window, 'devicePixelRatio', { value: 3, configurable: true });

        document.documentElement.dataset.perfTier = 'full';
        expect(clampCanvasDpr(1.5)).toBe(1.5);

        document.documentElement.dataset.perfTier = 'balanced';
        expect(clampCanvasDpr(1.5)).toBe(1);

        document.documentElement.dataset.perfTier = 'eco';
        expect(clampCanvasDpr(1.5)).toBe(1);
    });
});
