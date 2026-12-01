import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import type { GeminiThinkingLevel } from '../../types';
import {
    FREE_TIER_GEMINI_MODELS,
    THINKING_LEVEL_META,
    normalizeThinkingLevelForModel,
} from '../../utils/aiClient';

type SubmenuPlacement = 'left' | 'right' | 'inside';

interface ModelSelectorDropdownProps {
    selectedModel: string;
    selectedThinkingLevel: GeminiThinkingLevel;
    onSelect: (modelId: string, thinkingLevel?: GeminiThinkingLevel) => void;
    compact?: boolean;
}

export const ModelSelectorDropdown: React.FC<ModelSelectorDropdownProps> = ({
    selectedModel,
    selectedThinkingLevel,
    onSelect,
    compact = false,
}) => {
    const [isOpen, setIsOpen] = useState(false);
    const [hoveredModelId, setHoveredModelId] = useState<string | null>(null);
    const [expandedMobileModelId, setExpandedMobileModelId] = useState<string | null>(null);
    const [submenuPlacement, setSubmenuPlacement] = useState<SubmenuPlacement>('left');
    const containerRef = useRef<HTMLDivElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);

    const activeModelObj =
        FREE_TIER_GEMINI_MODELS.find((m) => m.id === selectedModel) || FREE_TIER_GEMINI_MODELS[0];
    const activeThinkingMeta =
        THINKING_LEVEL_META[normalizeThinkingLevelForModel(activeModelObj.id, selectedThinkingLevel)];

    useEffect(() => {
        if (!isOpen) {
            setHoveredModelId(null);
            return;
        }

        const handlePointerDown = (e: PointerEvent) => {
            if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
                setIsOpen(false);
            }
        };
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setIsOpen(false);
            }
        };

        document.addEventListener('pointerdown', handlePointerDown);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('pointerdown', handlePointerDown);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [isOpen]);

    useLayoutEffect(() => {
        if (!isOpen) return;

        const updatePlacement = () => {
            if (!menuRef.current || typeof window === 'undefined') return;
            const menuRect = menuRef.current.getBoundingClientRect();
            const chatSurface = menuRef.current.closest('[data-chat-surface]');
            const surfaceRect = chatSurface?.getBoundingClientRect();

            const boundLeft = Math.max(0, surfaceRect ? surfaceRect.left : 0);
            const boundRight = Math.min(window.innerWidth, surfaceRect ? surfaceRect.right : window.innerWidth);

            const spaceLeft = menuRect.left - boundLeft;
            const spaceRight = boundRight - menuRect.right;
            const requiredFlyoutWidth = 172;

            if (spaceLeft >= requiredFlyoutWidth) {
                setSubmenuPlacement('left');
            } else if (spaceRight >= requiredFlyoutWidth) {
                setSubmenuPlacement('right');
            } else {
                setSubmenuPlacement('inside');
            }
        };

        updatePlacement();
        window.addEventListener('resize', updatePlacement);
        return () => window.removeEventListener('resize', updatePlacement);
    }, [isOpen]);

    const handleSelectModel = (modelId: string, thinkingLevel?: GeminiThinkingLevel) => {
        onSelect(modelId, thinkingLevel);
        setIsOpen(false);
        setHoveredModelId(null);
    };

    const previewModelId = hoveredModelId || activeModelObj.id;
    const previewModelObj =
        FREE_TIER_GEMINI_MODELS.find((m) => m.id === previewModelId) || activeModelObj;
    const effectivePreviewLevel = normalizeThinkingLevelForModel(
        previewModelObj.id,
        previewModelObj.id === selectedModel ? selectedThinkingLevel : previewModelObj.defaultThinkingLevel
    );

    return (
        <div ref={containerRef} className="relative flex justify-center max-w-full min-w-0">
            <button
                type="button"
                onClick={() => {
                    setIsOpen((prev) => {
                        const next = !prev;
                        if (next) {
                            setExpandedMobileModelId(selectedModel);
                        }
                        return next;
                    });
                }}
                aria-expanded={isOpen}
                aria-haspopup="menu"
                aria-label="انتخاب مدل هوش مصنوعی و سطح تفکر"
                title={`${activeModelObj.shortLabel} · ${activeThinkingMeta.label}`}
                className="h-9 sm:h-8 max-w-full min-w-0 flex items-center gap-1.5 px-3 rounded-xl bg-surface-container-low/80 hover:bg-surface-container text-on-surface border border-[var(--border-subtle)] transition-colors cursor-pointer"
            >
                <span className="text-xs font-semibold text-on-surface truncate whitespace-nowrap">
                    {activeModelObj.shortLabel}
                </span>
                {!compact && (
                    <bdi
                        dir="ltr"
                        className="hidden md:inline-flex items-center text-[10.5px] font-medium text-[var(--text-secondary)] shrink-0 before:content-['·'] before:mx-1 before:opacity-55"
                    >
                        {activeThinkingMeta.en}
                    </bdi>
                )}
                <ChevronDown
                    size={13}
                    strokeWidth={2}
                    className={`text-[var(--text-secondary)] shrink-0 transition-transform duration-150 ${
                        isOpen ? 'rotate-180' : ''
                    }`}
                />
            </button>

            {isOpen && (
                <div
                    ref={menuRef}
                    role="menu"
                    aria-label="فهرست مدل‌های هوش مصنوعی"
                    onMouseLeave={() => setHoveredModelId(null)}
                    className={`absolute top-full left-1/2 -translate-x-1/2 mt-1.5 ${
                        submenuPlacement === 'inside' ? 'w-[236px]' : 'w-[206px]'
                    } max-w-[calc(100vw-24px)] bg-[var(--surface-elevated)] rounded-2xl shadow-xl p-1.5 z-50 flex flex-col gap-0.5 border border-[var(--border-subtle)] animate-scale-in`}
                >
                    {FREE_TIER_GEMINI_MODELS.map((m) => {
                        const isModelSelected = selectedModel === m.id;
                        const isHoveredDesktop = hoveredModelId === m.id;
                        const isExpandedMobile = expandedMobileModelId === m.id;
                        const effectiveLevelForModel = normalizeThinkingLevelForModel(
                            m.id,
                            isModelSelected ? selectedThinkingLevel : m.defaultThinkingLevel
                        );

                        return (
                            <div
                                key={m.id}
                                onMouseEnter={() => setHoveredModelId(m.id)}
                                className="relative"
                            >
                                <div
                                    className={`flex items-center justify-between gap-1 rounded-xl transition-colors ${
                                        isModelSelected
                                            ? 'bg-primary/10 text-primary'
                                            : isHoveredDesktop
                                              ? 'bg-surface-container text-on-surface'
                                              : 'hover:bg-surface-container text-on-surface'
                                    }`}
                                >
                                    <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => handleSelectModel(m.id)}
                                        onFocus={() => setHoveredModelId(m.id)}
                                        className="flex-1 min-w-0 min-h-[38px] md:min-h-[34px] flex items-center justify-between gap-1.5 px-2.5 py-1.5 text-start cursor-pointer"
                                    >
                                        <span className="flex items-center gap-1.5 min-w-0">
                                            {isModelSelected ? (
                                                <Check size={13} strokeWidth={2.4} className="text-primary shrink-0" />
                                            ) : (
                                                <span className="w-[13px] shrink-0" aria-hidden="true" />
                                            )}
                                            <span
                                                className={`text-[12px] truncate ${
                                                    isModelSelected ? 'font-semibold text-primary' : 'font-medium text-on-surface'
                                                }`}
                                            >
                                                {m.shortLabel}
                                            </span>
                                        </span>

                                        {/* Desktop hover hint direction icon when side flyout fits */}
                                        {submenuPlacement === 'left' && (
                                            <ChevronLeft
                                                size={13}
                                                className={`hidden md:inline-block shrink-0 transition-opacity ${
                                                    isHoveredDesktop ? 'opacity-90 text-primary' : 'opacity-40'
                                                }`}
                                                aria-hidden="true"
                                            />
                                        )}
                                        {submenuPlacement === 'right' && (
                                            <ChevronRight
                                                size={13}
                                                className={`hidden md:inline-block shrink-0 transition-opacity ${
                                                    isHoveredDesktop ? 'opacity-90 text-primary' : 'opacity-40'
                                                }`}
                                                aria-hidden="true"
                                            />
                                        )}
                                    </button>

                                    {/* Mobile small chevron next to model name for picking Thinking Level */}
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setExpandedMobileModelId((prev) => (prev === m.id ? null : m.id));
                                        }}
                                        aria-expanded={isExpandedMobile}
                                        aria-label={`انتخاب عمق تفکر برای ${m.shortLabel}`}
                                        className="md:hidden w-9 h-9 flex items-center justify-center text-[var(--text-secondary)] hover:text-primary rounded-lg shrink-0 cursor-pointer"
                                    >
                                        <ChevronDown
                                            size={14}
                                            strokeWidth={2}
                                            className={`transition-transform duration-150 ${
                                                isExpandedMobile ? 'rotate-180 text-primary' : ''
                                            }`}
                                        />
                                    </button>
                                </div>

                                {/* Desktop Side Submenu (renders only when guaranteed to fit inside surface & viewport) */}
                                {isHoveredDesktop && submenuPlacement !== 'inside' && (
                                    <div
                                        role="menu"
                                        aria-label={`سطوح تفکر ${m.shortLabel}`}
                                        style={
                                            submenuPlacement === 'left'
                                                ? { right: 'calc(100% + 6px)' }
                                                : { left: 'calc(100% + 6px)' }
                                        }
                                        className="hidden md:flex flex-col gap-0.5 absolute top-0 w-[162px] bg-[var(--surface-elevated)] rounded-2xl shadow-xl border border-[var(--border-subtle)] p-1.5 z-50"
                                    >
                                        {/* Invisible hover bridge toward the parent menu so pointer transit stays seamless */}
                                        <span
                                            aria-hidden="true"
                                            style={
                                                submenuPlacement === 'left'
                                                    ? { right: '-10px' }
                                                    : { left: '-10px' }
                                            }
                                            className="absolute inset-y-0 w-3"
                                        />
                                        <div className="px-2 py-1 text-[10px] font-semibold text-[var(--text-tertiary)] border-b border-[var(--border-subtle)] mb-0.5">
                                            عمق تفکر (Thinking)
                                        </div>
                                        {m.supportedThinkingLevels.map((lvl) => {
                                            const meta = THINKING_LEVEL_META[lvl];
                                            const isLevelActive =
                                                isModelSelected
                                                    ? selectedThinkingLevel === lvl
                                                    : effectiveLevelForModel === lvl;
                                            return (
                                                <button
                                                    key={lvl}
                                                    type="button"
                                                    role="menuitemradio"
                                                    aria-checked={isLevelActive}
                                                    onClick={() => handleSelectModel(m.id, lvl)}
                                                    className={`min-h-[32px] w-full px-2 py-1 rounded-lg flex items-center justify-between gap-1.5 text-[11px] transition-colors cursor-pointer text-start ${
                                                        isLevelActive
                                                            ? 'bg-primary/12 text-primary font-semibold'
                                                            : 'text-on-surface hover:bg-surface-container font-medium'
                                                    }`}
                                                >
                                                    <span className="flex items-center gap-1 truncate" dir="ltr">
                                                        <span className="font-semibold">{meta.en}</span>
                                                        <span className="text-[var(--text-tertiary)]">·</span>
                                                        <span dir="rtl" className="text-[11px] text-[var(--text-secondary)]">
                                                            {meta.faShort}
                                                        </span>
                                                    </span>
                                                    {isLevelActive && (
                                                        <Check size={12} strokeWidth={2.5} className="text-primary shrink-0" />
                                                    )}
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}

                                {/* Mobile Inline Expandable Thinking Levels */}
                                {isExpandedMobile && (
                                    <div className="md:hidden mt-0.5 mb-1 ms-3 ps-2 border-s-2 border-primary/25 flex flex-col gap-0.5">
                                        {m.supportedThinkingLevels.map((lvl) => {
                                            const meta = THINKING_LEVEL_META[lvl];
                                            const isLevelActive =
                                                isModelSelected
                                                    ? selectedThinkingLevel === lvl
                                                    : effectiveLevelForModel === lvl;
                                            return (
                                                <button
                                                    key={lvl}
                                                    type="button"
                                                    onClick={() => handleSelectModel(m.id, lvl)}
                                                    className={`min-h-[36px] w-full px-2.5 py-1 rounded-lg flex items-center justify-between text-[11.5px] transition-colors cursor-pointer ${
                                                        isLevelActive
                                                            ? 'bg-primary/12 text-primary font-semibold'
                                                            : 'text-on-surface hover:bg-surface-container'
                                                    }`}
                                                >
                                                    <span className="flex items-center gap-1.5" dir="ltr">
                                                        <span className="font-semibold">{meta.en}</span>
                                                        <span className="text-[var(--text-tertiary)]">·</span>
                                                        <span dir="rtl" className="text-[var(--text-secondary)]">
                                                            {meta.faShort}
                                                        </span>
                                                    </span>
                                                    {isLevelActive && (
                                                        <Check size={13} strokeWidth={2.4} className="text-primary shrink-0" />
                                                    )}
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        );
                    })}

                    {/* Narrow Desktop Fallback (e.g., AI Widget drawer): In-Menu Thinking Grid updates smoothly on hover */}
                    {submenuPlacement === 'inside' && (
                        <div className="hidden md:block mt-1 pt-1.5 border-t border-[var(--border-subtle)] px-1 pb-0.5">
                            <div className="flex items-center justify-between px-1 mb-1">
                                <span className="text-[10px] font-semibold text-[var(--text-tertiary)]">
                                    عمق تفکر
                                </span>
                                <span className="text-[10px] font-semibold text-primary truncate max-w-[115px]">
                                    {previewModelObj.shortLabel}
                                </span>
                            </div>
                            <div className="grid grid-cols-2 gap-1">
                                {previewModelObj.supportedThinkingLevels.map((lvl) => {
                                    const meta = THINKING_LEVEL_META[lvl];
                                    const isLevelActive =
                                        previewModelObj.id === selectedModel
                                            ? selectedThinkingLevel === lvl
                                            : effectivePreviewLevel === lvl;
                                    return (
                                        <button
                                            key={lvl}
                                            type="button"
                                            onClick={() => handleSelectModel(previewModelObj.id, lvl)}
                                            className={`min-h-[30px] px-2 py-1 rounded-lg flex items-center justify-center gap-1 text-[10.5px] transition-colors cursor-pointer ${
                                                isLevelActive
                                                    ? 'bg-primary/14 text-primary font-semibold border border-primary/30'
                                                    : 'bg-surface-container-low hover:bg-surface-container text-on-surface border border-transparent'
                                            }`}
                                        >
                                            <span dir="ltr" className="font-semibold">{meta.en}</span>
                                            <span className="text-[var(--text-tertiary)]">·</span>
                                            <span>{meta.faShort}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default ModelSelectorDropdown;
