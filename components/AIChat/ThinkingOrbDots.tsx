import React, { useRef } from 'react';
import { useReducedMotion } from 'framer-motion';
import type { BlobatarConfig } from '../../types';
import { useAnimationVisibility } from '../../hooks/useAnimationLifecycle';

interface ThinkingOrbDotsProps {
    botSeed?: string;
    botConfig?: BlobatarConfig;
    userLevel?: number;
}

export const ThinkingOrbDots: React.FC<ThinkingOrbDotsProps> = () => {
    const prefersReducedMotion = useReducedMotion();
    const containerRef = useRef<HTMLDivElement>(null);
    const isAnimVisible = useAnimationVisibility(containerRef, { enabled: !prefersReducedMotion });

    return (
        <div
            ref={containerRef}
            data-anim-paused={!isAnimVisible ? 'true' : undefined}
            role="status"
            aria-live="polite"
            aria-label="دستیار هوشمند در حال آماده‌سازی پاسخ است"
            className="flex flex-row items-center py-2 animate-fade-in-up"
        >
            {/* Boxless playful 3-dot animation directly on the canvas */}
            <div
                className={`flex items-center justify-center gap-2 w-12 h-7 ${
                    prefersReducedMotion ? '' : 'thinking-orb-cluster'
                }`}
                aria-hidden="true"
            >
                <span
                    className={`w-[7px] h-[7px] rounded-[3px] bg-primary ${
                        prefersReducedMotion ? 'opacity-65' : 'thinking-orb-dot'
                    }`}
                    style={prefersReducedMotion ? undefined : { animationDelay: '0ms' }}
                />
                <span
                    className={`w-[7px] h-[7px] rounded-[3px] bg-teal-600 dark:bg-teal-400 ${
                        prefersReducedMotion ? 'opacity-85' : 'thinking-orb-dot'
                    }`}
                    style={prefersReducedMotion ? undefined : { animationDelay: '180ms' }}
                />
                <span
                    className={`w-[7px] h-[7px] rounded-[3px] bg-primary/75 ${
                        prefersReducedMotion ? 'opacity-100' : 'thinking-orb-dot'
                    }`}
                    style={prefersReducedMotion ? undefined : { animationDelay: '360ms' }}
                />
            </div>
            <span className="visually-hidden">در حال آماده‌سازی پاسخ...</span>
        </div>
    );
};

export default ThinkingOrbDots;
