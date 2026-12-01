import { useCallback, useEffect, useRef, useState } from 'react';
import {
    type SpeechRecognitionErrorEventLike,
    type SpeechRecognitionEventLike,
    type SpeechRecognitionInstance,
    type WindowWithSpeechRecognition,
} from '../types';
import { transcribeAudioViaApi } from '../utils/aiClient';
import {
    MAX_VOICE_AUDIO_BYTES,
    blobToDataUrl,
    decodeBlobToFloat32Pcm16k,
    inferAudioMimeType,
    pickPreferredRecorderMimeType,
} from '../utils/voice/audioUtils';

export type VoiceDictationStatus =
    | 'idle'
    | 'requesting_mic'
    | 'recording_live'
    | 'recording_blob'
    | 'transcribing_cloud'
    | 'loading_local_model'
    | 'transcribing_local'
    | 'error';

export type VoiceEngineLayer = 'web_speech' | 'gemini_cloud' | 'local_whisper';

export interface UseVoiceDictationOptions {
    onInsertText: (finalText: string) => void;
    disabled?: boolean;
}

export interface UseVoiceDictationResult {
    status: VoiceDictationStatus;
    activeLayer: VoiceEngineLayer | null;
    localDevice: 'webgpu' | 'wasm' | null;
    interimTranscript: string;
    audioLevel: number;
    elapsedSeconds: number;
    downloadProgress: number;
    error: string | null;
    isRecording: boolean;
    isProcessing: boolean;
    startRecording: () => Promise<void>;
    stopAndTranscribe: () => void;
    cancelVoice: () => void;
    transcribeFile: (file: File) => Promise<void>;
    clearError: () => void;
}

const SPEECH_ERROR_REQUIRES_FALLBACK = new Set([
    'network',
    'service-not-allowed',
    'language-not-supported',
    'not-allowed',
]);

function isRunningInIframe(): boolean {
    try {
        return typeof window !== 'undefined' && window.self !== window.top;
    } catch {
        return true;
    }
}

function mapMicErrorToPersian(err: unknown, permissionState?: PermissionState | null): string {
    const name = err instanceof Error ? err.name : '';
    const msg = err instanceof Error ? err.message.toLowerCase() : String(err || '').toLowerCase();

    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || msg.includes('permission') || msg.includes('not-allowed')) {
        if (isRunningInIframe()) {
            if (permissionState === 'granted') {
                return 'مرورگر دسترسی را مجاز کرده اما قاب پیش‌نمایش هنوز مجوز میکروفون را ندارد. صفحه را رفرش کنید یا با سنجاق فایل صوتی آپلود کنید.';
            }
            return 'دسترسی میکروفون در قاب پیش‌نمایش مسدود شده است. صفحه را بازآوری کنید یا از آیکون سنجاق فایل صوتی آپلود کنید.';
        }
        return 'دسترسی به میکروفون مجاز نیست. لطفاً مجوز میکروفون را در مرورگر فعال کنید.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || msg.includes('audio-capture')) {
        return 'میکروفونی روی دستگاه شما شناسایی نشد.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
        return 'میکروفون توسط برنامه دیگری اشغال شده است.';
    }
    return 'شروع ضبط صدا با مشکل مواجه شد. لطفاً دوباره تلاش کنید.';
}

export function useVoiceDictation({ onInsertText, disabled = false }: UseVoiceDictationOptions): UseVoiceDictationResult {
    const [status, setStatus] = useState<VoiceDictationStatus>('idle');
    const [activeLayer, setActiveLayer] = useState<VoiceEngineLayer | null>(null);
    const [localDevice, setLocalDevice] = useState<'webgpu' | 'wasm' | null>(null);
    const [interimTranscript, setInterimTranscript] = useState('');
    const [audioLevel, setAudioLevel] = useState(0);
    const [elapsedSeconds, setElapsedSeconds] = useState(0);
    const [downloadProgress, setDownloadProgress] = useState(0);
    const [error, setError] = useState<string | null>(null);

    const onInsertTextRef = useRef(onInsertText);
    onInsertTextRef.current = onInsertText;

    const statusRef = useRef<VoiceDictationStatus>(status);
    statusRef.current = status;

    const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
    const mediaRecorderRef = useRef<MediaRecorder | null>(null);
    const mediaStreamRef = useRef<MediaStream | null>(null);
    const audioContextRef = useRef<AudioContext | null>(null);
    const rafMeterRef = useRef<number | null>(null);
    const meterVisCleanupRef = useRef<(() => void) | null>(null);
    const timerIntervalRef = useRef<number | null>(null);
    const audioChunksRef = useRef<Blob[]>([]);
    const shouldTranscribeBlobRef = useRef<boolean>(true);
    const speechStopRequestedRef = useRef<boolean>(false);
    const speechGotAnyResultRef = useRef<boolean>(false);
    const apiAbortRef = useRef<AbortController | null>(null);
    const whisperWorkerRef = useRef<Worker | null>(null);
    const activeWorkerJobIdRef = useRef<string | null>(null);

    const stopTimer = useCallback(() => {
        if (timerIntervalRef.current !== null) {
            window.clearInterval(timerIntervalRef.current);
            timerIntervalRef.current = null;
        }
    }, []);

    const startTimer = useCallback(() => {
        stopTimer();
        setElapsedSeconds(0);
        timerIntervalRef.current = window.setInterval(() => {
            setElapsedSeconds((prev) => prev + 1);
        }, 1000);
    }, [stopTimer]);

    const cleanupMediaResources = useCallback(() => {
        stopTimer();
        if (meterVisCleanupRef.current) {
            meterVisCleanupRef.current();
            meterVisCleanupRef.current = null;
        }
        if (rafMeterRef.current !== null) {
            window.cancelAnimationFrame(rafMeterRef.current);
            rafMeterRef.current = null;
        }
        if (mediaStreamRef.current) {
            for (const track of mediaStreamRef.current.getTracks()) {
                try {
                    track.stop();
                } catch {
                    // ignore
                }
            }
            mediaStreamRef.current = null;
        }
        if (audioContextRef.current) {
            try {
                const closeRes =
                    typeof audioContextRef.current.close === 'function' ? audioContextRef.current.close() : undefined;
                if (closeRes && typeof closeRes.catch === 'function') {
                    closeRes.catch(() => {});
                }
            } catch {
                // ignore AudioContext close errors
            }
            audioContextRef.current = null;
        }
        mediaRecorderRef.current = null;
        setAudioLevel(0);
    }, [stopTimer]);

    const cleanupRecognition = useCallback(() => {
        const rec = recognitionRef.current;
        if (rec) {
            rec.onstart = null;
            rec.onend = null;
            rec.onerror = null;
            rec.onresult = null;
            try {
                rec.abort();
            } catch {
                // ignore
            }
            recognitionRef.current = null;
        }
    }, []);

    const getOrCreateWhisperWorker = useCallback((): Worker => {
        if (whisperWorkerRef.current) return whisperWorkerRef.current;
        const worker = new Worker(new URL('../utils/voice/whisperWorker.ts', import.meta.url), {
            type: 'module',
        });
        whisperWorkerRef.current = worker;
        return worker;
    }, []);

    const runLayer3LocalWhisper = useCallback(
        async (audioBlob: Blob): Promise<string> => {
            const jobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            activeWorkerJobIdRef.current = jobId;
            setActiveLayer('local_whisper');
            setStatus('loading_local_model');
            setDownloadProgress(0);

            const pcm = await decodeBlobToFloat32Pcm16k(audioBlob);
            if (activeWorkerJobIdRef.current !== jobId) {
                throw new Error('VOICE_CANCELLED');
            }

            const worker = getOrCreateWhisperWorker();

            return new Promise<string>((resolve, reject) => {
                const handleMessage = (event: MessageEvent) => {
                    const data = event.data as {
                        type?: string;
                        id?: string;
                        progress?: number;
                        stage?: string;
                        device?: 'webgpu' | 'wasm';
                        text?: string;
                        message?: string;
                    };
                    if (!data) return;

                    if (data.type === 'progress') {
                        if (typeof data.progress === 'number') {
                            setDownloadProgress(data.progress);
                        }
                        return;
                    }
                    if (data.type === 'stage' && data.stage === 'transcribing') {
                        if (data.device) setLocalDevice(data.device);
                        setStatus('transcribing_local');
                        return;
                    }
                    if (data.type === 'result' && data.id === jobId) {
                        cleanup();
                        if (data.device) setLocalDevice(data.device);
                        resolve((data.text || '').trim());
                        return;
                    }
                    if (data.type === 'error' && (!data.id || data.id === jobId)) {
                        cleanup();
                        reject(new Error(data.message || 'خطا در تبدیل صوت با مدل محلی Whisper'));
                    }
                };

                const handleError = (err: ErrorEvent) => {
                    cleanup();
                    reject(new Error(err.message || 'خطا در اجرای پردازشگر صوتی مرورگر'));
                };

                const cleanup = () => {
                    worker.removeEventListener('message', handleMessage);
                    worker.removeEventListener('error', handleError);
                    if (activeWorkerJobIdRef.current === jobId) {
                        activeWorkerJobIdRef.current = null;
                    }
                };

                worker.addEventListener('message', handleMessage);
                worker.addEventListener('error', handleError);
                worker.postMessage({ type: 'transcribe', id: jobId, pcm, language: 'persian' }, [pcm.buffer]);
            });
        },
        [getOrCreateWhisperWorker]
    );

    const transcribeBlobWithCascade = useCallback(
        async (blob: Blob, fileName: string, mimeType: string) => {
            if (blob.size <= 0) {
                setStatus('error');
                setError('صدایی ضبط نشد یا فایل صوتی خالی است.');
                return;
            }
            if (blob.size > MAX_VOICE_AUDIO_BYTES) {
                setStatus('error');
                setError('حجم فایل صوتی نباید بیشتر از ۶ مگابایت باشد.');
                return;
            }

            const canonicalMime = mimeType.split(';')[0].trim().toLowerCase() || 'audio/webm';
            const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;

            // Layer 2: Free Gemini Cloud Proxy (/api/gemini/transcribe)
            if (isOnline) {
                setActiveLayer('gemini_cloud');
                setStatus('transcribing_cloud');
                const controller = new AbortController();
                apiAbortRef.current = controller;

                try {
                    const base64Data = await blobToDataUrl(blob);
                    const res = await transcribeAudioViaApi({
                        mimeType: canonicalMime,
                        base64Data,
                        fileName,
                        language: 'fa-IR',
                        signal: controller.signal,
                    });
                    apiAbortRef.current = null;

                    if (res.text) {
                        onInsertTextRef.current(res.text);
                        setStatus('idle');
                        setActiveLayer(null);
                        setInterimTranscript('');
                        return;
                    }
                } catch (err) {
                    apiAbortRef.current = null;
                    if (err instanceof Error && err.name === 'AbortError') {
                        return;
                    }
                    // Intentional graceful cascade to Layer 3 (local Whisper WebGPU/WASM)
                }
            }

            // Layer 3: Local Zero-Cost Whisper (WebGPU -> WASM fallback in Web Worker)
            try {
                const localText = await runLayer3LocalWhisper(blob);
                if (localText) {
                    onInsertTextRef.current(localText);
                    setStatus('idle');
                    setActiveLayer(null);
                    setInterimTranscript('');
                } else {
                    setStatus('error');
                    setError('گفتاری در این فایل صوتی تشخیص داده نشد.');
                }
            } catch (err) {
                const msg = err instanceof Error ? err.message : '';
                if (msg === 'VOICE_CANCELLED') {
                    setStatus('idle');
                    setActiveLayer(null);
                    return;
                }
                setStatus('error');
                setError('تبدیل صوت به متن با خطا مواجه شد. لطفاً اتصال یا کیفیت صدا را بررسی کنید.');
            }
        },
        [runLayer3LocalWhisper]
    );

    const startBlobRecording = useCallback(async () => {
        cleanupRecognition();
        cleanupMediaResources();
        setError(null);
        setInterimTranscript('');
        setStatus('requesting_mic');

        if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
            setStatus('error');
            setError('مرورگر شما از ضبط صوت پشتیبانی نمی‌کند. می‌توانید فایل صوتی آپلود کنید.');
            return;
        }

        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            mediaStreamRef.current = stream;

            // Audio level meter via AnalyserNode (optional telemetry; never block recording if unavailable)
            const AudioCtxCtor =
                window.AudioContext ||
                (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
            if (AudioCtxCtor) {
                try {
                    const audioCtx = new AudioCtxCtor();
                    audioContextRef.current = audioCtx;
                    const source = audioCtx.createMediaStreamSource(stream);
                    const analyser = audioCtx.createAnalyser();
                    analyser.fftSize = 256;
                    source.connect(analyser);
                    const dataArray = new Uint8Array(analyser.frequencyBinCount);

                    const updateMeter = () => {
                        rafMeterRef.current = null;
                        if (!mediaStreamRef.current || document.hidden) return;
                        analyser.getByteFrequencyData(dataArray);
                        let sum = 0;
                        for (let i = 0; i < dataArray.length; i++) sum += dataArray[i];
                        const avg = sum / dataArray.length;
                        setAudioLevel(Math.min(1, avg / 90));
                        rafMeterRef.current = window.requestAnimationFrame(updateMeter);
                    };
                    if (!document.hidden) {
                        rafMeterRef.current = window.requestAnimationFrame(updateMeter);
                    }
                    const handleMeterVis = () => {
                        if (!mediaStreamRef.current) {
                            document.removeEventListener('visibilitychange', handleMeterVis);
                            return;
                        }
                        if (document.hidden) {
                            if (rafMeterRef.current !== null) {
                                window.cancelAnimationFrame(rafMeterRef.current);
                                rafMeterRef.current = null;
                            }
                        } else if (rafMeterRef.current === null) {
                            rafMeterRef.current = window.requestAnimationFrame(updateMeter);
                        }
                    };
                    document.addEventListener('visibilitychange', handleMeterVis);
                    meterVisCleanupRef.current = () => {
                        document.removeEventListener('visibilitychange', handleMeterVis);
                    };
                } catch {
                    // Continue blob recording without live waveform level if AudioContext fails
                }
            }

            const preferredMime = pickPreferredRecorderMimeType();
            const recorder = preferredMime ? new MediaRecorder(stream, { mimeType: preferredMime }) : new MediaRecorder(stream);
            mediaRecorderRef.current = recorder;
            audioChunksRef.current = [];
            shouldTranscribeBlobRef.current = true;

            recorder.ondataavailable = (ev: BlobEvent) => {
                if (ev.data && ev.data.size > 0) {
                    audioChunksRef.current.push(ev.data);
                }
            };

            recorder.onstop = () => {
                const chunks = audioChunksRef.current;
                const finalMime = recorder.mimeType || preferredMime || 'audio/webm';
                const shouldTranscribe = shouldTranscribeBlobRef.current;
                cleanupMediaResources();

                if (!shouldTranscribe) {
                    setStatus('idle');
                    setActiveLayer(null);
                    return;
                }

                const blob = new Blob(chunks, { type: finalMime });
                const ext = finalMime.includes('ogg') ? 'ogg' : finalMime.includes('mp4') ? 'm4a' : 'webm';
                void transcribeBlobWithCascade(blob, `voice-${Date.now()}.${ext}`, finalMime);
            };

            recorder.start(250);
            setActiveLayer('gemini_cloud');
            setStatus('recording_blob');
            startTimer();
        } catch (err) {
            cleanupMediaResources();
            let permState: PermissionState | null = null;
            try {
                if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
                    const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
                    permState = status.state;
                }
            } catch {
                // ignore Permissions API unsupported
            }
            setStatus('error');
            setActiveLayer(null);
            setError(mapMicErrorToPersian(err, permState));
        }
    }, [cleanupMediaResources, cleanupRecognition, startTimer, transcribeBlobWithCascade]);

    const startRecording = useCallback(async () => {
        if (disabled) return;
        setError(null);
        setInterimTranscript('');

        const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
        const win = typeof window !== 'undefined' ? (window as WindowWithSpeechRecognition) : null;
        const SpeechRecCtor = win ? win.SpeechRecognition || win.webkitSpeechRecognition : undefined;

        // Layer 1: Live streaming Web Speech API (fa-IR) when online and supported
        if (SpeechRecCtor && isOnline) {
            try {
                cleanupRecognition();
                cleanupMediaResources();

                const rec = new SpeechRecCtor();
                rec.lang = 'fa-IR';
                rec.continuous = true;
                rec.interimResults = true;
                recognitionRef.current = rec;
                speechStopRequestedRef.current = false;
                speechGotAnyResultRef.current = false;

                rec.onstart = () => {
                    setActiveLayer('web_speech');
                    setStatus('recording_live');
                    startTimer();
                };

                rec.onresult = (event: SpeechRecognitionEventLike) => {
                    speechGotAnyResultRef.current = true;
                    let interim = '';
                    let finalized = '';
                    for (let i = event.resultIndex; i < event.results.length; i++) {
                        const result = event.results[i];
                        const segment = result?.[0]?.transcript || '';
                        if (result.isFinal) {
                            finalized += segment;
                        } else {
                            interim += segment;
                        }
                    }
                    if (finalized.trim()) {
                        onInsertTextRef.current(finalized.trim());
                    }
                    setInterimTranscript(interim.trim());
                };

                rec.onerror = (ev: SpeechRecognitionErrorEventLike) => {
                    const errCode = ev.error || '';
                    if (errCode === 'aborted') {
                        return;
                    }
                    if (errCode === 'no-speech') {
                        if (speechStopRequestedRef.current) {
                            cleanupRecognition();
                            stopTimer();
                            setStatus('idle');
                            setActiveLayer(null);
                        }
                        return;
                    }
                    if (SPEECH_ERROR_REQUIRES_FALLBACK.has(errCode)) {
                        // Layer 1 engine unavailable on this browser/network -> seamless fallback to MediaRecorder (Layer 2 -> 3)
                        cleanupRecognition();
                        stopTimer();
                        void startBlobRecording();
                        return;
                    }
                    cleanupRecognition();
                    stopTimer();
                    setStatus('error');
                    setActiveLayer(null);
                    setError(mapMicErrorToPersian(new Error(errCode)));
                };

                rec.onend = () => {
                    stopTimer();
                    setInterimTranscript('');
                    if (recognitionRef.current === rec) {
                        recognitionRef.current = null;
                        if (statusRef.current === 'recording_live') {
                            setStatus('idle');
                            setActiveLayer(null);
                        }
                    }
                };

                setStatus('requesting_mic');
                setActiveLayer('web_speech');
                rec.start();
                return;
            } catch {
                cleanupRecognition();
                stopTimer();
            }
        }

        // Layer 2/3 path via MediaRecorder when offline or Web Speech unsupported
        await startBlobRecording();
    }, [cleanupMediaResources, cleanupRecognition, disabled, startBlobRecording, startTimer, stopTimer]);

    const stopAndTranscribe = useCallback(() => {
        if (recognitionRef.current && statusRef.current === 'recording_live') {
            speechStopRequestedRef.current = true;
            try {
                recognitionRef.current.stop();
            } catch {
                cleanupRecognition();
                stopTimer();
                setStatus('idle');
                setActiveLayer(null);
            }
            return;
        }

        if (mediaRecorderRef.current && statusRef.current === 'recording_blob') {
            shouldTranscribeBlobRef.current = true;
            try {
                if (mediaRecorderRef.current.state !== 'inactive') {
                    mediaRecorderRef.current.stop();
                }
            } catch {
                cleanupMediaResources();
                setStatus('idle');
                setActiveLayer(null);
            }
        }
    }, [cleanupMediaResources, cleanupRecognition, stopTimer]);

    const cancelVoice = useCallback(() => {
        shouldTranscribeBlobRef.current = false;
        speechStopRequestedRef.current = true;
        activeWorkerJobIdRef.current = null;

        if (apiAbortRef.current) {
            apiAbortRef.current.abort();
            apiAbortRef.current = null;
        }
        cleanupRecognition();

        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
            try {
                mediaRecorderRef.current.stop();
            } catch {
                cleanupMediaResources();
            }
        } else {
            cleanupMediaResources();
        }

        setInterimTranscript('');
        setDownloadProgress(0);
        setError(null);
        setStatus('idle');
        setActiveLayer(null);
    }, [cleanupMediaResources, cleanupRecognition]);

    const transcribeFile = useCallback(
        async (file: File) => {
            if (disabled) return;
            setError(null);
            setInterimTranscript('');
            const mime = inferAudioMimeType(file);
            if (!mime) {
                setStatus('error');
                setError(`فرمت فایل صوتی «${file.name}» پشتیبانی نمی‌شود. (فقط MP3, WAV, OGG, M4A, WebM)`);
                return;
            }
            if (file.size > MAX_VOICE_AUDIO_BYTES) {
                setStatus('error');
                setError('حجم فایل صوتی نباید بیشتر از ۶ مگابایت باشد.');
                return;
            }
            await transcribeBlobWithCascade(file, file.name || 'audio.mp3', mime);
        },
        [disabled, transcribeBlobWithCascade]
    );

    const clearError = useCallback(() => {
        setError(null);
        if (statusRef.current === 'error') {
            setStatus('idle');
            setActiveLayer(null);
        }
    }, []);

    useEffect(() => {
        return () => {
            if (apiAbortRef.current) {
                apiAbortRef.current.abort();
            }
            cleanupRecognition();
            cleanupMediaResources();
            if (whisperWorkerRef.current) {
                whisperWorkerRef.current.terminate();
                whisperWorkerRef.current = null;
            }
        };
    }, [cleanupMediaResources, cleanupRecognition]);

    const isRecording = status === 'requesting_mic' || status === 'recording_live' || status === 'recording_blob';
    const isProcessing =
        status === 'transcribing_cloud' || status === 'loading_local_model' || status === 'transcribing_local';

    return {
        status,
        activeLayer,
        localDevice,
        interimTranscript,
        audioLevel,
        elapsedSeconds,
        downloadProgress,
        error,
        isRecording,
        isProcessing,
        startRecording,
        stopAndTranscribe,
        cancelVoice,
        transcribeFile,
        clearError,
    };
}
