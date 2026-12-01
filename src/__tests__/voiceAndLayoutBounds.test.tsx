import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatInput } from '../../components/AIChat/ChatInput';
import {
    MAX_AI_PANEL_HARD_CAP,
    MIN_AI_PANEL_WIDTH,
    MIN_MOBILE_LIKE_MAIN_WIDTH,
    RESERVED_MAIN_AND_RAIL,
    clampAiPanelWidthForViewport,
    computeMaxAiPanelWidth,
    computeRemainingMainPaneWidth,
    isMainPaneCompactForAiPanel,
    shouldAutoCollapseSidebarForAiPanel,
} from '../../utils/layoutBounds';
import * as aiClient from '../../utils/aiClient';
import * as audioUtils from '../../utils/voice/audioUtils';

describe('Bounded Desktop AI Chat Resize & Full Mobile Mode Adaptation', () => {
    it('never allows desktop AI panel to shrink main workspace below mobile-like minimum width', () => {
        // On a 1024px desktop, max AI width leaves >= 446px (430px mobile workspace + 16px handle/gap)
        expect(computeMaxAiPanelWidth(1024)).toBe(1024 - RESERVED_MAIN_AND_RAIL);
        expect(clampAiPanelWidthForViewport(900, 1024)).toBe(578);
        expect(computeRemainingMainPaneWidth(1024, 900, true)).toBeGreaterThanOrEqual(MIN_MOBILE_LIKE_MAIN_WIDTH);

        // On ultrawide 1920px desktop, respects hard cap 820px and min 320px
        expect(computeMaxAiPanelWidth(1920)).toBe(MAX_AI_PANEL_HARD_CAP);
        expect(clampAiPanelWidthForViewport(120, 1920)).toBe(MIN_AI_PANEL_WIDTH);
    });

    it('triggers sidebar auto-collapse (<920px) and full mobile chrome mode (<768px) cleanly', () => {
        // 1536px viewport with default 380px AI panel => ~1140px remaining => wide desktop
        expect(shouldAutoCollapseSidebarForAiPanel(1536, 380, true, false)).toBe(false);
        expect(isMainPaneCompactForAiPanel(1536, 380, true, false)).toBe(false);

        // 1536px viewport with 650px AI panel => ~870px remaining => sidebar auto-collapses (<920px)
        expect(shouldAutoCollapseSidebarForAiPanel(1536, 650, true, false)).toBe(true);
        expect(isMainPaneCompactForAiPanel(1536, 650, true, false)).toBe(false);

        // 1536px viewport with expanded 820px AI panel => ~700px remaining => full mobile UI (<768px)
        expect(shouldAutoCollapseSidebarForAiPanel(1536, 820, true, false)).toBe(true);
        expect(isMainPaneCompactForAiPanel(1536, 820, true, false)).toBe(true);

        // Mobile drawer never triggers desktop sidebar auto-collapse
        expect(shouldAutoCollapseSidebarForAiPanel(390, 390, true, true)).toBe(false);
    });
});

describe('Microphone Permission Delegation & 3-Layer Cascading Voice-to-Chat', () => {
    const originalWorker = globalThis.Worker;
    const originalSpeechRecognition = (window as unknown as Record<string, unknown>).SpeechRecognition;
    const originalWebkitSpeech = (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
    const originalMediaDevices = navigator.mediaDevices;
    const originalMediaRecorder = globalThis.MediaRecorder;

    beforeEach(() => {
        vi.restoreAllMocks();
    });

    afterEach(() => {
        globalThis.Worker = originalWorker;
        (window as unknown as Record<string, unknown>).SpeechRecognition = originalSpeechRecognition;
        (window as unknown as Record<string, unknown>).webkitSpeechRecognition = originalWebkitSpeech;
        Object.defineProperty(navigator, 'mediaDevices', { value: originalMediaDevices, configurable: true });
        globalThis.MediaRecorder = originalMediaRecorder;
    });

    it('declares microphone permission in metadata.json for AI Studio iframe delegation', () => {
        const metadataRaw = fs.readFileSync(path.resolve(process.cwd(), 'metadata.json'), 'utf8');
        const parsed = JSON.parse(metadataRaw) as { requestFramePermissions?: string[] };
        expect(Array.isArray(parsed.requestFramePermissions)).toBe(true);
        expect(parsed.requestFramePermissions).toContain('microphone');
    });

    it('falls back seamlessly from Web Speech not-allowed error to MediaRecorder getUserMedia capture', async () => {
        class FailingSpeechRecognition {
            lang = 'fa-IR';
            continuous = true;
            interimResults = true;
            onstart: (() => void) | null = null;
            onend: (() => void) | null = null;
            onerror: ((ev: { error?: string }) => void) | null = null;
            onresult: ((ev: unknown) => void) | null = null;
            start() {
                queueMicrotask(() => {
                    this.onerror?.({ error: 'not-allowed' });
                });
            }
            stop() {}
            abort() {}
        }

        const getUserMediaMock = vi.fn().mockResolvedValue({
            getTracks: () => [{ stop: vi.fn() }],
        });

        class FakeMediaRecorder {
            mimeType = 'audio/webm';
            state = 'inactive';
            ondataavailable: ((ev: { data: Blob }) => void) | null = null;
            onstop: (() => void) | null = null;
            static isTypeSupported() {
                return true;
            }
            start() {
                this.state = 'recording';
            }
            stop() {
                this.state = 'inactive';
                this.onstop?.();
            }
        }

        (window as unknown as Record<string, unknown>).SpeechRecognition = FailingSpeechRecognition;
        Object.defineProperty(navigator, 'mediaDevices', {
            value: { getUserMedia: getUserMediaMock },
            configurable: true,
        });
        globalThis.MediaRecorder = FakeMediaRecorder as unknown as typeof MediaRecorder;

        const Harness: React.FC = () => {
            const [val, setVal] = React.useState('');
            return (
                <ChatInput
                    input={val}
                    setInput={setVal}
                    onAppendVoiceText={(chunk) => setVal(chunk)}
                    onSend={vi.fn()}
                    isTyping={false}
                />
            );
        };

        render(<Harness />);
        fireEvent.click(screen.getByRole('button', { name: 'تبدیل گفتار به متن فارسی' }));

        await waitFor(() => {
            expect(getUserMediaMock).toHaveBeenCalledWith({ audio: true });
        });

        // Should now be actively recording via Layer 2/3 MediaRecorder rather than throwing false mic error
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'توقف ضبط و تبدیل به متن' })).toBeInTheDocument();
    });

    it('renders microphone button and transcribes uploaded audio file via Layer 2 cloud into composer for review', async () => {
        const transcribeSpy = vi
            .spyOn(aiClient, 'transcribeAudioViaApi')
            .mockResolvedValue({ text: 'برنامه فیزیک فردا رو ساعت ۵ بذار', modelUsed: 'gemini-3.5-transcribe' });

        const Harness: React.FC = () => {
            const [val, setVal] = React.useState('سلام،');
            return (
                <ChatInput
                    input={val}
                    setInput={setVal}
                    onAppendVoiceText={(chunk) => setVal((prev) => (prev.trimEnd() ? `${prev.trimEnd()} ${chunk}` : chunk))}
                    onSend={vi.fn()}
                    isTyping={false}
                />
            );
        };

        render(<Harness />);

        const micBtn = screen.getByRole('button', { name: 'تبدیل گفتار به متن فارسی' });
        expect(micBtn).toBeInTheDocument();

        const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
        expect(fileInput).toBeTruthy();

        const audioFile = new File([new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00])], 'voice.mp3', {
            type: 'audio/mpeg',
        });

        fireEvent.change(fileInput, { target: { files: [audioFile] } });

        await waitFor(() => {
            expect(transcribeSpy).toHaveBeenCalledTimes(1);
        });

        const textarea = screen.getByLabelText('متن پیام برای دستیار هوشمند') as HTMLTextAreaElement;
        await waitFor(() => {
            expect(textarea.value).toBe('سلام، برنامه فیزیک فردا رو ساعت ۵ بذار');
        });
    });

    it('cascades cleanly to Layer 3 Local Whisper Worker when Layer 2 fails', async () => {
        vi.spyOn(aiClient, 'transcribeAudioViaApi').mockRejectedValue(new Error('503 AI unavailable'));
        vi.spyOn(audioUtils, 'decodeBlobToFloat32Pcm16k').mockResolvedValue(new Float32Array([0.1, -0.1, 0.05]));

        class FakeWhisperWorker {
            private listeners = new Map<string, Array<(ev: unknown) => void>>();
            addEventListener(type: string, cb: (ev: unknown) => void) {
                const arr = this.listeners.get(type) || [];
                arr.push(cb);
                this.listeners.set(type, arr);
            }
            removeEventListener(type: string, cb: (ev: unknown) => void) {
                const arr = (this.listeners.get(type) || []).filter((x) => x !== cb);
                this.listeners.set(type, arr);
            }
            postMessage(payload: { id: string }) {
                const emit = (data: unknown) => {
                    for (const cb of this.listeners.get('message') || []) {
                        cb({ data });
                    }
                };
                queueMicrotask(() => {
                    emit({ type: 'progress', progress: 100 });
                    emit({ type: 'stage', stage: 'transcribing', device: 'wasm' });
                    emit({ type: 'result', id: payload.id, text: 'متن آفلاین فارسی از ویسپر', device: 'wasm' });
                });
            }
            terminate() {}
        }

        globalThis.Worker = FakeWhisperWorker as unknown as typeof Worker;

        const Harness: React.FC = () => {
            const [val, setVal] = React.useState('');
            return (
                <ChatInput
                    input={val}
                    setInput={setVal}
                    onAppendVoiceText={(chunk) => setVal((prev) => (prev.trimEnd() ? `${prev.trimEnd()} ${chunk}` : chunk))}
                    onSend={vi.fn()}
                    isTyping={false}
                />
            );
        };

        render(<Harness />);
        const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
        const wavFile = new File([new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00])], 'offline.wav', {
            type: 'audio/wav',
        });

        fireEvent.change(fileInput, { target: { files: [wavFile] } });

        const textarea = screen.getByLabelText('متن پیام برای دستیار هوشمند') as HTMLTextAreaElement;
        await waitFor(() => {
            expect(textarea.value).toBe('متن آفلاین فارسی از ویسپر');
        });
    });
});
