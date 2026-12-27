import { useState } from 'react';

/**
 * Compact, collapsible Subsystem / CAD-layer control for the canvas toolbar: per-subsystem visibility + lock,
 * plus the CAD Monochrome Preview (black-on-white print preview) toggle.
 * Purely presentational: the owner keeps `hidden` / `locked` (arrays of subsystem names) and the monochrome flag.
 */
export default function LayerControlBar({
  subsystems = [], hidden = [], locked = [], monochrome = false,
  onToggleHidden, onToggleLocked, onShowAll, onUnlockAll, onToggleMonochrome,
}) {
  const [open, setOpen] = useState(false);
  const hiddenSet = new Set(hidden);
  const lockedSet = new Set(locked);
  const summary = [hidden.length ? `${hidden.length} hidden` : '', locked.length ? `${locked.length} locked` : ''].filter(Boolean).join(' · ');
  return (
    <div className="layer-bar nodrag nopan">
      <div className="layer-bar-head">
        <button type="button" className={open ? 'active' : ''} aria-expanded={open} onClick={() => setOpen((v) => !v)} title="Subsystem / layer visibility and locking">
          Layers{summary ? ` · ${summary}` : ''} {open ? '▴' : '▾'}
        </button>
        <button type="button" className={monochrome ? 'active' : ''} aria-pressed={monochrome} onClick={onToggleMonochrome} title="High-contrast black-on-white print preview (view only)">
          CAD Monochrome
        </button>
      </div>
      {open && (
        <div className="layer-popover" role="group" aria-label="Subsystem layers">
          {subsystems.length === 0 && <div className="muted">No subsystems on this project yet.</div>}
          {subsystems.map(({ name, count }) => {
            const isHidden = hiddenSet.has(name);
            const isLocked = lockedSet.has(name);
            return (
              <div key={name} className={`layer-row ${isHidden ? 'is-hidden' : ''}`}>
                <span className="layer-name" title={name}>{name || '(no subsystem)'}</span>
                <small>{count}</small>
                <button type="button" className={isHidden ? '' : 'active'} aria-pressed={!isHidden} onClick={() => onToggleHidden?.(name)} title={isHidden ? 'Show this subsystem' : 'Hide this subsystem'}>
                  {isHidden ? 'Hidden' : 'Visible'}
                </button>
                <button type="button" className={isLocked ? 'active lock' : ''} aria-pressed={isLocked} onClick={() => onToggleLocked?.(name)} title={isLocked ? 'Unlock editing' : 'Lock: no dragging or editing'}>
                  {isLocked ? 'Locked' : 'Unlocked'}
                </button>
              </div>
            );
          })}
          {subsystems.length > 0 && (
            <div className="layer-actions">
              <button type="button" disabled={!hidden.length} onClick={onShowAll}>Show all</button>
              <button type="button" disabled={!locked.length} onClick={onUnlockAll}>Unlock all</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
