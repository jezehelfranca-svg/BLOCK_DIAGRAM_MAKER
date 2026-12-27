import { memo, useContext } from 'react';
import { NodeResizer } from '@xyflow/react';
import { CanvasActionsContext } from './CanvasContext.js';

const DASH = { solid: 'solid', dashed: 'dashed', dotted: 'dotted', dashdot: 'dashed' };

/** Resizable WBS / zone container. */
function ZoneNode({ id, data, selected }) {
  const { onResizeEnd } = useContext(CanvasActionsContext);
  return (
    <div
      className={`zone-node ${selected ? 'selected' : ''}`}
      style={{
        borderStyle: DASH[data.lineStyle] || 'dashed', borderWidth: data.lineWidth || 2, borderColor: selected ? undefined : data.lineColor, background: data.fillColor || undefined,
      }}
    >
      <NodeResizer isVisible={selected} minWidth={240} minHeight={160} onResizeEnd={(_, params) => onResizeEnd(id, 'zone', params)} />
      <div className="zone-head">
        {data.wbsCode ? <span className="wbs-badge">{data.wbsCode}</span> : null}
        <strong>{data.label || 'ZONE'}</strong>
      </div>
      {data.description && data.description !== data.label ? <span>{data.description}</span> : null}
    </div>
  );
}

export default memo(ZoneNode);
