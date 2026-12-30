import {
  memo, useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import { Panel } from '@xyflow/react';
import coreLibrary from './data/mtoCoreLibrary.json' with { type: 'json' };
import { SOURCE_REFERENCES } from './data/sourceReferences.js';
import { TEMPLATE_SPECS, buildTemplateProject } from './data/templates.js';
import { migrateToV2 } from './core/schema.js';
import {
  applyTransaction, createHistoryState, pushHistory, undoHistory, redoHistory, canUndo, canRedo, saveProjectStorage, loadProjectStorage,
} from './core/store.js';
import { buildUnifiedCatalog, searchCatalog, adoptLibrary } from './core/catalog.js';
import { validateProject } from './core/validation.js';
import {
  addSheet, deleteSheet, duplicateSheet, deleteConnections, placeExistingElement, resolveSourceRefs, uniqueId, snap,
} from './core/projection.js';
import { sanitizeSvgMarkup } from './core/svgSanitizer.js';
import CanvasWorkspace from './ui/CanvasWorkspace.jsx';
import { safeSymbol } from './ui/nodes/safeSvg.js';
import DesignExplorer from './ui/DesignExplorer.jsx';
import MtoCompareModal from './ui/MtoCompareModal.jsx';
import PropertiesInspector from './ui/PropertiesInspector.jsx';
import EngineeringGrids from './ui/EngineeringGrids.jsx';
import ValidationDrawer from './ui/ValidationDrawer.jsx';
import LayerControlBar from './ui/LayerControlBar.jsx';
import {
  MaterialBuilderModal, SheetSetupModal, SourceRefsModal, TagConventionModal, LibraryManagerModal, ExportPackModal,
} from './ui/dialogs/index.js';

const STORAGE_KEY = 'hec_block_diagram_studio_v2';
const LEGACY_STORAGE_KEY = 'hec_block_diagram_react_flow_v1';
const DROP_MIME = 'application/block-diagram-material';
const LEGACY_EDITOR_HREF = './Telecom_Block_Diagram_Maker_CAD_Editing_V19.html';
const SOURCE_MAP = new Map(SOURCE_REFERENCES.map((r) => [r.id, r]));

const TOOL_GROUPS = {
  Draw: [['Select', 'select'], ['Connect', 'connect'], ['Zone', 'zone'], ['Auto Straighten', 'straighten'], ['Remove', 'delete'], ['Undo', 'undo'], ['Redo', 'redo']],
  Material: [['New Material', 'newMaterial'], ['Import SVG', 'importSymbol'], ['Add Router', 'addRouter'], ['Add Switch', 'addSwitch'], ['Duplicate', 'duplicate']],
  Annotate: [['Add Text', 'addText'], ['Loop Label', 'addLoop'], ['Quantity Mark', 'addQuantity'], ['Edit Label', 'editLabel']],
  View: [['Pan', 'pan'], ['Zoom In', 'zoomIn'], ['Zoom Out', 'zoomOut'], ['Fit Sheet', 'fit'], ['Grid', 'grid'], ['Route Edit', 'routeEdit']],
  Setup: [['Sources', 'sources'], ['Sheet Set-up', 'sheetSetup'], ['Tag Convention', 'tags'], ['Material Library', 'library'], ['Legacy CAD Editor', 'drawingExport'], ['Export Pack', 'exportPack'], ['Import Project', 'importProject'], ['MTO Bridge', 'mtoBridge'], ['Clear Sheet', 'clear']],
};

// ---------------------------------------------------------------------------
// Palette
// ---------------------------------------------------------------------------
const PaletteItem = memo(function PaletteItem({ entry, onPlace }) {
  const art = useMemo(() => safeSymbol(entry.svg, entry.viewBox), [entry.svg, entry.viewBox]);
  return (
    <div
      className="palette-item"
      draggable
      onDragStart={(e) => { e.dataTransfer.setData(DROP_MIME, entry.id); e.dataTransfer.effectAllowed = 'move'; }}
      onDoubleClick={() => onPlace(entry)}
      title="Drag onto the sheet, or double-click to place at the centre"
    >
      <div className="palette-icon" style={{ color: entry.color || '#3b82f6' }}>
        {art ? <svg viewBox={art.viewBox} dangerouslySetInnerHTML={{ __html: art.svg }} /> : <span className="palette-letter">{(entry.name || '?').slice(0, 2).toUpperCase()}</span>}
      </div>
      <div><strong>{entry.name}</strong><small>{entry.subsystem} · {entry.boq || entry.materialId || entry.libraryKey || 'Custom material'}</small></div>
    </div>
  );
});

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------
export default function App() {
  const [history, setHistory] = useState(() => createHistoryState(buildTemplateProject('PAGA')));
  const historyRef = useRef(history);
  const project = history.present;
  const [activeSheetId, setActiveSheetId] = useState(project.sheets[0].id);
  const [selection, setSelection] = useState(null);
  const [activeTab, setActiveTab] = useState('diagram');
  const [gridTab, setGridTab] = useState('equipment'); // 'equipment' | 'cables' | 'opc' | 'boq'
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteSubsystem, setPaletteSubsystem] = useState('');
  const [dialog, setDialog] = useState(null);
  const [activeToolGroup, setActiveToolGroup] = useState('Draw');
  const [activeTool, setActiveTool] = useState('select');
  const [gridVisible, setGridVisible] = useState(true);
  const [hiddenSubsystems, setHiddenSubsystems] = useState([]); // view-only: not saved in the project
  const [lockedSubsystems, setLockedSubsystems] = useState([]);
  const [monochrome, setMonochrome] = useState(false);
  const [routeEdit, setRouteEdit] = useState(false);
  const [notice, setNotice] = useState(null);
  const [focusRequest, setFocusRequest] = useState(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [saveState, setSaveState] = useState('loading'); // loading | saved | saving | paused | error
  const [autosave, setAutosave] = useState('pending'); // pending | on | paused
  const canvasRef = useRef(null);
  const fileInputRef = useRef(null);
  const symbolInputRef = useRef(null);

  const sheetId = project.sheets.some((s) => s.id === activeSheetId) ? activeSheetId : project.sheets[0].id;
  const sheet = project.sheets.find((s) => s.id === sheetId);

  const notify = useCallback((message, level = 'warn') => setNotice({ message, level, at: Date.now() }), []);
  useEffect(() => {
    if (!notice) return undefined;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  // ---- the one write path: applyTransaction -> history -------------------------------------------------
  const setHistoryState = useCallback((next) => { historyRef.current = next; setHistory(next); }, []);
  const commit = useCallback((mutator) => {
    const h = historyRef.current;
    try {
      const next = applyTransaction(h.present, mutator, { expectedRevision: h.present.db.revision });
      setHistoryState(pushHistory(h, next));
      return true;
    } catch (error) {
      notify(error.message, 'error');
      return false;
    }
  }, [notify, setHistoryState]);

  const undo = useCallback(() => { setHistoryState(undoHistory(historyRef.current)); setSelection(null); }, [setHistoryState]);
  const redo = useCallback(() => { setHistoryState(redoHistory(historyRef.current)); setSelection(null); }, [setHistoryState]);

  useEffect(() => {
    const onKey = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); } else if (key === 'y') { e.preventDefault(); redo(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);

  // ---- persistence: IndexedDB with localStorage fallback ------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        let loaded = await loadProjectStorage(STORAGE_KEY);
        let migrated = false;
        if (!loaded) { loaded = await loadProjectStorage(LEGACY_STORAGE_KEY, { indexedDB: null }); migrated = !!loaded; }
        if (cancelled) return;
        if (loaded && historyRef.current.present.db.revision === 1) {
          setHistoryState(createHistoryState(loaded.project));
          setActiveSheetId(loaded.project.sheets[0].id);
          if (migrated) notify('Your previous diagram was migrated to the multi-sheet format.', 'info');
          else if (loaded.warnings.length) notify(`Loaded with ${loaded.warnings.length} migration note(s).`, 'info');
        }
        setAutosave('on');
      } catch (error) {
        if (cancelled) return;
        setAutosave('paused');
        setSaveState('paused');
        notify(`Stored project could not be read (${error.message}). Autosave is paused so it is not overwritten; import a project or load a starter to resume.`, 'error');
      }
    })();
    return () => { cancelled = true; };
  }, [notify, setHistoryState]);

  useEffect(() => {
    if (autosave !== 'on') return undefined;
    setSaveState('saving');
    const timer = setTimeout(() => {
      saveProjectStorage(STORAGE_KEY, project).then(() => setSaveState('saved')).catch((error) => { setSaveState('error'); notify(`Autosave failed: ${error.message}`, 'error'); });
    }, 500);
    return () => clearTimeout(timer);
  }, [project, autosave, notify]);

  // ---- derived data ----------------------------------------------------------------------------------------
  const customKey = JSON.stringify(project.db.customMaterials);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const catalog = useMemo(() => buildUnifiedCatalog(project.db.customMaterials), [customKey]);
  const subsystems = useMemo(() => [...new Set(catalog.entries.map((e) => e.subsystem).filter(Boolean))].sort(), [catalog]);
  const palette = useMemo(() => searchCatalog(catalog, { query: paletteQuery, subsystem: paletteSubsystem }).slice(0, 300), [catalog, paletteQuery, paletteSubsystem]);
  const sourceDocs = useMemo(() => resolveSourceRefs(project, SOURCE_REFERENCES), [project]);
  const primarySourceRef = project.db.sourceRefs.map((id) => SOURCE_MAP.get(id)?.documentNo).find(Boolean) || '';
  const validation = useMemo(() => validateProject(project), [project]);
  const unplacedCount = useMemo(() => validation.findings.filter((f) => f.code === 'UNPLACED_ELEMENT').length, [validation]);
  const layerSubsystems = useMemo(() => {
    const counts = new Map();
    for (const e of project.db.elements) counts.set(e.subsystem || '', (counts.get(e.subsystem || '') || 0) + 1);
    return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => ({ name, count }));
  }, [project.db.elements]);
  const toggleIn = (setter) => (name) => setter((list) => (list.includes(name) ? list.filter((n) => n !== name) : [...list, name]));

  // ---- actions -----------------------------------------------------------------------------------------------
  const jumpTo = useCallback((targetSheetId, elementId) => {
    setActiveTab('diagram');
    setActiveSheetId(targetSheetId);
    setFocusRequest({ sheetId: targetSheetId, elementId, nonce: Date.now() });
  }, []);

  const selectConnection = useCallback((connectionId, targetSheetId) => {
    setActiveTab('diagram');
    setActiveSheetId(targetSheetId);
    setFocusRequest({ sheetId: targetSheetId, connectionId, nonce: Date.now() });
    setSelection({ kind: 'connection', id: connectionId, count: 1 });
  }, []);

  // Validation drawer: jump to the finding's sheet and select its connection / element.
  const selectFinding = useCallback((finding) => {
    if (!finding.sheetId) {
      setActiveTab('register');
      setGridTab('equipment');
      notify('That item is not placed on any sheet; use "Place" in the Equipment Register.', 'info');
      return;
    }
    if (finding.connectionId) { selectConnection(finding.connectionId, finding.sheetId); return; }
    if (finding.elementId) {
      jumpTo(finding.sheetId, finding.elementId);
      setSelection({ kind: 'element', id: finding.elementId, count: 1 });
      return;
    }
    setActiveTab('diagram');
    setActiveSheetId(finding.sheetId);
  }, [jumpTo, notify, selectConnection]);

  const selectSheet = useCallback((id) => { setActiveSheetId(id); setSelection(null); setActiveTab('diagram'); }, []);

  const placeHere = useCallback((elementId) => {
    if (activeTab !== 'diagram') setActiveTab('diagram');
    setTimeout(() => {
      if (canvasRef.current) canvasRef.current.placeExisting(elementId);
      else commit((d) => { placeExistingElement(d, sheetId, elementId, 200, 200); });
    }, 0);
  }, [activeTab, commit, sheetId]);

  const withSheetChange = (mutator, afterId) => {
    let created = null;
    if (commit((d) => { created = mutator(d); })) afterId?.(created);
  };
  const onAddSheet = () => withSheetChange((d) => addSheet(d), setActiveSheetId);
  const onDuplicateSheet = () => withSheetChange((d) => duplicateSheet(d, sheetId), setActiveSheetId);
  const onDeleteSheet = () => {
    if (project.sheets.length <= 1) { notify('A project needs at least one sheet.'); return; }
    if (!window.confirm(`Delete sheet ${sheet.sheetNo}? Its ${Object.keys(sheet.elementLayouts).length} device(s) stay in the project as unplaced; only this sheet view is removed.`)) return;
    const idx = project.sheets.findIndex((s) => s.id === sheetId);
    const neighbour = project.sheets[idx + 1] || project.sheets[idx - 1];
    if (commit((d) => { deleteSheet(d, sheetId); })) { setActiveSheetId(neighbour.id); setSelection(null); }
  };
  const onRenameSheet = () => {
    const title = window.prompt('Sheet title', sheet.title);
    if (title !== null && title.trim() && title !== sheet.title) commit((d) => { d.sheets.find((s) => s.id === sheetId).title = title.trim(); });
  };

  const loadTemplate = (key) => {
    if (!window.confirm(`Replace the current project with the "${TEMPLATE_SPECS[key].label}" starter? You can undo this.`)) return;
    const next = buildTemplateProject(key);
    if (commit(() => next)) { setActiveSheetId(next.sheets[0].id); setSelection(null); setActiveTab('diagram'); setAutosave('on'); }
  };

  const importFile = async (file) => {
    const { project: next, warnings } = migrateToV2(JSON.parse(await file.text()));
    if (commit(() => next)) {
      setActiveSheetId(next.sheets[0].id); setSelection(null); setActiveTab('diagram'); setAutosave('on');
      notify(warnings.length ? `Imported with ${warnings.length} note(s): ${warnings.slice(0, 2).join(' ')}` : 'Project imported.', 'info');
    }
  };

  // MTO Bridge: both paths use the single write path, so each is exactly one undo step.
  const importMtoProject = (next, warnings) => {
    if (!window.confirm('Replace the current project with the diagram built from this MTO? You can undo this.')) return;
    if (commit(() => next)) {
      setActiveSheetId(next.sheets[0].id); setSelection(null); setActiveTab('diagram'); setAutosave('on'); setDialog(null);
      notify(`MTO imported: ${next.db.elements.length} devices on ${next.sheets.length} sheet(s)${warnings.length ? ` · ${warnings.length} note(s)` : ''}.`, 'info');
    }
  };
  const applyMtoReconcile = (result) => {
    const h = historyRef.current;
    if (!result.changed) { notify(result.skipped.length ? `Nothing applied: ${result.skipped[0].reason}` : 'No changes were selected.', 'warn'); return; }
    if (result.project.db.revision !== h.present.db.revision + 1) { notify('The project changed while the MTO bridge was open. Re-run the comparison.', 'error'); return; }
    setHistoryState(pushHistory(h, result.project));
    setDialog(null);
    notify(`MTO reconcile applied: ${result.applied.length} change(s)${result.skipped.length ? `, ${result.skipped.length} skipped` : ''}. One undo step.`, 'info');
  };

  const saveMaterial = (material) => {
    const ok = commit((d) => {
      const used = new Set([...catalog.byId.keys(), ...d.db.customMaterials.map((m) => m.id)]);
      d.db.customMaterials.push({ ...material, id: uniqueId(used, material.id) });
    });
    if (ok) setDialog(null);
  };
  const importSymbolFile = async (file) => {
    try {
      const clean = sanitizeSvgMarkup(await file.text());
      const name = file.name.replace(/\.svg$/i, '');
      const materialId = name.toUpperCase().replace(/[^A-Z0-9]+/g, '-');
      saveMaterial({
        id: `CUSTOM-${materialId}`, name, viewBox: clean.viewBox, svg: clean.svg, metadata: { name, materialId, description: name, subsystem: 'CUSTOM', category: 'Custom', unit: 'pcs', takeoffType: 'point', layer: 'E-TC-CUSTOM', color: '#3b82f6', quantity: '1' },
      });
      if (clean.removed.length) notify(`Imported; ${clean.removed.length} unsafe or unsupported SVG item(s) were removed.`, 'info');
    } catch (error) { notify(`Could not import SVG: ${error.message}`, 'error'); }
  };

  const duplicateSelected = () => {
    if (selection?.kind !== 'element') { notify('Select a device to duplicate.', 'info'); return; }
    commit((d) => {
      const el = d.db.elements.find((e) => e.id === selection.id);
      const layout = d.sheets.find((s) => s.id === sheetId).elementLayouts[selection.id];
      if (!el || !layout) return;
      const used = new Set(d.db.elements.map((e) => e.id));
      const copy = { ...structuredClone(el), id: uniqueId(used, `${el.id}-C`), tag: `${el.tag}-COPY` };
      d.db.elements.push(copy);
      d.sheets.find((s) => s.id === sheetId).elementLayouts[copy.id] = { ...structuredClone(layout), x: snap(layout.x + 40), y: snap(layout.y + 40) };
    });
  };

  // Auto Straighten: drop the manual bends so the cable returns to its automatic orthogonal route.
  const straighten = (connectionId = null) => {
    const wanted = connectionId || (selection?.kind === 'connection' ? selection.id : null);
    commit((d) => {
      const target = d.sheets.find((s) => s.id === sheetId);
      for (const id of wanted ? [wanted] : Object.keys(target.edgeWaypoints)) delete target.edgeWaypoints[id];
    });
  };

  // Add Route Bends: freeze the automatic route into draggable bends and show the grips.
  const addRouteBends = (connectionId) => {
    if (canvasRef.current?.seedRoute(connectionId)) setRouteEdit(true);
    else notify('That cable is not drawn on this sheet, so it has no route to edit here.', 'info');
  };

  const removeSelection = (hard) => {
    if (selection?.kind === 'connection') {
      commit((d) => { deleteConnections(d, [selection.id]); });
      setSelection(null);
      return;
    }
    canvasRef.current?.deleteSelection(hard);
  };

  const openLegacyEditor = (event) => {
    const encoded = window.__HEC_LEGACY_EDITOR_BASE64__;
    if (!encoded) return;
    event.preventDefault();
    const opened = window.open('', '_blank');
    if (!opened) {
      window.alert('Allow pop-ups to open the legacy CAD editor.');
      return;
    }
    try {
      const binary = atob(encoded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const legacyHtml = new TextDecoder('utf-8').decode(bytes);
      opened.document.open();
      opened.document.write(legacyHtml);
      opened.document.close();
    } catch (error) {
      opened.close();
      window.alert(`Could not open the legacy CAD editor: ${error.message}`);
    }
  };

  const placeEntry = useCallback((entry) => canvasRef.current?.placeEntry(entry), []);

  // Selection-equality guard: skip redundant state updates when React Flow re-reports an unchanged selection.
  const handleSelect = useCallback((next) => {
    setSelection((prev) => (
      prev === next
      || (prev && next && prev.kind === next.kind && prev.id === next.id && prev.count === next.count)
    ) ? prev : next);
  }, []);

  const addMaterialByName = (fragment) => {
    const entry = catalog.entries.find((e) => e.source !== 'library' && e.name.toLowerCase().includes(fragment));
    if (entry) canvasRef.current?.placeEntry(entry); else setPaletteQuery(fragment);
  };

  const runTool = (action) => {
    const canvas = canvasRef.current;
    switch (action) {
      case 'select': case 'connect': case 'zone': setActiveTool(action); break;
      case 'pan': setActiveTool((t) => (t === 'pan' ? 'select' : 'pan')); break;
      case 'straighten': straighten(); break;
      case 'delete': removeSelection(false); break;
      case 'undo': undo(); break;
      case 'redo': redo(); break;
      case 'newMaterial': setDialog('material'); break;
      case 'importSymbol': symbolInputRef.current?.click(); break;
      case 'addRouter': addMaterialByName('router'); break;
      case 'addSwitch': addMaterialByName('switch'); break;
      case 'duplicate': duplicateSelected(); break;
      case 'addText': canvas?.addNote('text'); break;
      case 'addLoop': canvas?.addNote('loop'); break;
      case 'addQuantity': canvas?.addNote('quantity'); break;
      case 'editLabel': document.querySelector('.properties input')?.focus(); break;
      case 'zoomIn': canvas?.zoomIn(); break;
      case 'zoomOut': canvas?.zoomOut(); break;
      case 'fit': canvas?.fit(); break;
      case 'grid': setGridVisible((v) => !v); break;
      case 'routeEdit': setRouteEdit((v) => !v); break;
      case 'sources': setDialog('sources'); break;
      case 'sheetSetup': setDialog('setup'); break;
      case 'tags': setDialog('tags'); break;
      case 'library': setDialog('library'); break;
      case 'drawingExport':
        if (window.__HEC_LEGACY_EDITOR_BASE64__) openLegacyEditor({ preventDefault() {} }); else window.open(LEGACY_EDITOR_HREF, '_blank');
        break;
      case 'exportPack': setDialog('export'); break;
      case 'importProject': fileInputRef.current?.click(); break;
      case 'mtoBridge': setDialog('mto'); break;
      case 'clear':
        if (window.confirm(`Clear sheet ${sheet.sheetNo}? Devices are removed from this sheet only and stay in the project as unplaced. You can undo this.`)) {
          commit((d) => {
            const s = d.sheets.find((x) => x.id === sheetId);
            s.elementLayouts = {}; s.zoneLayouts = {}; s.notes = []; s.edgeWaypoints = {}; s.opcLayouts = {};
          });
          setSelection(null);
        }
        break;
      default: break;
    }
  };

  const saveSetup = ({ meta, sheet: s }) => {
    commit((d) => {
      d.db.meta = { ...d.db.meta, ...meta };
      const target = d.sheets.find((x) => x.id === sheetId);
      Object.assign(target, { sheetNo: s.sheetNo, title: s.title, revision: s.revision, paperSize: s.paperSize });
      target.titleBlock = { ...target.titleBlock, showSheet: s.showSheet };
    });
    setDialog(null);
  };
  const applyRenumber = (changes) => {
    commit((d) => {
      const byEl = new Map(d.db.elements.map((e) => [e.id, e]));
      const byConn = new Map(d.db.connections.map((c) => [c.id, c]));
      for (const c of changes) (c.kind === 'device' ? byEl : byConn).get(c.id).tag = c.newTag;
    });
    setDialog(null);
  };

  const tabLabel = (s) => `${s.sheetNo} · ${s.title}`;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand"><span className="logo">HEC</span><div><strong>HEC Telecom Block Diagram Studio</strong><small>Multi-sheet engineering block diagrams · derived off-page connectors</small></div></div>
        <div className="top-actions">
          <button type="button" className={activeTab === 'diagram' ? 'active' : ''} onClick={() => setActiveTab('diagram')}>Diagram</button>
          <button type="button" className={activeTab === 'register' && gridTab !== 'cables' ? 'active' : ''} onClick={() => { setActiveTab('register'); if (gridTab === 'cables') setGridTab('equipment'); }}>Register{unplacedCount ? ` (${unplacedCount} unplaced)` : ''}</button>
          <button type="button" className={activeTab === 'register' && gridTab === 'cables' ? 'active' : ''} onClick={() => { setActiveTab('register'); setGridTab('cables'); }}>Cable Schedule ({project.db.connections.length})</button>
          <button type="button" disabled={!canUndo(history)} onClick={undo}>Undo</button>
          <button type="button" disabled={!canRedo(history)} onClick={redo}>Redo</button>
          <button type="button" onClick={() => setDialog('sources')}>Sources</button>
          <button type="button" onClick={() => setDialog('mto')}>MTO Bridge</button>
          <button type="button" onClick={() => setDialog('export')} title="SVG, vector PDF, DXF, CSV registers and JSON">Export…</button>
          <button type="button" onClick={() => fileInputRef.current?.click()}>Import</button>
          <input ref={fileInputRef} hidden type="file" accept="application/json" onChange={(e) => { const f = e.target.files?.[0]; if (f) importFile(f).catch((err) => notify(`Import failed: ${err.message}`, 'error')); e.target.value = ''; }} />
        </div>
      </header>
      <div className="template-bar">
        <span>Source-based starters</span>
        {Object.entries(TEMPLATE_SPECS).map(([key, spec]) => <button type="button" key={key} onClick={() => loadTemplate(key)}>{spec.label}{spec.sheets.length > 1 ? ` · ${spec.sheets.length} sheets` : ''}</button>)}
        <div className="template-meta"><strong>{project.db.meta.documentNo || 'UNNUMBERED'}</strong><span>{project.db.meta.title || 'SYSTEM BLOCK DIAGRAM'}</span></div>
      </div>
      <div className="tool-strip">
        <nav className="tool-tabs">{Object.keys(TOOL_GROUPS).map((group) => <button type="button" key={group} className={activeToolGroup === group ? 'active' : ''} onClick={() => setActiveToolGroup(group)}>{group}</button>)}</nav>
        <div className="tool-actions">{TOOL_GROUPS[activeToolGroup].map(([label, action]) => <button type="button" key={action} className={action === activeTool || (action === 'grid' && gridVisible) || (action === 'routeEdit' && routeEdit) ? 'active' : ''} onClick={() => runTool(action)}>{label}</button>)}</div>
      </div>
      <div className="sheet-bar" role="tablist" aria-label="Sheets">
        {project.sheets.map((s) => <button type="button" role="tab" aria-selected={s.id === sheetId} key={s.id} className={`sheet-tab ${s.id === sheetId ? 'active' : ''}`} onClick={() => selectSheet(s.id)} title={tabLabel(s)}>{tabLabel(s)}</button>)}
        <span className="sheet-actions">
          <button type="button" onClick={onAddSheet}>+ Add Sheet</button>
          <button type="button" onClick={onRenameSheet}>Rename</button>
          <button type="button" onClick={onDuplicateSheet}>Duplicate</button>
          <button type="button" onClick={onDeleteSheet} disabled={project.sheets.length <= 1}>Delete Sheet</button>
          <button type="button" onClick={() => setDialog('setup')}>{sheet.paperSize} · Set-up</button>
        </span>
      </div>
      <div className="workarea">
        {activeTab === 'register'
          ? (
            <EngineeringGrids
              project={project}
              activeSheetId={sheetId}
              lockedSubsystems={lockedSubsystems}
              onCommit={commit}
              onNotify={notify}
              onJump={jumpTo}
              onSelectConnection={selectConnection}
              onPlace={placeHere}
              activeTab={gridTab}
              onTabChange={setGridTab}
            />
          )
          : (
          <div className="editor-grid">
            <DesignExplorer
              project={project}
              activeSheetId={sheetId}
              selection={selection}
              hiddenSubsystems={hiddenSubsystems}
              lockedSubsystems={lockedSubsystems}
              onSelectSheet={selectSheet}
              onJump={jumpTo}
              onSelectConnection={selectConnection}
              onCommit={commit}
              onNotify={notify}
              libraryPanel={(
                <>
                  <input placeholder={`Search ${catalog.entries.length} materials`} value={paletteQuery} onChange={(e) => setPaletteQuery(e.target.value)} />
                  <select value={paletteSubsystem} onChange={(e) => setPaletteSubsystem(e.target.value)}><option value="">All subsystems</option>{subsystems.map((s) => <option key={s}>{s}</option>)}</select>
                  <div className="palette-count">{palette.length} shown{catalog.warnings.length ? ` · ${catalog.warnings.length} catalogue warning(s)` : ''}</div>
                  <div className="palette-list">{palette.map((entry) => <PaletteItem key={entry.id} entry={entry} onPlace={placeEntry} />)}</div>
                </>
              )}
            />
            <main className={`flow-wrap${monochrome ? ' cad-monochrome' : ''}`}>
              <CanvasWorkspace
                ref={canvasRef}
                project={project}
                sheetId={sheetId}
                catalogById={catalog.byId}
                sourceRefs={sourceDocs}
                primarySourceRef={primarySourceRef}
                activeTool={activeTool}
                onToolChange={setActiveTool}
                gridVisible={gridVisible}
                onTransaction={commit}
                onNotify={notify}
                onSelect={handleSelect}
                onJumpToSheet={jumpTo}
                focusRequest={focusRequest}
                hiddenSubsystems={hiddenSubsystems}
                lockedSubsystems={lockedSubsystems}
                routeEdit={routeEdit}
              >
                <Panel position="top-left" className="source-banner">{sourceDocs.length ? `SOURCE BASIS: ${sourceDocs.join(' · ')}` : 'NO PROJECT SOURCE ATTACHED'}</Panel>
                <Panel position="top-center" className="layer-panel">
                  <LayerControlBar
                    subsystems={layerSubsystems}
                    hidden={hiddenSubsystems}
                    locked={lockedSubsystems}
                    monochrome={monochrome}
                    onToggleHidden={toggleIn(setHiddenSubsystems)}
                    onToggleLocked={toggleIn(setLockedSubsystems)}
                    onShowAll={() => setHiddenSubsystems([])}
                    onUnlockAll={() => setLockedSubsystems([])}
                    onToggleMonochrome={() => setMonochrome((v) => !v)}
                  />
                </Panel>
                <Panel position="bottom-center" className={`validation-banner ${validation.counts.errors ? 'bad' : validation.counts.warnings ? 'warn' : 'ok'}`}>
                  <button type="button" className="banner-link" onClick={() => setDrawerOpen(true)} title="Open the validation drawer">
                    {validation.counts.errors} errors · {validation.counts.warnings} warnings · {validation.counts.info} info
                  </button>
                </Panel>
              </CanvasWorkspace>
            </main>
            <PropertiesInspector
              selection={selection}
              project={project}
              sheetId={sheetId}
              commit={commit}
              lockedSubsystems={lockedSubsystems}
              onJump={jumpTo}
              onPlace={placeHere}
              onAddBends={addRouteBends}
              onAutoStraighten={straighten}
              onRemove={removeSelection}
              onOpenCableSchedule={() => { setActiveTab('register'); setGridTab('cables'); }}
            />
          </div>
        )}
        <ValidationDrawer validation={validation} open={drawerOpen} onToggle={() => setDrawerOpen((v) => !v)} onSelectFinding={selectFinding} />
      </div>
      {notice &&<div className={`notice notice-${notice.level}`} role="status" onClick={() => setNotice(null)}>{notice.message}</div>}
      <footer className="statusbar">
        <span>{project.db.elements.length} materials · {project.db.connections.length} connections · {project.sheets.length} sheet(s) · {catalog.entries.length} library items · {{ loading: 'loading…', saving: 'saving…', saved: 'saved', paused: 'autosave paused', error: 'save failed' }[saveState]}</span>
        <a href={LEGACY_EDITOR_HREF} onClick={openLegacyEditor}>Legacy CAD editor / PDF-SVG-DXF</a>
      </footer>
      {dialog === 'sources' && <SourceRefsModal references={SOURCE_REFERENCES} selected={project.db.sourceRefs} onChange={(ids) => commit((d) => { d.db.sourceRefs = ids; })} onClose={() => setDialog(null)} />}
      {dialog === 'setup' && <SheetSetupModal meta={project.db.meta} sheet={sheet} onSave={saveSetup} onClose={() => setDialog(null)} />}
      {dialog === 'export' && <ExportPackModal project={project} sheetId={sheetId} catalogById={catalog.byId} onNotify={notify} onClose={() => setDialog(null)} />}
      {dialog === 'mto' && <MtoCompareModal project={project} sheetId={sheetId} sheetNo={sheet.sheetNo} onImportNew={importMtoProject} onApply={applyMtoReconcile} onClose={() => setDialog(null)} />}
      {dialog === 'material' && <MaterialBuilderModal onClose={() => setDialog(null)} onSave={saveMaterial} />}
      {dialog === 'tags' && <TagConventionModal project={project} onSave={(conv) => { commit((d) => { d.db.tagConvention = conv; }); setDialog(null); }} onApplyRenumber={applyRenumber} onClose={() => setDialog(null)} />}
      {dialog === 'library' && (
        <LibraryManagerModal
          project={project}
          bundledLibrary={coreLibrary}
          onApply={(library) => { adoptLibrary(project, library); if (commit((d) => adoptLibrary(d, library).project)) { notify('Library adopted.', 'info'); setDialog(null); } }}
          onClose={() => setDialog(null)}
        />
      )}
      <input ref={symbolInputRef} hidden type="file" accept=".svg,image/svg+xml" onChange={(e) => { const f = e.target.files?.[0]; if (f) importSymbolFile(f); e.target.value = ''; }} />
    </div>
  );
}
