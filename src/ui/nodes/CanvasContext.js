import { createContext } from 'react';

const noop = () => {};

/**
 * Callbacks the canvas hands to nodes / edges without putting functions into React Flow node data
 * (projection output stays plain, serialisable data).
 */
export const CanvasActionsContext = createContext({
  onJumpToSheet: noop, // (remoteSheetId, remoteElementId)
  onResizeEnd: noop, // (nodeId, nodeType, { x, y, width, height })
  onCommitWaypoints: noop, // (connectionId, vertices)
});
