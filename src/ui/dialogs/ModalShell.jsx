import { useEffect, useState } from 'react';

export function ModalShell({
  title, onClose, className = '', children,
}) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal-card ${className}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head"><h2>{title}</h2><button type="button" onClick={onClose}>Close</button></div>
        {children}
      </div>
    </div>
  );
}

/** Labelled input. Edits are local until blur / Enter, so one edit = one undo step. */
export function Field({
  label, value, onChange, type = 'text', commitOnBlur = false, children,
}) {
  const [draft, setDraft] = useState(String(value ?? ''));
  useEffect(() => { setDraft(String(value ?? '')); }, [value]);
  if (children) return <label className="field"><span>{label}</span>{children}</label>;
  if (!commitOnBlur) {
    return <label className="field"><span>{label}</span><input type={type} value={value ?? ''} onChange={(e) => onChange(e.target.value)} /></label>;
  }
  const flush = () => { if (draft !== String(value ?? '')) onChange(draft); };
  return (
    <label className="field">
      <span>{label}</span>
      <input
        type={type}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={flush}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      />
    </label>
  );
}

export function ErrorLine({ children }) {
  return children ? <div className="dialog-error" role="alert">{children}</div> : null;
}
