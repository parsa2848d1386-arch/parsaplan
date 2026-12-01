import type { AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';

type WorkerScopeLike = {
    postMessage: (msg: unknown) => void;
    addEventListener: (type: 'message', listener: (ev: MessageEvent) => void) => void;
};

interface WorkerTranscribeRequest {
    type: 'transcribe';
    id: string;
    pcm: Float32Array;
    language?: string;
}

const workerScope = self as unknown as WorkerScopeLike;

const MODEL_ID = 'onnx-community/whisper-small';
let pipelinePromise: Promise<{ asr: AutomaticSpeechRecognitionPipeline; device: 'webgpu' | 'wasm' }> | null = null;
const fileProgressMap = new Map<string, number>();

async function detectWebGpuSupport(): Promise<boolean> {
    try {
        const nav = navigator as unknown as { gpu?: { requestAdapter?: () => Promise<unknown | null> } };
        if (!nav.gpu || typeof nav.gpu.requestAdapter !== 'function') return false;
        const adapter = await nav.gpu.requestAdapter();
        return Boolean(adapter);
    } catch {
        return false;
    }
}

function computeAggregateProgress(): number {
    if (fileProgressMap.size === 0) return 0;
    let sum = 0;
    for (const val of fileProgressMap.values()) {
        sum += val;
    }
    return Math.min(100, Math.round(sum / fileProgressMap.size));
}

async function getWhisperPipeline(): Promise<{ asr: AutomaticSpeechRecognitionPipeline; device: 'webgpu' | 'wasm' }> {
    if (pipelinePromise) return pipelinePromise;

    pipelinePromise = (async () => {
        const { env, pipeline } = await import('@huggingface/transformers');
        env.allowLocalModels = false;
        env.useBrowserCache = true;
        env.useWasmCache = true;

        const handleProgress = (info: { status?: string; file?: string; progress?: number }) => {
            if (info?.file && typeof info.progress === 'number') {
                fileProgressMap.set(info.file, Math.max(0, Math.min(100, info.progress)));
                workerScope.postMessage({
                    type: 'progress',
                    progress: computeAggregateProgress(),
                    status: info.status || 'downloading',
                });
            } else if (info?.status === 'ready') {
                workerScope.postMessage({
                    type: 'progress',
                    progress: 100,
                    status: 'ready',
                });
            }
        };

        const hasWebGpu = await detectWebGpuSupport();
        if (hasWebGpu) {
            try {
                const asr = await pipeline('automatic-speech-recognition', MODEL_ID, {
                    device: 'webgpu',
                    dtype: {
                        encoder_model: 'fp32',
                        decoder_model_merged: 'q4',
                    },
                    progress_callback: handleProgress,
                });
                return { asr, device: 'webgpu' as const };
            } catch {
                // Seamless fallback to WASM when WebGPU shaders or adapter fail
                fileProgressMap.clear();
            }
        }

        const asr = await pipeline('automatic-speech-recognition', MODEL_ID, {
            device: 'wasm',
            dtype: 'q8',
            progress_callback: handleProgress,
        });
        return { asr, device: 'wasm' as const };
    })();

    try {
        return await pipelinePromise;
    } catch (err) {
        pipelinePromise = null;
        throw err;
    }
}

workerScope.addEventListener('message', async (event: MessageEvent) => {
    const msg = event.data as WorkerTranscribeRequest | undefined;
    if (!msg || msg.type !== 'transcribe') return;

    try {
        const { asr, device } = await getWhisperPipeline();
        workerScope.postMessage({ type: 'stage', stage: 'transcribing', device });

        const output = await asr(msg.pcm, {
            language: msg.language || 'persian',
            task: 'transcribe',
            chunk_length_s: 30,
            stride_length_s: 5,
            return_timestamps: false,
        });

        const text = Array.isArray(output)
            ? output.map((chunk) => chunk.text || '').join(' ').trim()
            : String(output?.text || '').trim();

        workerScope.postMessage({
            type: 'result',
            id: msg.id,
            text,
            device,
        });
    } catch (err) {
        workerScope.postMessage({
            type: 'error',
            id: msg.id,
            message: err instanceof Error ? err.message : 'خطا در تبدیل صوت با مدل محلی Whisper',
        });
    }
});
