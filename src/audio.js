/**
 * RetroAudio — tiny 8-bit square-wave sound effects.
 *
 * The AudioContext is created lazily on the first sound call (which in practice
 * happens from a user gesture such as a click or key press), so the module is
 * safe to import during page load.
 */

export class RetroAudio {
  constructor() {
    this.muted = false;
    this.ctx = null;
    this.master = null;
  }

  /** Toggle mute and return the new state. */
  toggleMute() {
    this.muted = !this.muted;
    if (this.muted && this.ctx && this.ctx.state === 'running') {
      this.ctx.suspend().catch(() => {});
    } else if (!this.muted) {
      this._ensureContext();
    }
    return this.muted;
  }

  /** Crisp blip: higher pitch when a cell is born/alive, lower when it dies. */
  playToggle(alive) {
    if (this.muted) return;
    const freq = alive ? 880 : 330;
    this._tone({ freq, duration: 0.07, gain: 0.16, type: 'square' });
  }

  /** Subtle tick whose pitch scales gently with the population. */
  playStep(population) {
    if (this.muted) return;
    const pop = Number.isFinite(population) ? Math.max(0, population) : 0;
    const freq = 220 + Math.min(pop, 500) * 0.9; // ~220 Hz .. ~670 Hz
    this._tone({ freq, duration: 0.025, gain: 0.05, type: 'square' });
  }

  /** Three-note ascending arpeggio chime for stamping a pattern. */
  playStamp() {
    if (this.muted) return;
    const notes = [523.25, 659.25, 783.99]; // C5, E5, G5
    notes.forEach((freq, i) => {
      this._tone({
        freq,
        duration: 0.08,
        gain: 0.12,
        type: 'square',
        delay: i * 0.06,
      });
    });
  }

  /** Short descending sweep for clearing the board. */
  playClear() {
    if (this.muted) return;
    this._tone({
      freq: 660,
      endFreq: 110,
      duration: 0.22,
      gain: 0.14,
      type: 'square',
    });
  }

  /**
   * Schedule a single enveloped tone.
   * @private
   */
  _tone({ freq, endFreq = null, duration = 0.08, gain = 0.1, type = 'square', delay = 0 }) {
    const ctx = this._ensureContext();
    if (!ctx || !this.master) return;

    const start = ctx.currentTime + delay;
    const end = start + duration;

    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(1, endFreq), end);
    }

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(gain, start + 0.006);
    env.gain.exponentialRampToValueAtTime(0.0001, end);

    osc.connect(env);
    env.connect(this.master);

    osc.start(start);
    osc.stop(end + 0.02);

    osc.onended = () => {
      osc.disconnect();
      env.disconnect();
    };
  }

  /** Lazily create/resume the AudioContext. Returns null if unsupported. */
  _ensureContext() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    const Ctor =
      typeof window !== 'undefined'
        ? window.AudioContext || window.webkitAudioContext
        : null;
    if (!Ctor) return null;

    try {
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.5;
      this.master.connect(this.ctx.destination);
    } catch {
      this.ctx = null;
      this.master = null;
      return null;
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }

    return this.ctx;
  }
}

export default RetroAudio;
