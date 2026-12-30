import { memo, useContext } from 'react';
import { Handle, Position } from '@xyflow/react';
import { CanvasActionsContext } from './CanvasContext.js';

const W = 220;
const H = 56;
const POINT = 16;

// Chevron / pentagon pointing in the direction of signal flow (always rightwards on the canvas).
const OUTLINE = `0,0 ${W - POINT},0 ${W},${H / 2} ${W - POINT},${H} 0,${H}`;

/**
 * Derived Off-Page Connector. It is a view of a db connection, never a stored record:
 *   OUT -> `→ SH-02 [C4]`, IN -> `← SH-01 [B2]`, with a Jump button to the remote element.
 */
function OpcNode({ data, selected }) {
  const { onJumpToSheet } = useContext(CanvasActionsContext);
  const jump = (event) => {
    event.stopPropagation();
    (data.onJumpToSheet || onJumpToSheet)(data.remoteSheetId, data.remoteElementId);
  };
  const isOut = data.direction === 'OUT';
  return (
    <div className={`opc-node ${isOut ? 'opc-out' : 'opc-in'} ${selected ? 'selected' : ''}`} style={{ width: W, height: H }} title={`${data.connectionTag} · ${data.remoteElementTag}`}>
      {isOut
        ? <Handle id="in" type="target" position={Position.Left} className="engineering-handle" />
        : <Handle id="out" type="source" position={Position.Right} className="engineering-handle" />}
      <svg className="opc-shape" width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
        <polygon points={OUTLINE} />
      </svg>
      <div className="opc-body">
        <div className="opc-line1"><span className="opc-dir">{data.direction}</span><strong>{data.connectionTag || data.connectionId}</strong></div>
        <div className="opc-line2">{data.service || data.medium || ''}</div>
        <div className="opc-line3">{data.remoteRef}</div>
      </div>
      <button type="button" className="opc-jump nodrag nopan" onClick={jump} title={`Jump to ${data.remoteElementTag} on ${data.remoteSheetNo}`}>Jump</button>
    </div>
  );
}

export default memo(OpcNode);
