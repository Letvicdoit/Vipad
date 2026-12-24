import { useEffect, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { useEditor } from '../store/editor';
import { canChooseFolder, chooseExportFolder, exportFolderName } from '../app/exportFolder';

/** Shows where exports are saved and lets the user change it. Hidden where the platform has no such choice. */
export function ExportFolderField() {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => { void exportFolderName().then(setName); }, []);
  if (!canChooseFolder()) return null;
  const choose = async () => {
    try {
      const picked = await chooseExportFolder();
      if (picked) setName(picked);
    } catch (e) {
      useEditor.getState().toast(`Could not use that folder: ${(e as Error).message}`, 'error');
    }
  };
  return (
    <div className="field">
      <span className="field-label">Save to folder</span>
      <div className="folder-row">
        <span className="folder-name" title={name ?? undefined} data-testid="export-folder">{name ?? 'Browser downloads'}</span>
        <button type="button" className="btn btn-ghost" onClick={() => void choose()} data-testid="export-folder-choose"><FolderOpen size={16} /> {name ? 'Change' : 'Choose folder'}</button>
      </div>
      <small className="field-hint">{name ? 'Exports are saved here straight away, without asking.' : 'Choose a folder to save exports there without being asked.'}</small>
    </div>
  );
}
