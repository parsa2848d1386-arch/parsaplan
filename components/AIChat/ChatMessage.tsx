import React, { useState } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const SAFE_URL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

export function sanitizeMarkdownUrl(url: string): string {
    const trimmed = (url || '').trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('/') || trimmed.startsWith('#')) return trimmed;
    try {
        const parsed = new URL(trimmed, 'https://parsaplan.local');
        if (SAFE_URL_PROTOCOLS.has(parsed.protocol)) {
            return trimmed;
        }
    } catch {
        return '';
    }
    return '';
}

const SAFE_DATA_IMAGE_REGEX = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;

export function sanitizeMediaUrl(url?: string): string {
    if (!url || typeof url !== 'string') return '';
    const trimmed = url.trim();
    if (trimmed.startsWith('blob:')) return trimmed;
    if (SAFE_DATA_IMAGE_REGEX.test(trimmed)) return trimmed;
    return '';
}

type MarkdownCodeProps = React.ComponentPropsWithoutRef<'code'> &
    ExtraProps & {
        inline?: boolean;
    };
import { Copy, Volume2, RotateCcw, Check, ListChecks, FileText, Image as ImageIcon, PlayCircle, ChevronDown, Eye, Clock, Tag } from 'lucide-react';
import { ParsedTask } from '../AITaskReviewWindow';
import type { BlobatarConfig } from '../../types';
import { formatToPersianDigits } from '../../utils';
import { ANTICIPATION_MESSAGE_VARIANTS } from '../../utils/motionPresets';

const REMARK_PLUGINS = [remarkGfm];

const MARKDOWN_COMPONENTS: Components = {
    h1: ({ node: _n, ...props }) => <h1 className="text-[16px] font-bold mb-1.5 mt-2.5 text-primary leading-snug" {...props} />,
    h2: ({ node: _n, ...props }) => <h2 className="text-[14.5px] font-bold mb-1 mt-2.5 text-on-surface leading-snug" {...props} />,
    h3: ({ node: _n, ...props }) => <h3 className="text-[13.5px] font-semibold mb-1 mt-2 text-on-surface leading-snug" {...props} />,
    p: ({ node: _n, ...props }) => <p className="text-[13.5px] leading-[1.78] text-on-surface" {...props} />,
    a: ({ node: _n, href, ...props }) => (
        <a
            href={href ? sanitizeMarkdownUrl(href) || undefined : undefined}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline hover:opacity-80"
            {...props}
        />
    ),
    ul: ({ node: _n, ...props }) => <ul className="list-disc list-outside ms-4 space-y-1 mb-1.5 text-[13.5px] leading-[1.75]" {...props} />,
    ol: ({ node: _n, ...props }) => <ol className="list-decimal list-outside ms-4 space-y-1 mb-1.5 text-[13.5px] leading-[1.75]" {...props} />,
    blockquote: ({ node: _n, ...props }) => (
        <blockquote
            className="border-s-2 border-primary/50 ps-3 py-1.5 my-2 bg-surface-container-low/70 rounded-e-xl not-italic text-[13px] text-[var(--text-secondary)]"
            {...props}
        />
    ),
    code: ({ node: _n, inline, className: _cls, children, ...props }: MarkdownCodeProps) => {
        return !inline ? (
            <div className="relative my-2">
                <pre
                    tabIndex={0}
                    role="region"
                    aria-label="بلوک کد"
                    dir="ltr"
                    className="bg-[#19191b] text-[#f4f4f5] p-3 rounded-xl overflow-x-auto text-[12px] font-mono text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 border border-white/10"
                >
                    <code>{children}</code>
                </pre>
            </div>
        ) : (
            <code
                className="bg-surface-container text-primary px-1.5 py-0.5 rounded-md font-mono text-[11.5px] font-semibold"
                {...props}
            >
                {children}
            </code>
        );
    },
};

export interface MessageProps {
    message: {
        id: string;
        text: string;
        sender: 'user' | 'ai';
        timestamp: Date | string;
        isError?: boolean;
        retryText?: string;
        pendingTasks?: ParsedTask[];
        attachments?: { type: 'image' | 'video' | 'file'; url?: string; name: string }[];
    };
    onRetry?: (text: string) => void;
    onRegenerate?: (messageId: string) => void;
    onReviewTasks?: (tasks: ParsedTask[]) => void;
    onAutoAddTasks?: (tasks: ParsedTask[], messageId: string) => void;
    tasksApplied?: boolean;
    botSeed?: string;
    botConfig?: BlobatarConfig;
    userLevel?: number;
}

export const ChatMessage: React.FC<MessageProps> = React.memo(({
    message,
    onRetry,
    onRegenerate,
    onReviewTasks,
    onAutoAddTasks,
    tasksApplied,
}) => {
    const isUser = message.sender === 'user';
    const prefersReducedMotion = useReducedMotion();
    const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
    const copyTimerRef = React.useRef<number | null>(null);
    const [speaking, setSpeaking] = useState(false);
    const speakingRef = React.useRef(false);
    speakingRef.current = speaking;
    const [showTasks, setShowTasks] = useState(true);
    const copied = copyState === 'copied';

    React.useEffect(() => {
        return () => {
            if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
            if (speakingRef.current && typeof window !== 'undefined' && 'speechSynthesis' in window) {
                window.speechSynthesis.cancel();
            }
        };
    }, []);

    const handleCopy = async () => {
        if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
        try {
            if (!navigator.clipboard?.writeText) {
                throw new Error('Clipboard unavailable');
            }
            await navigator.clipboard.writeText(message.text);
            setCopyState('copied');
        } catch {
            setCopyState('failed');
        }
        copyTimerRef.current = window.setTimeout(() => setCopyState('idle'), 2000);
    };

    const handleSpeak = () => {
        if (speaking) {
            window.speechSynthesis.cancel();
            setSpeaking(false);
            return;
        }

        const utterance = new SpeechSynthesisUtterance(message.text);
        utterance.lang = 'fa-IR';
        utterance.rate = 1.0;
        utterance.onend = () => setSpeaking(false);
        setSpeaking(true);
        window.speechSynthesis.speak(utterance);
    };

    return (
        <motion.div
            variants={isUser ? ANTICIPATION_MESSAGE_VARIANTS : undefined}
            initial={isUser && !prefersReducedMotion ? 'hidden' : false}
            animate={isUser ? 'visible' : undefined}
            className={`flex flex-col space-y-1.5 ${isUser ? 'items-start' : 'items-stretch'} group`}
        >
            <div
                className={`flex flex-col min-w-0 ${
                    isUser
                        ? 'max-w-[84%] md:max-w-[74%] items-start'
                        : 'w-full items-start'
                }`}
            >
                <div
                    className={`relative ${
                        message.isError
                            ? 'w-full max-w-[94%] md:max-w-[84%] px-3.5 py-2.5 md:px-4 md:py-3 rounded-2xl bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/50 text-[13px] leading-[1.7]'
                            : isUser
                              ? 'px-3.5 py-2 rounded-[18px] rounded-tr-[6px] bg-primary text-on-primary shadow-xs text-[13px] leading-[1.68]'
                              : 'w-full py-0.5 text-on-surface text-[13.5px] leading-[1.82] animate-ai-reveal-top'
                    }`}
                >
                        {/* Attachments */}
                        {message.attachments && message.attachments.length > 0 && (
                            <div className="flex flex-wrap gap-2 mb-2.5">
                                {message.attachments.map((file, idx) => {
                                    const safeMedia = sanitizeMediaUrl(file.url);
                                    return (
                                        <div key={idx} className="relative overflow-hidden rounded-xl border border-[var(--border-subtle)]">
                                            {file.type === 'image' && safeMedia ? (
                                                <img
                                                    src={safeMedia}
                                                    alt={file.name}
                                                    loading="lazy"
                                                    decoding="async"
                                                    className="max-w-[180px] max-h-[140px] object-cover"
                                                />
                                            ) : file.type === 'video' && safeMedia ? (
                                                <div className="relative max-w-[180px]">
                                                    <video src={safeMedia} className="max-w-full max-h-[140px] object-cover bg-black" />
                                                    <div className="absolute inset-0 flex items-center justify-center bg-black/30">
                                                        <PlayCircle className="text-white" />
                                                    </div>
                                                </div>
                                            ) : (
                                                <div className="flex items-center gap-2 p-2 bg-surface-container-low text-on-surface min-w-[130px]">
                                                    {file.type === 'image' ? <ImageIcon size={15} /> : <FileText size={15} />}
                                                    <span className="text-xs truncate max-w-[120px]" title={file.name}>
                                                        {file.name}
                                                    </span>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        )}

                        {/* Markdown Content */}
                        {!isUser ? (
                            <div dir="rtl" className="max-w-none break-words text-start space-y-1.5">
                                <ReactMarkdown
                                    remarkPlugins={REMARK_PLUGINS}
                                    urlTransform={sanitizeMarkdownUrl}
                                    components={MARKDOWN_COMPONENTS}
                                >
                                    {message.text}
                                </ReactMarkdown>
                            </div>
                        ) : (
                            <div className="whitespace-pre-wrap text-[13px] leading-[1.68]">{message.text}</div>
                        )}

                        {/* Error Retry */}
                        {message.isError && onRetry && (
                            <button
                                type="button"
                                onClick={() => onRetry(message.retryText || message.text)}
                                className="min-h-[36px] flex items-center gap-1.5 mt-2.5 text-xs font-bold bg-[var(--surface-elevated)] text-rose-600 dark:text-rose-300 border border-rose-200 dark:border-rose-800 px-3 py-1.5 rounded-xl hover:opacity-90 transition cursor-pointer w-fit"
                            >
                                <RotateCcw size={14} />
                                تلاش مجدد
                            </button>
                        )}
                    </div>

                    {/* External Timestamp + Subtle Actions */}
                    {isUser ? (
                        <div className="flex items-center gap-2 mt-1 px-1 select-none">
                            <time className="text-[10px] leading-none font-mono tabular-nums text-[var(--text-tertiary)]">
                                {new Date(message.timestamp).toLocaleTimeString('fa-IR', {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                })}
                            </time>
                            <div className={`flex items-center gap-1 transition-opacity duration-200 ${copyState !== 'idle' ? 'opacity-100' : 'opacity-80 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100'}`}>
                                <button
                                    type="button"
                                    onClick={handleCopy}
                                    data-copied={copied ? '' : undefined}
                                    data-failed={copyState === 'failed' ? '' : undefined}
                                    className="w-7 h-7 flex items-center justify-center text-[var(--text-tertiary)] hover:text-primary hover:bg-surface-container rounded-lg transition cursor-pointer"
                                    title="کپی پیام"
                                    aria-label="کپی پیام"
                                >
                                    {copied ? <Check size={12.5} className="text-emerald-500" aria-hidden="true" /> : <Copy size={12.5} aria-hidden="true" />}
                                </button>
                                <span
                                    role="status"
                                    className={`text-[10.5px] font-semibold px-1.5 py-0.5 rounded-md transition-opacity duration-150 ${
                                        copyState === 'copied'
                                            ? 'opacity-100 text-emerald-600 dark:text-emerald-400 bg-emerald-500/10'
                                            : copyState === 'failed'
                                              ? 'opacity-100 text-rose-600 dark:text-rose-400 bg-rose-500/10'
                                              : 'opacity-0 pointer-events-none hidden'
                                    }`}
                                >
                                    {copyState === 'copied' ? 'کپی شد' : copyState === 'failed' ? 'کپی ناموفق بود' : ''}
                                </span>
                            </div>
                        </div>
                    ) : (
                        <div className="flex items-center flex-wrap gap-1.5 mt-1.5 px-0.5 select-none">
                            <time className="text-[10.5px] leading-none font-mono tabular-nums text-[var(--text-tertiary)] me-1">
                                {new Date(message.timestamp).toLocaleTimeString('fa-IR', {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                })}
                            </time>
                            {!message.isError && (
                                <div className={`flex items-center gap-1 transition-opacity duration-200 ${copyState !== 'idle' ? 'opacity-100' : 'opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100'}`}>
                                    <button
                                        type="button"
                                        onClick={handleCopy}
                                        data-copied={copied ? '' : undefined}
                                        data-failed={copyState === 'failed' ? '' : undefined}
                                        className="w-8 h-8 flex items-center justify-center text-[var(--text-secondary)] hover:text-primary hover:bg-surface-container rounded-lg transition cursor-pointer"
                                        title="کپی پیام"
                                        aria-label="کپی پیام"
                                    >
                                        {copied ? <Check size={13.5} className="text-emerald-500" aria-hidden="true" /> : <Copy size={13.5} aria-hidden="true" />}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleSpeak}
                                        aria-pressed={speaking}
                                        className={`w-8 h-8 flex items-center justify-center rounded-lg transition cursor-pointer ${
                                            speaking
                                                ? 'text-primary bg-primary/10'
                                                : 'text-[var(--text-secondary)] hover:text-primary hover:bg-surface-container'
                                        }`}
                                        title="خواندن صوتی"
                                        aria-label="خواندن صوتی"
                                    >
                                        <Volume2 size={13.5} aria-hidden="true" />
                                    </button>
                                    {onRegenerate && (
                                        <button
                                            type="button"
                                            onClick={() => onRegenerate(message.id)}
                                            className="w-8 h-8 flex items-center justify-center text-[var(--text-secondary)] hover:text-primary hover:bg-surface-container rounded-lg transition cursor-pointer"
                                            title="بازتولید پاسخ"
                                            aria-label="بازتولید پاسخ"
                                        >
                                            <RotateCcw size={13.5} aria-hidden="true" />
                                        </button>
                                    )}
                                    <span
                                        role="status"
                                        className={`text-[10.5px] font-semibold px-1.5 py-0.5 rounded-md transition-opacity duration-150 ${
                                            copyState === 'copied'
                                                ? 'opacity-100 text-emerald-600 dark:text-emerald-400 bg-emerald-500/10'
                                                : copyState === 'failed'
                                                  ? 'opacity-100 text-rose-600 dark:text-rose-400 bg-rose-500/10'
                                                  : 'opacity-0 pointer-events-none hidden'
                                        }`}
                                    >
                                        {copyState === 'copied' ? 'کپی شد' : copyState === 'failed' ? 'کپی ناموفق بود' : ''}
                                    </span>
                                </div>
                            )}
                        </div>
                    )}
            </div>

            {/* Pending Tasks Review Card — Opaque Semantic Card */}
            {!isUser && message.pendingTasks && message.pendingTasks.length > 0 && onReviewTasks && (
                <div className="w-full pt-1">
                    <div className="bg-[var(--surface-elevated)] border border-[var(--border-subtle)] rounded-[22px] shadow-xs overflow-hidden">
                        <button
                            type="button"
                            onClick={() => setShowTasks(!showTasks)}
                            aria-expanded={showTasks}
                            className="w-full bg-surface-container-low px-4 py-3 flex items-center justify-between cursor-pointer border-b border-[var(--border-subtle)] select-none text-start"
                        >
                            <div className="flex items-center gap-2.5">
                                <div className="w-9 h-9 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                                    <ListChecks size={18} strokeWidth={2.2} />
                                </div>
                                <div className="flex flex-col text-start">
                                    <span className="text-xs sm:text-sm font-semibold text-on-surface">
                                        پیشنهاد {formatToPersianDigits(message.pendingTasks.length)} تسک جدید
                                    </span>
                                    <span className="text-[11px] text-[var(--text-secondary)] font-medium">
                                        {showTasks ? 'برای بستن ضربه بزنید' : 'برای مشاهده ضربه بزنید'}
                                    </span>
                                </div>
                            </div>
                            <ChevronDown
                                size={16}
                                className={`text-[var(--text-secondary)] transition-transform duration-200 ${showTasks ? 'rotate-180' : ''}`}
                            />
                        </button>

                        {showTasks && (
                            <div className="p-4">
                                <div className="space-y-2 mb-4 max-h-72 overflow-y-auto custom-scrollbar pe-0.5">
                                    {message.pendingTasks.map((task, i) => (
                                        <div
                                            key={task.id || i}
                                            className="flex flex-col gap-1.5 p-2.5 bg-surface-container-low rounded-xl border border-[var(--border-subtle)] text-xs"
                                        >
                                            <div className="flex items-start justify-between gap-2">
                                                <div className="flex items-start gap-2 min-w-0 flex-1">
                                                    <div className="w-1 self-stretch min-h-[28px] rounded-full bg-primary shrink-0" aria-hidden="true" />
                                                    <div className="min-w-0 flex-1 text-start">
                                                        <div className="font-semibold text-on-surface truncate">
                                                            {task.subject}
                                                            {task.topic ? ` — ${task.topic}` : ''}
                                                        </div>
                                                        <div className="text-[var(--text-secondary)] text-[11px] font-medium mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                                                            {task.startTime && (
                                                                <span className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400 font-bold" dir="ltr">
                                                                    <Clock size={10} />
                                                                    {task.startTime}
                                                                </span>
                                                            )}
                                                            {task.durationMinutes && (
                                                                <span>{formatToPersianDigits(task.durationMinutes)} دقیقه</span>
                                                            )}
                                                            {task.testRange && (
                                                                <span className="text-violet-600 dark:text-violet-300 font-bold">
                                                                    تست {task.testRange}
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>
                                                </div>
                                                <div
                                                    dir="rtl"
                                                    className="bg-primary/10 px-2 py-1 rounded-lg text-[10px] sm:text-[11px] text-primary font-bold shrink-0 tabular-nums"
                                                >
                                                    {new Date(task.date).toLocaleDateString('fa-IR-u-ca-persian', {
                                                        weekday: 'short',
                                                        month: 'short',
                                                        day: 'numeric',
                                                    })}
                                                </div>
                                            </div>
                                            {task.tags && task.tags.length > 0 && (
                                                <div className="flex flex-wrap items-center gap-1 ps-3">
                                                    {task.tags.map((tg) => (
                                                        <span
                                                            key={tg}
                                                            className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-primary/8 text-primary border border-primary/15 font-bold"
                                                        >
                                                            <Tag size={9} />
                                                            {tg}
                                                        </span>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                </div>

                                <div className="flex flex-col sm:flex-row gap-2">
                                    {onAutoAddTasks && !tasksApplied && (
                                        <button
                                            type="button"
                                            onClick={() => onAutoAddTasks(message.pendingTasks!, message.id)}
                                            className="min-h-[44px] flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-xs"
                                        >
                                            <Check size={15} strokeWidth={2} />
                                            افزودن همه به برنامه
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => onReviewTasks(message.pendingTasks!)}
                                        className={`min-h-[44px] flex-1 py-2.5 rounded-xl text-xs font-semibold transition-colors flex items-center justify-center gap-2 cursor-pointer ${
                                            tasksApplied
                                                ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                                                : 'bg-surface-container hover:bg-surface-container-high text-on-surface border border-[var(--border-subtle)]'
                                        }`}
                                    >
                                        {tasksApplied ? <Check size={15} strokeWidth={2} /> : <Eye size={15} strokeWidth={1.75} />}
                                        {tasksApplied ? 'به برنامه اضافه شد ✓' : 'ویرایش و بازبینی'}
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </motion.div>
    );
});
ChatMessage.displayName = 'ChatMessage';
