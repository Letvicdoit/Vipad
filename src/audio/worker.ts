/// <reference lib="webworker" />
import { EFFECTS_BY_ID, Params } from './effects';

export interface EffectJob { id: number; effectId: string; phase?: 'stage' | 'finish'; params: Params; sampleRate: number; channels: Float32Array[]; profile?: { sampleRate: number; channels: Float32Array[] } }

self.onmessage = async (e: MessageEvent<EffectJob>) => {
  const { id, effectId, phase, params, sampleRate, channels, profile } = e.data;
  const post = (self as unknown as Worker).postMessage.bind(self) as Worker['postMessage'];
  try {
    const fx = EFFECTS_BY_ID[effectId];
    if (phase !== 'finish') await fx.prepare?.();
    const run = phase ? fx.split![phase] : fx.apply;
    const out = run({ sampleRate, channels }, params, { profile, onProgress: (progress) => post({ id, progress }) });
    post({ id, ok: true, sampleRate: out.sampleRate, channels: out.channels }, [...new Set(out.channels.map((c) => c.buffer))]);
  } catch (err) {
    post({ id, ok: false, error: String((err as Error)?.message ?? err) });
  }
};
