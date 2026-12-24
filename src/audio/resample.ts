import { AudioData, length } from './buffer';

/**
 * High-quality sample-rate conversion.
 * Downsampling: windowed-sinc (Blackman) low-pass at the new Nyquist, so content above it can't alias.
 * Upsampling: 4-point cubic Hermite interpolation (smooth, no new frequency content).
 */
export function resampleHQ(a: AudioData, target: number, onProgress?: (p: number) => void): AudioData {
  const src = a.sampleRate;
  if (src === target || length(a) === 0) return { sampleRate: target, channels: a.channels.map((c) => new Float32Array(c)) };
  const n = length(a);
  const ratio = src / target;
  const outLen = Math.max(1, Math.round(n / ratio));
  if (ratio < 1) {
    return {
      sampleRate: target,
      channels: a.channels.map((c, ch) => {
        const out = new Float32Array(outLen);
        const at = (i: number) => c[i < 0 ? 0 : i >= n ? n - 1 : i];
        for (let k = 0; k < outLen; k++) {
          if (onProgress && k % 262144 === 0) onProgress((ch + k / outLen) / a.channels.length);
          const pos = k * ratio;
          const i = Math.floor(pos);
          const t = pos - i;
          const y0 = at(i - 1), y1 = at(i), y2 = at(i + 1), y3 = at(i + 2);
          const c1 = 0.5 * (y2 - y0);
          const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
          const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
          out[k] = ((c3 * t + c2) * t + c1) * t + y1;
        }
        return out;
      }),
    };
  }
  const ZERO_CROSSINGS = 12;
  const cutoff = 0.95 / ratio;
  const half = Math.ceil(ZERO_CROSSINGS * ratio);
  const sinc = (x: number) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));
  return {
    sampleRate: target,
    channels: a.channels.map((c, ch) => {
      const out = new Float32Array(outLen);
      for (let k = 0; k < outLen; k++) {
        if (onProgress && k % 65536 === 0) onProgress((ch + k / outLen) / a.channels.length);
        const center = k * ratio;
        const i0 = Math.ceil(center - half);
        const i1 = Math.floor(center + half);
        let acc = 0;
        let wsum = 0;
        for (let i = i0; i <= i1; i++) {
          const d = i - center;
          const w = 0.42 + 0.5 * Math.cos((Math.PI * d) / half) + 0.08 * Math.cos((2 * Math.PI * d) / half);
          const h = cutoff * sinc(cutoff * d) * w;
          wsum += h;
          if (i >= 0 && i < n) acc += c[i] * h;
        }
        out[k] = wsum ? acc / wsum : 0;
      }
      return out;
    }),
  };
}
