import { useEffect, useState } from 'react';
import { Mic } from 'lucide-react';
import { useRecording } from '../store/recording';
import { useSettings } from '../store/settings';

/** Volume Vipad is using at this moment, while it manages the microphone during a recording. */
function useAutoVolume(on: boolean) {
  const recorder = useRecording((s) => s.recorder);
  const [v, setV] = useState<number | null>(null);
  useEffect(() => {
    if (!on || !recorder) { setV(null); return; }
    const t = setInterval(() => setV(recorder.volumeNow), 150);
    return () => clearInterval(t);
  }, [on, recorder]);
  return v;
}

/** How loud the microphone is recorded. Works before and during a recording. */
export function MicVolume({ testId = 'mic-volume' }: { testId?: string }) {
  const auto = useSettings((s) => s.micAutoVolume);
  const set = useSettings((s) => s.set);
  const chosen = useSettings((s) => s.micVolume);
  const v = useAutoVolume(auto) ?? chosen;
  const pct = `${Math.round(v * 100)}%`;
  return (
    <div className="mic-volume-row">
      <label className="mini-slider mic-volume" title={auto ? `Microphone volume: ${pct}, managed by Vipad. Move the slider to set it yourself.` : `Microphone volume: ${pct}. Changes how loud the recording is.`}>
        <Mic size={16} aria-hidden />
        <input type="range" min={0} max={3} step={0.05} value={v} aria-label="Microphone volume" aria-valuetext={pct} data-testid={testId} onChange={(e) => set({ micVolume: Number(e.target.value), micAutoVolume: false })} />
        <span className="mic-volume-pct" aria-hidden>{pct}</span>
      </label>
      <button type="button" className={`mic-auto ${auto ? 'on' : ''}`} aria-pressed={auto} aria-label="Automatic microphone volume" title="Automatic: turns the microphone down when it is too loud and up when it is too quiet" data-testid={`${testId}-auto`} onClick={() => set({ micAutoVolume: !auto })}>Auto</button>
    </div>
  );
}
