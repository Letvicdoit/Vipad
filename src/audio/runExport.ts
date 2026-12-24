import { AudioData } from './buffer';
import { ExportOptions, FORMATS, renderExport } from './exporter';

export interface Encoded { blob: Blob; ext: string; reducedDb: number }

function inWorker(audio: AudioData, options: ExportOptions, onProgress?: (p: number) => void): Promise<Encoded> {
  return new Promise<Encoded>((resolve, reject) => {
    const w = new Worker(new URL('./exportWorker.ts', import.meta.url), { type: 'module' });
    const end = (finish: () => void) => { w.terminate(); finish(); };
    w.onmessage = (e: MessageEvent<{ progress?: number; done?: Encoded; error?: string }>) => {
      const { progress, done, error } = e.data;
      if (progress !== undefined) onProgress?.(progress);
      else if (done) end(() => resolve(done));
      else end(() => reject(new Error(error)));
    };
    w.onerror = () => end(() => reject(new Error('Background encoding stopped')));
    try {
      w.postMessage({ audio, options });
    } catch (e) {
      end(() => reject(e as Error)); // not enough memory for a copy
    }
  });
}

/**
 * Encode without freezing the window, so progress can be drawn while it runs.
 * MP3, WAV, FLAC… are encoded in a worker. The browser's own codecs (Opus, AAC) already work in the background.
 */
export async function encodeAudio(audio: AudioData, options: ExportOptions, onProgress?: (p: number) => void): Promise<Encoded> {
  if (!FORMATS[options.format].platform) {
    try {
      return await inWorker(audio, options, onProgress);
    } catch {
      // no workers, or too little memory for a second copy: encode here instead, which reports any real error
    }
  }
  return renderExport(audio, options, onProgress);
}
