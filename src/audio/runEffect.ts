import { AudioData, length, slice } from './buffer';
import { EFFECTS_BY_ID, EffectContext, Params } from './effects';

interface Job { worker: Worker; resolve: (a: AudioData) => void; reject: (e: Error) => void; onProgress?: (p: number) => void }
let main: Worker | null = null;
let seq = 0;
const pending = new Map<number, Job>();

function spawn(): Worker | null {
  try {
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e) => {
      const { id, ok, error, progress, sampleRate, channels } = e.data;
      const p = pending.get(id);
      if (!p) return;
      if (progress !== undefined) return p.onProgress?.(progress);
      pending.delete(id);
      if (ok) p.resolve({ sampleRate, channels });
      else p.reject(new Error(error));
    };
    w.onerror = () => {
      if (main === w) main = null;
      // never leave the editor waiting for a worker that died
      for (const [id, p] of pending) if (p.worker === w) { pending.delete(id); p.reject(new Error('Processing stopped unexpectedly. The file may be too long for this device’s memory.')); }
    };
    return w;
  } catch {
    return null;
  }
}

function send(w: Worker, effectId: string, a: AudioData, params: Params, ctx: EffectContext, phase?: 'stage' | 'finish'): Promise<AudioData> {
  const id = ++seq;
  const channels = a.channels.map((c) => new Float32Array(c));
  return new Promise((resolve, reject) => {
    pending.set(id, { worker: w, resolve, reject, onProgress: ctx.onProgress });
    w.postMessage({ id, effectId, phase, params, sampleRate: a.sampleRate, channels, profile: ctx.profile }, channels.map((c) => c.buffer));
  });
}

/** Seconds of earlier audio each piece hears first, so the AI has settled before its part starts. */
const LEAD_SEC = 2;
const MIN_PIECE_SEC = 15;

export interface Piece { from: number; start: number; end: number }

/** Cut `n` samples into `count` back-to-back pieces, each with a lead-in taken from the audio before it. */
export function planPieces(n: number, count: number, lead: number): Piece[] {
  return Array.from({ length: count }, (_, i) => {
    const start = Math.floor((i * n) / count);
    return { from: Math.max(0, start - lead), start, end: Math.floor(((i + 1) * n) / count) };
  });
}

/** Join processed pieces, cross-fading each one in over `fade` samples of its lead-in. */
export function joinPieces(parts: AudioData[], plan: Piece[], n: number, fade: number): AudioData {
  const out = parts[0].channels.map(() => new Float32Array(n));
  parts.forEach((part, i) => {
    const { from, start } = plan[i];
    part.channels.forEach((c, ch) => {
      const o = out[ch];
      o.set(c.subarray(start - from), start);
      for (let k = Math.max(from, start - fade); k < start; k++) {
        const t = (k - (start - fade)) / fade;
        o[k] = o[k] * (1 - t) + c[k - from] * t;
      }
    });
  });
  return { sampleRate: parts[0].sampleRate, channels: out };
}

/** Slow effects: process pieces on several cores at once, then finish on the joined audio. */
async function runSplit(effectId: string, a: AudioData, params: Params, ctx: EffectContext, count: number): Promise<AudioData> {
  const n = length(a);
  const plan = planPieces(n, count, LEAD_SEC * a.sampleRate);
  const crew = plan.map(() => spawn()).filter((w): w is Worker => !!w);
  try {
    if (crew.length < count) throw new Error('Background processing is not available');
    const done = plan.map(() => 0);
    const parts = await Promise.all(plan.map((p, i) => send(crew[i], effectId, slice(a, { start: p.from, end: p.end }), params, {
      onProgress: (x) => { done[i] = x; ctx.onProgress?.(done.reduce((s, v) => s + v, 0) / count); },
    }, 'stage')));
    return await send(crew[0], effectId, joinPieces(parts, plan, n, Math.round(0.02 * a.sampleRate)), params, {}, 'finish');
  } finally {
    crew.forEach((w) => w.terminate());
    for (const [id, p] of pending) if (crew.includes(p.worker)) pending.delete(id);
  }
}

/** Run an effect off the main thread (falls back to the main thread if workers are unavailable). */
export async function runEffect(effectId: string, a: AudioData, params: Params, ctx: EffectContext = {}): Promise<AudioData> {
  main ??= spawn();
  const fx = EFFECTS_BY_ID[effectId];
  if (!main) {
    await fx.prepare?.();
    return fx.apply(a, params, ctx);
  }
  if (fx.split) {
    const cores = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 2) - 1));
    const count = Math.min(cores, Math.floor(length(a) / a.sampleRate / MIN_PIECE_SEC));
    if (count > 1) return runSplit(effectId, a, params, ctx, count);
  }
  return send(main, effectId, a, params, ctx);
}
