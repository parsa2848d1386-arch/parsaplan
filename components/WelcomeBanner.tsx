import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { MessageSquare, Plus, X } from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import { useNavigate } from 'react-router-dom';
import { useStore } from '../context/StoreContext';

interface WelcomeBannerProps {
    visible: boolean;
    onDismiss: () => void;
}

export const WelcomeBanner: React.FC<WelcomeBannerProps> = ({ visible, onDismiss }) => {
    const navigate = useNavigate();
    const { setIsAiPanelOpen } = useStore();

    return (
        <AnimatePresence>
            {visible && (
                <motion.div
                    initial={{ opacity: 0.94, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -8 }}
                    transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                    className="relative overflow-hidden rounded-2xl bg-[var(--bg-surface-1)] border border-[var(--border-subtle)] p-4 sm:p-5"
                >
                    <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                            <div className="w-10 h-10 rounded-xl bg-white dark:bg-[#0f172a] border border-[var(--border-subtle)] flex items-center justify-center shrink-0">
                                <BrandLogo size={22} />
                            </div>
                            <div className="min-w-0">
                                <h2 className="text-sm sm:text-base font-semibold text-[var(--text-primary)]">
                                    شروع سریع با <bdi dir="ltr">IterPlan</bdi>
                                </h2>
                                <p className="text-xs text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                                    برنامه روزانه، تایم‌لاین ۲۴ ساعته و تایمر تمرکز را در یک فضا مدیریت کنید.
                                </p>
                            </div>
                        </div>

                        <button
                            type="button"
                            onClick={onDismiss}
                            aria-label="بستن پیام راهنما"
                            className="w-9 h-9 -mt-1 -ms-1 flex items-center justify-center rounded-lg text-[var(--text-tertiary)] hover:bg-[var(--bg-surface-2)] transition-colors shrink-0 cursor-pointer"
                        >
                            <X size={16} strokeWidth={1.5} />
                        </button>
                    </div>

                    <div className="mt-4 flex flex-col sm:flex-row gap-2">
                        <button
                            type="button"
                            onClick={() => {
                                setIsAiPanelOpen(true);
                                onDismiss();
                            }}
                            className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 min-h-[40px] bg-primary text-on-primary rounded-xl font-medium text-xs hover:opacity-95 transition-opacity cursor-pointer"
                        >
                            <MessageSquare size={15} strokeWidth={1.5} aria-hidden="true" />
                            <span>چیدن برنامه با دستیار</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                navigate('/planner');
                                onDismiss();
                            }}
                            className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 min-h-[40px] bg-[var(--bg-surface-2)] text-[var(--text-primary)] rounded-xl font-medium text-xs border border-[var(--border-subtle)] hover:border-[var(--border-strong)] transition-colors cursor-pointer"
                        >
                            <Plus size={15} strokeWidth={1.5} aria-hidden="true" />
                            <span>باز کردن تایم‌لاین</span>
                        </button>
                    </div>
                </motion.div>
            )}
        </AnimatePresence>
    );
};
