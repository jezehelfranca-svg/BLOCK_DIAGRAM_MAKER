import { ViewportPortal } from '@xyflow/react';
import { GRID_COLUMNS, GRID_ROWS, paperOf } from '../core/projection.js';

const MARGIN = 24; // paper edge -> border
const BAND = 22; // reference-zone band thickness
const TB_W = 660;
const TB_H = 210;
const INK = '#8fb4e3';
const TEXT = '#e6eefb';
const MUTED = '#8aa0bd';

const clip = (value, max) => {
  const s = String(value ?? '');
  return s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s;
};

function Cell({ x, y, w, h, label, value, size = 15, max = 40 }) {
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} fill="none" stroke={INK} strokeWidth="1.2" />
      <text x={x + 6} y={y + 12} fontSize="9" fill={MUTED} letterSpacing="0.6">{label}</text>
      <text x={x + 8} y={y + h - 9} fontSize={size} fontWeight="700" fill={TEXT}>{clip(value, max)}</text>
    </g>
  );
}

/**
 * ISO sheet border, 1-8 / A-H reference ticks and the engineering title block, drawn in flow coordinates
 * behind the diagram (zIndex -20, pointer-events none). The sheet's origin is flow (0,0).
 */
export default function TitleBlockOverlay({
  sheet, meta = {}, sheetIndex = 0, sheetCount = 1, sourceRefs = [],
}) {
  if (!sheet || sheet.titleBlock?.showSheet === false) return null;
  const { w, h } = paperOf(sheet.paperSize);
  const left = MARGIN;
  const top = MARGIN;
  const right = w - MARGIN;
  const bottom = h - MARGIN;
  const colW = (right - left) / GRID_COLUMNS;
  const rowH = (bottom - top) / GRID_ROWS;
  const tbX = right - TB_W;
  const tbY = bottom - TB_H;
  const rowsH = TB_H / 5;
  const sheetLabel = `${sheet.sheetNo || `SH-${String(sheetIndex + 1).padStart(2, '0')}`} of ${sheetCount}`;
  const refs = sourceRefs.length ? sourceRefs.join(' · ') : '—';

  return (
    <ViewportPortal>
      <svg
        className="title-block-overlay"
        width={w}
        height={h}
        viewBox={`0 0 ${w} ${h}`}
        style={{
          position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none', zIndex: -20,
        }}
        aria-label={`Sheet border ${sheet.paperSize}`}
      >
        <rect x="0" y="0" width={w} height={h} fill="none" stroke="#2b466b" strokeWidth="2" />
        <rect x={left} y={top} width={right - left} height={bottom - top} fill="none" stroke={INK} strokeWidth="2.5" />
        <rect x={left + BAND} y={top + BAND} width={right - left - BAND * 2} height={bottom - top - BAND * 2} fill="none" stroke="#2b466b" strokeWidth="1.2" />
        {Array.from({ length: GRID_COLUMNS }, (_, i) => {
          const cx = left + colW * (i + 0.5);
          const edge = left + colW * i;
          return (
            <g key={`c${i}`}>
              {i > 0 && <line x1={edge} y1={top} x2={edge} y2={top + BAND} stroke={INK} strokeWidth="1.2" />}
              {i > 0 && <line x1={edge} y1={bottom - BAND} x2={edge} y2={bottom} stroke={INK} strokeWidth="1.2" />}
              <text x={cx} y={top + BAND - 6} textAnchor="middle" fontSize="13" fill={MUTED}>{i + 1}</text>
              <text x={cx} y={bottom - 6} textAnchor="middle" fontSize="13" fill={MUTED}>{i + 1}</text>
            </g>
          );
        })}
        {Array.from({ length: GRID_ROWS }, (_, i) => {
          const cy = top + rowH * (i + 0.5);
          const edge = top + rowH * i;
          const letter = String.fromCharCode(65 + i);
          return (
            <g key={`r${i}`}>
              {i > 0 && <line x1={left} y1={edge} x2={left + BAND} y2={edge} stroke={INK} strokeWidth="1.2" />}
              {i > 0 && <line x1={right - BAND} y1={edge} x2={right} y2={edge} stroke={INK} strokeWidth="1.2" />}
              <text x={left + BAND / 2} y={cy + 5} textAnchor="middle" fontSize="13" fill={MUTED}>{letter}</text>
              <text x={right - BAND / 2} y={cy + 5} textAnchor="middle" fontSize="13" fill={MUTED}>{letter}</text>
            </g>
          );
        })}

        <g className="title-block">
          <rect x={tbX} y={tbY} width={TB_W} height={TB_H} fill="#0d1a2e" stroke={INK} strokeWidth="2" />
          <Cell x={tbX} y={tbY} w={TB_W} h={rowsH} label="PROJECT" value={meta.project} size={17} max={52} />
          <Cell x={tbX} y={tbY + rowsH} w={TB_W / 2} h={rowsH} label="CLIENT" value={meta.client} max={26} />
          <Cell x={tbX + TB_W / 2} y={tbY + rowsH} w={TB_W / 2} h={rowsH} label="CONTRACTOR" value={meta.contractor} max={26} />
          <Cell x={tbX} y={tbY + rowsH * 2} w={TB_W} h={rowsH} label="TITLE" value={sheet.title || meta.title} size={16} max={50} />
          <Cell x={tbX} y={tbY + rowsH * 3} w={TB_W * 0.5} h={rowsH} label="DOCUMENT NO." value={meta.documentNo} size={14} max={32} />
          <Cell x={tbX + TB_W * 0.5} y={tbY + rowsH * 3} w={TB_W * 0.3} h={rowsH} label="SHEET" value={sheetLabel} size={14} max={14} />
          <Cell x={tbX + TB_W * 0.8} y={tbY + rowsH * 3} w={TB_W * 0.2} h={rowsH} label="REV" value={sheet.revision || meta.revision} size={16} max={6} />
          <Cell x={tbX} y={tbY + rowsH * 4} w={TB_W} h={rowsH} label="SOURCE REFERENCES" value={refs} size={11} max={96} />
        </g>
      </svg>
    </ViewportPortal>
  );
}
