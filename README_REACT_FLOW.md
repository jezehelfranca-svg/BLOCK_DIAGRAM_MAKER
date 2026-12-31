# HEC Telecom Block Diagram Studio (React Flow hybrid)

A React + React Flow engineering studio for telecom block diagrams. A single canonical database drives multiple drawing sheets, an Ultimate MTO bridge, engineering grids and four vector/text export formats. It ships as a normal Vite build **and** as one self-contained offline HTML file that runs from `file://` with no network. The legacy single-file editor (`Telecom_Block_Diagram_Maker_CAD_Editing_V19.html`) is retained alongside it.

## Commands

```bash
npm install
npm run dev                          # Vite dev server
npm test                             # node --test tests/*.test.mjs (includes the 500-device stress test)
npm run build                        # vite build (runs extract-presets first) -> dist/
npm run build:offline                # build + single-file offline bundle
node scripts/smoke-browser.mjs       # headless Chrome/Edge smoke test of dist/ and the offline file://
```

Run `npm test && npm run build && npm run build:offline` before declaring a change done; run the smoke script after `build:offline`.

## Architecture

### Canonical database vs. presentation sheets
- Schema `block-diagram-hybrid-v2` separates the **canonical database** (`db`: elements, connections, zones, custom materials, tag convention, `libraryRef`, MTO links) from the **presentation model** (`sheets[]`: per-sheet element/zone layouts, edge waypoints, notes, paper size, title block).
- An element exists once in `db` and is *placed* on a sheet through that sheet's `elementLayouts`. Deleting a placement never deletes the engineering record; use the Equipment Register to place or unplace.
- **Derived off-page connectors (OPCs):** a connection whose two ends sit on different sheets produces a paired `OUT` / `IN` OPC with the remote sheet number, element tag and grid reference. OPCs are computed on demand and never stored, so they cannot drift from the database.
- Legacy V19 and `block-diagram-react-flow-v1` projects are migrated on import; the legacy shape can still be exported.

### Unified material / symbol catalogue
- One catalogue merges the vendored **Ultimate MTO core library** (`src/data/mtoCoreLibrary.json`, `ultimate-mto-telecom` **revision 3**, 78 materials), the **261 BOQ preset symbols** extracted from the legacy editor, and project custom materials.
- `libraryRef` is **no-downgrade**: an older revision never replaces a newer one.
- Tags follow **`tagConvention` v2**, a data-driven formatter (no `eval`), so project prefixes, zero-padding and return suffixes are configurable per project.
- `mtoCoreLibrary.json` is a vendored snapshot: re-vendor from the source repo and update `librarySha256` / `sourceCommit` in `src/data/mtoContractMeta.json`; do not hand-edit it.

### Ultimate MTO bidirectional bridge (MTO Bridge dialog)
- **Import** an MTO project as a new multi-sheet diagram. Devices are grouped by zone, tiered, and paginated across sheets automatically.
- **Compare & Reconcile** the current diagram with an MTO file and apply per-item decisions.
- **D-024 / D-025 Cable Schedule CSV** with the headers `Cable No.`, `From`, `To`, `Cable Type`, `OD (mm)`, `Route`, `Qty`.
- **Logical Seed JSON** for round-tripping back to MTO: no coordinates and no lengths are fabricated.
- **Keep the drawn positions** (tick the box in Compare & Reconcile, or call `buildProjectFromMto(parsed, { placement: 'mto' })`): one MTO page becomes one sheet and every block, bend, note and closure stays where it was drawn (MTO pixels x `flowPerPixel`, default 0.5). The sheet grows to A0 or shrinks the scale when the page is too big, and says so in the warnings. The default `placement: 'auto'` is unchanged.
- **Ultimate MTO Placed JSON** (Export dialog, JSON): writes a placed master the MTO app can open: card centres as point takeoffs on their page, cables as paths along the drawn route, splice closures on their cable, block outlines as `wbsZones`, and the labels as text annotations. Pick the previous master as the base file to keep its drawing source, calibration, estimator snapshots, history, materials and symbols. Cables that join two sheets cannot sit on one MTO page, so they are listed in the warnings and left out. Lengths are never invented (`physicalValue: null`); without a base file the result is uncalibrated.

### Sheet readability (all exporters and the canvas)
- **Status colours:** `metadata.designStatus`, `element.status`, or the middle part of `metaLine` ("WBS 1900 | PROPOSED | note") tints the card and adds a status line. The Export dialog draws a legend for the statuses present (tick **Status legend**).
- **Splice closures:** an element with `metadata.spliceOnLink` (and `atNode`), or the description "Splice closure on X at Y", is drawn as a small yellow square on its cable near the device end, not as a card. Validation no longer flags such closures as orphan or unplaced.
- **Route corridors:** a `ROUTE_CORRIDOR` element with at most two cables (or any element with `metadata.drawAs: 'line'`) is drawn as the line itself with its name, without a symbol or card. Untick **Draw as a line only** in the Properties panel (or set `drawAs: 'card'`) to bring the card back. It stays in the registers and the MTO export.
- **Link labels:** the cable tag is placed by a deterministic search along its own run and scored against other labels, cards, notes, closures, the title block and the legend. Dense bundles stack above and below the line.

- Contract invariants: point tags live in `metadata.tagName`; `projectZones` are plain strings; `wbsZones` are polygons; `routeAllowanceLength` is kept apart from `routeVerticalLength`; paths link endpoints with `linkedFromId` / `linkedToId`. Calibration is `{ pixelsPerUnit, unit }`, and `pixelsPerUnit: 0` (unit `px`) means **uncalibrated**: physical lengths are `null` and pixel counts are never reported as real-world lengths.

### Engineering grids, calculators and consistency checking
- **Register** opens four bidirectional Engineering Grids: Equipment Register, Cable & Circuit Schedule, OPC Cross-Reference and BOQ Roll-up. Edits write back to the canonical database.
- **Cardinal Rounding Rule:** full precision is stored; values are rounded **up once**, only at display/export time (hundredths for the fields in `mtoContractMeta.json` → `cardinalRounding.hundredthFields`), with a `1e-9` epsilon before the ceiling. Rounded values are never re-rounded or summed.
- **PAGA loop and PoE budget calculators** feed the BOQ and the QA rules.
- **Consistency Checker** (the **Validation** drawer): duplicate tags, broken/orphan connections, missing source references, PAGA/PoE findings; selecting a finding jumps to its sheet and selects the item.

### Exports (Export… dialog)
| Format | Notes |
| --- | --- |
| Native vector **SVG** | One standalone drawing per sheet, colour or monochrome, sanitised symbol artwork |
| **Vector PDF 1.4** | All sheets plus schedules, no embedded fonts, no CDNs |
| **Layered AutoCAD DXF** (`AC1009`) | R12 layers by subsystem/category, tiled model space |
| **Hardened CSV** | Equipment, cable, OPC, BOQ and D-024 registers; formula-injection neutralised, RFC 4180 quoting |
| JSON | Hybrid v2 project (lossless), MTO logical seed, Ultimate MTO placed master, legacy V19 |

### Offline bundle
`npm run build:offline` inlines the Vite CSS and JS (base64-encoded so the HTML parser never sees script text) into `Telecom_Block_Diagram_Maker_ReactFlow_Offline.html` and sets the title to `HEC Telecom Block Diagram Studio - Offline`. Before writing the file the script enforces and reports:
- bundle size strictly **under 3.5 MB** (if the inline legacy-editor copy would break the cap it is omitted and the app falls back to the sibling link);
- **zero** CDN / web-font / remote-CSS references and no `src=` / `href=` pointing to `assets/`;
- exactly one closing script tag.

## Verification

- `tests/perf-stress.test.mjs` generates a synthetic **500-device / 650-cable** MTO project and runs the whole pipeline in Node (`parseMtoProject` → `buildProjectFromMto` → `projectSheetToFlow` → `validateProject` → `computeBoqSummary` → SVG → PDF → DXF → D-024 CSV). It asserts completion in **under 3000 ms**, exact element/cable counts, multiple sheets with paired OPCs, and valid output from all four exports.
- `node scripts/smoke-browser.mjs` (zero dependencies; needs Node 22 and Chrome or Edge) drives a headless browser over the CDP and checks, in both modes, that the title renders, `SH-01`/`SH-02` tabs exist and switch, **Register** shows the four grid tabs, **Validation**, **MTO Bridge** and **Export…** open, and no uncaught exception or `console.error` occurs.
  - **(A)** the built `dist/` served over `http://127.0.0.1:<port>/`;
  - **(B)** the offline HTML opened via `file://` with every non-`file:`/`data:`/`blob:` request aborted, proving it runs fully offline.
  - Browser lookup: `MTO_BROWSER_PATH`, then the default Chrome / Edge install paths. Exit codes: `0` pass, `1` failure, `2` no browser (or no build output) found.

## Branding

No third-party trademarked names or assets are used in code, UI, symbols, fixtures or exports; only open formats (SVG, JSON, CSV, PDF, DXF) are used.
