import { useState } from 'react';
import { getDefaultPortsForElement, getPortUtilization } from '../core/ports.js';
import { createConnection, deriveCrossSheetOpcs } from '../core/projection.js';
import { LOOSE_HANDLES } from './nodes/TelecomNode.jsx';
import { Field } from './dialogs/index.js';
import { ceilHundredths } from './edges/format.js';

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
  selection, project, sheetId, commit, lockedSubsystems = [], onJump, onPlace, onAddBends, onAutoStraighten, onRemove,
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
  return (
    <aside className="properties">
      <h3>Connection</h3>
      <div className="muted">{tagOf(conn.fromElementId)} → {tagOf(conn.toElementId)}</div>
      {endLocked && lockNotice}
      <fieldset className="inspector-fields" disabled={endLocked}>
        <Field commitOnBlur label="Link Tag / Label" value={conn.tag} onChange={(v) => set({ tag: v })} />
        <Field commitOnBlur label="Medium" value={conn.medium} onChange={(v) => set({ medium: v })} />
        <Field commitOnBlur label="Service" value={conn.service} onChange={(v) => set({ service: v })} />
        <Field commitOnBlur label="Cable Type" value={conn.cableType} onChange={(v) => set({ cableType: v })} />
        <Field commitOnBlur label="OD (mm)" type="number" value={conn.cableOdMm ?? ''} onChange={(v) => { if (isNumberText(v)) set({ cableOdMm: numberOrNull(v) }); }} />
        <Field commitOnBlur label="Cores" type="number" value={conn.cores ?? ''} onChange={(v) => { if (isNumberText(v)) set({ cores: numberOrNull(v) }); }} />
        <Field commitOnBlur label="Status" value={conn.status} onChange={(v) => set({ status: v })} />
        <Field commitOnBlur label="Source Reference" value={conn.sourceRef} onChange={(v) => set({ sourceRef: v })} />
        <div className="section-title">Circuit</div>
        <Field commitOnBlur label="Panel Circuit" value={conn.panelCircuit} onChange={(v) => set({ panelCircuit: v })} />
        <Field label="Subcircuit"><select value={conn.subcircuitId} onChange={(e) => set({ subcircuitId: e.target.value })}>{subcircuits.map((s) => <option key={s} value={s}>{s || '—'}</option>)}</select></Field>
        <label className="field check"><input type="checkbox" checked={conn.loopReturn === true} onChange={(e) => set({ loopReturn: e.target.checked })} /><span>Loop Return</span></label>
        <div className="section-title">Connection ports</div>
        {portSelect('Source Port', 'fromPortId', conn.fromElementId)}
        {portSelect('Destination Port', 'toPortId', conn.toElementId)}
        <div className="section-title">Cable appearance</div>
        <ColorField label="Line Color" value={conn.lineColor} onChange={(v) => set({ lineColor: v })} />
        <LineStyleField value={conn.lineStyle} onChange={(v) => set({ lineStyle: v })} />
        <Field commitOnBlur label="Line Width" type="number" value={conn.lineWidth} onChange={(v) => { if (Number(v) > 0) set({ lineWidth: Number(v) }); }} />
        <div className="section-title">Route editing</div>
        <div className="muted">{bends ? `${bends} route bend${bends === 1 ? '' : 's'} · drag the yellow grips, double-click a grip to remove it.` : 'Automatic orthogonal route.'}</div>
        <button type="button" className="secondary full-width" onClick={() => onAddBends(conn.id)}>Add Route Bends</button>
        <button type="button" className="secondary full-width" disabled={!bends} onClick={() => onAutoStraighten(conn.id)}>Auto Straighten</button>
        <button type="button" className="danger full-width" onClick={() => onRemove(true)}>Delete Link</button>
      </fieldset>
      <MtoProvenance link={conn.mtoLink} kind="connection" />
    </aside>
  );
}
