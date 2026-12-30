import { memo } from 'react';
import { Handle, Position } from '@xyflow/react';

/** Compact tee / branch dot for schematic taps. Four loose handles, one per side. */
function JunctionNode({ data, selected }) {
  const color = data?.color || '#e2e8f0';
  return (
    <div className={`junction-node ${selected ? 'selected' : ''}`} style={{ background: color }} title={data?.label || 'Junction'}>
      <Handle id="n" type="source" position={Position.Top} className="junction-handle" />
      <Handle id="e" type="source" position={Position.Right} className="junction-handle" />
      <Handle id="s" type="source" position={Position.Bottom} className="junction-handle" />
      <Handle id="w" type="source" position={Position.Left} className="junction-handle" />
    </div>
  );
}

export default memo(JunctionNode);
