import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/react';
import {
    resolveSheetDetent,
    resolveEdgeBackSwipe,
    getSheetMediumOffset,
} from '../../utils/motionPresets';
import { setupGlobalHapticListeners, setHapticsEnabled } from '../../utils/haptics';
import { NativeEdgeBackSwipe } from '../../components/ui/NativeEdgeBackSwipe';

describe('Native Mobile Physics — Sheet Detents & Edge-Back Swipe', () => {
    it('settles halfway sheet drag smoothly to medium detent rather than abruptly dismissing', () => {
        const sheetHeight = 600;
        const mediumY = getSheetMediumOffset(sheetHeight);
        // Pulled down around 40% with low velocity -> snaps smoothly to medium detent
        const result = resolveSheetDetent({
            currentY: Math.round(mediumY * 0.9),
            velocityY: 20,
            sheetHeight,
            detents: ['medium', 'large'],
        });
        expect(result.action).toBe('snap');
        expect(result.detent).toBe('medium');
        expect(result.targetY).toBe(mediumY);
    });

    it('dismisses smoothly off-screen when dragged deep or flicked downward quickly', () => {
        const sheetHeight = 600;
        const deepPull = resolveSheetDetent({
            currentY: 430,
            velocityY: 80,
            sheetHeight,
            detents: ['medium', 'large'],
        });
        expect(deepPull.action).toBe('dismiss');
        expect(deepPull.targetY).toBe(sheetHeight + 48);

        const fastFlick = resolveSheetDetent({
            currentY: 210,
            velocityY: 650,
            sheetHeight,
            detents: ['medium', 'large'],
        });
        expect(fastFlick.action).toBe('dismiss');
        expect(fastFlick.targetY).toBe(sheetHeight + 48);
    });

    it('snaps back to large detent when pulled upward or released near top', () => {
        const sheetHeight = 600;
        const result = resolveSheetDetent({
            currentY: 160,
            velocityY: -450,
            sheetHeight,
            detents: ['medium', 'large'],
        });
        expect(result.action).toBe('snap');
        expect(result.detent).toBe('large');
        expect(result.targetY).toBe(0);
    });

    it('respects dismissDisabled on bottom sheets even on hard downward flicks', () => {
        const result = resolveSheetDetent({
            currentY: 420,
            velocityY: 1200,
            sheetHeight: 600,
            detents: ['large'],
            dismissDisabled: true,
        });
        expect(result.action).toBe('snap');
        expect(result.targetY).toBe(0);
    });

    it('resolves interactive left-edge back swipe using position and velocity projection', () => {
        // Below hysteresis -> cancel
        expect(resolveEdgeBackSwipe(10, 600, 390)).toBe('cancel');
        // Past 34% of viewport -> commit
        expect(resolveEdgeBackSwipe(150, 0, 390)).toBe('commit');
        // Fast intentional flick -> commit
        expect(resolveEdgeBackSwipe(60, 520, 390)).toBe('commit');
        // Dragged halfway then pulled back leftward -> cancel
        expect(resolveEdgeBackSwipe(110, -400, 390)).toBe('cancel');
    });
});

describe('Native Instant Touch Feedback on Press (pointerdown)', () => {
    const originalVibrate = navigator.vibrate;
    let vibrateSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vibrateSpy = vi.fn().mockReturnValue(true);
        Object.defineProperty(navigator, 'vibrate', {
            writable: true,
            configurable: true,
            value: vibrateSpy,
        });
        setHapticsEnabled(true);
    });

    afterEach(() => {
        cleanup();
        Object.defineProperty(navigator, 'vibrate', {
            writable: true,
            configurable: true,
            value: originalVibrate,
        });
    });

    it('sets data-pressed="true" and fires haptic immediately on pointerdown, clears on pointerup, and deduplicates click', () => {
        const teardown = setupGlobalHapticListeners();
        const btn = document.createElement('button');
        btn.textContent = 'ذخیره';
        document.body.appendChild(btn);

        fireEvent.pointerDown(btn, { pointerId: 1, clientX: 50, clientY: 50, button: 0, pointerType: 'touch' });
        expect(btn.getAttribute('data-pressed')).toBe('true');
        expect(vibrateSpy).toHaveBeenCalledTimes(1);

        fireEvent.pointerUp(btn, { pointerId: 1, clientX: 50, clientY: 50 });
        expect(btn.hasAttribute('data-pressed')).toBe(false);

        // Following click from same tap must not double-vibrate
        fireEvent.click(btn);
        expect(vibrateSpy).toHaveBeenCalledTimes(1);

        teardown();
        btn.remove();
    });

    it('cancels pressed state immediately when finger moves beyond scroll slop (12px)', () => {
        const teardown = setupGlobalHapticListeners();
        const btn = document.createElement('button');
        btn.textContent = 'آیتم لیست';
        document.body.appendChild(btn);

        fireEvent.pointerDown(btn, { pointerId: 2, clientX: 40, clientY: 100, button: 0, pointerType: 'touch' });
        expect(btn.getAttribute('data-pressed')).toBe('true');

        fireEvent.pointerMove(btn, { pointerId: 2, clientX: 40, clientY: 120 });
        expect(btn.hasAttribute('data-pressed')).toBe(false);

        teardown();
        btn.remove();
    });
});

describe('NativeEdgeBackSwipe component', () => {
    afterEach(() => cleanup());

    it('renders enabled state attribute and ignores mid-screen drags', () => {
        const onBack = vi.fn();
        const { container } = render(
            <NativeEdgeBackSwipe enabled={true} onNavigateBack={onBack}>
                <div data-testid="page-body">صفحه نمونه</div>
            </NativeEdgeBackSwipe>
        );

        const wrapper = container.firstElementChild as HTMLElement;
        expect(wrapper.getAttribute('data-edge-back-swipe')).toBe('enabled');

        // Drag starting at x=180 (not near left edge) must not trigger back
        fireEvent.pointerDown(wrapper, { pointerId: 1, clientX: 180, clientY: 200, button: 0, pointerType: 'mouse' });
        fireEvent.pointerMove(window, { pointerId: 1, clientX: 340, clientY: 200, pointerType: 'mouse' });
        fireEvent.pointerUp(window, { pointerId: 1, clientX: 340, clientY: 200, pointerType: 'mouse' });

        expect(onBack).not.toHaveBeenCalled();
    });
});
