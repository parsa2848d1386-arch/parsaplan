import { AmbientSoundType } from '../types';

/**
 * Web Audio API Ambient Sound Synthesizer
 * Supports White, Pink (Paul Kellet), Brown, Ocean waves (LFO), Rain (LFO + droplet pops),
 * Fireplace (brown + crackle pops), and Binaural Focus Beats (14Hz Beta: 200Hz L / 214Hz R).
 */
class FocusAudioEngine {
    private ctx: AudioContext | null = null;
    private sourceNode: AudioBufferSourceNode | null = null;
    private secondarySourceNode: AudioBufferSourceNode | null = null;
    private gainNode: GainNode | null = null;
    private filterNode: BiquadFilterNode | null = null;
    private lfoNode: OscillatorNode | null = null;
    private oscLeft: OscillatorNode | null = null;
    private oscRight: OscillatorNode | null = null;
    private mergerNode: ChannelMergerNode | null = null;
    private crackleInterval: ReturnType<typeof setInterval> | null = null;
    private currentType: AmbientSoundType = 'none';

    init() {
        if (typeof window === 'undefined') return;
        if (!this.ctx) {
            const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
            if (AudioCtx) {
                this.ctx = new AudioCtx();
            }
        }
        if (this.ctx && this.ctx.state === 'suspended') {
            this.ctx.resume().catch(() => {});
        }
    }

    stop() {
        if (this.sourceNode) {
            try { this.sourceNode.stop(); } catch {}
            this.sourceNode.disconnect();
            this.sourceNode = null;
        }
        if (this.secondarySourceNode) {
            try { this.secondarySourceNode.stop(); } catch {}
            this.secondarySourceNode.disconnect();
            this.secondarySourceNode = null;
        }
        if (this.filterNode) {
            this.filterNode.disconnect();
            this.filterNode = null;
        }
        if (this.lfoNode) {
            try { this.lfoNode.stop(); } catch {}
            this.lfoNode.disconnect();
            this.lfoNode = null;
        }
        if (this.oscLeft) {
            try { this.oscLeft.stop(); } catch {}
            this.oscLeft.disconnect();
            this.oscLeft = null;
        }
        if (this.oscRight) {
            try { this.oscRight.stop(); } catch {}
            this.oscRight.disconnect();
            this.oscRight = null;
        }
        if (this.mergerNode) {
            this.mergerNode.disconnect();
            this.mergerNode = null;
        }
        if (this.gainNode) {
            this.gainNode.disconnect();
            this.gainNode = null;
        }
        if (this.crackleInterval) {
            clearInterval(this.crackleInterval);
            this.crackleInterval = null;
        }
        this.currentType = 'none';
    }

    setVolume(value: number) {
        if (this.gainNode && this.ctx) {
            const clamped = Math.max(0, Math.min(1, value));
            this.gainNode.gain.setTargetAtTime(
                this.currentType === 'binaural' ? clamped * 0.45 : clamped,
                this.ctx.currentTime,
                0.05
            );
        }
    }

    private createNoiseBuffer(kind: 'white' | 'pink' | 'brown', seconds = 6): AudioBuffer {
        const ctx = this.ctx!;
        const sampleRate = ctx.sampleRate;
        const bufferSize = seconds * sampleRate;
        const buffer = ctx.createBuffer(1, bufferSize, sampleRate);
        const data = buffer.getChannelData(0);

        if (kind === 'white') {
            for (let i = 0; i < bufferSize; i++) {
                data[i] = (Math.random() * 2 - 1) * 0.45;
            }
        } else if (kind === 'pink') {
            let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
            for (let i = 0; i < bufferSize; i++) {
                const white = Math.random() * 2 - 1;
                b0 = 0.99886 * b0 + white * 0.0555179;
                b1 = 0.99332 * b1 + white * 0.0750759;
                b2 = 0.96900 * b2 + white * 0.1538520;
                b3 = 0.86650 * b3 + white * 0.3104856;
                b4 = 0.55000 * b4 + white * 0.5329522;
                b5 = -0.7616 * b5 - white * 0.0168980;
                data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
                b6 = white * 0.115926;
            }
        } else {
            let lastOut = 0.0;
            for (let i = 0; i < bufferSize; i++) {
                const white = Math.random() * 2 - 1;
                data[i] = (lastOut + 0.02 * white) / 1.02;
                lastOut = data[i];
                data[i] *= 3.2;
            }
        }

        // Smooth 50ms crossfade at loop boundaries to eliminate loop clicks
        const fadeSamples = Math.min(Math.floor(sampleRate * 0.05), Math.floor(bufferSize / 10));
        for (let i = 0; i < fadeSamples; i++) {
            const t = i / fadeSamples;
            const endIdx = bufferSize - fadeSamples + i;
            data[i] = data[i] * t + data[endIdx] * (1 - t);
        }

        return buffer;
    }

    playNoise(type: AmbientSoundType, volume: number) {
        this.stop();
        if (type === 'none') return;

        this.init();
        if (!this.ctx) return;
        this.currentType = type;

        this.gainNode = this.ctx.createGain();
        const clampedVol = Math.max(0, Math.min(1, volume));
        this.gainNode.gain.setValueAtTime(
            type === 'binaural' ? clampedVol * 0.45 : clampedVol,
            this.ctx.currentTime
        );
        this.gainNode.connect(this.ctx.destination);

        if (type === 'binaural') {
            // Soft 14Hz Beta binaural beats layered over a warm filtered pink-noise bed
            this.mergerNode = this.ctx.createChannelMerger(2);
            this.oscLeft = this.ctx.createOscillator();
            this.oscRight = this.ctx.createOscillator();
            const toneGain = this.ctx.createGain();
            toneGain.gain.setValueAtTime(0.16, this.ctx.currentTime);

            this.oscLeft.type = 'sine';
            this.oscRight.type = 'sine';
            this.oscLeft.frequency.setValueAtTime(200, this.ctx.currentTime);
            this.oscRight.frequency.setValueAtTime(214, this.ctx.currentTime);

            this.oscLeft.connect(this.mergerNode, 0, 0);
            this.oscRight.connect(this.mergerNode, 0, 1);
            this.mergerNode.connect(toneGain);
            toneGain.connect(this.gainNode);

            this.oscLeft.start();
            this.oscRight.start();

            const bedFilter = this.ctx.createBiquadFilter();
            bedFilter.type = 'lowpass';
            bedFilter.frequency.setValueAtTime(420, this.ctx.currentTime);
            const bedGain = this.ctx.createGain();
            bedGain.gain.setValueAtTime(0.45, this.ctx.currentTime);

            this.secondarySourceNode = this.ctx.createBufferSource();
            this.secondarySourceNode.buffer = this.createNoiseBuffer('pink', 6);
            this.secondarySourceNode.loop = true;
            this.secondarySourceNode.connect(bedFilter);
            bedFilter.connect(bedGain);
            bedGain.connect(this.gainNode);
            this.secondarySourceNode.start();
            return;
        }

        const bufferKind: 'white' | 'pink' | 'brown' =
            type === 'white' ? 'white' : type === 'pink' || type === 'rain' ? 'pink' : 'brown';

        this.sourceNode = this.ctx.createBufferSource();
        this.sourceNode.buffer = this.createNoiseBuffer(bufferKind, 6);
        this.sourceNode.loop = true;

        if (type === 'white') {
            // Smooth air-flow white noise (cuts harsh sibilance above 4.8kHz)
            this.filterNode = this.ctx.createBiquadFilter();
            this.filterNode.type = 'lowpass';
            this.filterNode.frequency.setValueAtTime(4800, this.ctx.currentTime);
            this.sourceNode.connect(this.filterNode);
            this.filterNode.connect(this.gainNode);
        } else if (type === 'ocean') {
            // Sweeping lowpass filter + amplitude LFO for natural rolling surf
            this.filterNode = this.ctx.createBiquadFilter();
            this.filterNode.type = 'lowpass';
            this.filterNode.frequency.setValueAtTime(420, this.ctx.currentTime);
            this.filterNode.Q.setValueAtTime(0.7, this.ctx.currentTime);

            const waveGain = this.ctx.createGain();
            waveGain.gain.setValueAtTime(0.55, this.ctx.currentTime);

            this.lfoNode = this.ctx.createOscillator();
            this.lfoNode.type = 'sine';
            this.lfoNode.frequency.setValueAtTime(0.09, this.ctx.currentTime);

            const filterLfoGain = this.ctx.createGain();
            filterLfoGain.gain.setValueAtTime(260, this.ctx.currentTime);
            const ampLfoGain = this.ctx.createGain();
            ampLfoGain.gain.setValueAtTime(0.28, this.ctx.currentTime);

            this.lfoNode.connect(filterLfoGain);
            filterLfoGain.connect(this.filterNode.frequency);
            this.lfoNode.connect(ampLfoGain);
            ampLfoGain.connect(waveGain.gain);

            this.sourceNode.connect(this.filterNode);
            this.filterNode.connect(waveGain);
            waveGain.connect(this.gainNode);
            this.lfoNode.start();
        } else if (type === 'rain') {
            // Warm steady rainfall bed (bandpass pink noise + soft low-end warmth)
            this.filterNode = this.ctx.createBiquadFilter();
            this.filterNode.type = 'lowpass';
            this.filterNode.frequency.setValueAtTime(3200, this.ctx.currentTime);

            const rainHighpass = this.ctx.createBiquadFilter();
            rainHighpass.type = 'highpass';
            rainHighpass.frequency.setValueAtTime(220, this.ctx.currentTime);

            const rainGain = this.ctx.createGain();
            rainGain.gain.setValueAtTime(0.75, this.ctx.currentTime);

            this.lfoNode = this.ctx.createOscillator();
            this.lfoNode.type = 'sine';
            this.lfoNode.frequency.setValueAtTime(0.14, this.ctx.currentTime);
            const lfoGain = this.ctx.createGain();
            lfoGain.gain.setValueAtTime(0.08, this.ctx.currentTime);
            this.lfoNode.connect(lfoGain);
            lfoGain.connect(rainGain.gain);
            this.lfoNode.start();

            this.sourceNode.connect(rainHighpass);
            rainHighpass.connect(this.filterNode);
            this.filterNode.connect(rainGain);
            rainGain.connect(this.gainNode);

            // Subtle natural noise-burst raindrops (no robotic oscillator beeps)
            this.crackleInterval = setInterval(() => {
                if (Math.random() > 0.45) {
                    this.playNoiseBurst(1600 + Math.random() * 1800, 0.015, 0.045);
                }
            }, 95);
        } else if (type === 'fireplace') {
            // Deep warm hearth rumble + organic filtered-noise wood crackles
            this.filterNode = this.ctx.createBiquadFilter();
            this.filterNode.type = 'lowpass';
            this.filterNode.frequency.setValueAtTime(380, this.ctx.currentTime);
            this.sourceNode.connect(this.filterNode);
            this.filterNode.connect(this.gainNode);

            this.crackleInterval = setInterval(() => {
                const rand = Math.random();
                if (rand > 0.84) {
                    this.playNoiseBurst(900 + Math.random() * 600, 0.022, 0.14);
                } else if (rand > 0.5) {
                    this.playNoiseBurst(2200 + Math.random() * 1200, 0.009, 0.06);
                }
            }, 115);
        } else {
            this.sourceNode.connect(this.gainNode);
        }

        this.sourceNode.start();
    }

    private playNoiseBurst(centerFreq: number, duration: number, burstVol: number) {
        if (!this.ctx || this.ctx.state === 'suspended') return;
        try {
            const sampleRate = this.ctx.sampleRate;
            const length = Math.max(64, Math.floor(sampleRate * duration));
            const buffer = this.ctx.createBuffer(1, length, sampleRate);
            const data = buffer.getChannelData(0);
            for (let i = 0; i < length; i++) {
                const env = Math.exp((-4 * i) / length);
                data[i] = (Math.random() * 2 - 1) * env;
            }
            const src = this.ctx.createBufferSource();
            src.buffer = buffer;

            const bp = this.ctx.createBiquadFilter();
            bp.type = 'bandpass';
            bp.frequency.setValueAtTime(centerFreq, this.ctx.currentTime);
            bp.Q.setValueAtTime(2.4, this.ctx.currentTime);

            const gain = this.ctx.createGain();
            gain.gain.setValueAtTime(burstVol * (this.gainNode?.gain.value ?? 0.5), this.ctx.currentTime);

            src.connect(bp);
            bp.connect(gain);
            gain.connect(this.ctx.destination);
            src.start();
        } catch {}
    }

    playBeep() {
        this.init();
        if (!this.ctx) return;
        try {
            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(880, this.ctx.currentTime);
            gain.gain.setValueAtTime(0.35, this.ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.01, this.ctx.currentTime + 0.6);
            osc.connect(gain);
            gain.connect(this.ctx.destination);
            osc.start();
            osc.stop(this.ctx.currentTime + 0.6);
        } catch {}
    }
}

export const focusAudioEngine = new FocusAudioEngine();
