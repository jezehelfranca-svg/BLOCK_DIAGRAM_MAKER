import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Panel,
  Handle,
  Position,
  ConnectionMode,
  addEdge,
  applyNodeChanges,
  applyEdgeChanges,
  MarkerType,
  NodeResizer,
  useReactFlow,
} from '@xyflow/react';
import presetSymbols from './generated/presetSymbols.json';
import { SOURCE_REFERENCES } from './data/sourceReferences.js';
import { TEMPLATE_SPECS } from './data/templates.js';
import {
  snapshotForStorage,
  exportLegacyCompatibleProject,
  normalizeProject,
  downloadText,
  registerRows,
  rowsToCsv,
  validateDiagram,
} from './model.js';

const STORAGE_KEY = 'hec_block_diagram_react_flow_v1';
const PRESET_MAP = new Map(presetSymbols.map((p) => [p.id, p]));
const SOURCE_MAP = new Map(SOURCE_REFERENCES.map((r) => [r.id, r]));
const uid = (prefix) => prefix + '-' + Math.random().toString(36).slice(2, 9).toUpperCase();

const HANDLE_CONFIG = [
  ['n', Position.Top, { left: '50%' }], ['ne', Position.Top, { left: '88%' }],
  ['e', Position.Right, { top: '50%' }], ['se', Position.Right, { top: '84%' }],
  ['s', Position.Bottom, { left: '50%' }], ['sw', Position.Bottom, { left: '12%' }],
  ['w', Position.Left, { top: '50%' }], ['nw', Position.Left, { top: '16%' }],
];

function TelecomNode({ data, selected }) {
  const preset = data.presetId ? PRESET_MAP.get(data.presetId) : null;
  const symbolSvg = data.symbolSvg || preset?.svg;
  const symbolViewBox = data.symbolViewBox || preset?.viewBox || '0 0 64 64';
  const color = data.metadata?.color || preset?.metadata?.color || '#3b82f6';
  return (
    <div className={'telecom-node ' + (selected ? 'selected' : '')}>
      <NodeResizer isVisible={selected} minWidth={130} minHeight={82} />
      {HANDLE_CONFIG.map(([id, position, style]) => <Handle key={id} id={id} type="source" position={position} style={style} className="engineering-handle" />)}
      <div className="node-head">
        <span className="node-system">{data.metadata?.subsystem || data.deviceType || 'TELECOM'}</span>
        {Number(data.quantity || 1) > 1 && <span className="qty-badge">x{data.quantity}</span>}
      </div>
      <div className="node-symbol" style={{ color }}>
        {symbolSvg ? <svg viewBox={symbolViewBox} dangerouslySetInnerHTML={{ __html: symbolSvg }} /> : <div className="generic-symbol">SW</div>}
      </div>
      <div className="node-tag">{data.tag || 'UNTAGGED'}</div>
      <div className="node-desc">{data.description || preset?.metadata?.description || ''}</div>
    </div>
  );
}

function ZoneNode({ data, selected }) {
  return (
    <div className={'zone-node ' + (selected ? 'selected' : '')}>
      <NodeResizer isVisible={selected} minWidth={240} minHeight={160} />
      <strong>{data.label || 'ZONE'}</strong>
      <span>{data.description || ''}</span>
    </div>
  );
}

function NoteNode({ data }) {
  return <div className="note-node" style={{ color: data.color || '#fde68a', fontSize: data.fontSize || 11, fontWeight: data.fontWeight || 700 }}>{data.text}</div>;
}

function EditableEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data = {}, selected, markerEnd, style, label, labelX, labelY, labelStyle }) {
  const flow = useReactFlow();
  const [previewVertices, setPreviewVertices] = useState(null);
  const vertices = previewVertices || (Array.isArray(data.vertices) ? data.vertices : []);
  const [smoothPath, smoothLabelX, smoothLabelY] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const path = vertices.length ? `M ${sourceX} ${sourceY} ${vertices.map((point) => `L ${point.x} ${point.y}`).join(' ')} L ${targetX} ${targetY}` : smoothPath;
  const dashArray = { dashed: '8 5', dotted: '2 5', dashdot: '12 4 2 4' }[data.lineStyle];
  const edgeStyle = { ...style, stroke: data.lineColor || style?.stroke || '#2563eb', strokeWidth: data.lineWidth || style?.strokeWidth || 2.5, ...(dashArray ? { strokeDasharray: dashArray } : {}) };
  const moveBend = (index, event) => {
    event.preventDefault(); event.stopPropagation(); event.currentTarget.setPointerCapture?.(event.pointerId); window.dispatchEvent(new CustomEvent('hec-route-start', { detail: { id } }));
    let nextVertices = vertices;
    const onMove = (pointerEvent) => {
      const position = flow.screenToFlowPosition({ x: pointerEvent.clientX, y: pointerEvent.clientY });
      nextVertices = nextVertices.map((point, pointIndex) => pointIndex === index ? position : point);
      setPreviewVertices(nextVertices);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp);
      window.dispatchEvent(new CustomEvent('hec-route-update', { detail: { id, vertices: nextVertices } }));

      setPreviewVertices(null);
    };
    window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp, { once: true });
  };
  return <><BaseEdge id={id} path={path} markerEnd={markerEnd} style={edgeStyle} label={label} labelX={labelX ?? smoothLabelX} labelY={labelY ?? smoothLabelY} labelStyle={labelStyle} />{(selected || data.routeEditActive) && vertices.length > 0 && <EdgeLabelRenderer>{vertices.map((point, index) => <button key={index} className="route-grip nodrag nopan nokey" title="Drag to reroute cable" style={{ transform: `translate(-50%, -50%) translate(${point.x}px, ${point.y}px)` }} onPointerDown={(event) => moveBend(index, event)} onClick={(event) => event.stopPropagation()} />)}</EdgeLabelRenderer>}</>;
}

const nodeTypes = { telecom: TelecomNode, zone: ZoneNode, note: NoteNode };
const edgeTypes = { editable: EditableEdge };
const HANDLE_IDS = ['n','ne','e','se','s','sw','w','nw'];
const TOOL_GROUPS = {
  Draw: [['Select', 'select'], ['Connect', 'connect'], ['Zone', 'zone'], ['Auto Straighten', 'straighten'], ['Delete', 'delete'], ['Undo', 'undo'], ['Redo', 'redo']],
  Material: [['New Material', 'newMaterial'], ['Import SVG', 'importSymbol'], ['Add Router', 'addRouter'], ['Add Switch', 'addSwitch'], ['Duplicate', 'duplicate']],
  Annotate: [['Add Text', 'addText'], ['Loop Label', 'addLoop'], ['Quantity Mark', 'addQuantity'], ['Edit Label', 'editLabel']],
  View: [['Pan', 'pan'], ['Zoom In', 'zoomIn'], ['Zoom Out', 'zoomOut'], ['Fit', 'fit'], ['Grid', 'grid']],
  Setup: [['Sources', 'sources'], ['Diagram Set-up', 'projectSetup'], ['Export Drawing', 'drawingExport'], ['Export Project', 'exportProject'], ['Import Project', 'importProject'], ['Clear Diagram', 'clear']],
};

function buildTemplate(key) {
  const spec = TEMPLATE_SPECS[key];
  const primary = SOURCE_MAP.get(spec.meta.sourceRefs[0])?.documentNo || '';
  const zones = spec.zones.map((z) => ({
    id: z.id, type: 'zone', position: { x: z.x, y: z.y }, style: { width: z.width, height: z.height },
    data: { label: z.label, description: z.label }, zIndex: -10,
  }));
  const nodes = spec.nodes.map(([id, presetId, tag, x, y]) => {
    const preset = presetId ? PRESET_MAP.get(presetId) : null;
    return {
      id, type: 'telecom', position: { x, y },
      data: {
        tag, presetId, deviceType: preset ? 'Preset Symbol' : 'Network Core', quantity: 1, scale: 1,
        description: preset?.metadata?.description || tag, status: 'Active',
        metadata: { ...(preset?.metadata || {}), sourceRef: primary }, sourceRef: primary,
      },
    };
  });
  const edges = spec.edges.map(([id, source, target, label, medium, service, color]) => ({
    id, source, target, type: 'editable', label,
    markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color },
    style: { stroke: color, strokeWidth: 2.5 },
    data: { medium, service, status: 'Connected', sourceRef: primary, lineStyle: 'solid', lineColor: color, lineWidth: 2.5, vertices: [] },
  }));
  return { nodes: [...zones, ...nodes], edges, meta: { ...spec.meta, client: 'PROJECT CLIENT', contractor: 'ENGINEERING CONTRACTOR' } };
}

function PropertiesPanel({ selection, nodes, edges, setNodes, setEdges, onDeleteSelection, onAddBend, onStraighten }) {
  if (!selection) return <aside className="properties"><h3>Properties</h3><div className="muted">Select a device, zone, note, or connection.</div></aside>;
  if (selection.kind === 'node') {
    const node = nodes.find((n) => n.id === selection.id);
    if (!node) return null;
    if (node.type === 'zone') {
      const change = (field, value) => setNodes((prev) => prev.map((n) => n.id === node.id ? { ...n, data: { ...n.data, [field]: value } } : n));
      return <aside className="properties"><h3>Zone</h3><Field label="Name" value={node.data.label || ''} onChange={(v) => change('label', v)} /><Field label="Description" value={node.data.description || ''} onChange={(v) => change('description', v)} /><Field label="Line Color" type="color" value={node.data.lineColor || '#38bdf8'} onChange={(v) => change('lineColor', v)} /><label className="field"><span>Line Type</span><select value={node.data.lineStyle || 'dashed'} onChange={(e) => change('lineStyle', e.target.value)}><option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option><option value="dashdot">Dash-dot</option></select></label><Field label="Fill Color" type="color" value={(node.data.fillColor || '#0ea5e9').slice(0, 7)} onChange={(v) => change('fillColor', v + '18')} /><button className="danger full-width" onClick={onDeleteSelection}>Delete Zone</button></aside>;
    }
    if (node.type === 'note') return <aside className="properties"><h3>Annotation</h3><Field label="Text" value={node.data.text || ''} onChange={(v) => setNodes((p) => p.map((n) => n.id === node.id ? { ...n, data: { ...n.data, text: v } } : n))} /><Field label="Text Color" type="color" value={node.data.color || '#fde68a'} onChange={(v) => setNodes((p) => p.map((n) => n.id === node.id ? { ...n, data: { ...n.data, color: v } } : n))} /><Field label="Font Size" type="number" value={node.data.fontSize || 12} onChange={(v) => setNodes((p) => p.map((n) => n.id === node.id ? { ...n, data: { ...n.data, fontSize: Number(v || 12) } } : n))} /><button className="danger full-width" onClick={onDeleteSelection}>Delete Annotation</button></aside>;
    const update = (field, value) => setNodes((prev) => prev.map((n) => n.id === node.id ? { ...n, data: { ...n.data, [field]: value } } : n));
    const updateMeta = (field, value) => setNodes((prev) => prev.map((n) => n.id === node.id ? { ...n, data: { ...n.data, metadata: { ...(n.data.metadata || {}), [field]: value }, ...(field === 'sourceRef' ? { sourceRef: value } : {}) } } : n));
    return <aside className="properties"><h3>Device / Material</h3><Field label="Tag" value={node.data.tag || ''} onChange={(v) => update('tag', v)} /><Field label="Description" value={node.data.description || ''} onChange={(v) => update('description', v)} /><Field label="Quantity" type="number" value={node.data.quantity || 1} onChange={(v) => update('quantity', Number(v || 1))} /><Field label="Status" value={node.data.status || ''} onChange={(v) => update('status', v)} /><div className="section-title">Engineering metadata</div><Field label="Subsystem" value={node.data.metadata?.subsystem || ''} onChange={(v) => updateMeta('subsystem', v)} /><Field label="Material ID" value={node.data.metadata?.materialId || ''} onChange={(v) => updateMeta('materialId', v)} /><Field label="CAD Layer" value={node.data.metadata?.layer || ''} onChange={(v) => updateMeta('layer', v)} /><Field label="Source Reference" value={node.data.sourceRef || node.data.metadata?.sourceRef || ''} onChange={(v) => updateMeta('sourceRef', v)} /><button className="danger full-width" onClick={onDeleteSelection}>Delete Material</button></aside>;
  }
  const edge = edges.find((e) => e.id === selection.id);
  if (!edge) return null;
  const updateEdge = (field, value) => setEdges((prev) => prev.map((e) => {
    if (e.id !== edge.id) return e;
    const data = { ...(e.data || {}), [field]: value };
    if (field === 'label') return { ...e, label: value, data };
    if (field === 'sourceHandle' || field === 'targetHandle') return { ...e, [field]: value === 'auto' ? undefined : value, data };
    if (field === 'lineColor') return { ...e, data, style: { ...e.style, stroke: value }, markerEnd: e.markerEnd ? { ...e.markerEnd, color: value } : e.markerEnd };
    if (field === 'lineWidth') return { ...e, data, style: { ...e.style, strokeWidth: Number(value) } };
    return { ...e, data };
  }));
  return <aside className="properties"><h3>Connection</h3><Field label="Link ID / Label" value={edge.label || ''} onChange={(v) => updateEdge('label', v)} /><Field label="Medium" value={edge.data?.medium || ''} onChange={(v) => updateEdge('medium', v)} /><Field label="Service" value={edge.data?.service || ''} onChange={(v) => updateEdge('service', v)} /><Field label="Status" value={edge.data?.status || 'Connected'} onChange={(v) => updateEdge('status', v)} /><Field label="Source Reference" value={edge.data?.sourceRef || ''} onChange={(v) => updateEdge('sourceRef', v)} /><div className="section-title">Cable appearance</div><Field label="Line Color" type="color" value={edge.data?.lineColor || edge.style?.stroke || '#2563eb'} onChange={(v) => updateEdge('lineColor', v)} /><label className="field"><span>Line Type</span><select value={edge.data?.lineStyle || 'solid'} onChange={(e) => updateEdge('lineStyle', e.target.value)}><option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option><option value="dashdot">Dash-dot</option></select></label><Field label="Line Width" type="number" value={edge.data?.lineWidth || edge.style?.strokeWidth || 2.5} onChange={(v) => updateEdge('lineWidth', Number(v || 2.5))} /><div className="section-title">Connection Ports</div><label className="field"><span>Source Port</span><select value={edge.sourceHandle || 'auto'} onChange={(e) => updateEdge('sourceHandle', e.target.value)}><option value="auto">Automatic</option>{HANDLE_IDS.map((port) => <option key={port} value={port}>{port.toUpperCase()}</option>)}</select></label><label className="field"><span>Destination Port</span><select value={edge.targetHandle || 'auto'} onChange={(e) => updateEdge('targetHandle', e.target.value)}><option value="auto">Automatic</option>{HANDLE_IDS.map((port) => <option key={port} value={port}>{port.toUpperCase()}</option>)}</select></label><div className="section-title">Route editing</div><div className="muted">{edge.data?.vertices?.length || 0} route bends · drag the yellow grips to reroute this cable.</div><button className="secondary full-width" onClick={() => onAddBend(edge.id)}>Add Route Bends</button><button className="secondary full-width" onClick={() => onStraighten(edge.id)}>Auto Straighten Link</button><button className="danger full-width" onClick={onDeleteSelection}>Delete Link</button></aside>;
}

function Field({ label, value, onChange, type = 'text' }) {
  return <label className="field"><span>{label}</span><input type={type} value={value} onChange={(e) => onChange(e.target.value)} /></label>;
}


const MATERIAL_SHAPES = {
  Block: '<rect x="10" y="14" width="44" height="36" rx="4" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="3"/><text x="32" y="36" text-anchor="middle" font-size="8" fill="currentColor">MAT</text>',
  Router: '<rect x="8" y="18" width="48" height="28" rx="5" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="3"/><path d="M16 32h12m-4-4 4 4-4 4m24-4H36m4-4-4 4 4 4" fill="none" stroke="currentColor" stroke-width="2"/>',
  Switch: '<rect x="7" y="19" width="50" height="26" rx="3" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="3"/><circle cx="17" cy="32" r="2" fill="currentColor"/><circle cx="25" cy="32" r="2" fill="currentColor"/><circle cx="33" cy="32" r="2" fill="currentColor"/><circle cx="41" cy="32" r="2" fill="currentColor"/><circle cx="49" cy="32" r="2" fill="currentColor"/>',
  Server: '<rect x="15" y="7" width="34" height="50" rx="3" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="3"/><path d="M20 20h24M20 32h24M20 44h24" stroke="currentColor" stroke-width="2"/>',
  Camera: '<path d="M8 20h11l5-6h16l5 6h11v30H8z" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="3"/><circle cx="32" cy="35" r="10" fill="none" stroke="currentColor" stroke-width="3"/>',
};

function sanitizeImportedSvg(markup) {
  const document = new DOMParser().parseFromString(markup, 'image/svg+xml');
  const root = document.documentElement;
  if (root.tagName.toLowerCase() !== 'svg' || document.querySelector('parsererror')) throw new Error('The selected file is not valid SVG.');
  const tags = new Set(['g','rect','circle','ellipse','line','polyline','polygon','path','text']);
  const attrs = new Set(['x','y','x1','y1','x2','y2','cx','cy','r','rx','ry','width','height','d','points','fill','fill-opacity','stroke','stroke-width','stroke-linecap','stroke-linejoin','stroke-dasharray','font-size','font-weight','font-family','text-anchor','transform']);
  for (const element of [...root.querySelectorAll('*')].reverse()) {
    if (!tags.has(element.tagName.toLowerCase())) { element.remove(); continue; }
    for (const attribute of [...element.attributes]) if (!attrs.has(attribute.name.toLowerCase())) element.removeAttribute(attribute.name);
  }
  return { viewBox: root.getAttribute('viewBox') || '0 0 64 64', svg: [...root.children].map((element) => new XMLSerializer().serializeToString(element)).join('') };
}

function MaterialDialog({ onClose, onSave }) {
  const [draft, setDraft] = useState({ name: '', materialId: '', description: '', subsystem: 'CUSTOM', category: 'Custom', unit: 'pcs', layer: 'E-TC-CUSTOM', color: '#3b82f6', shape: 'Block' });
  const [imported, setImported] = useState(null);
  const [builderTool, setBuilderTool] = useState('rect');
  const [elements, setElements] = useState([]);
  const [drawingIndex, setDrawingIndex] = useState(null);
  const change = (field, value) => setDraft((current) => ({ ...current, [field]: value }));
  const importSvg = async (file) => { if (!file) return; try { setImported(sanitizeImportedSvg(await file.text())); setElements([]); } catch (error) { alert(error.message); } };
  const pointAt = (event) => { const rect = event.currentTarget.getBoundingClientRect(); return { x: Math.max(0, Math.min(64, (event.clientX - rect.left) / rect.width * 64)), y: Math.max(0, Math.min(64, (event.clientY - rect.top) / rect.height * 64)) }; };
  const beginDraw = (event) => {
    if (!['rect','circle','line','pen'].includes(builderTool)) return;
    event.preventDefault(); event.stopPropagation(); setImported(null);
    const point = pointAt(event), item = { type: builderTool, x1: point.x, y1: point.y, x2: point.x, y2: point.y, points: [point] };
    setDrawingIndex(elements.length); setElements((current) => [...current, item]);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const continueDraw = (event) => {
    if (drawingIndex === null) return;
    const point = pointAt(event);
    setElements((current) => current.map((item, index) => index !== drawingIndex ? item : { ...item, x2: point.x, y2: point.y, points: item.type === 'pen' ? [...item.points, point] : item.points }));
  };
  const finishDraw = () => setDrawingIndex(null);
  const drawElements = elements.map((item) => {
    const x = Math.min(item.x1, item.x2), y = Math.min(item.y1, item.y2), width = Math.max(1, Math.abs(item.x2 - item.x1)), height = Math.max(1, Math.abs(item.y2 - item.y1));
    if (item.type === 'rect') return `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="2"/>`;
    if (item.type === 'circle') return `<ellipse cx="${(item.x1+item.x2)/2}" cy="${(item.y1+item.y2)/2}" rx="${width/2}" ry="${height/2}" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="2"/>`;
    if (item.type === 'line') return `<line x1="${item.x1}" y1="${item.y1}" x2="${item.x2}" y2="${item.y2}" stroke="currentColor" stroke-width="2"/>`;
    return `<polyline points="${item.points.map((point) => `${point.x},${point.y}`).join(' ')}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join('');
  const symbolSvg = imported?.svg || (drawElements || MATERIAL_SHAPES[draft.shape]);
  const save = () => {
    const name = draft.name.trim();
    if (!name) { alert('Enter a material name.'); return; }
    const base = (draft.materialId.trim() || name).toUpperCase().replace(/[^A-Z0-9]+/g, '-');
    onSave({ id: 'CUSTOM-' + base, name, viewBox: imported?.viewBox || '0 0 64 64', svg: symbolSvg, metadata: { name, materialId: base, description: draft.description.trim() || name, subsystem: draft.subsystem.trim() || 'CUSTOM', category: draft.category.trim() || 'Custom', takeoffType: 'point', unit: draft.unit.trim() || 'pcs', layer: draft.layer.trim() || 'E-TC-CUSTOM', color: draft.color, quantity: '1' } });
  };
  return <div className="modal-backdrop"><div className="modal-card material-modal"><div className="modal-head"><h2>Create Material / Draw Symbol</h2><button onClick={onClose}>Close</button></div><div className="material-preview" style={{ color: draft.color }}><svg viewBox="0 0 64 64" onPointerDown={beginDraw} onPointerMove={continueDraw} onPointerUp={finishDraw} onPointerCancel={finishDraw} dangerouslySetInnerHTML={{ __html: symbolSvg }} /></div><div className="builder-tools">{[['Rectangle','rect'],['Ellipse','circle'],['Line','line'],['Freehand','pen']].map(([label,tool]) => <button key={tool} className={builderTool===tool?'active':''} onClick={() => setBuilderTool(tool)}>{label}</button>)}<button onClick={() => setElements((current) => current.slice(0,-1))}>Undo Shape</button><button onClick={() => { setElements([]); setImported(null); }}>Clear Drawing</button></div><div className="material-fields"><Field label="Material Name" value={draft.name} onChange={(v) => change('name', v)} /><Field label="Material ID" value={draft.materialId} onChange={(v) => change('materialId', v)} /><Field label="Description" value={draft.description} onChange={(v) => change('description', v)} /><Field label="Subsystem" value={draft.subsystem} onChange={(v) => change('subsystem', v)} /><Field label="Category" value={draft.category} onChange={(v) => change('category', v)} /><Field label="Unit" value={draft.unit} onChange={(v) => change('unit', v)} /><Field label="CAD Layer" value={draft.layer} onChange={(v) => change('layer', v)} /><Field label="Symbol Color" type="color" value={draft.color} onChange={(v) => change('color', v)} /><label className="field"><span>Starting Symbol</span><select value={draft.shape} onChange={(e) => { setImported(null); setElements([]); change('shape', e.target.value); }}><option>Block</option><option>Router</option><option>Switch</option><option>Server</option><option>Camera</option></select></label><label className="field"><span>Import SVG artwork</span><input type="file" accept=".svg,image/svg+xml" onChange={(e) => importSvg(e.target.files?.[0])} /></label></div><div className="dialog-actions"><button className="secondary" onClick={onClose}>Cancel</button><button className="primary" onClick={save}>Save to Material Library</button></div></div></div>;
}


function SetupDialog({ meta, setMeta, onClose }) {
  const change = (field, value) => setMeta((current) => ({ ...current, [field]: value }));
  return <div className="modal-backdrop"><div className="modal-card setup-modal"><div className="modal-head"><h2>Diagram Set-up</h2><button onClick={onClose}>Close</button></div><div className="material-fields"><Field label="Project" value={meta.project || ''} onChange={(v) => change('project', v)} /><Field label="Document Number" value={meta.documentNo || ''} onChange={(v) => change('documentNo', v)} /><Field label="Revision" value={meta.revision || ''} onChange={(v) => change('revision', v)} /><Field label="Drawing Title" value={meta.title || ''} onChange={(v) => change('title', v)} /><Field label="Client" value={meta.client || ''} onChange={(v) => change('client', v)} /><Field label="Contractor" value={meta.contractor || ''} onChange={(v) => change('contractor', v)} /><Field label="Sheet Width" type="number" value={meta.sheetWidth || 1680} onChange={(v) => change('sheetWidth', Number(v || 1680))} /><Field label="Sheet Height" type="number" value={meta.sheetHeight || 1188} onChange={(v) => change('sheetHeight', Number(v || 1188))} /></div><label className="field"><input type="checkbox" checked={meta.showSheet !== false} onChange={(e) => change('showSheet', e.target.checked)} /> Show drawing border and title block in the legacy drawing editor</label><div className="dialog-actions"><button className="secondary" onClick={onClose}>Close</button></div></div></div>;
}

function SourceDialog({ open, meta, setMeta, onClose }) {
  if (!open) return null;
  const current = new Set(meta.sourceRefs || []);
  const toggle = (id, checked) => {
    const next = new Set(current); checked ? next.add(id) : next.delete(id); setMeta((m) => ({ ...m, sourceRefs: [...next] }));
  };
  return <div className="modal-backdrop"><div className="modal-card"><div className="modal-head"><h2>Project Source References</h2><button onClick={onClose}>Close</button></div><p>These references are saved with the diagram and used as provenance for new devices.</p><div className="source-list">{SOURCE_REFERENCES.map((r) => <label className="source-card" key={r.id}><input type="checkbox" checked={current.has(r.id)} onChange={(e) => toggle(r.id, e.target.checked)} /><span><strong>{r.documentNo} · {r.category}</strong><small>{r.title}</small></span></label>)}</div></div></div>;
}

function RegisterView({ nodes, edges }) {
  const rows = registerRows(nodes, edges);
  return <div className="register-view"><table><thead><tr>{['Record ID','Type','Tag / Link','Description','From','To','Medium','Signal / Service','Status','Subsystem','Category','Material ID','CAD Layer','Source Reference'].map((h) => <th key={h}>{h}</th>)}</tr></thead><tbody>{rows.map((r) => <tr key={r.type + r.id}>{[r.id,r.type,r.tag,r.description,r.from,r.to,r.medium,r.service,r.status,r.subsystem,r.category,r.materialId,r.layer,r.sourceRef].map((v, i) => <td key={i}>{v}</td>)}</tr>)}</tbody></table></div>;
}

export default function App() {
  const flow = useReactFlow();
  const initial = useMemo(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) return normalizeProject(JSON.parse(saved));
    } catch (error) { console.warn(error); }
    return buildTemplate('PAGA');
  }, []);
  const [nodes, setNodes] = useState(initial.nodes);
  const [edges, setEdges] = useState(initial.edges);
  const [meta, setMeta] = useState(initial.meta);
  const [selection, setSelection] = useState(null);
  const [activeTab, setActiveTab] = useState('diagram');
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteSubsystem, setPaletteSubsystem] = useState('');
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [activeToolGroup, setActiveToolGroup] = useState('Draw');
  const [activeTool, setActiveTool] = useState('select');
  const [pendingConnectionNodeId, setPendingConnectionNodeId] = useState(null);
  const [gridVisible, setGridVisible] = useState(true);
  const [materialDialogOpen, setMaterialDialogOpen] = useState(false);
  const fileInputRef = useRef(null);
  const symbolInputRef = useRef(null);
  const zoneStartRef = useRef(null);
  const routeSelectionLockRef = useRef(null);
  const historyRef = useRef({ stack: [], index: -1 });
  const restoringRef = useRef(false);

  const allMaterials = useMemo(() => [...presetSymbols, ...(meta.customMaterials || [])], [meta.customMaterials]);
  const materialMap = useMemo(() => new Map(allMaterials.map((material) => [material.id, material])), [allMaterials]);
  const subsystems = useMemo(() => [...new Set(allMaterials.map((p) => p.metadata?.subsystem).filter(Boolean))].sort(), [allMaterials]);
  const palette = useMemo(() => allMaterials.filter((p) => {
    const text = (p.name + ' ' + (p.metadata?.description || '') + ' ' + (p.metadata?.boq || '') + ' ' + (p.metadata?.materialId || '')).toLowerCase();
    return (!paletteSubsystem || p.metadata?.subsystem === paletteSubsystem) && (!paletteQuery || text.includes(paletteQuery.toLowerCase()));
  }).slice(0, 300), [allMaterials, paletteQuery, paletteSubsystem]);
  const activeSources = useMemo(() => (meta.sourceRefs || []).map((id) => SOURCE_MAP.get(id)).filter(Boolean), [meta.sourceRefs]);
  const validation = useMemo(() => validateDiagram(nodes, edges, meta.sourceRefs || []), [nodes, edges, meta.sourceRefs]);

  const recordHistory = useCallback((n = nodes, e = edges, m = meta) => {
    if (restoringRef.current) { restoringRef.current = false; return; }
    const json = JSON.stringify(snapshotForStorage(n, e, m));
    const h = historyRef.current;
    if (h.index >= 0 && h.stack[h.index] === json) return;
    h.stack.splice(h.index + 1);
    h.stack.push(json);
    if (h.stack.length > 60) h.stack.shift();
    h.index = h.stack.length - 1;
  }, [nodes, edges, meta]);

  useEffect(() => {
    const id = setTimeout(() => recordHistory(nodes, edges, meta), 280);
    const storageId = setTimeout(() => localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshotForStorage(nodes, edges, meta))), 300);
    return () => { clearTimeout(id); clearTimeout(storageId); };
  }, [nodes, edges, meta, recordHistory]);

  const restoreHistory = useCallback((direction) => {
    const h = historyRef.current;
    const nextIndex = h.index + direction;
    if (nextIndex < 0 || nextIndex >= h.stack.length) return;
    h.index = nextIndex;
    restoringRef.current = true;
    const snap = JSON.parse(h.stack[h.index]);
    setNodes(snap.nodes); setEdges(snap.edges); setMeta(snap.meta || {}); setSelection(null);
  }, []);

  useEffect(() => {
    const handler = (e) => {
      if (['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); restoreHistory(e.shiftKey ? 1 : -1); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); restoreHistory(1); }
    };
    window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler);
  }, [restoreHistory]);

  const onNodesChange = useCallback((changes) => setNodes((prev) => applyNodeChanges(changes, prev)), []);
  const onEdgesChange = useCallback((changes) => setEdges((prev) => applyEdgeChanges(changes, prev)), []);
  const onSelectionChange = useCallback(({ nodes: selectedNodes, edges: selectedEdges }) => {
    const next = selectedNodes[0]
      ? { kind: 'node', id: selectedNodes[0].id }
      : selectedEdges[0]
        ? { kind: 'edge', id: selectedEdges[0].id }
        : null;
    const routeLock = routeSelectionLockRef.current;
    if (routeLock && (!next || (next.kind === 'edge' && next.id === routeLock))) return;
    routeSelectionLockRef.current = null;
    setEdges((current) => current.some((edge) => edge.data?.routeEditActive) ? current.map((edge) => edge.data?.routeEditActive ? { ...edge, data: { ...edge.data, routeEditActive: false } } : edge) : current);
    setSelection((current) => current?.kind === next?.kind && current?.id === next?.id ? current : next);
  }, []);
  const onPaneClick = useCallback(() => {
    routeSelectionLockRef.current = null;
    setEdges((current) => current.some((edge) => edge.data?.routeEditActive) ? current.map((edge) => edge.data?.routeEditActive ? { ...edge, selected: false, data: { ...edge.data, routeEditActive: false } } : edge) : current);
    setSelection(null);
  }, []);
  useEffect(() => {
    const beginRouteEdit = (event) => {
      const { id } = event.detail || {};
      if (!id) return;
      routeSelectionLockRef.current = id;
      setSelection({ kind: 'edge', id });
    };
    const keepRouteSelected = (event) => {
      const { id, vertices } = event.detail || {};
      if (!id) return;
      routeSelectionLockRef.current = id;
      setEdges((current) => current.map((edge) => {
        const isActive = edge.id === id;
        return {
          ...edge,
          selected: isActive,
          data: { ...(edge.data || {}), routeEditActive: isActive, ...(isActive ? { vertices } : {}) },
        };
      }));
      setSelection({ kind: 'edge', id });
    };
    window.addEventListener('hec-route-start', beginRouteEdit);
    window.addEventListener('hec-route-update', keepRouteSelected);
    return () => {
      window.removeEventListener('hec-route-start', beginRouteEdit);
      window.removeEventListener('hec-route-update', keepRouteSelected);
    };
  }, []);

  const onConnect = useCallback((connection) => {
    const primary = activeSources[0]?.documentNo || '';
    setEdges((prev) => addEdge({ ...connection, id: uid('LINK'), type: 'editable', label: 'NEW LINK', style: { stroke: '#2563eb', strokeWidth: 2.5 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#2563eb' }, data: { medium: '', service: '', status: 'Connected', sourceRef: primary, lineStyle: 'solid', lineWidth: 2.5, lineColor: '#2563eb', vertices: [] } }, prev));
  }, [activeSources]);
  const onNodeClick = useCallback((event, node) => {
    if (activeTool !== 'connect') return;
    if (!pendingConnectionNodeId) { setPendingConnectionNodeId(node.id); return; }
    if (pendingConnectionNodeId !== node.id) onConnect({ source: pendingConnectionNodeId, target: node.id });
    setPendingConnectionNodeId(null);
  }, [activeTool, onConnect, pendingConnectionNodeId]);

  const addPresetAt = useCallback((presetId, position) => {
    const preset = materialMap.get(presetId); if (!preset) return;
    const primary = activeSources[0]?.documentNo || '';
    setNodes((prev) => [...prev, { id: uid('DEV'), type: 'telecom', position, data: { tag: 'NEW-' + (preset.metadata?.boq || preset.metadata?.materialId || 'DEVICE'), presetId, symbolSvg: preset.svg, symbolViewBox: preset.viewBox || '0 0 64 64', deviceType: 'Material', quantity: 1, scale: 1, description: preset.metadata?.description || preset.name, status: 'Active', metadata: { ...(preset.metadata || {}), sourceRef: primary }, sourceRef: primary } }]);
  }, [activeSources, materialMap]);

  const onDrop = useCallback((event) => {
    event.preventDefault();
    const presetId = event.dataTransfer.getData('application/block-diagram-material') || event.dataTransfer.getData('application/block-diagram-preset');
    if (!presetId) return;
    addPresetAt(presetId, flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
  }, [addPresetAt, flow]);

  const loadTemplate = (key) => {
    const project = buildTemplate(key); setNodes(project.nodes); setEdges(project.edges); setMeta(project.meta); setSelection(null); setActiveTab('diagram'); setTimeout(() => flow.fitView({ padding: 0.15, duration: 300 }), 0);
  };

  const exportJson = () => {
    const project = exportLegacyCompatibleProject(nodes, edges, meta);
    downloadText((meta.documentNo || 'Telecom_Block_Diagram') + '.json', JSON.stringify(project, null, 2));
  };
  const exportCsv = () => downloadText('Block_Diagram_Register.csv', rowsToCsv(registerRows(nodes, edges)), 'text/csv');
  const openLegacyEditor = (event) => {
    const encoded = window.__HEC_LEGACY_EDITOR_BASE64__;
    if (!encoded) return;
    event.preventDefault();
    const opened = window.open('', '_blank');
    if (!opened) {
      alert('Allow pop-ups to open the legacy CAD editor.');
      return;
    }
    try {
      const binary = atob(encoded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const legacyHtml = new TextDecoder('utf-8').decode(bytes);
      opened.document.open();
      opened.document.write(legacyHtml);
      opened.document.close();
    } catch (error) {
      opened.close();
      alert('Could not open the legacy CAD editor: ' + error.message);
    }
  };
  const importFile = async (file) => {
    const raw = JSON.parse(await file.text()); const project = normalizeProject(raw);
    setNodes(project.nodes); setEdges(project.edges); setMeta(project.meta || {}); setSelection(null); setActiveTab('diagram'); setTimeout(() => flow.fitView({ padding: 0.15 }), 0);
  };


  const onPaneMouseDown = (event) => {
    if (activeTool !== 'zone' || event.button !== 0 || event.target.closest('.react-flow__node, .react-flow__controls, .react-flow__panel, .react-flow__minimap, .connect-hint')) return;
    zoneStartRef.current = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    window.addEventListener('pointerup', onPaneMouseUp, { once: true });
  };
  const onPaneMouseUp = (event) => {
    const start = zoneStartRef.current; zoneStartRef.current = null;
    if (!start || activeTool !== 'zone') return;
    const end = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const width = Math.max(240, Math.abs(end.x - start.x)), height = Math.max(160, Math.abs(end.y - start.y));
    const node = { id: uid('ZONE'), type: 'zone', position: { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y) }, style: { width, height }, zIndex: -10, data: { label: 'NEW ZONE', description: '', lineColor: '#38bdf8', lineStyle: 'dashed', lineWidth: 2, fillColor: '#0ea5e90b' } };
    setNodes((current) => [...current, node]); setSelection({ kind: 'node', id: node.id }); setActiveTool('select');
  };
  const addAnnotation = (kind) => {
    const bounds = document.querySelector('.flow-wrap')?.getBoundingClientRect();
    const position = flow.screenToFlowPosition({ x: (bounds?.left || 250) + (bounds?.width || 800) / 2, y: (bounds?.top || 140) + (bounds?.height || 500) / 2 });
    const text = { text: 'Diagram Note', loop: 'LOOP-1', quantity: 'x2' }[kind];
    const node = { id: uid('NOTE'), type: 'note', position, data: { kind, text, fontSize: kind === 'text' ? 15 : 12, fontWeight: kind === 'text' ? 400 : 700, color: kind === 'text' ? '#fde68a' : '#e2e8f0' } };
    setNodes((current) => [...current, node]); setSelection({ kind: 'node', id: node.id }); setActiveTool('select');
  };
  const deleteSelected = () => {
    if (!selection) return;
    if (selection.kind === 'edge') setEdges((current) => current.filter((edge) => edge.id !== selection.id));
    else { setNodes((current) => current.filter((node) => node.id !== selection.id)); setEdges((current) => current.filter((edge) => edge.source !== selection.id && edge.target !== selection.id)); }
    setSelection(null);
  };
  const routeVertices = (edge) => {
    const source = nodes.find((node) => node.id === edge.source), target = nodes.find((node) => node.id === edge.target);
    if (!source || !target) return [];
    const sy = source.position.y + (source.measured?.height || source.height || 106) / 2, ty = target.position.y + (target.measured?.height || target.height || 106) / 2;
    const mx = (source.position.x + target.position.x + (source.measured?.width || source.width || 180) + (target.measured?.width || target.width || 180)) / 2;
    return Math.abs(sy - ty) < 2 ? [{ x: mx, y: sy }] : [{ x: mx, y: sy }, { x: mx, y: ty }];
  };
  const straighten = (edgeId = null) => setEdges((current) => current.map((edge) => {
    const onlyId = edgeId || (selection?.kind === 'edge' ? selection.id : null);
    if (onlyId && edge.id !== onlyId) return edge;
    return { ...edge, type: 'editable', data: { ...(edge.data || {}), vertices: routeVertices(edge) } };
  }));
  const addRouteBend = (edgeId) => setEdges((current) => current.map((edge) => edge.id === edgeId ? { ...edge, type: 'editable', data: { ...(edge.data || {}), vertices: routeVertices(edge) } } : edge));
  const duplicateSelected = () => {
    if (selection?.kind !== 'node') return;
    const original = nodes.find((node) => node.id === selection.id); if (!original) return;
    const copy = { ...original, id: uid(original.type === 'zone' ? 'ZONE' : 'DEV'), position: { x: original.position.x + 40, y: original.position.y + 40 }, data: { ...original.data, tag: (original.data.tag || original.data.label || 'ITEM') + '-COPY' } };
    setNodes((current) => [...current, copy]); setSelection({ kind: 'node', id: copy.id });
  };
  const saveMaterial = (material) => {
    const stem = material.id || 'CUSTOM-MATERIAL'; let id = stem, suffix = 2;
    while (materialMap.has(id)) id = stem + '-' + suffix++;
    setMeta((current) => ({ ...current, customMaterials: [...(current.customMaterials || []), { ...material, id }] })); setMaterialDialogOpen(false);
  };
  const addMaterialByName = (fragment) => {
    const material = allMaterials.find((entry) => entry.name.toLowerCase().includes(fragment));
    if (material) addPresetAt(material.id, flow.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 })); else setPaletteQuery(fragment);
  };
  const importSymbolFile = async (file) => {
    if (!file) return;
    try {
      const parsed = sanitizeImportedSvg(await file.text()), name = file.name.replace(/\.svg$/i, ''), materialId = name.toUpperCase().replace(/[^A-Z0-9]+/g, '-');
      saveMaterial({ id: 'CUSTOM-' + materialId, name, viewBox: parsed.viewBox, svg: parsed.svg, metadata: { name, materialId, description: name, subsystem: 'CUSTOM', category: 'Custom', unit: 'pcs', takeoffType: 'point', layer: 'E-TC-CUSTOM', color: '#3b82f6', quantity: '1' } });
    } catch (error) { alert('Could not import SVG: ' + error.message); }
  };
  const runTool = (action) => {
    if (action === 'select') { setActiveTool('select'); setPendingConnectionNodeId(null); }
    else if (action === 'connect') { setActiveTool('connect'); setPendingConnectionNodeId(null); }
    else if (action === 'pan') setActiveTool(activeTool === 'pan' ? 'select' : 'pan');
    else if (action === 'zone') { setActiveTool('zone'); setPendingConnectionNodeId(null); } else if (action === 'straighten') straighten(); else if (action === 'delete') deleteSelected();
    else if (action === 'undo') restoreHistory(-1); else if (action === 'redo') restoreHistory(1);
    else if (action === 'newMaterial') setMaterialDialogOpen(true); else if (action === 'importSymbol') symbolInputRef.current?.click();
    else if (action === 'addRouter') addMaterialByName('router'); else if (action === 'addSwitch') addMaterialByName('switch'); else if (action === 'duplicate') duplicateSelected();
    else if (action === 'addText') addAnnotation('text'); else if (action === 'addLoop') addAnnotation('loop'); else if (action === 'addQuantity') addAnnotation('quantity');
    else if (action === 'editLabel') document.querySelector('.properties input')?.focus();
    else if (action === 'zoomIn') flow.zoomIn(); else if (action === 'zoomOut') flow.zoomOut(); else if (action === 'fit') flow.fitView({ padding: 0.15, duration: 250 }); else if (action === 'grid') setGridVisible((value) => !value);
    else if (action === 'sources') setSourcesOpen(true); else if (action === 'projectSetup') setSetupOpen(true); else if (action === 'drawingExport') { if (window.__HEC_LEGACY_EDITOR_BASE64__) openLegacyEditor({ preventDefault() {} }); else window.open('./Telecom_Block_Diagram_Maker_CAD_Editing_V19.html', '_blank'); } else if (action === 'exportProject') exportJson(); else if (action === 'importProject') fileInputRef.current?.click();
    else if (action === 'clear' && window.confirm('Delete all devices, connections, zones, and annotations?')) { setNodes([]); setEdges([]); setSelection(null); }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand"><span className="logo">HEC</span><div><strong>Telecom Block Diagram Maker</strong><small>React Flow migration · source-aware engineering editor</small></div></div>
        <div className="top-actions">
          <button className={activeTab === 'diagram' ? 'active' : ''} onClick={() => setActiveTab('diagram')}>Diagram</button>
          <button className={activeTab === 'register' ? 'active' : ''} onClick={() => setActiveTab('register')}>Register</button>
          <button onClick={() => restoreHistory(-1)}>Undo</button><button onClick={() => restoreHistory(1)}>Redo</button>
          <button onClick={() => setSourcesOpen(true)}>Sources</button>
          <button onClick={exportJson}>Export JSON</button><button onClick={exportCsv}>CSV</button>
          <button onClick={() => fileInputRef.current?.click()}>Import</button>
          <input ref={fileInputRef} hidden type="file" accept="application/json" onChange={(e) => { if (e.target.files?.[0]) importFile(e.target.files[0]).catch((err) => alert(err.message)); e.target.value = ''; }} />
        </div>
      </header>
      <div className="template-bar">
        <span>Source-based starters</span>{Object.entries(TEMPLATE_SPECS).map(([key, spec]) => <button key={key} onClick={() => loadTemplate(key)}>{spec.label}</button>)}
        <div className="template-meta"><strong>{meta.documentNo || 'UNNUMBERED'}</strong><span>{meta.title || 'SYSTEM BLOCK DIAGRAM'}</span></div>
      </div>
      <div className="tool-strip"><nav className="tool-tabs">{Object.keys(TOOL_GROUPS).map((group) => <button key={group} className={activeToolGroup === group ? 'active' : ''} onClick={() => setActiveToolGroup(group)}>{group}</button>)}</nav><div className="tool-actions">{TOOL_GROUPS[activeToolGroup].map(([label, action]) => <button key={action} className={action === activeTool ? 'active' : ''} onClick={() => runTool(action)}>{label}</button>)}</div></div>
      {activeTab === 'register' ? <RegisterView nodes={nodes} edges={edges} /> : <div className="editor-grid">
        <aside className="palette-panel">
          <h3>Material Library</h3>
          <input placeholder={'Search ' + allMaterials.length + ' materials'} value={paletteQuery} onChange={(e) => setPaletteQuery(e.target.value)} />
          <select value={paletteSubsystem} onChange={(e) => setPaletteSubsystem(e.target.value)}><option value="">All subsystems</option>{subsystems.map((s) => <option key={s}>{s}</option>)}</select>
          <div className="palette-count">{palette.length} shown</div>
          <div className="palette-list">{palette.map((p, index) => <div className="palette-item" key={p.id + '-' + index} draggable onDragStart={(e) => e.dataTransfer.setData('application/block-diagram-material', p.id)} onDoubleClick={() => addPresetAt(p.id, flow.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 }))}><div className="palette-icon" style={{ color: p.metadata?.color || '#3b82f6' }}><svg viewBox={p.viewBox || '0 0 64 64'} dangerouslySetInnerHTML={{ __html: p.svg }} /></div><div><strong>{p.name}</strong><small>{p.metadata?.subsystem} · {p.metadata?.boq || p.metadata?.materialId || 'Custom material'}</small></div></div>)}</div>
        </aside>
        <main className="flow-wrap" onDrop={onDrop} onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }} onPointerDownCapture={onPaneMouseDown} onPointerUpCapture={onPaneMouseUp}>
          {(activeTool === 'connect' || activeTool === 'zone') && <div className="connect-hint">{activeTool === 'zone' ? 'Drag on empty canvas to draw a zone' : pendingConnectionNodeId ? 'Choose a destination device' : 'Click a source device, then a destination device'} <button onClick={() => { setActiveTool('select'); setPendingConnectionNodeId(null); zoneStartRef.current = null; }}>Cancel</button></div>}
          <ReactFlow
            nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
            onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect} onNodeClick={onNodeClick}
            onSelectionChange={onSelectionChange} onPaneClick={onPaneClick}
            connectionMode={ConnectionMode.Loose}
            selectionOnDrag={activeTool === 'select'} panOnDrag={activeTool === 'pan' ? [0, 1, 2] : [1, 2]} multiSelectionKeyCode="Shift" deleteKeyCode={['Backspace', 'Delete']}
            snapToGrid snapGrid={[20, 20]} fitView fitViewOptions={{ padding: 0.16 }}
            defaultEdgeOptions={{ type: 'smoothstep', pathOptions: { borderRadius: 0 } }}
          >
            {gridVisible && <Background id="fine" variant={BackgroundVariant.Lines} gap={20} color="#1d2b40" />}
            {gridVisible && <Background id="major" variant={BackgroundVariant.Lines} gap={100} color="#2b466b" />}
            <Controls position="bottom-left" />
            <MiniMap pannable zoomable position="bottom-right" nodeColor={(n) => n.type === 'zone' ? '#334155' : '#2563eb'} />
            <Panel position="top-left" className="source-banner">{activeSources.length ? 'SOURCE BASIS: ' + activeSources.map((s) => s.documentNo).join(' · ') : 'NO PROJECT SOURCE ATTACHED'}</Panel>
            <Panel position="bottom-center" className={'validation-banner ' + (validation.errors ? 'bad' : validation.warnings ? 'warn' : 'ok')}>{validation.errors} errors · {validation.warnings} warnings</Panel>
          </ReactFlow>
        </main>
        <PropertiesPanel selection={selection} nodes={nodes} edges={edges} setNodes={setNodes} setEdges={setEdges} onDeleteSelection={deleteSelected} onAddBend={addRouteBend} onStraighten={straighten} />
      </div>}
      <footer className="statusbar"><span>{nodes.filter((n) => n.type === 'telecom').length} materials · {edges.length} connections · {allMaterials.length} library items</span><a href="./Telecom_Block_Diagram_Maker_CAD_Editing_V19.html" onClick={openLegacyEditor}>Legacy CAD editor / PDF-SVG-DXF</a></footer>
      <SourceDialog open={sourcesOpen} meta={meta} setMeta={setMeta} onClose={() => setSourcesOpen(false)} />
      {setupOpen && <SetupDialog meta={meta} setMeta={setMeta} onClose={() => setSetupOpen(false)} />}
      {materialDialogOpen && <MaterialDialog onClose={() => setMaterialDialogOpen(false)} onSave={saveMaterial} />}
      <input ref={symbolInputRef} hidden type="file" accept=".svg,image/svg+xml" onChange={(e) => { if (e.target.files?.[0]) importSymbolFile(e.target.files[0]); e.target.value = ''; }} />
    </div>
  );
}
