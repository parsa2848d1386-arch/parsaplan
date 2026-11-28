import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import fs from 'fs';
import path from 'path';
import { ChatInput } from '../../components/AIChat/ChatInput';
import { ThemeProvider, useTheme } from '../../context/ThemeContext';
import ProgressBar from '../../components/ProgressBar';
import { LoadingSpinner } from '../../components/LoadingSpinner';
import MoodTracker from '../../components/MoodTracker';
import { HeroSegmentedTabs } from '../../components/layout/CompactPageHero';
import { ChatMessage } from '../../components/AIChat/ChatMessage';

const mockCloseConfirm = vi.fn();
const mockRemoveToast = vi.fn();
const mockOnConfirm = vi.fn();

let mockStoreValue: any = {
    toasts: [{ id: 't-1', message: 'تغییرات ذخیره شد', type: 'success' }],
    removeToast: mockRemoveToast,
    confirmState: {
        isOpen: true,
        title: 'حذف تسک',
        message: 'آیا از حذف این مورد مطمئن هستید؟',
        type: 'danger',
        onConfirm: mockOnConfirm,
    },
    closeConfirm: mockCloseConfirm,
    level: 1,
};

vi.mock('../../context/StoreContext', () => ({
    useStore: () => mockStoreValue,
}));

import { ToastContainer, ConfirmModal } from '../../components/Feedback';

describe('Modern Web Guidance compliance', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        document.documentElement.className = '';
        document.documentElement.style.colorScheme = '';
    });

    it('protects ChatInput Enter submission during IME composition (isComposing & keyCode 229)', () => {
        const onSend = vi.fn();
        render(
            <ChatInput
                input="سلام دنیا"
                setInput={vi.fn()}
                onSend={onSend}
                isTyping={false}
            />
        );

        const textarea = screen.getByLabelText('متن پیام برای دستیار هوشمند');
        expect(screen.getByLabelText('افزودن فایل')).toBeInTheDocument();
        expect(screen.getByLabelText('ارسال پیام')).toBeInTheDocument();

        // Active IME composition (standard)
        const composingEvent = new KeyboardEvent('keydown', {
            key: 'Enter',
            isComposing: true,
            bubbles: true,
            cancelable: true,
        });
        fireEvent(textarea, composingEvent);
        expect(onSend).not.toHaveBeenCalled();

        // Safari keyCode 229 quirk
        const safariImeEvent = new KeyboardEvent('keydown', {
            key: 'Enter',
            keyCode: 229,
            bubbles: true,
            cancelable: true,
        });
        fireEvent(textarea, safariImeEvent);
        expect(onSend).not.toHaveBeenCalled();

        // Confirmed Enter outside composition
        fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 13, isComposing: false });
        expect(onSend).toHaveBeenCalledTimes(1);
    });

    it('renders ConfirmModal as a native <dialog> with ARIA labels and ToastContainer live region', () => {
        mockStoreValue = {
            ...mockStoreValue,
            confirmState: {
                isOpen: true,
                title: 'حذف تسک',
                message: 'آیا از حذف این مورد مطمئن هستید؟',
                type: 'danger',
                onConfirm: mockOnConfirm,
            },
        };

        const { rerender } = render(
            <>
                <ToastContainer />
                <ConfirmModal />
            </>
        );

        const liveRegion = screen.getByRole('region', { name: 'اعلان‌های سیستم' });
        expect(liveRegion).toHaveAttribute('aria-live', 'polite');

        fireEvent.click(screen.getByLabelText('بستن اعلان'));
        expect(mockRemoveToast).toHaveBeenCalledWith('t-1');

        const dialog = document.querySelector('dialog');
        expect(dialog).not.toBeNull();
        expect(dialog).toHaveAttribute('aria-labelledby', 'confirm-modal-title');
        expect(dialog).toHaveAttribute('aria-describedby', 'confirm-modal-message');
        expect(dialog).toHaveAttribute('closedby', 'any');

        fireEvent.click(screen.getByText('تایید می‌کنم'));
        expect(mockOnConfirm).toHaveBeenCalledTimes(1);
        expect(mockCloseConfirm).toHaveBeenCalledTimes(1);

        // Closed state cleans up open state & returnValue
        mockStoreValue = {
            ...mockStoreValue,
            confirmState: { ...mockStoreValue.confirmState, isOpen: false },
        };
        rerender(
            <>
                <ToastContainer />
                <ConfirmModal />
            </>
        );
        expect(dialog?.hasAttribute('open')).toBe(false);
        expect(dialog?.returnValue).toBe('');
    });

    it('synchronizes documentElement color-scheme, <meta name="color-scheme">, and cross-tab storage events', () => {
        const meta = document.createElement('meta');
        meta.name = 'color-scheme';
        meta.content = 'light dark';
        document.head.appendChild(meta);

        const ThemeProbe = () => {
            const { darkMode, toggleDarkMode, setThemePreference } = useTheme();
            return (
                <div>
                    <button type="button" onClick={toggleDarkMode}>
                        {darkMode ? 'dark-on' : 'light-on'}
                    </button>
                    <button type="button" onClick={() => setThemePreference('system')}>
                        reset-system
                    </button>
                </div>
            );
        };

        try {
            render(
                <ThemeProvider>
                    <ThemeProbe />
                </ThemeProvider>
            );

            expect(document.documentElement.style.colorScheme).toBe('light');
            fireEvent.click(screen.getByText('light-on'));
            expect(document.documentElement.classList.contains('dark')).toBe(true);
            expect(document.documentElement.style.colorScheme).toBe('dark');
            expect(meta.content).toBe('dark');

            fireEvent.click(screen.getByText('reset-system'));
            expect(meta.content).toBe('light dark');

            // Cross-tab storage event syncs override without reloading
            fireEvent(
                window,
                new StorageEvent('storage', {
                    key: 'parsaplan_theme_preference',
                    newValue: 'dark',
                })
            );
            expect(document.documentElement.classList.contains('dark')).toBe(true);
            expect(meta.content).toBe('dark');
        } finally {
            meta.remove();
        }
    });

    it('renders ChatInput with field-sizing-content and exposes ARIA semantics for ProgressBar, LoadingSpinner, and MoodTracker', () => {
        const onSetMood = vi.fn();
        mockStoreValue = {
            ...mockStoreValue,
            moods: { '2026-11-28': 'excellent' },
            settings: { dayCutoffHour: 5 },
            setMood: onSetMood,
        };

        render(
            <>
                <ChatInput input="" setInput={vi.fn()} onSend={vi.fn()} isTyping={false} />
                <ProgressBar percentage={135} label="پیشرفت مطالعه" />
                <LoadingSpinner message="در حال همگام‌سازی" />
                <MoodTracker />
            </>
        );

        const textarea = screen.getByLabelText('متن پیام برای دستیار هوشمند');
        expect(textarea.classList.contains('field-sizing-content')).toBe(true);

        const bar = screen.getByRole('progressbar', { name: 'پیشرفت مطالعه' });
        expect(bar).toHaveAttribute('aria-valuenow', '100');
        expect(bar).toHaveAttribute('aria-valuemin', '0');
        expect(bar).toHaveAttribute('aria-valuemax', '100');

        const status = screen.getByRole('status');
        expect(status).toHaveAttribute('aria-live', 'polite');

        const moodGroup = screen.getByRole('group', { name: 'انتخاب مود امروز' });
        expect(moodGroup).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'پرانرژی' })).toHaveAttribute('aria-pressed', 'false');
    });

    it('enforces pointerdown+pointerup bounding-rect light-dismiss fallback on ConfirmModal dialog', () => {
        render(<ConfirmModal />);
        const dialog = document.querySelector('dialog') as HTMLDialogElement;
        expect(dialog).not.toBeNull();

        vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({
            left: 100,
            top: 100,
            right: 400,
            bottom: 300,
            width: 300,
            height: 200,
            x: 100,
            y: 100,
            toJSON: () => ({}),
        });

        // Dragging text from inside to outside must NOT light-dismiss
        fireEvent.pointerDown(dialog, { clientX: 200, clientY: 200 });
        fireEvent.pointerUp(dialog, { clientX: 20, clientY: 20 });
        expect(mockCloseConfirm).not.toHaveBeenCalled();

        // Both pointerDown and pointerUp outside bounds SHOULD dismiss
        fireEvent.pointerDown(dialog, { clientX: 20, clientY: 20 });
        fireEvent.pointerUp(dialog, { clientX: 25, clientY: 25 });
        expect(mockCloseConfirm).toHaveBeenCalledTimes(1);
    });

    it('supports keyboard Arrow/Home/End navigation in HeroSegmentedTabs and role="status" copy feedback in ChatMessage', async () => {
        const TabHarness = () => {
            const [val, setVal] = React.useState<'a' | 'b' | 'c'>('a');
            return (
                <HeroSegmentedTabs
                    layoutId="test-tabs"
                    ariaLabel="تب‌های تست"
                    items={[
                        { id: 'a', label: 'اول' },
                        { id: 'b', label: 'دوم' },
                        { id: 'c', label: 'سوم' },
                    ]}
                    value={val}
                    onChange={setVal}
                />
            );
        };

        const originalClipboard = navigator.clipboard;
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText: vi.fn().mockRejectedValue(new Error('Denied')) },
            configurable: true,
        });

        try {
            render(
                <>
                    <TabHarness />
                    <ChatMessage
                        message={{
                            id: 'm1',
                            sender: 'user',
                            text: 'متن پیام آزمایشی',
                            timestamp: new Date(),
                        }}
                    />
                </>
            );

            const tablist = screen.getByRole('tablist', { name: 'تب‌های تست' });
            fireEvent.keyDown(tablist, { key: 'End' });
            expect(screen.getByRole('tab', { name: 'سوم' })).toHaveAttribute('aria-selected', 'true');
            fireEvent.keyDown(tablist, { key: 'Home' });
            expect(screen.getByRole('tab', { name: 'اول' })).toHaveAttribute('aria-selected', 'true');

            const copyBtn = screen.getByRole('button', { name: 'کپی پیام' });
            fireEvent.click(copyBtn);
            const status = await screen.findByText('کپی ناموفق بود');
            expect(status).toHaveAttribute('role', 'status');
            expect(copyBtn).not.toBeDisabled();
        } finally {
            Object.defineProperty(navigator, 'clipboard', {
                value: originalClipboard,
                configurable: true,
            });
        }
    });

    it('includes modern web CSS/HTML baseline hooks in index.html and index.css', () => {
        const html = fs.readFileSync(path.resolve(__dirname, '../../index.html'), 'utf-8');
        const css = fs.readFileSync(path.resolve(__dirname, '../../index.css'), 'utf-8');

        expect(html).toContain('<meta name="text-scale" content="scale" />');
        expect(html).toContain('<meta name="color-scheme" content="light dark" />');
        expect(css).toContain('meta[name="color-scheme"][content="dark"]');
        expect(css).toContain('.field-sizing-content');
        expect(css).toContain('prefers-contrast: more');
        expect(css).toContain('forced-colors: active');
        expect(css).toContain('font-size-adjust: from-font');
        expect(css).toContain('text-wrap: pretty');
        expect(css).not.toContain('animation-duration: 0.01ms !important');
    });
});
