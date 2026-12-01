import React, { useId, useMemo, useRef, useCallback, useEffect } from 'react';
import { useReducedMotion } from 'framer-motion';
import type { BlobatarConfig } from '../../types';
import {
    resolveBlobatarTraits,
    getBlobatarShapePath,
    getBlobatarEvolution,
} from '../../utils/blobatar';
import { useAnimationVisibility } from '../../hooks/useAnimationLifecycle';

export type BlobatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl';

interface BlobatarBotProps {
    seed: string;
    config?: BlobatarConfig;
    size?: BlobatarSize;
    level?: number;
    streak?: number;
    totalStudyMinutes?: number;
    completedTasksCount?: number;
    isFocusRunning?: boolean;
    isThinking?: boolean;
    isCelebrating?: boolean;
    interactiveGaze?: boolean;
    showLevelBadge?: boolean;
    showAura?: boolean;
    className?: string;
    title?: string;
}

const SIZE_CLASSES: Record<BlobatarSize, string> = {
    xs: 'w-7 h-7',
    sm: 'w-8 h-8',
    md: 'w-10 h-10',
    lg: 'w-14 h-14',
    xl: 'w-20 h-20',
    '2xl': 'w-24 h-24 sm:w-28 sm:h-28',
};

/**
 * Deterministic offline-first gamified Blobatar SVG avatar with optional pointer gaze,
 * blinking/breathing loops, contrast-safe features, and ParsaPlan RPG rank flair.
 */
export const BlobatarBot: React.FC<BlobatarBotProps> = React.memo(
    ({
        seed,
        config,
        size = 'md',
        level = 1,
        streak = 0,
        totalStudyMinutes = 0,
        completedTasksCount = 0,
        isFocusRunning = false,
        isThinking = false,
        isCelebrating = false,
        interactiveGaze = false,
        showLevelBadge = false,
        showAura = false,
        className = '',
        title,
    }) => {
        const prefersReducedMotion = useReducedMotion();
        const gradientId = useId().replace(/:/g, '');
        const containerRef = useRef<HTMLDivElement>(null);
        const eyesGroupRef = useRef<SVGGElement>(null);
        const isAnimVisible = useAnimationVisibility(containerRef);

        const traits = useMemo(
            () =>
                resolveBlobatarTraits(seed, config, {
                    level,
                    streak,
                    isFocusRunning,
                    isThinking,
                }),
            [seed, config, level, streak, isFocusRunning, isThinking]
        );

        const evolution = useMemo(
            () =>
                getBlobatarEvolution({
                    level,
                    streak,
                    totalStudyMinutes,
                    completedTasksCount,
                }),
            [level, streak, totalStudyMinutes, completedTasksCount]
        );

        const effectiveExpression = isCelebrating ? 'celebrating' : traits.expression;

        const animStyle = config?.animation ?? 'auto';
        const resolvedAnim =
            animStyle === 'auto'
                ? isCelebrating
                    ? 'bounce'
                    : isFocusRunning
                      ? 'pulse'
                      : effectiveExpression === 'sleepy'
                        ? 'none'
                        : 'float'
                : animStyle;

        const bodyAnimClass =
            prefersReducedMotion || !isAnimVisible || resolvedAnim === 'none'
                ? ''
                : resolvedAnim === 'bounce'
                  ? 'animate-bounce'
                  : resolvedAnim === 'pulse'
                    ? 'animate-pulse'
                    : resolvedAnim === 'wiggle'
                      ? 'blobatar-anim-wiggle'
                      : 'blobatar-anim-float';

        const bodyPath = useMemo(() => getBlobatarShapePath(traits.shape), [traits.shape]);

        const applyGazeTransform = useCallback((gx: number, gy: number) => {
            const el = eyesGroupRef.current;
            if (!el) return;
            el.style.transform = `translate3d(${gx}px, ${gy}px, 0)`;
        }, []);

        useEffect(() => {
            if (traits.expression === 'thinking') {
                applyGazeTransform(2.1, -1.4);
            } else {
                applyGazeTransform(0, 0);
            }
        }, [traits.expression, applyGazeTransform]);

        const handlePointerMove = useCallback(
            (e: React.PointerEvent<HTMLDivElement>) => {
                if (!interactiveGaze || prefersReducedMotion || traits.expression === 'thinking' || !containerRef.current) {
                    return;
                }
                const rect = containerRef.current.getBoundingClientRect();
                const nx = ((e.clientX - (rect.left + rect.width / 2)) / Math.max(rect.width, 40)) * 3.4;
                const ny = ((e.clientY - (rect.top + rect.height / 2)) / Math.max(rect.height, 40)) * 2.6;
                applyGazeTransform(
                    Math.max(-3.2, Math.min(3.2, nx)),
                    Math.max(-2.4, Math.min(2.4, ny))
                );
            },
            [interactiveGaze, prefersReducedMotion, traits.expression, applyGazeTransform]
        );

        const handlePointerLeave = useCallback(() => {
            if (!interactiveGaze || traits.expression === 'thinking') return;
            applyGazeTransform(0, 0);
        }, [interactiveGaze, traits.expression, applyGazeTransform]);

        const lx = 50 - traits.eyeSpread;
        const rx = 50 + traits.eyeSpread;
        const ey = traits.eyeY;
        const eyeRx = traits.eyeSize;
        const eyeRy =
            traits.expression === 'happy'
                ? traits.eyeSize * 1.25
                : traits.expression === 'focused'
                  ? traits.eyeSize * 0.92
                  : traits.eyeSize * 1.15;

        const mouthPath = (() => {
            switch (effectiveExpression) {
                case 'happy':
                case 'celebrating':
                    return `M ${50 - 7.5} ${ey + 11} Q 50 ${ey + 20} ${50 + 7.5} ${ey + 11}`;
                case 'energetic':
                case 'fire':
                    return `M ${50 - 8} ${ey + 11} Q 50 ${ey + 21} ${50 + 8} ${ey + 11} Z`;
                case 'smug':
                    return `M ${50 - 5.5} ${ey + 13} Q ${50 + 1} ${ey + 16.5} ${50 + 7.5} ${ey + 10.5}`;
                case 'focused':
                case 'determined':
                    return `M ${50 - 5.5} ${ey + 13} L ${50 + 5.5} ${ey + 13}`;
                case 'thinking':
                    return `M ${50 - 4} ${ey + 13.5} Q 50 ${ey + 11} ${50 + 4.5} ${ey + 13}`;
                case 'sleepy':
                    return `M ${50 - 3} ${ey + 14} Q 50 ${ey + 16} ${50 + 3} ${ey + 14}`;
                case 'zen':
                    return `M ${50 - 5} ${ey + 12} Q 50 ${ey + 15.5} ${50 + 5} ${ey + 12}`;
                case 'genius':
                    return `M ${50 - 6} ${ey + 12} Q 50 ${ey + 17.5} ${50 + 6} ${ey + 12}`;
                case 'idle':
                default:
                    return `M ${50 - 5.5} ${ey + 12} Q 50 ${ey + 16.5} ${50 + 5.5} ${ey + 12}`;
            }
        })();

        const initialGazeX = traits.expression === 'thinking' ? 2.1 : 0;
        const initialGazeY = traits.expression === 'thinking' ? -1.4 : 0;
        const blinkDuration = traits.expression === 'thinking' ? '1.8s' : '4.2s';

        return (
            <div
                ref={containerRef}
                data-anim-paused={!isAnimVisible ? 'true' : undefined}
                onPointerMove={interactiveGaze ? handlePointerMove : undefined}
                onPointerLeave={interactiveGaze ? handlePointerLeave : undefined}
                title={title}
                className={`relative inline-flex items-center justify-center shrink-0 select-none ${SIZE_CLASSES[size]} ${className}`}
            >
                {showAura && (
                    <span
                        aria-hidden="true"
                        className="absolute -inset-2 rounded-full opacity-50 pointer-events-none"
                        style={{
                            background: `radial-gradient(circle, ${traits.bodyFill} 0%, color-mix(in srgb, ${traits.bodyFill} 35%, transparent) 48%, transparent 72%)`,
                        }}
                    />
                )}

                <svg
                    viewBox="0 0 100 100"
                    className={`w-full h-full relative z-10 overflow-visible ${bodyAnimClass} ${
                        !prefersReducedMotion && interactiveGaze ? 'transition-transform duration-300 hover:scale-105' : ''
                    }`}
                    aria-hidden="true"
                >
                    <defs>
                        <linearGradient id={`blobGrad-${gradientId}`} x1="15%" y1="10%" x2="88%" y2="90%">
                            <stop offset="0%" stopColor={traits.bodyFill} />
                            <stop offset="100%" stopColor={traits.bodyAccent} />
                        </linearGradient>
                    </defs>

                    {/* Evolution Halo / Flame Aura behind body */}
                    {evolution.accessories.includes('halo') && (
                        <ellipse
                            cx="50"
                            cy="9"
                            rx="18"
                            ry="4.2"
                            fill="none"
                            stroke="#fbbf24"
                            strokeWidth="2.4"
                            opacity="0.92"
                        />
                    )}
                    {evolution.accessories.includes('crown') && (
                        <path
                            d="M 36 14 L 39 4 L 46 10 L 50 2 L 54 10 L 61 4 L 64 14 Z"
                            fill="#fbbf24"
                            stroke="#d97706"
                            strokeWidth="1.4"
                            strokeLinejoin="round"
                        />
                    )}
                    {evolution.accessories.includes('flame') && (
                        <g opacity="0.9">
                            <path
                                d="M 14 68 C 8 58, 12 46, 18 42 C 16 50, 20 56, 22 64 Z"
                                fill="#f97316"
                            />
                            <path
                                d="M 86 68 C 92 58, 88 46, 82 42 C 84 50, 80 56, 78 64 Z"
                                fill="#f97316"
                            />
                        </g>
                    )}

                    {/* Optional Gamified Rank Antenna / Crown Detail */}
                    {!evolution.accessories.includes('crown') && traits.antennaType === 'orb' && (
                        <g>
                            <line
                                x1="50"
                                y1="14"
                                x2="50"
                                y2="5"
                                stroke={traits.bodyAccent}
                                strokeWidth="3.2"
                                strokeLinecap="round"
                            />
                            <circle cx="50" cy="4.5" r="4" fill={traits.bodyFill} stroke={traits.bodyAccent} strokeWidth="1.8" />
                        </g>
                    )}
                    {traits.antennaType === 'spark' && (
                        <path
                            d="M 50 1 L 52.8 6.8 L 59 7.8 L 54.4 11.8 L 55.6 17.5 L 50 14.5 L 44.4 17.5 L 45.6 11.8 L 41 7.8 L 47.2 6.8 Z"
                            fill="#fbbf24"
                            stroke="#d97706"
                            strokeWidth="1.2"
                        />
                    )}

                    {/* Blob Body Silhouette */}
                    <path
                        d={bodyPath}
                        fill={`url(#blobGrad-${gradientId})`}
                        stroke="rgba(255,255,255,0.22)"
                        strokeWidth="1.5"
                    />

                    {/* Soft Specular Highlight */}
                    <ellipse
                        cx="41"
                        cy="26"
                        rx="16"
                        ry="6.8"
                        fill="rgba(255,255,255,0.24)"
                        transform="rotate(-14 41 26)"
                    />

                    {/* Subtle Cheek Blush */}
                    <circle cx={lx - 4.5} cy={ey + 7.5} r="4.2" fill={traits.cheekColor} />
                    <circle cx={rx + 4.5} cy={ey + 7.5} r="4.2" fill={traits.cheekColor} />

                    {/* Expressive Eyes with Pointer Gaze (direct compositor transform, zero React re-renders) */}
                    <g
                        ref={eyesGroupRef}
                        style={{
                            transform: `translate3d(${initialGazeX}px, ${initialGazeY}px, 0)`,
                            transition: prefersReducedMotion ? undefined : 'transform 140ms ease-out',
                        }}
                    >
                        {effectiveExpression === 'smug' ? (
                            <>
                                <line
                                    x1={lx - eyeRx}
                                    y1={ey - 2}
                                    x2={lx + eyeRx}
                                    y2={ey}
                                    stroke={traits.featureColor}
                                    strokeWidth="3.4"
                                    strokeLinecap="round"
                                />
                                <line
                                    x1={rx - eyeRx}
                                    y1={ey}
                                    x2={rx + eyeRx}
                                    y2={ey - 2}
                                    stroke={traits.featureColor}
                                    strokeWidth="3.4"
                                    strokeLinecap="round"
                                />
                                <circle cx={lx} cy={ey + 2.5} r={eyeRx * 0.72} fill={traits.featureColor} />
                                <circle cx={rx} cy={ey + 2.5} r={eyeRx * 0.72} fill={traits.featureColor} />
                            </>
                        ) : effectiveExpression === 'zen' || effectiveExpression === 'celebrating' ? (
                            <>
                                <path
                                    d={`M ${lx - eyeRx * 1.1} ${ey + 1} Q ${lx} ${ey - eyeRy * 1.4} ${lx + eyeRx * 1.1} ${ey + 1}`}
                                    stroke={traits.featureColor}
                                    strokeWidth="3.2"
                                    strokeLinecap="round"
                                    fill="none"
                                />
                                <path
                                    d={`M ${rx - eyeRx * 1.1} ${ey + 1} Q ${rx} ${ey - eyeRy * 1.4} ${rx + eyeRx * 1.1} ${ey + 1}`}
                                    stroke={traits.featureColor}
                                    strokeWidth="3.2"
                                    strokeLinecap="round"
                                    fill="none"
                                />
                            </>
                        ) : effectiveExpression === 'sleepy' ? (
                            <>
                                <path
                                    d={`M ${lx - eyeRx * 1.1} ${ey} Q ${lx} ${ey + 3.5} ${lx + eyeRx * 1.1} ${ey}`}
                                    stroke={traits.featureColor}
                                    strokeWidth="3"
                                    strokeLinecap="round"
                                    fill="none"
                                />
                                <path
                                    d={`M ${rx - eyeRx * 1.1} ${ey} Q ${rx} ${ey + 3.5} ${rx + eyeRx * 1.1} ${ey}`}
                                    stroke={traits.featureColor}
                                    strokeWidth="3"
                                    strokeLinecap="round"
                                    fill="none"
                                />
                            </>
                        ) : effectiveExpression === 'fire' || effectiveExpression === 'determined' ? (
                            <>
                                <line
                                    x1={lx - eyeRx * 1.2}
                                    y1={ey - eyeRy - 2.5}
                                    x2={lx + eyeRx * 1.1}
                                    y2={ey - eyeRy + 1}
                                    stroke={traits.featureColor}
                                    strokeWidth="3"
                                    strokeLinecap="round"
                                />
                                <line
                                    x1={rx + eyeRx * 1.2}
                                    y1={ey - eyeRy - 2.5}
                                    x2={rx - eyeRx * 1.1}
                                    y2={ey - eyeRy + 1}
                                    stroke={traits.featureColor}
                                    strokeWidth="3"
                                    strokeLinecap="round"
                                />
                                <circle cx={lx} cy={ey + 0.5} r={eyeRx * 0.92} fill={traits.featureColor} />
                                <circle cx={rx} cy={ey + 0.5} r={eyeRx * 0.92} fill={traits.featureColor} />
                                <circle cx={lx - 1.2} cy={ey - 1} r="1.4" fill="#fbbf24" />
                                <circle cx={rx - 1.2} cy={ey - 1} r="1.4" fill="#fbbf24" />
                            </>
                        ) : effectiveExpression === 'focused' ? (
                            <>
                                <rect
                                    x={lx - eyeRx * 1.1}
                                    y={ey - eyeRy * 0.68}
                                    width={eyeRx * 2.2}
                                    height={eyeRy * 1.4}
                                    rx={eyeRx * 0.65}
                                    fill={traits.featureColor}
                                />
                                <rect
                                    x={rx - eyeRx * 1.1}
                                    y={ey - eyeRy * 0.68}
                                    width={eyeRx * 2.2}
                                    height={eyeRy * 1.4}
                                    rx={eyeRx * 0.65}
                                    fill={traits.featureColor}
                                />
                                {/* Tiny glint */}
                                <circle
                                    cx={lx - 1.2}
                                    cy={ey - 1.2}
                                    r="1.4"
                                    fill={traits.isDarkText ? '#ffffff' : traits.bodyFill}
                                    opacity="0.9"
                                />
                                <circle
                                    cx={rx - 1.2}
                                    cy={ey - 1.2}
                                    r="1.4"
                                    fill={traits.isDarkText ? '#ffffff' : traits.bodyFill}
                                    opacity="0.9"
                                />
                            </>
                        ) : (
                            <>
                                <rect
                                    x={lx - eyeRx}
                                    y={ey - eyeRy}
                                    width={eyeRx * 2}
                                    height={eyeRy * 2}
                                    rx={eyeRx}
                                    fill={traits.featureColor}
                                    className={!prefersReducedMotion ? 'blobatar-eye-blink' : undefined}
                                    style={!prefersReducedMotion ? { animationDuration: blinkDuration } : undefined}
                                />
                                <rect
                                    x={rx - eyeRx}
                                    y={ey - eyeRy}
                                    width={eyeRx * 2}
                                    height={eyeRy * 2}
                                    rx={eyeRx}
                                    fill={traits.featureColor}
                                    className={!prefersReducedMotion ? 'blobatar-eye-blink' : undefined}
                                    style={!prefersReducedMotion ? { animationDuration: blinkDuration } : undefined}
                                />
                                {/* Specular eye catchlights */}
                                <circle
                                    cx={lx - eyeRx * 0.32}
                                    cy={ey - eyeRy * 0.35}
                                    r={Math.max(1.2, eyeRx * 0.3)}
                                    fill={traits.isDarkText ? '#ffffff' : 'rgba(255,255,255,0.65)'}
                                />
                                <circle
                                    cx={rx - eyeRx * 0.32}
                                    cy={ey - eyeRy * 0.35}
                                    r={Math.max(1.2, eyeRx * 0.3)}
                                    fill={traits.isDarkText ? '#ffffff' : 'rgba(255,255,255,0.65)'}
                                />
                            </>
                        )}

                        {/* Evolution Genius Glasses */}
                        {(evolution.accessories.includes('glasses') || effectiveExpression === 'genius') && (
                            <g stroke={traits.featureColor} strokeWidth="2.1" fill="none" opacity="0.9">
                                <rect x={lx - eyeRx * 1.85} y={ey - eyeRy * 1.45} width={eyeRx * 3.7} height={eyeRy * 2.9} rx="3.5" />
                                <rect x={rx - eyeRx * 1.85} y={ey - eyeRy * 1.45} width={eyeRx * 3.7} height={eyeRy * 2.9} rx="3.5" />
                                <line x1={lx + eyeRx * 1.85} y1={ey} x2={rx - eyeRx * 1.85} y2={ey} />
                            </g>
                        )}

                        {/* Expressive Mouth */}
                        <path
                            d={mouthPath}
                            stroke={traits.featureColor}
                            strokeWidth="3.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            fill={effectiveExpression === 'energetic' || effectiveExpression === 'fire' ? traits.featureColor : 'none'}
                        />
                    </g>

                    {/* Evolution Sparkles */}
                    {(evolution.accessories.includes('sparkles') || effectiveExpression === 'celebrating') && (
                        <g fill="#fbbf24">
                            <path d="M 12 22 L 13.8 25.5 L 17.5 27 L 13.8 28.5 L 12 32 L 10.2 28.5 L 6.5 27 L 10.2 25.5 Z" />
                            <path d="M 88 18 L 89.5 21 L 92.5 22.2 L 89.5 23.4 L 88 26.4 L 86.5 23.4 L 83.5 22.2 L 86.5 21 Z" />
                        </g>
                    )}
                </svg>

                {showLevelBadge && (
                    <span
                        dir="ltr"
                        className="absolute -bottom-1.5 -start-1.5 z-20 px-1.5 py-0.5 rounded-full bg-[var(--surface-elevated)] text-on-surface text-[10px] font-semibold shadow-xs border border-[var(--border-subtle)] tabular-nums leading-none"
                    >
                        Lv.{level}
                    </span>
                )}
            </div>
        );
    }
);
BlobatarBot.displayName = 'BlobatarBot';
