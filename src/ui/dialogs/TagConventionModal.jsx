import { useMemo, useState } from 'react';
import {
  DEFAULT_TAG_CONVENTION, SEGMENT_TYPES, TAG_KINDS, previewRenumber,
} from '../../core/tags.js';
import { ModalShell, ErrorLine } from './ModalShell.jsx';

const pretty = (value) => JSON.stringify(value, null, 2);

/** Returns '' when acceptable, otherwise a human-readable reason. */
function validateConvention(conv) {
  if (!conv || typeof conv !== 'object' || Array.isArray(conv)) return 'The convention must be a JSON object.';
  if (conv.version !== undefined && conv.version !== 2) return `Unsupported tag convention version ${JSON.stringify(conv.version)}; expected 2.`;
  for (const kind of TAG_KINDS) {
    const schema = conv.schemas?.[kind];
    if (schema === undefined) continue;
    if (!schema || !Array.isArray(schema.segments)) return `schemas.${kind}.segments must be an array.`;
    for (const [i, seg] of schema.segments.entries()) {
      if (!seg || !SEGMENT_TYPES.includes(seg.type)) return `schemas.${kind}.segments[${i}].type must be one of: ${SEGMENT_TYPES.join(', ')}.`;
      if (seg.ifEmpty !== undefined && !['omit', 'block', 'placeholder'].includes(seg.ifEmpty)) return `schemas.${kind}.segments[${i}].ifEmpty must be omit, block or placeholder.`;
    }
  }
  return '';
}

/**
 * View / edit the v2 tag convention and preview a renumber. Nothing is written until the user chooses:
 * `onSave(convention)` stores it in db.tagConvention; `onApplyRenumber(changes)` rewrites element / cable tags.
 */
export default function TagConventionModal({
  project, onSave, onApplyRenumber, onClose,
}) {
  const stored = project.db.tagConvention;
  const [textValue, setTextValue] = useState(pretty(stored || DEFAULT_TAG_CONVENTION));
  const [preview, setPreview] = useState(null);

  const parsed = useMemo(() => {
    try {
      const conv = JSON.parse(textValue);
      return { conv, error: validateConvention(conv) };
    } catch (e) { return { conv: null, error: `Invalid JSON: ${e.message}` }; }
  }, [textValue]);

  const runPreview = () => {
    if (parsed.error) return;
    try { setPreview(previewRenumber(project, parsed.conv)); } catch (e) { setPreview({ failure: e.message }); }
  };
  const apply = () => {
    if (!preview?.changes?.length) return;
    if (window.confirm(`Rename ${preview.changes.length} tag(s)? This is one undoable step.`)) onApplyRenumber(preview.changes);
  };
  const blockedApply = !preview || preview.failure || !preview.changes?.length || preview.collisions?.length > 0;

  return (
    <ModalShell title="Tag Convention (v2)" onClose={onClose} className="wide-modal">
      <p>{stored ? 'This project stores its own tag convention.' : 'No convention stored: the built-in default applies.'} Segments: {SEGMENT_TYPES.join(', ')}.</p>
      <textarea className="json-editor" spellCheck={false} value={textValue} onChange={(e) => { setTextValue(e.target.value); setPreview(null); }} />
      <ErrorLine>{parsed.error}</ErrorLine>
      <div className="dialog-actions left">
        <button type="button" className="secondary" onClick={() => { setTextValue(pretty(DEFAULT_TAG_CONVENTION)); setPreview(null); }}>Reset to default</button>
        <button type="button" className="secondary" disabled={!!parsed.error} onClick={runPreview}>Preview renumber</button>
        <button type="button" className="primary" disabled={!!parsed.error} onClick={() => onSave(parsed.conv)}>Save convention</button>
      </div>
      {preview?.failure && <ErrorLine>{preview.failure}</ErrorLine>}
      {preview && !preview.failure && (
        <div className="renumber-preview">
          <div className="muted">{preview.changes.length} change(s) · {preview.unchanged} unchanged · {preview.blocked.length} blocked · {preview.collisions.length} collision(s)</div>
          {preview.collisions.length > 0 && <ErrorLine>{`Collisions: ${preview.collisions.map((c) => `${c.tag} (${c.ids.join(', ')})`).join('; ')}`}</ErrorLine>}
          {preview.blocked.length > 0 && <ErrorLine>{`Blocked: ${preview.blocked.slice(0, 5).map((b) => `${b.kind} ${b.id}: ${b.reason}`).join(' | ')}`}</ErrorLine>}
          <div className="renumber-table">
            <table>
              <thead><tr><th>Kind</th><th>Id</th><th>Old tag</th><th>New tag</th></tr></thead>
              <tbody>{preview.changes.slice(0, 200).map((c) => <tr key={`${c.kind}:${c.id}`}><td>{c.kind}</td><td>{c.id}</td><td>{c.oldTag}</td><td>{c.newTag}</td></tr>)}</tbody>
            </table>
          </div>
          <div className="dialog-actions">
            <button type="button" className="danger" disabled={blockedApply} onClick={apply}>Apply renumber ({preview.changes.length})</button>
          </div>
        </div>
      )}
    </ModalShell>
  );
}
