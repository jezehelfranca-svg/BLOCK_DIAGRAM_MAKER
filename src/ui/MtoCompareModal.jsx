import { useMemo, useRef, useState } from 'react';
import { ModalShell } from './dialogs/ModalShell.jsx';
import { downloadText } from '../model.js';
import { MAX_MTO_BYTES, parseMtoProject } from '../mto/importer.js';
import { buildProjectFromMto } from '../mto/autoLayout.js';
import { compareProjectWithMto, applyReconcileDecisions, STATUS } from '../mto/reconcile.js';
import { exportD24CableScheduleCsv, exportMtoLogicalSeedJson } from '../mto/exporter.js';

const STATUS_ORDER = ['MTO_ONLY', 'ATTR_DRIFT', 'TAG_CONFLICT', 'DIAGRAM_ONLY', 'MATCHED'];
const STATUS_LABEL = {
  MATCHED: 'Matched', MTO_ONLY: 'MTO only', DIAGRAM_ONLY: 'Diagram only', ATTR_DRIFT: 'Attribute drift', TAG_CONFLICT: 'Tag conflict',
};
const ACTION_LABEL = {
  acceptMto: 'Accept MTO values', linkMatch: 'Link to MTO', addMtoOnly: 'Add from MTO', keepDiagram: 'Keep diagram',
};
const ROW_CAP = 1000;
const fmt = (v) => (v === null || v === undefined || v === '' ? '—' : typeof v === 'number' ? String(Math.round(v * 1e6) / 1e6) : String(v));

/**
 * MTO Bridge: import an Ultimate MTO file as a new hybrid diagram, or compare / reconcile it with the
 * current diagram. All writes are delegated to the host (`onImportNew`, `onApply`) so App keeps one write path.
 */
export default function MtoCompareModal({
  project, sheetId, sheetNo, onImportNew, onApply, onClose,
}) {
  const fileRef = useRef(null);
  const [loaded, setLoaded] = useState(null); // { parsed, warnings, fileName }
  const [error, setError] = useState('');
  const [diff, setDiff] = useState(null);
  const [tab, setTab] = useState('devices');
  const [filter, setFilter] = useState(() => new Set(['MTO_ONLY', 'ATTR_DRIFT', 'TAG_CONFLICT']));
  const [selected, setSelected] = useState(() => new Set());
  const [placeOnSheet, setPlaceOnSheet] = useState(false);
  const [maxPerSheet, setMaxPerSheet] = useState(40);
  const [keepDrawn, setKeepDrawn] = useState(false);

  const readFile = async (file) => {
    setError(''); setDiff(null); setSelected(new Set());
    if (file.size > MAX_MTO_BYTES) { setLoaded(null); setError(`File is ${(file.size / 1048576).toFixed(1)} MB; the limit is ${MAX_MTO_BYTES / 1048576} MB.`); return; }
    try {
      const { parsed, warnings } = parseMtoProject(await file.text(), { sourceFileName: file.name });
      setLoaded({ parsed, warnings, fileName: file.name });
    } catch (e) { setLoaded(null); setError(e.message); }
  };

  const importNew = () => {
    try {
      const { project: next, warnings } = buildProjectFromMto(loaded.parsed, { maxDevicesPerSheet: Number(maxPerSheet) || 40, placement: keepDrawn ? 'mto' : 'auto' });
      onImportNew(next, [...loaded.warnings, ...warnings]);
    } catch (e) { setError(e.message); }
  };

  const compare = () => {
    try {
      const next = compareProjectWithMto(project, loaded.parsed);
      setDiff(next); setTab('devices'); setSelected(new Set());
    } catch (e) { setError(e.message); }
  };

  const rows = useMemo(() => (diff ? diff[tab === 'devices' ? 'devices' : 'connections'] : []), [diff, tab]);
  const visible = useMemo(() => rows.filter((r) => filter.has(r.status)), [rows, filter]);
  const selectable = (r) => r.defaultAction !== 'keepDiagram' && r.status !== STATUS.TAG_CONFLICT;
  const counts = diff ? diff.summary[tab === 'devices' ? 'devices' : 'connections'] : {};

  const toggleFilter = (status) => setFilter((f) => { const n = new Set(f); if (n.has(status)) n.delete(status); else n.add(status); return n; });
  const toggleRow = (key) => setSelected((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const selectVisible = () => setSelected((s) => { const n = new Set(s); for (const r of visible.slice(0, ROW_CAP)) if (selectable(r)) n.add(r.key); return n; });

  const apply = () => {
    const all = [...diff.devices, ...diff.connections];
    const selections = all.filter((r) => selected.has(r.key)).map((r) => ({ key: r.key, action: r.defaultAction }));
    try {
      const result = applyReconcileDecisions(project, diff, selections, { expectedRevision: project.db.revision, placeNewOnSheetId: placeOnSheet ? sheetId : null });
      onApply(result);
    } catch (e) { setError(e.message); }
  };

  return (
    <ModalShell title="MTO Bridge · Ultimate MTO" onClose={onClose} className="wide-modal mto-modal">
      <p>Import an Ultimate MTO JSON export as a new diagram, or compare it with the current diagram. Physical lengths are only ever read from a calibrated MTO; nothing is measured or placed from pixels.</p>
      <div className="mto-row">
        <button type="button" onClick={() => fileRef.current?.click()}>Load Ultimate MTO JSON…</button>
        <input ref={fileRef} hidden type="file" accept="application/json,.json" onChange={(e) => { const f = e.target.files?.[0]; if (f) readFile(f); e.target.value = ''; }} />
        <span className="muted">{loaded ? `${loaded.fileName} · ${loaded.parsed.elements.length} devices · ${loaded.parsed.connections.length} cables` : 'No file loaded'}</span>
      </div>
      {error && <div className="dialog-error" role="alert">{error}</div>}
      {loaded?.parsed.uncalibrated && <div className="mto-banner" role="status">UNCALIBRATED MTO — lengths are unavailable (null) and are neither compared nor imported.</div>}
      {loaded && loaded.warnings.length > 0 && (
        <details className="mto-warnings"><summary>{loaded.warnings.length} import warning(s)</summary><ul>{loaded.warnings.slice(0, 50).map((w) => <li key={w}>{w}</li>)}</ul></details>
      )}

      {loaded && (
        <div className="mto-options">
          <div className="mto-option">
            <strong>A · Import as New Hybrid Diagram</strong>
            <small>Replaces the current project (undoable). Devices are grouped by zone and tiered left to right.</small>
            <label className="mto-inline">Devices per sheet <input type="number" min="5" max="200" value={maxPerSheet} disabled={keepDrawn} onChange={(e) => setMaxPerSheet(e.target.value)} /></label>
            <label className="mto-inline"><input type="checkbox" checked={keepDrawn} onChange={(e) => setKeepDrawn(e.target.checked)} /> Keep the drawn positions (a block diagram drawn in the MTO app: one page per sheet)</label>
            <button type="button" onClick={importNew}>Import as New Hybrid Diagram</button>
          </div>
          <div className="mto-option">
            <strong>B · Compare &amp; Reconcile with Current Diagram</strong>
            <small>Review differences, tick the rows to merge, then apply them as one undo step.</small>
            <button type="button" onClick={compare}>Compare &amp; Reconcile with Current Diagram</button>
          </div>
        </div>
      )}

      {diff && (
        <section className="mto-diff" aria-label="Differences">
          {diff.warnings.map((w) => <div key={w} className="mto-banner">{w}</div>)}
          <div className="mto-row">
            <button type="button" className={tab === 'devices' ? 'active' : ''} onClick={() => setTab('devices')}>Devices ({diff.summary.total.devices})</button>
            <button type="button" className={tab === 'connections' ? 'active' : ''} onClick={() => setTab('connections')}>Connections ({diff.summary.total.connections})</button>
            <span className="mto-sep" />
            {STATUS_ORDER.map((s) => (
              <label key={s} className={`mto-chip mto-${s}`}><input type="checkbox" checked={filter.has(s)} onChange={() => toggleFilter(s)} />{STATUS_LABEL[s]} {counts[s] ?? 0}</label>
            ))}
          </div>
          <div className="mto-table-wrap">
            <table className="mto-table">
              <thead><tr><th /><th>Status</th><th>Diagram</th><th>MTO</th><th>Differences</th><th>Action</th></tr></thead>
              <tbody>
                {visible.slice(0, ROW_CAP).map((r) => (
                  <tr key={r.key} className={`mto-${r.status}`}>
                    <td><input type="checkbox" aria-label={`Select ${r.diagramTag || r.mtoTag}`} disabled={!selectable(r)} checked={selected.has(r.key)} onChange={() => toggleRow(r.key)} /></td>
                    <td>{STATUS_LABEL[r.status]}</td>
                    <td>{r.diagramTag || r.diagramId || '—'}</td>
                    <td>{r.mtoTag || r.mtoSourceId || '—'}</td>
                    <td>{r.diffs.length ? r.diffs.map((d) => <div key={d.field}><b>{d.field}</b>: {fmt(d.diagram)} → {fmt(d.mto)}</div>) : (r.conflictWith.length ? `Tag also used by ${r.conflictWith.join(', ')}` : '')}</td>
                    <td>{selectable(r) ? ACTION_LABEL[r.defaultAction] : r.status === STATUS.TAG_CONFLICT ? 'Resolve by renaming' : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {visible.length > ROW_CAP && <div className="muted">Showing the first {ROW_CAP} of {visible.length} rows; narrow the filters to see the rest.</div>}
            {!visible.length && <div className="muted">No rows match the selected filters.</div>}
          </div>
          <div className="mto-row">
            <button type="button" onClick={selectVisible}>Select all visible</button>
            <button type="button" onClick={() => setSelected(new Set())}>Clear selection</button>
            <label className="mto-inline"><input type="checkbox" checked={placeOnSheet} onChange={(e) => setPlaceOnSheet(e.target.checked)} /> Place new MTO devices on {sheetNo || 'the current sheet'} (otherwise they stay unplaced)</label>
            <button type="button" className="mto-apply" disabled={!selected.size} onClick={apply}>Apply Selected Changes ({selected.size})</button>
          </div>
        </section>
      )}

      <div className="mto-row mto-exports">
        <span className="muted">Quick exports of the current diagram:</span>
        <button type="button" onClick={() => downloadText(`${project.db.meta.documentNo || 'Cable_Schedule'}_D-024.csv`, exportD24CableScheduleCsv(project), 'text/csv')}>Download D-024 Cable Schedule CSV</button>
        <button type="button" onClick={() => downloadText(`${project.db.meta.documentNo || 'Block_Diagram'}_MTO_seed.json`, exportMtoLogicalSeedJson(project))}>Download MTO Logical Seed JSON</button>
      </div>
    </ModalShell>
  );
}
