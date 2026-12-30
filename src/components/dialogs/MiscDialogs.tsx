import { runEffect } from '../../audio/runEffect';
import { encodeAudio } from '../../audio/runExport';
import { ProgressBar } from '../ProgressBar';
import { useEffect, useState } from 'react';
import { FilePlus2, Keyboard, Library, Trash2, FolderOpen, Layers, Info, Upload } from 'lucide-react';
import { Modal } from './Modal';
import { useEditor, decodeFile } from '../../store/editor';
import { createSilence } from '../../audio/buffer';
import { listLibrary, loadFromLibrary, deleteFromLibrary, LibraryItem } from '../../audio/library';
import { formatTime, modKey } from '../../app/format';
import { EFFECTS, EFFECTS_BY_ID, defaultParams } from '../../audio/effects';
import { ExportOptions, RateField, ChannelsField, FormatSelect, useFormats } from './ExportDialog';
import { openExportFolder } from '../../app/exportFolder';
import { ExportFolderField } from '../ExportFolderField';
import { useSettings } from '../../store/settings';
import { listClosed, getDoc, deleteDoc, DocMeta, RETENTION_MS } from '../../audio/recovery';
import { RotateCcw } from 'lucide-react';

const close = () => useEditor.getState().setDialog(null);

export function NewDialog() {
  const [rate, setRate] = useState(() => useSettings.getState().newSampleRate);
  const [ch, setCh] = useState<number>(() => useSettings.getState().newChannels);
  const [name, setName] = useState('Untitled');
  return (
    <Modal
      title="New file"
      onClose={close}
      icon={<FilePlus2 size={18} />}
      footer={
        <>
          <span className="spacer" />
          <button className="btn btn-ghost" onClick={close}>Cancel</button>
          <button className="btn btn-primary" data-testid="new-create" onClick={() => { useEditor.getState().newDoc(name || 'Untitled', createSilence(rate, ch, 0)); close(); }}>
            Create
          </button>
        </>
      }
    >
      <div className="params">
        <label className="field">
          <span className="field-label">Name</span>
          <input className="text-input" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="grid-2">
          <label className="field">
            <span className="field-label">Sample rate</span>
            <select value={rate} onChange={(e) => setRate(Number(e.target.value))}>
              {[8000, 16000, 22050, 44100, 48000, 96000].map((r) => <option key={r} value={r}>{r} Hz</option>)}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Channels</span>
            <select value={ch} onChange={(e) => setCh(Number(e.target.value))}>
              <option value={1}>Mono</option>
              <option value={2}>Stereo</option>
            </select>
          </label>
        </div>
      </div>
    </Modal>
  );
}

const SHORTCUTS: [string, string][] = [
  ['Space', 'Play / pause'],
  ['R', 'Record'],
  ['Home / End', 'Go to start / end'],
  ['L', 'Toggle loop'],
  [`${modKey}+Z`, 'Undo'],
  [`${modKey}+Shift+Z / ${modKey}+Y`, 'Redo'],
  [`${modKey}+X / C / V`, 'Cut / copy / paste'],
  [`${modKey}+Shift+V`, 'Mix paste (overlay)'],
  ['Delete / Backspace', 'Delete selection'],
  [`${modKey}+T`, 'Trim to selection'],
  [`${modKey}+A`, 'Select all'],
  ['Esc', 'Clear selection'],
  [`${modKey}+O`, 'Open audio or a Vipad project'],
  [`${modKey}+N`, 'New file'],
  [`${modKey}+S`, 'Save as a Vipad project (.vipad)'],
  [`${modKey}+Shift+S`, 'Save as… (new name or place)'],
  [`${modKey}+E`, 'Export (WAV, MP3, FLAC…)'],
  ['+ / −', 'Zoom in / out'],
  ['0', 'Zoom to fit'],
  ['M', 'Add marker (bookmark)'],
  ['[ / ]', 'Previous / next marker'],
  [`${modKey}+W`, 'Close file'],
  [`${modKey}+Shift+S`, 'Save as'],
  [`${modKey}+,`, 'Settings'],
  ['S (multitrack)', 'Split clip at cursor'],
  [`${modKey}+D (multitrack)`, 'Duplicate clip'],
  [`${modKey}+Alt+← / →`, 'Previous / next file'],
  ['F11', 'Full screen'],
  ['P (recording)', 'Pause / resume recording'],
  ['Space / R (recording)', 'Stop recording'],
  ['Esc (recording)', 'Discard recording'],
  ['?', 'Show shortcuts'],
];

export function ShortcutsDialog() {
  return (
    <Modal title="Keyboard shortcuts" onClose={close} icon={<Keyboard size={18} />} wide>
      <dl className="shortcuts">
        {SHORTCUTS.map(([k, v]) => (
          <div key={k}>
            <dt>{k.split(' / ').map((p, i) => <span key={i}>{i > 0 && ' / '}<kbd>{p}</kbd></span>)}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </Modal>
  );
}

export function LibraryDialog() {
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [closed, setClosed] = useState<DocMeta[]>([]);
  const [older, setOlder] = useState(false); // still reading files saved before Vipad kept a list
  const [opening, setOpening] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const refresh = () => {
    listLibrary((l, done) => { if (l.length || done) setItems(l); setOlder(!done); }).catch((e) => setErr(String(e?.message ?? e)));
    const openIds = new Set(useEditor.getState().docs.map((d) => d.id));
    listClosed((l) => setClosed(l.filter((d) => !openIds.has(d.id)))).catch(() => setClosed([]));
  };
  useEffect(() => { refresh(); }, []);
  return (
    <Modal title="Library" subtitle="Recordings and projects saved on this device." onClose={close} icon={<Library size={18} />} wide>
      {err && <div className="alert">{err}</div>}
      {closed.length > 0 && (
        <section className="lib-section" data-testid="recently-closed">
          <h3>Recently closed <small>— recoverable for {RETENTION_MS / 86400000} days</small></h3>
          <ul className="lib-list">
            {closed.map((d) => (
              <li key={d.id}>
                <div className="lib-meta">
                  <strong>{d.name}</strong>
                  <span>{formatTime(d.seconds, false)} · closed {new Date(d.closedAt!).toLocaleString()}</span>
                </div>
                <button className="btn btn-primary btn-sm" disabled={opening !== null} onClick={async () => {
                  setOpening(d.id);
                  const doc = await getDoc(d.id).catch(() => undefined);
                  setOpening(null);
                  const st = useEditor.getState();
                  if (!doc) return st.toast(`Could not open “${d.name}”`, 'error');
                  useSettings.getState().set({ multitrack: false });
                  // autosave stores it as open again; until then it stays in this list, so it is never at risk
                  st.newDoc(doc.name, { sampleRate: doc.sampleRate, channels: doc.channels }, { id: doc.id, markers: doc.markers, dirty: doc.dirty });
                  st.toast(`Restored “${doc.name}”`, 'success');
                  close();
                }}>
                  <RotateCcw size={14} /> {opening === d.id ? 'Opening…' : 'Restore'}
                </button>
                <button className="icon-btn" aria-label={`Delete ${d.name} permanently`} onClick={async () => {
                  if (!confirm(`Permanently delete “${d.name}”? This cannot be undone.`)) return;
                  await deleteDoc(d.id);
                  refresh();
                }}>
                  <Trash2 size={16} />
                </button>
              </li>
            ))}
          </ul>
          <h3>Saved files</h3>
        </section>
      )}
      {items === null ? (
        <p className="muted">Loading…</p>
      ) : items.length === 0 ? (
        <div className="empty-mini">
          <Library size={28} />
          <p>Your library is empty. Recordings are saved here automatically, and you can save any file with {modKey}+S.</p>
        </div>
      ) : (
        <ul className="lib-list">
          {items.map((it) => (
            <li key={it.id}>
              <div className="lib-meta">
                <strong>{it.name}</strong>
                <span>{formatTime(it.duration, false)} · {it.sampleRate / 1000} kHz · {it.numChannels === 1 ? 'mono' : 'stereo'} · {new Date(it.updatedAt).toLocaleString()}</span>
              </div>
              <button className="btn btn-secondary btn-sm" onClick={async () => {
                const a = await loadFromLibrary(it.id);
                if (a) {
                  const st = useEditor.getState();
                  const existing = st.docs.find((d) => d.id === it.id);
                  if (existing) st.setActive(it.id);
                  else {
                    const id = st.newDoc(it.name, a);
                    // keep library identity so re-saves overwrite
                    useEditor.setState((s) => ({ docs: s.docs.map((d) => (d.id === id ? { ...d, id: it.id } : d)), activeId: it.id }));
                  }
                  close();
                }
              }}>
                <FolderOpen size={14} /> Open
              </button>
              <button className="icon-btn" aria-label={`Delete ${it.name}`} onClick={async () => {
                if (!confirm(`Delete “${it.name}” from your library? This cannot be undone.`)) return;
                await deleteFromLibrary(it.id);
                refresh();
              }}>
                <Trash2 size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {older && items !== null && <p className="muted">Reading older files…</p>}
    </Modal>
  );
}

export function BatchDialog() {
  const [files, setFiles] = useState<File[]>([]);
  const [effect, setEffect] = useState('normalize');
  const [fmt, setFmt] = useState<ExportOptions['format']>('mp3');
  const formats = useFormats();
  const [channels, setChannels] = useState<ExportOptions['channels']>('keep');
  const [rate, setRate] = useState<ExportOptions['sampleRate']>('keep');
  const [progress, setProgress] = useState<string | null>(null);
  const [done, setDone] = useState(0);
  const run = async () => {
    const st = useEditor.getState();
    let ok = 0;
    let save;
    try {
      save = await openExportFolder();
    } catch (e) {
      return st.toast((e as Error).message, 'error');
    }
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const at = (p: number) => setDone(Math.round(((i + p) / files.length) * 100) / 100);
      at(0);
      setProgress(`Processing ${i + 1} of ${files.length}: ${f.name}`);
      try {
        let a = await decodeFile(f);
        if (effect !== 'none') a = await runEffect(effect, a, defaultParams(EFFECTS_BY_ID[effect]), { onProgress: (p) => at(p / 2) });
        const half = effect === 'none' ? 0 : 0.5;
        const { blob, ext } = await encodeAudio(a, { format: fmt, bitDepth: 16, bitrate: 192, sampleRate: rate, channels }, (p) => at(half + p * (1 - half)));
        await save(blob, `${f.name.replace(/\.[^.]+$/, '')}-vipad.${ext}`);
        ok++;
      } catch (e) {
        st.toast(`${f.name}: ${(e as Error).message}`, 'error');
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    setProgress(null);
    st.toast(`Batch finished: ${ok}/${files.length} files`, 'success');
    close();
  };
  return (
    <Modal
      title="Batch processor"
      subtitle="Apply one effect and convert many files at once."
      onClose={close}
      icon={<Layers size={18} />}
      footer={
        <>
          <span className="spacer" />
          <button className="btn btn-ghost" onClick={close}>Cancel</button>
          <button className="btn btn-primary" disabled={!files.length || !!progress} onClick={run}>Process {files.length || ''} files</button>
        </>
      }
    >
      <div className="params">
        <label className="dropzone">
          <Upload size={20} />
          <span>{files.length ? `${files.length} file(s) selected` : 'Choose audio files'}</span>
          <input type="file" accept="audio/*,.wav,.mp3,.ogg,.flac,.m4a,.aac,.webm,.opus" multiple className="sr-only" onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
        </label>
        <div className="grid-2">
          <label className="field">
            <span className="field-label">Effect (default settings)</span>
            <select value={effect} onChange={(e) => setEffect(e.target.value)}>
              <option value="none">None — convert only</option>
              {EFFECTS.filter((e) => !e.stereoOnly && !e.needsProfile).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          </label>
          <FormatSelect value={fmt} onChange={setFmt} formats={formats} />
        </div>
        <div className="grid-2">
          <ChannelsField value={channels} onChange={setChannels} original={2} />
          <RateField value={rate} onChange={setRate} original={48000} format={fmt} />
        </div>
        <ExportFolderField />
        {progress && <p className="muted" role="status">{progress}</p>}
        {progress && <ProgressBar value={done} label="Batch progress" />}
      </div>
    </Modal>
  );
}

export function AboutDialog() {
  return (
    <Modal title="About Vipad" onClose={close} icon={<Info size={18} />}>
      <p>Vipad {__APP_VERSION__} — a fast, private audio recorder and editor. Everything runs on your device; your audio never leaves it.</p>
      <p data-testid="about-credit">Developed by <strong>Victor Abah</strong>.</p>
      <p className="muted">Formats: open WAV, MP3, OGG, FLAC, M4A/AAC, WebM, Opus (anything your system can decode). Export WAV (8/16/24/32-bit) and MP3 (64–320 kbps).</p>
      <p><a className="link" href="./" target="_blank" rel="noreferrer">Download Vipad for desktop &amp; mobile →</a></p>
    </Modal>
  );
}

export function ShortcutDialog() {
  const ua = navigator.userAgent;
  const ios = /iphone|ipad|ipod/i.test(ua) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);
  const android = /android/i.test(ua);
  const safariMac = /Safari/.test(ua) && !/Chrome|Chromium|Edg/.test(ua) && !ios;
  const steps = ios
    ? ['Open Vipad in Safari.', 'Tap the Share button (square with an arrow).', 'Choose “Add to Home Screen”, then “Add”.']
    : android
      ? ['Tap the browser menu (⋮).', 'Choose “Install app” or “Add to Home screen”.', 'Vipad appears on your home screen — long-press it for quick actions.']
      : safariMac
        ? ['In Safari choose File → “Add to Dock”.', 'Vipad opens in its own window from the Dock.']
        : ['In Chrome or Edge, click the install icon at the right of the address bar (or menu → “Install Vipad”).', 'Vipad gets its own window, a desktop / Start-menu shortcut and works offline.', 'Prefer a full desktop app? Download it from the download page.'];
  return (
    <Modal title="Create a shortcut" subtitle="Put Vipad on your desktop or home screen." onClose={close} icon={<Info size={18} />}
      footer={<><span className="spacer" /><a className="btn btn-secondary" href="./download.html" target="_blank" rel="noreferrer">Download the app</a><button className="btn btn-primary" onClick={close}>Done</button></>}>
      <ol className="steps-list">{steps.map((s) => <li key={s}>{s}</li>)}</ol>
      <p className="muted">Tip: right-click (desktop) or long-press (phone) the Vipad icon for quick actions — New recording, Multitrack and Library.</p>
    </Modal>
  );
}
