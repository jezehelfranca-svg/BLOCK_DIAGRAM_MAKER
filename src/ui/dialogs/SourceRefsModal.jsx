import { ModalShell } from './ModalShell.jsx';

/** Project source references (provenance). `selected` is `db.sourceRefs`; `onChange(nextIds)` commits. */
export default function SourceRefsModal({
  references, selected, onChange, onClose,
}) {
  const current = new Set(selected);
  const toggle = (id, checked) => {
    const next = new Set(current);
    if (checked) next.add(id); else next.delete(id);
    onChange(references.map((r) => r.id).filter((x) => next.has(x)).concat([...next].filter((x) => !references.some((r) => r.id === x))));
  };
  return (
    <ModalShell title="Project Source References" onClose={onClose}>
      <p>These references are saved with the project, printed in every sheet title block and used as provenance for new devices.</p>
      <div className="source-list">
        {references.map((r) => (
          <label className="source-card" key={r.id}>
            <input type="checkbox" checked={current.has(r.id)} onChange={(e) => toggle(r.id, e.target.checked)} />
            <span><strong>{r.documentNo} · {r.category}</strong><small>{r.title}</small></span>
          </label>
        ))}
      </div>
    </ModalShell>
  );
}
