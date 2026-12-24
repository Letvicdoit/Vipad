/**
 * Where exported audio goes. The user picks a folder once and every export is written straight into it.
 *
 *  - Desktop app: any folder, Downloads until one is chosen. The main process remembers it.
 *  - Chrome / Edge: any folder, through the File System Access API. The handle is remembered in IndexedDB.
 *  - Other browsers and phones cannot write to a folder directly: normal download / share sheet.
 */
import { isNative, saveFile, writeToHandle } from './platform';

interface DesktopExport {
  folder: () => Promise<string>;
  pick: () => Promise<string | null>;
  write: (o: { name: string; data: Uint8Array }) => Promise<{ name: string; folder: string }>;
}
const desktop = (): DesktopExport | null => (window as unknown as { vipadDesktop?: { exports?: DesktopExport } }).vipadDesktop?.exports ?? null;

type Mode = { mode: 'readwrite' };
type Folder = FileSystemDirectoryHandle & { queryPermission?: (o: Mode) => Promise<PermissionState>; requestPermission?: (o: Mode) => Promise<PermissionState>; keys: () => AsyncIterator<string> };
type FolderPicker = (o: { id: string } & Mode) => Promise<Folder>;
const picker = (): FolderPicker | null => (window as unknown as { showDirectoryPicker?: FolderPicker }).showDirectoryPicker ?? null;

export const canChooseFolder = () => !!desktop() || (!isNative() && !!picker());

let current: Folder | null = null;
let loaded = false;

function store<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('vipad-export', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('kv', mode);
      const req = run(tx.objectStore('kv'));
      tx.oncomplete = () => { db.close(); resolve(req.result as T); };
      tx.onabort = tx.onerror = () => { db.close(); reject(tx.error); };
    };
  });
}

/** The folder exports go to, for display. Null when no folder is chosen and the browser decides. */
export async function exportFolderName(): Promise<string | null> {
  const d = desktop();
  if (d) return d.folder();
  if (!canChooseFolder()) return null;
  if (!loaded) {
    // private windows may block storage: the folder then lasts until the page closes
    current = (await store<Folder | undefined>('readonly', (s) => s.get('folder')).catch(() => undefined)) ?? null;
    loaded = true;
  }
  return current?.name ?? null;
}

/** Ask for a folder and remember it. Returns its name, or null if the user cancelled. */
export async function chooseExportFolder(): Promise<string | null> {
  const d = desktop();
  if (d) return d.pick();
  try {
    current = await picker()!({ id: 'vipad-export', mode: 'readwrite' });
  } catch (e) {
    if ((e as DOMException).name === 'AbortError') return null;
    throw e;
  }
  loaded = true;
  await store('readwrite', (s) => s.put(current, 'folder')).catch(() => undefined);
  return current.name;
}

/** "take.mp3", then "take (2).mp3"… so an export never replaces an earlier one. */
export function numbered(name: string, n: number): string {
  if (n < 2) return name;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
}

async function freeName(dir: Folder, name: string): Promise<string> {
  for (let n = 1; ; n++) {
    const candidate = numbered(name, n);
    try {
      await dir.getFileHandle(candidate);
    } catch (e) {
      if ((e as DOMException).name === 'NotFoundError') return candidate;
      if ((e as DOMException).name !== 'TypeMismatchError') throw e;
    }
  }
}

export type SaveExport = (blob: Blob, name: string, onProgress?: (p: number) => void) => Promise<string>;

/**
 * Get ready to export. Call it straight from the click, before encoding: the browser may ask once per visit to
 * confirm access to the folder, and only allows that right after a click. The returned function writes a file
 * and resolves to a message for the user.
 */
export async function openExportFolder(): Promise<SaveExport> {
  const d = desktop();
  if (d) {
    return async (blob, name) => {
      const r = await d.write({ name, data: new Uint8Array(await blob.arrayBuffer()) });
      return `Exported ${r.name} to ${r.folder}`;
    };
  }
  await exportFolderName();
  const dir = isNative() ? null : current;
  if (!dir) return async (blob, name) => `${(await saveFile(blob, name)) === 'downloaded' ? 'Exported' : 'Saved'} ${name}`;
  const ask: Mode = { mode: 'readwrite' };
  if (dir.queryPermission && (await dir.queryPermission(ask)) !== 'granted' && (await dir.requestPermission?.(ask)) !== 'granted') {
    throw new Error(`Vipad may not write to the folder “${dir.name}”. Allow it, or choose another folder.`);
  }
  try {
    await dir.keys().next();
  } catch {
    throw new Error(`The folder “${dir.name}” is missing. Choose the export folder again.`);
  }
  return async (blob, name, onProgress) => {
    const file = await freeName(dir, name);
    await writeToHandle(await dir.getFileHandle(file, { create: true }), blob, onProgress);
    return `Exported ${file} to ${dir.name}`;
  };
}
