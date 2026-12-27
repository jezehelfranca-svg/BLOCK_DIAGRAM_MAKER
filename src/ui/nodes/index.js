import TelecomNode from './TelecomNode.jsx';
import ZoneNode from './ZoneNode.jsx';
import NoteNode from './NoteNode.jsx';
import OpcNode from './OpcNode.jsx';
import JunctionNode from './JunctionNode.jsx';

export {
  TelecomNode, ZoneNode, NoteNode, OpcNode, JunctionNode,
};
export { CanvasActionsContext } from './CanvasContext.js';

/** Stable object (defined once) as React Flow requires. */
export const nodeTypes = {
  telecom: TelecomNode, zone: ZoneNode, note: NoteNode, opc: OpcNode, junction: JunctionNode,
};
