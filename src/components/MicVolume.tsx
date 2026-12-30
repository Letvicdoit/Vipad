import { Mic } from 'lucide-react';
import { useSettings } from '../store/settings';

/** How loud the microphone is recorded. Works before and during a recording. */
export function MicVolume({ testId = 'mic-volume' }: { testId?: string }) {
  const v = useSettings((s) => s.micVolume);
  const pct = `${Math.round(v * 100)}%`;
  return (
    <label className="mini-slider mic-volume" title={`Microphone volume: ${pct}. Changes how loud the recording is.`}>
      <Mic size={16} aria-hidden />
      <input type="range" min={0} max={3} step={0.05} value={v} aria-label="Microphone volume" aria-valuetext={pct} data-testid={testId} onChange={(e) => useSettings.getState().set({ micVolume: Number(e.target.value) })} />
      <span className="mic-volume-pct" aria-hidden>{pct}</span>
    </label>
  );
}
