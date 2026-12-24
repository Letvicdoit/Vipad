import { describe, it, expect } from 'vitest';
import { ExportFormat, renderExport } from '../../src/audio/exporter';
import { encodeProject, decodeProject } from '../../src/app/project';

const tone = (sr: number, sec: number) => {
  const c = Float32Array.from({ length: Math.round(sr * sec) }, (_, i) => 0.4 * Math.sin((2 * Math.PI * 440 * i) / sr));
  return { sampleRate: sr, channels: [c, c.slice()] };
};
const rises = (p: number[]) => p.every((v, i) => v >= 0 && v <= 1 && (i === 0 || v >= p[i - 1]));

describe('save progress', () => {
  for (const format of ['mp3', 'wav', 'flac', 'aiff', 'au', 'raw'] as ExportFormat[]) {
    for (const sampleRate of ['keep', 32000] as const) {
      it(`${format} reports rising progress (sample rate: ${sampleRate})`, async () => {
        const seen: number[] = [];
        await renderExport(tone(48000, 25), { format, bitDepth: 16, bitrate: 128, sampleRate, channels: 'keep', encoding: 'pcm' }, (p) => seen.push(p));
        expect(new Set(seen).size).toBeGreaterThan(3);
        expect(rises(seen)).toBe(true);
        expect(seen.at(-1)).toBeGreaterThan(0.7);
      });
    }
  }

  it('a project reports progress up to the end and is not changed by it', async () => {
    const seen: number[] = [];
    const audio = tone(48000, 10);
    const bytes = await encodeProject({ kind: 'file', activeIndex: 0, session: null, docs: [{ name: 'x', audio, markers: [], selection: null, cursor: 0, zoom: null, scroll: 0, view: 'wave' }] }, '', (p) => seen.push(p));
    expect(seen.length).toBeGreaterThan(10);
    expect(rises(seen)).toBe(true);
    expect(seen.at(-1)).toBe(1);
    const back = await decodeProject(bytes, () => 'id');
    expect(back.docs[0].audio.channels[0]).toEqual(audio.channels[0]);
  });
});
