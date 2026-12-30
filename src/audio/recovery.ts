/**
 * Crash-safe storage. Separate IndexedDB database so it never conflicts with the library.
 * - docs:      every open file (audio + markers), continuously autosaved; closed files kept 30 days
 * - session:   the multitrack session
 * - recChunks: in-progress recordings, flushed every couple of seconds while recording
 * - recMeta:   metadata for each recording (finished=false means it was interrupted)
 */
import { AudioData } from './buffer';
import type { Session } from './mixer';

export interface StoredDoc {
  id: string;
  name: string;
  sampleRate: number;
  channels: Float32Array[];
  markers: { id: string; pos: number; label: string }[];
  dirty: boolean;
  updatedAt: number;
  closedAt: number | null;
  order: number;
}

export interface RecMeta {
  recId: string;
  name: string;
  sampleRate: number;
  numCh: number;
  startedAt: number;
  finished: boolean;
}

export const RETENTION_MS = 30 * 24 * 3600 * 1000;
const DB = 'vipad-recovery';
let dbp: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        d.createObjectStore('docs', { keyPath: 'id' });
        d.createObjectStore('session');
        d.createObjectStore('recChunks', { keyPath: 'key' }).createIndex('recId', 'recId');
        d.createObjectStore('recMeta', { keyPath: 'recId' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    dbp.catch(() => (dbp = null));
  }
  return dbp;
}

function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const t = d.transaction(store, mode);
        const r = fn(t.objectStore(store));
        t.oncomplete = () => resolve(r ? r.result : (undefined as T));
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

// ---------- list details
// Names, dates and lengths, kept apart from the audio so lists open without loading any of it. They live beside
// the session (which only uses the key 'current') because a new store would need a new database version, and an
// older Vipad could then no longer open it. The audio records stay the truth: missing details are rebuilt from them.
interface Listed { id: string }
const metaKey = (kind: string, id: string) => `${kind}:${id}`;
export const putMeta = (kind: string, m: Listed) => run('session', 'readwrite', (s) => s.put(m, metaKey(kind, m.id)));
export const deleteMeta = (kind: string, id: string) => run('session', 'readwrite', (s) => s.delete(metaKey(kind, id)));
/** Read and rewrite one entry in a single step, so nothing can change it in between. */
const updateMeta = <T extends Listed>(kind: string, id: string, fn: (m: T | undefined) => T | undefined) =>
  run<void>('session', 'readwrite', (s) => {
    const r = s.get(metaKey(kind, id));
    r.onsuccess = () => {
      const next = fn(r.result as T | undefined);
      if (next && next !== r.result) s.put(next, metaKey(kind, id));
    };
  });
const addMeta = <T extends Listed>(kind: string, m: T) => updateMeta<T>(kind, m.id, (had) => had ?? m);

/**
 * Show a list from its details at once, then fill in entries saved by versions that kept no details.
 * `show` runs again as entries arrive; `done` is true on the last call.
 */
export async function listMeta<T extends Listed>(kind: string, ids: () => Promise<string[]>, load: (id: string) => Promise<T | undefined>, show: (items: T[], done: boolean) => void) {
  let items = await run<T[]>('session', 'readonly', (s) => s.getAll(IDBKeyRange.bound(`${kind}:`, `${kind}:\uffff`)));
  if (items.length) show(items, false);
  const stored = new Set(await ids());
  items = items.filter((m) => stored.has(m.id));
  const known = new Set(items.map((m) => m.id));
  for (const id of stored) {
    if (known.has(id)) continue;
    const m = await load(id); // one at a time: together they can be gigabytes
    if (!m) continue;
    await addMeta(kind, m);
    items = [...items, m];
    show(items, false);
  }
  show(items, true);
}

// ---------- docs
export interface DocMeta { id: string; name: string; seconds: number; closedAt: number | null }
const docMeta = (d: StoredDoc): DocMeta => ({ id: d.id, name: d.name, seconds: (d.channels[0]?.length ?? 0) / d.sampleRate, closedAt: d.closedAt });

export async function putDoc(d: StoredDoc) {
  await Promise.all([putMeta('doc', docMeta(d)).catch(() => undefined), run('docs', 'readwrite', (s) => s.put(d))]);
}
export const getDoc = (id: string) => run<StoredDoc | undefined>('docs', 'readonly', (s) => s.get(id));
const docIds = () => run<IDBValidKey[]>('docs', 'readonly', (s) => s.getAllKeys()).then((k) => k.map(String));
export async function deleteDoc(id: string) {
  await run('docs', 'readwrite', (s) => s.delete(id));
  await deleteMeta('doc', id);
}

export async function markClosed(id: string) {
  const closedAt = Date.now();
  // the list first: the audio below can take a while to rewrite
  await updateMeta<DocMeta>('doc', id, (m) => m && { ...m, closedAt }).catch(() => undefined);
  // one step, so reopening the file straight away is saved after this and not overwritten by it
  await run<void>('docs', 'readwrite', (s) => {
    const r = s.get(id) as IDBRequest<StoredDoc | undefined>;
    r.onsuccess = () => { if (r.result) s.put({ ...r.result, closedAt }); };
  });
}

/** Files closed in the last 30 days, newest first, without loading their audio. */
export const listClosed = (show: (items: DocMeta[], done: boolean) => void) =>
  listMeta<DocMeta>(
    'doc',
    docIds,
    async (id) => { const d = await getDoc(id); return d && docMeta(d); },
    (items, done) => show(items.filter((m) => m.closedAt).sort((a, b) => b.closedAt! - a.closedAt!), done),
  );

/** Files that were open when the app last closed. Files known to be closed are skipped without loading their audio. */
export async function openDocs(): Promise<StoredDoc[]> {
  const known = new Map((await run<DocMeta[]>('session', 'readonly', (s) => s.getAll(IDBKeyRange.bound('doc:', 'doc:\uffff'))).catch(() => [])).map((m) => [m.id, m]));
  const open: StoredDoc[] = [];
  for (const id of await docIds()) {
    if (known.get(id)?.closedAt) continue;
    const d = await getDoc(id);
    if (!d) continue;
    if (!known.has(id)) await addMeta('doc', docMeta(d)).catch(() => undefined);
    if (!d.closedAt) open.push(d);
  }
  return open;
}

export async function purgeExpired(now = Date.now()) {
  const expired = (d?: { closedAt: number | null }) => !!d?.closedAt && now - d.closedAt > RETENTION_MS;
  const listed = await new Promise<DocMeta[]>((resolve, reject) => { listClosed((l, done) => done && resolve(l)).catch(reject); });
  // the audio record has the last word before anything is deleted for good
  for (const m of listed) if (expired(m) && expired(await getDoc(m.id))) await deleteDoc(m.id);
}

// ---------- session
export const putSession = (s: Session) => run('session', 'readwrite', (st) => st.put({ session: s, updatedAt: Date.now() }, 'current'));
export const getSession = () => run<{ session: Session } | undefined>('session', 'readonly', (st) => st.get('current'));

// ---------- recordings in progress
export const startRecording = (m: RecMeta) => run('recMeta', 'readwrite', (s) => s.put(m));
export const putChunk = (recId: string, seq: number, channels: Float32Array[]) =>
  run('recChunks', 'readwrite', (s) => s.put({ key: `${recId}:${String(seq).padStart(8, '0')}`, recId, seq, channels }));

export async function finishRecording(recId: string) {
  await run('recMeta', 'readwrite', (s) => s.delete(recId));
  const d = await db();
  await new Promise<void>((resolve, reject) => {
    const t = d.transaction('recChunks', 'readwrite');
    const idx = t.objectStore('recChunks').index('recId');
    const req = idx.openCursor(IDBKeyRange.only(recId));
    req.onsuccess = () => {
      const c = req.result;
      if (c) { c.delete(); c.continue(); }
    };
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

/** Rebuild every recording that was interrupted (crash, closed tab, battery died…). */
export async function recoverInterruptedRecordings(): Promise<{ meta: RecMeta; audio: AudioData }[]> {
  const metas = await run<RecMeta[]>('recMeta', 'readonly', (s) => s.getAll());
  const out: { meta: RecMeta; audio: AudioData }[] = [];
  for (const meta of metas.filter((m) => !m.finished)) {
    const chunks = await run<{ seq: number; channels: Float32Array[] }[]>('recChunks', 'readonly', (s) => s.index('recId').getAll(IDBKeyRange.only(meta.recId)));
    chunks.sort((a, b) => a.seq - b.seq);
    const total = chunks.reduce((n, c) => n + (c.channels[0]?.length ?? 0), 0);
    if (total > 0) {
      const channels = Array.from({ length: meta.numCh }, () => new Float32Array(total));
      let off = 0;
      for (const c of chunks) {
        for (let ch = 0; ch < meta.numCh; ch++) channels[ch].set(c.channels[Math.min(ch, c.channels.length - 1)], off);
        off += c.channels[0].length;
      }
      out.push({ meta, audio: { sampleRate: meta.sampleRate, channels } });
    }
  }
  return out;
}

/** Ask the browser not to evict our storage under pressure. */
export async function requestPersistence(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}
