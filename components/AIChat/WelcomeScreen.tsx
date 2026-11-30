import React from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { CheckCircle2, Brain, BarChart2, Flame } from 'lucide-react';
import { STAGGER_CONTAINER_VARIANTS, STAGGER_ITEM_VARIANTS } from '../../utils/motionPresets';
import type { BlobatarConfig } from '../../types';
import { BlobatarBot } from '../ui/BlobatarBot';
import { getGamifiedBotRank } from '../../utils/blobatar';
import { formatToPersianDigits } from '../../utils';

interface WelcomeScreenProps {
    onPromptSelect: (text: string) => void;
    userName: string;
    botSeed?: string;
    botConfig?: BlobatarConfig;
    level?: number;
    xp?: number;
    streak?: number;
    isFocusRunning?: boolean;
}

const BENTO_PROMPTS = [
    {
        text: 'برای امروز ۳ تسک زمان‌بندی‌شده بساز و به تایم‌لاین اضافه کن',
        Icon: CheckCircle2,
    },
    {
        text: 'برنامه این هفته‌ام رو با تعادل کار، استراحت و تمرکز بچین',
        Icon: Brain,
    },
    {
        text: 'عملکرد و تمرکز اخیرم رو تحلیل کن و گام بعدی رو پیشنهاد بده',
        Icon: BarChart2,
    },
];

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
    onPromptSelect,
    userName,
    botSeed,
    botConfig,
    level = 1,
    xp = 0,
    streak = 0,
    isFocusRunning = false,
}) => {
    const prefersReducedMotion = useReducedMotion();
    const displayName = userName || 'کاربر';
    const effectiveSeed = botConfig?.seed?.trim() || botSeed || userName || 'Parsashz';
    const rank = getGamifiedBotRank(level, streak);

    return (
        <div className="flex flex-col items-center justify-center py-4 sm:py-8 px-1 sm:px-4 text-center select-none max-w-2xl mx-auto">
            {/* User's Personalized Gamified Blobatar Bot Centerpiece */}
            <div className="mb-3 flex flex-col items-center gap-2">
                <BlobatarBot
                    seed={effectiveSeed}
                    config={botConfig}
                    level={level}
                    streak={streak}
                    isFocusRunning={isFocusRunning}
                    interactiveGaze
                    showLevelBadge
                    size="2xl"
                />
                <div className="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)]">
                    <span className="text-primary font-semibold">{rank.title}</span>
                    <span className="text-[var(--text-tertiary)]" aria-hidden="true">·</span>
                    <bdi dir="ltr" className="tabular-nums">{formatToPersianDigits(xp)} XP</bdi>
                    {streak > 0 && (
                        <>
                            <span className="text-[var(--text-tertiary)]" aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1 text-[var(--color-warning)] tabular-nums">
                                <Flame size={12} strokeWidth={1.75} aria-hidden="true" />
                                {formatToPersianDigits(streak)} روز
                            </span>
                        </>
                    )}
                </div>
            </div>

            {/* Minimal Conversational Prompt Header */}
            <h2 className="text-lg sm:text-xl font-semibold text-on-surface mb-4">
                دستیار هوشمند {displayName}
            </h2>

            {/* Concise Action Starters */}
            <motion.div
                variants={STAGGER_CONTAINER_VARIANTS}
                initial={prefersReducedMotion ? false : 'hidden'}
                animate="visible"
                className="flex flex-col gap-2 w-full mb-2"
            >
                {BENTO_PROMPTS.map((prompt, idx) => {
                    const Icon = prompt.Icon;
                    return (
                        <motion.button
                            key={idx}
                            variants={STAGGER_ITEM_VARIANTS}
                            type="button"
                            onClick={() => onPromptSelect(prompt.text)}
                            className="group w-full text-start p-3.5 sm:p-4 rounded-2xl bg-[var(--surface-elevated)] hover:bg-surface-container-low transition-colors flex items-center justify-between gap-3 active:scale-[0.99] border border-[var(--border-subtle)] cursor-pointer"
                        >
                            <span className="text-xs sm:text-sm text-on-surface group-hover:text-primary transition-colors flex-1 leading-6 font-medium">
                                {prompt.text}
                            </span>
                            <div className="w-9 h-9 shrink-0 rounded-xl bg-surface-container text-[var(--text-secondary)] group-hover:text-primary transition-colors flex items-center justify-center">
                                <Icon size={17} strokeWidth={1.75} />
                            </div>
                        </motion.button>
                    );
                })}
            </motion.div>
        </div>
    );
};

export default WelcomeScreen;
