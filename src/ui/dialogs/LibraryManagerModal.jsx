import { useMemo, useState } from 'react';
import { adoptLibrary, LibraryRefusedError } from '../../core/catalog.js';
import { ModalShell, ErrorLine } from './ModalShell.jsx';

const describeError = (error) => (error instanceof LibraryRefusedError ? `${error.code}: ${error.message}` : `Error: ${error.message}`);

/**
 * Show the adopted `libraryRef` and adopt / import a core library or overlay JSON.
 * Adoption is previewed first (pure `adoptLibrary`); refusals are reported with their error code.
 * `onApply(library)` lets the owner re-run adoptLibrary inside a transaction.
 */
export default function LibraryManagerModal({
  project, bundledLibrary, onApply, onClose,
}) {
  const ref = project.db.libraryRef;
  const [incoming, setIncoming] = useState(null); // { label, library }
  const [loadError, setLoadError] = useState('');
  const [applyError, setApplyError] = useState('');

  const preview = useMemo(() => {
    if (!incoming) return null;
    try { return { result: adoptLibrary(project, incoming.library) }; } catch (e) { return { error: describeError(e) }; }
  }, [project, incoming]);

  const readFile = async (file) => {
    if (!file) return;
    setLoadError(''); setApplyError('');
    try {
      const library = JSON.parse(await file.text());
      setIncoming({ label: file.name, library });
    } catch (e) { setIncoming(null); setLoadError(`"${file.name}" is not valid JSON: ${e.message}`); }
  };
  const apply = () => {
    setApplyError('');
    try { onApply(incoming.library); } catch (e) { setApplyError(describeError(e)); }
  };
  const result = preview?.result;

  return (
    <ModalShell title="Material Library" onClose={onClose} className="wide-modal">
      <div className="library-status">
        <div><span className="muted">Adopted by this project</span><strong>{ref ? `${ref.libraryId} · revision ${ref.revision}` : 'none yet'}</strong></div>
        <div><span className="muted">Bundled with this build</span><strong>{bundledLibrary ? `${bundledLibrary.libraryId} · revision ${bundledLibrary.revision} · ${bundledLibrary.materials?.length ?? 0} materials` : 'n/a'}</strong></div>
      </div>
      <p>Adopting never downgrades a revision, never changes an existing material&apos;s non-empty fields and never invents missing codes.</p>
      <div className="dialog-actions left">
        {bundledLibrary && <button type="button" className="secondary" onClick={() => { setLoadError(''); setIncoming({ label: 'bundled library', library: bundledLibrary }); }}>Review bundled library</button>}
        <label className="file-button">Import core.json / overlay JSON<input type="file" accept="application/json,.json" onChange={(e) => { readFile(e.target.files?.[0]); e.target.value = ''; }} /></label>
      </div>
      <ErrorLine>{loadError}</ErrorLine>
      {incoming && (
        <div className="renumber-preview">
          <div className="muted">Source: {incoming.label}</div>
          <ErrorLine>{preview?.error}</ErrorLine>
          {result && (
            <>
              <div className="muted">
                {result.added.length} to add · {result.filled.length} to fill · {result.skipped.length} unchanged/skipped → {result.project.db.libraryRef.libraryId} · revision {result.project.db.libraryRef.revision}
              </div>
              {result.added.length > 0 && <div className="library-ids">Add: {result.added.slice(0, 12).join(', ')}{result.added.length > 12 ? ` … +${result.added.length - 12}` : ''}</div>}
              {result.warnings.map((w) => <div key={w} className="muted">⚠ {w}</div>)}
              <ErrorLine>{applyError}</ErrorLine>
              <div className="dialog-actions">
                <button type="button" className="primary" onClick={apply}>Adopt library</button>
              </div>
            </>
          )}
        </div>
      )}
    </ModalShell>
  );
}
