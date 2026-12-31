import { describe, expect, it } from 'vitest';
import { AutoLevel } from '../../src/audio/autoLevel';

const SR = 48000;
/** Speech-like sound: syllables with short pauses over a quiet room. */
function speech(sec: number, amp: number, noise = 0.0005, from = 0) {
  const out = new Float32Array(sec * SR);
  let seed = 7;
  for (let i = 0; i < out.length; i++) {
    const t = i / SR + from;
    seed = (seed * 16807) % 2147483647;
    const syllable = t % 1.5 > 1.1 ? 0 : Math.max(0, Math.sin(2 * Math.PI * 4 * t));
    out[i] = amp * syllable * Math.sin(2 * Math.PI * 180 * t) + noise * ((seed / 2147483647) * 2 - 1);
  }
  return out;
}
function run(a: AutoLevel, input: Float32Array, block = 128) {
  const out = new Float32Array(input.length);
  for (let i = 0; i + block <= input.length; i += block) out.set(a.process([input.slice(i, i + block)], SR)[0], i);
  return out;
}
const peak = (c: Float32Array, a = 0, b = c.length / SR) => c.subarray(a * SR, b * SR).reduce((m, v) => Math.max(m, Math.abs(v)), 0);

describe('automatic microphone volume', () => {
  it('turns a quiet voice up and a loud one down to a similar level', () => {
    const quiet = run(new AutoLevel(), speech(10, 0.05));
    const loud = run(new AutoLevel(), speech(10, 0.95));
    expect(peak(quiet, 6)).toBeGreaterThan(0.15);
    expect(peak(loud, 6)).toBeLessThan(0.5);
    expect(peak(loud, 6) / peak(quiet, 6)).toBeLessThan(2);
  });

  it('never lets a sudden shout reach the distortion level', () => {
    const a = new AutoLevel();
    run(a, speech(8, 0.04));
    expect(a.volume).toBeGreaterThan(3);
    const shout = run(a, speech(3, 0.95));
    expect(peak(shout)).toBeLessThanOrEqual(0.71);
  });

  it('recovers when the voice becomes quiet again', () => {
    const a = new AutoLevel();
    run(a, speech(5, 0.9));
    const low = a.volume;
    run(a, speech(8, 0.05));
    expect(a.volume).toBeGreaterThan(low * 4);
  });

  it('leaves pauses and steady background noise alone', () => {
    const a = new AutoLevel();
    run(a, speech(8, 0));
    run(a, speech(8, 0, 0.02));
    expect(a.volume).toBeLessThan(1.5);
    const b = new AutoLevel();
    run(b, speech(6, 0.05));
    const before = b.volume;
    run(b, speech(6, 0));
    expect(b.volume).toBeCloseTo(before, 1);
  });

  it('does not raise a noisy room into loud hiss', () => {
    const a = new AutoLevel();
    run(a, speech(10, 0.05, 0.008));
    expect(0.008 * a.volume).toBeLessThan(0.03);
  });

  it('works the same with large blocks and keeps stereo balance', () => {
    const a = new AutoLevel();
    run(a, speech(8, 0.05), 4096);
    expect(a.volume).toBeGreaterThan(2);
    const l = speech(1, 0.4), r = l.map((v) => v / 2);
    const [x, y] = a.process([l, r], SR);
    for (let i = 0; i < x.length; i += 997) expect(y[i]).toBeCloseTo(x[i] / 2, 4);
  });
});
