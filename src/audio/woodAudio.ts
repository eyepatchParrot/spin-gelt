/**
 * Physically-informed acoustic synthesizer for a wooden dreidel spinning,
 * precessing, and clattering on a solid mahogany dining tabletop.
 *
 * Three physical layers:
 * 1. Continuous wood-grain tip friction & mahogany board resonance (band-limited
 *    micro-stick-slip grain bed modulated by rotation phase & tilt — zero air hiss,
 *    zero metronome clicks).
 * 2. Precession rim-graze chatter as the dreidel leans into its final wobble.
 * 3. Tight, dry, inharmonic hardwood-on-mahogany impact knocks (non-octave ratios
 *    with rapid damping and band-limited contact transients — zero synth tones).
 */

export class WoodSpinAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private roomWarmthFilter: BiquadFilterNode | null = null;

  // Continuous spinning friction bed nodes
  private spinBedBuffer: AudioBuffer | null = null;
  private spinSource: AudioBufferSourceNode | null = null;
  private spinLowpass: BiquadFilterNode | null = null;
  private spinBodyFormant: BiquadFilterNode | null = null;
  private spinGain: GainNode | null = null;

  // Pre-rendered impulse buffers
  private knockBuffers: AudioBuffer[] = [];
  private grazeBuffers: AudioBuffer[] = [];

  private isMuted = false;
  private isRunning = false;
  private lastClackTime = 0;
  private lastGrazeTime = 0;
  private wobblePhase = 0;
  private lastUpdateMs = 0;

  public unlock(): void {
    if (typeof window === 'undefined') return;

    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      this.ctx = new AudioCtx();
      this.setupGraph();
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  public setMuted(muted: boolean): void {
    this.isMuted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.92, this.ctx.currentTime, 0.03);
    }
  }

  public getMuted(): boolean {
    return this.isMuted;
  }

  /**
   * Generates a seamless looping buffer of micro-stick-slip wooden tip friction
   * passed through a 3-mode mahogany tabletop resonator bank (strictly <= 1.45 kHz).
   */
  private createWoodSpinBedBuffer(sampleRate: number): AudioBuffer {
    const durationSec = 1.6;
    const length = Math.floor(sampleRate * durationSec);
    const buffer = this.ctx!.createBuffer(1, length, sampleRate);
    const raw = new Float32Array(length);

    let seed = 0x51a7f391;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    // Place ~260 organic rounded wood-grain slip swells per second (2.5-6.5ms) for calm natural glide
    const pulseCount = Math.floor(durationSec * 260);
    for (let p = 0; p < pulseCount; p++) {
      const start = Math.floor(rand() * length);
      const width = Math.max(16, Math.floor((0.0024 + rand() * 0.004) * sampleRate));
      const amp = (0.3 + rand() * 0.7) * (rand() > 0.5 ? 1 : -1);
      for (let j = 0; j < width; j++) {
        const idx = (start + j) % length;
        const win = Math.sin((Math.PI * j) / width);
        raw[idx] += amp * win * win;
      }
    }

    // Two-pass biquad resonant mahogany slab filter bank (warm wooden body, zero air hiss)
    const ch = buffer.getChannelData(0);
    const modes = [
      { f: 158, r: 0.968, g: 0.46 },
      { f: 292, r: 0.96, g: 0.34 },
      { f: 520, r: 0.942, g: 0.18 },
      { f: 860, r: 0.915, g: 0.08 },
    ];

    const s1 = new Float32Array(modes.length);
    const s2 = new Float32Array(modes.length);
    const a1 = modes.map((m) => -2 * m.r * Math.cos((2 * Math.PI * m.f) / sampleRate));
    const a2 = modes.map((m) => m.r * m.r);

    // Run 2 full cycles so the loop boundary is completely seamless (zero wrap click)
    let lpState = 0;
    const lpAlpha = Math.exp((-2 * Math.PI * 1380) / sampleRate);

    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < length; i++) {
        const x = raw[i];
        let sum = 0;
        for (let m = 0; m < modes.length; m++) {
          const y = x - a1[m] * s1[m] - a2[m] * s2[m];
          s2[m] = s1[m];
          s1[m] = y;
          sum += (y - s2[m]) * 0.055 * modes[m].g;
        }
        lpState = lpAlpha * lpState + (1 - lpAlpha) * sum;
        if (pass === 1) {
          ch[i] = Math.tanh(lpState * 0.85);
        }
      }
    }

    // Normalize comfortably to ~0.48 peak so gain staging stays smooth
    let peak = 0;
    for (let i = 0; i < length; i++) {
      const a = Math.abs(ch[i]);
      if (a > peak) peak = a;
    }
    if (peak > 0.001) {
      const norm = 0.48 / peak;
      for (let i = 0; i < length; i++) ch[i] *= norm;
    }

    return buffer;
  }

  /**
   * Generates a dry hardwood impact buffer using band-limited wood-crush transients
   * and strictly non-octave inharmonic wood modes with natural damping.
   */
  private createWoodImpactBuffer(
    sampleRate: number,
    durationSec: number,
    baseFreq: number,
    dampingScale: number,
    transientAmp: number,
    seedInit: number
  ): AudioBuffer {
    const length = Math.max(1, Math.floor(sampleRate * durationSec));
    const buffer = this.ctx!.createBuffer(1, length, sampleRate);
    const ch = buffer.getChannelData(0);

    let seed = seedInit >>> 0;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296 - 0.5;
    };

    // Bandpass filter state for the 2ms dry wood-grain contact transient (no high-freq plastic click)
    const fc = 1120 + (seedInit % 280);
    const r = 0.84;
    const bpA1 = -2 * r * Math.cos((2 * Math.PI * fc) / sampleRate);
    const bpA2 = r * r;
    let bp1 = 0;
    let bp2 = 0;

    // Strictly non-octave solid hardwood modal ratios
    const modes = [
      { freq: baseFreq * 0.72, amp: 0.24, decay: 76 * dampingScale },   // Heavy mahogany slab thump
      { freq: baseFreq * 1.0, amp: 0.42, decay: 108 * dampingScale },   // Primary dreidel body knock
      { freq: baseFreq * 1.74, amp: 0.34, decay: 148 * dampingScale },  // Cross-grain hardwood mode
      { freq: baseFreq * 2.79, amp: 0.21, decay: 205 * dampingScale },  // Shoulder wood resonance
      { freq: baseFreq * 4.18, amp: 0.11, decay: 290 * dampingScale },  // Crisp edge snap
      { freq: baseFreq * 6.05, amp: 0.05, decay: 410 * dampingScale },  // Dry bark/grain click
    ];

    // Pre-track phase with subtle 1.5ms Hertzian compression stiffness settle (+3.5% -> 0%)
    const phases = new Float64Array(modes.length);
    const twoPiOverSr = (2 * Math.PI) / sampleRate;

    for (let i = 0; i < length; i++) {
      const t = i / sampleRate;

      // Band-limited wooden contact impulse (decays within ~2.5ms)
      const tapEnv = Math.exp(-t / 0.00075);
      const rawNoise = rand() * 2.0 * tapEnv;
      const bpY = rawNoise - bpA1 * bp1 - bpA2 * bp2;
      bp2 = bp1;
      bp1 = bpY;
      const contactCrack = (bpY - bp2) * 0.38 * transientAmp;

      const stiffnessShift = 1 + 0.035 * Math.exp(-t / 0.0014);
      const onset = Math.min(1, t / 0.00065);

      let modalSum = 0;
      for (let m = 0; m < modes.length; m++) {
        const mode = modes[m];
        phases[m] += twoPiOverSr * mode.freq * stiffnessShift;
        modalSum += Math.sin(phases[m]) * mode.amp * Math.exp(-mode.decay * t);
      }

      // Fade cleanly to zero in final 6ms
      const tailFade = t > durationSec - 0.006 ? Math.max(0, (durationSec - t) / 0.006) : 1;
      ch[i] = Math.tanh((contactCrack + modalSum * onset) * 1.15) * tailFade;
    }

    return buffer;
  }

  private setupGraph(): void {
    if (!this.ctx) return;

    const ctx = this.ctx;

    this.roomWarmthFilter = ctx.createBiquadFilter();
    this.roomWarmthFilter.type = 'lowpass';
    this.roomWarmthFilter.frequency.value = 4600;
    this.roomWarmthFilter.Q.value = 0.65;

    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -13;
    this.compressor.knee.value = 14;
    this.compressor.ratio.value = 3.2;
    this.compressor.attack.value = 0.002;
    this.compressor.release.value = 0.085;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.isMuted ? 0 : 0.92;

    this.roomWarmthFilter.connect(this.compressor);
    this.compressor.connect(this.masterGain);
    this.masterGain.connect(ctx.destination);

    const sr = ctx.sampleRate;

    // 1. Pre-render continuous wood-grain spin bed
    this.spinBedBuffer = this.createWoodSpinBedBuffer(sr);
    this.spinLowpass = ctx.createBiquadFilter();
    this.spinLowpass.type = 'lowpass';
    this.spinLowpass.frequency.value = 780;
    this.spinLowpass.Q.value = 0.8;

    this.spinBodyFormant = ctx.createBiquadFilter();
    this.spinBodyFormant.type = 'peaking';
    this.spinBodyFormant.frequency.value = 235;
    this.spinBodyFormant.Q.value = 2.2;
    this.spinBodyFormant.gain.value = 6.5;

    this.spinGain = ctx.createGain();
    this.spinGain.gain.value = 0;

    this.spinBodyFormant.connect(this.spinLowpass);
    this.spinLowpass.connect(this.spinGain);
    this.spinGain.connect(this.roomWarmthFilter);

    // 2. 6 distinct dry solid-wood table knock variations (~56ms)
    this.knockBuffers = [0, 1, 2, 3, 4, 5].map((idx) => {
      const base = 186 + (idx - 2.5) * 9.5;
      return this.createWoodImpactBuffer(sr, 0.056, base, 1.0, 0.95, 1931 + idx * 719);
    });

    // 3. 4 softer rim-graze chatter buffers (~32ms, higher damping for edge wobble taps)
    this.grazeBuffers = [0, 1, 2, 3].map((idx) => {
      const base = 248 + (idx - 1.5) * 14;
      return this.createWoodImpactBuffer(sr, 0.034, base, 1.65, 0.58, 8411 + idx * 503);
    });
  }

  private ensureSpinSourceRunning(): void {
    if (!this.ctx || !this.spinBedBuffer || !this.spinBodyFormant) return;
    if (this.spinSource) return;

    const src = this.ctx.createBufferSource();
    src.buffer = this.spinBedBuffer;
    src.loop = true;
    src.playbackRate.value = 1.0;
    src.connect(this.spinBodyFormant);
    src.start(this.ctx.currentTime);
    this.spinSource = src;
  }

  public startSpin(): void {
    this.unlock();
    this.ensureSpinSourceRunning();
    this.isRunning = true;
    this.wobblePhase = 0;
    this.lastUpdateMs = performance.now();
  }

  private playBuffer(
    buffer: AudioBuffer,
    gainVal: number,
    playbackRate = 1,
    lowpassHz?: number
  ): void {
    if (!this.ctx || !this.roomWarmthFilter || this.isMuted) return;

    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = playbackRate;

    const gain = this.ctx.createGain();
    gain.gain.value = Math.max(0.004, Math.min(1.0, gainVal));

    if (lowpassHz) {
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = lowpassHz;
      src.connect(lp);
      lp.connect(gain);
    } else {
      src.connect(gain);
    }

    gain.connect(this.roomWarmthFilter);
    src.start(now);
  }

  /**
   * Updates continuous wood-on-wood friction resonance and precession rim-chatter from live physics.
   */
  public updateFromPhysics(params: {
    spinRate: number;
    tipSpeed: number;
    tiltAngle: number;
    isTipTouching: boolean;
    isSettled: boolean;
  }): void {
    if (!this.ctx || !this.isRunning || this.isMuted) return;

    const now = this.ctx.currentTime;
    if (params.isSettled) {
      this.stopAll();
      return;
    }

    const nowMs = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastUpdateMs) / 1000));
    this.lastUpdateMs = nowMs;

    if (!params.isTipTouching || params.spinRate < 0.8) {
      if (this.spinGain) {
        this.spinGain.gain.setTargetAtTime(0, now, 0.025);
      }
      return;
    }

    this.ensureSpinSourceRunning();

    const speedNorm = Math.min(1, params.spinRate / 58);
    const wanderNorm = Math.min(1, params.tipSpeed * 1.4);
    const tiltNorm = Math.min(1, params.tiltAngle * 1.5);

    // Calm precession cadence (~1.8-4.2 wobbles/sec), only audible once dreidel leans
    const wobbleFreqHz = 1.8 + tiltNorm * 2.4;
    this.wobblePhase += wobbleFreqHz * Math.PI * 2 * dt;
    const subtleWobbleMod = 1 + 0.16 * tiltNorm * Math.sin(this.wobblePhase);

    const targetBedGain =
      (0.042 + speedNorm * 0.095 + wanderNorm * 0.08 + tiltNorm * 0.1) * subtleWobbleMod;

    if (this.spinGain && this.spinLowpass && this.spinBodyFormant && this.spinSource) {
      this.spinGain.gain.setTargetAtTime(targetBedGain, now, 0.035);
      this.spinLowpass.frequency.setTargetAtTime(
        340 + speedNorm * 580 + tiltNorm * 160,
        now,
        0.04
      );
      this.spinBodyFormant.frequency.setTargetAtTime(168 + speedNorm * 65, now, 0.045);
      this.spinSource.playbackRate.setTargetAtTime(
        0.58 + speedNorm * 0.32 + wanderNorm * 0.06,
        now,
        0.045
      );
    }

    // Soft wooden rim-graze taps only when visibly leaning near the table (~3-5 taps/sec)
    if (params.tiltAngle > 0.34 && params.spinRate > 1.8) {
      if (this.wobblePhase >= Math.PI * 2) {
        this.wobblePhase %= Math.PI * 2;
        if (now - this.lastGrazeTime >= 0.16 && this.grazeBuffers.length > 0) {
          this.lastGrazeTime = now;
          const buf = this.grazeBuffers[Math.floor(Math.random() * this.grazeBuffers.length)];
          const grazeAmp = 0.055 + Math.min(0.18, (params.tiltAngle - 0.32) * 0.4);
          this.playBuffer(buf, grazeAmp, 0.92 + Math.random() * 0.1, 1350);
        }
      }
    } else {
      this.wobblePhase %= Math.PI * 2;
    }
  }

  /**
   * Triggers a dry, solid hardwood-on-mahogany knock when the dreidel lands, bounces, or clatters to rest.
   */
  public triggerWoodImpact(intensity: number, pitchJitter = 0): void {
    if (!this.ctx || this.knockBuffers.length === 0 || this.isMuted) return;

    const now = this.ctx.currentTime;
    if (now - this.lastClackTime < 0.022) return;
    this.lastClackTime = now;

    const amp = Math.max(0.05, Math.min(0.95, intensity));
    const buf = this.knockBuffers[Math.floor(Math.random() * this.knockBuffers.length)];
    const rate = 0.94 + amp * 0.1 + pitchJitter * 0.06;

    this.playBuffer(buf, amp * 0.85, rate);
  }

  public stopAll(): void {
    this.isRunning = false;
    if (this.spinGain && this.ctx) {
      this.spinGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.025);
    }
  }

  public dispose(): void {
    this.stopAll();
    try {
      this.spinSource?.stop();
      this.spinSource?.disconnect();
      void this.ctx?.close();
    } catch {
      // ignore
    }
    this.spinSource = null;
    this.ctx = null;
  }
}
