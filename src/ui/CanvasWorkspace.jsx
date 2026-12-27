import {
  useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState,
} from 'react';
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ConnectionMode,
  MarkerType,
  applyNodeChanges,
  applyEdgeChanges,
  useReactFlow,
} from '@xyflow/react';
import {
  paperOf, projectSheetToFlow, placeNewElement, placeExistingElement, createConnection, addZone, addNote,
  unplaceElements, unplaceZones, deleteElements, deleteZones, deleteConnections, snap,
} from '../core/projection.js';
import { getDefaultPortsForElement, checkPortCompatibility } from '../core/ports.js';
import { computeLineJumpers } from '../core/routing.js';
import { nodeTypes, CanvasActionsContext } from './nodes/index.js';
import { edgeTypes, EdgeRoutingContext } from './edges/index.js';
import { EXPLORER_ELEMENT_MIME } from './DesignExplorer.jsx';
import TitleBlockOverlay from './TitleBlockOverlay.jsx';

const DROP_MIME = 'application/block-diagram-material';
const SNAP_GRID = [20, 20];
const EMPTY = [];
const DEFAULT_EDGE_OPTIONS = { type: 'schematic', markerEnd: { type: MarkerType.ArrowClosed } };

/** Subsystem visibility / lock applied on top of the pure projection (hidden nodes take their cables with them). */
function applyLayerState(projected, project, hidden, locked) {
  const elements = new Map(project.db.elements.map((e) => [e.id, e]));
  const connections = new Map(project.db.connections.map((c) => [c.id, c]));
  const subsystemOf = (node) => elements.get(node.type === 'opc' ? node.data.localElementId : node.id)?.subsystem || '';
  const layered = (node) => node.type === 'telecom' || node.type === 'opc';
  const hiddenIds = new Set();
  const lockedIds = new Set();
  const nodes = projected.nodes.map((node) => {
    if (!layered(node)) return node;
    const isHidden = hidden.has(subsystemOf(node));
    const isLocked = locked.has(subsystemOf(node));
    if (isHidden) hiddenIds.add(node.id);
    if (isLocked) lockedIds.add(node.id);
    if (!isHidden && !isLocked) return node;
    return {
      ...node,
      ...(isHidden ? { hidden: true } : {}),
      ...(isLocked ? {
        draggable: false, connectable: false, deletable: false, className: 'node-locked',
      } : {}),
    };
  });
  const edges = projected.edges.map((edge) => {
    const c = connections.get(edge.data?.connectionId);
    const isHidden = hiddenIds.has(edge.source) || hiddenIds.has(edge.target);
    return {
      ...edge,
      ...(isHidden ? { hidden: true } : {}),
      data: {
        ...edge.data,
        tag: c?.tag ?? '',
        panelCircuit: c?.panelCircuit ?? '',
        mtoLink: c?.mtoLink ?? null,
        locked: lockedIds.has(edge.source) || lockedIds.has(edge.target),
      },
    };
  });
  return { nodes, edges };
}

const typeToKind = { telecom: 'element', zone: 'zone', note: 'note', opc: 'opc', junction: 'junction' };

/** Keep selection + measured size across re-projections so editing never drops what the user is working on. */
const carryOver = (prev, next) => {
  const old = new Map(prev.map((n) => [n.id, n]));
  return next.map((n) => {
    const o = old.get(n.id);
    if (!o) return n;
    return { ...n, selected: o.selected, ...(o.measured ? { measured: o.measured } : {}) };
  });
};

/**
 * React Flow canvas for ONE sheet. Everything drawn is projected from the db (projectSheetToFlow);
 * every edit goes back through `onTransaction(mutator)` (applyTransaction in the owner).
 */
export default function CanvasWorkspace({
  ref,
  project,
  sheetId,
  catalogById,
  sourceRefs = EMPTY,
  primarySourceRef = '',
  activeTool = 'select',
  onToolChange,
  gridVisible = true,
  onTransaction,
  onNotify,
  onSelect,
  onJumpToSheet,
  focusRequest = null,
  hiddenSubsystems = EMPTY,
  lockedSubsystems = EMPTY,
  routeEdit = false,
  children,
}) {
  const flow = useReactFlow();
  const wrapRef = useRef(null);
  const projected = useMemo(() => projectSheetToFlow(project, sheetId, catalogById), [project, sheetId, catalogById]);
  const hiddenSet = useMemo(() => new Set(hiddenSubsystems), [hiddenSubsystems]);
  const lockedSet = useMemo(() => new Set(lockedSubsystems), [lockedSubsystems]);
  const view = useMemo(() => applyLayerState(projected, project, hiddenSet, lockedSet), [projected, project, hiddenSet, lockedSet]);
  const [nodes, setNodes] = useState(view.nodes);
  const [edges, setEdges] = useState(view.edges);
  const [pendingFrom, setPendingFrom] = useState(null);
  const latest = useRef({});
  latest.current = {
    project, sheetId, projected, activeTool, primarySourceRef, onTransaction, onNotify, onToolChange, pendingFrom, lockedSet,
  };
  const zoneStart = useRef(null);
  const handledFocus = useRef(null);
  const fitted = useRef(null);

  useEffect(() => {
    setNodes((prev) => carryOver(prev, view.nodes));
    setEdges((prev) => carryOver(prev, view.edges));
  }, [view]);

  // ---- line jumpers: edges publish their polylines, the canvas finds crossings (rAF-batched) -----------------
  const registry = useRef(new Map());
  const [routeTick, setRouteTick] = useState(0);
  const frame = useRef(0);
  const scheduleRoutes = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => { frame.current = 0; setRouteTick((t) => t + 1); });
  }, []);
  useEffect(() => () => { if (frame.current) cancelAnimationFrame(frame.current); }, []);
  const registerRoute = useCallback((id, entry) => {
    const prev = registry.current.get(id);
    if (prev && prev.sig === entry.sig && prev.source === entry.source && prev.target === entry.target) return;
    registry.current.set(id, entry);
    scheduleRoutes();
  }, [scheduleRoutes]);
  const unregisterRoute = useCallback((id) => { if (registry.current.delete(id)) scheduleRoutes(); }, [scheduleRoutes]);
  const lastJumpers = useRef(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const jumperResult = useMemo(() => {
    const result = computeLineJumpers([...registry.current.values()]);
    const sig = [...result.jumpers.entries()].map(([k, hops]) => `${k}:${hops.map((h) => `${h.x},${h.y}`).join('|')}`).sort().join(';');
    if (lastJumpers.current?.sig === sig && lastJumpers.current.throttled === result.throttled) return lastJumpers.current.result; // keep identity: no edge re-render
    lastJumpers.current = { sig, throttled: result.throttled, result };
    return result;
  }, [routeTick]);
  const routing = useMemo(() => ({
    jumpers: jumperResult.jumpers, register: registerRoute, unregister: unregisterRoute, routeEdit,
  }), [jumperResult, registerRoute, unregisterRoute, routeEdit]);

  const paper = paperOf(projected.sheet.paperSize);
  const fitSheet = useCallback((duration = 250) => {
    flow.fitBounds({
      x: 0, y: 0, width: paper.w, height: paper.h,
    }, { padding: 0.03, duration });
  }, [flow, paper.w, paper.h]);

  // Fit the sheet when it first appears; a pending "jump" focuses the target element instead.
  useEffect(() => {
    const timer = setTimeout(() => {
      if (focusRequest && focusRequest.sheetId === sheetId && handledFocus.current !== focusRequest.nonce) {
        handledFocus.current = focusRequest.nonce;
        fitted.current = sheetId;
        const conn = focusRequest.connectionId ? latest.current.project.db.connections.find((c) => c.id === focusRequest.connectionId) : null;
        if (conn) { // select the cable itself and frame both of its ends
          setNodes((prev) => prev.map((n) => (n.selected ? { ...n, selected: false } : n)));
          setEdges((prev) => prev.map((e) => ({ ...e, selected: e.id === conn.id })));
          flow.fitView({
            nodes: [{ id: conn.fromElementId }, { id: conn.toElementId }], padding: 0.6, maxZoom: 1.1, duration: 400,
          });
        } else {
          setEdges((prev) => prev.map((e) => (e.selected ? { ...e, selected: false } : e)));
          setNodes((prev) => prev.map((n) => ({ ...n, selected: n.id === focusRequest.elementId })));
          flow.fitView({
            nodes: [{ id: focusRequest.elementId }], padding: 1.2, maxZoom: 1.1, duration: 400,
          });
        }
      } else if (fitted.current !== sheetId) {
        fitted.current = sheetId;
        fitSheet(0);
      }
    }, 90);
    return () => clearTimeout(timer);
  }, [sheetId, focusRequest, flow, fitSheet]);

  // ---- commits -----------------------------------------------------------
  const commit = useCallback((mutator) => latest.current.onTransaction?.(mutator), []);
  const notify = useCallback((message, level = 'warn') => latest.current.onNotify?.(message, level), []);
  const isLockedElement = useCallback((id) => {
    const el = latest.current.project.db.elements.find((e) => e.id === id);
    return !!el && latest.current.lockedSet.has(el.subsystem || '');
  }, []);

  const centerPosition = useCallback(() => {
    const box = wrapRef.current?.getBoundingClientRect();
    return flow.screenToFlowPosition({ x: (box?.left ?? 0) + (box?.width ?? 800) / 2, y: (box?.top ?? 0) + (box?.height ?? 500) / 2 });
  }, [flow]);

  const placeEntry = useCallback((entry, position) => {
    if (!entry) return;
    const at = position || centerPosition();
    const { primarySourceRef: sourceRef, sheetId: sid } = latest.current;
    commit((d) => { placeNewElement(d, sid, entry, at.x, at.y, { sourceRef }); });
  }, [centerPosition, commit]);

  const connect = useCallback((link) => {
    const { project: p, primarySourceRef: sourceRef } = latest.current;
    const byId = new Map(p.db.elements.map((e) => [e.id, e]));
    const a = byId.get(link.source);
    const b = byId.get(link.target);
    if (!a || !b) { notify('Cables can only join two devices.'); return; }
    if (a.id === b.id) return;
    if (latest.current.lockedSet.has(a.subsystem || '') || latest.current.lockedSet.has(b.subsystem || '')) { notify('That subsystem is locked: unlock it in the Layers bar to add cables.'); return; }
    let [from, to, fromPort, toPort] = [a, b, link.sourceHandle || null, link.targetHandle || null];
    const portOf = (el, id) => getDefaultPortsForElement(el).find((x) => x.id === id);
    const sp = portOf(a, fromPort);
    const tp = portOf(b, toPort);
    if (sp && tp) {
      const verdict = checkPortCompatibility(sp, tp);
      if (!verdict.compatible) {
        if (!verdict.reversible) { notify(verdict.reason); return; }
        [from, to, fromPort, toPort] = [b, a, toPort, fromPort];
        notify('Direction reversed so the output drives the input.', 'info');
      }
    }
    commit((d) => { createConnection(d, { fromElementId: from.id, toElementId: to.id, fromPortId: fromPort, toPortId: toPort, sourceRef }); });
  }, [commit, notify]);

  const commitDragged = useCallback((dragged) => {
    const { projected: pr, sheetId: sid } = latest.current;
    const before = new Map(pr.nodes.map((n) => [n.id, n.position]));
    const moved = dragged.filter((n) => {
      const was = before.get(n.id);
      return was && (was.x !== n.position.x || was.y !== n.position.y) && !(n.type === 'telecom' && isLockedElement(n.id));
    });
    if (!moved.length) return;
    commit((d) => {
      const sheet = d.sheets.find((s) => s.id === sid);
      for (const n of moved) {
        const { x, y } = n.position;
        if (n.type === 'telecom' && sheet.elementLayouts[n.id]) Object.assign(sheet.elementLayouts[n.id], { x, y });
        else if (n.type === 'zone' && sheet.zoneLayouts[n.id]) Object.assign(sheet.zoneLayouts[n.id], { x, y });
        else if (n.type === 'note') { const note = sheet.notes.find((t) => t.id === n.id); if (note) Object.assign(note, { x, y }); }
        else if (n.type === 'opc') sheet.opcLayouts[n.id] = { ...(sheet.opcLayouts[n.id] || {}), x, y };
      }
    });
  }, [commit, isLockedElement]);

  const actions = useMemo(() => ({
    onJumpToSheet: (remoteSheetId, remoteElementId) => onJumpToSheet?.(remoteSheetId, remoteElementId),
    onResizeEnd: (id, type, box) => {
      const sid = latest.current.sheetId;
      if (type === 'telecom' && isLockedElement(id)) return;
      commit((d) => {
        const sheet = d.sheets.find((s) => s.id === sid);
        if (type === 'telecom' && sheet.elementLayouts[id]) Object.assign(sheet.elementLayouts[id], { x: box.x, y: box.y, width: Math.round(box.width), height: Math.round(box.height) });
        if (type === 'zone' && sheet.zoneLayouts[id]) Object.assign(sheet.zoneLayouts[id], { x: box.x, y: box.y, w: Math.round(box.width), h: Math.round(box.height) });
      });
    },
    onCommitWaypoints: (connectionId, vertices) => {
      const sid = latest.current.sheetId;
      commit((d) => { d.sheets.find((s) => s.id === sid).edgeWaypoints[connectionId] = vertices; });
    },
  }), [commit, onJumpToSheet]);

  // ---- interaction ---------------------------------------------------------
  const onNodeClick = useCallback((_, node) => {
    if (latest.current.activeTool !== 'connect') return;
    if (node.type !== 'telecom') { notify('Choose a device (not a connector or note).'); return; }
    const from = latest.current.pendingFrom;
    if (!from) { setPendingFrom(node.id); return; }
    if (from !== node.id) connect({ source: from, target: node.id });
    setPendingFrom(null);
  }, [connect, notify]);

  const onSelectionChange = useCallback(({ nodes: selectedNodes, edges: selectedEdges }) => {
    const n = selectedNodes[0];
    const e = selectedEdges[0];
    if (n) onSelect?.({ kind: typeToKind[n.type] || 'element', id: n.id, count: selectedNodes.length + selectedEdges.length });
    else if (e) onSelect?.({ kind: e.data?.opc ? 'opc' : 'connection', id: e.data?.opc ? e.id.replace(/^EDGE:/, '') : e.id, count: selectedEdges.length });
    else onSelect?.(null);
  }, [onSelect]);

  const isValidConnection = useCallback((c) => {
    if (!c.source || !c.target || c.source === c.target) return false;
    const ids = new Set(latest.current.project.db.elements.map((e) => e.id));
    return ids.has(c.source) && ids.has(c.target);
  }, []);

  const onDrop = useCallback((event) => {
    event.preventDefault();
    // An unplaced element dragged from the Design Explorer: place the EXISTING db record (no duplicate).
    const elementId = event.dataTransfer.getData(EXPLORER_ELEMENT_MIME);
    if (elementId) {
      const { project: p, sheetId: sid } = latest.current;
      const sheet = p.sheets.find((s) => s.id === sid);
      if (!p.db.elements.some((e) => e.id === elementId)) { notify('That device no longer exists in the project.'); return; }
      if (Object.hasOwn(sheet.elementLayouts, elementId)) { notify('That device is already placed on this sheet.', 'info'); return; }
      const at = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
      commit((d) => { placeExistingElement(d, sid, elementId, at.x, at.y); });
      return;
    }
    const id =event.dataTransfer.getData(DROP_MIME) || event.dataTransfer.getData('application/block-diagram-preset');
    if (!id) return;
    const entry = catalogById.get(id);
    if (!entry) { notify(`Unknown material "${id}".`); return; }
    placeEntry(entry, flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
  }, [catalogById, flow, notify, placeEntry, commit]);

  const onPointerDownCapture = useCallback((event) => {
    if (latest.current.activeTool !== 'zone' || event.button !== 0) return;
    if (event.target.closest('.react-flow__node, .react-flow__controls, .react-flow__panel, .react-flow__minimap, .connect-hint')) return;
    zoneStart.current = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const finish = (e) => {
      const start = zoneStart.current;
      zoneStart.current = null;
      if (!start || latest.current.activeTool !== 'zone') return;
      const end = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const sid = latest.current.sheetId;
      commit((d) => {
        addZone(d, sid, {
          x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), w: Math.abs(end.x - start.x), h: Math.abs(end.y - start.y),
        });
      });
      latest.current.onToolChange?.('select');
    };
    window.addEventListener('pointerup', finish, { once: true });
  }, [commit, flow]);

  // Delete removes the placement from this sheet (the db record stays, "unplaced");
  // Shift+Delete removes the record from the project. Connections are db records, so deleting one deletes it.
  const deleteSelection = useCallback((hard) => {
    const selNodes = flow.getNodes().filter((n) => n.selected && !n.hidden);
    const selEdges = flow.getEdges().filter((e) => e.selected && !e.hidden && !e.data?.opc && !e.data?.locked);
    const elementIds = selNodes.filter((n) => n.type === 'telecom' && !isLockedElement(n.id)).map((n) => n.id);
    const zoneIds = selNodes.filter((n) => n.type === 'zone').map((n) => n.id);
    const noteIds = new Set(selNodes.filter((n) => n.type === 'note').map((n) => n.id));
    const connectionIds = selEdges.map((e) => e.id);
    if (!elementIds.length && !zoneIds.length && !noteIds.size && !connectionIds.length) return false;
    const sid = latest.current.sheetId;
    commit((d) => {
      if (hard) { deleteElements(d, elementIds); deleteZones(d, zoneIds); } else { unplaceElements(d, sid, elementIds); unplaceZones(d, sid, zoneIds); }
      if (noteIds.size) { const sheet = d.sheets.find((s) => s.id === sid); sheet.notes = sheet.notes.filter((n) => !noteIds.has(n.id)); }
      deleteConnections(d, connectionIds.filter((id) => d.db.connections.some((c) => c.id === id)));
    });
    return true;
  }, [commit, flow, isLockedElement]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') { setPendingFrom(null); zoneStart.current = null; latest.current.onToolChange?.('select'); return; }
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      const target = event.target;
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]')) return;
      const active = document.activeElement;
      if (active && active !== document.body && !wrapRef.current?.contains(active)) return;
      if (deleteSelection(event.shiftKey)) event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [deleteSelection]);

  useImperativeHandle(ref, () => ({
    zoomIn: () => flow.zoomIn({ duration: 150 }),
    zoomOut: () => flow.zoomOut({ duration: 150 }),
    fit: () => fitSheet(250),
    deleteSelection: (hard = false) => deleteSelection(hard),
    placeEntry: (entry) => placeEntry(entry),
    placeExisting: (elementId) => {
      const at = centerPosition();
      const sid = latest.current.sheetId;
      commit((d) => { placeExistingElement(d, sid, elementId, at.x, at.y); });
    },
    addNote: (kind) => {
      const at = centerPosition();
      const sid = latest.current.sheetId;
      commit((d) => { addNote(d, sid, kind, at.x, at.y); });
    },
    /** Turn the current automatic route into editable bends (one Undo step). Returns false when the cable is not drawn here. */
    seedRoute: (connectionId) => {
      const route = registry.current.get(connectionId)?.points;
      if (!route || route.length < 2) return false;
      const bends = route.slice(1, -1).map(({ x, y }) => ({ x, y }));
      if (!bends.length) { // a dead-straight cable: one bend mid-way gives the user something to drag
        const [a, b] = [route[0], route[route.length - 1]];
        bends.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      }
      const sid = latest.current.sheetId;
      commit((d) => { d.sheets.find((s) => s.id === sid).edgeWaypoints[connectionId] = bends; });
      return true;
    },
  }), [flow, fitSheet, deleteSelection, placeEntry, centerPosition, commit]);

  const cancelTool = () => { onToolChange?.('select'); setPendingFrom(null); zoneStart.current = null; };

  return (
    <CanvasActionsContext.Provider value={actions}>
      <EdgeRoutingContext.Provider value={routing}>
      <div
        ref={wrapRef}
        className="flow-canvas"
        onDrop={onDrop}
        onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }}
        onPointerDownCapture={onPointerDownCapture}
      >
        {jumperResult.throttled && <div className="route-note">Line jumpers paused: more than 300 cables on this sheet.</div>}
        {(activeTool === 'connect' || activeTool === 'zone') && (
          <div className="connect-hint">
            {activeTool === 'zone' ? 'Drag on the sheet to draw a zone' : pendingFrom ? 'Choose a destination device' : 'Click a source device, then a destination device'}
            <button type="button" onClick={cancelTool}>Cancel</button>
          </div>
        )}
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={(changes) => setNodes((prev) => applyNodeChanges(changes, prev))}
          onEdgesChange={(changes) => setEdges((prev) => applyEdgeChanges(changes, prev))}
          onConnect={connect}
          isValidConnection={isValidConnection}
          onNodeClick={onNodeClick}
          onNodeDragStop={(_, __, dragged) => commitDragged(dragged)}
          onSelectionDragStop={(_, dragged) => commitDragged(dragged)}
          onSelectionChange={onSelectionChange}
          onPaneClick={() => setPendingFrom(null)}
          connectionMode={ConnectionMode.Loose}
          selectionOnDrag={activeTool === 'select'}
          panOnDrag={activeTool === 'pan' ? [0, 1, 2] : [1, 2]}
          multiSelectionKeyCode="Shift"
          deleteKeyCode={null}
          snapToGrid
          snapGrid={SNAP_GRID}
          minZoom={0.05}
          maxZoom={4}
          defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
        >
          <TitleBlockOverlay
            sheet={projected.sheet}
            meta={project.db.meta}
            sheetIndex={project.sheets.findIndex((s) => s.id === sheetId)}
            sheetCount={project.sheets.length}
            sourceRefs={sourceRefs}
          />
          {gridVisible && <Background id="fine" variant={BackgroundVariant.Lines} gap={20} color="#16243a" />}
          {gridVisible && <Background id="major" variant={BackgroundVariant.Lines} gap={100} color="#223a5c" />}
          <Controls position="bottom-left" />
          <MiniMap
            pannable
            zoomable
            position="bottom-right"
            nodeColor={(n) => ({ zone: '#334155', opc: '#f59e0b', note: '#64748b' }[n.type] || '#2563eb')}
          />
          {children}
        </ReactFlow>
      </div>
      </EdgeRoutingContext.Provider>
    </CanvasActionsContext.Provider>
  );
}
