const db = (v: number) => Math.pow(10, v / 20);

/** Average level a voice is brought to, and the highest peak that is let through. */
const TARGET = db(-20);
const CEILING = db(-3);
const MIN_GAIN = 0.1;
const MAX_GAIN = 8;
/** Room noise is never raised above this. */
const MAX_NOISE = db(-36);
const UP_DB_PER_SEC = 8;
const DOWN_DB_PER_SEC = 30;
const BUCKETS = 6;
const BUCKET_SEC = 0.5;

/**
 * Automatic microphone volume: turns a loud voice down and a quiet one up while recording.
 * Pauses and steady background noise leave the volume alone, so silence is not pumped up into hiss.
 */
export class AutoLevel {
  /** Slow volume that follows the voice. */
  private gain: number;
  /** Fast reduction that catches sudden peaks. */
  private limit = 1;
  private power = 0;
  private voice = 0;
  /** Quietest level in each of the last few half seconds: together they give the background noise. */
  private lows: number[] = [Infinity];
  private bucketAge = 0;
  private age = 0;

  constructor(start = 1) {
    this.gain = Math.min(MAX_GAIN, Math.max(MIN_GAIN, start));
  }

  /** Volume in use right now (1 = unchanged). */
  get volume() {
    return this.gain * this.limit;
  }

  process(chs: Float32Array[], sampleRate: number): Float32Array[] {
    const n = chs[0]?.length ?? 0;
    if (!n) return chs;
    const dt = n / sampleRate;
    let p = 0;
    for (const c of chs) {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += c[i] * c[i];
      p = Math.max(p, sum / n);
    }
    this.power += (p - this.power) * (1 - Math.exp(-dt / 0.03));
    this.age += dt;
    const from = this.gain;
    if (this.age > 0.1) this.follow(Math.sqrt(this.power), dt);

    const recover = 1 - Math.exp(-1 / (0.25 * sampleRate));
    const out = chs.map(() => new Float32Array(n));
    for (let i = 0; i < n; i++) {
      const g = from + ((this.gain - from) * (i + 1)) / n;
      let peak = 0;
      for (const c of chs) peak = Math.max(peak, Math.abs(c[i]));
      this.limit += (1 - this.limit) * recover;
      if (peak * g * this.limit > CEILING) this.limit = CEILING / (peak * g);
      for (let ch = 0; ch < chs.length; ch++) out[ch][i] = chs[ch][i] * g * this.limit;
    }
    return out;
  }

  private follow(level: number, dt: number) {
    this.bucketAge += dt;
    if (this.bucketAge > BUCKET_SEC) {
      this.bucketAge = 0;
      this.lows.push(Infinity);
      if (this.lows.length > BUCKETS) this.lows.shift();
    }
    this.lows[this.lows.length - 1] = Math.min(this.lows[this.lows.length - 1], level);
    const noise = Math.min(...this.lows);
    const speaking = level > db(-62) && level > noise * db(10);
    const tooLoud = level * this.gain > TARGET * db(4);
    // the most the voice may be raised before the room itself becomes audible
    const noiseCap = Math.max(1, MAX_NOISE / Math.max(noise, 1e-7));
    if (!speaking && !tooLoud) {
      // a fan that starts can pass for a voice at first: undo that raise once it proves steady
      if (this.gain > noiseCap) this.gain = Math.max(noiseCap, this.gain * db(-UP_DB_PER_SEC * dt));
      return;
    }

    this.voice = this.voice ? this.voice + (level - this.voice) * (1 - Math.exp(-dt / (level > this.voice ? 0.15 : 0.8))) : level;
    const want = Math.min(MAX_GAIN, noiseCap, Math.max(MIN_GAIN, TARGET / this.voice));
    this.gain = want > this.gain ? Math.min(want, this.gain * db(UP_DB_PER_SEC * dt)) : Math.max(want, this.gain * db(-DOWN_DB_PER_SEC * dt));
  }
}
