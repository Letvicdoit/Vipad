/**
 * AI voice denoiser: RNNoise (BSD, see public/third-party-licenses.txt), a small recurrent network trained to separate speech from noise.
 * It runs fully on the device. The engine is a lazy chunk with its WebAssembly embedded, so it also
 * works offline, in the desktop app (file://) and inside the Android / iOS shells.
 */
import { AudioData, length } from './buffer';
import { resampleHQ } from './resample';

interface Engine {
  HEAPF32: Float32Array;
  _malloc(bytes: number): number;
  _free(ptr: number): void;
  _rnnoise_create(model: number): number;
  _rnnoise_destroy(state: number): void;
  _rnnoise_process_frame(state: number, out: number, input: number): number;
}

export const ENGINE_RATE = 48000;
const FRAME = 480;
/** The engine's output lags its input by two frames. */
const DELAY = FRAME * 2;

let engine: Engine | null = null;

export async function loadDenoiser(): Promise<void> {
  if (engine) return;
  const { default: create } = await import('@jitsi/rnnoise-wasm/dist/rnnoise-sync.js');
  engine = create() as Engine;
}

function sameSignal(a: Float32Array, b: Float32Array): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Remove background noise. `strengthDb` is how far the noise is pushed down: a trace of the original stays
 * underneath at that level, which sounds more natural than dead silence and protects very quiet words.
 */
export function denoiseVoice(input: AudioData, strengthDb: number, onProgress?: (p: number) => void): AudioData {
  if (!engine) throw new Error('The voice cleaner is not loaded yet. Try again.');
  const E = engine;
  const n0 = length(input);
  if (!n0) return input;
  const a = resampleHQ(input, ENGINE_RATE);
  const n = length(a);
  const keep = strengthDb >= 60 ? 0 : Math.pow(10, -strengthDb / 20);
  const ptr = E._malloc(FRAME * 4);
  const out: Float32Array[] = [];
  try {
    a.channels.forEach((c, ch) => {
      if (ch && sameSignal(c, a.channels[0])) { out.push(new Float32Array(out[0])); return; }
      const o = new Float32Array(n);
      const st = E._rnnoise_create(0);
      for (let pos = 0; pos < n + DELAY; pos += FRAME) {
        const heap = E.HEAPF32;
        for (let j = 0; j < FRAME; j++) heap[ptr / 4 + j] = (c[pos + j] ?? 0) * 32768;
        E._rnnoise_process_frame(st, ptr, ptr);
        const res = E.HEAPF32;
        for (let j = 0; j < FRAME; j++) {
          const t = pos + j - DELAY;
          if (t >= 0 && t < n) o[t] = (res[ptr / 4 + j] / 32768) * (1 - keep) + c[t] * keep;
        }
        if (onProgress && (pos / FRAME) % 200 === 0) onProgress((ch + pos / n) / a.channels.length);
      }
      E._rnnoise_destroy(st);
      out.push(o);
    });
  } finally {
    E._free(ptr);
  }
  const back = resampleHQ({ sampleRate: ENGINE_RATE, channels: out }, input.sampleRate);
  // resampling can round the length by a sample: the edit must keep the timeline exactly
  return { sampleRate: input.sampleRate, channels: back.channels.map((c) => { if (c.length === n0) return c; const o = new Float32Array(n0); o.set(c.subarray(0, n0)); return o; }) };
}
