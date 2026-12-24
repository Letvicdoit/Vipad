/**
 * Saving and opening Vipad project files (.vipad) on every platform.
 *
 *  - Desktop app: native Save/Open dialogs; Ctrl+S then writes straight back to the same file.
 *  - Chrome / Edge: the File System Access API does the same in the browser.
 *  - Other browsers: Save downloads the .vipad file.
 *  - Android / iOS: saved to Documents/Vipad (Save As opens the share sheet).
 */
import { useEditor, setBusy, Doc } from '../store/editor';
import { useMultitrack } from '../store/multitrack';
import { useSettings } from '../store/settings';
import { useRecording, isRecording } from '../store/recording';
import { saveToLibrary } from '../audio/library';
import { encodeProject, decodeProject, isProjectName, looksLikeProject, ProjectData, PROJECT_EXT } from './project';
import { isNative, saveFile, writeToHandle } from './platform';
import { CURRENT } from './updates';

// ---------------------------------------------------------------- where each tab / session was saved
type Link = { kind: 'handle'; handle: FileSystemFileHandle; name: string } | { kind: 'path'; path: string; name: string } | { kind: 'native'; name: string };
const links = new Map<string, Link>();
export const SESSION_KEY = '__session__';
export const linkOf = (key: string) => links.get(key) ?? null;

interface DesktopFiles {
  save: (o: { defaultName: string; data: Uint8Array; path?: string; type?: { name: string; ext: string } }) => Promise<{ path: string; name: string } | null>;
  /** Ask where to save, without writing yet. */
  ask: (o: { defaultName: string; type: { name: string; ext: string } }) => Promise<string | null>;
  open: () => Promise<{ path: string; name: string; data: Uint8Array }[]>;
  pending: () => Promise<{ path: string; name: string; data: Uint8Array }[]>;
  onOpen: (cb: (files: { path: string; name: string; data: Uint8Array }[]) => void) => () => void;
}
const desktop = (): DesktopFiles | null => (window as unknown as { vipadDesktop?: { files?: DesktopFiles } }).vipadDesktop?.files ?? null;

type SavePicker = (o: { suggestedName: string; types: { description: string; accept: Record<string, string[]> }[] }) => Promise<FileSystemFileHandle>;
const savePicker = (): SavePicker | null => (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker ?? null;

const safeName = (n: string) => (n.trim() || 'Untitled').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120);
const baseName = (file: string) => file.replace(/^.*[\\/]/, '').replace(/\.vipad$/i, '');
const uid = () => Math.random().toString(36).slice(2, 10);

/** Packing the audio is most of a save. Writing the file is the rest. */
const PACKED = 0.9;

/** Pack a project into the linked file, or ask where to save first. Returns the new link, or null if the user cancelled. */
async function writeProject(project: ProjectData, name: string, link: Link | null, saveAs: boolean): Promise<Link | null> {
  const file = `${safeName(name)}${PROJECT_EXT}`;
  const show = (p: number) => setBusy(`Saving ${file}…`, p);
  const pack = async () => {
    show(0);
    await new Promise((r) => setTimeout(r, 30)); // let the bar appear before the work starts
    return encodeProject(project, CURRENT, (p) => show(p * PACKED));
  };
  const d = desktop();
  if (d) {
    const path = !saveAs && link?.kind === 'path' ? link.path : await d.ask({ defaultName: file, type: { name: 'Vipad project', ext: 'vipad' } });
    if (!path) return null;
    const res = await d.save({ defaultName: file, data: await pack(), path });
    return res && { kind: 'path', path: res.path, name: res.name };
  }
  if (isNative()) {
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    const bytes = await pack();
    const target = !saveAs && link?.kind === 'native' ? link.name : file;
    if (saveAs) {
      await saveFile(new Blob([bytes as BlobPart], { type: 'application/x-vipad' }), file);
      return { kind: 'native', name: file };
    }
    let b64 = '';
    for (let i = 0; i < bytes.length; i += 0x8000) b64 += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    await Filesystem.writeFile({ path: `Vipad/${target}`, data: btoa(b64), directory: Directory.Documents, recursive: true });
    return { kind: 'native', name: target };
  }
  const pick = savePicker();
  if (pick) {
    let handle = !saveAs && link?.kind === 'handle' ? link.handle : null;
    if (!handle) {
      try {
        handle = await pick({ suggestedName: file, types: [{ description: 'Vipad project', accept: { 'application/x-vipad': [PROJECT_EXT] } }] });
      } catch (e) {
        if ((e as DOMException).name === 'AbortError') return null;
        throw e;
      }
    }
    const bytes = await pack();
    await writeToHandle(handle, new Blob([bytes as BlobPart]), (p) => show(PACKED + p * (1 - PACKED)));
    return { kind: 'handle', handle, name: handle.name };
  }
  await saveFile(new Blob([(await pack()) as BlobPart], { type: 'application/x-vipad' }), file);
  return { kind: 'native', name: file };
}

const where = (l: Link) => (l.kind === 'path' ? l.path : isNative() ? `Documents/Vipad/${l.name}` : l.kind === 'handle' ? l.name : `${l.name} (Downloads)`);

const docToProject = (d: Doc) => ({
  name: d.name, audio: d.audio, markers: d.markers.map((m) => ({ pos: m.pos, label: m.label })), selection: d.selection, cursor: d.cursor, zoom: d.zoom, scroll: d.scroll, view: d.view,
});

let saving = false;
async function guarded(fn: () => Promise<void>) {
  if (saving) return;
  saving = true;
  try {
    // finish a take first, so the saved file contains it
    if (isRecording()) await useRecording.getState().stop();
    await fn();
  } catch (e) {
    useEditor.getState().toast(`Save failed: ${(e as Error).message}`, 'error');
  } finally {
    saving = false;
    setBusy(null);
  }
}

/** Save the current tab as a .vipad project (or, in multitrack mode, the multitrack session). */
export function saveCurrent(saveAs = false, asName?: string): Promise<void> {
  if (useSettings.getState().multitrack) return saveSession(saveAs);
  return guarded(async () => {
    const ed = useEditor.getState();
    const d = ed.active();
    if (!d) return ed.toast('Nothing to save yet — record or open some audio first.', 'info');
    const link = await writeProject({ kind: 'file', docs: [docToProject(d)], session: null, activeIndex: 0 }, asName ?? d.name, links.get(d.id) ?? null, saveAs);
    if (!link) return;
    links.set(d.id, link);
    const newName = baseName(link.name);
    useEditor.setState((s) => ({ docs: s.docs.map((x) => (x.id === d.id ? { ...x, name: newName || x.name, dirty: false } : x)) }));
    saveToLibrary(d.id, newName || d.name, d.audio).catch(() => undefined); // keeps Open Recent up to date
    ed.toast(`Saved ${newName || d.name}${PROJECT_EXT} — ${where(link)}`, 'success');
  });
}

/** The Save As command: a new name, as a Vipad project or any audio format. A multitrack session is saved as a project. */
export function saveAs(): void {
  if (useSettings.getState().multitrack) return void saveSession(true);
  const ed = useEditor.getState();
  if (!isRecording()) return ed.setDialog({ type: 'saveAs' });
  // finish the take first, so the saved file contains it
  void useRecording.getState().stop().then(() => ed.setDialog({ type: 'saveAs' }));
}

/** Ask where to save an audio file and write it. Returns the file name, or null if the user cancelled. */
export async function saveAudioAs(fileName: string, fmt: { label: string; ext: string; mime: string }, render: () => Promise<Blob>, onWrite?: (p: number) => void): Promise<string | null> {
  const file = `${safeName(fileName)}.${fmt.ext}`;
  const d = desktop();
  if (d) {
    const type = { name: fmt.label, ext: fmt.ext };
    const path = await d.ask({ defaultName: file, type });
    if (!path) return null;
    const data = new Uint8Array(await (await render()).arrayBuffer());
    return (await d.save({ defaultName: file, data, path, type }))?.name ?? null;
  }
  const pick = isNative() ? null : savePicker();
  if (pick) {
    let handle: FileSystemFileHandle;
    try {
      // ask first: browsers only allow the dialog straight after a click, and encoding can take a while
      handle = await pick({ suggestedName: file, types: [{ description: fmt.label, accept: { [fmt.mime]: [`.${fmt.ext}`] } }] });
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return null;
      throw e;
    }
    await writeToHandle(handle, await render(), onWrite);
    return handle.name;
  }
  await saveFile(await render(), file);
  return file;
}

/** Save the multitrack session as a .vipad project. */
export function saveSession(saveAs = false): Promise<void> {
  return guarded(async () => {
    const ed = useEditor.getState();
    const session = useMultitrack.getState().session;
    if (!session.tracks.length) return ed.toast('Add a track before saving the multitrack session.', 'info');
    const link = await writeProject({ kind: 'session', docs: [], session, activeIndex: 0 }, linkOf(SESSION_KEY) ? baseName(linkOf(SESSION_KEY)!.name) : 'Multitrack session', links.get(SESSION_KEY) ?? null, saveAs);
    if (!link) return;
    links.set(SESSION_KEY, link);
    ed.toast(`Saved ${link.name.replace(/^.*[\\/]/, '')} — ${where(link)}`, 'success');
  });
}

/** Save every open tab and the multitrack session into one .vipad project. */
export function saveAllAsProject(): Promise<void> {
  return guarded(async () => {
    const ed = useEditor.getState();
    const session = useMultitrack.getState().session;
    if (!ed.docs.length && !session.tracks.length) return ed.toast('Nothing to save yet.', 'info');
    const activeIndex = Math.max(0, ed.docs.findIndex((d) => d.id === ed.activeId));
    const link = await writeProject({ kind: 'project', docs: ed.docs.map(docToProject), session: session.tracks.length ? session : null, activeIndex }, 'Vipad project', null, true);
    if (!link) return;
    useEditor.setState((s) => ({ docs: s.docs.map((x) => ({ ...x, dirty: false })) }));
    ed.toast(`Saved ${ed.docs.length} file${ed.docs.length === 1 ? '' : 's'} as ${link.name.replace(/^.*[\\/]/, '')} — ${where(link)}`, 'success');
  });
}

// ---------------------------------------------------------------- opening
export async function openProjectBytes(bytes: Uint8Array, fileName: string, link: Link | null = null): Promise<boolean> {
  const ed = useEditor.getState();
  let p: ProjectData;
  try {
    p = await decodeProject(bytes, uid);
  } catch (e) {
    ed.toast(`Could not open ${fileName}: ${(e as Error).message}`, 'error');
    return false;
  }
  const ids: string[] = [];
  for (const d of p.docs) {
    const id = ed.newDoc(d.name, d.audio, { markers: d.markers.map((m) => ({ id: uid(), pos: m.pos, label: m.label })) });
    useEditor.setState((s) => ({ docs: s.docs.map((x) => (x.id === id ? { ...x, selection: d.selection, cursor: d.cursor, zoom: d.zoom, scroll: d.scroll, view: d.view } : x)) }));
    ids.push(id);
  }
  if (ids.length) ed.setActive(ids[Math.min(p.activeIndex, ids.length - 1)]);
  if (link && p.kind === 'file' && ids.length === 1) links.set(ids[0], link);
  if (p.session && p.session.tracks.length) {
    useMultitrack.getState().clear();
    useMultitrack.setState((s) => ({ session: p.session!, version: s.version + 1 }));
    if (link && p.kind === 'session') links.set(SESSION_KEY, link);
    if (p.kind !== 'project' || !ids.length) useSettings.getState().set({ multitrack: true });
  } else if (ids.length) {
    useSettings.getState().set({ multitrack: false });
  }
  ed.toast(`Opened ${fileName.replace(/^.*[\\/]/, '')}`, 'success');
  return true;
}

/** Open a mix of audio files and .vipad projects (file inputs, drag & drop). */
export async function openAnyFiles(files: File[], handles: (FileSystemFileHandle | null)[] = []): Promise<void> {
  const audio: File[] = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const head = new Uint8Array(await f.slice(0, 64).arrayBuffer());
    if (isProjectName(f.name) || looksLikeProject(head)) {
      const h = handles[i];
      await openProjectBytes(new Uint8Array(await f.arrayBuffer()), f.name, h ? { kind: 'handle', handle: h, name: h.name } : null);
    } else audio.push(f);
  }
  if (audio.length) await useEditor.getState().openAudioFiles(audio);
}

/** Desktop app: files the OS asked Vipad to open (double-click, “Open with…”). */
async function openDesktopFiles(list: { path: string; name: string; data: Uint8Array }[]) {
  const audio: File[] = [];
  for (const f of list) {
    if (isProjectName(f.name) || looksLikeProject(f.data.subarray(0, 64))) await openProjectBytes(f.data, f.name, { kind: 'path', path: f.path, name: f.name });
    else audio.push(new File([f.data as BlobPart], f.name));
  }
  if (audio.length) await useEditor.getState().openAudioFiles(audio);
}

/** The Open command: native dialog on desktop (so Save can write back), otherwise the file input. */
export async function pickAndOpen(): Promise<void> {
  const d = desktop();
  if (d) {
    const list = await d.open();
    if (list.length) await openDesktopFiles(list);
    return;
  }
  document.querySelector<HTMLInputElement>('[data-testid=file-input]')?.click();
}

let listening = false;
export function listenForOpenedFiles() {
  const d = desktop();
  if (!d || listening) return;
  listening = true;
  void d.pending().then((list) => { if (list.length) void openDesktopFiles(list); });
  d.onOpen((list) => void openDesktopFiles(list));
}

/** Forget the save location of a closed tab. */
export const forgetLink = (key: string) => links.delete(key);
export const isProjectFile = isProjectName;
