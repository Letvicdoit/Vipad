import { useEffect, useRef, useState } from 'react';
import { Menu, ChevronRight, ChevronLeft } from 'lucide-react';
import { useEditor } from '../store/editor';
import { useSettings } from '../store/settings';
import { useMultitrack } from '../store/multitrack';
import { useRecording } from '../store/recording';
import { listLibrary, loadFromLibrary, LibraryItem } from '../audio/library';
import { EFFECTS, EFFECT_CATEGORIES } from '../audio/effects';
import { length } from '../audio/buffer';
import { modKey } from '../app/format';
import { zoom } from './Transport';
import { saveCurrent, saveAs, saveAllAsProject, pickAndOpen, forgetLink } from '../app/files';
import { convertChannels } from '../audio/effects';
import { checkForUpdates } from '../app/updates';
import { createShortcut } from '../app/shortcut';
import { pickAndInsertFile } from '../app/pickFile';

/** Effects listed in the Levels and Restore menus (kept out of the Effects menu so nothing appears twice). */
const IN_OTHER_MENUS = new Set(['amplify', 'loudnorm', 'normalize', 'envelope', 'fadeIn', 'fadeOut', 'compressor', 'limiter', 'gate',
  'highpass', 'lowpass', 'dc', 'mbgate', 'denoise', 'denoiseSample', 'declick', 'interpolate', 'notch', 'declip', 'deess', 'removeSilence', 'trimSilence',
  'cleanVoice', 'dereverb', 'breaths', 'pops', 'balance', 'levelVoice']);

export type Item = { label: string; shortcut?: string; onClick?: () => void; disabled?: boolean; sub?: Item[]; testId?: string } | 'sep';


export function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen?.();
  else void document.documentElement.requestFullscreen?.().catch(() => undefined);
}

export function cycleFile(dir: 1 | -1) {
  const ed = useEditor.getState();
  if (ed.docs.length < 2) return;
  const i = ed.docs.findIndex((d) => d.id === ed.activeId);
  const next = ed.docs[(i + dir + ed.docs.length) % ed.docs.length];
  useSettings.getState().set({ multitrack: false });
  ed.setActive(next.id);
}

/** All menu definitions, shared by the ☰ menu and the desktop menu bar. */
export function useMenus(loadRecent: boolean): Record<string, Item[]> {
  const [recent, setRecent] = useState<LibraryItem[]>([]);
  useEffect(() => {
    if (loadRecent) listLibrary().then((l) => setRecent(l.slice(0, 8))).catch(() => setRecent([]));
  }, [loadRecent]);
  const settings = useSettings();
  const doc = useEditor((s) => s.active());
  const docs = useEditor((s) => s.docs);
  const clipboard = useEditor((s) => s.clipboard);
  const loop = useEditor((s) => s.loop);
  const noiseProfile = useEditor((s) => s.noiseProfile);
  const multitrack = useSettings((s) => s.multitrack);
  const ed = useEditor.getState();
  const hasAudio = !!doc && length(doc.audio) > 0;
  const hasSel = !!doc?.selection;
  const fx = (id: string) => () => ed.setDialog({ type: 'effect', effectId: id });

  return {
    File: [
      { label: 'New File…', shortcut: `${modKey}+N`, onClick: () => ed.setDialog({ type: 'new' }) },
      { label: 'Open…', shortcut: `${modKey}+O`, onClick: () => void pickAndOpen(), testId: 'menu-open' },
      { label: 'Insert File at Cursor…', onClick: pickAndInsertFile, disabled: !doc },
      {
        label: 'Open Recent',
        sub: recent.length
          ? recent.map((r) => ({
              label: r.name,
              onClick: async () => {
                const a = await loadFromLibrary(r.id);
                if (a) ed.newDoc(r.name, a);
              },
            }))
          : [{ label: 'No recent files', disabled: true }],
      },
      'sep',
      { label: multitrack ? 'Save Session' : 'Save', shortcut: `${modKey}+S`, onClick: () => void saveCurrent(), disabled: multitrack ? !useMultitrack.getState().session.tracks.length : !doc, testId: 'menu-save' },
      { label: multitrack ? 'Save Session As…' : 'Save As…', shortcut: `${modKey}+Shift+S`, onClick: saveAs, disabled: multitrack ? !useMultitrack.getState().session.tracks.length : !doc, testId: 'menu-save-as' },
      { label: 'Save All Tabs as One Project…', onClick: () => void saveAllAsProject(), disabled: !docs.length && !useMultitrack.getState().session.tracks.length, testId: 'menu-save-all' },
      'sep',
      { label: 'Export Audio…', shortcut: `${modKey}+E`, onClick: () => ed.setDialog({ type: 'export' }), disabled: !hasAudio },
      'sep',
      { label: 'Close', shortcut: `${modKey}+W`, onClick: () => { if (doc) { forgetLink(doc.id); ed.closeDoc(doc.id); } }, disabled: !doc },
      { label: 'Close All', onClick: () => ed.closeAll(), disabled: !docs.length },
      'sep',
      { label: 'Library & Recently Closed…', onClick: () => ed.setDialog({ type: 'library' }) },
    ],
    Edit: [
      multitrack
        ? { label: 'Undo', shortcut: `${modKey}+Z`, onClick: () => useMultitrack.getState().undo(), disabled: !useMultitrack.getState().undoStack.length, testId: 'menu-undo' }
        : { label: `Undo ${doc?.history.undoLabel ?? ''}`.trim(), shortcut: `${modKey}+Z`, onClick: ed.undo, disabled: !doc?.history.canUndo, testId: 'menu-undo' },
      multitrack
        ? { label: 'Redo', shortcut: `${modKey}+Y`, onClick: () => useMultitrack.getState().redo(), disabled: !useMultitrack.getState().redoStack.length, testId: 'menu-redo' }
        : { label: `Redo ${doc?.history.redoLabel ?? ''}`.trim(), shortcut: `${modKey}+Y`, onClick: ed.redo, disabled: !doc?.history.canRedo, testId: 'menu-redo' },
      'sep',
      { label: 'Cut', shortcut: `${modKey}+X`, onClick: ed.cut, disabled: !hasSel },
      { label: 'Copy', shortcut: `${modKey}+C`, onClick: ed.copy, disabled: !hasSel },
      { label: 'Paste', shortcut: `${modKey}+V`, onClick: () => ed.paste(), disabled: !clipboard || !doc },
      { label: 'Mix Paste', shortcut: `${modKey}+Shift+V`, onClick: () => ed.paste(true), disabled: !clipboard || !doc },
      { label: 'Delete', shortcut: 'Del', onClick: ed.deleteSel, disabled: !hasSel },
      { label: 'Trim to Selection', shortcut: `${modKey}+T`, onClick: ed.trim, disabled: !hasSel },
      { label: 'Silence Selection', onClick: ed.silence, disabled: !hasSel },
      'sep',
      { label: `${settings.snapToZero ? '✓ ' : ''}Snap to Zero Crossings`, onClick: () => settings.set({ snapToZero: !settings.snapToZero }), testId: 'menu-snap' },
      'sep',
      { label: 'Split at Cursor', onClick: ed.splitAtCursor, disabled: !hasAudio, testId: 'menu-split-cursor' },
      { label: 'Split at Markers', onClick: ed.splitAtMarkers, disabled: !doc?.markers.length, testId: 'menu-split-markers' },
      { label: 'Split by Silence', onClick: () => ed.splitBySilence(), disabled: !hasAudio, testId: 'menu-split-silence' },
      { label: 'Join All Open Files', onClick: ed.joinAll, disabled: docs.length < 2, testId: 'menu-join' },
      { label: 'Extract Left Channel', onClick: () => ed.extractChannel(0), disabled: !doc || doc.audio.channels.length < 2 },
      { label: 'Extract Right Channel', onClick: () => ed.extractChannel(1), disabled: !doc || doc.audio.channels.length < 2 },
      'sep',
      { label: 'Select All', shortcut: `${modKey}+A`, onClick: ed.selectAll, disabled: !hasAudio },
      { label: 'Select None', shortcut: 'Esc', onClick: () => ed.setSelection(null), disabled: !hasSel },
      'sep',
      { label: 'Convert to Mono', onClick: () => ed.convertDoc('Convert to mono', (a) => convertChannels(a, 1)), disabled: !doc || doc.audio.channels.length === 1 },
      { label: 'Convert to Stereo', onClick: () => ed.convertDoc('Convert to stereo', (a) => convertChannels(a, 2)), disabled: !doc || doc.audio.channels.length === 2 },
    ],
    Levels: [
      { label: 'Balance Loud Audio…', onClick: fx('balance'), disabled: !hasAudio, testId: 'menu-balance' },
      { label: 'Even Out Volume…', onClick: fx('levelVoice'), disabled: !hasAudio },
      { label: 'Amplify…', onClick: fx('amplify'), disabled: !hasAudio },
      { label: 'Loudness Normalize (LUFS)…', onClick: fx('loudnorm'), disabled: !hasAudio, testId: 'menu-loudnorm' },
      { label: 'Normalize…', onClick: fx('normalize'), disabled: !hasAudio },
      { label: 'Volume Ramp…', onClick: fx('envelope'), disabled: !hasAudio },
      { label: 'Fade In…', onClick: fx('fadeIn'), disabled: !hasAudio },
      { label: 'Fade Out…', onClick: fx('fadeOut'), disabled: !hasAudio },
      { label: 'Compressor…', onClick: fx('compressor'), disabled: !hasAudio },
      { label: 'Limiter…', onClick: fx('limiter'), disabled: !hasAudio },
      { label: 'Noise Gate…', onClick: fx('gate'), disabled: !hasAudio },
    ],
    // effects that already have a home in the Levels or Restore menus are not repeated here
    Effects: EFFECT_CATEGORIES.filter((c) => EFFECTS.some((e) => e.category === c && !IN_OTHER_MENUS.has(e.id))).map((c) => ({
      label: c,
      sub: EFFECTS.filter((e) => e.category === c && !IN_OTHER_MENUS.has(e.id)).map((e) => ({
        label: `${e.name}…`,
        onClick: fx(e.id),
        disabled: !hasAudio || (e.stereoOnly && doc!.audio.channels.length < 2) || (e.needsProfile && !noiseProfile),
      })),
    })),
    Restore: [
      { label: 'Clean Voice (AI)…', onClick: fx('cleanVoice'), disabled: !hasAudio, testId: 'menu-clean-voice' },
      { label: 'Echo Remover…', onClick: fx('dereverb'), disabled: !hasAudio },
      { label: 'Breath Reducer…', onClick: fx('breaths'), disabled: !hasAudio },
      { label: 'Mic Pop Remover…', onClick: fx('pops'), disabled: !hasAudio },
      { label: 'High Pass…', onClick: fx('highpass'), disabled: !hasAudio },
      { label: 'Low Pass…', onClick: fx('lowpass'), disabled: !hasAudio },
      { label: 'DC Offset Correction', onClick: fx('dc'), disabled: !hasAudio },
      { label: 'Multi-band Noise Gating…', onClick: fx('mbgate'), disabled: !hasAudio, testId: 'menu-mbgate' },
      { label: 'Auto Spectral Subtraction…', onClick: fx('denoise'), disabled: !hasAudio },
      { label: 'Grab Noise Sample', onClick: ed.grabNoiseSample, disabled: !hasSel, testId: 'menu-grab-noise' },
      { label: 'Apply Subtraction from Noise Sample…', onClick: fx('denoiseSample'), disabled: !hasAudio || !noiseProfile, testId: 'menu-apply-noise' },
      { label: 'Click/Pop Removal Auto…', onClick: fx('declick'), disabled: !hasAudio },
      { label: 'Click/Pop Removal Manual…', onClick: fx('interpolate'), disabled: !hasSel },
      { label: 'Hum Removal…', onClick: fx('notch'), disabled: !hasAudio },
      { label: 'De-clipper…', onClick: fx('declip'), disabled: !hasAudio },
      { label: 'De-esser…', onClick: fx('deess'), disabled: !hasAudio },
      { label: 'Remove Silence (Shorten Pauses)…', onClick: fx('removeSilence'), disabled: !hasAudio },
      { label: 'Auto-Trim Silence…', onClick: fx('trimSilence'), disabled: !hasAudio },
    ],
    Control: [
      { label: 'Play / Pause', shortcut: 'Space', onClick: ed.togglePlay },
      { label: 'Stop', onClick: ed.stop },
      { label: 'Record', shortcut: 'R', onClick: () => void useRecording.getState().start('auto') },
      { label: 'Record in New Tab', onClick: () => void useRecording.getState().start('new') },
      { label: 'Record Options…', onClick: () => ed.setDialog({ type: 'record' }) },
      { label: loop ? '✓ Loop Playback' : 'Loop Playback', shortcut: 'L', onClick: () => ed.setLoop(!loop) },
      'sep',
      { label: 'Go to Start', shortcut: 'Home', onClick: () => ed.setCursor(0), disabled: !doc },
      { label: 'Go to End', shortcut: 'End', onClick: () => doc && ed.setCursor(length(doc.audio)), disabled: !doc },
    ],
    Generate: [
      { label: 'Tone…', onClick: () => ed.setDialog({ type: 'generate', kind: 'tone' }) },
      { label: 'Noise…', onClick: () => ed.setDialog({ type: 'generate', kind: 'noise' }) },
      { label: 'Insert Silence…', onClick: () => ed.setDialog({ type: 'generate', kind: 'silence' }), disabled: !doc },
      { label: 'DTMF Tones…', onClick: () => ed.setDialog({ type: 'generate', kind: 'dtmf' }) },
    ],
    Bookmark: [
      { label: 'Add Bookmark at Cursor', shortcut: 'M', onClick: ed.addMarker, disabled: !doc },
      { label: 'Next Bookmark', shortcut: ']', onClick: () => ed.jumpMarker(1), disabled: !doc?.markers.length },
      { label: 'Previous Bookmark', shortcut: '[', onClick: () => ed.jumpMarker(-1), disabled: !doc?.markers.length },
      { label: 'Clear All Bookmarks', onClick: () => doc?.markers.forEach((m) => ed.removeMarker(m.id)), disabled: !doc?.markers.length },
    ],
    Region: [
      { label: 'Select Region Between Bookmarks', onClick: ed.selectBetweenMarkers, disabled: !doc },
      { label: 'Zoom to Selection', onClick: () => zoom('selection'), disabled: !hasSel },
    ],
    View: [
      { label: `${doc?.view !== 'spectral' ? '✓ ' : ''}Waveform`, onClick: () => ed.setView('wave'), disabled: !doc, testId: 'menu-view-wave' },
      { label: `${doc?.view === 'spectral' ? '✓ ' : ''}Spectrogram`, onClick: () => ed.setView('spectral'), disabled: !doc, testId: 'menu-view-spectral' },
      'sep',
      { label: 'Amplitude Zoom In', shortcut: 'Alt+Wheel', onClick: () => ed.setAmpZoom(ed.ampZoom * 2), disabled: !hasAudio },
      { label: 'Amplitude Zoom Out', onClick: () => ed.setAmpZoom(ed.ampZoom / 2), disabled: !hasAudio },
      { label: 'Reset Amplitude Zoom', onClick: () => ed.setAmpZoom(1), disabled: !hasAudio },
      'sep',
      { label: 'Zoom In', shortcut: '+', onClick: () => zoom(0.5), disabled: !hasAudio },
      { label: 'Zoom Out', shortcut: '−', onClick: () => zoom(2), disabled: !hasAudio },
      { label: 'Zoom to Fit', shortcut: '0', onClick: () => zoom('fit'), disabled: !hasAudio },
    ],
    Tools: [
      { label: 'Vipad Link (network audio)…', onClick: () => ed.setDialog({ type: 'link' }), testId: 'menu-link' },
      { label: 'Settings…', shortcut: `${modKey}+,`, onClick: () => ed.setDialog({ type: 'settings' }), testId: 'menu-settings' },
      { label: 'Frequency & Loudness Analysis…', onClick: () => ed.setDialog({ type: 'analysis' }), disabled: !hasAudio, testId: 'menu-analysis' },
      { label: 'Batch Processor…', onClick: () => ed.setDialog({ type: 'batch' }) },
    ],
    Window: [
      { label: 'Next File', shortcut: `${modKey}+Alt+→`, onClick: () => cycleFile(1), disabled: docs.length < 2 },
      { label: 'Previous File', shortcut: `${modKey}+Alt+←`, onClick: () => cycleFile(-1), disabled: docs.length < 2 },
      'sep',
      ...(docs.length
        ? docs.map((d, i): Item => ({ label: `${d.id === doc?.id && !multitrack ? '✓ ' : ''}${i + 1}. ${d.name}${d.dirty ? ' •' : ''}`, onClick: () => { useSettings.getState().set({ multitrack: false }); ed.setActive(d.id); }, testId: `win-file-${i}` }))
        : [{ label: 'No open files', disabled: true } as Item]),
      'sep',
      { label: `${!multitrack ? '✓ ' : ''}Waveform Editor`, onClick: () => useSettings.getState().set({ multitrack: false }), testId: 'win-editor' },
      { label: `${multitrack ? '✓ ' : ''}Multitrack Mixer`, onClick: () => useSettings.getState().set({ multitrack: true }), testId: 'win-multitrack' },
      'sep',
      { label: `${settings.showMenuBar ? '✓ ' : ''}Menu Bar`, onClick: () => settings.set({ showMenuBar: !settings.showMenuBar }), testId: 'win-menubar' },
      { label: `${settings.showRibbon ? '✓ ' : ''}Toolbar`, onClick: () => settings.set({ showRibbon: !settings.showRibbon }), testId: 'win-toolbar' },
      { label: `${settings.showSidePanel ? '✓ ' : ''}Effects / Info / Markers Panel`, onClick: () => document.querySelector<HTMLButtonElement>('[data-testid=toggle-panel]')?.click(), testId: 'win-panel' },
      { label: `${settings.showSpectrum ? '✓ ' : ''}Spectrum Analyser`, onClick: () => settings.set({ showSpectrum: !settings.showSpectrum }) },
      'sep',
      { label: 'Full Screen', shortcut: 'F11', onClick: toggleFullscreen },
      { label: 'Reset Layout', onClick: () => settings.set({ showMenuBar: true, showRibbon: true, showSidePanel: true, showSpectrum: true }) },
    ],
    Help: [
      { label: 'Keyboard Shortcuts', shortcut: '?', onClick: () => ed.setDialog({ type: 'shortcuts' }) },
      { label: 'User Guide', onClick: () => window.open('./guide.html', '_blank') },
      { label: 'Check for Updates…', onClick: () => void checkForUpdates(true), testId: 'menu-check-updates' },
      { label: 'Create Shortcut / Install App…', onClick: () => void createShortcut(), testId: 'menu-shortcut' },
      { label: 'Download Desktop & Mobile Apps', onClick: () => window.open('./download.html', '_blank') },
      { label: 'Report a Problem', onClick: () => window.open('https://github.com/abahvictor360-sketch/Vipad/issues', '_blank') },
      { label: 'About Vipad', onClick: () => ed.setDialog({ type: 'about' }) },
    ],
  };
}

export function MainMenu() {
  const [open, setOpen] = useState(false);
  const [cat, setCat] = useState<string | null>('File');
  const ref = useRef<HTMLDivElement>(null);
  const menus = useMenus(open);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);

  const run = (it: Exclude<Item, 'sep'>) => {
    if (it.disabled || !it.onClick) return;
    setOpen(false);
    it.onClick();
  };

  const [subOpen, setSubOpen] = useState<string | null>(null);
  const items = cat ? menus[cat] : [];

  return (
    <div className="mm" ref={ref}>
      <button className={`mm-btn ${open ? 'on' : ''}`} aria-label="Main menu" aria-expanded={open} aria-haspopup="menu" onClick={() => { setOpen((v) => !v); setCat(window.matchMedia('(max-width: 760px)').matches ? null : 'File'); setSubOpen(null); }} data-testid="main-menu">
        <Menu size={20} />
      </button>
      {open && (
        <div className={`mm-panel ${cat ? 'has-cat' : ''}`} role="menu">
          <ul className="mm-cats">
            {Object.keys(menus).map((k) => (
              <li key={k}>
                <button className={cat === k ? 'on' : ''} onMouseEnter={() => window.matchMedia('(hover: hover)').matches && (setCat(k), setSubOpen(null))} onClick={() => { setCat(k); setSubOpen(null); }} data-testid={`mm-${k}`}>
                  {k}
                  <ChevronRight size={15} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          {cat && (
            <ul className="mm-items" aria-label={cat}>
              <li className="mm-back">
                <button onClick={() => setCat(null)}><ChevronLeft size={15} /> {cat}</button>
              </li>
              {items.map((it, i) =>
                it === 'sep' ? (
                  <li key={i} className="mm-sep" role="separator" />
                ) : it.sub ? (
                  <li key={it.label} className="mm-subwrap">
                    <button className={subOpen === it.label ? 'on' : ''} onClick={() => setSubOpen(subOpen === it.label ? null : it.label)} aria-expanded={subOpen === it.label}>
                      <span>{it.label}</span>
                      <ChevronRight size={14} className={subOpen === it.label ? 'rot' : ''} aria-hidden />
                    </button>
                    {subOpen === it.label && (
                      <ul className="mm-sub">
                        {it.sub.map((s) => s !== 'sep' && (
                          <li key={s.label}>
                            <button disabled={s.disabled} onClick={() => run(s)}><span>{s.label}</span></button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ) : (
                  <li key={it.label}>
                    <button role="menuitem" disabled={it.disabled} onClick={() => run(it)} data-testid={it.testId}>
                      <span>{it.label}</span>
                      {it.shortcut && <kbd>{it.shortcut}</kbd>}
                    </button>
                  </li>
                ),
              )}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
