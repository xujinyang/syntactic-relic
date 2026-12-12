const PENTATONIC_HZ = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25, 783.99, 880.0];

export class SoundSynth {
  private ctx: AudioContext | null = null;
  public muted = false;
  private bgmTimer: number | null = null;
  private bgmStep = 0;

  private ensureContext(): AudioContext | null {
    if (this.muted) return null;
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public unlock(): void {
    this.ensureContext();
  }

  public toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.muted) {
      this.stopAmbient();
    }
    return this.muted;
  }

  private playTone(
    freq: number,
    duration: number,
    type: OscillatorType = 'triangle',
    gainPeak = 0.14,
    slideToFreq?: number,
    delaySec = 0,
  ): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime + delaySec;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (slideToFreq) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideToFreq), now + duration);
      }
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(gainPeak, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    } catch {
      // Safe no-op in restricted/headless contexts
    }
  }

  private playNoise(duration: number, gainPeak = 0.09, bandpassHz = 1200): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      const len = Math.max(1, Math.floor(ctx.sampleRate * duration));
      const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      }
      const src = ctx.createBufferSource();
      src.buffer = buffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = bandpassHz;

      const gain = ctx.createGain();
      const now = ctx.currentTime;
      gain.gain.setValueAtTime(gainPeak, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      src.start(now);
    } catch {
      // Safe no-op
    }
  }

  public playClick(): void {
    this.playTone(540, 0.055, 'sine', 0.08, 760);
  }

  public playCompileSwap(): void {
    this.playTone(392, 0.07, 'triangle', 0.1, 523.25, 0);
    this.playTone(587.33, 0.11, 'sine', 0.11, 783.99, 0.05);
  }

  public playMove(): void {
    this.playTone(210, 0.07, 'triangle', 0.09, 310);
  }

  public playStrike(): void {
    this.playNoise(0.09, 0.12, 1600);
    this.playTone(280, 0.12, 'sawtooth', 0.11, 95);
  }

  public playRuleTrigger(chainDepth: number): void {
    const idx = Math.min(PENTATONIC_HZ.length - 1, Math.max(0, chainDepth - 1));
    const hz = PENTATONIC_HZ[idx];
    this.playTone(hz, 0.14, 'triangle', 0.12, hz * 1.25);
    this.playTone(hz * 1.5, 0.12, 'sine', 0.06, hz * 1.5, 0.03);
  }

  public playArc(): void {
    this.playNoise(0.11, 0.09, 2800);
    this.playTone(880, 0.12, 'sawtooth', 0.07, 420);
  }

  public playBeam(reflected = false): void {
    const base = reflected ? 740 : 520;
    this.playTone(base, 0.22, 'sawtooth', 0.11, reflected ? 1480 : 190);
    this.playTone(base * 0.5, 0.24, 'triangle', 0.09, 120);
  }

  public playWallSlam(): void {
    this.playTone(130, 0.2, 'sine', 0.2, 42);
    this.playNoise(0.14, 0.14, 480);
  }

  public playShield(): void {
    this.playTone(330, 0.12, 'sine', 0.1, 660);
    this.playTone(495, 0.14, 'triangle', 0.07, 740, 0.04);
  }

  public playHeal(): void {
    this.playTone(440, 0.12, 'sine', 0.09, 554, 0);
    this.playTone(554, 0.16, 'sine', 0.09, 659, 0.07);
  }

  public playEnemyDeath(): void {
    this.playNoise(0.18, 0.14, 900);
    this.playTone(360, 0.14, 'square', 0.09, 110, 0);
    this.playTone(523.25, 0.16, 'triangle', 0.08, 783.99, 0.06);
  }

  public playPlayerHit(): void {
    this.playTone(150, 0.18, 'sawtooth', 0.15, 65);
    this.playNoise(0.12, 0.12, 650);
  }

  public playVictory(): void {
    const notes = [392, 493.88, 587.33, 783.99, 987.77];
    notes.forEach((n, i) => this.playTone(n, 0.24, 'triangle', 0.11, n * 1.02, i * 0.09));
  }

  public playDefeat(): void {
    const notes = [329.63, 293.66, 246.94, 196.0];
    notes.forEach((n, i) => this.playTone(n, 0.26, 'sawtooth', 0.09, n * 0.94, i * 0.11));
  }

  public startAmbient(): void {
    if (this.muted || this.bgmTimer !== null || typeof window === 'undefined') return;
    const bassSeq = [65.41, 65.41, 73.42, 82.41, 65.41, 98.0, 82.41, 73.42];
    this.bgmTimer = window.setInterval(() => {
      if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
      const hz = bassSeq[this.bgmStep % bassSeq.length];
      this.bgmStep += 1;
      this.playTone(hz, 0.36, 'sine', 0.032, hz * 1.005);
      if (this.bgmStep % 2 === 0) {
        const arp = PENTATONIC_HZ[(this.bgmStep / 2) % 5];
        this.playTone(arp, 0.18, 'triangle', 0.018);
      }
    }, 480);
  }

  public stopAmbient(): void {
    if (this.bgmTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(this.bgmTimer);
      this.bgmTimer = null;
    }
  }
}
