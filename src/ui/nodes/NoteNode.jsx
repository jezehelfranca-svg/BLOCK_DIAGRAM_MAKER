import { memo } from 'react';

const KIND_LABEL = { text: 'NOTE', loop: 'LOOP', quantity: 'QTY' };

/** Text / Loop / Quantity annotation. */
function NoteNode({ data, selected }) {
  return (
    <div
      className={`note-node note-${data.kind || 'text'} ${selected ? 'selected' : ''}`}
      style={{ color: data.color || '#fde68a', fontSize: data.fontSize || 11, fontWeight: data.fontWeight || 700 }}
      title={KIND_LABEL[data.kind] || 'NOTE'}
    >
      {data.text}
    </div>
  );
}

export default memo(NoteNode);
