import { roundUpWhole } from '../../core/calculators.js';

/**
 * Cardinal rounding (AGENTS.md): values are stored at full precision and rounded UP exactly once, at display
 * time. The epsilon keeps float noise (e.g. 12.3 * 100 = 1230.0000000000002) from bumping a clean value.
 */
export const ceilHundredths = (value) => {
  const v = Number(value);
  return Number.isFinite(v) ? Math.ceil(v * 100 - 1e-9) / 100 : null;
};

/** Whole metres, rounded UP once ("4.12 m" -> "5 m"), or '' when there is no usable (positive) length. */
export function formatLengthM(value) {
  const v = roundUpWhole(value);
  return v !== null && v > 0 ? `${v} m` : '';
}

/** Table-cell variant: whole metres rounded up, or 'UNKNOWN' when the length is null / uncalibrated (never "0"). */
export function formatLengthCell(value) {
  const v = roundUpWhole(value);
  return v === null ? 'UNKNOWN' : String(v);
}
