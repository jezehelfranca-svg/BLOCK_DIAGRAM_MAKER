# AGENTS.md — HEC Telecom Block Diagram Studio

## Governance (NEXUS)
- This project follows the NEXUS constitution in `nexus-swarm-core/AGENTS.base.md`. Where this file is silent, that document applies.
- **Neon** (Gemini) is the read-only architect: it reviews diffs, reruns tests, and commits.
- **Claude Code** (`claude -p`) is the sole writer for the working tree. It edits only the paths listed in the task's RBAC scope and never runs `git commit`, `git push`, `git reset`, `git checkout`, or deletes files.

## Project
- **Name:** HEC Telecom Block Diagram Studio.
- **Branding rule:** no trademarked third-party names or assets in code, UI, symbols, fixtures, or exports. Use open standards only (e.g. SVG, JSON, CSV, DXF/open CAD layer conventions).

## Module lanes
| Lane | Purpose |
| --- | --- |
| `src/core/**` | Project model, normalization, shared utilities |
| `src/mto/**` | MTO engine: calibration, takeoffs, routing, schedules |
| `src/export/**` | CSV / JSON / report exporters |
| `src/ui/**` | React Flow UI components |
| `tests/**` | `node:test` suites and fixtures |
| `scripts/**` | Build and bundling scripts |

A task may only touch the lanes (or explicit paths) named in its brief. If a change outside the scope is required, stop and explain instead of editing.

## Cardinal Rounding Rule
- Store **full precision** in the database / project model. Never round stored values.
- **Round up once**, only at display or export time, to the field's precision (hundredths for the fields in `src/data/mtoContractMeta.json` → `cardinalRounding.hundredthFields`).
- Use the epsilon `1e-9` before ceiling to avoid float noise (e.g. `Math.ceil(v * 100 - 1e-9) / 100`).
- Never round an already-rounded value and never sum rounded values; sum at full precision, then round once.

## Ultimate MTO contract invariants
Source of truth: `src/data/mtoCoreLibrary.json` (vendored snapshot) and `src/data/mtoContractMeta.json` (provenance, SHA-256, headers).
- Point takeoffs carry the tag in `metadata.tagName`.
- `projectZones` is an array of **plain strings**.
- `wbsZones` are **polygons** (point lists), not strings.
- `routeAllowanceLength` is a first-class path field (alongside `routeVerticalLength`), preserved on round-trip.
- `libraryRef` is **no-downgrade**: never replace a newer `revision` with an older one; the vendored library is `ultimate-mto-telecom` revision 3.
- Path takeoffs link endpoints with `linkedFromId` / `linkedToId`.
- Calibration is `{ pixelsPerUnit, unit }`; `pixelsPerUnit: 0` (unit `px`) means uncalibrated and must never produce real-world lengths.
- **D-024 / D-025 Cable Schedule CSV** headers, in order: `Cable No.`, `From`, `To`, `Cable Type`, `OD (mm)`, `Route`, `Qty`.
- Placed export (`src/mto/placedExporter.js`) writes `physicalValue: null` and keeps a base master's drawing source, calibration, snapshots and history. Placed import (`placement: 'mto'`) is the only path that reads MTO pixel positions; the default import still ignores them.
- Do not hand-edit `mtoCoreLibrary.json`; re-vendor from the source repo and update `librarySha256` / `sourceCommit`.

## Verification commands
```
npm test               # node --test tests/*.test.mjs
npm run build          # vite build (runs extract-presets first)
npm run build:offline  # build + single-file offline bundle
```
Run all three before reporting a task complete: `npm test && npm run build && npm run build:offline`.

## Constraints
- No new npm dependencies without explicit approval.
- No `TODO` stubs or mock responses in production code paths.
- Surgical edits; do not rewrite whole files to patch a bug.
