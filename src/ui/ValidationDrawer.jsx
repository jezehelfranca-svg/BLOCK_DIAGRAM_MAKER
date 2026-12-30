import { useState } from 'react';

const SEVERITIES = [['error', 'Errors', 'errors'], ['warning', 'Warnings', 'warnings'], ['info', 'Info', 'info']];

const Provenance = ({ value }) => {
  const kind = value === 'sourced' ? 'sourced' : value === 'assumed' ? 'assumed' : 'unknown';
  return <span className={`badge badge-${kind}`} title={`Provenance: ${value}`}>{value}</span>;
};

const watts = (n) => (n === null || n === undefined ? 'UNKNOWN' : `${n} W`);

function PagaCard({ paga }) {
  const { summary, circuits } = paga;
  return (
    <section className="qa-card" aria-label="PAGA loop summary">
      <h4>PAGA Loop</h4>
      {summary.totalCircuits === 0 ? <p className="qa-empty">No PAGA circuits found.</p> : (
        <>
          <p className="qa-sum">{summary.totalCircuits} circuit(s) · {summary.closedLoops} closed · {summary.openLoops} open · Network A {summary.networkACount} · Network B {summary.networkBCount}</p>
          <ul className="qa-list">
            {circuits.map((c) => (
              <li key={c.circuit}>
                <strong>{c.circuit}</strong>
                <span className={`badge badge-${c.status === 'closed' ? 'sourced' : c.status === 'open' ? 'bad' : 'unknown'}`}>{c.status}</span>
                <span className="qa-net">Net {c.network}</span>
                <span>{c.speakerCount} spk · {c.totalW === null ? `≥ ${c.partialW} W` : watts(c.totalW)}</span>
                <Provenance value={c.wattageProvenance} />
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function PoeCard({ poe }) {
  const { summary, switches } = poe;
  return (
    <section className="qa-card" aria-label="PoE budget summary">
      <h4>PoE Budget</h4>
      {summary.totalSwitches === 0 ? <p className="qa-empty">No PoE switches found.</p> : (
        <>
          <p className="qa-sum">{summary.totalSwitches} switch(es) · {summary.totalDevices} powered device(s) · {summary.overBudget} over budget · {summary.portsExceeded} over ports{summary.unknownPowerDevices ? ` · ${summary.unknownPowerDevices} UNKNOWN draw` : ''}</p>
          <ul className="qa-list">
            {switches.map((s) => (
              <li key={s.elementId}>
                <strong>{s.tag}</strong>
                <span className={s.portsExceeded ? 'qa-bad' : ''}>{s.connectedPorts}/{s.portCount} ports</span>
                <Provenance value={s.portCountProvenance} />
                <span className={s.overBudget ? 'qa-bad' : ''}>{s.totalW} W / {watts(s.budgetW)}</span>
                <Provenance value={s.budgetProvenance} />
                {s.unknownPowerCount > 0 && <span className="badge badge-unknown">{s.unknownPowerCount} UNKNOWN draw</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/**
 * Collapsible bottom QA drawer. `validation` is the result of validateProject (findings, counts, paga, poe).
 * Clicking a finding calls `onSelectFinding(finding)`; the host jumps to its sheet and selects the target.
 */
export default function ValidationDrawer({
  validation, open, onToggle, onSelectFinding,
}) {
  const [filter, setFilter] = useState('all');
  const { findings, counts } = validation;
  const shown = filter === 'all' ? findings : findings.filter((f) => f.severity === filter);
  const tone = counts.errors ? 'bad' : counts.warnings ? 'warn' : 'ok';
  return (
    <aside className={`validation-drawer ${tone}${open ? ' open' : ''}`} aria-label="Validation">
      <button type="button" className="drawer-bar" aria-expanded={open} onClick={onToggle}>
        <span className="drawer-caret">{open ? '▾' : '▴'}</span>
        <strong>Validation</strong>
        <span className="count count-error">{counts.errors} errors</span>
        <span className="count count-warning">{counts.warnings} warnings</span>
        <span className="count count-info">{counts.info} info</span>
      </button>
      {open && (
        <div className="drawer-body">
          <div className="drawer-findings">
            <div className="drawer-filters" role="group" aria-label="Severity filter">
              <button type="button" className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>All ({findings.length})</button>
              {SEVERITIES.map(([key, label, countKey]) => <button type="button" key={key} className={filter === key ? 'active' : ''} onClick={() => setFilter(key)}>{label} ({counts[countKey]})</button>)}
            </div>
            {shown.length === 0 ? <p className="qa-empty">No findings{filter === 'all' ? '.' : ' at this severity.'}</p> : (
              <ul className="finding-list">
                {shown.map((f) => (
                  <li key={f.id}>
                    <button type="button" className={`finding finding-${f.severity}`} onClick={() => onSelectFinding(f)} title={f.sheetId ? `Jump to ${f.sheetId}` : 'Not placed on any sheet'}>
                      <span className="finding-code">{f.code}</span>
                      <span className="finding-msg">{f.message}</span>
                      <span className="finding-where">{f.sheetId || 'unplaced'}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="drawer-cards">
            <PagaCard paga={validation.paga} />
            <PoeCard poe={validation.poe} />
          </div>
        </div>
      )}
    </aside>
  );
}
