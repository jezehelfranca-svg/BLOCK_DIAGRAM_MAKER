import { useMemo, useState } from 'react';
import { sanitizeSvgMarkup } from '../../core/svgSanitizer.js';
import { ModalShell, Field, ErrorLine } from './ModalShell.jsx';

const SVG_NS = 'http://www.w3.org/2000/svg';

const MATERIAL_SHAPES = {
  Block: '<rect x="10" y="14" width="44" height="36" rx="4" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="3"/><text x="32" y="36" text-anchor="middle" font-size="8" fill="currentColor">MAT</text>',
  Router: '<rect x="8" y="18" width="48" height="28" rx="5" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="3"/><path d="M16 32h12m-4-4 4 4-4 4m24-4H36m4-4-4 4 4 4" fill="none" stroke="currentColor" stroke-width="2"/>',
  Switch: '<rect x="7" y="19" width="50" height="26" rx="3" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="3"/><circle cx="17" cy="32" r="2" fill="currentColor"/><circle cx="25" cy="32" r="2" fill="currentColor"/><circle cx="33" cy="32" r="2" fill="currentColor"/><circle cx="41" cy="32" r="2" fill="currentColor"/><circle cx="49" cy="32" r="2" fill="currentColor"/>',
  Server: '<rect x="15" y="7" width="34" height="50" rx="3" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="3"/><path d="M20 20h24M20 32h24M20 44h24" stroke="currentColor" stroke-width="2"/>',
  Camera: '<path d="M8 20h11l5-6h16l5 6h11v30H8z" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="3"/><circle cx="32" cy="35" r="10" fill="none" stroke="currentColor" stroke-width="3"/>',
};

const wrap = (inner, viewBox = '0 0 64 64') => `<svg xmlns="${SVG_NS}" viewBox="${viewBox}">${inner}</svg>`;
const round = (n) => Math.round(n * 100) / 100;

function shapeMarkup(item) {
  const x = round(Math.min(item.x1, item.x2));
  const y = round(Math.min(item.y1, item.y2));
  const width = round(Math.max(1, Math.abs(item.x2 - item.x1)));
  const height = round(Math.max(1, Math.abs(item.y2 - item.y1)));
  if (item.type === 'rect') return `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="2"/>`;
  if (item.type === 'circle') return `<ellipse cx="${round((item.x1 + item.x2) / 2)}" cy="${round((item.y1 + item.y2) / 2)}" rx="${round(width / 2)}" ry="${round(height / 2)}" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="2"/>`;
  if (item.type === 'line') return `<line x1="${round(item.x1)}" y1="${round(item.y1)}" x2="${round(item.x2)}" y2="${round(item.y2)}" stroke="currentColor" stroke-width="2"/>`;
  return `<polyline points="${item.points.map((p) => `${round(p.x)},${round(p.y)}`).join(' ')}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
}

/**
 * Create a custom material / draw a symbol. Every artwork string (built-in shapes, freehand drawing and
 * imported files) passes through `sanitizeSvgMarkup` before it is previewed or saved.
 * `onSave(material)` receives `{ id, name, viewBox, svg, metadata }`; the owner makes the id unique.
 */
export default function MaterialBuilderModal({ onClose, onSave }) {
  const [draft, setDraft] = useState({
    name: '', materialId: '', description: '', subsystem: 'CUSTOM', category: 'Custom', unit: 'pcs', layer: 'E-TC-CUSTOM', color: '#3b82f6', shape: 'Block',
  });
  const [imported, setImported] = useState(null); // { svg, viewBox } already sanitised
  const [tool, setTool] = useState('rect');
  const [items, setItems] = useState([]);
  const [drawing, setDrawing] = useState(null);
  const [error, setError] = useState('');
  const change = (field, value) => setDraft((c) => ({ ...c, [field]: value }));

  const importSvg = async (file) => {
    if (!file) return;
    try {
      const clean = sanitizeSvgMarkup(await file.text());
      setImported({ svg: clean.svg, viewBox: clean.viewBox });
      setItems([]);
      setError(clean.removed.length ? `Imported. ${clean.removed.length} unsafe or unsupported item(s) were removed.` : '');
    } catch (e) { setImported(null); setError(`Could not import SVG: ${e.message}`); }
  };

  const pointAt = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(64, ((event.clientX - rect.left) / rect.width) * 64)),
      y: Math.max(0, Math.min(64, ((event.clientY - rect.top) / rect.height) * 64)),
    };
  };
  const begin = (event) => {
    if (!['rect', 'circle', 'line', 'pen'].includes(tool)) return;
    event.preventDefault();
    event.stopPropagation();
    setImported(null);
    const p = pointAt(event);
    setDrawing(items.length);
    setItems((c) => [...c, { type: tool, x1: p.x, y1: p.y, x2: p.x, y2: p.y, points: [p] }]);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const move = (event) => {
    if (drawing === null) return;
    const p = pointAt(event);
    setItems((c) => c.map((item, i) => (i !== drawing ? item : { ...item, x2: p.x, y2: p.y, points: item.type === 'pen' ? [...item.points, p] : item.points })));
  };
  const end = () => setDrawing(null);

  // The artwork that would be saved, sanitised. Memoised: a DOMParser round-trip per pointer move is wasteful.
  const artwork = useMemo(() => {
    const source = imported ? null : items.length ? items.map(shapeMarkup).join('') : MATERIAL_SHAPES[draft.shape];
    if (imported) return imported;
    try {
      const clean = sanitizeSvgMarkup(wrap(source));
      return { svg: clean.svg, viewBox: clean.viewBox };
    } catch { return { svg: '', viewBox: '0 0 64 64' }; }
  }, [imported, items, draft.shape]);

  const save = () => {
    const name = draft.name.trim();
    if (!name) { setError('Enter a material name.'); return; }
    if (!artwork.svg) { setError('The symbol is empty.'); return; }
    const base = (draft.materialId.trim() || name).toUpperCase().replace(/[^A-Z0-9]+/g, '-');
    onSave({
      id: `CUSTOM-${base}`,
      name,
      viewBox: artwork.viewBox,
      svg: artwork.svg,
      metadata: {
        name,
        materialId: base,
        description: draft.description.trim() || name,
        subsystem: draft.subsystem.trim() || 'CUSTOM',
        category: draft.category.trim() || 'Custom',
        takeoffType: 'point',
        unit: draft.unit.trim() || 'pcs',
        layer: draft.layer.trim() || 'E-TC-CUSTOM',
        color: draft.color,
        quantity: '1',
      },
    });
  };

  return (
    <ModalShell title="Create Material / Draw Symbol" onClose={onClose} className="material-modal">
      <div className="material-preview" style={{ color: draft.color }}>
        <svg viewBox={artwork.viewBox} onPointerDown={begin} onPointerMove={move} onPointerUp={end} onPointerCancel={end} dangerouslySetInnerHTML={{ __html: artwork.svg }} />
      </div>
      <div className="builder-tools">
        {[['Rectangle', 'rect'], ['Ellipse', 'circle'], ['Line', 'line'], ['Freehand', 'pen']].map(([label, key]) => (
          <button type="button" key={key} className={tool === key ? 'active' : ''} onClick={() => setTool(key)}>{label}</button>
        ))}
        <button type="button" onClick={() => setItems((c) => c.slice(0, -1))}>Undo Shape</button>
        <button type="button" onClick={() => { setItems([]); setImported(null); }}>Clear Drawing</button>
      </div>
      <div className="material-fields">
        <Field label="Material Name" value={draft.name} onChange={(v) => change('name', v)} />
        <Field label="Material ID" value={draft.materialId} onChange={(v) => change('materialId', v)} />
        <Field label="Description" value={draft.description} onChange={(v) => change('description', v)} />
        <Field label="Subsystem" value={draft.subsystem} onChange={(v) => change('subsystem', v)} />
        <Field label="Category" value={draft.category} onChange={(v) => change('category', v)} />
        <Field label="Unit" value={draft.unit} onChange={(v) => change('unit', v)} />
        <Field label="CAD Layer" value={draft.layer} onChange={(v) => change('layer', v)} />
        <Field label="Symbol Color" type="color" value={draft.color} onChange={(v) => change('color', v)} />
        <Field label="Starting Symbol">
          <select value={draft.shape} onChange={(e) => { setImported(null); setItems([]); change('shape', e.target.value); }}>
            {Object.keys(MATERIAL_SHAPES).map((name) => <option key={name}>{name}</option>)}
          </select>
        </Field>
        <Field label="Import SVG artwork">
          <input type="file" accept=".svg,image/svg+xml" onChange={(e) => { importSvg(e.target.files?.[0]); e.target.value = ''; }} />
        </Field>
      </div>
      <ErrorLine>{error}</ErrorLine>
      <div className="dialog-actions">
        <button type="button" className="secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="primary" onClick={save}>Save to Material Library</button>
      </div>
    </ModalShell>
  );
}
