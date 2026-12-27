import {
  memo, useCallback, useMemo, useState,
} from 'react';
import {
  boqToCsv, buildOpcCrossReference, computeBoqSummary, computeCableMtoRollup, roundUpHundredth, roundUpWhole,
} from '../core/calculators.js';
import {
  ARMOUR_TYPES, FIRE_RATINGS, ROUTE_CLASSES, applyCableMaterialToConnection, computeCableMtoMetrics, getCableCatalog,
} from '../core/cableMeta.js';
import { createConnection } from '../core/projection.js';
import { exportCableScheduleCsv, exportD24CableScheduleCsv, sanitizeCsvCell } from '../export/csvExporter.js';
import { connectionSheetId } from '../core/validation.js';
import { downloadText } from '../model.js';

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

function Table({
  headers, children, empty, tableClass = '',
}) {
  return (
    <div className="grid-scroll">
      <table className={`eng-table ${tableClass}`.trim()}>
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
// Cable Schedule / Cable MTO Workbench
// ---------------------------------------------------------------------------
const LENGTH_BADGE = {
  MTO: ['MTO', 'mto-badge-mto', 'Calibrated MTO length (includes route allowance); read-only'],
  ESTIMATED: ['EST', 'mto-badge-estimated', 'Designer-estimated length (metadata.designLengthM)'],
  UNKNOWN: ['UNKNOWN', 'mto-badge-unknown', 'No length known; never treated as 0'],
};

function LengthBadge({ source }) {
  const [text, cls, title] = LENGTH_BADGE[source] || LENGTH_BADGE.UNKNOWN;
  return <span className={`mto-badge ${cls}`} title={title}>{text}</span>;
}

const finiteOrNull = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Closed picklist cell. An existing value that is not on the list stays selectable so nothing is silently dropped. */
function PickCell({
  value, options, onCommit, disabled = false, label,
}) {
  const current = value ?? '';
  const list = current && !options.includes(current) ? [current, ...options] : options;
  return (
    <select className="grid-cell" aria-label={label} value={current} disabled={disabled} onChange={(e) => onCommit(e.target.value)}>
      <option value="">—</option>
      {list.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}

/** Quick-apply cable material. Memoised: it carries the whole catalogue and must not re-render with every row edit. */
const MaterialSelect = memo(function MaterialSelect({
  connId, value, catalog, disabled, onApply,
}) {
  const known = !value || catalog.some((m) => m.key === value);
  return (
    <select className="grid-cell" aria-label={`Cable material of ${connId}`} value={value || ''} disabled={disabled} onChange={(e) => { if (e.target.value) onApply(connId, e.target.value); }}>
      <option value="">Apply material…</option>
      {!known && <option value={value}>{value}</option>}
      {catalog.map((m) => <option key={m.key} value={m.key}>{m.name}</option>)}
    </select>
  );
});

const parseRouteTags = (text) => String(text).split(/[>,›]/).map((t) => t.trim()).filter(Boolean);

const CABLE_BOQ_HEADERS = ['Cable Type', 'Medium', 'Route Class', 'Cables', 'Runs', 'Base Length (m)', 'Takeoff Length (m)', 'Status'];

/** Cable-only BOQ (the roll-up table as CSV). Figures arrive already rounded up once by computeCableMtoRollup. */
function cableBoqCsv(rollup) {
  const known = (v) => (v === null ? 'UNKNOWN' : v);
  const rows = rollup.groups.map((g) => [g.cableType || g.key, g.medium, g.routeClass, g.cableCount, g.totalRuns, known(g.baseLengthM), known(g.takeoffLengthM), g.status]);
  rows.push(['Total', '', '', rollup.totals.totalCables, rollup.totals.totalRuns, '', known(rollup.totals.totalTakeoffM), rollup.totals.unknownCount ? 'UNKNOWN' : 'KNOWN']);
  return [CABLE_BOQ_HEADERS, ...rows].map((r) => r.map(sanitizeCsvCell).join(',')).join('\r\n');
}

const CABLE_HEADERS_UI = ['Cable No.', 'From', 'To', 'Subsystem', 'Cable Material', 'Cable Type', 'Conductor Spec', 'Cores', 'OD (mm)', 'Area (mm²)', 'Route Class', 'Armour', 'Fire Rating', 'Panel Circuit', 'Subcircuit', 'Loop Return', 'Route Tags', 'Qty', 'Base Length (m)', 'Allowance (m)', 'Slack (m)', 'Waste (%)', 'Takeoff (m)', 'WBS', 'CAD Layer', ''];
const ROLLUP_HEADERS = ['Cable Type', 'Medium', 'Route Class', 'Cables', 'Runs', 'Base Length (m)', 'Takeoff Length (m)', 'Status'];
const EMPTY_DRAFT = {
  from: '', to: '', material: '', tag: '',
};

function CableGrid({
  project, lockedSubsystems, onCommit, onNotify, onSelectConnection,
}) {
  const [query, setQuery] = useState('');
  const [subsystem, setSubsystem] = useState('');
  const [routeClass, setRouteClass] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const { connections, elements } = project.db;
  const byId = useMemo(() => new Map(elements.map((e) => [e.id, e])), [elements]);
  const byTag = useMemo(() => new Map(elements.map((e) => [String(e.tag).trim().toLowerCase(), e])), [elements]);
  const locked = useMemo(() => new Set(lockedSubsystems || []), [lockedSubsystems]);
  const catalog = useMemo(() => getCableCatalog(project.db.customMaterials), [project.db.customMaterials]);
  const rollup = useMemo(() => computeCableMtoRollup(project), [project]);
  const metrics = useMemo(() => new Map(connections.map((c) => [c.id, computeCableMtoMetrics(c)])), [connections]);
  const subsystems = useMemo(() => [...new Set(connections.map((c) => c.metadata?.subsystem).filter(Boolean))].sort(), [connections]);
  const routeClasses = useMemo(() => [...new Set([...ROUTE_CLASSES, ...connections.map((c) => c.metadata?.routeClass).filter(Boolean)])], [connections]);
  const suggestedTag = useMemo(() => {
    const used = new Set(connections.map((c) => c.tag));
    let n = connections.length + 1;
    while (used.has(`CBL-${String(n).padStart(3, '0')}`)) n += 1;
    return `CBL-${String(n).padStart(3, '0')}`;
  }, [connections]);
  const q = query.trim().toLowerCase();
  const rows = connections.filter((c) => {
    const md = c.metadata || {};
    return (!subsystem || md.subsystem === subsystem)
      && (!routeClass || md.routeClass === routeClass)
      && has(q, c.id, c.tag, c.medium, c.service, c.cableType, c.panelCircuit, c.subcircuitId, md.subsystem, md.conductorSpec, md.wbsCode, md.cadLayer, md.remarks,
        byId.get(c.fromElementId)?.tag, byId.get(c.toElementId)?.tag);
  });
  const visible = showAll ? rows : rows.slice(0, ROW_LIMIT);
  const edit = (id, mutate) => onCommit((d) => { const c = d.db.connections.find((x) => x.id === id); if (c) mutate(c); });
  const reject = (message) => onNotify?.(message, 'warn');
  const editMeta = (id, key, value) => edit(id, (x) => {
    const md = { ...(x.metadata || {}) };
    if (value === null || value === undefined || value === '') delete md[key]; else md[key] = value;
    x.metadata = md;
  });
  const setMetaText = (id, key) => (v) => editMeta(id, key, v.trim());
  const setMetaNumber = (id, key, label, { positive = false } = {}) => (v) => {
    const n = parseNumber(v, { nullable: true, min: 0 });
    if (n === undefined || (positive && n !== null && n <= 0)) reject(`${label} must be a valid number (${positive ? '> 0' : '≥ 0'}).`);
    else editMeta(id, key, n);
  };
  const applyMaterial = useCallback((id, key) => {
    const mat = catalog.find((m) => m.key === key);
    if (mat) onCommit((d) => { const c = d.db.connections.find((x) => x.id === id); if (c) applyCableMaterialToConnection(c, mat, { overwrite: true }); });
  }, [catalog, onCommit]);
  const setEnd = (c, field, text, label) => {
    const target = byTag.get(text.trim().toLowerCase());
    if (!target) { reject(`${label}: no element is tagged "${text.trim()}".`); return; }
    edit(c.id, (x) => { x[field] = target.id; x[field === 'fromElementId' ? 'fromPortId' : 'toPortId'] = null; });
  };

  const createCable = () => {
    const from = byId.get(draft.from);
    const to = byId.get(draft.to);
    if (!from || !to) { reject('Choose both a From and a To element.'); return; }
    if ([from, to].some((e) => locked.has(e.subsystem || ''))) { reject('An end of this cable is in a locked subsystem — unlock it in the Layers bar first.'); return; }
    const tag = draft.tag.trim();
    if (tag && connections.some((c) => c.tag === tag)) { reject(`Cable No. "${tag}" is already used.`); return; }
    const mat = catalog.find((m) => m.key === draft.material);
    const ok = onCommit((d) => {
      const conn = createConnection(d, { fromElementId: from.id, toElementId: to.id });
      if (tag) conn.tag = tag;
      if (mat) applyCableMaterialToConnection(conn, mat);
    });
    if (ok) { setDraft(EMPTY_DRAFT); onNotify?.('Cable added.', 'info'); }
  };

  const { totals } = rollup;
  const knownCount = totals.totalCables - totals.unknownCount;
  const download = (name, text) => downloadText(name, text, 'text/csv');

  return (
    <>
      <div className="mto-kpi-strip" aria-label="Cable MTO summary">
        <div className="mto-kpi"><span>Total Cables</span><strong>{totals.totalCables}</strong></div>
        <div className="mto-kpi"><span>Total Runs (Σ Qty)</span><strong>{totals.totalRuns}</strong></div>
        <div className="mto-kpi"><span>Unique Cable Types</span><strong>{rollup.groups.length}</strong></div>
        <div className="mto-kpi">
          <span>Known / Unknown Lengths</span>
          <strong>{knownCount} / {totals.unknownCount}{totals.unknownCount > 0 && <> <Unknown /></>}</strong>
        </div>
        <div className="mto-kpi">
          <span>Total Takeoff Length (m)</span>
          <strong>{totals.totalTakeoffM === null ? <>≥ {totals.partialTakeoffM} <Unknown /></> : totals.totalTakeoffM}</strong>
        </div>
      </div>
      <div className="grid-toolbar cable-toolbar">
        <input placeholder="Search cable no., type, circuit, from / to, WBS…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search cables" />
        <select value={subsystem} onChange={(e) => setSubsystem(e.target.value)} aria-label="Filter cables by subsystem">
          <option value="">All subsystems</option>
          {subsystems.map((s) => <option key={s}>{s}</option>)}
        </select>
        <select value={routeClass} onChange={(e) => setRouteClass(e.target.value)} aria-label="Filter cables by route class">
          <option value="">All route classes</option>
          {routeClasses.map((s) => <option key={s}>{s}</option>)}
        </select>
        <span className="grid-count">{rows.length} of {connections.length} cable(s)</span>
        <span className="toolbar-spacer" />
        <button type="button" className={adding ? 'active' : ''} aria-expanded={adding} onClick={() => setAdding((v) => !v)}>+ Add Cable</button>
        <button type="button" onClick={() => download('Block_Diagram_Cable_Schedule.csv', exportCableScheduleCsv(project))}>Export Cable Schedule CSV</button>
        <button type="button" onClick={() => download('Block_Diagram_D-024_Cable_Schedule_MTO.csv', exportD24CableScheduleCsv(project))}>Export D-024 MTO CSV</button>
        <button type="button" onClick={() => download('Block_Diagram_Cable_BOQ.csv', cableBoqCsv(rollup))}>Export Cable BOQ CSV</button>
      </div>
      {adding && (
        <div className="add-cable-bar" role="group" aria-label="Add cable">
          <select aria-label="New cable from element" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })}>
            <option value="">From element…</option>
            {elements.map((e) => <option key={e.id} value={e.id}>{e.tag}</option>)}
          </select>
          <select aria-label="New cable to element" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })}>
            <option value="">To element…</option>
            {elements.filter((e) => e.id !== draft.from).map((e) => <option key={e.id} value={e.id}>{e.tag}</option>)}
          </select>
          <select aria-label="New cable material" value={draft.material} onChange={(e) => setDraft({ ...draft, material: e.target.value })}>
            <option value="">Cable material (optional)…</option>
            {catalog.map((m) => <option key={m.key} value={m.key}>{m.name}</option>)}
          </select>
          <input
            aria-label="New cable number"
            placeholder={`Cable No. (blank = auto, e.g. ${suggestedTag})`}
            value={draft.tag}
            onChange={(e) => setDraft({ ...draft, tag: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Enter') createCable(); }}
          />
          <button type="button" className="primary" disabled={!draft.from || !draft.to} onClick={createCable}>Create Cable</button>
        </div>
      )}
      <Table headers={CABLE_HEADERS_UI} empty={rows.length ? '' : 'No cables match.'} tableClass="cable-mto-table">
        {visible.map((c) => {
          const md = c.metadata || {};
          const m = metrics.get(c.id);
          const from = byId.get(c.fromElementId);
          const to = byId.get(c.toElementId);
          const off = [from, to].some((e) => e && locked.has(e.subsystem || ''));
          const mtoLocked = m.lengthSource === 'MTO';
          const mtoRoute = Array.isArray(c.mtoLink?.containmentTags) && c.mtoLink.containmentTags.length > 0;
          const routeValue = mtoRoute ? c.mtoLink.containmentTags.join(' > ') : (Array.isArray(md.routeTags) ? md.routeTags.join(' > ') : (md.routeTags ?? ''));
          const sheetId = connectionSheetId(project, c);
          const area = m.areaMm2 === null ? '' : roundUpHundredth(m.areaMm2);
          const whole = (v) => (v === null ? '' : roundUpWhole(v));
          return (
            <tr key={c.id} className={off ? 'row-locked' : ''} title={off ? 'Locked subsystem — unlock it in the Layers bar to edit.' : c.id}>
              <td><EditCell label={`Cable No. of ${c.id}`} value={c.tag} disabled={off} onCommit={(v) => { const t = v.trim(); if (!t) reject('A cable number cannot be empty.'); else edit(c.id, (x) => { x.tag = t; }); }} /></td>
              <td>{from ? <EditCell label={`From of ${c.id}`} value={from.tag} disabled={off} onCommit={(v) => setEnd(c, 'fromElementId', v, 'From')} /> : <span className="bad-ref">{c.fromElementId} (missing)</span>}</td>
              <td>{to ? <EditCell label={`To of ${c.id}`} value={to.tag} disabled={off} onCommit={(v) => setEnd(c, 'toElementId', v, 'To')} /> : <span className="bad-ref">{c.toElementId} (missing)</span>}</td>
              <td><EditCell label={`Subsystem of ${c.id}`} value={md.subsystem ?? ''} disabled={off} onCommit={setMetaText(c.id, 'subsystem')} /></td>
              <td><MaterialSelect connId={c.id} value={md.materialKey} catalog={catalog} disabled={off} onApply={applyMaterial} /></td>
              <td><EditCell label={`Cable type of ${c.id}`} value={c.cableType} disabled={off} onCommit={(v) => edit(c.id, (x) => { x.cableType = v.trim(); })} /></td>
              <td><EditCell label={`Conductor spec of ${c.id}`} value={md.conductorSpec ?? ''} disabled={off} onCommit={setMetaText(c.id, 'conductorSpec')} /></td>
              <td className="num">
                <EditCell
                  label={`Cores of ${c.id}`}
                  value={c.cores}
                  disabled={off}
                  onCommit={(v) => {
                    const n = parseNumber(v, { nullable: true, min: 0 });
                    if (n === undefined) reject('Cores must be a valid number (≥ 0).'); else edit(c.id, (x) => { x.cores = n; });
                  }}
                />
              </td>
              <td className="num">
                <EditCell
                  label={`OD of ${c.id}`}
                  value={c.cableOdMm}
                  display={(v) => roundUpHundredth(v) ?? ''}
                  disabled={off}
                  onCommit={(v) => {
                    const n = parseNumber(v, { nullable: true, min: 0 });
                    if (n === undefined) reject('Cable OD must be a valid number (mm, ≥ 0).'); else edit(c.id, (x) => { x.cableOdMm = n; });
                  }}
                />
              </td>
              <td className="num" title="Circular cross-section from the OD, rounded up to 0.01">{area === '' ? '—' : area}</td>
              <td><PickCell label={`Route class of ${c.id}`} value={md.routeClass} options={ROUTE_CLASSES} disabled={off} onCommit={(v) => editMeta(c.id, 'routeClass', v)} /></td>
              <td><PickCell label={`Armour of ${c.id}`} value={md.armourType} options={ARMOUR_TYPES} disabled={off} onCommit={(v) => editMeta(c.id, 'armourType', v)} /></td>
              <td><PickCell label={`Fire rating of ${c.id}`} value={md.fireRating} options={FIRE_RATINGS} disabled={off} onCommit={(v) => editMeta(c.id, 'fireRating', v)} /></td>
              <td><EditCell label={`Panel circuit of ${c.id}`} value={c.panelCircuit} disabled={off} onCommit={(v) => edit(c.id, (x) => { x.panelCircuit = v.trim(); })} /></td>
              <td><EditCell label={`Sub-circuit of ${c.id}`} value={c.subcircuitId} disabled={off} onCommit={(v) => edit(c.id, (x) => { x.subcircuitId = v.trim(); })} /></td>
              <td className="center"><input type="checkbox" aria-label={`Loop return of ${c.id}`} checked={c.loopReturn === true} disabled={off} onChange={(e) => edit(c.id, (x) => { x.loopReturn = e.target.checked; })} /></td>
              <td title={mtoRoute ? 'Containment route from the MTO link (read-only)' : 'Comma or > separated containment tags'}>
                <EditCell
                  label={`Route tags of ${c.id}`}
                  value={routeValue}
                  disabled={off || mtoRoute}
                  onCommit={(v) => { const tags = parseRouteTags(v); editMeta(c.id, 'routeTags', tags.length ? tags : null); }}
                />
              </td>
              <td className="num"><EditCell label={`Qty of ${c.id}`} value={md.quantity ?? ''} disabled={off} onCommit={setMetaNumber(c.id, 'quantity', 'Qty', { positive: true })} /></td>
              <td className="num length-cell">
                <EditCell
                  label={`Base length of ${c.id}`}
                  value={mtoLocked ? m.baseLengthM : md.designLengthM}
                  display={(v) => whole(finiteOrNull(v))}
                  disabled={off || mtoLocked}
                  onCommit={setMetaNumber(c.id, 'designLengthM', 'Base length')}
                />
                <LengthBadge source={m.lengthSource} />
              </td>
              <td className="num">
                <EditCell
                  label={`Allowance of ${c.id}`}
                  value={mtoLocked ? m.allowanceM : md.allowanceLengthM}
                  display={(v) => whole(finiteOrNull(v))}
                  disabled={off || mtoLocked}
                  onCommit={setMetaNumber(c.id, 'allowanceLengthM', 'Allowance')}
                />
              </td>
              <td className="num"><EditCell label={`Slack of ${c.id}`} value={md.slackM} display={(v) => whole(finiteOrNull(v))} disabled={off} onCommit={setMetaNumber(c.id, 'slackM', 'Slack')} /></td>
              <td className="num"><EditCell label={`Waste of ${c.id}`} value={md.wastePct} display={(v) => whole(finiteOrNull(v))} disabled={off} onCommit={setMetaNumber(c.id, 'wastePct', 'Waste')} /></td>
              <td className="num takeoff-cell" title="Per-run takeoff × Qty, rounded up once to whole metres">{m.totalTakeoffM === null ? <Unknown /> : roundUpWhole(m.totalTakeoffM)}</td>
              <td><EditCell label={`WBS of ${c.id}`} value={md.wbsCode ?? ''} disabled={off} onCommit={setMetaText(c.id, 'wbsCode')} /></td>
              <td><EditCell label={`CAD layer of ${c.id}`} value={md.cadLayer ?? ''} disabled={off} onCommit={setMetaText(c.id, 'cadLayer')} /></td>
              <td>{sheetId ? <button type="button" onClick={() => onSelectConnection(c.id, sheetId)}>Go</button> : <span className="unplaced">UNPLACED</span>}</td>
            </tr>
          );
        })}
      </Table>
      <ShowMore total={rows.length} shown={visible.length} onAll={() => setShowAll(true)} />
      <h4 className="grid-heading">Cable MTO Roll-up (by Cable Type)</h4>
      <Table headers={ROLLUP_HEADERS} empty={rollup.groups.length ? '' : 'No cables in the project.'}>
        {rollup.groups.map((g) => (
          <tr key={g.key}>
            <td>{g.cableType || g.key}</td>
            <td>{g.medium || '—'}</td>
            <td>{g.routeClass || '—'}</td>
            <td className="num">{g.cableCount}</td>
            <td className="num">{g.totalRuns}</td>
            <td className="num">{g.baseLengthM === null ? <Unknown /> : g.baseLengthM}</td>
            <td className="num">{g.takeoffLengthM === null ? <><Unknown /> <small>≥ {g.partialTakeoffM} m known</small></> : g.takeoffLengthM}</td>
            <td><span className={`mto-badge mto-badge-${g.status.toLowerCase()}`}>{g.status}</span></td>
          </tr>
        ))}
        {rollup.groups.length > 0 && (
          <tr className="total-row">
            <td colSpan={3}>Total</td>
            <td className="num">{totals.totalCables}</td>
            <td className="num">{totals.totalRuns}</td>
            <td className="num">{totals.unknownCount ? <>≥ {totals.totalKnownBaseM}</> : totals.totalKnownBaseM}</td>
            <td className="num">{totals.totalTakeoffM === null ? <><Unknown /> <small>≥ {totals.partialTakeoffM} m known</small></> : totals.totalTakeoffM}</td>
            <td />
          </tr>
        )}
      </Table>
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
  project, activeSheetId, lockedSubsystems, onCommit, onNotify, onJump, onSelectConnection, onPlace, activeTab, onTabChange,
}) {
  // Controlled when the owner passes `activeTab`; otherwise keep the tab locally so standalone callers still work.
  const [localTab, setLocalTab] = useState('equipment');
  const tab = activeTab ?? localTab;
  const setTab = (key) => { setLocalTab(key); onTabChange?.(key); };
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
