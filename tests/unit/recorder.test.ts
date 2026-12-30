import { describe, expect, it } from 'vitest';
import { applyVolume } from '../../src/audio/recorder';

describe('microphone volume', () => {
  const block = [new Float32Array(128).fill(0.4), new Float32Array(128).fill(-0.2)];

  it('leaves the sound untouched at 100%', () => {
    expect(applyVolume(block, 1, 1)).toBe(block);
  });

  it('makes both channels quieter or louder without changing the original', () => {
    const half = applyVolume(block, 0.5, 0.5);
    expect(half[0][0]).toBeCloseTo(0.2);
    expect(half[1][127]).toBeCloseTo(-0.1);
    expect(applyVolume(block, 2, 2)[0][64]).toBeCloseTo(0.8);
    expect(block[0][0]).toBeCloseTo(0.4);
  });

  it('glides to a new volume so moving the slider does not click', () => {
    const [c] = applyVolume(block, 1, 0);
    expect(c[0]).toBeGreaterThan(0.39);
    expect(c[127]).toBeCloseTo(0);
    for (let i = 1; i < c.length; i++) expect(Math.abs(c[i] - c[i - 1])).toBeLessThan(0.01);
  });
});
