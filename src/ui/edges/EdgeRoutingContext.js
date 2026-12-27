import { createContext } from 'react';

const EMPTY_JUMPERS = new Map();
const noop = () => {};

/**
 * Shared between the canvas and every SchematicEdge:
 *  - edges `register` their rendered polyline (the canvas turns them into line-crossing jumpers),
 *  - edges read their own hops from `jumpers` (edge id -> hops),
 *  - `routeEdit` shows the route grips on every edge that has bends, not only the selected one.
 */
export const EdgeRoutingContext = createContext({
  jumpers: EMPTY_JUMPERS,
  register: noop, // (edgeId, { id, points, source, target, sig })
  unregister: noop, // (edgeId)
  routeEdit: false,
});
