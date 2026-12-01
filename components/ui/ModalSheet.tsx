import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
    motion,
    AnimatePresence,
    useReducedMotion,
    useDragControls,
    useMotionValue,
    useTransform,
    animate,
    PanInfo,
} from 'framer-motion';
import { X } from 'lucide-react';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useOverlayHistory } from '../../hooks/useOverlayHistory';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import {
    FOLLOW_THROUGH_VARIANTS,
    SPRING_SHEET,
    TRANSITION_FAST,
    SheetDetent,
    getSheetMediumOffset,
    resolveSheetDetent,
} from '../../utils/motionPresets';
import { haptics } from '../../utils/haptics';

export interface ModalSheetProps {
    isOpen: boolean;
    onClose: () => void;
    /** Accessible dialog name (used as aria-label if ariaLabelledBy is not provided) */
    title: string;
    /** Optional visible subtitle when using built-in header */
    subtitle?: string;
    /** Set false if the child renders its own custom header (e.g. AuthModal / TaskModal tabs) */
    showHeader?: boolean;
    /** Optional custom header slot rendered inside the sticky sheet header */
    headerSlot?: React.ReactNode;
    /** Optional sticky footer slot */
    footerSlot?: React.ReactNode;
    /** Max width class on desktop (default: max-w-xl) */
    maxWidthClass?: string;
    /** Prevent closing via backdrop / Escape / swipe while submitting */
    dismissDisabled?: boolean;
    /** Unique history key for Baymard Back-button close behavior */
    historyKey?: string;
    /** Custom container class overrides */
    contentClassName?: string;
    /** Custom z-index class */
    zIndexClass?: string;
    /** Optional aria-labelledby ID when custom header provides the heading */
    ariaLabelledBy?: string;
    /** Optional CSS transform-origin for Origin Awareness expansion (e.g. 'bottom center', 'top left') */
    originTransform?: string;
    /** Mobile native sheet detents (default: ['medium', 'large']) */
    detents?: readonly SheetDetent[];
    /** Initial mobile detent when sheet opens (default: 'large') */
    initialDetent?: SheetDetent;
    children: React.ReactNode;
}

const DEFAULT_DETENTS: readonly SheetDetent[] = ['medium', 'large'];
let activeInertSheetCount = 0;

/**
 * Native Adaptive ModalSheet (iOS UISheetPresentationController + WCAG 2.2 AA)
 * - Mobile (< sm): Native bottom sheet with 1:1 thumb tracking, medium/large detents,
 *   velocity-projected spring settling (never jumps abruptly), live backdrop dimming,
 *   scroll-to-drag handoff at scrollTop === 0, grab handle toggle, and `pb-safe`.
 * - Desktop (>= sm): Centered concentric dialog (`rounded-[28px]`) with Fluid spring motion.
 * - Accessibility: `role="dialog"`, `aria-modal="true"`, keyboard Focus Trap, focus restoration,
 *   background `inert` isolation, Escape dismissal, and browser Back-button integration.
 */
export const ModalSheet: React.FC<ModalSheetProps> = ({
    isOpen,
    onClose,
    title,
    subtitle,
    showHeader = true,
    headerSlot,
    footerSlot,
    maxWidthClass = 'max-w-xl',
    dismissDisabled = false,
    historyKey,
    contentClassName = '',
    zIndexClass = 'z-[var(--z-modal)]',
    ariaLabelledBy,
    originTransform,
    detents = DEFAULT_DETENTS,
    initialDetent = 'large',
    children,
}) => {
    const dialogRef = useRef<HTMLDivElement>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    const prefersReducedMotion = useReducedMotion();
    const isMobileSheet = useMediaQuery('(max-width: 639px)');
    const dragControls = useDragControls();
    const titleId = ariaLabelledBy || (showHeader ? `modal-sheet-title-${historyKey || 'dialog'}` : undefined);

    const y = useMotionValue(0);
    const [currentDetent, setCurrentDetent] = useState<SheetDetent>(initialDetent);
    const isDismissingRef = useRef(false);
    const bodyTouchStartRef = useRef<{ x: number; y: number; handedOff: boolean } | null>(null);

    // Live interactive backdrop opacity tied 1:1 to sheet vertical drag
    const dragBackdropOpacity = useTransform(y, [0, 480], [1, 0]);

    const safeClose = useCallback(() => {
        if (!dismissDisabled && !isDismissingRef.current) {
            haptics.selection();
            onClose();
        }
    }, [dismissDisabled, onClose]);

    // Reset sheet position & detent smoothly whenever opened
    useEffect(() => {
        if (!isOpen) {
            isDismissingRef.current = false;
            return;
        }
        isDismissingRef.current = false;
        const resolvedInitial: SheetDetent =
            detents.includes(initialDetent) ? initialDetent : detents[detents.length - 1] || 'large';
        setCurrentDetent(resolvedInitial);

        if (isMobileSheet && !prefersReducedMotion) {
            const estimatedHeight =
                dialogRef.current?.offsetHeight ||
                (typeof window !== 'undefined' ? Math.round(window.innerHeight * 0.78) : 600);
            const targetY =
                resolvedInitial === 'medium' ? getSheetMediumOffset(estimatedHeight) : 0;
            y.set(targetY);
        } else {
            y.set(0);
        }
    }, [isOpen, isMobileSheet, prefersReducedMotion, detents, initialDetent, y]);

    useFocusTrap(dialogRef, {
        isActive: isOpen,
        onEscape: dismissDisabled ? undefined : safeClose,
    });

    useOverlayHistory(isOpen && !dismissDisabled, onClose, historyKey || 'modal-sheet');

    // Prevent background body scroll and mark background root inert while modal sheet is open
    useEffect(() => {
        if (!isOpen) return;
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';

        const appRoot = document.getElementById('root');
        let markedInert = false;
        if (appRoot && !appRoot.contains(dialogRef.current)) {
            activeInertSheetCount += 1;
            markedInert = true;
            if ('inert' in HTMLElement.prototype) {
                appRoot.inert = true;
            } else {
                appRoot.setAttribute('inert', '');
            }
        }

        return () => {
            document.body.style.overflow = prevOverflow;
            if (markedInert) {
                activeInertSheetCount = Math.max(0, activeInertSheetCount - 1);
                if (activeInertSheetCount === 0 && appRoot) {
                    if ('inert' in HTMLElement.prototype) {
                        appRoot.inert = false;
                    } else {
                        appRoot.removeAttribute('inert');
                    }
                }
            }
        };
    }, [isOpen]);

    const handleDragEnd = (_event: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
        if (isDismissingRef.current) return;

        const sheetHeight =
            dialogRef.current?.offsetHeight ||
            (typeof window !== 'undefined' ? Math.round(window.innerHeight * 0.75) : 540);
        const currentY = Math.max(0, y.get());
        const velocityY = info.velocity.y;

        const result = resolveSheetDetent({
            currentY,
            velocityY,
            sheetHeight,
            detents: isMobileSheet ? detents : ['large'],
            dismissDisabled,
        });

        if (result.action === 'dismiss') {
            isDismissingRef.current = true;
            haptics.selection();
            animate(y, result.targetY, {
                type: 'spring',
                stiffness: 380,
                damping: 36,
                mass: 0.9,
                velocity: Math.max(velocityY, 260),
            }).then(() => {
                isDismissingRef.current = false;
                onClose();
            });
            return;
        }

        const nextDetent = result.detent || 'large';
        if (nextDetent !== currentDetent) {
            haptics.selection();
            setCurrentDetent(nextDetent);
        }
        animate(y, result.targetY, {
            ...SPRING_SHEET,
            velocity: velocityY,
        });
    };

    const handleToggleDetent = () => {
        if (!isMobileSheet || prefersReducedMotion || !detents.includes('medium')) return;
        const sheetHeight =
            dialogRef.current?.offsetHeight ||
            (typeof window !== 'undefined' ? Math.round(window.innerHeight * 0.75) : 540);
        const nextDetent: SheetDetent = currentDetent === 'medium' ? 'large' : 'medium';
        const targetY = nextDetent === 'medium' ? getSheetMediumOffset(sheetHeight) : 0;
        setCurrentDetent(nextDetent);
        haptics.selection();
        animate(y, targetY, SPRING_SHEET);
    };

    // Seamless scroll-to-drag handoff when pulling down inside the sheet body while scrolled at top
    const handleBodyPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!isMobileSheet || dismissDisabled || prefersReducedMotion) return;
        if (e.pointerType === 'mouse') return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('input, textarea, select, [contenteditable="true"], button, [role="slider"]')) {
            bodyTouchStartRef.current = null;
            return;
        }
        bodyTouchStartRef.current = { x: e.clientX, y: e.clientY, handedOff: false };
    };

    const handleBodyPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        const start = bodyTouchStartRef.current;
        if (!start || start.handedOff || !bodyRef.current) return;
        const dy = e.clientY - start.y;
        const dx = Math.abs(e.clientX - start.x);
        if (dy > 10 && dy > dx * 1.2 && bodyRef.current.scrollTop <= 1) {
            start.handedOff = true;
            dragControls.start(e);
        }
    };

    const handleBodyPointerUp = () => {
        bodyTouchStartRef.current = null;
    };

    if (typeof document === 'undefined') return null;

    const enableDrag = isMobileSheet && !dismissDisabled && !prefersReducedMotion;

    return createPortal(
        <AnimatePresence>
            {isOpen && (
                <div
                    dir="rtl"
                    className={`fixed inset-0 ${zIndexClass} flex items-end sm:items-center justify-center sm:p-4`}
                >
                    {/* Backdrop (Figure-Ground contrast separation + live drag fade on mobile) */}
                    <motion.div
                        key="modal-sheet-backdrop"
                        initial={prefersReducedMotion ? false : { opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={prefersReducedMotion ? { duration: 0 } : TRANSITION_FAST}
                        style={isMobileSheet && !prefersReducedMotion ? { opacity: dragBackdropOpacity } : undefined}
                        onClick={safeClose}
                        aria-hidden="true"
                        className="absolute inset-0 bg-slate-950/65 dark:bg-black/75 backdrop-blur-sm"
                    />

                    {/* Sheet / Dialog Surface */}
                    <motion.div
                        key="modal-sheet-panel"
                        ref={dialogRef}
                        role="dialog"
                        aria-modal="true"
                        aria-label={!titleId ? title : undefined}
                        aria-labelledby={titleId}
                        data-sheet-detent={isMobileSheet ? currentDetent : 'dialog'}
                        tabIndex={-1}
                        initial={
                            prefersReducedMotion
                                ? false
                                : isMobileSheet
                                  ? { y: '100%' }
                                  : { opacity: 0, y: 24, scale: 0.96 }
                        }
                        animate={
                            isMobileSheet
                                ? { y: 0 }
                                : { opacity: 1, y: 0, scale: 1 }
                        }
                        exit={
                            prefersReducedMotion
                                ? { opacity: 0 }
                                : isMobileSheet
                                  ? { y: '100%', transition: { type: 'spring', stiffness: 380, damping: 38 } }
                                  : { opacity: 0, y: 20, scale: 0.97, transition: TRANSITION_FAST }
                        }
                        transition={prefersReducedMotion ? { duration: 0 } : SPRING_SHEET}
                        drag={enableDrag ? 'y' : false}
                        dragControls={dragControls}
                        dragConstraints={enableDrag ? { top: 0 } : undefined}
                        dragElastic={enableDrag ? { top: 0.08, bottom: 0 } : undefined}
                        dragMomentum={false}
                        dragListener={false}
                        onDragEnd={enableDrag ? handleDragEnd : undefined}
                        style={{
                            ...(enableDrag ? { y } : {}),
                            ...(originTransform && !isMobileSheet ? { transformOrigin: originTransform } : {}),
                        }}
                        className={`liquid-glass relative z-10 w-full ${maxWidthClass} max-h-[92dvh] sm:max-h-[88vh] flex flex-col overflow-hidden bg-[var(--surface-elevated)] border border-[var(--border-subtle)] squircle-sheet shadow-2xl outline-none ${enableDrag ? 'will-change-transform' : ''} ${contentClassName}`}
                    >
                        {/* Native Mobile Grab Handle (drag 1:1 or tap to toggle detent) */}
                        <div
                            data-native-press="off"
                            onPointerDown={(e) => {
                                if (enableDrag) {
                                    dragControls.start(e);
                                }
                            }}
                            onClick={handleToggleDetent}
                            className="flex justify-center pt-3 pb-1.5 sm:hidden shrink-0 cursor-grab active:cursor-grabbing touch-none"
                            aria-hidden="true"
                        >
                            <span className="w-10 h-1.5 rounded-full bg-[var(--border-strong)]/90" />
                        </div>

                        {/* Built-in Header (supports interruptible 1:1 drag on touch) */}
                        {showHeader && (
                            <div
                                onPointerDown={(e) => {
                                    if (enableDrag && e.pointerType !== 'mouse') {
                                        dragControls.start(e);
                                    }
                                }}
                                className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 bg-[var(--surface-elevated)] shrink-0 touch-pan-x"
                            >
                                {headerSlot ? (
                                    <div className="flex-1 min-w-0">{headerSlot}</div>
                                ) : (
                                    <div className="min-w-0">
                                        <h2
                                            id={titleId}
                                            className="text-base sm:text-lg font-semibold text-on-surface truncate"
                                        >
                                            {title}
                                        </h2>
                                        {subtitle && (
                                            <p className="text-xs text-[var(--text-secondary)] mt-0.5 truncate">
                                                {subtitle}
                                            </p>
                                        )}
                                    </div>
                                )}

                                <button
                                    type="button"
                                    onPointerDownCapture={(e) => e.stopPropagation()}
                                    onClick={safeClose}
                                    disabled={dismissDisabled}
                                    aria-label="بستن"
                                    className="w-11 h-11 -ms-1.5 flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:text-on-surface hover:bg-surface-container active:scale-95 transition cursor-pointer shrink-0 disabled:opacity-40"
                                >
                                    <X size={20} />
                                </button>
                            </div>
                        )}

                        {/* Scrollable Body (Follow-through settle + native scroll-to-drag handoff at scrollTop === 0) */}
                        <motion.div
                            ref={bodyRef}
                            variants={FOLLOW_THROUGH_VARIANTS}
                            initial={prefersReducedMotion ? false : 'hidden'}
                            animate="visible"
                            onPointerDown={handleBodyPointerDown}
                            onPointerMove={handleBodyPointerMove}
                            onPointerUp={handleBodyPointerUp}
                            onPointerCancel={handleBodyPointerUp}
                            className="flex-1 min-h-0 overflow-y-auto custom-scrollbar overscroll-y-contain"
                        >
                            {children}
                        </motion.div>

                        {/* Sticky Footer */}
                        {footerSlot && (
                            <motion.div
                                variants={FOLLOW_THROUGH_VARIANTS}
                                initial={prefersReducedMotion ? false : 'hidden'}
                                animate="visible"
                                className="px-5 py-3.5 pb-[calc(0.875rem+env(safe-area-inset-bottom,0px))] sm:pb-3.5 border-t border-[var(--border-subtle)] bg-[var(--surface-elevated)] shrink-0"
                            >
                                {footerSlot}
                            </motion.div>
                        )}
                    </motion.div>
                </div>
            )}
        </AnimatePresence>,
        document.body
    );
};

export default ModalSheet;
