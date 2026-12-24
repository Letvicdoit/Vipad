/// <reference lib="webworker" />
import { AudioData } from './buffer';
import { ExportOptions, renderExport } from './exporter';

self.onmessage = async (e: MessageEvent<{ audio: AudioData; options: ExportOptions }>) => {
  const post = (self as unknown as Worker).postMessage.bind(self) as (m: unknown) => void;
  try {
    const { blob, ext, reducedDb } = await renderExport(e.data.audio, e.data.options, (progress) => post({ progress }));
    post({ done: { blob, ext, reducedDb } });
  } catch (err) {
    post({ error: String((err as Error)?.message ?? err) });
  }
};
