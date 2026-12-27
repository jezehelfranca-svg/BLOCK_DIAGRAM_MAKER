import { useState } from 'react';
import { PAPER_SIZES } from '../../core/projection.js';
import { ModalShell, Field } from './ModalShell.jsx';

const META_FIELDS = [['project', 'Project'], ['documentNo', 'Document Number'], ['client', 'Client'], ['contractor', 'Contractor'], ['title', 'Drawing Set Title'], ['revision', 'Project Revision']];

/**
 * Project meta + the active sheet's title block data.
 * `onSave({ meta, sheet })` receives plain values; the owner applies them in one transaction.
 */
export default function SheetSetupModal({
  meta, sheet, onSave, onClose,
}) {
  const [metaDraft, setMetaDraft] = useState({ ...meta });
  const [sheetDraft, setSheetDraft] = useState({
    sheetNo: sheet.sheetNo, title: sheet.title, revision: sheet.revision, paperSize: sheet.paperSize, showSheet: sheet.titleBlock?.showSheet !== false,
  });
  const setM = (k, v) => setMetaDraft((c) => ({ ...c, [k]: v }));
  const setS = (k, v) => setSheetDraft((c) => ({ ...c, [k]: v }));
  const valid = sheetDraft.sheetNo.trim() && PAPER_SIZES[sheetDraft.paperSize];
  return (
    <ModalShell title="Project & Sheet Set-up" onClose={onClose} className="setup-modal">
      <div className="section-title">Project (all sheets)</div>
      <div className="material-fields">
        {META_FIELDS.map(([key, label]) => <Field key={key} label={label} value={metaDraft[key] || ''} onChange={(v) => setM(key, v)} />)}
      </div>
      <div className="section-title">Active sheet · {sheet.id}</div>
      <div className="material-fields">
        <Field label="Sheet No." value={sheetDraft.sheetNo} onChange={(v) => setS('sheetNo', v)} />
        <Field label="Sheet Title" value={sheetDraft.title} onChange={(v) => setS('title', v)} />
        <Field label="Sheet Revision" value={sheetDraft.revision} onChange={(v) => setS('revision', v)} />
        <Field label="Paper Size">
          <select value={sheetDraft.paperSize} onChange={(e) => setS('paperSize', e.target.value)}>
            {Object.entries(PAPER_SIZES).map(([key, { w, h }]) => <option key={key} value={key}>{key} · {w} × {h}</option>)}
          </select>
        </Field>
      </div>
      <label className="field check"><input type="checkbox" checked={sheetDraft.showSheet} onChange={(e) => setS('showSheet', e.target.checked)} /> Show sheet border, reference grid and title block</label>
      <div className="dialog-actions">
        <button type="button" className="secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="primary" disabled={!valid} onClick={() => onSave({ meta: metaDraft, sheet: { ...sheetDraft, sheetNo: sheetDraft.sheetNo.trim() } })}>Apply</button>
      </div>
    </ModalShell>
  );
}
