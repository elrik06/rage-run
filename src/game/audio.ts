// Web Audio API procedural SFX engine — zero external assets.

class SoundEngine {
  private ctx: AudioContext | null = null;
  private muted = false;

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(val: boolean): void {
    this.muted = val;
  }

  public toggleMute(): boolean {
    this.muted = !this.muted;
    return this.muted;
  }

  private ensureContext(): AudioContext | null {
    if (this.muted) return null;
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public unlock(): void {
    this.ensureContext();
  }

  private tone(
    freqStart: number,
    freqEnd: number,
    duration: number,
    type: OscillatorType,
    volume: number,
    delay = 0,
  ): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(30, freqStart), now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(30, freqEnd), now + duration);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  private noise(duration: number, volume: number, filterFreq = 900): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const sampleCount = Math.floor(ctx.sampleRate * duration);
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = filterFreq;

    const gain = ctx.createGain();
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    source.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    source.start(now);
    source.stop(now + duration + 0.02);
  }

  public jump(): void {
    this.tone(240, 560, 0.11, 'triangle', 0.12);
  }

  public doubleJump(): void {
    this.tone(360, 790, 0.12, 'sine', 0.12);
    this.tone(520, 920, 0.08, 'triangle', 0.08, 0.02);
  }

  public land(): void {
    this.noise(0.06, 0.07, 420);
  }

  public dash(): void {
    this.noise(0.12, 0.14, 1600);
    this.tone(420, 140, 0.13, 'sawtooth', 0.08);
  }

  public bounce(): void {
    this.tone(180, 760, 0.18, 'sine', 0.15);
    this.tone(260, 920, 0.14, 'triangle', 0.09, 0.03);
  }

  public bump(): void {
    this.tone(190, 72, 0.11, 'square', 0.11);
    this.noise(0.07, 0.1, 700);
  }

  public death(): void {
    this.noise(0.18, 0.18, 1200);
    this.tone(280, 75, 0.24, 'sawtooth', 0.14);
    this.tone(160, 55, 0.28, 'square', 0.08, 0.04);
  }

  public crumble(): void {
    this.noise(0.14, 0.09, 550);
    this.tone(150, 80, 0.12, 'triangle', 0.06);
  }

  public spikeTrap(): void {
    this.tone(920, 220, 0.09, 'sawtooth', 0.11);
  }

  public fakeGoal(): void {
    // Classic comedic descending "wah-wah"
    this.tone(360, 320, 0.18, 'sawtooth', 0.11, 0);
    this.tone(310, 250, 0.28, 'sawtooth', 0.12, 0.18);
  }

  public checkpoint(): void {
    this.tone(523, 523, 0.09, 'triangle', 0.12, 0);
    this.tone(659, 659, 0.09, 'triangle', 0.12, 0.08);
    this.tone(784, 784, 0.18, 'triangle', 0.12, 0.16);
  }

  public countdown(isGo: boolean): void {
    if (isGo) {
      this.tone(660, 880, 0.26, 'triangle', 0.16);
      this.tone(440, 880, 0.22, 'sine', 0.09);
    } else {
      this.tone(392, 392, 0.12, 'triangle', 0.13);
    }
  }

  public victory(): void {
    const notes = [523, 659, 784, 1046];
    notes.forEach((n, i) => {
      this.tone(n, n, i === notes.length - 1 ? 0.36 : 0.11, 'triangle', 0.14, i * 0.09);
    });
  }

  public emote(): void {
    this.tone(480, 620, 0.07, 'sine', 0.06);
  }
}

export const sound = new SoundEngine();
