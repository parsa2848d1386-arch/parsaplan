import React, { createContext, useContext, useState, ReactNode, useRef, useCallback, useMemo, useEffect } from 'react';
import { ToastMessage, ToastType, ToastAction, ConfirmDialogState } from '../types';

export interface ShowToastOptions {
    action?: ToastAction;
    durationMs?: number;
}

export interface UIStateSnapshot {
    toasts: ToastMessage[];
    confirmState: ConfirmDialogState;
}

export interface UIActionsContextType {
    showToast: (message: string, type?: ToastType, options?: ShowToastOptions) => void;
    removeToast: (id: string) => void;
    askConfirm: (title: string, message: string, onConfirm: () => void, type?: 'danger' | 'info') => void;
    closeConfirm: () => void;
    setMorningModalOpen: (open: boolean) => void;
    setEveningModalOpen: (open: boolean) => void;
    setBrainDumpOpen: (open: boolean) => void;
    uiStateRef: React.MutableRefObject<UIStateSnapshot>;
}

interface UIContextType {
    toasts: ToastMessage[];
    showToast: (message: string, type?: ToastType, options?: ShowToastOptions) => void;
    removeToast: (id: string) => void;
    confirmState: ConfirmDialogState;
    askConfirm: (title: string, message: string, onConfirm: () => void, type?: 'danger' | 'info') => void;
    closeConfirm: () => void;
    isMorningModalOpen: boolean;
    setMorningModalOpen: (open: boolean) => void;
    isEveningModalOpen: boolean;
    setEveningModalOpen: (open: boolean) => void;
    isBrainDumpOpen: boolean;
    setBrainDumpOpen: (open: boolean) => void;
}

const UIContext = createContext<UIContextType | undefined>(undefined);
const UIActionsContext = createContext<UIActionsContextType | undefined>(undefined);

const INITIAL_CONFIRM_STATE: ConfirmDialogState = {
    isOpen: false,
    message: '',
    title: '',
    onConfirm: () => {},
    onCancel: () => {},
    type: 'info',
};

export const UIProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    // --- TOASTS ---
    const [toasts, setToasts] = useState<ToastMessage[]>([]);
    const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

    useEffect(() => {
        const timers = timersRef.current;
        return () => {
            timers.forEach((timer) => clearTimeout(timer));
            timers.clear();
        };
    }, []);

    const removeToast = useCallback((id: string) => {
        const timer = timersRef.current.get(id);
        if (timer) {
            clearTimeout(timer);
            timersRef.current.delete(id);
        }
        setToasts((prev) => prev.filter((t) => t.id !== id));
    }, []);

    const showToast = useCallback(
        (message: string, type: ToastType = 'info', options?: ShowToastOptions) => {
            const id = crypto.randomUUID();
            const duration = options?.durationMs ?? (options?.action ? 4500 : 2100);
            setToasts((prev) => [
                ...prev.filter((t) => t.message !== message).slice(-1),
                { id, message, type, action: options?.action, durationMs: duration },
            ]);
            const timer = setTimeout(() => removeToast(id), duration);
            timersRef.current.set(id, timer);
        },
        [removeToast]
    );

    // --- CONFIRM DIALOG ---
    const [confirmState, setConfirmState] = useState<ConfirmDialogState>(INITIAL_CONFIRM_STATE);

    const closeConfirm = useCallback(() => {
        setConfirmState((prev) => (prev.isOpen ? { ...prev, isOpen: false } : prev));
    }, []);

    const askConfirm = useCallback(
        (title: string, message: string, onConfirm: () => void, type: 'danger' | 'info' = 'danger') => {
            setConfirmState({
                isOpen: true,
                title,
                message,
                onConfirm: () => {
                    onConfirm();
                    closeConfirm();
                },
                onCancel: () => closeConfirm(),
                type,
            });
        },
        [closeConfirm]
    );

    const [isMorningModalOpen, setMorningModalOpen] = useState(false);
    const [isEveningModalOpen, setEveningModalOpen] = useState(false);
    const [isBrainDumpOpen, setBrainDumpOpen] = useState(false);

    const uiStateRef = useRef<UIStateSnapshot>({ toasts, confirmState });
    uiStateRef.current.toasts = toasts;
    uiStateRef.current.confirmState = confirmState;

    const actionsValue = useMemo<UIActionsContextType>(
        () => ({
            showToast,
            removeToast,
            askConfirm,
            closeConfirm,
            setMorningModalOpen,
            setEveningModalOpen,
            setBrainDumpOpen,
            uiStateRef,
        }),
        [showToast, removeToast, askConfirm, closeConfirm]
    );

    const contextValue = useMemo<UIContextType>(
        () => ({
            toasts,
            showToast,
            removeToast,
            confirmState,
            askConfirm,
            closeConfirm,
            isMorningModalOpen,
            setMorningModalOpen,
            isEveningModalOpen,
            setEveningModalOpen,
            isBrainDumpOpen,
            setBrainDumpOpen,
        }),
        [
            toasts,
            showToast,
            removeToast,
            confirmState,
            askConfirm,
            closeConfirm,
            isMorningModalOpen,
            isEveningModalOpen,
            isBrainDumpOpen,
        ]
    );

    return (
        <UIActionsContext.Provider value={actionsValue}>
            <UIContext.Provider value={contextValue}>{children}</UIContext.Provider>
        </UIActionsContext.Provider>
    );
};

export const useUI = () => {
    const context = useContext(UIContext);
    if (!context) throw new Error('useUI must be used within UIProvider');
    return context;
};

export const useOptionalUI = (): UIContextType | undefined => {
    return useContext(UIContext);
};

export const useUIActions = (): UIActionsContextType => {
    const context = useContext(UIActionsContext);
    if (!context) throw new Error('useUIActions must be used within UIProvider');
    return context;
};
