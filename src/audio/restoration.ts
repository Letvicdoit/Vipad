/** Voice clean-up tools: hum detection, echo, breaths, mic pops and levelling. */
import { AudioData, length, toMono } from './buffer';
import { fft, hann } from './analysis';
import { applyBiquad, biquadCoeffs } from './dsp';

const db = (v: number) => (v > 1e-9 ? 20 * Math.log10(v) : -180);
const lin = (d: number) => Math.pow(10, d / 20);

/** RMS level in dB of each `hop`-sample block. */
function blockLevels(c: Float32Array, hop: number): Float32Array {
  const out = new Float32Array(Math.ceil(c.length / hop));
  for (let k = 0; k < out.length; k++) {
    const e = Math.min(c.length, (k + 1) * hop);
    let s = 0;
    for (let i = k * hop; i < e; i++) s += c[i] * c[i];
    out[k] = db(Math.sqrt(s / Math.max(1, e - k * hop)));
  }
  return out;
}

const percentile = (v: Float32Array, p: number) => {
  const s = Float32Array.from(v).sort();
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : -180;
};

/** Multiply every channel by a per-block gain (dB), interpolated so it never clicks. */
function applyBlockGain(a: AudioData, gainDb: Float32Array, hop: number): AudioData {
  const g = gainDb.map(lin);
  return {
    sampleRate: a.sampleRate,
    channels: a.channels.map((c) => {
      const o = new Float32Array(c.length);
      for (let i = 0; i < c.length; i++) {
        const x = i / hop - 0.5;
        const k = Math.max(0, Math.floor(x));
        const t = Math.max(0, Math.min(1, x - k));
        const g0 = g[Math.min(k, g.length - 1)], g1 = g[Math.min(k + 1, g.length - 1)];
        o[i] = c[i] * (g0 + (g1 - g0) * t);
      }
      return o;
    }),
  };
}

/** Mains hum frequency (50 or 60 Hz) found in the quieter parts, or 0 when there is none. */
export function detectHum(c: Float32Array, sampleRate: number): number {
  let N = 4096;
  while (N < sampleRate * 0.5) N *= 2; // fine enough to tell 50 from 60 Hz harmonics apart
  if (c.length < N) return 0;
  const frames = Math.floor(c.length / N);
  const step = Math.max(1, Math.floor(frames / 200)); // at most ~200 windows, spread over the file
  const list: { pos: number; e: number }[] = [];
  for (let f = 0; f < frames; f += step) {
    let e = 0;
    for (let i = 0; i < N; i++) e += c[f * N + i] ** 2;
    if (e > 1e-9 * N) list.push({ pos: f * N, e });
  }
  if (!list.length) return 0;
  list.sort((x, y) => x.e - y.e);
  const win = hann(N);
  const mag = new Float64Array(N / 2);
  for (const { pos } of list.slice(0, Math.max(1, Math.ceil(list.length / 4)))) {
    const re = new Float32Array(N), im = new Float32Array(N);
    for (let i = 0; i < N; i++) re[i] = c[pos + i] * win[i];
    fft(re, im);
    for (let b = 0; b < N / 2; b++) mag[b] += Math.hypot(re[b], im[b]);
  }
  const hz = sampleRate / N;
  /** How far a harmonic stands above the spectrum around it. */
  const prominence = (f: number) => {
    const b = Math.round(f / hz);
    let pk = 0;
    for (let i = b - 1; i <= b + 1; i++) pk = Math.max(pk, mag[i] ?? 0);
    const around: number[] = [];
    for (let i = Math.max(1, b - Math.round(18 / hz)); i <= b + Math.round(18 / hz); i++) if (Math.abs(i - b) > 3) around.push(mag[i] ?? 0);
    around.sort((x, y) => x - y);
    return db(pk) - db(around[around.length >> 1] || 1e-9);
  };
  const score = (f0: number) => {
    const p = [1, 2, 3, 4].map((h) => prominence(f0 * h));
    return { strong: p.filter((x) => x > 9).length, sum: p.reduce((s, x) => s + Math.max(0, x), 0) };
  };
  const s50 = score(50), s60 = score(60);
  const [f, best] = s60.sum > s50.sum ? [60, s60] as const : [50, s50] as const;
  return best.strong >= 2 ? f : 0;
}

/**
 * Late-reverberation suppression. The echo tail is predicted from the sound ~50 ms earlier, decaying at the
 * room's rate, and subtracted per frequency; the direct voice is louder than its own tail, so it stays.
 */
export function dereverb(a: AudioData, amount: number, rt60: number): AudioData {
  const N = 2048, hop = N / 4, bins = N / 2 + 1;
  const n = length(a);
  const win = hann(N);
  const delay = Math.max(2, Math.round((0.05 * a.sampleRate) / hop));
  const decay = Math.pow(10, (-6 * ((delay * hop) / a.sampleRate)) / rt60); // power decay over the delay
  const track = Math.pow(10, (-6 * (hop / a.sampleRate)) / rt60);
  const floor = lin(-6 - 18 * amount);
  return {
    sampleRate: a.sampleRate,
    channels: a.channels.map((c) => {
      const res = new Float32Array(n), norm = new Float32Array(n);
      const re = new Float32Array(N), im = new Float32Array(N);
      const gain = new Float32Array(bins).fill(1);
      const tail = new Float32Array(bins);
      const past = Array.from({ length: delay }, () => new Float32Array(bins));
      let t = 0;
      for (let pos = -N + hop; pos < n; pos += hop, t++) {
        for (let j = 0; j < N; j++) { const s = pos + j; re[j] = s >= 0 && s < n ? c[s] * win[j] : 0; im[j] = 0; }
        fft(re, im);
        const old = past[t % delay];
        for (let b = 0; b < bins; b++) {
          const pw = re[b] * re[b] + im[b] * im[b];
          tail[b] = Math.max(old[b] * decay, tail[b] * track);
          old[b] = pw;
          // subtract in power: a held vowel barely changes, a pure decaying tail drops a lot
          const want = Math.max(floor, Math.sqrt(Math.max(0, 1 - 1.3 * amount * (tail[b] / (pw + 1e-12)))));
          // open at once on new sound, close gently: avoids chirping
          gain[b] = want > gain[b] ? 0.3 * gain[b] + 0.7 * want : 0.6 * gain[b] + 0.4 * want;
          re[b] *= gain[b]; im[b] *= gain[b];
          if (b > 0 && b < N / 2) { re[N - b] *= gain[b]; im[N - b] *= gain[b]; }
        }
        fft(re, im, true);
        for (let j = 0; j < N; j++) { const s = pos + j; if (s >= 0 && s < n) { res[s] += re[j] * win[j]; norm[s] += win[j] * win[j]; } }
      }
      return res.map((v, i) => (norm[i] > 1e-6 ? v / norm[i] : 0));
    }),
  };
}

/**
 * A breath is airy (no pitch), clearly quieter than the speech, louder than the room, and lasts 0.12–0.9 s.
 * “s” and “f” sounds are airy too but shorter and louder, so they are left alone.
 */
export function reduceBreaths(a: AudioData, reductionDb: number): AudioData {
  const sr = a.sampleRate;
  const m = toMono(a).channels[0];
  const hop = Math.round(sr * 0.02);
  const lv = blockLevels(m, hop);
  const speech = percentile(lv, 0.9);
  const room = percentile(lv, 0.05);
  const lagMin = Math.floor(sr / 400), lagMax = Math.floor(sr / 75);
  const airy = Array.from(lv, (l, k) => {
    if (l > speech - 12 || l < Math.max(room + 5, speech - 45)) return false;
    // strongest repeat within the pitch range of a voice: high = voiced
    const s = k * hop, e = Math.min(m.length - lagMax, s + hop * 2);
    if (e <= s) return false;
    let en = 0;
    for (let i = s; i < e; i += 2) en += m[i] * m[i];
    let best = 0;
    for (let lag = lagMin; lag <= lagMax; lag += 2) {
      let x = 0, el = 0;
      for (let i = s; i < e; i += 2) { x += m[i] * m[i + lag]; el += m[i + lag] * m[i + lag]; }
      best = Math.max(best, x / Math.sqrt(en * el + 1e-12));
    }
    return best < 0.45;
  });
  const gain = new Float32Array(lv.length);
  for (let k = 0; k < airy.length; k++) {
    if (!airy[k]) continue;
    let e = k;
    while (e < airy.length && (airy[e] || airy[e + 1])) e++;
    const dur = ((e - k) * hop) / sr;
    if (dur >= 0.12 && dur <= 0.9) gain.fill(-reductionDb, k, e);
    k = e;
  }
  return applyBlockGain(a, gain, hop);
}

/** Hold down sudden bursts below ~150 Hz to the voice's usual low-end level; everything above is untouched. */
export function removePops(a: AudioData, strength: number): AudioData {
  const sr = a.sampleRate;
  const hop = Math.round(sr * 0.01);
  const lp = biquadCoeffs('lowpass', sr, 150);
  return {
    sampleRate: sr,
    channels: a.channels.map((c) => {
      const low = applyBiquad(c, lp);
      const lv = blockLevels(low, hop);
      const active = lv.filter((l) => l > -60);
      if (!active.length) return new Float32Array(c);
      const limit = percentile(active, 0.6) + 13 - strength;
      const gain = lv.map((_, k) => {
        const l = Math.max(lv[k - 1] ?? -180, lv[k], lv[k + 1] ?? -180); // start a block early so the attack is caught
        return Math.min(0, Math.max(-24, limit - l));
      });
      const held = applyBlockGain({ sampleRate: sr, channels: [low] }, gain, hop).channels[0];
      return c.map((v, i) => v - low[i] + held[i]);
    }),
  };
}

/**
 * Bring left and right to the same level when both carry the same sound (one mic or a mono desk recorded as
 * stereo). Real stereo, where the sides differ, is left alone.
 */
export function matchSides(a: AudioData): AudioData {
  if (a.channels.length !== 2) return a;
  const [l, r] = a.channels;
  let ll = 0, rr = 0, lr = 0;
  for (let i = 0; i < l.length; i++) { ll += l[i] * l[i]; rr += r[i] * r[i]; lr += l[i] * r[i]; }
  if (ll < 1e-9 || rr < 1e-9 || lr / Math.sqrt(ll * rr) < 0.8) return a;
  const diff = 5 * Math.log10(ll / rr); // half the difference in dB: meet in the middle
  if (Math.abs(diff) < 0.1 || Math.abs(diff) > 6) return a;
  return { sampleRate: a.sampleRate, channels: [l.map((v) => v * lin(-diff)), r.map((v) => v * lin(diff))] };
}

/** Slow automatic gain that brings each phrase to the typical speech level, and freezes during pauses. */
export function levelVoice(a: AudioData, rangeDb: number): AudioData {
  const sr = a.sampleRate;
  const hop = Math.round(sr * 0.05);
  const lv = blockLevels(toMono(a).channels[0], hop);
  const loud = percentile(lv, 0.95), quiet = percentile(lv, 0.05);
  // speech = above the midpoint between room noise and loud speech, but never more than 35 dB below it
  const gate = Math.max(loud - 35, Math.min(loud - 12, quiet + 8));
  const isSpeech = lv.map((l) => (l > gate ? 1 : 0));
  const speechLv = lv.filter((_, k) => !!isSpeech[k]);
  if (!speechLv.length) return { sampleRate: sr, channels: a.channels.map((c) => new Float32Array(c)) };
  const target = percentile(speechLv, 0.6);
  const W = 12; // ±0.6 s
  const raw = new Float32Array(lv.length);
  let last = 0;
  for (let k = 0; k < lv.length; k++) {
    let s = 0, cnt = 0;
    for (let i = Math.max(0, k - W); i <= Math.min(lv.length - 1, k + W); i++) if (isSpeech[i]) { s += 10 ** (lv[i] / 10); cnt++; }
    if (cnt >= 3) last = Math.max(-rangeDb, Math.min(rangeDb, target - 10 * Math.log10(s / cnt)));
    raw[k] = last;
  }
  const gain = raw.map((_, k) => { let s = 0, cnt = 0; for (let i = Math.max(0, k - 6); i <= Math.min(raw.length - 1, k + 6); i++) { s += raw[i]; cnt++; } return s / cnt; });
  const out = applyBlockGain(a, gain, hop);
  let pk = 0, was = 0;
  a.channels.forEach((c, ch) => { for (let i = 0; i < c.length; i++) { was = Math.max(was, Math.abs(c[i])); pk = Math.max(pk, Math.abs(out.channels[ch][i])); } });
  const cap = Math.max(0.98, was);
  return pk > cap ? { sampleRate: sr, channels: out.channels.map((c) => c.map((v) => (v * cap) / pk)) } : out;
}
