import { useState } from 'react';
import { FilePenLine } from 'lucide-react';
import { Modal } from './Modal';
import { useEditor, setBusy } from '../../store/editor';
import { useSettings } from '../../store/settings';
import { length } from '../../audio/buffer';
import { ExportFormat, ExportOptions, FORMATS, FORMAT_ORDER, estimateSize } from '../../audio/exporter';
import { encodeAudio } from '../../audio/runExport';
import { formatBytes } from '../../app/format';
import { saveAudioAs, saveCurrent } from '../../app/files';
import { ENCODED, QualityField, tooLoudNote, useFormats } from './ExportDialog';

/** Save As: pick a name and a type, either a Vipad project (keeps everything editable) or an audio file. */
export function SaveAsDialog() {
  const doc = useEditor((s) => s.active());
  const formats = useFormats();
  const [name, setName] = useState(doc?.name ?? 'Untitled');
  const [type, setType] = useState<'vipad' | ExportFormat>('vipad');
  const [o, setO] = useState<ExportOptions>(() => {
    const s = useSettings.getState();
    return { format: 'mp3', bitDepth: s.wavBitDepth, bitrate: s.mp3Bitrate, sampleRate: s.exportSampleRate, channels: s.exportChannels, encoding: 'pcm' };
  });
  const st = useEditor.getState();
  const close = () => st.setDialog(null);
  if (!doc) return null;
  const f = type === 'vipad' ? null : FORMATS[type];
  const groups = [...new Set(FORMAT_ORDER.map((x) => FORMATS[x].group))];

  const save = async () => {
    if (f && useEditor.getState().busy) return st.toast('Please wait until the current work is finished.', 'info');
    close();
    if (!f) return saveCurrent(true, name);
    let reduced = 0;
    try {
      const saved = await saveAudioAs(name, f, async () => {
        setBusy(`Saving ${f.label}…`, 0);
        await new Promise((r) => setTimeout(r, 30)); // let the bar appear before encoding starts
        const { blob, reducedDb } = await encodeAudio(doc.audio, { ...o, tags: { title: name } }, (p) => setBusy(`Saving ${f.label}…`, p * ENCODED));
        reduced = reducedDb;
        return blob;
      }, (p) => setBusy(`Saving ${f.label}…`, ENCODED + p * (1 - ENCODED)));
      if (!saved) return;
      st.toast(`Saved ${saved}`, 'success');
      if (reduced) st.toast(tooLoudNote(reduced), 'info');
    } catch (e) {
      st.toast(`Save failed: ${(e as Error).message}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal
      title="Save as"
      subtitle={f ? `${f.label} · about ${formatBytes(estimateSize(doc.audio, o))}` : 'Vipad project · keeps markers and stays editable'}
      onClose={close}
      icon={<FilePenLine size={18} />}
      footer={
        <>
          <span className="spacer" />
          <button className="btn btn-ghost" onClick={close}>Cancel</button>
          <button className="btn btn-primary" onClick={() => void save()} data-testid="save-as-confirm" disabled={!!f && !length(doc.audio)}>Save</button>
        </>
      }
    >
      <div className="params">
        <label className="field">
          <span className="field-label">File name</span>
          <input className="text-input" value={name} onChange={(e) => setName(e.target.value)} data-testid="save-as-name" />
        </label>
        <label className="field">
          <span className="field-label">Save as type</span>
          <select
            value={type}
            data-testid="save-as-type"
            onChange={(e) => {
              const v = e.target.value as 'vipad' | ExportFormat;
              setType(v);
              if (v !== 'vipad') setO({ ...o, format: v });
            }}
          >
            <option value="vipad">Vipad project (.vipad)</option>
            {groups.map((g) => (
              <optgroup key={g} label={g}>
                {FORMAT_ORDER.filter((x) => FORMATS[x].group === g && formats.includes(x)).map((x) => <option key={x} value={x}>{FORMATS[x].label} (.{FORMATS[x].ext})</option>)}
              </optgroup>
            ))}
          </select>
          <small className="field-hint">{f ? f.description : 'Opens again in Vipad with everything in place. Choose MP3 or WAV to share or play it elsewhere.'}</small>
        </label>
        {f && <QualityField o={o} setO={setO} />}
      </div>
    </Modal>
  );
}
