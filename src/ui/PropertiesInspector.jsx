import { lineOnlyIds } from '../core/lineOnly.js';
import { useState } from 'react';
import { getDefaultPortsForElement, getPortUtilization } from '../core/ports.js';
import { createConnection, deriveCrossSheetOpcs } from '../core/projection.js';
import { LOOSE_HANDLES } from './nodes/TelecomNode.jsx';
import { Field } from './dialogs/index.js';
import { ceilHundredths } from './edges/format.js';
import { roundUpHundredth, roundUpWhole } from '../core/calculators.js';
import {
  ARMOUR_TYPES, FIRE_RATINGS, ROUTE_CLASSES, TERMINATION_TYPES, VOLTAGE_RATINGS, applyCableMaterialToConnection, computeCableMtoMetrics, getCableCatalog,
} from '../core/cableMeta.js';

const LOOSE_IDS = LOOSE_HANDLES.map(([id]) => id);
const LINE_STYLES = ['solid', 'dashed', 'dotted', 'dashdot'];
const NOTE_KINDS = ['text', 'loop', 'quantity'];
const SUBCIRCUITS = ['', 'A', 'B'];

const placementOf = (project, elementId) => project.sheets.filter((s) => Object.hasOwn(s.elementLayouts, elementId));
const numberOrNull = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
const isNumberText = (v) => v === '' || Number.isFinite(Number(v));

/** Read-only provenance of an MTO link. Lengths are rounded UP to hundredths at display time only. */
function MtoProvenance({ link, kind }) {
  if (!link) return null;
  const shown = new Set();
  const row = (label, key, render = (v) => v) => {
    shown.add(key);
    const v = link[key];
    const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
    return <div className="kv" key={key}><span>{label}</span><strong>{empty ? '—' : render(v)}</strong></div>;
  };
  const metres = (v) => (Number.isFinite(Number(v)) ? `${ceilHundredths(v)} m` : String(v));
  const list = (v) => (Array.isArray(v) ? v.join(', ') : String(v));
  const rows = kind === 'connection'
    ? [row('Physical length', 'physicalLengthM', metres), row('Route allowance', 'routeAllowanceM', metres), row('Containment', 'containmentTags', list)]
    : [];
  const rest = Object.entries(link)
    .filter(([key, value]) => !shown.has(key) && value !== null && typeof value !== 'object')
    .map(([key, value]) => <div className="kv" key={key}><span>{key}</span><strong>{String(value)}</strong></div>);
  return (
    <div className="mto-card">
      <div className="section-title">MTO Provenance <span className="badge">read-only</span></div>
      {rows}
      {rest}
    </div>
  );
}

const LENGTH_SOURCE_BADGE = { MTO: 'mto-badge-mto', ESTIMATED: 'mto-badge-estimated', UNKNOWN: 'mto-badge-unknown' };

/** Closed picklist field; a stored value that is not on the list stays selectable so nothing is silently dropped. */
function PickField({
  label, value, options, onChange,
}) {
  const current = value ?? '';
  const list = current && !options.includes(current) ? [current, ...options] : options;
  return (
    <Field label={label}>
      <select value={current} onChange={(e) => onChange(e.target.value)}>
        <option value="">—</option>
        {list.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    </Field>
  );
}

function ReadOnlyField({ label, children, title }) {
  return <div className="field readonly-field" title={title}><span>{label}</span><strong>{children}</strong></div>;
}

function ColorField({ label, value, onChange, fallback = '#2563eb' }) {
  const hex = /^#[0-9a-f]{6}/i.test(value || '') ? value.slice(0, 7) : fallback;
  return <Field commitOnBlur label={label} type="color" value={hex} onChange={onChange} />;
}

function LineStyleField({ value, onChange }) {
  return <Field label="Line Style"><select value={value} onChange={(e) => onChange(e.target.value)}>{LINE_STYLES.map((s) => <option key={s} value={s}>{s}</option>)}</select></Field>;
}

/**
 * Right-hand Properties Inspector for the current selection (Element / Connection / Zone / OPC / Note).
 * All edits are single `commit(mutator)` calls, so each edit is one Undo step.
 * Elements/cables in a locked subsystem are shown read-only.
 */
export default function PropertiesInspector({
  selection, project, sheetId, commit, lockedSubsystems = [], onJump, onPlace, onAddBends, onAutoStraighten, onRemove, onOpenCableSchedule,
}) {
  const { db } = project;
  const sheet = project.sheets.find((s) => s.id === sheetId);
  const [target, setTarget] = useState('');
  const locked = new Set(lockedSubsystems);
  if (!selection) return <aside className="properties"><h3>Properties</h3><div className="muted">Select a device, zone, note, or connection.</div></aside>;

  const patchList = (list, id, patch) => commit((d) => { const item = d.db[list].find((x) => x.id === id); if (item) Object.assign(item, patch); });
  const lockNotice = <div className="lock-notice">Locked subsystem — unlock it in the Layers bar to edit.</div>;

  if (selection.kind === 'element') {
    const el = db.elements.find((e) => e.id === selection.id);
    if (!el) return null;
    const isLocked = locked.has(el.subsystem || '');
    const set = (patch) => patchList('elements', el.id, patch);
    const sheets = placementOf(project, el.id);
    const util = getPortUtilization(el, db.connections);
    const ports = getDefaultPortsForElement(el);
    return (
      <aside className="properties">
        <h3>Device / Material</h3>
        {isLocked && lockNotice}
        <fieldset className="inspector-fields" disabled={isLocked}>
          <Field commitOnBlur label="Tag" value={el.tag} onChange={(v) => set({ tag: v })} />
          <Field commitOnBlur label="Description" value={el.description} onChange={(v) => set({ description: v })} />
          <Field commitOnBlur label="Quantity" type="number" value={el.quantity} onChange={(v) => { if (v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0) set({ quantity: Number(v) }); }} />
          <Field commitOnBlur label="Status" value={el.status} onChange={(v) => set({ status: v })} />
          <div className="section-title">Engineering metadata</div>
          <Field commitOnBlur label="Subsystem" value={el.subsystem} onChange={(v) => set({ subsystem: v })} />
          <Field commitOnBlur label="Category" value={el.category} onChange={(v) => set({ category: v })} />
          <Field commitOnBlur label="Material ID" value={el.materialId} onChange={(v) => set({ materialId: v })} />
          <Field commitOnBlur label="CAD Layer" value={el.layer} onChange={(v) => set({ layer: v })} />
          <Field commitOnBlur label="Mounting Elevation (m)" type="number" value={el.elevationM ?? ''} onChange={(v) => { if (isNumberText(v)) set({ elevationM: numberOrNull(v) }); }} />
          <Field commitOnBlur label="Power (W)" type="number" value={el.powerW ?? ''} onChange={(v) => { if (isNumberText(v)) set({ powerW: numberOrNull(v) }); }} />
          <Field commitOnBlur label="WBS / Zone" value={el.metadata?.wbs ?? ''} onChange={(v) => commit((d) => { const e = d.db.elements.find((x) => x.id === el.id); if (e) e.metadata = { ...e.metadata, wbs: v }; })} />
          <label className="field check"><input type="checkbox" checked={lineOnlyIds(db).has(el.id)} onChange={(e) => { const drawAs = e.target.checked ? 'line' : 'card'; commit((d) => { const x = d.db.elements.find((i) => i.id === el.id); if (x) x.metadata = { ...x.metadata, drawAs }; }); }} /> Draw as a line only (no symbol)</label>
          <Field commitOnBlur label="Source Reference" value={el.sourceRef} onChange={(v) => commit((d) => { const e = d.db.elements.find((x) => x.id === el.id); e.sourceRef = v; e.metadata.sourceRef = v; })} />
        </fieldset>
        <MtoProvenance link={el.mtoLink} kind="element" />
        <div className="section-title">Placement</div>
        <div className="muted">{sheets.length ? `Placed on ${sheets.map((s) => s.sheetNo).join(', ')}` : 'Unplaced (record kept in the project).'}</div>
        {!sheets.some((s) => s.id === sheetId) && <button type="button" className="secondary full-width" onClick={() => onPlace(el.id)}>Place on {sheet?.sheetNo}</button>}
        <div className="section-title">Ports ({util.used}/{util.total} used)</div>
        <table className="port-table">
          <thead><tr><th>Port</th><th>Family</th><th>Dir</th><th>Use</th></tr></thead>
          <tbody>
            {ports.map((p) => {
              const u = util.byPort[p.id];
              return (
                <tr key={p.id} className={u?.over ? 'over' : ''}>
                  <td>{p.label}</td><td>{p.family}</td><td>{p.direction}</td><td>{u?.used ?? 0}/{p.capacity}</td>
                </tr>
              );
            })}
            {!ports.length && <tr><td colSpan={4} className="muted">No ports defined.</td></tr>}
          </tbody>
        </table>
        <fieldset className="inspector-fields" disabled={isLocked}>
          <div className="section-title">Connect to (any sheet)</div>
          <label className="field">
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">Choose a device…</option>
              {db.elements.filter((e) => e.id !== el.id).map((e) => <option key={e.id} value={e.id}>{e.tag}</option>)}
            </select>
          </label>
          <button type="button" className="secondary full-width" disabled={!target} onClick={() => { commit((d) => { createConnection(d, { fromElementId: el.id, toElementId: target, sourceRef: el.sourceRef }); }); setTarget(''); }}>Add cable</button>
          <button type="button" className="secondary full-width" onClick={() => onRemove(false)}>Remove from sheet</button>
          <button type="button" className="danger full-width" onClick={() => onRemove(true)}>Delete from project</button>
        </fieldset>
      </aside>
    );
  }

  if (selection.kind === 'zone') {
    const zone = db.zones.find((z) => z.id === selection.id);
    if (!zone) return null;
    const set = (patch) => patchList('zones', zone.id, patch);
    return (
      <aside className="properties">
        <h3>Zone</h3>
        <Field commitOnBlur label="Label" value={zone.label} onChange={(v) => set({ label: v })} />
        <Field commitOnBlur label="Description" value={zone.description} onChange={(v) => set({ description: v })} />
        <Field commitOnBlur label="WBS Code" value={zone.wbsCode} onChange={(v) => set({ wbsCode: v })} />
        <Field commitOnBlur label="CWA Area" value={zone.cwaArea} onChange={(v) => set({ cwaArea: v })} />
        <ColorField label="Line Color" value={zone.lineColor} fallback="#0369a1" onChange={(v) => set({ lineColor: v })} />
        <LineStyleField value={zone.lineStyle} onChange={(v) => set({ lineStyle: v })} />
        <ColorField label="Fill Color" value={zone.fillColor} fallback="#0ea5e9" onChange={(v) => set({ fillColor: `${v}18` })} />
        <button type="button" className="secondary full-width" onClick={() => onRemove(false)}>Remove from sheet</button>
        <button type="button" className="danger full-width" onClick={() => onRemove(true)}>Delete zone</button>
      </aside>
    );
  }

  if (selection.kind === 'note') {
    const note = sheet?.notes.find((n) => n.id === selection.id);
    if (!note) return null;
    const set = (patch) => commit((d) => { const n = d.sheets.find((s) => s.id === sheetId).notes.find((x) => x.id === note.id); if (n) Object.assign(n, patch); });
    return (
      <aside className="properties">
        <h3>Annotation</h3>
        <Field commitOnBlur label="Text" value={note.text} onChange={(v) => set({ text: v })} />
        <Field label="Kind"><select value={note.kind} onChange={(e) => set({ kind: e.target.value })}>{NOTE_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</select></Field>
        <ColorField label="Color" value={note.color} fallback="#e2e8f0" onChange={(v) => set({ color: v })} />
        <Field commitOnBlur label="Font Size" type="number" value={note.fontSize} onChange={(v) => { if (Number(v) > 0) set({ fontSize: Number(v) }); }} />
        <button type="button" className="danger full-width" onClick={() => onRemove(false)}>Delete annotation</button>
      </aside>
    );
  }

  if (selection.kind === 'opc') {
    const opc = (deriveCrossSheetOpcs(project)[sheetId] || []).find((o) => o.opcKey === selection.id);
    if (!opc) return null;
    return (
      <aside className="properties">
        <h3>Off-Page Connector</h3>
        <div className="muted">Derived from connection <strong>{opc.connectionId}</strong>. It is not stored; edit the connection or move the devices instead.</div>
        <div className="kv"><span>Direction</span><strong>{opc.direction}</strong></div>
        <div className="kv"><span>Cable</span><strong>{opc.connectionTag || '—'}</strong></div>
        <div className="kv"><span>Service</span><strong>{opc.service || '—'}</strong></div>
        <div className="kv"><span>Medium</span><strong>{opc.medium || '—'}</strong></div>
        <div className="kv"><span>Remote sheet</span><strong>{opc.remoteSheetNo}</strong></div>
        <div className="kv"><span>{opc.direction === 'OUT' ? 'Goes to' : 'Comes from'}</span><strong>{opc.remoteElementTag}</strong></div>
        <div className="kv"><span>Remote grid ref</span><strong>{opc.remoteGridRef}</strong></div>
        <button type="button" className="secondary full-width" onClick={() => onJump(opc.remoteSheetId, opc.remoteElementId)}>Jump to Paired Sheet ({opc.remoteSheetNo})</button>
      </aside>
    );
  }

  const conn = db.connections.find((c) => c.id === selection.id);
  if (!conn) return null;
  const endLocked = [conn.fromElementId, conn.toElementId].some((id) => locked.has(db.elements.find((e) => e.id === id)?.subsystem || ''));
  const set = (patch) => patchList('connections', conn.id, patch);
  const portOptions = (elementId) => [
    ...getDefaultPortsForElement(db.elements.find((e) => e.id === elementId) || {}).map((p) => [p.id, `${p.label} (${p.family})`]),
    ...LOOSE_IDS.map((id) => [id, id.toUpperCase()]),
  ];
  const portSelect = (label, field, elementId) => (
    <Field label={label}>
      <select value={conn[field] ?? 'auto'} onChange={(e) => set({ [field]: e.target.value === 'auto' ? null : e.target.value })}>
        <option value="auto">Automatic</option>
        {portOptions(elementId).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      </select>
    </Field>
  );
  const tagOf = (id) => db.elements.find((e) => e.id === id)?.tag || id;
  const bends = sheet?.edgeWaypoints[conn.id]?.length || 0;
  const subcircuits = SUBCIRCUITS.includes(conn.subcircuitId) ? SUBCIRCUITS : [...SUBCIRCUITS, conn.subcircuitId];
  const md = conn.metadata || {};
  const m = computeCableMtoMetrics(conn);
  const catalog = getCableCatalog(db.customMaterials);
  const mtoLocked = m.lengthSource === 'MTO';
  const setMeta = (key, value) => commit((d) => {
    const c = d.db.connections.find((x) => x.id === conn.id);
    if (!c) return;
    const next = { ...(c.metadata || {}) };
    if (value === null || value === undefined || value === '') delete next[key]; else next[key] = value;
    c.metadata = next;
  });
  const metaText = (label, key) => <Field commitOnBlur label={label} value={md[key] ?? ''} onChange={(v) => setMeta(key, v.trim())} />;
  const metaNumber = (label, key, { positive = false } = {}) => (
    <Field
      commitOnBlur
      label={label}
      type="number"
      value={md[key] ?? ''}
      onChange={(v) => { if (v === '') setMeta(key, null); else if (Number.isFinite(Number(v)) && (positive ? Number(v) > 0 : Number(v) >= 0)) setMeta(key, Number(v)); }}
    />
  );
  const metaPick = (label, key, options) => <PickField label={label} value={md[key]} options={options} onChange={(v) => setMeta(key, v)} />;
  const area = m.areaMm2 === null ? null : roundUpHundredth(m.areaMm2);
  const mtoRouteTags = Array.isArray(conn.mtoLink?.containmentTags) ? conn.mtoLink.containmentTags : [];
  const routeTagsText = Array.isArray(md.routeTags) ? md.routeTags.join(' > ') : (md.routeTags ?? '');
  return (
    <aside className="properties">
      <h3>Connection</h3>
      <div className="muted">{tagOf(conn.fromElementId)} → {tagOf(conn.toElementId)}</div>
      {onOpenCableSchedule && <button type="button" className="secondary full-width" onClick={onOpenCableSchedule}>View in Cable Schedule →</button>}
      {endLocked && lockNotice}
      <fieldset className="inspector-fields" disabled={endLocked}>
        <div className="section-title">1 · Cable Identity &amp; Material</div>
        <Field commitOnBlur label="Cable No. (Tag)" value={conn.tag} onChange={(v) => set({ tag: v })} />
        <Field label="Cable Material Preset">
          <select
            value={md.materialKey && catalog.some((c) => c.key === md.materialKey) ? md.materialKey : ''}
            onChange={(e) => {
              const mat = catalog.find((c) => c.key === e.target.value);
              if (mat) commit((d) => { const c = d.db.connections.find((x) => x.id === conn.id); if (c) applyCableMaterialToConnection(c, mat, { overwrite: true }); });
            }}
          >
            <option value="">{md.materialKey ? `Custom (${md.materialKey})` : 'Apply a cable material…'}</option>
            {catalog.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
          </select>
        </Field>
        {metaText('Subsystem', 'subsystem')}
        <Field commitOnBlur label="Service" value={conn.service} onChange={(v) => set({ service: v })} />
        <Field commitOnBlur label="Medium" value={conn.medium} onChange={(v) => set({ medium: v })} />
        <Field commitOnBlur label="Cable Type / Spec" value={conn.cableType} onChange={(v) => set({ cableType: v })} />
        <Field commitOnBlur label="Status" value={conn.status} onChange={(v) => set({ status: v })} />
        <Field commitOnBlur label="Source Reference" value={conn.sourceRef} onChange={(v) => set({ sourceRef: v })} />

        <div className="section-title">2 · Physical Construction &amp; Sizing</div>
        {metaText('Conductor Spec', 'conductorSpec')}
        <Field commitOnBlur label="Cores" type="number" value={conn.cores ?? ''} onChange={(v) => { if (isNumberText(v)) set({ cores: numberOrNull(v) }); }} />
        <Field commitOnBlur label="OD (mm)" type="number" value={conn.cableOdMm ?? ''} onChange={(v) => { if (isNumberText(v)) set({ cableOdMm: numberOrNull(v) }); }} />
        <ReadOnlyField label="Cross-Section Area (mm²)" title="Circular cross-section from the OD, rounded up to 0.01">{area === null ? '—' : area}</ReadOnlyField>
        {metaPick('Route Class', 'routeClass', ROUTE_CLASSES)}
        {metaPick('Voltage Rating', 'voltageRating', VOLTAGE_RATINGS)}
        {metaPick('Armour Type', 'armourType', ARMOUR_TYPES)}
        {metaPick('Fire Rating', 'fireRating', FIRE_RATINGS)}

        <div className="section-title">3 · Cable MTO &amp; Routing</div>
        {metaNumber('Parallel Runs (Qty)', 'quantity', { positive: true })}
        {mtoRouteTags.length
          ? <ReadOnlyField label="Containment Route Tags" title="Containment route from the MTO link (read-only)">{mtoRouteTags.join(' > ')}</ReadOnlyField>
          : (
            <Field
              commitOnBlur
              label="Containment Route Tags"
              value={routeTagsText}
              onChange={(v) => { const tags = v.split(/[>,›]/).map((t) => t.trim()).filter(Boolean); setMeta('routeTags', tags.length ? tags : null); }}
            />
          )}
        {mtoLocked
          ? <ReadOnlyField label="Design / Estimated Length (m)" title="Calibrated MTO length (includes route allowance); read-only">{ceilHundredths(m.baseLengthM)}</ReadOnlyField>
          : metaNumber('Design / Estimated Length (m)', 'designLengthM')}
        {mtoLocked
          ? <ReadOnlyField label="Allowance (m)" title="Route allowance from the MTO link; already part of the MTO length">{m.allowanceM === null ? '—' : ceilHundredths(m.allowanceM)}</ReadOnlyField>
          : metaNumber('Allowance (m)', 'allowanceLengthM')}
        {metaNumber('Slack (m)', 'slackM')}
        {metaNumber('Waste (%)', 'wastePct')}
        <ReadOnlyField label="MTO Takeoff Length (m)" title="(Base + allowance) × (1 + waste %) + slack, × parallel runs; rounded up once to whole metres">
          {m.totalTakeoffM === null ? '—' : roundUpWhole(m.totalTakeoffM)} <span className={`mto-badge ${LENGTH_SOURCE_BADGE[m.lengthSource]}`}>{m.lengthSource}</span>
        </ReadOnlyField>
        {metaText('WBS Code', 'wbsCode')}
        {metaText('CAD Layer', 'cadLayer')}
        {metaPick('From Termination', 'terminationFrom', TERMINATION_TYPES)}
        {metaPick('To Termination', 'terminationTo', TERMINATION_TYPES)}
        {metaText('Remarks', 'remarks')}

        <div className="section-title">4 · Circuit &amp; Ports</div>
        <Field commitOnBlur label="Panel Circuit" value={conn.panelCircuit} onChange={(v) => set({ panelCircuit: v })} />
        <Field label="Subcircuit"><select value={conn.subcircuitId} onChange={(e) => set({ subcircuitId: e.target.value })}>{subcircuits.map((s) => <option key={s} value={s}>{s || '—'}</option>)}</select></Field>
        <label className="field check"><input type="checkbox" checked={conn.loopReturn === true} onChange={(e) => set({ loopReturn: e.target.checked })} /><span>Loop Return</span></label>
        {portSelect('Source Port', 'fromPortId', conn.fromElementId)}
        {portSelect('Destination Port', 'toPortId', conn.toElementId)}

        <details className="inspector-details">
          <summary>5 · Line Appearance &amp; Route Bends</summary>
          <ColorField label="Line Color" value={conn.lineColor} onChange={(v) => set({ lineColor: v })} />
          <LineStyleField value={conn.lineStyle} onChange={(v) => set({ lineStyle: v })} />
          <Field commitOnBlur label="Line Width" type="number" value={conn.lineWidth} onChange={(v) => { if (Number(v) > 0) set({ lineWidth: Number(v) }); }} />
          <div className="muted">{bends ? `${bends} route bend${bends === 1 ? '' : 's'} · drag the yellow grips, double-click a grip to remove it.` : 'Automatic orthogonal route.'}</div>
          <button type="button" className="secondary full-width" onClick={() => onAddBends(conn.id)}>Add Route Bends</button>
          <button type="button" className="secondary full-width" disabled={!bends} onClick={() => onAutoStraighten(conn.id)}>Auto Straighten</button>
          <button type="button" className="danger full-width" onClick={() => onRemove(true)}>Delete Link</button>
        </details>
      </fieldset>
      <MtoProvenance link={conn.mtoLink} kind="connection" />
    </aside>
  );
}
