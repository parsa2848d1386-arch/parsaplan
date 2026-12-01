import React from 'react';
import { motion, LayoutGroup, useReducedMotion } from 'framer-motion';
import { SPRING_SNAPPY } from '../../utils/motionPresets';
import { haptics } from '../../utils/haptics';

interface CompactPageHeroProps {
    title: string;
    subtitleBadge?: React.ReactNode;
    actionSlot?: React.ReactNode;
    bottomSlot?: React.ReactNode;
    ariaLabel?: string;
}

/**
 * Calm architectural page header shared across core views.
 * Uses neutral graphite surface elevation with a crisp bottom hairline — zero decorative gradients or blur blobs.
 */
export const CompactPageHero: React.FC<CompactPageHeroProps> = ({
    title,
    subtitleBadge,
    actionSlot,
    bottomSlot,
    ariaLabel,
}) => (
    <section
        aria-label={ariaLabel || title}
        className="liquid-glass relative -mt-[calc(4.25rem+env(safe-area-inset-top,0px))] md:-mt-16 pt-[calc(4.5rem+env(safe-area-inset-top,0px))] md:pt-20 pb-4 sm:pb-5 px-4 sm:px-6 lg:px-8 bg-[var(--bg-surface-1)] border-b border-[var(--border-subtle)] text-[var(--text-primary)] rounded-b-[2rem] sm:rounded-b-[2.5rem] overflow-hidden shadow-xs"
    >
        <div className="liquid-aura liquid-aura--ocean liquid-aura--top" aria-hidden="true" />
        <div className="liquid-scrim" aria-hidden="true" />
        <div className="liquid-content max-app-container mx-auto flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3 min-w-0">
                <div className="flex items-baseline gap-2.5 min-w-0 flex-wrap">
                    <h1 className="alu-heading text-xl sm:text-2xl font-semibold text-[var(--text-primary)] leading-tight truncate">
                        {title}
                    </h1>
                    {subtitleBadge}
                </div>
                {actionSlot && <div className="shrink-0">{actionSlot}</div>}
            </div>
            {bottomSlot}
        </div>
    </section>
);

export interface HeroTabItem<T extends string> {
    id: T;
    label: string;
    icon?: React.ElementType;
    badge?: React.ReactNode;
}

interface HeroSegmentedTabsProps<T extends string> {
    layoutId: string;
    ariaLabel: string;
    items: ReadonlyArray<HeroTabItem<NoInfer<T>>>;
    value: T;
    onChange: (next: NoInfer<T>) => void;
    variant?: 'hero' | 'surface';
}

/**
 * Shared spring-animated segmented control used inside CompactPageHero and Settings.
 */
export function HeroSegmentedTabs<T extends string>({
    layoutId,
    ariaLabel,
    items,
    value,
    onChange,
}: HeroSegmentedTabsProps<T>) {
    const prefersReducedMotion = useReducedMotion();

    return (
        <LayoutGroup id={layoutId}>
            <div
                role="tablist"
                aria-label={ariaLabel}
                onKeyDown={(e) => {
                    if (items.length === 0) return;
                    const currentIdx = items.findIndex((item) => item.id === value);
                    const isRtl = typeof window !== 'undefined' && window.getComputedStyle(e.currentTarget).direction === 'rtl';
                    let nextIdx = -1;
                    if (e.key === 'ArrowRight') {
                        nextIdx = isRtl
                            ? (currentIdx - 1 + items.length) % items.length
                            : (currentIdx + 1) % items.length;
                    } else if (e.key === 'ArrowLeft') {
                        nextIdx = isRtl
                            ? (currentIdx + 1) % items.length
                            : (currentIdx - 1 + items.length) % items.length;
                    } else if (e.key === 'Home') {
                        nextIdx = 0;
                    } else if (e.key === 'End') {
                        nextIdx = items.length - 1;
                    }
                    if (nextIdx >= 0 && items[nextIdx]) {
                        e.preventDefault();
                        haptics.selection();
                        onChange(items[nextIdx].id);
                        const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
                        const targetBtn = buttons[nextIdx];
                        targetBtn?.focus();
                        if (targetBtn && typeof targetBtn.scrollIntoView === 'function') {
                            targetBtn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                        }
                    }
                }}
                className="flex items-center gap-1 p-1 rounded-xl bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] overflow-x-auto no-scrollbar"
            >
                {items.map((item) => {
                    const Icon = item.icon;
                    const isSelected = value === item.id;
                    return (
                        <button
                            key={item.id}
                            type="button"
                            role="tab"
                            aria-selected={isSelected}
                            onClick={() => {
                                haptics.selection();
                                onChange(item.id);
                            }}
                            className={`relative shrink-0 sm:flex-1 min-h-[38px] px-3 py-1.5 rounded-lg text-xs flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
                                isSelected
                                    ? 'text-[var(--text-primary)] font-semibold'
                                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
                            }`}
                        >
                            {isSelected && (
                                <motion.span
                                    layoutId={`${layoutId}-pill`}
                                    transition={prefersReducedMotion ? { duration: 0 } : SPRING_SNAPPY}
                                    aria-hidden="true"
                                    className="absolute inset-0 rounded-lg bg-[var(--bg-surface-1)] border border-[var(--border-subtle)] shadow-2xs"
                                />
                            )}
                            {Icon && (
                                <Icon
                                    size={15}
                                    strokeWidth={isSelected ? 1.85 : 1.5}
                                    className={`relative z-10 shrink-0 ${isSelected ? 'text-primary' : 'text-[var(--text-tertiary)]'}`}
                                    aria-hidden="true"
                                />
                            )}
                            <span className="relative z-10 whitespace-nowrap">{item.label}</span>
                            {item.badge && <span className="relative z-10 shrink-0">{item.badge}</span>}
                        </button>
                    );
                })}
            </div>
        </LayoutGroup>
    );
}
