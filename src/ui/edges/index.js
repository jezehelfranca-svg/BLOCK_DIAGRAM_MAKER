import SchematicEdge from './SchematicEdge.jsx';

export { SchematicEdge };
export { EdgeRoutingContext } from './EdgeRoutingContext.js';
export { ceilHundredths, formatLengthM } from './format.js';

/**
 * Stable object (defined once) as React Flow requires. The projection tags every edge `editable`
 * (kept for saved-project compatibility); `schematic` is the canonical name.
 */
export const edgeTypes = { schematic: SchematicEdge, editable: SchematicEdge };
