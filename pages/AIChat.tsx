import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useStore } from '../context/StoreContext';
import { useOptionalAuth } from '../context/AuthContext';
import { SubjectTask, TaskPriority, StudyType, StoredChatMessage } from '../types';
import { addDays, getDiffDays, getFullShamsiDate, toIsoString } from '../utils';
import { getErrorMessage } from '../utils/formHelpers';
import {
    normalizeGeminiModelId,
    normalizeThinkingLevelForModel,
    streamGeminiChat,
} from '../utils/aiClient';
import { getSessionEpoch, isSessionTeardownInProgress, registerSessionTeardown } from '../utils/sessionIsolation';
import {
    hydrateAndSyncChats,
    mergeChatSessions,
    persistChatDelete,
    persistChatUpsert,
    saveLocalChats,
    stampChatMutation,
    subscribeToCloudChats,
} from '../services/chatSyncService';
import { isCloudSyncAllowed, syncEngine } from '../services/syncEngine';
import { aiTaskActionSchema } from '../utils/schemas';
import AITaskReviewWindow, { ParsedTask } from '../components/AITaskReviewWindow';
import { ChatSidebar, ChatSession } from '../components/AIChat/ChatSidebar';
import { ChatMessage } from '../components/AIChat/ChatMessage';
import { ChatInput, ChatAttachmentPayload } from '../components/AIChat/ChatInput';
import { WelcomeScreen } from '../components/AIChat/WelcomeScreen';
import { ModelSelectorDropdown } from '../components/AIChat/ModelSelectorDropdown';
import { ThinkingOrbDots } from '../components/AIChat/ThinkingOrbDots';
import { useOptionalFocus } from '../context/FocusContext';
import { ChevronRight, X, History as HistoryIcon, Trash2, Plus, ArrowDown, Maximize2, Minimize2 } from 'lucide-react';

// --- TYPES (Internal) ---
interface Message extends Omit<StoredChatMessage, 'pendingTasks'> {
    pendingTasks?: ParsedTask[];
}

export interface AIChatProps {
    isWidget?: boolean;
    onClose?: () => void;
    isExpanded?: boolean;
    onToggleExpand?: () => void;
    panelWidth?: number;
}

export const AIChat: React.FC<AIChatProps> = ({
    isWidget = false,
    onClose,
    isExpanded = false,
    onToggleExpand,
    panelWidth,
}) => {
    const navigate = useNavigate();
    const {
        settings,
        updateSettings,
        subjects,
        addTasksBatch,
        askConfirm,
        startDate,
        currentDay,
        totalDays,
        userName,
        user,
        level,
        xp,
        streakStats,
        showToast,
        userId,
    } = useStore();
    const authCtx = useOptionalAuth();
    const db = authCtx?.db ?? null;
    const focusCtx = useOptionalFocus();
    const botSeed = userName || user?.displayName || user?.email?.split('@')[0] || 'Parsashz';
    const currentStreak = streakStats?.currentStreak ?? 0;
    const isFocusRunning = focusCtx?.status === 'running';

    // --- STATE ---
    const [sessions, setSessions] = useState<ChatSession[]>([]);
    const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
    const [isSidebarOpen, setIsSidebarOpen] = useState(false);
    const [isHistoryCollapsed, setIsHistoryCollapsed] = useState(false);
    const [isScrolledUp, setIsScrolledUp] = useState(false);

    // UI State
    const [input, setInput] = useState('');
    const [isTyping, setIsTyping] = useState(false);
    const [isAwaitingFirstDelta, setIsAwaitingFirstDelta] = useState(false);
    const selectedModel = normalizeGeminiModelId(settings.geminiModel);
    const selectedThinkingLevel = normalizeThinkingLevelForModel(selectedModel, settings.geminiThinkingLevel);

    const [reviewTasks, setReviewTasks] = useState<ParsedTask[] | null>(null);

    // References
    const messagesContainerRef = useRef<HTMLDivElement>(null);
    const messagesEndRef = useRef<HTMLDivElement>(null);
    const abortControllerRef = useRef<AbortController | null>(null);
    const cloudUnsubRef = useRef<(() => void) | null>(null);
    const isScrolledUpRef = useRef(false);
    isScrolledUpRef.current = isScrolledUp;
    const latestSessionsRef = useRef<ChatSession[]>(sessions);
    latestSessionsRef.current = sessions;
    const latestUserIdRef = useRef(userId);
    latestUserIdRef.current = userId;
    const activeSessionIdRef = useRef<string | null>(activeSessionId);
    activeSessionIdRef.current = activeSessionId;
    const isTypingRef = useRef(isTyping);
    isTypingRef.current = isTyping;
    const persistDirtyRef = useRef(false);

    // Derived State
    const activeSession = sessions.find((s) => s.id === activeSessionId);
    const messages = activeSession?.messages || [];
    const messagesRef = useRef<Message[]>(messages);
    messagesRef.current = messages;

    const createDraftSession = useCallback((): ChatSession => {
        const now = Date.now();
        return {
            id: crypto.randomUUID(),
            title: 'چت جدید',
            messages: [],
            timestamp: now,
            createdAt: now,
            updatedAt: now,
            version: 1,
            messageCount: 0,
        };
    }, []);

    // Register synchronous session teardown handler to wipe chat sessions, detach Firestore listener, and abort streams on logout/switch
    useEffect(() => {
        return registerSessionTeardown(() => {
            abortControllerRef.current?.abort();
            cloudUnsubRef.current?.();
            cloudUnsubRef.current = null;
            persistDirtyRef.current = false;
            latestSessionsRef.current = [];
            setSessions([]);
            setActiveSessionId(null);
            setIsTyping(false);
        });
    }, []);

    // Abort any active stream, detach listener, and flush pending local persistence on unmount (never during teardown)
    useEffect(() => {
        return () => {
            abortControllerRef.current?.abort();
            cloudUnsubRef.current?.();
            cloudUnsubRef.current = null;
            if (
                !isSessionTeardownInProgress() &&
                persistDirtyRef.current &&
                latestSessionsRef.current.length > 0 &&
                latestUserIdRef.current !== undefined
            ) {
                saveLocalChats(latestUserIdRef.current || 'parsaplan_local_user', latestSessionsRef.current).catch(
                    () => {}
                );
                persistDirtyRef.current = false;
            }
        };
    }, []);

    // --- INITIALIZATION & REAL-TIME CROSS-DEVICE CLOUD SYNC ---
    useEffect(() => {
        if (userId === undefined) return;
        let cancelled = false;
        const loadEpoch = getSessionEpoch();
        const safeUid = userId || 'parsaplan_local_user';

        const isStale = () =>
            cancelled ||
            isSessionTeardownInProgress() ||
            getSessionEpoch() !== loadEpoch ||
            latestUserIdRef.current !== userId;

        // Immediately clear previous account's messages and detach previous cloud listener
        cloudUnsubRef.current?.();
        cloudUnsubRef.current = null;
        persistDirtyRef.current = false;
        latestSessionsRef.current = [];
        setSessions([]);
        setActiveSessionId(null);

        const loadSessions = async () => {
            try {
                const synced = await hydrateAndSyncChats(db, safeUid, user);
                if (isStale()) return;

                if (synced.length > 0) {
                    latestSessionsRef.current = synced;
                    setSessions(synced);
                    setActiveSessionId(synced[0].id);
                } else {
                    const draft = createDraftSession();
                    latestSessionsRef.current = [draft];
                    setSessions([draft]);
                    setActiveSessionId(draft.id);
                }

                // Subscribe to live Firestore chat changes for cross-device real-time sync
                if (isCloudSyncAllowed(db, safeUid, user) && db) {
                    cloudUnsubRef.current = subscribeToCloudChats(
                        db,
                        safeUid,
                        async (remoteSessions, remoteRemovedIds) => {
                            if (isStale() || isTypingRef.current) return;
                            const [pendingQueue, tombstones] = await Promise.all([
                                syncEngine.getQueue(safeUid),
                                syncEngine.getTombstones(safeUid),
                            ]);
                            if (isStale() || isTypingRef.current) return;

                            const merged = mergeChatSessions(
                                latestSessionsRef.current,
                                remoteSessions,
                                pendingQueue,
                                tombstones,
                                { authoritativeCloud: true, remoteRemovedIds }
                            );

                            const nextList = merged.length > 0 ? merged : [createDraftSession()];
                            if (JSON.stringify(latestSessionsRef.current) !== JSON.stringify(nextList)) {
                                latestSessionsRef.current = nextList;
                                setSessions(nextList);
                                const currentActive = activeSessionIdRef.current;
                                if (!currentActive || !nextList.some((s) => s.id === currentActive)) {
                                    setActiveSessionId(nextList[0].id);
                                }
                                void saveLocalChats(safeUid, nextList);
                            }
                        }
                    );
                }
            } catch (e) {
                if (isStale()) return;
                console.error('Failed to load sessions', e);
                const draft = createDraftSession();
                latestSessionsRef.current = [draft];
                setSessions([draft]);
                setActiveSessionId(draft.id);
            }
        };

        void loadSessions();
        return () => {
            cancelled = true;
            cloudUnsubRef.current?.();
            cloudUnsubRef.current = null;
        };
    }, [userId, db, user, createDraftSession]);

    // --- LOCAL PERSISTENCE (debounced & paused during live token streaming to avoid 60Hz IndexedDB structured-clones) ---
    useEffect(() => {
        if (isSessionTeardownInProgress() || sessions.length === 0 || userId === undefined) return;
        persistDirtyRef.current = true;
        if (isTyping) return;

        const targetUid = userId || 'parsaplan_local_user';
        const timer = window.setTimeout(() => {
            if (isSessionTeardownInProgress() || latestUserIdRef.current !== userId) return;
            persistDirtyRef.current = false;
            saveLocalChats(targetUid, sessions).catch((e) => console.error('Failed saving sessions', e));
        }, 400);
        return () => window.clearTimeout(timer);
    }, [sessions, userId, isTyping]);

    const scrollToBottom = (behavior: ScrollBehavior = 'smooth') => {
        if (isScrolledUpRef.current) {
            isScrolledUpRef.current = false;
            setIsScrolledUp(false);
        }
        messagesEndRef.current?.scrollIntoView({ behavior });
    };

    const handleMessagesScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
        const el = e.currentTarget;
        const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
        const nextScrolledUp = distFromBottom > 96;
        if (nextScrolledUp !== isScrolledUpRef.current) {
            isScrolledUpRef.current = nextScrolledUp;
            setIsScrolledUp(nextScrolledUp);
        }
    }, []);

    useEffect(() => {
        if (!isScrolledUp) {
            messagesEndRef.current?.scrollIntoView({ behavior: isTyping ? 'auto' : 'smooth' });
        }
    }, [messages, isTyping, isAwaitingFirstDelta, isScrolledUp]);

    // --- ACTIONS ---
    const createNewChat = () => {
        const newSession = createDraftSession();
        const nextList = [newSession, ...latestSessionsRef.current];
        latestSessionsRef.current = nextList;
        activeSessionIdRef.current = newSession.id;
        setSessions(nextList);
        setActiveSessionId(newSession.id);
        if (window.innerWidth < 768) setIsSidebarOpen(false);
    };

    const deleteSession = (id: string, e?: React.MouseEvent) => {
        e?.stopPropagation();
        askConfirm(
            'حذف گفتگو',
            'آیا این گفتگو برای همیشه حذف شود؟',
            () => {
                const targetUid = userId || 'parsaplan_local_user';
                const filtered = latestSessionsRef.current.filter((s) => s.id !== id);
                let nextList = filtered;
                let nextActive = activeSessionIdRef.current;

                if (filtered.length === 0) {
                    const fresh = createDraftSession();
                    nextList = [fresh];
                    nextActive = fresh.id;
                } else if (activeSessionIdRef.current === id) {
                    nextActive = filtered[0].id;
                }

                latestSessionsRef.current = nextList;
                setSessions(nextList);
                setActiveSessionId(nextActive);
                void saveLocalChats(targetUid, nextList);
                void persistChatDelete(db, targetUid, user, id);
            },
            'danger'
        );
    };

    const renameSession = (id: string, newTitle: string) => {
        const trimmed = newTitle.trim();
        if (!trimmed) return;
        const targetUid = userId || 'parsaplan_local_user';
        let updatedTarget: ChatSession | null = null;
        const nextList = latestSessionsRef.current.map((s) => {
            if (s.id === id) {
                const stamped = stampChatMutation({ ...s, title: trimmed });
                updatedTarget = stamped;
                return stamped;
            }
            return s;
        });
        latestSessionsRef.current = nextList;
        setSessions(nextList);
        if (updatedTarget) {
            void saveLocalChats(targetUid, nextList);
            void persistChatUpsert(db, targetUid, user, updatedTarget);
        }
    };

    const updateActiveSessionMessages = (
        newMessages: StoredChatMessage[],
        options: { syncCloud?: boolean } = { syncCloud: true }
    ) => {
        const targetSessionId = activeSessionIdRef.current;
        if (!targetSessionId) return;
        const targetUid = userId || 'parsaplan_local_user';
        const shouldSyncCloud = options.syncCloud !== false;
        let committedSession: ChatSession | null = null;

        const nextList = latestSessionsRef.current.map((s) => {
            if (s.id === targetSessionId) {
                let title = s.title;
                if (s.title === 'چت جدید' && newMessages.length > 0) {
                    const firstUserMsg = newMessages.find((m) => m.sender === 'user');
                    if (firstUserMsg) {
                        title = firstUserMsg.text.slice(0, 25) + (firstUserMsg.text.length > 25 ? '...' : '');
                    }
                }
                if (shouldSyncCloud) {
                    const stamped = stampChatMutation({ ...s, messages: newMessages, title });
                    committedSession = stamped;
                    return stamped;
                }
                return { ...s, messages: newMessages, title, timestamp: Date.now() };
            }
            return s;
        });

        latestSessionsRef.current = nextList;
        setSessions(nextList);

        if (shouldSyncCloud && committedSession) {
            void saveLocalChats(targetUid, nextList);
            void persistChatUpsert(db, targetUid, user, committedSession);
        }
    };

    const mapParsedTasksToSubjectTasks = (parsed: ParsedTask[]): SubjectTask[] => {
        return parsed.map((p) => {
            const dateStr = p.date || toIsoString(new Date()).split('T')[0];
            const targetSubject = subjects.find(
                (s) => s.name.trim().toLowerCase() === (p.subject || '').trim().toLowerCase()
            );

            let calculatedDay = currentDay;
            if (startDate) {
                const diff = getDiffDays(startDate, dateStr);
                if (diff >= 0 && diff < totalDays) {
                    calculatedDay = diff + 1;
                }
            }

            return {
                id: p.id || crypto.randomUUID(),
                dayId: calculatedDay,
                day: calculatedDay,
                subject: targetSubject ? targetSubject.name : p.subject || 'عمومی',
                title: p.title || p.topic || 'تسک هوشمند',
                topic: p.topic || '',
                studyType: (p.studyType as StudyType) || 'study',
                details: p.details || (p.testRange ? `تست ${p.testRange}` : 'برنامه هوشمند'),
                testRange: p.testRange,
                tags: p.tags && p.tags.length > 0 ? p.tags : ['هوش مصنوعی'],
                isCompleted: false,
                date: dateStr,
                startTime: p.startTime || '10:00',
                durationMinutes: p.durationMinutes || 60,
                priority: (p.priority as TaskPriority) || 'medium',
                source: 'ai_coach',
            };
        });
    };

    const handleSend = async (overrideText?: string, attachments?: ChatAttachmentPayload[]) => {
        const textToSend = overrideText !== undefined ? overrideText : input;
        if (!textToSend.trim() && (!attachments || attachments.length === 0)) return;

        const displayAttachments: { type: 'image' | 'video' | 'file'; url?: string; name: string }[] =
            attachments && attachments.length > 0
                ? attachments.map((att) => ({
                      type: att.kind === 'image' ? 'image' : 'file',
                      url: att.kind === 'image' && att.sizeBytes <= 1_500_000 ? att.previewUrl : undefined,
                      name: att.name,
                  }))
                : [];

        const userMsg: Message = {
            id: Date.now().toString(),
            text: textToSend || 'تحلیل فایل پیوست‌شده',
            sender: 'user',
            timestamp: new Date(),
            attachments: displayAttachments.length > 0 ? displayAttachments : undefined,
        };

        const updatedMsgs = [...messages, userMsg];
        updateActiveSessionMessages(updatedMsgs);
        if (overrideText === undefined) setInput('');
        setIsScrolledUp(false);
        setIsTyping(true);
        setIsAwaitingFirstDelta(true);

        const streamingMsgId = `ai_${Date.now()}`;
        let streamedText = '';

        try {
            abortControllerRef.current = new AbortController();

            const now = new Date();
            const todayIso = toIsoString(now);
            const shamsiDate = getFullShamsiDate(now);
            const calendarWindow = Array.from({ length: 14 }, (_, i) => {
                const d = addDays(now, i);
                return `${toIsoString(d)} (${getFullShamsiDate(d)})`;
            }).join(' | ');
            const subjectList = subjects.map((s) => s.name).slice(0, 30);
            const dailyTargetHours = Math.round(((settings?.dailyCapacityMinutes ?? 360) / 60) * 10) / 10;

            const history = messages
                .filter((m) => !m.isError && m.text.trim().length > 0)
                .slice(-12)
                .map((m) => ({
                    role: m.sender === 'user' ? ('user' as const) : ('model' as const),
                    text: m.text.slice(0, 4000),
                }));

            const serverAttachments = attachments?.map((att) => ({
                name: att.name,
                mimeType: att.mimeType,
                ...(att.base64Data ? { base64Data: att.base64Data } : {}),
                ...(att.textContent !== undefined ? { textContent: att.textContent } : {}),
            }));

            const text = await streamGeminiChat(
                {
                    intent: 'chat_coach',
                    message: textToSend,
                    history,
                    model: selectedModel,
                    thinkingLevel: selectedThinkingLevel,
                    attachments: serverAttachments,
                    context: {
                        userName: userName || 'دوست من',
                        todayIso,
                        shamsiDate,
                        calendarWindow,
                        subjects: subjectList,
                        dailyTargetHours,
                    },
                },
                {
                    signal: abortControllerRef.current.signal,
                    onDelta: (accumulated) => {
                        streamedText = accumulated;
                        const previewText = accumulated.replace(/```json[\s\S]*$/g, '').trim();
                        if (!previewText) return;
                        setIsAwaitingFirstDelta(false);
                        const liveMsg: Message = {
                            id: streamingMsgId,
                            text: previewText,
                            sender: 'ai',
                            timestamp: new Date(),
                        };
                        updateActiveSessionMessages([...updatedMsgs, liveMsg], { syncCloud: false });
                    },
                }
            );

            const finalRawText = text || streamedText;

            let parsedTasks: ParsedTask[] | undefined;

            const jsonMatch = finalRawText.match(/```json([\s\S]*?)```/);
            if (jsonMatch && jsonMatch[1]) {
                try {
                    const rawJson: unknown = JSON.parse(jsonMatch[1].trim());
                    const validated = aiTaskActionSchema.safeParse(rawJson);
                    if (validated.success) {
                        const actionBlock = validated.data.action;
                        const actionType = actionBlock?.type ?? validated.data.type;
                        const rawTasks = actionBlock?.tasks ?? validated.data.tasks;
                        if ((actionType === 'preview_tasks' || actionType === 'auto_add_tasks') && rawTasks) {
                            parsedTasks = rawTasks.map((t) => ({
                                id: t.id || crypto.randomUUID(),
                                title: t.title || t.topic || 'تسک هوشمند',
                                subject: t.subject,
                                topic: t.topic || t.title || '',
                                details: t.details,
                                testRange: t.testRange,
                                tags: t.tags,
                                date: t.date || toIsoString(new Date()),
                                startTime: t.startTime,
                                durationMinutes: t.durationMinutes,
                                priority: t.priority,
                                studyType: t.studyType,
                                subTasks: t.subTasks?.map((st) => ({
                                    subject: st.subject || t.subject || 'عمومی',
                                    topic: st.topic || '',
                                })),
                            }));
                        }
                    }
                } catch (e) {
                    console.error('JSON Error', e);
                }
            }

            // User Agency: Inline interactive preview in ChatMessage lets user inspect tags/times/ranges and approve with 1 click
            const cleanText = finalRawText.replace(/```json[\s\S]*?```/g, '').trim();

            const aiMsg: Message = {
                id: streamingMsgId,
                text: cleanText || 'برنامه پیشنهادی آماده بررسی و تایید شماست:',
                sender: 'ai',
                timestamp: new Date(),
                pendingTasks: parsedTasks,
                tasksApplied: false,
            };

            updateActiveSessionMessages([...updatedMsgs, aiMsg]);
            setIsAwaitingFirstDelta(false);
            setIsTyping(false);
        } catch (error: unknown) {
            if (error instanceof Error && error.name === 'AbortError') {
                const partialText = streamedText.replace(/```json[\s\S]*$/g, '').trim();
                if (partialText) {
                    const partialAiMsg: Message = {
                        id: streamingMsgId,
                        text: partialText,
                        sender: 'ai',
                        timestamp: new Date(),
                    };
                    updateActiveSessionMessages([...updatedMsgs, partialAiMsg]);
                }
                setIsAwaitingFirstDelta(false);
                setIsTyping(false);
                return;
            }
            console.error('AI Error:', error);
            const errorMsg: Message = {
                id: Date.now().toString(),
                text: getErrorMessage(
                    error,
                    'متاسفانه در پردازش درخواست خطایی رخ داد. لطفاً اتصال اینترنت را بررسی فرمایید.'
                ),
                sender: 'ai',
                timestamp: new Date(),
                isError: true,
                retryText: textToSend,
            };
            updateActiveSessionMessages([...updatedMsgs, errorMsg]);
            setIsAwaitingFirstDelta(false);
            setIsTyping(false);
        }
    };

    const handleStop = () => {
        if (abortControllerRef.current) {
            abortControllerRef.current.abort();
        }
        setIsAwaitingFirstDelta(false);
        setIsTyping(false);
    };

    const handleClearSession = () => {
        if (!activeSessionId) return;
        askConfirm(
            'پاک‌سازی گفتگو',
            'آیا تاریخچه گفتگوهای این چت پاک شود؟',
            () => {
                updateActiveSessionMessages([]);
                showToast('تاریخچه این گفتگو پاک شد', 'info');
            },
            'danger'
        );
    };

    const handleAutoAddMessageTasks = (list: ParsedTask[], messageId: string) => {
        if (!list || list.length === 0) return;
        addTasksBatch(mapParsedTasksToSubjectTasks(list), 'دستیار هوشمند AI');
        const nextMsgs = messages.map((m) => (m.id === messageId ? { ...m, tasksApplied: true } : m));
        const confirmMsg: Message = {
            id: Date.now().toString(),
            text: `${list.length} تسک با موفقیت به داشبورد و تایم‌لاین اضافه شد.`,
            sender: 'ai',
            timestamp: new Date(),
        };
        updateActiveSessionMessages([...nextMsgs, confirmMsg]);
    };

    // Stable callbacks for React.memo(ChatMessage) so historical messages skip re-rendering during token streaming
    const handleSendRef = useRef(handleSend);
    handleSendRef.current = handleSend;
    const handleAutoAddRef = useRef(handleAutoAddMessageTasks);
    handleAutoAddRef.current = handleAutoAddMessageTasks;

    const handleRetryMessage = useCallback((retryTxt: string) => {
        void handleSendRef.current(retryTxt);
    }, []);

    const handleRegenerateMessage = useCallback((messageId: string) => {
        const list = messagesRef.current;
        const msgIdx = list.findIndex((m) => m.id === messageId);
        if (msgIdx < 0) return;
        let promptText = list[msgIdx].text;
        for (let i = msgIdx - 1; i >= 0; i -= 1) {
            if (list[i].sender === 'user') {
                promptText = list[i].text;
                break;
            }
        }
        void handleSendRef.current(promptText);
    }, []);

    const handleAutoAddMessageTasksStable = useCallback((list: ParsedTask[], messageId: string) => {
        handleAutoAddRef.current(list, messageId);
    }, []);

    const handleConfirmTasks = () => {
        if (reviewTasks && reviewTasks.length > 0) {
            addTasksBatch(mapParsedTasksToSubjectTasks(reviewTasks), 'دستیار هوشمند AI');
            const successMsg: Message = {
                id: Date.now().toString(),
                text: `${reviewTasks.length} تسک با موفقیت به برنامه و تایم‌لاین اضافه شد.`,
                sender: 'ai',
                timestamp: new Date(),
            };
            updateActiveSessionMessages([...messages, successMsg]);
            setReviewTasks(null);
        }
    };

    return (
        <div
            className={`flex flex-col bg-[var(--surface-canvas)] text-on-surface overflow-hidden relative font-sans ${
                isWidget
                    ? 'h-full'
                    : 'h-[calc(100dvh-132px-env(safe-area-inset-top)-env(safe-area-inset-bottom))] md:h-[calc(100dvh-64px)]'
            }`}
        >
            {/* Chat Conversation Area */}
            <section
                aria-label="ناحیه گفتگو"
                data-chat-surface
                className="flex-1 flex flex-col h-full relative w-full transition-colors duration-200 z-10 min-w-0 min-h-0"
            >
                {/* Clean Non-Overlapping 3-Zone Header: [Recent Chats + New Chat] --- [Model Selector] --- [Clear / Resize / Close] */}
                <header
                    className={`px-2.5 sm:px-3 py-2 bg-[var(--surface-elevated)]/98 border-b border-[var(--border-subtle)] grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1.5 shrink-0 z-40 relative ${
                        isWidget ? 'pt-safe' : ''
                    }`}
                >
                    {/* Start Zone: Single Toggle Recent Chats + New Chat */}
                    <div className="flex items-center justify-start gap-1 min-w-[68px] shrink-0">
                        <button
                            type="button"
                            onClick={() => setIsSidebarOpen((prev) => !prev)}
                            aria-expanded={isSidebarOpen}
                            className={`w-9 h-9 sm:w-8 sm:h-8 flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
                                isSidebarOpen
                                    ? 'bg-primary/14 text-primary'
                                    : 'text-[var(--text-secondary)] hover:text-on-surface hover:bg-surface-container'
                            }`}
                            title={isSidebarOpen ? 'بستن چت‌های اخیر' : 'چت‌های اخیر'}
                            aria-label={isSidebarOpen ? 'بستن چت‌های اخیر' : 'چت‌های اخیر'}
                        >
                            <HistoryIcon size={17} strokeWidth={1.85} />
                        </button>
                        <button
                            type="button"
                            onClick={createNewChat}
                            className="w-9 h-9 sm:w-8 sm:h-8 rounded-xl flex items-center justify-center text-[var(--text-secondary)] hover:text-primary hover:bg-surface-container transition-colors cursor-pointer"
                            title="چت جدید"
                            aria-label="گفتگوی جدید"
                        >
                            <Plus size={18} strokeWidth={2} />
                        </button>
                    </div>

                    {/* Center Zone: Compact Centered Model + Thinking Depth Selector */}
                    <div className="flex items-center justify-center min-w-0">
                        <ModelSelectorDropdown
                            selectedModel={selectedModel}
                            selectedThinkingLevel={selectedThinkingLevel}
                            compact={isWidget && (panelWidth ?? 380) < 480}
                            onSelect={(modelId, thinkingLevel) => {
                                updateSettings(
                                    thinkingLevel
                                        ? { geminiModel: modelId, geminiThinkingLevel: thinkingLevel }
                                        : { geminiModel: modelId }
                                );
                            }}
                        />
                    </div>

                    {/* End Zone: Clear Chat + Desktop Expand/Shrink + Close/Back */}
                    <div className="flex items-center justify-end gap-1 min-w-[68px] shrink-0">
                        {activeSession && activeSession.messages.length > 0 && (
                            <button
                                type="button"
                                onClick={handleClearSession}
                                className="w-9 h-9 sm:w-8 sm:h-8 rounded-xl flex items-center justify-center text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
                                title="پاک‌سازی این گفتگو"
                                aria-label="پاک‌سازی این گفتگو"
                            >
                                <Trash2 size={16.5} strokeWidth={1.85} />
                            </button>
                        )}

                        {isWidget && onToggleExpand && (
                            <button
                                type="button"
                                onClick={onToggleExpand}
                                aria-pressed={isExpanded}
                                title={isExpanded ? 'کوچک کردن پنل چت' : 'بزرگ کردن پنل چت'}
                                aria-label={isExpanded ? 'کوچک کردن پنل چت' : 'بزرگ کردن پنل چت'}
                                className="hidden md:flex w-8 h-8 items-center justify-center hover:bg-surface-container rounded-xl transition text-[var(--text-secondary)] hover:text-on-surface cursor-pointer"
                            >
                                {isExpanded ? (
                                    <Minimize2 size={15.5} strokeWidth={1.9} />
                                ) : (
                                    <Maximize2 size={15.5} strokeWidth={1.9} />
                                )}
                            </button>
                        )}

                        {isWidget ? (
                            <button
                                type="button"
                                onClick={onClose}
                                aria-label="بستن دستیار هوشمند"
                                className="w-9 h-9 sm:w-8 sm:h-8 flex items-center justify-center hover:bg-surface-container rounded-xl transition text-[var(--text-secondary)] hover:text-on-surface cursor-pointer"
                            >
                                <X size={18} strokeWidth={1.9} />
                            </button>
                        ) : (
                            <button
                                type="button"
                                onClick={() => navigate('/')}
                                aria-label="بازگشت به داشبورد"
                                className="w-9 h-9 sm:w-8 sm:h-8 flex items-center justify-center hover:bg-surface-container rounded-xl transition text-[var(--text-secondary)] hover:text-on-surface cursor-pointer"
                            >
                                <ChevronRight size={18} strokeWidth={1.9} />
                            </button>
                        )}
                    </div>
                </header>

                {/* Body Area Below Header (holds Recent Chats slide-over + messages + floating composer) */}
                <div className="relative flex-1 flex flex-col min-h-0 overflow-hidden">
                    <ChatSidebar
                        isOpen={isSidebarOpen}
                        onClose={() => setIsSidebarOpen(false)}
                        sessions={sessions}
                        activeSessionId={activeSessionId}
                        onSelectSession={setActiveSessionId}
                        onNewChat={createNewChat}
                        onRenameSession={renameSession}
                        onDeleteSession={deleteSession}
                        isHistoryCollapsed={isHistoryCollapsed}
                        setIsHistoryCollapsed={setIsHistoryCollapsed}
                    />

                    {/* Messages Canvas */}
                    <div
                        ref={messagesContainerRef}
                        onScroll={handleMessagesScroll}
                        className="flex-1 overflow-y-auto px-4 pt-4 pb-24 md:px-5 md:pt-5 md:pb-24 custom-scrollbar min-h-0 relative"
                    >
                        {messages.length === 0 ? (
                            <WelcomeScreen
                                onPromptSelect={(text) => handleSend(text)}
                                userName={userName || 'دوست من'}
                                botSeed={botSeed}
                                botConfig={settings?.blobatar}
                                level={level}
                                xp={xp}
                                streak={currentStreak}
                                isFocusRunning={isFocusRunning}
                            />
                        ) : (
                            <div className="max-w-3xl mx-auto space-y-5">
                                {messages.map((msg) => (
                                    <ChatMessage
                                        key={msg.id}
                                        message={msg}
                                        onRetry={handleRetryMessage}
                                        onRegenerate={handleRegenerateMessage}
                                        onReviewTasks={setReviewTasks}
                                        onAutoAddTasks={handleAutoAddMessageTasksStable}
                                        tasksApplied={msg.tasksApplied}
                                    />
                                ))}

                                {isTyping && isAwaitingFirstDelta && <ThinkingOrbDots />}
                                <div ref={messagesEndRef} className="h-2" />
                            </div>
                        )}
                    </div>

                    {/* Scroll-to-Bottom Floating Button when user scrolls up */}
                    {isScrolledUp && messages.length > 0 && (
                        <button
                            type="button"
                            onClick={() => scrollToBottom('smooth')}
                            aria-label="پرش به آخرین پیام"
                            title="پرش به آخرین پیام"
                            className="absolute bottom-[82px] md:bottom-[88px] left-1/2 -translate-x-1/2 z-30 w-10 h-10 rounded-full bg-[var(--surface-elevated)]/97 border border-[var(--border-strong)]/60 shadow-[0_8px_20px_-6px_rgba(0,0,0,0.28),inset_0_1px_0_rgba(255,255,255,0.22)] flex items-center justify-center text-on-surface hover:text-primary transition-transform active:scale-95 cursor-pointer animate-fade-in-up"
                        >
                            <ArrowDown size={17} strokeWidth={2.2} aria-hidden="true" />
                        </button>
                    )}

                    {/* Floating Bottom Composer Overlay (Transparent Gradient Veil + Floating Capsule) */}
                    <div
                        className={`pointer-events-none absolute inset-x-0 bottom-0 z-20 px-3 sm:px-5 pt-6 bg-gradient-to-t from-[var(--surface-canvas)] via-[var(--surface-canvas)]/90 to-transparent ${
                            isWidget ? 'pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]' : 'pb-3 md:pb-4'
                        }`}
                    >
                        <ChatInput
                            input={input}
                            setInput={setInput}
                            onAppendVoiceText={(chunk) =>
                                setInput((prev) => (prev.trimEnd() ? `${prev.trimEnd()} ${chunk}` : chunk))
                            }
                            isTyping={isTyping}
                            onSend={(files) => handleSend(undefined, files)}
                            onStop={handleStop}
                        />
                    </div>
                </div>
            </section>

            {/* Task Review Modal */}
            {reviewTasks && (
                <AITaskReviewWindow
                    tasks={reviewTasks}
                    currentDayId={currentDay}
                    onClose={() => setReviewTasks(null)}
                    onConfirm={handleConfirmTasks}
                    onUpdateTasks={setReviewTasks}
                />
            )}
        </div>
    );
};

export default AIChat;