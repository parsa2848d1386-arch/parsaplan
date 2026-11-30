
import React from 'react';

interface LoadingSpinnerProps {
    size?: 'sm' | 'md' | 'lg';
    fullScreen?: boolean;
    message?: string;
}

export const LoadingSpinner: React.FC<LoadingSpinnerProps> = ({
    size = 'md',
    fullScreen = false,
    message = 'در حال بارگذاری...'
}) => {
    const sizeClasses = {
        sm: 'w-6 h-6 border-2',
        md: 'w-10 h-10 border-3',
        lg: 'w-16 h-16 border-4'
    };

    const spinner = (
        <div role="status" aria-live="polite" aria-busy="true" className="flex flex-col items-center justify-center gap-4">
            <div
                aria-hidden="true"
                className={`${sizeClasses[size]} border-[var(--border-subtle)] border-t-primary rounded-full animate-spin motion-reduce:animate-none`}
            />
            {message ? (
                <p className="text-sm font-medium text-[var(--text-secondary)]">
                    {message}
                </p>
            ) : (
                <span className="visually-hidden">در حال بارگذاری...</span>
            )}
        </div>
    );

    if (fullScreen) {
        return (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-canvas)]">
                <div className="text-center">
                    {/* App Logo */}
                    <div className="mb-6">
                        <div className="w-16 h-16 mx-auto bg-primary rounded-2xl flex items-center justify-center shadow-sm">
                            <span className="text-2xl font-semibold text-on-primary">P</span>
                        </div>
                    </div>
                    {spinner}
                </div>
            </div>
        );
    }

    return spinner;
};
