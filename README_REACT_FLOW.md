# React Flow migration

This repository now contains a React + React Flow implementation beside the existing single-file HTML editor. The legacy editor remains available as `Telecom_Block_Diagram_Maker_CAD_Editing_V19.html` while the interaction layer is migrated incrementally.

## Run

```bash
npm install
npm run dev
```

Production build:

```bash
npm run build
```

## Implemented in the React editor

- React Flow canvas with pan, zoom, fit, MiniMap and grid backgrounds.
- 8 connection handles per telecom node using loose connection mode.
- Existing preset symbol catalog extracted from the legacy V19/V20 editor during dev/build.
- Drag/drop and double-click symbol placement.
- Multi-selection, marquee selection, keyboard deletion, node resize and snap-to-grid.
- Source-based PAGA, PCCTV and IT/Voice starter diagrams.
- Draw, Material, Annotate, View, and Setup tool strips for connection creation, zones, annotations, deletion, routing, duplicate, pan/zoom, grid, import/export, and project actions.
- Custom material creation with engineering metadata, built-in symbol templates, rectangle/ellipse/line/freehand drawing, and sanitized SVG import.
- Cable editing for label, medium, service, status, source, color, line type, width, and draggable route bends; links can be deleted from the property panel or keyboard.
- Device and zone property editing with engineering metadata and source references.
- Diagram register and CSV export.
- Legacy-compatible JSON export: old-format `nodes`, `links`, `zones`, `notes` remain top-level; React Flow state is stored under `reactFlow`.
- Import of both legacy project JSON and React Flow project JSON.
- Local autosave and undo/redo snapshots.
- Basic validation for duplicate tags, broken connections, orphan devices and missing source references.

## Deliberately retained in the legacy editor during migration

- Existing PDF/SVG/DXF drawing export engine.
- Exact V19 CAD route-grip behavior and advanced PDF/SVG/DXF drawing export remain available in the legacy editor.

These should be ported after React Flow editing parity is validated so export and CAD behavior are not regressed by the UI migration.
