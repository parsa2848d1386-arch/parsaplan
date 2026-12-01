import React, { useRef, useEffect, useState, useCallback } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
    ArrowUp,
    Loader2,
    Square,
    Paperclip,
    X,
    FileText,
    CheckCircle2,
    AlertCircle,
    Mic,
    Check,
} from 'lucide-react';
import { SPRING_SNAPPY } from '../../utils/motionPresets';
import { formatToPersianDigits } from '../../utils';
import { useVoiceDictation } from '../../hooks/useVoiceDictation';
import { useAnimationVisibility } from '../../hooks/useAnimationLifecycle';
import {
    VOICE_AUDIO_ACCEPT_LIST,
    formatRecordingDuration,
    isAudioFile,
} from '../../utils/voice/audioUtils';

export interface ChatAttachmentPayload {
    id: string;
    name: string;
    mimeType: string;
    kind: 'image' | 'file';
    previewUrl?: string;
    base64Data?: string;
    textContent?: string;
    sizeBytes: number;
}

const MAX_FILES = 4;
const MAX_TOTAL_BYTES = 6 * 1024 * 1024;
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const TEXT_MIMES = new Set(['text/plain', 'text/markdown', 'text/csv', 'application/json']);

function inferMimeType(file: File): string {
    if (file.type) {
        const lower = file.type.split(';')[0].trim().toLowerCase();
        if (lower === 'image/jpg') return 'image/jpeg';
        if (lower) return lower;
    }
    const name = file.name.toLowerCase();
    if (name.endsWith('.png')) return 'image/png';
    if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg';
    if (name.endsWith('.webp')) return 'image/webp';
    if (name.endsWith('.gif')) return 'image/gif';
    if (name.endsWith('.pdf')) return 'application/pdf';
    if (name.endsWith('.md')) return 'text/markdown';
    if (name.endsWith('.csv')) return 'text/csv';
    if (name.endsWith('.json')) return 'application/json';
    if (name.endsWith('.txt')) return 'text/plain';
    return '';
}

function readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(new Error('خطا در خواندن فایل'));
        reader.readAsDataURL(file);
    });
}

function readFileAsText(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(new Error('خطا در خواندن متن فایل'));
        reader.readAsText(file, 'utf-8');
    });
}

interface ChatInputProps {
    input: string;
    setInput: (val: string) => void;
    onAppendVoiceText?: (chunk: string) => void;
    onSend: (attachments?: ChatAttachmentPayload[]) => void;
    isTyping: boolean;
    onStop?: () => void;
}

const WAVEFORM_WEIGHTS = [0.45, 0.8, 1.0, 0.72, 0.5] as const;

export const ChatInput: React.FC<ChatInputProps> = ({
    input,
    setInput,
    onAppendVoiceText,
    onSend,
    isTyping,
    onStop,
}) => {
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const waveformRef = useRef<HTMLDivElement>(null);
    const inputValueRef = useRef(input);
    inputValueRef.current = input;

    const prefersReducedMotion = useReducedMotion();
    const [attachments, setAttachments] = useState<ChatAttachmentPayload[]>([]);
    const [isReadingFiles, setIsReadingFiles] = useState(false);
    const [fileError, setFileError] = useState<string | null>(null);
    const [isLaunching, setIsLaunching] = useState(false);

    const handleInsertVoiceText = useCallback(
        (chunk: string) => {
            const clean = chunk.trim();
            if (!clean) return;
            if (onAppendVoiceText) {
                onAppendVoiceText(clean);
            } else {
                const current = inputValueRef.current.trimEnd();
                setInput(current ? `${current} ${clean}` : clean);
            }
            window.requestAnimationFrame(() => {
                textareaRef.current?.focus();
            });
        },
        [onAppendVoiceText, setInput]
    );

    const voice = useVoiceDictation({
        onInsertText: handleInsertVoiceText,
        disabled: isTyping,
    });
    const isWaveformVisible = useAnimationVisibility(waveformRef, { enabled: voice.isRecording });

    useEffect(() => {
        if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content')) {
            return;
        }
        if (textareaRef.current) {
            textareaRef.current.style.height = 'auto';
            textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 140)}px`;
        }
    }, [input]);

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            if ((input.trim() || attachments.length > 0) && !isTyping && !isReadingFiles && !voice.isProcessing) {
                handleSendClick();
            }
        }
    };

    const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
        if (!e.target.files || e.target.files.length === 0) return;
        const selected = Array.from(e.target.files);
        e.target.value = '';
        setFileError(null);
        voice.clearError();

        const audioFiles: File[] = [];
        const regularFiles: File[] = [];
        for (const file of selected) {
            if (isAudioFile(file)) {
                audioFiles.push(file);
            } else {
                regularFiles.push(file);
            }
        }

        if (audioFiles.length > 0) {
            if (audioFiles.length > 1) {
                setFileError('هر بار فقط یک فایل صوتی را می‌توان به متن تبدیل کرد.');
            }
            void voice.transcribeFile(audioFiles[0]);
        }

        if (regularFiles.length === 0) return;

        if (attachments.length + regularFiles.length > MAX_FILES) {
            setFileError(`حداکثر ${MAX_FILES} فایل در هر پیام قابل ارسال است.`);
            return;
        }

        const currentBytes = attachments.reduce((sum, a) => sum + a.sizeBytes, 0);
        const incomingBytes = regularFiles.reduce((sum, f) => sum + f.size, 0);
        if (currentBytes + incomingBytes > MAX_TOTAL_BYTES) {
            setFileError('مجموع حجم فایل‌های پیوست نباید بیشتر از ۶ مگابایت باشد.');
            return;
        }

        setIsReadingFiles(true);
        try {
            const processed: ChatAttachmentPayload[] = [];
            for (const file of regularFiles) {
                const mimeType = inferMimeType(file);
                const isImage = IMAGE_MIMES.has(mimeType);
                const isPdf = mimeType === 'application/pdf';
                const isText = TEXT_MIMES.has(mimeType) || mimeType.startsWith('text/');

                if (!isImage && !isPdf && !isText) {
                    setFileError(`فرمت فایل «${file.name}» پشتیبانی نمی‌شود. (تصویر، PDF، فایل متنی یا صوت MP3/WAV/OGG/M4A/WebM)`);
                    continue;
                }

                if (isText) {
                    const textContent = await readFileAsText(file);
                    processed.push({
                        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                        name: file.name,
                        mimeType: TEXT_MIMES.has(mimeType) ? mimeType : 'text/plain',
                        kind: 'file',
                        textContent,
                        sizeBytes: file.size,
                    });
                } else {
                    const dataUrl = await readFileAsDataUrl(file);
                    processed.push({
                        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                        name: file.name,
                        mimeType,
                        kind: isImage ? 'image' : 'file',
                        previewUrl: isImage ? dataUrl : undefined,
                        base64Data: dataUrl,
                        sizeBytes: file.size,
                    });
                }
            }

            if (processed.length > 0) {
                setAttachments((prev) => [...prev, ...processed].slice(0, MAX_FILES));
            }
        } catch {
            setFileError('خطا در آماده‌سازی فایل پیوست.');
        } finally {
            setIsReadingFiles(false);
        }
    };

    const removeAttachment = (id: string) => {
        setAttachments((prev) => prev.filter((item) => item.id !== id));
        setFileError(null);
    };

    const handleSendClick = () => {
        if ((!input.trim() && attachments.length === 0) || isReadingFiles || isTyping || voice.isProcessing) return;
        if (voice.isRecording) {
            voice.stopAndTranscribe();
        }
        setIsLaunching(true);
        window.setTimeout(() => setIsLaunching(false), 280);
        onSend(attachments.length > 0 ? attachments : undefined);
        setInput('');
        setAttachments([]);
        setFileError(null);
    };

    const handleMicToggle = () => {
        if (voice.isRecording) {
            voice.stopAndTranscribe();
            return;
        }
        if (voice.isProcessing) return;
        setFileError(null);
        void voice.startRecording();
    };

    const canSend =
        (input.trim().length > 0 || attachments.length > 0) && !isTyping && !isReadingFiles && !voice.isProcessing;

    const activeError = fileError || voice.error;

    const voiceStageLabel = (() => {
        switch (voice.status) {
            case 'requesting_mic':
                return 'در حال دریافت دسترسی میکروفون...';
            case 'recording_live':
                return 'شنیدن زنده فارسی · مرورگر';
            case 'recording_blob':
                return 'ضبط هوشمند صدا';
            case 'transcribing_cloud':
                return 'در حال تبدیل با هوش مصنوعی جمینای...';
            case 'loading_local_model':
                return `آماده‌سازی مدل آفلاین Whisper (${formatToPersianDigits(voice.downloadProgress)}٪)`;
            case 'transcribing_local':
                return voice.localDevice === 'webgpu'
                    ? 'تبدیل آفلاین با WebGPU...'
                    : 'تبدیل آفلاین با WASM...';
            default:
                return '';
        }
    })();

    return (
        <div className="w-full shrink-0">
            <div className="max-w-3xl mx-auto w-full">
                {activeError && (
                    <div
                        role="alert"
                        className="pointer-events-auto mb-2 px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/55 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-200 text-xs font-medium flex items-center justify-between gap-2 shadow-sm"
                    >
                        <span className="flex items-center gap-1.5 min-w-0">
                            <AlertCircle size={14} className="shrink-0" aria-hidden="true" />
                            <span className="leading-relaxed">{activeError}</span>
                        </span>
                        <button
                            type="button"
                            onClick={() => {
                                setFileError(null);
                                voice.clearError();
                            }}
                            aria-label="بستن خطا"
                            className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-rose-500/10 cursor-pointer shrink-0"
                        >
                            <X size={14} />
                        </button>
                    </div>
                )}

                {(voice.isRecording || voice.isProcessing) && (
                    <div
                        role="status"
                        aria-live="polite"
                        className="pointer-events-auto mb-2 px-3 py-2 rounded-2xl bg-[var(--surface-elevated)]/98 border border-[var(--border-strong)]/60 shadow-md flex flex-col gap-1.5"
                    >
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                                {voice.isRecording ? (
                                    <div ref={waveformRef} className="flex items-center gap-0.5 h-5 px-1 shrink-0" aria-hidden="true">
                                        {WAVEFORM_WEIGHTS.map((weight, idx) => {
                                            const isEcoTier =
                                                typeof document !== 'undefined' &&
                                                document.documentElement.dataset.perfTier === 'eco';
                                            const scale =
                                                voice.status === 'recording_blob'
                                                    ? Math.max(0.28, Math.min(1, 0.28 + voice.audioLevel * weight))
                                                    : prefersReducedMotion || isEcoTier || !isWaveformVisible
                                                      ? 0.65
                                                      : undefined;
                                            return (
                                                <motion.span
                                                    key={idx}
                                                    className="w-1 h-4 rounded-full bg-rose-500 origin-center"
                                                    animate={
                                                        scale !== undefined
                                                            ? { scaleY: scale }
                                                            : { scaleY: [0.35, weight, 0.4] }
                                                    }
                                                    transition={
                                                        scale !== undefined
                                                            ? { duration: 0.08 }
                                                            : {
                                                                  duration: 0.85,
                                                                  repeat: Infinity,
                                                                  delay: idx * 0.1,
                                                                  ease: 'easeInOut',
                                                              }
                                                    }
                                                />
                                            );
                                        })}
                                    </div>
                                ) : (
                                    <Loader2 size={15} className="animate-spin text-primary shrink-0" aria-hidden="true" />
                                )}

                                <span className="text-xs font-medium text-on-surface truncate">{voiceStageLabel}</span>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                                {voice.isRecording && (
                                    <span className="text-xs font-mono tabular-nums text-[var(--text-secondary)] px-1">
                                        {formatRecordingDuration(voice.elapsedSeconds)}
                                    </span>
                                )}

                                <button
                                    type="button"
                                    onClick={voice.cancelVoice}
                                    aria-label="لغو تبدیل صدا"
                                    title="لغو"
                                    className="h-8 px-2 rounded-lg text-xs font-medium text-[var(--text-secondary)] hover:text-rose-600 hover:bg-rose-500/10 flex items-center gap-1 transition-colors cursor-pointer"
                                >
                                    <X size={13} aria-hidden="true" />
                                    <span>لغو</span>
                                </button>

                                {voice.isRecording && voice.status !== 'requesting_mic' && (
                                    <button
                                        type="button"
                                        onClick={voice.stopAndTranscribe}
                                        aria-label="توقف ضبط و درج متن"
                                        className="h-8 px-2.5 rounded-lg bg-primary text-on-primary text-xs font-medium flex items-center gap-1 hover:brightness-110 transition cursor-pointer"
                                    >
                                        <Check size={13} aria-hidden="true" />
                                        <span>تایید</span>
                                    </button>
                                )}
                            </div>
                        </div>

                        {voice.status === 'loading_local_model' && (
                            <div
                                role="progressbar"
                                aria-label="پیشرفت دانلود مدل آفلاین"
                                aria-valuenow={voice.downloadProgress}
                                aria-valuemin={0}
                                aria-valuemax={100}
                                className="h-1.5 w-full rounded-full bg-surface-container overflow-hidden"
                            >
                                <div
                                    className="h-full w-full bg-primary origin-right ltr:origin-left transition-transform duration-200"
                                    style={{ transform: `scaleX(${Math.max(4, voice.downloadProgress) / 100})` }}
                                />
                            </div>
                        )}

                        {voice.interimTranscript && (
                            <p className="text-xs text-[var(--text-secondary)] leading-relaxed bg-surface-container/60 rounded-xl px-2.5 py-1.5">
                                {voice.interimTranscript}
                            </p>
                        )}
                    </div>
                )}

                <div
                    className={`pointer-events-auto relative transition-colors bg-[var(--surface-elevated)]/98 md:bg-surface-container-low/98 border border-[var(--border-strong)]/60 md:border-[var(--border-subtle)] focus-within:border-primary/65 rounded-[24px] p-1.5 flex flex-col shadow-[0_10px_30px_-8px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.25)] dark:shadow-[0_14px_34px_-8px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.06)] md:shadow-xs ${
                        isTyping || voice.isRecording ? 'border-rose-500/40' : ''
                    }`}
                >
                    {attachments.length > 0 && (
                        <div className="flex gap-2.5 overflow-x-auto pb-2.5 pt-1.5 px-1.5 custom-scrollbar mb-1 border-b border-[var(--border-subtle)]">
                            {attachments.map((att) => (
                                <div key={att.id} className="relative group/preview shrink-0">
                                    <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-xl overflow-hidden border border-[var(--border-subtle)] bg-[var(--surface-elevated)] flex flex-col items-center justify-center relative p-1">
                                        {att.kind === 'image' && att.previewUrl ? (
                                            <img
                                                src={att.previewUrl}
                                                alt={att.name}
                                                loading="lazy"
                                                decoding="async"
                                                className="w-full h-full object-cover rounded-lg"
                                            />
                                        ) : (
                                            <>
                                                <FileText className="text-primary" size={18} />
                                                <span className="text-[11px] text-[var(--text-secondary)] truncate max-w-full mt-1">
                                                    {att.name}
                                                </span>
                                            </>
                                        )}

                                        <div className="absolute bottom-0.5 right-0.5 bg-emerald-500 rounded-full p-[1px] border border-white dark:border-slate-900">
                                            <CheckCircle2 size={10} className="text-white" />
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => removeAttachment(att.id)}
                                        aria-label="حذف فایل پیوست"
                                        className="absolute -top-2 -right-2 w-6 h-6 flex items-center justify-center bg-slate-700 hover:bg-rose-500 text-white rounded-full transition shadow-sm z-10 cursor-pointer"
                                    >
                                        <X size={11} />
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}

                    <div className="flex items-end gap-1 px-1">
                        <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            disabled={isTyping || isReadingFiles || voice.isRecording || voice.isProcessing}
                            className="w-10 h-10 flex items-center justify-center text-[var(--text-secondary)] hover:text-on-surface hover:bg-surface-container rounded-full transition-colors disabled:opacity-45 cursor-pointer shrink-0"
                            title="افزودن تصویر، PDF، متن یا فایل صوتی (MP3, WAV, OGG, M4A, WebM)"
                            aria-label="افزودن فایل"
                        >
                            {isReadingFiles ? <Loader2 size={17} className="animate-spin text-primary" /> : <Paperclip size={17} />}
                        </button>
                        <input
                            type="file"
                            multiple
                            ref={fileInputRef}
                            className="hidden"
                            onChange={handleFileSelect}
                            accept={`image/png,image/jpeg,image/webp,image/gif,application/pdf,.txt,.md,.csv,.json,${VOICE_AUDIO_ACCEPT_LIST}`}
                        />

                        <button
                            type="button"
                            onClick={handleMicToggle}
                            disabled={isTyping || voice.isProcessing}
                            aria-pressed={voice.isRecording}
                            aria-label={voice.isRecording ? 'توقف ضبط و تبدیل به متن' : 'تبدیل گفتار به متن فارسی'}
                            title={voice.isRecording ? 'توقف ضبط و تبدیل به متن' : 'تبدیل ویس به متن فارسی'}
                            className={`w-10 h-10 flex items-center justify-center rounded-full transition-colors disabled:opacity-45 cursor-pointer shrink-0 ${
                                voice.isRecording
                                    ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-sm'
                                    : 'text-[var(--text-secondary)] hover:text-primary hover:bg-surface-container'
                            }`}
                        >
                            {voice.isRecording ? (
                                <Square size={12} fill="currentColor" strokeWidth={2} aria-hidden="true" />
                            ) : (
                                <Mic size={17} aria-hidden="true" />
                            )}
                        </button>

                        <textarea
                            ref={textareaRef}
                            value={input}
                            onChange={(e) => setInput(e.target.value)}
                            onKeyDown={handleKeyDown}
                            placeholder={
                                isReadingFiles
                                    ? 'در حال آماده‌سازی فایل...'
                                    : voice.isProcessing
                                      ? 'در حال تبدیل صوت به متن فارسی...'
                                      : isTyping
                                        ? 'در حال دریافت پاسخ...'
                                        : 'پیام خود را بنویسید یا ویس بگیرید...'
                            }
                            aria-label="متن پیام برای دستیار هوشمند"
                            className="flex-1 min-w-0 field-sizing-content bg-transparent border-none focus:ring-0 py-2 px-1 min-h-[40px] max-h-[132px] resize-none text-base sm:text-[13.5px] custom-scrollbar text-on-surface placeholder:text-[var(--text-secondary)]/75 leading-relaxed font-normal outline-none"
                            rows={1}
                            dir="rtl"
                            disabled={isTyping}
                        />

                        <div className="shrink-0">
                            {isTyping && onStop ? (
                                <motion.button
                                    key="stop-btn"
                                    type="button"
                                    onClick={onStop}
                                    initial={prefersReducedMotion ? false : { scale: 0.85 }}
                                    animate={{ scale: 1 }}
                                    whileTap={prefersReducedMotion ? undefined : { scale: 0.9 }}
                                    transition={SPRING_SNAPPY}
                                    className="w-10 h-10 flex items-center justify-center bg-rose-600 hover:bg-rose-700 text-white rounded-full shadow-sm transition-colors cursor-pointer"
                                    title="توقف و لغو پاسخ"
                                    aria-label="توقف و لغو پاسخ‌دهی"
                                >
                                    <Square size={13} fill="currentColor" strokeWidth={2} aria-hidden="true" />
                                </motion.button>
                            ) : (
                                <motion.button
                                    key="send-btn"
                                    type="button"
                                    onClick={handleSendClick}
                                    disabled={!canSend}
                                    whileTap={canSend && !prefersReducedMotion ? { scale: 0.9, y: 1 } : undefined}
                                    transition={SPRING_SNAPPY}
                                    aria-label="ارسال پیام"
                                    className={`w-10 h-10 flex items-center justify-center rounded-full transition-colors cursor-pointer ${
                                        canSend
                                            ? 'bg-teal-700 hover:bg-teal-600 dark:bg-teal-400 dark:hover:bg-teal-300 text-white dark:text-slate-950 shadow-sm'
                                            : 'bg-surface-container text-[var(--text-tertiary)] disabled:cursor-not-allowed'
                                    }`}
                                >
                                    {isReadingFiles || voice.isProcessing ? (
                                        <Loader2 size={17} className="animate-spin" />
                                    ) : (
                                        <motion.span
                                            animate={
                                                prefersReducedMotion || !isLaunching
                                                    ? { y: 0, scale: 1 }
                                                    : { y: [0, 2, -4, 0], scale: [1, 0.92, 1.08, 1] }
                                            }
                                            transition={{ duration: 0.24, times: [0, 0.25, 0.7, 1] }}
                                            className="inline-flex"
                                        >
                                            <ArrowUp size={17} strokeWidth={2.4} aria-hidden="true" />
                                        </motion.span>
                                    )}
                                </motion.button>
                            )}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
};
