import { AudioData } from './buffer';
import { AutoLevel } from './autoLevel';

export interface RecorderOptions {
  deviceId?: string;
  channels: 1 | 2;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
  /** Record from an existing stream (e.g. Vipad Link guests) instead of opening a microphone. */
  stream?: MediaStream;
  /** Microphone volume (1 = unchanged). Read for every block, so it can be moved while recording. */
  volume?: () => number;
  /** Let Vipad manage the volume, starting from `volume`. Also read for every block. */
  autoVolume?: () => boolean;
}

/** Scale a block, gliding from the previous volume so moving the slider does not click. */
export function applyVolume(chs: Float32Array[], from: number, to: number): Float32Array[] {
  if (from === 1 && to === 1) return chs;
  return chs.map((c) => {
    const step = (to - from) / c.length;
    return c.map((v, i) => v * (from + step * (i + 1)));
  });
}

const CLIP_LEVEL = 0.985;
/** Samples inside runs of 3 or more at full scale: a single full-scale peak is harmless, a flat top is distortion. */
export function countClipped(c: Float32Array): number {
  let total = 0, run = 0;
  for (let i = 0; i <= c.length; i++) {
    if (i < c.length && Math.abs(c[i]) >= CLIP_LEVEL) run++;
    else { if (run >= 3) total += run; run = 0; }
  }
  return total;
}

const WORKLET = `
class VipadCapture extends AudioWorkletProcessor {
  constructor() { super(); this.on = true; this.port.onmessage = (e) => { if (e.data === 'stop') this.on = false; }; }
  process(inputs) {
    const input = inputs[0];
    if (input && input.length) this.port.postMessage(input.map((c) => c.slice(0)));
    return this.on;
  }
}
registerProcessor('vipad-capture', VipadCapture);
`;

/**
 * Microphone recorder capturing raw float PCM (lossless) via AudioWorklet,
 * with ScriptProcessor fallback for older WebViews.
 */
export class Recorder {
  private ownsStream = true;
  ctx: AudioContext | null = null;
  analyser: AnalyserNode | null = null;
  stream: MediaStream | null = null;
  private node: AudioWorkletNode | ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private chunks: Float32Array[][] = [];
  private frames = 0;
  paused = false;
  peak = 0;
  /** Samples kept so far, and how many of them were chopped flat because the input was too loud. */
  private clippedFrames = 0;
  /** When the input last overloaded (performance.now()), 0 = never in this take. */
  overloadAt = 0;
  /** True when the sound reached Vipad already distorted, false when only Vipad's microphone volume pushed it over. */
  overloadAtInput = false;
  numCh: number = 2;
  /** Microphone volume in use right now (1 = unchanged). */
  volumeNow = 1;
  /** Per-channel instantaneous input level (0..1) for meters. */
  levels: number[] = [0, 0];
  /** Live waveform: per channel, interleaved [min,max] per PEAK_BLOCK frames. */
  livePeaks: Float32Array[] = [];
  peakCount = 0;
  static PEAK_BLOCK = 128;
  private acc: { n: number; mn: number[]; mx: number[] } = { n: 0, mn: [], mx: [] };
  deviceLabel = '';
  /** Sound-activated recording: only keep audio while the input is above `gateDb` (with a short hold). */
  gateDb: number | null = null;
  gateHoldSec = 1;
  /** True while sound-activated recording is waiting for sound. */
  waiting = false;
  private sinceLoud = Infinity;

  static async devices(): Promise<MediaDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === 'audioinput');
  }

  get sampleRate() {
    return this.ctx?.sampleRate ?? 48000;
  }

  /** Share of the take (0..1) that was recorded too loud. */
  get overload() {
    return this.frames ? Math.min(1, this.clippedFrames / this.frames) : 0;
  }

  get seconds() {
    return this.frames / this.sampleRate;
  }

  async start(opts: RecorderOptions) {
    this.ownsStream = !opts.stream;
    if (opts.stream) this.stream = opts.stream;
    else if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone access is not available in this browser (a secure https:// connection is required).');
    else this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: opts.deviceId ? { exact: opts.deviceId } : undefined,
        channelCount: { ideal: opts.channels },
        echoCancellation: opts.echoCancellation,
        noiseSuppression: opts.noiseSuppression,
        autoGainControl: opts.autoGainControl,
      },
    });
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new Ctor();
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.source.connect(this.analyser);
    this.numCh = opts.channels;
    this.chunks = [];
    this.drained = 0;
    this.frames = 0;
    this.clippedFrames = 0;
    this.overloadAt = 0;
    this.overloadAtInput = false;
    this.paused = false;

    this.deviceLabel = this.stream.getAudioTracks()[0]?.label ?? '';
    this.livePeaks = Array.from({ length: this.numCh }, () => new Float32Array(8192));
    this.peakCount = 0;
    this.acc = { n: 0, mn: Array(this.numCh).fill(1), mx: Array(this.numCh).fill(-1) };
    this.levels = Array(this.numCh).fill(0);

    let volume = opts.volume?.() ?? 1;
    let auto: AutoLevel | null = null;
    this.volumeNow = volume;
    const onData = (raw: Float32Array[]) => {
      // turning the volume down cannot repair sound that arrived distorted, so that is checked first
      let rawPk = 0;
      for (const c of raw) for (let i = 0; i < c.length; i++) rawPk = Math.max(rawPk, Math.abs(c[i]));
      const rawFlat = rawPk >= CLIP_LEVEL ? Math.max(...raw.map(countClipped)) : 0;
      let chs: Float32Array[];
      if (opts.autoVolume?.()) {
        auto ??= new AutoLevel(volume);
        chs = auto.process(raw, this.sampleRate);
        volume = auto.volume;
      } else {
        auto = null;
        const next = opts.volume?.() ?? 1;
        chs = applyVolume(raw, volume, next);
        volume = next;
      }
      this.volumeNow = volume;
      let pk = 0;
      for (let ch = 0; ch < this.numCh; ch++) {
        const c = chs[Math.min(ch, chs.length - 1)];
        let l = 0;
        for (let i = 0; i < c.length; i++) l = Math.max(l, Math.abs(c[i]));
        this.levels[ch] = l;
        pk = Math.max(pk, l);
      }
      this.peak = Math.max(pk, this.peak * 0.9);
      const flat = Math.max(rawFlat, pk >= CLIP_LEVEL ? Math.max(...chs.map(countClipped)) : 0);
      if (flat) {
        // keep saying "at the input" while warnings follow each other: that is the one to fix first
        const recent = this.overloadAt > 0 && performance.now() - this.overloadAt < 4000;
        this.overloadAtInput = rawFlat > 0 || (recent && this.overloadAtInput);
        this.overloadAt = performance.now();
      }
      if (this.paused) return;
      if (this.gateDb !== null) {
        const len = chs[0]?.length ?? 0;
        if (rawPk >= Math.pow(10, this.gateDb / 20)) this.sinceLoud = 0;
        else this.sinceLoud += len;
        this.waiting = this.sinceLoud > this.gateHoldSec * this.sampleRate;
        if (this.waiting) return;
      }
      const frame: Float32Array[] = [];
      for (let ch = 0; ch < this.numCh; ch++) frame.push(chs[Math.min(ch, chs.length - 1)]);
      this.chunks.push(frame);
      this.frames += frame[0].length;
      this.clippedFrames += flat;
      this.accumulatePeaks(frame);
    };

    try {
      if (!this.ctx.audioWorklet) throw new Error('no worklet');
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
      await this.ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const node = new AudioWorkletNode(this.ctx, 'vipad-capture', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: opts.channels, channelCountMode: 'explicit' });
      node.port.onmessage = (e) => onData(e.data as Float32Array[]);
      this.source.connect(node);
      this.node = node;
    } catch {
      const sp = this.ctx.createScriptProcessor(4096, opts.channels, opts.channels);
      sp.onaudioprocess = (e) => {
        const chs: Float32Array[] = [];
        for (let i = 0; i < e.inputBuffer.numberOfChannels; i++) chs.push(new Float32Array(e.inputBuffer.getChannelData(i)));
        onData(chs);
      };
      const mute = this.ctx.createGain();
      mute.gain.value = 0;
      this.source.connect(sp);
      sp.connect(mute);
      mute.connect(this.ctx.destination);
      this.node = sp;
    }
  }

  private drained = 0;

  /** Incrementally build min/max peaks so the live waveform costs O(new audio) per frame. */
  private accumulatePeaks(frame: Float32Array[]) {
    const B = Recorder.PEAK_BLOCK;
    const a = this.acc;
    const len = frame[0].length;
    for (let i = 0; i < len; i++) {
      for (let ch = 0; ch < this.numCh; ch++) {
        const v = frame[ch][i];
        if (v < a.mn[ch]) a.mn[ch] = v;
        if (v > a.mx[ch]) a.mx[ch] = v;
      }
      if (++a.n === B) {
        if ((this.peakCount + 1) * 2 > this.livePeaks[0].length) {
          this.livePeaks = this.livePeaks.map((p) => {
            const g = new Float32Array(p.length * 2);
            g.set(p);
            return g;
          });
        }
        for (let ch = 0; ch < this.numCh; ch++) {
          this.livePeaks[ch][this.peakCount * 2] = a.mn[ch];
          this.livePeaks[ch][this.peakCount * 2 + 1] = a.mx[ch];
          a.mn[ch] = 1;
          a.mx[ch] = -1;
        }
        this.peakCount++;
        a.n = 0;
      }
    }
  }

  /** Return audio captured since the previous drain (for crash-safe incremental saving). */
  drain(): Float32Array[] | null {
    const pending = this.chunks.slice(this.drained);
    if (!pending.length) return null;
    this.drained = this.chunks.length;
    const n = pending.reduce((s, f) => s + f[0].length, 0);
    const out = Array.from({ length: this.numCh }, () => new Float32Array(n));
    let off = 0;
    for (const f of pending) {
      for (let ch = 0; ch < this.numCh; ch++) out[ch].set(f[ch], off);
      off += f[0].length;
    }
    return out;
  }

  pause() { this.paused = true; }
  resume() { this.paused = false; }

  /** Stop and return the recorded audio. */
  async stop(): Promise<AudioData> {
    if (this.node instanceof AudioWorkletNode) this.node.port.postMessage('stop');
    this.node?.disconnect();
    this.source?.disconnect();
    if (this.ownsStream) this.stream?.getTracks().forEach((t) => t.stop());
    const sr = this.sampleRate;
    await this.ctx?.close();
    const channels = Array.from({ length: this.numCh }, () => new Float32Array(this.frames));
    let off = 0;
    for (const frame of this.chunks) {
      for (let ch = 0; ch < this.numCh; ch++) channels[ch].set(frame[ch], off);
      off += frame[0].length;
    }
    this.chunks = [];
    this.ctx = null;
    this.analyser = null;
    return { sampleRate: sr, channels };
  }

  /** Cancel without keeping audio. */
  async cancel() {
    await this.stop();
  }
}
