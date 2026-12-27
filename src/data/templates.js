// Starter templates, expressed as block-diagram-hybrid-v2 projects.
// Each spec lists sheets (placement only) and a shared set of elements / connections (engineering truth).
// Cross-sheet connections automatically produce derived Off-Page Connectors (see src/core/projection.js).
import presetSymbols from '../generated/presetSymbols.json' with { type: 'json' };
import { SOURCE_REFERENCES } from './sourceReferences.js';
import { migrateToV2, SCHEMA_VERSION } from '../core/schema.js';

const PRESET_MAP = new Map(presetSymbols.map((p) => [p.id, p]));
const SOURCE_MAP = new Map(SOURCE_REFERENCES.map((r) => [r.id, r]));

// Node tuple: [id, presetId, tag, sheetId, x, y]. Edge tuple: [id, from, to, tag, medium, service, color].
// OPC overrides: [opcKey, sheetId, x, y] (visual position only; the OPCs themselves are derived).
export const TEMPLATE_SPECS = {
  PAGA: {
    label: 'BOTB PAGA',
    meta: { project: 'BOTB TELECOM', documentNo: '2270-8540-80-O002-0010-STARTER', revision: 'A', title: 'IN-PLANT VOICE PAGING SYSTEM - SOURCE-BASED STARTER' },
    sourceRefs: ['PAGA-BOTB', 'PAGA-SRU4'],
    sheets: [
      { id: 'SH-01', title: 'PAGA - CONTROL / TELECOM ROOM' },
      { id: 'SH-02', title: 'PAGA - FIELD DISTRIBUTION' },
    ],
    zones: [
      { id: 'zone-control', sheetId: 'SH-01', label: 'CONTROL / TELECOM ROOM', x: 70, y: 80, width: 920, height: 640 },
      { id: 'zone-field', sheetId: 'SH-02', label: 'FIELD DISTRIBUTION', x: 70, y: 80, width: 1500, height: 640 },
    ],
    nodes: [
      ['OAP', 'PRESET-S.2.4', 'OPERATOR ACCESS PANEL', 'SH-01', 140, 340],
      ['MC-A', 'PRESET-S.2.1', 'PAGA MAIN CABINET A', 'SH-01', 440, 180],
      ['MC-B', 'PRESET-S.2.1', 'PAGA MAIN CABINET B', 'SH-01', 440, 500],
      ['JB-A', 'PRESET-S.2.10', 'DISTRIBUTION JB - A', 'SH-02', 400, 180],
      ['JB-B', 'PRESET-S.2.10', 'DISTRIBUTION JB - B', 'SH-02', 400, 500],
      ['SPK-A', 'PRESET-S.2.8', 'WP HORN SPEAKERS - A', 'SH-02', 760, 180],
      ['SPK-B', 'PRESET-S.2.8', 'WP HORN SPEAKERS - B', 'SH-02', 760, 500],
      ['HSS', 'PRESET-S.2.13', 'INTERCOM / HSS', 'SH-02', 1180, 180],
      ['BCN', 'PRESET-S.2.16', 'FLASHING BEACON', 'SH-02', 1180, 500],
    ],
    edges: [
      ['P-A1', 'MC-A', 'JB-A', 'GROUP A CIRCUIT', 'Speaker Cable', 'PAGA', '#15803d'],
      ['P-A2', 'JB-A', 'SPK-A', 'GROUP A FIELD', 'Speaker Cable', 'PAGA', '#15803d'],
      ['P-B1', 'MC-B', 'JB-B', 'GROUP B CIRCUIT', 'Speaker Cable', 'PAGA', '#0f766e'],
      ['P-B2', 'JB-B', 'SPK-B', 'GROUP B FIELD', 'Speaker Cable', 'PAGA', '#0f766e'],
      ['P-OAP', 'OAP', 'MC-A', 'OPERATOR INTERFACE', 'Vendor / LAN Cable', 'Operator Interface', '#2563eb'],
      ['P-HSS', 'MC-A', 'HSS', 'INTERCOM CIRCUIT', 'Intercom Cable', 'Handset / Intercom', '#ea580c'],
      ['P-BCN', 'MC-B', 'BCN', 'BEACON CIRCUIT', 'Beacon Cable', 'Visual Alarm', '#dc2626'],
    ],
    opcLayouts: [
      ['OPC:P-A1:OUT', 'SH-01', 720, 170],
      ['OPC:P-HSS:OUT', 'SH-01', 720, 250],
      ['OPC:P-B1:OUT', 'SH-01', 720, 490],
      ['OPC:P-BCN:OUT', 'SH-01', 720, 570],
      ['OPC:P-A1:IN', 'SH-02', 120, 190],
      ['OPC:P-B1:IN', 'SH-02', 120, 510],
      ['OPC:P-HSS:IN', 'SH-02', 920, 330],
      ['OPC:P-BCN:IN', 'SH-02', 920, 410],
    ],
  },
  PCCTV: {
    label: 'PCCTV',
    meta: { project: 'BOTB TELECOM', documentNo: '2270-8540-80-O002-0013-STARTER', revision: 'A', title: 'PROCESS CCTV - SOURCE-BASED STARTER' },
    sourceRefs: ['PCCTV'],
    sheets: [{ id: 'SH-01', title: 'PROCESS CCTV' }],
    zones: [
      { id: 'zone-ccr', sheetId: 'SH-01', label: 'CCR / SECURITY / TELECOM ROOM', x: 70, y: 80, width: 640, height: 540 },
      { id: 'zone-cctv-field', sheetId: 'SH-01', label: 'PROCESS CCTV FIELD', x: 760, y: 80, width: 820, height: 540 },
    ],
    nodes: [
      ['MAIN', 'PRESET-S.10.1', 'CCTV MAIN CABINET', 'SH-01', 170, 220],
      ['SRV', 'PRESET-S.10.16', 'VMS / CCTV SERVERS', 'SH-01', 430, 180],
      ['WS', 'PRESET-S.10.4', 'CCTV WORKSTATION', 'SH-01', 430, 390],
      ['CAB', 'PRESET-S.8.3', 'FIELD CCTV / PoE CABINET', 'SH-01', 860, 290],
      ['FIX', 'PRESET-S.8.5', 'FIXED IP CAMERAS', 'SH-01', 1180, 180],
      ['PTZ', 'PRESET-S.10.11', 'PTZ IP CAMERAS', 'SH-01', 1180, 390],
    ],
    edges: [
      ['C-FIX', 'FIX', 'CAB', 'CAT6 / PoE', 'CAT6 / PoE', 'CCTV', '#15803d'],
      ['C-PTZ', 'PTZ', 'CAB', 'CAT6 / PoE', 'CAT6 / PoE', 'CCTV', '#15803d'],
      ['C-FO', 'CAB', 'MAIN', 'FIBER UPLINK', 'Fiber Optic', 'CCTV Backbone', '#2563eb'],
      ['C-SRV', 'MAIN', 'SRV', 'CCTV LAN', 'Ethernet', 'Video Management', '#2563eb'],
      ['C-WS', 'SRV', 'WS', 'CLIENT / VMS LAN', 'Ethernet', 'Monitoring', '#2563eb'],
    ],
    opcLayouts: [],
  },
  ITVOICE: {
    label: 'IT / Voice',
    meta: { project: 'BOTB TELECOM', documentNo: '2270-8540-80-O002-0015-STARTER', revision: 'A', title: 'IT / VOICE NETWORK - SOURCE-BASED STARTER' },
    sourceRefs: ['IPTEL-DATA', 'IT-FOC-1', 'IT-FOC-2'],
    sheets: [{ id: 'SH-01', title: 'IT / VOICE NETWORK' }],
    zones: [
      { id: 'zone-core', sheetId: 'SH-01', label: 'MAIN TELECOM / CORE', x: 70, y: 80, width: 680, height: 540 },
      { id: 'zone-dist', sheetId: 'SH-01', label: 'BUILDING / DISTRIBUTION', x: 800, y: 80, width: 780, height: 540 },
    ],
    nodes: [
      ['FOPP', 'PRESET-S.1.1.1.9.2', '48-PORT FIBER PATCH PANEL', 'SH-01', 170, 220],
      ['CORE', null, 'CORE / AGGREGATION SWITCH', 'SH-01', 460, 220],
      ['ACC', 'PRESET-S.1.1.1.3.1', '24-PORT ACCESS SWITCH', 'SH-01', 900, 220],
      ['UPP', 'PRESET-S.1.1.1.10.1', '24-PORT UTP PATCH PANEL', 'SH-01', 1190, 220],
      ['GW', 'PRESET-S.1.2.5', 'VoIP GATEWAY', 'SH-01', 900, 420],
      ['PHONE', 'PRESET-S.1.2.1', 'VoIP TELEPHONES', 'SH-01', 1190, 420],
    ],
    edges: [
      ['I-FO', 'FOPP', 'CORE', 'FIBER BACKBONE', 'Fiber Optic', 'IT / Voice', '#2563eb'],
      ['I-UP', 'CORE', 'ACC', 'DISTRIBUTION UPLINK', 'Fiber / Ethernet', 'Data Network', '#2563eb'],
      ['I-PP', 'ACC', 'UPP', 'HORIZONTAL LAN', 'CAT6A', 'Structured Cabling', '#15803d'],
      ['I-TEL', 'UPP', 'PHONE', 'VoIP OUTLETS', 'CAT6A', 'Telephone', '#15803d'],
      ['I-GW', 'ACC', 'GW', 'VoIP GATEWAY LAN', 'Ethernet', 'Telephone', '#ea580c'],
    ],
    opcLayouts: [],
  },
};

export const TEMPLATE_KEYS = Object.keys(TEMPLATE_SPECS);

/**
 * Build a normalised block-diagram-hybrid-v2 project for a starter template.
 * @param {string} key  PAGA | PCCTV | ITVOICE
 */
export function buildTemplateProject(key) {
  const spec = TEMPLATE_SPECS[key];
  if (!spec) throw new RangeError(`Unknown template "${key}".`);
  const primary = SOURCE_MAP.get(spec.sourceRefs[0])?.documentNo || '';
  const sheets = spec.sheets.map((s, i) => ({
    id: s.id,
    sheetNo: s.id,
    title: s.title,
    paperSize: 'A1',
    revision: spec.meta.revision,
    titleBlock: {},
    elementLayouts: {},
    zoneLayouts: {},
    edgeWaypoints: {},
    opcLayouts: {},
    notes: [],
    _index: i,
  }));
  const sheetById = new Map(sheets.map((s) => [s.id, s]));

  const elements = spec.nodes.map(([id, presetId, tag, sheetId, x, y]) => {
    const preset = presetId ? PRESET_MAP.get(presetId) : null;
    const meta = preset?.metadata || {};
    sheetById.get(sheetId).elementLayouts[id] = { x, y, scale: 1 };
    return {
      id,
      tag,
      presetId: presetId || '',
      materialId: meta.materialId || '',
      deviceType: preset ? 'Preset Symbol' : 'Network Core',
      description: meta.description || tag,
      quantity: 1,
      status: 'Active',
      subsystem: meta.subsystem || '',
      category: meta.category || '',
      layer: meta.layer || '',
      sourceRef: primary,
      metadata: { ...meta, sourceRef: primary },
    };
  });

  const zones = spec.zones.map((z) => {
    sheetById.get(z.sheetId).zoneLayouts[z.id] = { x: z.x, y: z.y, w: z.width, h: z.height };
    return { id: z.id, label: z.label, description: z.label };
  });

  const connections = spec.edges.map(([id, from, to, tag, medium, service, color]) => ({
    id,
    tag,
    fromElementId: from,
    toElementId: to,
    medium,
    service,
    status: 'Connected',
    sourceRef: primary,
    lineStyle: 'solid',
    lineColor: color,
    lineWidth: 2.5,
  }));

  for (const [opcKey, sheetId, x, y] of spec.opcLayouts) sheetById.get(sheetId).opcLayouts[opcKey] = { x, y };
  for (const sheet of sheets) delete sheet._index;

  const { project } = migrateToV2({
    schemaVersion: SCHEMA_VERSION,
    db: {
      revision: 1,
      meta: { ...spec.meta, client: 'PROJECT CLIENT', contractor: 'ENGINEERING CONTRACTOR' },
      elements,
      connections,
      zones,
      sourceRefs: [...spec.sourceRefs],
    },
    sheets,
  });
  return project;
}
