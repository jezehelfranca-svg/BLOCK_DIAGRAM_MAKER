// Starter templates, expressed as block-diagram-hybrid-v2 projects.
// Each spec lists sheets (placement only) and a shared set of elements / connections (engineering truth).
// Cross-sheet connections automatically produce derived Off-Page Connectors (see src/core/projection.js).
import presetSymbols from '../generated/presetSymbols.json' with { type: 'json' };
import { SOURCE_REFERENCES } from './sourceReferences.js';
import { migrateToV2, SCHEMA_VERSION } from '../core/schema.js';

const PRESET_MAP = new Map(presetSymbols.map((p) => [p.id, p]));
const SOURCE_MAP = new Map(SOURCE_REFERENCES.map((r) => [r.id, r]));

// Node tuple: [id, presetId, tag, sheetId, x, y]. Edge tuple: [id, from, to, tag, medium, service, color, cable].
// `cable` carries the Cable MTO metadata: { cableType, cores, panelCircuit, subcircuitId, metadata }. cableOdMm and
// designLengthM stay null: no vendor OD or uncalibrated length is ever invented here, and the cable specs below are
// provisional design intent to be confirmed against the project cable specification.
// OPC overrides: [opcKey, sheetId, x, y] (visual position only; the OPCs themselves are derived).

/** Shared Cable MTO metadata block; `extra` wins over the defaults. */
const cableMeta = (base, extra) => ({
  quantity: 1, slackM: 3, wastePct: 10, armourType: 'Unarmoured', fireRating: 'LSZH', ...base, ...extra,
});

/** PAGA speaker cable per network (A and B are segregated): library keys PAGA.CBL.SPEAKER-PROV-A / -B, 2C x 2.5 mm2. */
const pagaSpeaker = (network, { subcircuitId, ...extra }) => ({
  cableType: `PAGA SPEAKER CABLE "${network}" - 2C x 2.5 mm2 (PROVISIONAL)`,
  cores: 2,
  panelCircuit: network === 'A' ? 'C01' : 'C02',
  subcircuitId,
  metadata: cableMeta({
    materialKey: `PAGA.CBL.SPEAKER-PROV-${network}`,
    subsystem: 'PAGA',
    conductorSpec: '2C x 2.5 mm2',
    routeClass: 'ELV',
    voltageRating: '100V Line',
    fireRating: 'IEC 60331 Fire Resistant',
    cadLayer: `E-PA-CABL-NET${network}`,
    slackM: 1,
    wastePct: 5,
  }, extra),
});

/** Copper (Cat 6 / 6A, 4-pair U/UTP) link. */
const utpLink = (subsystem, materialKey, cableType, extra) => ({
  cableType,
  cores: 8,
  metadata: cableMeta({
    materialKey, subsystem, conductorSpec: '4-pair U/UTP', routeClass: 'Telecom', voltageRating: 'ELV (<50V)', cadLayer: 'E-TC-CABL-ISP', terminationFrom: 'Rack Patch Panel', terminationTo: 'Rack Patch Panel',
  }, extra),
});
const CAT6 = 'Cat 6 U/UTP 4-pair Cable (ISO/IEC 11801 Class E)';
const CAT6A = 'Cat 6A UTP Horizontal Cable';

/** Fibre link; the fibre count is left unknown (cores null) until confirmed. */
const fiberLink = (subsystem, materialKey, cableType, conductorSpec, extra) => ({
  cableType,
  cores: null,
  metadata: cableMeta({
    materialKey, subsystem, conductorSpec, routeClass: 'Fiber', voltageRating: 'Optical', armourType: 'Non-Metallic', cadLayer: 'E-TC-CABL-FOC', terminationFrom: 'Rack Patch Panel', terminationTo: 'Rack Patch Panel', slackM: 5,
  }, extra),
});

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
      // P-A1 keeps its legacy tag because tests/projection.test.mjs asserts it; its cable tag PAGA-CBL-A01 is held in
      // metadata.cableTag until that test follows the rename.
      ['P-A1', 'MC-A', 'JB-A', 'GROUP A CIRCUIT', 'Speaker Cable', 'PAGA', '#15803d', pagaSpeaker('A', {
        subcircuitId: 'S01', cableTag: 'PAGA-CBL-A01', terminationFrom: 'Panel Terminal', terminationTo: 'JB Terminal', wbsCode: 'PAGA.A.DIST', remarks: 'Network A outgoing feeder, main cabinet to distribution JB.',
      })],
      ['P-A2', 'JB-A', 'SPK-A', 'PAGA-CBL-A02', 'Speaker Cable', 'PAGA', '#15803d', pagaSpeaker('A', {
        subcircuitId: 'S02', terminationFrom: 'JB Terminal', terminationTo: 'Device Cable Gland', wbsCode: 'PAGA.A.FIELD', remarks: 'Network A field run to weatherproof horn speakers.',
      })],
      ['P-B1', 'MC-B', 'JB-B', 'PAGA-CBL-B01', 'Speaker Cable', 'PAGA', '#0f766e', pagaSpeaker('B', {
        subcircuitId: 'S01', terminationFrom: 'Panel Terminal', terminationTo: 'JB Terminal', wbsCode: 'PAGA.B.DIST', remarks: 'Network B outgoing feeder, main cabinet to distribution JB (segregated from Network A).',
      })],
      ['P-B2', 'JB-B', 'SPK-B', 'PAGA-CBL-B02', 'Speaker Cable', 'PAGA', '#0f766e', pagaSpeaker('B', {
        subcircuitId: 'S02', terminationFrom: 'JB Terminal', terminationTo: 'Device Cable Gland', wbsCode: 'PAGA.B.FIELD', remarks: 'Network B field run to weatherproof horn speakers.',
      })],
      ['P-OAP', 'OAP', 'MC-A', 'PAGA-CBL-OAP01', 'Vendor / LAN Cable', 'Operator Interface', '#2563eb', utpLink('PAGA', 'STD.CBL.UTP-CAT6', CAT6, {
        terminationFrom: 'Outlet / Faceplate', wbsCode: 'PAGA.OAP', remarks: 'Operator access panel LAN; vendor interface cable to be confirmed.',
      })],
      ['P-HSS', 'MC-A', 'HSS', 'PAGA-CBL-HSS01', 'Intercom Cable', 'Handset / Intercom', '#ea580c', {
        cableType: 'PAGA HSS / INTERCOM HOME-RUN CABLE - VENDOR TBD',
        cores: null,
        metadata: cableMeta({
          materialKey: 'PAGA.CBL.HSS-HOMERUN', subsystem: 'PAGA', conductorSpec: '', routeClass: 'ELV', voltageRating: 'ELV (<50V)', fireRating: 'IEC 60332-3 Flame Retardant', cadLayer: 'E-TC-CABL-HSS', slackM: 1, wastePct: 5, terminationFrom: 'Panel Terminal', terminationTo: 'JB Terminal', wbsCode: 'PAGA.HSS', remarks: 'Handset / intercom home-run; conductor count pending vendor selection.',
        }),
      }],
      ['P-BCN', 'MC-B', 'BCN', 'PAGA-CBL-BCN01', 'Beacon Cable', 'Visual Alarm', '#dc2626', {
        cableType: 'Fire Resistant Beacon Cable (IEC 60331)',
        cores: null,
        metadata: cableMeta({
          subsystem: 'PAGA', conductorSpec: '', routeClass: 'ELV', voltageRating: '24VDC', fireRating: 'IEC 60331 Fire Resistant', cadLayer: 'E-PA-CABL-BCN', slackM: 1, wastePct: 5, terminationFrom: 'Panel Terminal', terminationTo: 'Device Cable Gland', wbsCode: 'PAGA.BCN', remarks: 'Visual alarm beacon supply; conductor count pending vendor selection.',
        }),
      }],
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
      ['C-FIX', 'FIX', 'CAB', 'CCTV-UTP-001', 'CAT6 / PoE', 'CCTV', '#15803d', utpLink('PCCTV', 'STD.CBL.UTP-CAT6', CAT6, {
        terminationFrom: 'Device Cable Gland', terminationTo: 'Rack Patch Panel', wbsCode: 'CCTV.FIELD.FIX', remarks: 'Fixed IP camera PoE drop to the field CCTV cabinet.',
      })],
      ['C-PTZ', 'PTZ', 'CAB', 'CCTV-UTP-002', 'CAT6 / PoE', 'CCTV', '#15803d', utpLink('PCCTV', 'STD.CBL.UTP-CAT6', CAT6, {
        terminationFrom: 'Device Cable Gland', terminationTo: 'Rack Patch Panel', wbsCode: 'CCTV.FIELD.PTZ', remarks: 'PTZ IP camera PoE drop to the field CCTV cabinet.',
      })],
      ['C-FO', 'CAB', 'MAIN', 'CCTV-FOC-001', 'Fiber Optic', 'CCTV Backbone', '#2563eb', fiberLink('PCCTV', 'STD.CBL.FIBER-SM-OS2', 'Single-mode Fiber Optic Cable (OS2, ISO/IEC 11801)', 'OS2 single-mode', {
        terminationFrom: 'Splice / Closure', wbsCode: 'CCTV.BACKBONE', remarks: 'Field CCTV cabinet uplink to the main cabinet; fibre count to be confirmed.',
      })],
      ['C-SRV', 'MAIN', 'SRV', 'CCTV-LAN-001', 'Ethernet', 'Video Management', '#2563eb', utpLink('PCCTV', 'SCS.CBL.CAT6A-UTP', CAT6A, {
        wbsCode: 'CCTV.CCR.SRV', remarks: 'Main cabinet to VMS / CCTV servers (in-room patching).',
      })],
      ['C-WS', 'SRV', 'WS', 'CCTV-LAN-002', 'Ethernet', 'Monitoring', '#2563eb', utpLink('PCCTV', 'SCS.CBL.CAT6A-UTP', CAT6A, {
        wbsCode: 'CCTV.CCR.WS', remarks: 'VMS servers to CCTV workstation (in-room patching).',
      })],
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
      ['I-FO', 'FOPP', 'CORE', 'IT-FOC-001', 'Fiber Optic', 'IT / Voice', '#2563eb', fiberLink('DAT', 'OSP.CBL.FIBER-BACKBONE', 'Backbone Fiber Cable', 'OS2 single-mode', {
        cadLayer: 'U-TC-CABL-OSP', wbsCode: 'IT.BACKBONE', remarks: 'Main telecom fibre patch panel to core switch; fibre count to be confirmed.',
      })],
      ['I-UP', 'CORE', 'ACC', 'IT-FOC-002', 'Fiber / Ethernet', 'Data Network', '#2563eb', fiberLink('DAT', 'STD.CBL.FIBER-MM-OM3', 'Multimode Fiber Optic Cable (OM3/OM4, ISO/IEC 11801)', 'OM3/OM4 multimode', {
        slackM: 3, wbsCode: 'IT.DIST', remarks: 'Core to distribution switch uplink; fibre count to be confirmed.',
      })],
      ['I-PP', 'ACC', 'UPP', 'IT-UTP-001', 'CAT6A', 'Structured Cabling', '#15803d', utpLink('SCS', 'SCS.CBL.CAT6A-UTP', CAT6A, {
        wbsCode: 'IT.HORIZ', remarks: 'Access switch to UTP patch panel (horizontal LAN).',
      })],
      ['I-TEL', 'UPP', 'PHONE', 'IT-UTP-002', 'CAT6A', 'Telephone', '#15803d', utpLink('SCS', 'SCS.CBL.CAT6A-UTP', CAT6A, {
        terminationTo: 'Outlet / Faceplate', wbsCode: 'IT.TEL', remarks: 'Patch panel to VoIP telephone outlets.',
      })],
      ['I-GW', 'ACC', 'GW', 'IT-UTP-003', 'Ethernet', 'Telephone', '#ea580c', utpLink('SCS', 'SCS.CBL.CAT6A-UTP', CAT6A, {
        wbsCode: 'IT.GW', remarks: 'Access switch to VoIP gateway LAN.',
      })],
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

  const connections = spec.edges.map(([id, from, to, tag, medium, service, color, cable = {}]) => ({
    id,
    tag,
    fromElementId: from,
    toElementId: to,
    medium,
    service,
    cableType: cable.cableType || '',
    cableOdMm: null, // never invented: unknown until a datasheet value is entered
    cores: cable.cores ?? null,
    panelCircuit: cable.panelCircuit || '',
    subcircuitId: cable.subcircuitId || '',
    status: 'Connected',
    sourceRef: primary,
    lineStyle: 'solid',
    lineColor: color,
    lineWidth: 2.5,
    metadata: { ...(cable.metadata || {}), designLengthM: null }, // length unknown until measured in MTO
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
