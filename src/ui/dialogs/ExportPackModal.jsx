import { useMemo, useState } from 'react';
import { exportToLegacyV19 } from '../../core/schema.js';
import { exportMtoLogicalSeedJson } from '../../mto/exporter.js';
import { buildPlacedMtoProject } from '../../mto/placedExporter.js';
import {
  exportEquipmentCsv, exportCableScheduleCsv, exportOpcScheduleCsv, exportBoqCsv, exportD24CableScheduleCsv,
} from '../../export/csvExporter.js';
import { exportAllSheetsToSvg } from '../../export/svgExporter.js';
import { exportProjectToPdf } from '../../export/pdfExporter.js';
import { exportProjectToDxf } from '../../export/dxfExporter.js';
import { fileSlug } from '../../export/sheetScene.js';
import { downloadBlob } from '../../export/download.js';
import { ModalShell, ErrorLine } from './ModalShell.jsx';

const FORMATS = [
  ['svg', 'SVG', 'Standalone vector drawing per sheet'],
  ['pdf', 'Vector PDF 1.4', 'All sheets + schedules, no fonts or CDNs'],
  ['dxf', 'AutoCAD DXF (AC1009)', 'R12 layers, tiled model space'],
  ['csv', 'CSV Registers', 'Equipment, cable, OPC, BOQ, D-024'],
  ['json', 'JSON', 'Project, MTO seed or legacy V19'],
];

const CSV_KINDS = [
  ['equipment', 'Equipment Register', exportEquipmentCsv, 'Equipment_Register'],
  ['cable', 'Cable & Circuit Schedule', exportCableScheduleCsv, 'Cable_Circuit_Schedule'],
  ['opc', 'OPC Cross-Reference Schedule', exportOpcScheduleCsv, 'OPC_Schedule'],
  ['boq', 'BOQ Roll-up', exportBoqCsv, 'BOQ_Rollup'],
  ['d24', 'Ultimate MTO D-024 / D-025 Cable Schedule', exportD24CableScheduleCsv, 'D-024_Cable_Schedule'],
];

const JSON_KINDS = [
  ['v2', 'Hybrid v2 Project JSON (lossless)'],
  ['seed', 'Ultimate MTO Logical Seed JSON (no coordinates, no lengths)'],
  ['placed', 'Ultimate MTO Placed JSON (blocks and cables on MTO pages, one page per sheet)'],
  ['legacy', 'Legacy V19 JSON (lossy downgrade)'],
];

function Choice({ name, value, current, onChange, children }) {
  return (
    <label className={`export-choice${value === current ? ' active' : ''}`}>
      <input type="radio" name={name} checked={value === current} onChange={() => onChange(value)} />
      {children}
    </label>
  );
}

/**
 * One place for every export: SVG, Vector PDF 1.4, AutoCAD DXF (AC1009), CSV registers and JSON.
 * The legacy V19 downgrade shows its LOSSY_DOWNGRADE warnings here and needs an explicit acknowledgement.
 */
export default function ExportPackModal({
  project, sheetId, catalogById, onNotify, onClose,
}) {
  const [format, setFormat] = useState('svg');
  const [scope, setScope] = useState('current');
  const [theme, setTheme] = useState('color');
  const [includeSchedules, setIncludeSchedules] = useState(true);
  const [csvKind, setCsvKind] = useState('equipment');
  const [jsonKind, setJsonKind] = useState('v2');
  const [acknowledged, setAcknowledged] = useState(false);
  const [legend, setLegend] = useState(true);
  const [baseMaster, setBaseMaster] = useState(null);
  const [baseName, setBaseName] = useState('');
  const [error, setError] = useState('');

  const sheet = project.sheets.find((s) => s.id === sheetId) || project.sheets[0];
  const stem = fileSlug(project.db.meta?.documentNo);
  const mono = theme === 'mono';

  const legacy = useMemo(() => (jsonKind === 'legacy' ? exportToLegacyV19(project) : null), [jsonKind, project]);
  const lossyBlocked = format === 'json' && jsonKind === 'legacy' && legacy.warnings.length > 0 && !acknowledged;

  const run = () => {
    setError('');
    try {
      const sheetIds = scope === 'current' ? [sheet.id] : null;
      if (format === 'svg') {
        const files = exportAllSheetsToSvg(project, catalogById, { monochrome: mono, sheetIds, legend });
        // Browsers throttle bursts of downloads; stagger them.
        files.forEach((file, i) => setTimeout(() => downloadBlob(file.filename, file.svg, 'image/svg+xml'), i * 300));
        onNotify?.(`Exported ${files.length} SVG sheet(s).`, 'info');
      } else if (format === 'pdf') {
        downloadBlob(`${stem}.pdf`, exportProjectToPdf(project, catalogById, { monochrome: mono, includeSchedules, legend }), 'application/pdf');
        onNotify?.('Exported vector PDF.', 'info');
      } else if (format === 'dxf') {
        const tiled = scope !== 'current';
        downloadBlob(`${stem}${tiled ? '' : `_${fileSlug(sheet.sheetNo)}`}.dxf`, exportProjectToDxf(project, { sheetIds, legend }), 'application/dxf');
        onNotify?.(tiled ? 'Exported tiled DXF (all sheets).' : 'Exported DXF (current sheet).', 'info');
      } else if (format === 'csv') {
        const [, label, build, name] = CSV_KINDS.find(([key]) => key === csvKind);
        downloadBlob(`${stem}_${name}.csv`, build(project), 'text/csv;charset=utf-8');
        onNotify?.(`Exported ${label}.`, 'info');
      } else if (jsonKind === 'v2') {
        downloadBlob(`${stem}.json`, JSON.stringify(project, null, 2), 'application/json');
        onNotify?.('Exported hybrid v2 project JSON.', 'info');
      } else if (jsonKind === 'placed') {
        const { master, warnings, stats } = buildPlacedMtoProject(project, { baseMaster, catalogMap: catalogById });
        downloadBlob(`${stem}_MTO_Placed.json`, JSON.stringify(master, null, 2), 'application/json');
        onNotify?.(`Exported placed MTO file: ${stats.points} blocks, ${stats.paths} cables on ${stats.sheets} page(s).${warnings.length ? ` ${warnings.length} note(s): ${warnings[0]}` : ''}`, warnings.length ? 'warn' : 'info');
      } else if (jsonKind === 'seed') {
        downloadBlob(`${stem}_MTO_Seed.json`, exportMtoLogicalSeedJson(project), 'application/json');
        onNotify?.('Exported Ultimate MTO logical seed.', 'info');
      } else {
        downloadBlob(`${stem}_V19.json`, JSON.stringify(legacy.payload, null, 2), 'application/json');
        onNotify?.(`Exported legacy V19 JSON with ${legacy.warnings.length} lossy-downgrade warning(s).`, 'warn');
      }
    } catch (e) {
      setError(`Export failed: ${e.message}`);
    }
  };

  const showScope = format === 'svg' || format === 'dxf';
  const showTheme = format === 'svg' || format === 'pdf';
  const showLegend = format === 'svg' || format === 'pdf' || format === 'dxf';

  const pickBase = (file) => {
    setError('');
    if (!file) { setBaseMaster(null); setBaseName(''); return; }
    file.text().then((raw) => {
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.takeoffs) || !Array.isArray(parsed.materials)) throw new Error('not an MTO project (no takeoffs[] / materials[])');
      setBaseMaster(parsed);
      setBaseName(file.name);
    }).catch((e) => { setBaseMaster(null); setBaseName(''); setError(`Base MTO file rejected: ${e.message}`); });
  };

  return (
    <ModalShell title="Export Pack" onClose={onClose} className="export-modal">
      <p>Vector drawings and registers are generated locally in your browser. Nothing is uploaded.</p>
      <div className="export-formats" role="tablist" aria-label="Export format">
        {FORMATS.map(([key, label, hint]) => (
          <button type="button" role="tab" aria-selected={format === key} key={key} className={format === key ? 'active' : ''} onClick={() => setFormat(key)} title={hint}>{label}</button>
        ))}
      </div>
      <div className="export-hint">{FORMATS.find(([key]) => key === format)[2]}</div>

      {showScope && (
        <fieldset className="export-group">
          <legend>Sheets</legend>
          <Choice name="scope" value="current" current={scope} onChange={setScope}>Current sheet ({sheet.sheetNo})</Choice>
          <Choice name="scope" value="all" current={scope} onChange={setScope}>{format === 'dxf' ? `All sheets, tiled (${project.sheets.length})` : `All sheets (${project.sheets.length} files)`}</Choice>
        </fieldset>
      )}
      {showTheme && (
        <fieldset className="export-group">
          <legend>Theme</legend>
          <Choice name="theme" value="color" current={theme} onChange={setTheme}>Colour schematic</Choice>
          <Choice name="theme" value="mono" current={theme} onChange={setTheme}>CAD monochrome (black on white)</Choice>
        </fieldset>
      )}
      {showLegend && (
        <label className="field check"><input type="checkbox" checked={legend} onChange={(e) => setLegend(e.target.checked)} /> Print the status and splice-closure legend on each sheet</label>
      )}
      {format === 'pdf' && (
        <label className="field check"><input type="checkbox" checked={includeSchedules} onChange={(e) => setIncludeSchedules(e.target.checked)} /> Append Equipment Register and Cable Schedule pages</label>
      )}
      {format === 'csv' && (
        <fieldset className="export-group">
          <legend>Register</legend>
          {CSV_KINDS.map(([key, label]) => <Choice key={key} name="csv" value={key} current={csvKind} onChange={setCsvKind}>{label}</Choice>)}
        </fieldset>
      )}
      {format === 'json' && (
        <fieldset className="export-group">
          <legend>JSON flavour</legend>
          {JSON_KINDS.map(([key, label]) => <Choice key={key} name="json" value={key} current={jsonKind} onChange={(v) => { setJsonKind(v); setAcknowledged(false); }}>{label}</Choice>)}
        </fieldset>
      )}
      {format === 'json' && jsonKind === 'placed' && (
        <div className="export-hint">
          <label className="field">
            <span>Existing MTO file to update in place (optional): keeps its drawing background, calibration, sizing and history{baseName ? ` — using ${baseName}` : ''}</span>
            <input type="file" accept="application/json,.json" onChange={(e) => pickBase(e.target.files?.[0])} />
          </label>
          Without it the file opens uncalibrated with no drawing background.
        </div>
      )}
      {format === 'json' && jsonKind === 'legacy' && legacy.warnings.length > 0 && (
        <div className="export-warnings" role="alert">
          <strong>Legacy V19 export is lossy ({legacy.warnings.length}):</strong>
          <ul>{legacy.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
          <label className="field check"><input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} /> I understand this file drops the data listed above</label>
        </div>
      )}
      {format === 'json' && jsonKind === 'legacy' && legacy.warnings.length === 0 && <div className="export-hint">No data is lost for this project.</div>}

      <ErrorLine>{error}</ErrorLine>
      <div className="dialog-actions">
        <button type="button" className="secondary" onClick={onClose}>Close</button>
        <button type="button" className="primary" onClick={run} disabled={lossyBlocked}>Download</button>
      </div>
    </ModalShell>
  );
}
