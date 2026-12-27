import { useMemo, useState } from 'react';
import {
  boqToCsv, buildOpcCrossReference, computeBoqSummary, roundUpHundredth,
} from '../core/calculators.js';
import { connectionSheetId } from '../core/validation.js';
import { downloadText } from '../model.js';
import { formatLengthCell } from './edges/format.js';

const TABS = [
  ['equipment', 'Equipment Register'],
  ['cables', 'Cable & Circuit Schedule'],
  ['opc', 'OPC Cross-Reference'],
  ['boq', 'BOQ Roll-up'],
];
const ROW_LIMIT = 300;

const has = (query, ...values) => !query || values.some((v) => String(v ?? '').toLowerCase().includes(query));

/** '' -> null (when allowed); otherwise a finite number, else `undefined` (= invalid input). */
function parseNumber(text, { nullable = true, min = null } = {}) {
  const s = String(text).trim();
  if (s === '') return nullable ? null : undefined;
  const n = Number(s);
  if (!Number.isFinite(n) || (min !== null && n < min)) return undefined;
  return n;
}

/** Text cell that shows `display(value)` at rest and the full-precision value while it is being edited. */
function EditCell({
  value, onCommit, display, disabled = false, type = 'text', label,
}) {
  const [draft, setDraft] = useState(null);
  const raw = value === null || value === undefined ? '' : String(value);
  const shown = draft !== null ? draft : (display ? display(value) ?? '' : raw);
  const finish = (commit) => {
    if (commit && draft !== null && draft !== raw) onCommit(draft);
    setDraft(null);
  };
  return (
    <input
      className="grid-cell"
      type={type}
      aria-label={label}
      value={shown}
      disabled={disabled}
      onFocus={() => setDraft(raw)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        else if (e.key === 'Escape') { setDraft(raw); e.currentTarget.blur(); }
      }}
    />
  );
}

const Unknown = () => <span className="badge badge-unknown" title="No calibrated / known value; never treated as 0">UNKNOWN</span>;

function Table({ headers, children, empty }) {
  return (
    <div className="grid-scroll">
      <table className="eng-table">
        <thead><tr>{headers.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
      {empty && <div className="grid-empty">{empty}</div>}
    </div>
  );
}

function ShowMore({ total, shown, onAll }) {
  if (total <= shown) return null;
  return <div className="grid-more">Showing {shown} of {total} rows. <button type="button" onClick={onAll}>Show all</button></div>;
}

// ---------------------------------------------------------------------------
// Equipment Register
// ---------------------------------------------------------------------------
function EquipmentGrid({
  project, activeSheetId, lockedSubsystems, onCommit, onNotify, onJump, onPlace,
}) {
  const [query, setQuery] = useState('');
  const [subsystem, setSubsystem] = useState('');
  const [showAll, setShowAll] = useState(false);
  const { elements } = project.db;
  const locked = useMemo(() => new Set(lockedSubsystems || []), [lockedSubsystems]);
  const subsystems = useMemo(() => [...new Set(elements.map((e) => e.subsystem).filter(Boolean))].sort(), [elements]);
  const active = project.sheets.find((s) => s.id === activeSheetId);
  const q = query.trim().toLowerCase();
  const rows = elements.filter((e) => (!subsystem || e.subsystem === subsystem)
    && has(q, e.id, e.tag, e.description, e.subsystem, e.materialId, e.status, e.metadata?.wbs));
  const visible = showAll ? rows : rows.slice(0, ROW_LIMIT);

  const edit = (id, mutate) => onCommit((d) => { const el = d.db.elements.find((x) => x.id === id); if (el) mutate(el); });
  const reject = (message) => onNotify?.(message, 'warn');
  // Keep a mirrored metadata key (older files carry both) in step with the first-class field.
  const mirror = (el, key, value) => { if (Object.hasOwn(el.metadata || {}, key)) el.metadata[key] = value; };
  const setNumber = (el, field, text, opts, label) => {
    const n = parseNumber(text, opts);
    if (n === undefined) { reject(`${label} must be a valid number${opts.min !== undefined && opts.min !== null ? ` (≥ ${opts.min})` : ''}.`); return; }
    edit(el.id, (e) => { e[field] = n; if (field === 'elevationM') mirror(e, field, n); });
  };

  return (
    <>
      <div className="grid-toolbar">
        <input placeholder="Search tag, description, material, WBS…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search equipment" />
        <select value={subsystem} onChange={(e) => setSubsystem(e.target.value)} aria-label="Filter by subsystem">
          <option value="">All subsystems</option>
          {subsystems.map((s) => <option key={s}>{s}</option>)}
        </select>
        <span className="grid-count">{rows.length} of {elements.length} element(s)</span>
      </div>
      <Table headers={['Tag', 'Description', 'Qty', 'Subsystem', 'Elevation (m)', 'WBS', 'Material ID', 'Status', 'Sheet', '']} empty={rows.length ? '' : 'No elements match.'}>
        {visible.map((e) => {
          const sheets = project.sheets.filter((s) => Object.hasOwn(s.elementLayouts, e.id));
          const off = locked.has(e.subsystem || '');
          return (
            <tr key={e.id} className={off ? 'row-locked' : ''} title={off ? 'Locked subsystem — unlock it in the Layers bar to edit.' : e.id}>
              <td><EditCell label={`Tag of ${e.id}`} value={e.tag} disabled={off} onCommit={(v) => { const t = v.trim(); if (!t) reject('A tag cannot be empty.'); else edit(e.id, (x) => { x.tag = t; }); }} /></td>
              <td><EditCell label={`Description of ${e.id}`} value={e.description} disabled={off} onCommit={(v) => edit(e.id, (x) => { x.description = v; })} /></td>
              <td className="num"><EditCell label={`Quantity of ${e.id}`} value={e.quantity} disabled={off} onCommit={(v) => setNumber(e, 'quantity', v, { nullable: false, min: 0 }, 'Quantity')} /></td>
              <td><EditCell label={`Subsystem of ${e.id}`} value={e.subsystem} disabled={off} onCommit={(v) => edit(e.id, (x) => { x.subsystem = v.trim(); mirror(x, 'subsystem', x.subsystem); })} /></td>
              <td className="num"><EditCell label={`Elevation of ${e.id}`} value={e.elevationM} disabled={off} onCommit={(v) => setNumber(e, 'elevationM', v, { nullable: true }, 'Elevation')} /></td>
              <td><EditCell label={`WBS of ${e.id}`} value={e.metadata?.wbs ?? ''} disabled={off} onCommit={(v) => edit(e.id, (x) => { x.metadata = { ...x.metadata, wbs: v.trim() }; })} /></td>
              <td><EditCell label={`Material ID of ${e.id}`} value={e.materialId} disabled={off} onCommit={(v) => edit(e.id, (x) => { x.materialId = v.trim(); mirror(x, 'materialId', x.materialId); })} /></td>
              <td><EditCell label={`Status of ${e.id}`} value={e.status} disabled={off} onCommit={(v) => edit(e.id, (x) => { x.status = v.trim(); })} /></td>
              <td className={sheets.length ? '' : 'unplaced'}>{sheets.length ? sheets.map((s) => s.sheetNo).join(', ') : 'UNPLACED'}</td>
              <td>{sheets.length
                ? <button type="button" onClick={() => onJump(sheets[0].id, e.id)}>Go</button>
                : <button type="button" onClick={() => onPlace(e.id)}>Place on {active?.sheetNo}</button>}</td>
            </tr>
          );
        })}
      </Table>
      <ShowMore total={rows.length} shown={visible.length} onAll={() => setShowAll(true)} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Cable & Circuit Schedule
// ---------------------------------------------------------------------------
function CableGrid({
  project, lockedSubsystems, onCommit, onNotify, onSelectConnection,
}) {
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(false);
  const { connections, elements } = project.db;
  const byId = useMemo(() => new Map(elements.map((e) => [e.id, e])), [elements]);
  const locked = useMemo(() => new Set(lockedSubsystems || []), [lockedSubsystems]);
  const q = query.trim().toLowerCase();
  const rows = connections.filter((c) => has(q, c.id, c.tag, c.medium, c.service, c.cableType, c.panelCircuit, c.subcircuitId, byId.get(c.fromElementId)?.tag, byId.get(c.toElementId)?.tag));
  const visible = showAll ? rows : rows.slice(0, ROW_LIMIT);
  const edit = (id, mutate) => onCommit((d) => { const c = d.db.connections.find((x) => x.id === id); if (c) mutate(c); });

  return (
    <>
      <div className="grid-toolbar">
        <input placeholder="Search tag, cable type, circuit, from / to…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search cables" />
        <span className="grid-count">{rows.length} of {connections.length} cable(s)</span>
      </div>
      <Table headers={['Tag', 'From', 'To', 'Medium', 'Service', 'Cable Type', 'OD (mm)', 'Panel Circuit', 'Sub-circuit', 'Loop Return', 'MTO Length (m)', 'Route', '']} empty={rows.length ? '' : 'No cables match.'}>
        {visible.map((c) => {
          const from = byId.get(c.fromElementId);
          const to = byId.get(c.toElementId);
          const off = [from, to].some((e) => e && locked.has(e.subsystem || ''));
          const length = c.mtoLink?.physicalLengthM;
          const route = c.mtoLink?.containmentTags?.length ? c.mtoLink.containmentTags.join(' › ') : '';
          const sheetId = connectionSheetId(project, c);
          return (
            <tr key={c.id} className={off ? 'row-locked' : ''} title={off ? 'Locked subsystem — unlock it in the Layers bar to edit.' : c.id}>
              <td><EditCell label={`Tag of ${c.id}`} value={c.tag} disabled={off} onCommit={(v) => edit(c.id, (x) => { x.tag = v.trim(); })} /></td>
              <td>{from?.tag ?? <span className="bad-ref">{c.fromElementId} (missing)</span>}</td>
              <td>{to?.tag ?? <span className="bad-ref">{c.toElementId} (missing)</span>}</td>
              <td><EditCell label={`Medium of ${c.id}`} value={c.medium} disabled={off} onCommit={(v) => edit(c.id, (x) => { x.medium = v.trim(); })} /></td>
              <td><EditCell label={`Service of ${c.id}`} value={c.service} disabled={off} onCommit={(v) => edit(c.id, (x) => { x.service = v.trim(); })} /></td>
              <td><EditCell label={`Cable type of ${c.id}`} value={c.cableType} disabled={off} onCommit={(v) => edit(c.id, (x) => { x.cableType = v.trim(); })} /></td>
              <td className="num">
                <EditCell
                  label={`OD of ${c.id}`}
                  value={c.cableOdMm}
                  display={(v) => roundUpHundredth(v) ?? ''}
                  disabled={off}
                  onCommit={(v) => {
                    const n = parseNumber(v, { nullable: true, min: 0 });
                    if (n === undefined) onNotify?.('Cable OD must be a valid number (mm, ≥ 0).', 'warn'); else edit(c.id, (x) => { x.cableOdMm = n; });
                  }}
                />
              </td>
              <td><EditCell label={`Panel circuit of ${c.id}`} value={c.panelCircuit} disabled={off} onCommit={(v) => edit(c.id, (x) => { x.panelCircuit = v.trim(); })} /></td>
              <td><EditCell label={`Sub-circuit of ${c.id}`} value={c.subcircuitId} disabled={off} onCommit={(v) => edit(c.id, (x) => { x.subcircuitId = v.trim(); })} /></td>
              <td className="center"><input type="checkbox" aria-label={`Loop return of ${c.id}`} checked={c.loopReturn === true} disabled={off} onChange={(e) => edit(c.id, (x) => { x.loopReturn = e.target.checked; })} /></td>
              <td className="num">{Number.isFinite(length) ? formatLengthCell(length) : <Unknown />}</td>
              <td>{route || '—'}</td>
              <td>{sheetId ? <button type="button" onClick={() => onSelectConnection(c.id, sheetId)}>Go</button> : <span className="unplaced">UNPLACED</span>}</td>
            </tr>
          );
        })}
      </Table>
      <ShowMore total={rows.length} shown={visible.length} onAll={() => setShowAll(true)} />
    </>
  );
}

// ---------------------------------------------------------------------------
// OPC cross-reference (derived, read-only)
// ---------------------------------------------------------------------------
function OpcGrid({ project, onJump }) {
  const rows = useMemo(() => buildOpcCrossReference(project), [project]);
  return (
    <>
      <div className="grid-toolbar"><span className="grid-count">{rows.length} cross-sheet connection(s) · derived, never stored</span></div>
      <Table headers={['Connection', 'From Element', 'From Sheet', 'From Grid', 'To Element', 'To Sheet', 'To Grid', 'Service', '']} empty={rows.length ? '' : 'No connection crosses between sheets.'}>
        {rows.map((r) => (
          <tr key={r.connectionId}>
            <td>{r.connectionTag || r.connectionId}</td>
            <td>{r.fromTag}</td>
            <td>{r.fromSheetNo}</td>
            <td>{r.fromGrid}</td>
            <td>{r.toTag}</td>
            <td>{r.toSheetNo}</td>
            <td>{r.toGrid}</td>
            <td>{r.service}</td>
            <td className="actions">
              <button type="button" onClick={() => onJump(r.fromSheetId, r.fromElementId)}>Jump to From</button>
              <button type="button" onClick={() => onJump(r.toSheetId, r.toElementId)}>Jump to To</button>
            </td>
          </tr>
        ))}
      </Table>
    </>
  );
}

// ---------------------------------------------------------------------------
// BOQ roll-up
// ---------------------------------------------------------------------------
function BoqGrid({ project }) {
  const boq = useMemo(() => computeBoqSummary(project), [project]);
  return (
    <>
      <div className="grid-toolbar">
        <span className="grid-count">Quantities and lengths are rounded UP to whole units once, at display / export.</span>
        <button type="button" onClick={() => downloadText('Block_Diagram_BOQ.csv', boqToCsv(boq), 'text/csv')}>Export BOQ CSV</button>
      </div>
      <h4 className="grid-heading">Equipment</h4>
      <Table headers={['Material / Preset', 'Description', 'Subsystem', 'Elements', 'Qty']} empty={boq.elements.length ? '' : 'No equipment in the project.'}>
        {boq.elements.map((l) => (
          <tr key={l.key}><td>{l.key}</td><td>{l.description}</td><td>{l.subsystem}</td><td className="num">{l.elementCount}</td><td className="num">{l.quantity}</td></tr>
        ))}
        <tr className="total-row"><td colSpan={4}>Total equipment</td><td className="num">{boq.totalElementQuantity}</td></tr>
      </Table>
      <h4 className="grid-heading">Cable (MTO calibrated length)</h4>
      <Table headers={['Cable Type / Medium', 'Cables', 'Unknown', 'Length (m)']} empty={boq.cables.length ? '' : 'No cables in the project.'}>
        {boq.cables.map((l) => (
          <tr key={l.key}><td>{l.key}</td><td className="num">{l.cableCount}</td><td className="num">{l.unknownCount}</td><td className="num">{l.lengthM === null ? <Unknown /> : l.lengthM}</td></tr>
        ))}
        <tr className="total-row">
          <td colSpan={3}>Total cable (sum of rounded lines)</td>
          <td className="num">{boq.totalLengthM === null ? <><Unknown /> <small>≥ {boq.partialTotalM} m known</small></> : boq.totalLengthM}</td>
        </tr>
      </Table>
    </>
  );
}

// ---------------------------------------------------------------------------
// Workbench
// ---------------------------------------------------------------------------
export default function EngineeringGrids({
  project, activeSheetId, lockedSubsystems, onCommit, onNotify, onJump, onSelectConnection, onPlace,
}) {
  const [tab, setTab] = useState('equipment');
  return (
    <div className="eng-grids">
      <div className="eng-tabs" role="tablist" aria-label="Engineering grids">
        {TABS.map(([key, label]) => <button type="button" role="tab" aria-selected={tab === key} key={key} className={tab === key ? 'active' : ''} onClick={() => setTab(key)}>{label}</button>)}
      </div>
      <div className="eng-body">
        {tab === 'equipment' && <EquipmentGrid project={project} activeSheetId={activeSheetId} lockedSubsystems={lockedSubsystems} onCommit={onCommit} onNotify={onNotify} onJump={onJump} onPlace={onPlace} />}
        {tab === 'cables' && <CableGrid project={project} lockedSubsystems={lockedSubsystems} onCommit={onCommit} onNotify={onNotify} onSelectConnection={onSelectConnection} />}
        {tab === 'opc' && <OpcGrid project={project} onJump={onJump} />}
        {tab === 'boq' && <BoqGrid project={project} />}
      </div>
    </div>
  );
}
