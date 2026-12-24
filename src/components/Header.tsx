import { useRef, useState } from 'react';
import {
  FilePlus2, FolderOpen, Save, FilePenLine, Download, Undo2, Redo2, Scissors, Copy, ClipboardPaste, ClipboardPlus, Trash2, Crop, VolumeX, TextSelect,
  Volume2, ArrowUpFromLine, Ear, MoveUpRight, TrendingUp, TrendingDown, Minimize2, ArrowUpToLine, DoorClosed,
  Pipette, Sparkles, WandSparkles, Fence, Eraser, Pencil, ZapOff, Baseline, Spline, Wind, TimerOff, ArrowUpWideNarrow, ArrowDownWideNarrow, Shrink,
  SlidersVertical, Drum, Bell, Gauge, Timer, Music2, Rewind, Repeat2, Church, Users, Zap, Waves, Orbit, LayoutGrid,
  AudioWaveform, Tv, BetweenHorizontalStart, Hash, BarChart3, AudioLines, UnfoldVertical, FoldVertical, ScanSearch, LocateFixed, Flag, Disc, Headphones,
  Split, SquareSplitHorizontal, Bookmark, Merge, FileInput, Settings as SettingsIcon, Radio, LineChart, Layers, Library, Keyboard, Info, PanelRight,
  MicVocal, Scale, EarOff, Speech, CircleOff, Equal,
} from 'lucide-react';
import { useEditor } from '../store/editor';
import { Logo } from './Logo';
import { zoom } from './Transport';
import { convertChannels } from '../audio/effects';
import { modKey } from '../app/format';
import { MainMenu } from './MainMenu';
import { AutosaveBadge } from './Chrome';
import { saveCurrent, saveAs, pickAndOpen } from '../app/files';
import { useRecording } from '../store/recording';
import { useMultitrack } from '../store/multitrack';
import { sessionLength } from '../audio/mixer';
import { exportMix } from './MultiTrack';
import { pickAndInsertFile } from '../app/pickFile';
import { RecBadge } from './RecBadge';
import { LinkBadge } from './dialogs/LinkDialog';
import { MenuBar } from './MenuBar';
import { useSettings } from '../store/settings';

type Tab = 'home' | 'levels' | 'effects' | 'restore' | 'generate' | 'view' | 'tools';

interface Btn { label: string; icon: React.ReactNode; onClick: () => void; title?: string; disabled?: boolean; testId?: string }

function Group({ title, items }: { title: string; items: Btn[] }) {
  return (
    <div className="rb-group" role="group" aria-label={title}>
      <div className="rb-items">
        {items.map((b) => (
          <button key={b.label} className="rb-btn" onClick={b.onClick} title={b.title ?? b.label} disabled={b.disabled} data-testid={b.testId}>
            {b.icon}
            <span>{b.label}</span>
          </button>
        ))}
      </div>
      <div className="rb-title">{title}</div>
    </div>
  );
}

export function Header({ onToggleSidebar }: { onToggleSidebar: () => void }) {
  const [tab, setTab] = useState<Tab>('home');
  const fileRef = useRef<HTMLInputElement>(null);
  const doc = useEditor((s) => s.active());
  const clipboard = useEditor((s) => s.clipboard);
  const follow = useSettings((s) => s.followPlayhead);
  const multitrack = useSettings((s) => s.multitrack);
  const showMenuBar = useSettings((s) => s.showMenuBar);
  const showRibbon = useSettings((s) => s.showRibbon);
  const noiseProfile = useEditor((s) => s.noiseProfile);
  useEditor((s) => s.docs); // re-render when history changes
  const st = useEditor.getState();
  const hasSel = !!doc?.selection;
  const hasAudio = !!doc && doc.audio.channels[0].length > 0;
  const mtLength = useMultitrack((m) => sessionLength(m.session));
  const busy = useEditor((s) => !!s.busy);
  const recBusy = useRecording((r) => r.status !== 'idle');
  // undo / redo for whichever editor is showing (waveform file or multitrack session)
  const mtUndo = useMultitrack((m) => m.undoStack.length);
  const mtRedo = useMultitrack((m) => m.redoStack.length);
  const undo = multitrack
    ? { can: !!mtUndo && !recBusy, label: '', run: () => useMultitrack.getState().undo() }
    : { can: !!doc?.history.canUndo && !recBusy, label: doc?.history.undoLabel ?? '', run: st.undo };
  const redo = multitrack
    ? { can: !!mtRedo && !recBusy, label: '', run: () => useMultitrack.getState().redo() }
    : { can: !!doc?.history.canRedo && !recBusy, label: doc?.history.redoLabel ?? '', run: st.redo };
  const fx = (id: string) => () => st.setDialog({ type: 'effect', effectId: id });

  const groups: Record<Tab, { title: string; items: Btn[] }[]> = {
    home: [
      {
        title: 'File',
        items: [
          { label: 'New', icon: <FilePlus2 size={18} />, onClick: () => st.setDialog({ type: 'new' }), title: `New (${modKey}+N)` },
          { label: 'Open', icon: <FolderOpen size={18} />, onClick: () => void pickAndOpen(), title: `Open an audio file or a Vipad project (${modKey}+O)`, testId: 'open' },
          { label: 'Save', icon: <Save size={18} />, onClick: () => void saveCurrent(), disabled: !doc, title: `Save as a Vipad project you can keep editing (${modKey}+S)`, testId: 'save' },
          { label: 'Save As', icon: <FilePenLine size={18} />, onClick: saveAs, disabled: !doc, title: `Save under a new name or as MP3, WAV, FLAC and more (${modKey}+Shift+S)`, testId: 'save-as' },
        ],
      },
      {
        title: 'One-click fix',
        items: [
          { label: 'Clean Voice', icon: <MicVocal size={18} />, onClick: () => void st.quickFix('cleanVoice'), disabled: !hasAudio || busy, title: 'AI removes background noise and keeps the voice. Works on the selection, or the whole file.', testId: 'clean-voice' },
          { label: 'Balance Loud', icon: <Scale size={18} />, onClick: () => void st.quickFix('balance'), disabled: !hasAudio || busy, title: 'Bring audio that is too loud or uneven to a comfortable, steady level', testId: 'balance-loud' },
        ],
      },
      {
        title: 'Edit',
        items: [
          { label: 'Cut', icon: <Scissors size={18} />, onClick: st.cut, disabled: !hasSel, testId: 'cut' },
          { label: 'Copy', icon: <Copy size={18} />, onClick: st.copy, disabled: !hasSel, testId: 'copy' },
          { label: 'Paste', icon: <ClipboardPaste size={18} />, onClick: () => st.paste(), disabled: !clipboard || !doc, testId: 'paste' },
          { label: 'Mix Paste', icon: <ClipboardPlus size={18} />, onClick: () => st.paste(true), disabled: !clipboard || !doc, title: 'Overlay clipboard onto audio' },
          { label: 'Delete', icon: <Trash2 size={18} />, onClick: st.deleteSel, disabled: !hasSel, testId: 'delete' },
          { label: 'Trim', icon: <Crop size={18} />, onClick: st.trim, disabled: !hasSel, title: 'Keep only the selection', testId: 'trim' },
          { label: 'Silence', icon: <VolumeX size={18} />, onClick: st.silence, disabled: !hasSel, title: 'Silence the selection', testId: 'silence' },
          { label: 'Select All', icon: <TextSelect size={18} />, onClick: st.selectAll, disabled: !hasAudio, testId: 'select-all' },
        ],
      },
    ],
    levels: [
      {
        title: 'Levels',
        items: [
          { label: 'Amplify', icon: <Volume2 size={18} />, onClick: fx('amplify'), disabled: !hasAudio, testId: 'fx-amplify' },
          { label: 'Normalize', icon: <ArrowUpFromLine size={18} />, onClick: fx('normalize'), disabled: !hasAudio, testId: 'fx-normalize' },
          { label: 'Loudness', icon: <Ear size={18} />, onClick: fx('loudnorm'), disabled: !hasAudio, title: 'Loudness Normalize (LUFS)', testId: 'fx-loudnorm' },
          { label: 'Ramp', icon: <MoveUpRight size={18} />, onClick: fx('envelope'), disabled: !hasAudio, title: 'Volume ramp' },
          { label: 'Fade In', icon: <TrendingUp size={18} />, onClick: fx('fadeIn'), disabled: !hasAudio },
          { label: 'Fade Out', icon: <TrendingDown size={18} />, onClick: fx('fadeOut'), disabled: !hasAudio },
        ],
      },
      {
        title: 'Dynamics',
        items: [
          { label: 'Compressor', icon: <Minimize2 size={18} />, onClick: fx('compressor'), disabled: !hasAudio },
          { label: 'Limiter', icon: <ArrowUpToLine size={18} />, onClick: fx('limiter'), disabled: !hasAudio },
          { label: 'Even Out', icon: <Equal size={18} />, onClick: fx('levelVoice'), disabled: !hasAudio, title: 'Even out quiet and loud speech' },
          { label: 'Noise Gate', icon: <DoorClosed size={18} />, onClick: fx('gate'), disabled: !hasAudio },
        ],
      },
    ],
    restore: [
      {
        title: 'Noise reduction',
        items: [
          { label: 'Grab Noise', icon: <Pipette size={18} />, onClick: st.grabNoiseSample, disabled: !hasSel, title: 'Grab Noise Sample — select a noise-only section first', testId: 'rb-grab-noise' },
          { label: 'From Sample', icon: <Sparkles size={18} />, onClick: fx('denoiseSample'), disabled: !hasAudio || !noiseProfile, title: 'Apply Subtraction from Noise Sample', testId: 'rb-apply-noise' },
          { label: 'Auto Clean', icon: <WandSparkles size={18} />, onClick: fx('denoise'), disabled: !hasAudio, title: 'Automatic noise reduction (spectral subtraction)' },
          { label: 'Multi-band Gate', icon: <Fence size={18} />, onClick: fx('mbgate'), disabled: !hasAudio },
        ],
      },
      {
        title: 'Repair',
        items: [
          { label: 'Click/Pop Auto', icon: <Eraser size={18} />, onClick: fx('declick'), disabled: !hasAudio },
          { label: 'Click/Pop Manual', icon: <Pencil size={18} />, onClick: fx('interpolate'), disabled: !hasSel, title: 'Select a tiny region around the click first' },
          { label: 'Hum', icon: <ZapOff size={18} />, onClick: fx('notch'), disabled: !hasAudio, title: 'Hum removal' },
          { label: 'DC Offset', icon: <Baseline size={18} />, onClick: fx('dc'), disabled: !hasAudio },
          { label: 'De-clip', icon: <Spline size={18} />, onClick: fx('declip'), disabled: !hasAudio },
          { label: 'Remove Echo', icon: <EarOff size={18} />, onClick: fx('dereverb'), disabled: !hasAudio, title: 'Dry out room echo' },
          { label: 'Breaths', icon: <Speech size={18} />, onClick: fx('breaths'), disabled: !hasAudio, title: 'Turn down breaths between words' },
          { label: 'Mic Pops', icon: <CircleOff size={18} />, onClick: fx('pops'), disabled: !hasAudio, title: 'Soften “p” and “b” thumps' },
          { label: 'De-ess', icon: <Wind size={18} />, onClick: fx('deess'), disabled: !hasAudio },
          { label: 'Shorten Pauses', icon: <TimerOff size={18} />, onClick: fx('removeSilence'), disabled: !hasAudio, title: 'Remove silence / shorten long pauses' },
        ],
      },
      {
        title: 'Filters',
        items: [
          { label: 'High Pass', icon: <ArrowUpWideNarrow size={18} />, onClick: fx('highpass'), disabled: !hasAudio },
          { label: 'Low Pass', icon: <ArrowDownWideNarrow size={18} />, onClick: fx('lowpass'), disabled: !hasAudio },
          { label: 'Trim Silence', icon: <Shrink size={18} />, onClick: fx('trimSilence'), disabled: !hasAudio, title: 'Trim silence from the start and end' },
        ],
      },
    ],
    effects: [
      {
        title: 'EQ & tone',
        items: [
          { label: 'Equalizer', icon: <SlidersVertical size={18} />, onClick: fx('eq'), disabled: !hasAudio, testId: 'fx-eq' },
          { label: 'Bass', icon: <Drum size={18} />, onClick: fx('bass'), disabled: !hasAudio },
          { label: 'Treble', icon: <Bell size={18} />, onClick: fx('treble'), disabled: !hasAudio },
        ],
      },
      {
        title: 'Time & pitch',
        items: [
          { label: 'Speed', icon: <Gauge size={18} />, onClick: fx('speed'), disabled: !hasAudio },
          { label: 'Tempo', icon: <Timer size={18} />, onClick: fx('tempo'), disabled: !hasAudio },
          { label: 'Pitch', icon: <Music2 size={18} />, onClick: fx('pitch'), disabled: !hasAudio },
          { label: 'Reverse', icon: <Rewind size={18} />, onClick: fx('reverse'), disabled: !hasAudio, testId: 'fx-reverse' },
        ],
      },
      {
        title: 'Space & colour',
        items: [
          { label: 'Echo', icon: <Repeat2 size={18} />, onClick: fx('echo'), disabled: !hasAudio },
          { label: 'Reverb', icon: <Church size={18} />, onClick: fx('reverb'), disabled: !hasAudio },
          { label: 'Chorus', icon: <Users size={18} />, onClick: fx('chorus'), disabled: !hasAudio },
          { label: 'Distortion', icon: <Zap size={18} />, onClick: fx('distortion'), disabled: !hasAudio },
          { label: 'Flanger', icon: <Waves size={18} />, onClick: fx('flanger'), disabled: !hasAudio },
          { label: 'Phaser', icon: <Orbit size={18} />, onClick: fx('phaser'), disabled: !hasAudio },
        ],
      },
      {
        title: 'Browse',
        items: [{ label: 'All Effects', icon: <LayoutGrid size={18} />, onClick: onToggleSidebar, title: 'Browse and search every effect in the side panel' }],
      },
    ],
    generate: [
      {
        title: 'Generate',
        items: [
          { label: 'Tone', icon: <AudioWaveform size={18} />, onClick: () => st.setDialog({ type: 'generate', kind: 'tone' }), testId: 'gen-tone' },
          { label: 'Noise', icon: <Tv size={18} />, onClick: () => st.setDialog({ type: 'generate', kind: 'noise' }) },
          { label: 'Insert Silence', icon: <BetweenHorizontalStart size={18} />, onClick: () => st.setDialog({ type: 'generate', kind: 'silence' }), disabled: !doc },
          { label: 'DTMF', icon: <Hash size={18} />, onClick: () => st.setDialog({ type: 'generate', kind: 'dtmf' }) },
        ],
      },
    ],
    view: [
      {
        title: 'View',
        items: [
          { label: doc?.view === 'spectral' ? 'Waveform' : 'Spectrogram', icon: doc?.view === 'spectral' ? <AudioLines size={18} /> : <BarChart3 size={18} />, onClick: () => st.setView(doc?.view === 'spectral' ? 'wave' : 'spectral'), disabled: !hasAudio, title: 'Switch between waveform and spectrogram (frequency) view', testId: 'rb-spectrogram' },
          { label: 'Taller', icon: <UnfoldVertical size={18} />, onClick: () => st.setAmpZoom(st.ampZoom * 2), disabled: !hasAudio, title: 'Vertical (amplitude) zoom in — Alt+wheel' },
          { label: 'Shorter', icon: <FoldVertical size={18} />, onClick: () => st.setAmpZoom(st.ampZoom / 2), disabled: !hasAudio, title: 'Vertical (amplitude) zoom out' },
          { label: 'Zoom to Selection', icon: <ScanSearch size={18} />, onClick: () => zoom('selection'), disabled: !hasSel },
          { label: follow ? 'Follow: On' : 'Follow: Off', icon: <LocateFixed size={18} />, onClick: () => useSettings.getState().set({ followPlayhead: !follow }), title: 'Auto-scroll with the playhead' },
        ],
      },
      {
        title: 'Markers',
        items: [{ label: 'Add Marker', icon: <Flag size={18} />, onClick: st.addMarker, disabled: !doc, title: 'Add marker at cursor (M)' }],
      },
      {
        title: 'Channels',
        items: [
          { label: 'To Mono', icon: <Disc size={18} />, onClick: () => st.convertDoc('Convert to mono', (a) => convertChannels(a, 1)), disabled: !doc || doc.audio.channels.length === 1 },
          { label: 'To Stereo', icon: <Headphones size={18} />, onClick: () => st.convertDoc('Convert to stereo', (a) => convertChannels(a, 2)), disabled: !doc || doc.audio.channels.length === 2 },
        ],
      },
    ],
    tools: [
      {
        title: 'Split & join',
        items: [
          { label: 'Split Here', icon: <Split size={18} />, onClick: st.splitAtCursor, disabled: !hasAudio, title: 'Split the file at the cursor into two files', testId: 'rb-split-cursor' },
          { label: 'At Markers', icon: <Bookmark size={18} />, onClick: st.splitAtMarkers, disabled: !doc?.markers.length, title: 'Split into one file per marked region' },
          { label: 'By Silence', icon: <SquareSplitHorizontal size={18} />, onClick: () => st.splitBySilence(), disabled: !hasAudio, title: 'Split wherever there is a pause', testId: 'rb-split-silence' },
          { label: 'Join All', icon: <Merge size={18} />, onClick: st.joinAll, disabled: useEditor.getState().docs.length < 2, title: 'Join all open files into one', testId: 'rb-join' },
          { label: 'Insert File', icon: <FileInput size={18} />, onClick: pickAndInsertFile, disabled: !doc, title: 'Insert another audio file at the cursor' },
        ],
      },
      {
        title: 'Tools',
        items: [
          { label: 'Settings', icon: <SettingsIcon size={18} />, onClick: () => st.setDialog({ type: 'settings' }), testId: 'rb-settings' },
          { label: 'Vipad Link', icon: <Radio size={18} />, onClick: () => st.setDialog({ type: 'link' }), title: 'Send or receive audio over the network', testId: 'rb-link' },
          { label: 'Analysis', icon: <LineChart size={18} />, onClick: () => st.setDialog({ type: 'analysis' }), disabled: !hasAudio, title: 'Frequency & loudness analysis', testId: 'rb-analysis' },
          { label: 'Batch', icon: <Layers size={18} />, onClick: () => st.setDialog({ type: 'batch' }), title: 'Batch processor' },
          { label: 'Library', icon: <Library size={18} />, onClick: () => st.setDialog({ type: 'library' }), title: 'Library & recently closed files' },
          { label: 'Shortcuts', icon: <Keyboard size={18} />, onClick: () => st.setDialog({ type: 'shortcuts' }) },
          { label: 'About', icon: <Info size={18} />, onClick: () => st.setDialog({ type: 'about' }) },
        ],
      },
    ],
  };

  const TABS: [Tab, string][] = [['home', 'Home'], ['levels', 'Levels'], ['effects', 'Effects'], ['restore', 'Restore'], ['generate', 'Generate'], ['view', 'View'], ['tools', 'Tools']];

  return (
    <header className={`app-header ${showMenuBar ? 'has-menubar' : ''}`}>
      {showMenuBar && <MenuBar />}
      <div className="topbar">
        <MainMenu />
        <a className="brand" href="./" title="Vipad home">
          <Logo size={28} />
          <span>Vipad</span>
        </a>
        {multitrack ? <div className="tabs mt-title">Multitrack</div> : <nav className="tabs" role="tablist" aria-label="Toolbar sections">
          {TABS.map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)} data-testid={`tab-${id}`}>
              {label}
            </button>
          ))}
        </nav>}
        <div className="topbar-actions">
          <div className="undo-redo" role="group" aria-label="Undo and redo">
            <button className="icon-btn" onClick={undo.run} disabled={!undo.can} title={`Undo${undo.label ? ` ${undo.label}` : ''} (${modKey}+Z)`} aria-label={`Undo${undo.label ? ` ${undo.label}` : ''}`} data-testid="undo"><Undo2 size={18} /></button>
            <button className="icon-btn" onClick={redo.run} disabled={!redo.can} title={`Redo${redo.label ? ` ${redo.label}` : ''} (${modKey}+Shift+Z)`} aria-label={`Redo${redo.label ? ` ${redo.label}` : ''}`} data-testid="redo"><Redo2 size={18} /></button>
          </div>
          <AutosaveBadge />
          <label className="mt-switch" title={recBusy ? 'Finish the recording first' : 'Turn multitrack mode on or off'}>
            <span className="hide-sm">Multitrack</span>
            <input type="checkbox" role="switch" aria-label="Multitrack mode" checked={multitrack} disabled={recBusy} onChange={(e) => useSettings.getState().set({ multitrack: e.target.checked })} data-testid="multitrack-toggle" />
          </label>
          <LinkBadge />
          <RecBadge />
          <button className="btn btn-primary btn-sm" disabled={multitrack ? !mtLength : !hasAudio} onClick={() => (multitrack ? exportMix() : st.setDialog({ type: 'export' }))} title={multitrack ? 'Export the multitrack mix' : `Export audio (${modKey}+E)`} data-testid="export">
            <Download size={15} /> <span className="hide-sm">Export</span>
          </button>
          <button className="icon-btn" aria-label="Show or hide the Effects, Info and Markers panel" title="Show / hide side panel" onClick={onToggleSidebar} data-testid="toggle-panel">
            <PanelRight size={18} />
          </button>
        </div>
      </div>
      {!multitrack && showRibbon && (
        <div className="ribbon" role="toolbar" aria-label={`${tab} tools`}>
          {groups[tab].map((g) => <Group key={g.title} {...g} />)}
        </div>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="audio/*,video/*,.vipad,.wav,.mp3,.ogg,.oga,.flac,.m4a,.aac,.webm,.opus,.aif,.aiff,.aifc,.au,.snd,.caf,.mp4,.wma"
        multiple
        className="sr-only"
        data-testid="file-input"
        onChange={(e) => {
          if (e.target.files?.length) void st.openFiles(e.target.files);
          e.target.value = '';
        }}
      />
    </header>
  );
}
