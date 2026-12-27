import { useMemo, useState } from 'react';
import { deriveCrossSheetOpcs, unplaceElements, deleteElements } from '../core/projection.js';

/** Drag payload for an unplaced element (the canvas places the EXISTING db record; nothing is duplicated). */
export const EXPLORER_ELEMENT_MIME = 'application/block-diagram-element';

const UNASSIGNED = '(unassigned)';
const sheetsWith = (project, layoutKey, id) => project.sheets.filter((s) => Object.hasOwn(s[layoutKey] || {}, id));
const has = (query, ...values) => !query || values.some((v) => String(v ?? '').toLowerCase().includes(query));

function Section({
  id, title, count, open, onToggle, children,
}) {
  return (
    <section className="tree-section">
      <button type="button" className="tree-section-head" aria-expanded={open} onClick={() => onToggle(id)}>
        <span className="tree-caret">{open ? '▾' : '▸'}</span>
        <span>{title}</span>
        <small>{count}</small>
      </button>
      {open && <div className="tree-body">{children}</div>}
    </section>
  );
}

/**
 * Left dock: hierarchical "Explorer" over project.db + project.sheets, and the "Material Library" palette
 * (supplied by the owner as `libraryPanel`). Every edit goes through `onCommit(mutator)` (applyTransaction).
 */
export default function DesignExplorer({
  project, activeSheetId, selection, hiddenSubsystems = [], lockedSubsystems = [], libraryPanel,
  onSelectSheet, onJump, onSelectConnection, onCommit, onNotify,
}) {
  const [tab, setTab] = useState('explorer');
  const [query, setQuery] = useState('');
  const [toggled, setToggled] = useState({});
  const q = query.trim().toLowerCase();
  const { db } = project;

  const isOpen = (id, fallback = false) => (q ? true : toggled[id] ?? fallback);
  const toggle = (id, fallback = false) => setToggled((prev) => ({ ...prev, [id]: !(prev[id] ?? fallback) }));

  const hidden = useMemo(() => new Set(hiddenSubsystems), [hiddenSubsystems]);
  const locked = useMemo(() => new Set(lockedSubsystems), [lockedSubsystems]);
  const elementById = useMemo(() => new Map(db.elements.map((e) => [e.id, e])), [db.elements]);
  const tagOf = (id) => elementById.get(id)?.tag || id;

  const placementOf = useMemo(() => {
    const map = new Map();
    for (const sheet of project.sheets) for (const id of Object.keys(sheet.elementLayouts || {})) map.set(id, [...(map.get(id) || []), sheet]);
    return map;
  }, [project.sheets]);

  const subsystemGroups = useMemo(() => {
    const groups = new Map();
    for (const el of db.elements) {
      if (!has(q, el.tag, el.description, el.subsystem, el.materialId)) continue;
      const key = el.subsystem || UNASSIGNED;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(el);
    }
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [db.elements, q]);

  const cableGroups = useMemo(() => {
    const groups = new Map();
    for (const c of db.connections) {
      if (!has(q, c.tag, c.service, c.panelCircuit, c.medium, tagOf(c.fromElementId), tagOf(c.toElementId))) continue;
      const key = c.panelCircuit || c.service || UNASSIGNED;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    }
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db.connections, elementById, q]);

  const zones = useMemo(() => db.zones.filter((z) => has(q, z.label, z.wbsCode, z.cwaArea, z.description)), [db.zones, q]);
  const offPage = useMemo(() => {
    const out = [];
    for (const [sheetId, list] of Object.entries(deriveCrossSheetOpcs(project))) {
      const from = project.sheets.find((s) => s.id === sheetId);
      for (const opc of list) if (opc.direction === 'OUT' && has(q, opc.connectionTag, opc.remoteElementTag, from?.sheetNo, opc.remoteSheetNo)) out.push({ ...opc, fromSheetNo: from?.sheetNo || sheetId });
    }
    return out;
  }, [project, q]);

  const placeLabel = (sheets) => sheets.map((s) => s.sheetNo).join(', ');

  const unplace = (el, sheet) => {
    onCommit((d) => { unplaceElements(d, sheet.id, [el.id]); });
  };
  const hardDelete = (el) => {
    if (!window.confirm(`Delete ${el.tag} from the project database? Cables connected to it are deleted too. You can undo this.`)) return;
    onCommit((d) => { deleteElements(d, [el.id]); });
  };

  const openConnection = (conn) => {
    const from = placementOf.get(conn.fromElementId) || [];
    const to = placementOf.get(conn.toElementId) || [];
    const shared = from.find((s) => to.includes(s));
    if (shared) { onSelectConnection(conn.id, shared.id); return; }
    // Cross-sheet (or half-placed): open the first end that is drawn, where its off-page connector sits.
    const end = from[0] ? { sheet: from[0], id: conn.fromElementId } : to[0] ? { sheet: to[0], id: conn.toElementId } : null;
    if (!end) { onNotify?.(`${conn.tag || conn.id}: both devices are unplaced, so it is not drawn on any sheet.`, 'info'); return; }
    onJump(end.sheet.id, end.id);
  };

  const renderElement = (el) => {
    const sheets = placementOf.get(el.id) || [];
    const here = sheets.find((s) => s.id === activeSheetId) || sheets[0];
    const isLocked = locked.has(el.subsystem || '');
    const isHidden = hidden.has(el.subsystem || '');
    const classes = ['tree-row', selection?.id === el.id ? 'selected' : '', isHidden ? 'dim' : '', here ? '' : 'unplaced-row'].filter(Boolean).join(' ');
    return (
      <div
        key={el.id}
        className={classes}
        draggable={!here}
        onDragStart={(e) => { if (here) return; e.dataTransfer.setData(EXPLORER_ELEMENT_MIME, el.id); e.dataTransfer.effectAllowed = 'move'; }}
        title={here ? `${el.description || el.tag} — click to open on ${here.sheetNo}` : 'Unplaced — drag onto the sheet to place this device (no duplicate is created)'}
      >
        <button
          type="button"
          className="tree-label"
          onClick={() => (here ? onJump(here.id, el.id) : onNotify?.(`${el.tag} is unplaced: drag it onto the canvas.`, 'info'))}
        >
          <strong>{el.tag}</strong>
          {el.description ? <small>{el.description}</small> : null}
        </button>
        {here ? <span className="badge placed" title={`Placed on ${placeLabel(sheets)}`}>{here.sheetNo}{sheets.length > 1 ? ` +${sheets.length - 1}` : ''}</span> : <span className="badge unplaced">Unplaced</span>}
        {here
          ? <button type="button" className="tree-action" disabled={isLocked} title={isLocked ? 'Subsystem is locked' : `Remove from ${here.sheetNo}; the record stays in the project`} onClick={() => unplace(el, here)}>Unplace from sheet</button>
          : <button type="button" className="tree-action danger" disabled={isLocked} title={isLocked ? 'Subsystem is locked' : 'Delete this record from the project database'} onClick={() => hardDelete(el)}>Delete from DB</button>}
      </div>
    );
  };

  return (
    <aside className="palette-panel design-explorer">
      <div className="dock-tabs" role="tablist" aria-label="Left dock">
        <button type="button" role="tab" aria-selected={tab === 'explorer'} className={tab === 'explorer' ? 'active' : ''} onClick={() => setTab('explorer')}>Explorer</button>
        <button type="button" role="tab" aria-selected={tab === 'library'} className={tab === 'library' ? 'active' : ''} onClick={() => setTab('library')}>Material Library</button>
      </div>
      {tab === 'library' ? libraryPanel : (
        <div className="explorer-tree">
          <input placeholder="Filter tags, WBS, circuits…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Filter explorer" />

          <Section id="sheets" title="Sheets" count={project.sheets.length} open={isOpen('sheets', true)} onToggle={() => toggle('sheets', true)}>
            {project.sheets.map((s) => (
              <div key={s.id} className={`tree-row ${s.id === activeSheetId ? 'selected' : ''}`}>
                <button type="button" className="tree-label" onClick={() => onSelectSheet(s.id)} title={s.title}>
                  <strong>{s.sheetNo}</strong><small>{s.title}</small>
                </button>
                <span className="badge">{Object.keys(s.elementLayouts || {}).length}</span>
              </div>
            ))}
          </Section>

          <Section id="subsystems" title="Subsystems → Elements" count={db.elements.length} open={isOpen('subsystems', true)} onToggle={() => toggle('subsystems', true)}>
            {subsystemGroups.length === 0 && <div className="muted">No elements.</div>}
            {subsystemGroups.map(([name, list]) => {
              const key = `sub:${name}`;
              const unplacedCount = list.filter((e) => !placementOf.has(e.id)).length;
              const containsSelected = list.some((e) => e.id === selection?.id);
              return (
                <div key={name} className="tree-group">
                  <button type="button" className="tree-group-head" aria-expanded={isOpen(key, containsSelected)} onClick={() => toggle(key, containsSelected)}>
                    <span className="tree-caret">{isOpen(key, containsSelected) ? '▾' : '▸'}</span>
                    <span>{name}</span>
                    {hidden.has(name === UNASSIGNED ? '' : name) && <span className="badge">hidden</span>}
                    {locked.has(name === UNASSIGNED ? '' : name) && <span className="badge">locked</span>}
                    <small>{list.length}{unplacedCount ? ` · ${unplacedCount} unplaced` : ''}</small>
                  </button>
                  {isOpen(key, containsSelected) && list.map(renderElement)}
                </div>
              );
            })}
          </Section>

          <Section id="cables" title="Cables / Circuits" count={db.connections.length} open={isOpen('cables')} onToggle={() => toggle('cables')}>
            {cableGroups.length === 0 && <div className="muted">No cables.</div>}
            {cableGroups.map(([name, list]) => {
              const key = `cab:${name}`;
              return (
                <div key={name} className="tree-group">
                  <button type="button" className="tree-group-head" aria-expanded={isOpen(key)} onClick={() => toggle(key)}>
                    <span className="tree-caret">{isOpen(key) ? '▾' : '▸'}</span><span>{name}</span><small>{list.length}</small>
                  </button>
                  {isOpen(key) && list.map((c) => (
                    <div key={c.id} className={`tree-row ${selection?.id === c.id ? 'selected' : ''}`}>
                      <button type="button" className="tree-label" onClick={() => openConnection(c)} title="Select cable and jump to its sheet">
                        <strong>{c.tag || c.id}</strong><small>{tagOf(c.fromElementId)} → {tagOf(c.toElementId)}</small>
                      </button>
                    </div>
                  ))}
                </div>
              );
            })}
          </Section>

          <Section id="zones" title="Zones / WBS" count={db.zones.length} open={isOpen('zones')} onToggle={() => toggle('zones')}>
            {zones.length === 0 && <div className="muted">No zones.</div>}
            {zones.map((z) => {
              const sheets = sheetsWith(project, 'zoneLayouts', z.id);
              const here = sheets.find((s) => s.id === activeSheetId) || sheets[0];
              return (
                <div key={z.id} className={`tree-row ${selection?.id === z.id ? 'selected' : ''} ${here ? '' : 'unplaced-row'}`}>
                  <button type="button" className="tree-label" disabled={!here} onClick={() => here && onJump(here.id, z.id)} title={here ? 'Select zone on its sheet' : 'Zone is not placed on any sheet'}>
                    <strong>{z.label}</strong><small>{z.wbsCode ? `WBS ${z.wbsCode}` : 'no WBS code'}{z.cwaArea ? ` · ${z.cwaArea}` : ''}</small>
                  </button>
                  {here ? <span className="badge placed">{here.sheetNo}</span> : <span className="badge unplaced">Unplaced</span>}
                </div>
              );
            })}
          </Section>

          <Section id="opc" title="Off-Page Links (Derived)" count={offPage.length} open={isOpen('opc')} onToggle={() => toggle('opc')}>
            {offPage.length === 0 && <div className="muted">No cable crosses between sheets.</div>}
            {offPage.map((o) => (
              <div key={o.opcKey} className="tree-row">
                <button type="button" className="tree-label" onClick={() => onJump(o.sheetId, o.localElementId)} title={`${o.connectionTag}: ${tagOf(o.localElementId)} → ${o.remoteElementTag}`}>
                  <strong>{o.fromSheetNo} → {o.remoteSheetNo}</strong><small>{o.connectionTag || o.connectionId} · {tagOf(o.localElementId)} → {o.remoteElementTag}</small>
                </button>
              </div>
            ))}
          </Section>
        </div>
      )}
    </aside>
  );
}
