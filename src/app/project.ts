/**
 * Vipad project files (.vipad).
 *
 * A .vipad file keeps a recording exactly as you left it so it can be edited later and exported to any format:
 * lossless 32-bit float audio plus markers, selection, cursor and view — or a whole multitrack session.
 *
 * Layout (v2, binary):
 *   0  "VIPADPRJ"            8-byte magic
 *   8  u8 version (2)
 *   9  u8 flags              bit 0 = payload is gzip-compressed
 *  10  u16 reserved
 *  12  payload: u32 LE header length · UTF-8 JSON header · audio blobs (planar float32 little-endian)
 *
 * Version 1 files (JSON with base64 WAV, written by Vipad ≤ 1.5) are still opened.
 */
import { AudioData } from '../audio/buffer';
import { Session } from '../audio/mixer';
import { decodeWav } from '../audio/wav';

export const PROJECT_EXT = '.vipad';
const MAGIC = 'VIPADPRJ';
const VERSION = 2;

export interface ProjectMarker { pos: number; label: string }
export interface ProjectDoc {
  name: string;
  audio: AudioData;
  markers: ProjectMarker[];
  selection: { start: number; end: number } | null;
  cursor: number;
  zoom: number | null;
  scroll: number;
  view: 'wave' | 'spectral';
}
export interface ProjectData {
  /** 'file': one recording · 'session': the multitrack mix · 'project': every open tab and the multitrack session */
  kind: 'file' | 'session' | 'project';
  docs: ProjectDoc[];
  session: Session | null;
  activeIndex: number;
  appVersion?: string;
  savedAt?: string;
}

type BlobRef = { offset: number; frames: number };
interface Header {
  format: 'vipad-project';
  version: 2;
  kind: ProjectData['kind'];
  app: string;
  appVersion: string;
  savedAt: string;
  activeIndex: number;
  docs: (Omit<ProjectDoc, 'audio'> & { sampleRate: number; channels: BlobRef[] })[];
  session: null | {
    sampleRate: number;
    tracks: { name: string; volumeDb: number; pan: number; mute: boolean; solo: boolean; clips: { name: string; start: number; gainDb: number; sampleRate: number; channels: BlobRef[] }[] }[];
  };
}

const littleEndian = new Uint8Array(new Float32Array([1]).buffer)[3] === 0x3f;

/** Hand out bytes piece by piece as they are used up, pausing now and then so the window can redraw. */
function inPieces(bytes: Uint8Array, onProgress: (p: number) => void): ReadableStream<Uint8Array> {
  const PIECE = 256 * 1024;
  let at = 0;
  let drawn = performance.now();
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      onProgress(at / bytes.length);
      if (at >= bytes.length) return c.close();
      if (performance.now() - drawn > 50) {
        await new Promise((r) => setTimeout(r, 0));
        drawn = performance.now();
      }
      c.enqueue(bytes.subarray(at, at + PIECE));
      at = Math.min(bytes.length, at + PIECE);
    },
  }, { highWaterMark: 0 });
}

async function gzip(bytes: Uint8Array, mode: 'compress' | 'decompress', onProgress?: (p: number) => void): Promise<Uint8Array> {
  const Ctor = mode === 'compress' ? globalThis.CompressionStream : globalThis.DecompressionStream;
  const source = onProgress ? inPieces(bytes, onProgress) : (new Blob([bytes as BlobPart]).stream() as ReadableStream<Uint8Array>);
  const stream = source.pipeThrough(new Ctor('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(stream as unknown as BodyInit).arrayBuffer());
}

/** Serialise a project to the .vipad binary format. */
export async function encodeProject(p: ProjectData, appVersion = '', onProgress?: (p: number) => void): Promise<Uint8Array> {
  if (!littleEndian) throw new Error('Saving projects needs a little-endian device');
  const blobs: Float32Array[] = [];
  let offset = 0;
  const put = (a: AudioData): BlobRef[] =>
    a.channels.map((c) => {
      const ref = { offset, frames: c.length };
      blobs.push(c);
      offset += c.byteLength;
      return ref;
    });
  const header: Header = {
    format: 'vipad-project',
    version: VERSION,
    kind: p.kind,
    app: 'Vipad',
    appVersion,
    savedAt: new Date().toISOString(),
    activeIndex: p.activeIndex,
    docs: p.docs.map((d) => ({
      name: d.name, markers: d.markers, selection: d.selection, cursor: d.cursor, zoom: d.zoom, scroll: d.scroll, view: d.view,
      sampleRate: d.audio.sampleRate, channels: put(d.audio),
    })),
    session: p.session && {
      sampleRate: p.session.sampleRate,
      tracks: p.session.tracks.map((t) => ({
        name: t.name, volumeDb: t.volumeDb, pan: t.pan, mute: t.mute, solo: t.solo,
        clips: t.clips.map((c) => ({ name: c.name, start: c.start, gainDb: c.gainDb, sampleRate: c.audio.sampleRate, channels: put(c.audio) })),
      })),
    },
  };
  const json = new TextEncoder().encode(JSON.stringify(header));
  const payload = new Uint8Array(4 + json.length + offset);
  new DataView(payload.buffer).setUint32(0, json.length, true);
  payload.set(json, 4);
  let at = 4 + json.length;
  for (const b of blobs) {
    payload.set(new Uint8Array(b.buffer, b.byteOffset, b.byteLength), at);
    at += b.byteLength;
  }
  const canZip = typeof globalThis.CompressionStream === 'function';
  const body = canZip ? await gzip(payload, 'compress', onProgress) : payload;
  const out = new Uint8Array(12 + body.length);
  out.set(new TextEncoder().encode(MAGIC), 0);
  out[8] = VERSION;
  out[9] = canZip ? 1 : 0;
  out.set(body, 12);
  return out;
}

export const isProjectName = (name: string) => name.toLowerCase().endsWith(PROJECT_EXT);

export function looksLikeProject(bytes: Uint8Array): boolean {
  if (bytes.length >= 8 && new TextDecoder().decode(bytes.subarray(0, 8)) === MAGIC) return true;
  const head = new TextDecoder().decode(bytes.subarray(0, 64));
  return /^\s*\{\s*"format"\s*:\s*"vipad-project"/.test(head);
}

/** Read a .vipad file (v2 binary or v1 JSON). */
export async function decodeProject(input: ArrayBuffer | Uint8Array, newId: () => string): Promise<ProjectData> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (new TextDecoder().decode(bytes.subarray(0, 8)) !== MAGIC) return decodeV1(new TextDecoder().decode(bytes), newId);
  const version = bytes[8];
  if (version > VERSION) throw new Error('This project was saved by a newer version of Vipad. Please update Vipad to open it.');
  const body = bytes.subarray(12);
  const payload = bytes[9] & 1 ? await gzip(body, 'decompress') : body;
  const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const jsonLen = dv.getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(payload.subarray(4, 4 + jsonLen))) as Header;
  if (header.format !== 'vipad-project') throw new Error('Not a Vipad project file');
  const base = 4 + jsonLen;
  const take = (r: BlobRef) => {
    const start = payload.byteOffset + base + r.offset;
    if (base + r.offset + r.frames * 4 > payload.length) throw new Error('The project file is incomplete or damaged');
    return new Float32Array(payload.buffer.slice(start, start + r.frames * 4));
  };
  const audioOf = (sampleRate: number, ch: BlobRef[]): AudioData => ({ sampleRate, channels: ch.map(take) });
  return {
    kind: header.kind,
    activeIndex: header.activeIndex ?? 0,
    appVersion: header.appVersion,
    savedAt: header.savedAt,
    docs: header.docs.map((d) => ({
      name: d.name, markers: d.markers ?? [], selection: d.selection ?? null, cursor: d.cursor ?? 0, zoom: d.zoom ?? null, scroll: d.scroll ?? 0, view: d.view ?? 'wave',
      audio: audioOf(d.sampleRate, d.channels),
    })),
    session: header.session && {
      sampleRate: header.session.sampleRate,
      tracks: header.session.tracks.map((t) => ({
        id: newId(), name: t.name, volumeDb: t.volumeDb, pan: t.pan, mute: t.mute, solo: t.solo,
        clips: t.clips.map((c) => ({ id: newId(), name: c.name, start: c.start, gainDb: c.gainDb, audio: audioOf(c.sampleRate, c.channels) })),
      })),
    },
  };
}

// ---------------------------------------------------------------- v1 (JSON + base64 WAV), read-only
function decodeV1(text: string, newId: () => string): ProjectData {
  const p = JSON.parse(text) as {
    format: string;
    docs: { name: string; wav: string }[];
    session: { sampleRate: number; tracks: { name: string; volumeDb: number; pan: number; mute: boolean; solo: boolean; clips: { name: string; start: number; gainDb: number; wav: string }[] }[] };
  };
  if (p?.format !== 'vipad-project') throw new Error('Not a Vipad project file');
  const unpack = (b64: string) => {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return decodeWav(out.buffer);
  };
  const hasTracks = p.session.tracks.length > 0;
  return {
    kind: p.docs.length === 1 && !hasTracks ? 'file' : !p.docs.length && hasTracks ? 'session' : 'project',
    activeIndex: 0,
    docs: p.docs.map((d) => ({ name: d.name, audio: unpack(d.wav), markers: [], selection: null, cursor: 0, zoom: null, scroll: 0, view: 'wave' })),
    session: {
      sampleRate: p.session.sampleRate,
      tracks: p.session.tracks.map((t) => ({
        id: newId(), name: t.name, volumeDb: t.volumeDb, pan: t.pan, mute: t.mute, solo: t.solo,
        clips: t.clips.map((c) => ({ id: newId(), name: c.name, start: c.start, gainDb: c.gainDb, audio: unpack(c.wav) })),
      })),
    },
  };
}
