// Design-status vocabulary shared by the canvas and every exporter. Pure ES module: no DOM, no React.
//
// A device card is tinted by its DESIGN status (PROPOSED, REQUIRED NEW, EXISTING, ...). That is separate from the
// lifecycle word the register already carries in `element.status` ("Active", "Conceptual", ...), which has no colour.
//
// Resolution order for one element (first one that names a known status wins):
//   1. element.metadata.designStatus        (explicit; what the MTO importer writes from a logical block diagram)
//   2. element.status                       (when the register already holds a design status)
//   3. a segment of element.metadata.metaLine, the "WBS 1900 | PROPOSED | note" line used on the issued sheets

/** @typedef {{ key: string, label: string, fill: string, stroke: string, ink: string, aci: number }} StatusStyle */

/** Fill / border / text colours per status. `aci` is the nearest AutoCAD colour index for the DXF layer. */
export const STATUS_STYLES = Object.freeze({
  PROPOSED: { label: 'PROPOSED', fill: '#dbeafe', stroke: '#2563eb', ink: '#1d4ed8', aci: 5 },
  REQUIRED_NEW: { label: 'REQUIRED - NEW', fill: '#ffedd5', stroke: '#c2410c', ink: '#9a3412', aci: 30 },
  CONFIRM_SOURCE: { label: 'CONFIRM SOURCE', fill: '#fef9c3', stroke: '#a16207', ink: '#854d0e', aci: 2 },
  EXISTING: { label: 'EXISTING', fill: '#e2e8f0', stroke: '#475569', ink: '#334155', aci: 8 },
  SCOPE_TBC: { label: 'SCOPE TBC', fill: '#fee2e2', stroke: '#b91c1c', ink: '#991b1b', aci: 1 },
  CONDITIONAL: { label: 'CONDITIONAL', fill: '#f3e8ff', stroke: '#7e22ce', ink: '#6b21a8', aci: 6 },
  CONFIRMED: { label: 'CONFIRMED', fill: '#dcfce7', stroke: '#15803d', ink: '#166534', aci: 3 },
  FUTURE_PROVISION: { label: 'FUTURE PROVISION', fill: '#ccfbf1', stroke: '#0f766e', ink: '#115e59', aci: 4 },
  // Interface-basis chips used on the KOM-based sheets
  PROJECT_TEAM: { label: 'PROJECT TEAM', fill: '#ccfbf1', stroke: '#0f766e', ink: '#115e59', aci: 4 },
  PROPOSAL: { label: 'PROPOSAL', fill: '#f3e8ff', stroke: '#7e22ce', ink: '#6b21a8', aci: 6 },
  OPEN: { label: 'OPEN', fill: '#fee2e2', stroke: '#b91c1c', ink: '#991b1b', aci: 1 },
  RFP_TQ: { label: 'RFP / TQ', fill: '#dbeafe', stroke: '#2563eb', ink: '#1d4ed8', aci: 5 },
});

/** Alternative spellings that map to a style key. Keys here are already normalised with `statusKey`. */
const ALIASES = Object.freeze({
  EXISTING_INTERFACE: 'EXISTING',
  EXISTING_NETWORK_INTERFACE: 'EXISTING',
  EXISTING_SYSTEM: 'EXISTING',
  NEW: 'REQUIRED_NEW',
  REQUIRED: 'REQUIRED_NEW',
  TBC: 'SCOPE_TBC',
  SCOPE_TO_BE_CONFIRMED: 'SCOPE_TBC',
  NOT_IN_SCOPE_UNTIL_CONFIRMED: 'SCOPE_TBC',
  CONTRACT_BASIS: 'CONFIRMED',
  FUTURE: 'FUTURE_PROVISION',
  RFP: 'RFP_TQ',
  TQ: 'RFP_TQ',
});

/** `"Required - new"`, `"required_new"`, `" REQUIRED NEW "` -> `REQUIRED_NEW`. Non-strings give ''. */
export function statusKey(value) {
  if (typeof value !== 'string') return '';
  return value.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

/** Style key for a status word, or '' when the word is not a design status (e.g. "Active", "Conceptual"). */
export function canonicalStatus(value) {
  const key = statusKey(value);
  if (!key) return '';
  if (Object.hasOwn(STATUS_STYLES, key)) return key;
  if (Object.hasOwn(ALIASES, key)) return ALIASES[key];
  return '';
}

/** @returns {StatusStyle | null} */
export function statusStyle(key) {
  const k = canonicalStatus(key);
  return k ? { key: k, ...STATUS_STYLES[k] } : null;
}

/** Design status of one element (see the file header for the resolution order), or null. */
export function resolveElementStatus(element) {
  const md = element?.metadata && typeof element.metadata === 'object' ? element.metadata : {};
  const direct = statusStyle(md.designStatus) || statusStyle(element?.status);
  if (direct) return direct;
  if (typeof md.metaLine === 'string') {
    for (const part of md.metaLine.split('|')) {
      const found = statusStyle(part);
      if (found) return found;
    }
  }
  return null;
}
