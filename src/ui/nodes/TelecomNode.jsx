import { memo, useContext, useMemo } from 'react';
import { Handle, NodeResizer, Position } from '@xyflow/react';
import { CanvasActionsContext } from './CanvasContext.js';
import { safeSymbol } from './safeSvg.js';
import { resolveElementStatus } from '../../core/status.js';
import { isLineOnly } from '../../core/lineOnly.js';

// The 8 loose engineering handles (any-to-any with ConnectionMode.Loose).
export const LOOSE_HANDLES = [
  ['n', Position.Top, { left: '50%' }], ['ne', Position.Top, { left: '88%' }],
  ['e', Position.Right, { top: '50%' }], ['se', Position.Right, { top: '84%' }],
  ['s', Position.Bottom, { left: '50%' }], ['sw', Position.Bottom, { left: '12%' }],
  ['w', Position.Left, { top: '50%' }], ['nw', Position.Left, { top: '16%' }],
];

export const FAMILY_COLORS = {
  FOC: '#f59e0b', ETH: '#38bdf8', POE: '#22d3ee', 'PAGA-A': '#22c55e', 'PAGA-B': '#14b8a6', PWR: '#ef4444', SERIAL: '#a78bfa', 'DRY-CONTACT': '#f472b6', RF: '#fb923c', GENERIC: '#94a3b8',
};

const spread = (index, count) => (count === 1 ? 34 : 18 + ((index + 0.5) * 64) / count);

/** Typed ports: inputs on the left, outputs on the right, bidirectional on the bottom edge. */
function portLayout(ports) {
  const groups = { in: [], out: [], bidir: [] };
  for (const p of ports) groups[p.direction in groups ? p.direction : 'bidir'].push(p);
  const place = (list, position, axis) => list.map((port, i) => ({ port, position, style: { [axis]: `${spread(i, list.length)}%` } }));
  return [...place(groups.in, Position.Left, 'top'), ...place(groups.out, Position.Right, 'top'), ...place(groups.bidir, Position.Bottom, 'left')];
}

function TelecomNode({ id, data, selected }) {
  const { onResizeEnd } = useContext(CanvasActionsContext);
  const symbol = useMemo(() => safeSymbol(data.symbol?.svg, data.symbol?.viewBox), [data.symbol?.svg, data.symbol?.viewBox]);
  const color = data.symbol?.color || data.metadata?.color || '#3b82f6';
  const ports = useMemo(() => portLayout(data.ports || []), [data.ports]);
  const quantity = Number(data.quantity ?? 1);
  const design = useMemo(() => resolveElementStatus({ status: data.status, metadata: data.metadata }), [data.status, data.metadata]);
  const tint = design && !selected ? { background: design.fill, borderColor: design.stroke } : undefined;
  if (isLineOnly({ metadata: data.metadata })) {
    return (
      <div className={`telecom-node line-only ${selected ? 'selected' : ''}`}>
        {LOOSE_HANDLES.map(([handleId, position, style]) => (
          <Handle key={handleId} id={handleId} type="source" position={position} style={style} className="engineering-handle" />
        ))}
        <div className="node-desc">{data.description || data.tag || ''}</div>
      </div>
    );
  }
  return (
    <div className={`telecom-node ${selected ? 'selected' : ''}`} style={tint} data-status={design?.key}>
      <NodeResizer isVisible={selected} minWidth={130} minHeight={82} onResizeEnd={(_, params) => onResizeEnd(id, 'telecom', params)} />
      {LOOSE_HANDLES.map(([handleId, position, style]) => (
        <Handle key={handleId} id={handleId} type="source" position={position} style={style} className="engineering-handle" />
      ))}
      {ports.map(({ port, position, style }) => (
        <Handle
          key={port.id}
          id={port.id}
          type="source"
          position={position}
          className="port-handle"
          style={{ ...style, background: FAMILY_COLORS[port.family] || FAMILY_COLORS.GENERIC }}
          title={`${port.label} · ${port.family} · ${port.direction} · x${port.capacity}`}
        />
      ))}
      <div className="node-head">
        <span className="node-system">{data.subsystem || data.deviceType || 'TELECOM'}</span>
        <span className="node-badges">
          {design && <span className="status-chip" style={{ color: design.ink }} title="Design status">{design.label}</span>}
          {data.mtoLink && <span className="mto-badge" title="Linked to an MTO takeoff">MTO</span>}
          {quantity > 1 && <span className="qty-badge">x{quantity}</span>}
        </span>
      </div>
      <div className="node-symbol" style={{ color }}>
        {symbol ? <svg viewBox={symbol.viewBox} dangerouslySetInnerHTML={{ __html: symbol.svg }} /> : <div className="generic-symbol">SW</div>}
      </div>
      <div className="node-tag">{data.tag || 'UNTAGGED'}</div>
      <div className="node-desc">{data.description || ''}</div>
    </div>
  );
}

export default memo(TelecomNode);
