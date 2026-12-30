import {
  memo, useContext, useLayoutEffect, useMemo, useState,
} from 'react';
import { BaseEdge, EdgeLabelRenderer, useReactFlow } from '@xyflow/react';
import {
  buildOrthogonalWaypoints, orthogonalizePolyline, axisOfPosition, polylineMidpoint, polylineToSvgPathWithJumpers,
} from '../../core/routing.js';
import { snap } from '../../core/projection.js';
import { CanvasActionsContext } from '../nodes/CanvasContext.js';
import { EdgeRoutingContext } from './EdgeRoutingContext.js';
import { formatLengthM } from './format.js';

const DASH = { dashed: '8 5', dotted: '2 5', dashdot: '12 4 2 4' };
const EMPTY = [];

/**
 * Schematic cable: pure orthogonal route (auto, or the user's bends from `sheet.edgeWaypoints`), semicircular hops
 * over wires it crosses, a directional arrowhead and an inline Cable Tag + spec/length callout. Bends are dragged
 * with the yellow grips; a drop commits ONE transaction (one Undo step).
 */
function SchematicEdge({
  id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data = {}, selected, markerEnd, style, label,
}) {
  const flow = useReactFlow();
  const { onCommitWaypoints } = useContext(CanvasActionsContext);
  const {
    jumpers, register, unregister, routeEdit,
  } = useContext(EdgeRoutingContext);
  const [preview, setPreview] = useState(null);
  const vertices = preview || (Array.isArray(data.vertices) ? data.vertices : EMPTY);

  const points = useMemo(() => {
    const from = { x: sourceX, y: sourceY };
    const to = { x: targetX, y: targetY };
    return vertices.length
      ? orthogonalizePolyline([from, ...vertices, to], axisOfPosition(sourcePosition))
      : buildOrthogonalWaypoints(from, to, sourcePosition, targetPosition);
  }, [sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, vertices]);

  // Publish the polyline so the canvas can work out crossings; the canvas ignores unchanged signatures.
  const sig = useMemo(() => points.map((p) => `${p.x},${p.y}`).join(' '), [points]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { register(id, { id, points, source, target, sig }); }, [register, id, source, target, sig]);
  useLayoutEffect(() => () => unregister(id), [unregister, id]);

  const path = polylineToSvgPathWithJumpers(points, jumpers.get(id));
  const dash = DASH[data.lineStyle];
  const edgeStyle = {
    ...style,
    stroke: data.lineColor || style?.stroke || '#2563eb',
    strokeWidth: data.lineWidth || style?.strokeWidth || 2.5,
    ...(dash || data.opc ? { strokeDasharray: dash || '6 4' } : {}),
  };

  const mid = polylineMidpoint(points);
  const tag = data.tag || (typeof label === 'string' ? label : '');
  const spec = data.cableType || data.medium || '';
  const length = formatLengthM(data.mtoLink?.physicalLengthM);
  const showCallout = !data.opc && (tag || spec || length);
  const showGrips = !data.opc && !data.locked && (selected || routeEdit) && vertices.length > 0;

  const moveBend = (index, event) => {
    event.preventDefault();
    event.stopPropagation();
    let next = vertices;
    let moved = false;
    const onMove = (e) => {
      const position = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      next = next.map((p, i) => (i === index ? { x: snap(position.x), y: snap(position.y) } : p));
      moved = true;
      setPreview(next);
    };
    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      setPreview(null);
      if (moved) onCommitWaypoints(data.connectionId, next);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} style={edgeStyle} className={selected ? 'schematic-edge selected' : 'schematic-edge'} />
      {(showCallout || showGrips) && (
        <EdgeLabelRenderer>
          {showCallout && (
            <div className="edge-callout nodrag nopan" style={{ transform: `translate(-50%, -50%) translate(${mid.x}px, ${mid.y}px)` }}>
              {tag && <strong className="edge-callout-tag">{tag}</strong>}
              {(spec || length) && <span className="edge-callout-spec">{[spec, length].filter(Boolean).join(' · ')}</span>}
            </div>
          )}
          {showGrips && vertices.map((p, i) => (
            <button
              type="button"
              // eslint-disable-next-line react/no-array-index-key
              key={i}
              className="route-grip nodrag nopan"
              title="Drag to reroute the cable · double-click to remove the bend"
              style={{ transform: `translate(-50%, -50%) translate(${p.x}px, ${p.y}px)` }}
              onPointerDown={(e) => moveBend(i, e)}
              onDoubleClick={(e) => { e.stopPropagation(); onCommitWaypoints(data.connectionId, vertices.filter((_, k) => k !== i)); }}
              onClick={(e) => e.stopPropagation()}
            />
          ))}
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export default memo(SchematicEdge);
