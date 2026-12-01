import React, { Component, ErrorInfo, ReactNode } from 'react';
import { isChunkLoadError } from '../utils/routePrefetch';
import { clearAllAppCaches } from '../services/pwaManager';

interface Props {
    children?: ReactNode;
    fallback?: ReactNode;
}

interface State {
    hasError: boolean;
    error: Error | null;
}

const EB_RELOAD_TS_KEY = 'iterplan_eb_chunk_reload_ts';

export class ErrorBoundary extends Component<Props, State> {
    public state: State = {
        hasError: false,
        error: null
    };

    public static getDerivedStateFromError(error: Error): State {
        return { hasError: true, error };
    }

    public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
        console.error("Uncaught error:", error, errorInfo);

        if (
            isChunkLoadError(error) &&
            typeof window !== 'undefined' &&
            !(import.meta as unknown as { env?: { VITEST?: unknown } })?.env?.VITEST
        ) {
            try {
                const rawTs = window.sessionStorage?.getItem(EB_RELOAD_TS_KEY);
                const lastTs = rawTs ? Number(rawTs) : 0;
                const now = Date.now();
                if (!Number.isFinite(lastTs) || lastTs <= 0 || now - lastTs >= 15_000) {
                    window.sessionStorage?.setItem(EB_RELOAD_TS_KEY, String(now));
                    void clearAllAppCaches().finally(() => {
                        window.location.reload();
                    });
                }
            } catch {
                // Fall back to visible recovery UI
            }
        }
    }

    private handleHardReload = () => {
        void clearAllAppCaches().finally(() => {
            window.location.reload();
        });
    };

    public render() {
        if (this.state.hasError) {
            if (this.props.fallback) {
                return this.props.fallback;
            }

            const isModuleFetchError = isChunkLoadError(this.state.error);

            return (
                <div className="min-h-[100dvh] bg-[var(--bg-canvas)] flex flex-col items-center justify-center p-4 text-center" dir="rtl">
                    <div className="bg-[var(--bg-surface-1)] border border-[var(--border-subtle)] rounded-2xl p-6 max-w-md w-full">
                        <div className="w-12 h-12 bg-[var(--md-error-container)] rounded-xl flex items-center justify-center mx-auto mb-4">
                            <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" className="h-6 w-6 text-[var(--md-error)]" viewBox="0 0 20 20" fill="currentColor">
                                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                            </svg>
                        </div>
                        <h1 className="text-lg font-semibold text-[var(--text-primary)] mb-2">
                            {isModuleFetchError ? 'به‌روزرسانی صفحه مورد نیاز است' : 'خطا در بارگذاری صفحه'}
                        </h1>
                        <p className="text-sm text-[var(--text-secondary)] mb-6">
                            {isModuleFetchError
                                ? 'نسخه جدیدی از برنامه در دسترس است یا بارگذاری موقتی ماژول با وقفه مواجه شد. صفحه را تازه‌سازی کنید.'
                                : 'مشکلی هنگام نمایش این بخش رخ داد. صفحه را دوباره بارگذاری کنید.'}
                        </p>

                        <button
                            type="button"
                            onClick={this.handleHardReload}
                            className="w-full min-h-[42px] bg-primary text-on-primary text-sm font-medium py-2 rounded-xl hover:opacity-95 transition-opacity cursor-pointer"
                        >
                            بارگذاری مجدد
                        </button>

                        {this.state.error && (
                            <details className="mt-4 text-left text-xs text-[var(--md-error)] bg-[var(--bg-surface-2)] p-3 rounded-xl overflow-auto max-h-40" dir="ltr">
                                <summary className="cursor-pointer font-medium">جزئیات فنی</summary>
                                {this.state.error.toString()}
                            </details>
                        )}
                    </div>
                </div>
            );
        }

        return this.props.children;
    }
}
