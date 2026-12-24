import { beforeAll, describe, expect, it } from 'vitest';
import { EFFECTS_BY_ID, defaultParams, Params } from '../../src/audio/effects';
import { AudioData, length } from '../../src/audio/buffer';
import { loadDenoiser, denoiseVoice } from '../../src/audio/voiceAI';
import { detectHum, matchSides } from '../../src/audio/restoration';
import { planPieces, joinPieces } from '../../src/audio/runEffect';
import { countClipped } from '../../src/audio/recorder';
import { fitPeaks, renderExport } from '../../src/audio/exporter';
import { measureLoudness } from '../../src/audio/loudness';
import { stats } from '../../src/audio/analysis';

const SR = 48000;
let seed = 1;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 1073741823.5 - 1; };
const make = (sec: number, f: (t: number, i: number) => number, sr = SR): AudioData => ({ sampleRate: sr, channels: [Float32Array.from({ length: Math.round(sec * sr) }, (_, i) => f(i / sr, i))] });
/** Buzzy, syllable-like sound with a moving pitch and formants: enough like speech for the engine to keep it. */
const talk = (t: number) => {
  const syl = Math.max(0, Math.sin(2 * Math.PI * 3 * t)) ** 0.5 * (t % 3 < 2 ? 1 : 0);
  const ph = 2 * Math.PI * (130 * t + 6 * Math.sin(2 * Math.PI * 0.7 * t));
  let v = 0;
  for (let h = 1; h < 25; h++) { const f = 130 * h; v += Math.sin(ph * h) * (Math.exp(-(((f - 600) / 300) ** 2)) + 0.5 * Math.exp(-(((f - 1700) / 400) ** 2)) + 0.05); }
  return v * syl * 0.12;
};
const rms = (a: AudioData, from: number, to: number, ch = 0) => stats({ sampleRate: a.sampleRate, channels: [a.channels[ch].slice(from * a.sampleRate, to * a.sampleRate)] }).rmsDb;
const run = (id: string, a: AudioData, p: Params = {}) => EFFECTS_BY_ID[id].apply(a, { ...defaultParams(EFFECTS_BY_ID[id]), ...p });

describe('Clean Voice (AI)', () => {
  beforeAll(loadDenoiser);
  const noisy = make(6, (t) => talk(t) + rnd() * 0.05);

  it('pushes noise in the pauses far down and keeps the voice level', () => {
    const out = denoiseVoice(noisy, 60);
    expect(rms(noisy, 2.3, 2.9) - rms(out, 2.3, 2.9)).toBeGreaterThan(25);
    expect(Math.abs(rms(noisy, 0.5, 2) - rms(out, 0.5, 2))).toBeLessThan(4);
  });
  it('keeps the timing: output lines up with the input sample for sample', () => {
    const out = denoiseVoice(noisy, 60).channels[0], x = noisy.channels[0];
    let best = -Infinity, at = 0;
    for (let lag = -1200; lag <= 1200; lag += 10) { let s = 0; for (let i = 30000; i < 80000; i += 3) s += x[i] * out[i + lag]; if (s > best) { best = s; at = lag; } }
    expect(Math.abs(at)).toBeLessThanOrEqual(20);
  });
  it('keeps length and rate at 44.1 kHz stereo and ends at the chosen loudness', () => {
    const m = make(5.0001, (t) => talk(t) + rnd() * 0.02, 44100).channels[0];
    const out = run('cleanVoice', { sampleRate: 44100, channels: [m, m.map((v) => v * 0.8)] });
    expect([out.sampleRate, out.channels.length, length(out)]).toEqual([44100, 2, m.length]);
    expect(measureLoudness(out).integrated).toBeCloseTo(-16, 0);
  });
  it('strength limits how far the noise goes down', () => {
    const drop = rms(noisy, 2.3, 2.9) - rms(denoiseVoice(noisy, 12), 2.3, 2.9);
    expect(drop).toBeGreaterThan(8);
    expect(drop).toBeLessThan(13);
  });
  it('processing in pieces matches processing in one go', () => {
    const n = length(noisy), plan = planPieces(n, 2, 2 * SR);
    expect(plan[1].start).toBe(plan[0].end);
    const parts = plan.map((p) => denoiseVoice({ sampleRate: SR, channels: [noisy.channels[0].slice(p.from, p.end)] }, 30));
    const joined = joinPieces(parts, plan, n, 960), whole = denoiseVoice(noisy, 30);
    const diff = { sampleRate: SR, channels: [joined.channels[0].map((v, i) => v - whole.channels[0][i])] };
    expect(rms(diff, 0, 6)).toBeLessThan(rms(whole, 0, 6) - 20);
  });
});

describe('clean-up tools', () => {
  it('finds 50 Hz and 60 Hz hum, and none in clean noise', () => {
    for (const f of [50, 60]) expect(detectHum(make(5, (t) => rnd() * 0.01 + 0.02 * Math.sin(2 * Math.PI * f * t) + 0.01 * Math.sin(4 * Math.PI * f * t) + 0.01 * Math.sin(6 * Math.PI * f * t)).channels[0], SR)).toBe(f);
    expect(detectHum(make(5, () => rnd() * 0.05).channels[0], SR)).toBe(0);
  });
  it('Echo Remover shortens a decaying tail but keeps the direct sound', () => {
    const wet = make(3, (t) => { const u = t % 1; return u < 0.2 ? 0.4 * Math.sin(2 * Math.PI * 440 * t) : 0.4 * 0.5 * rnd() * Math.exp((-6.9 * (u - 0.2)) / 0.8); });
    const out = run('dereverb', wet);
    expect(rms(wet, 1.35, 1.7) - rms(out, 1.35, 1.7)).toBeGreaterThan(4);
    expect(rms(wet, 1.02, 1.18) - rms(out, 1.02, 1.18)).toBeLessThan(2);
  });
  it('Breath Reducer turns down an airy gap between words, not the words', () => {
    const a = make(6, (t) => talk(t) + (t % 3 > 2.3 && t % 3 < 2.7 ? rnd() * 0.02 : rnd() * 0.0003));
    const out = run('breaths', a);
    expect(rms(a, 2.4, 2.6) - rms(out, 2.4, 2.6)).toBeGreaterThan(10);
    expect(rms(a, 0, 2) - rms(out, 0, 2)).toBeLessThan(0.5);
  });
  it('Mic Pop Remover holds down a thump and leaves the voice band alone', () => {
    const pop = (t: number) => (t > 1 && t < 1.06 ? 0.8 * Math.sin(2 * Math.PI * 50 * t) : 0);
    const a = make(3, (t) => 0.1 * Math.sin(2 * Math.PI * 1000 * t) + 0.02 * Math.sin(2 * Math.PI * 110 * t) + pop(t));
    const out = run('pops', a);
    expect(rms(a, 1, 1.06) - rms(out, 1, 1.06)).toBeGreaterThan(6);
    expect(Math.abs(rms(a, 2, 2.9) - rms(out, 2, 2.9))).toBeLessThan(0.3);
  });
  it('Balance Loud Audio evens out loud and quiet speech, matches the sides and lands on target', () => {
    const m = make(18, (t) => talk(t) * (t < 9 ? 1.6 : 0.35) + rnd() * 0.0005).channels[0];
    const a = { sampleRate: SR, channels: [m, m.map((v) => v * 0.7)] };
    const out = run('balance', a);
    const gap = (x: AudioData) => rms(x, 3, 5) - rms(x, 12, 14);
    expect(gap(a)).toBeGreaterThan(12);
    expect(gap(out)).toBeLessThan(5);
    expect(Math.abs(rms(out, 3, 5, 0) - rms(out, 3, 5, 1))).toBeLessThan(0.3);
    expect(measureLoudness(out).integrated).toBeCloseTo(-16, 0);
    expect(measureLoudness(out).truePeak).toBeLessThan(-0.5);
  });
  it('real stereo is not rebalanced', () => {
    const a = { sampleRate: SR, channels: [make(1, () => rnd() * 0.3).channels[0], make(1, () => rnd() * 0.15).channels[0]] };
    expect(matchSides(a)).toBe(a);
  });
  it('De-clipper does not make a heavily clipped file much quieter', () => {
    const a = make(1, (t) => Math.max(-1, Math.min(1, 8 * Math.sin(2 * Math.PI * 200 * t))));
    expect(stats(a).rmsDb - stats(run('declip', a)).rmsDb).toBeLessThan(5);
  });
});

describe('too-loud protection', () => {
  it('counts flat tops as clipping, not single peaks', () => {
    expect(countClipped(Float32Array.from([0, 1, 0, 0.5, 1, 1, 0]))).toBe(0);
    expect(countClipped(Float32Array.from([0, 1, 1, 1, 1, 0, -1, -1, -1]))).toBe(7);
  });
  it('export turns audio over 0 dB down instead of chopping it, except in float WAV', async () => {
    const hot = make(0.2, (t) => 1.8 * Math.sin(2 * Math.PI * 300 * t));
    expect(fitPeaks(make(0.1, () => 0.9)).reducedDb).toBe(0);
    const o = { format: 'wav', bitrate: 192, sampleRate: 'keep', channels: 'keep' } as const;
    const w16 = await renderExport(hot, { ...o, bitDepth: 16 });
    expect(w16.reducedDb).toBeGreaterThan(5);
    expect(countClipped(w16.audio.channels[0])).toBe(0);
    expect((await renderExport(hot, { ...o, bitDepth: 32 })).reducedDb).toBe(0);
  });
});
