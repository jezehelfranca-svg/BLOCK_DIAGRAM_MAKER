// Shared parsed-MTO -> project-record mappers used by autoLayout and reconcile. Pure ES module.
// Nothing here ever reads or writes MTO pixel coordinates: diagram layout is a separate concern.

import coreLibrary from '../data/mtoCoreLibrary.json' with { type: 'json' };

export const LIB_PREFIX = 'LIB:';
export const MTO_PREFIX = 'MTO:';
const LIBRARY_KEYS = new Set((coreLibrary.materials || []).map((m) => m.key));

const clone = (v) => (v === undefined ? v : structuredClone(v));
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const normalise = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

// ---------------------------------------------------------------------------
// Tier classification (deterministic, text based)
// ---------------------------------------------------------------------------
const hasWord = (haystack, words) => words.some((w) => new RegExp(`(?:^| )${w}(?: |$)`).test(haystack));
const PATCH_PANEL = ['PATCH PANEL', 'PATCHPANEL'];
const FIELD_WORDS = ['LOUDSPEAKER', 'SPEAKER', 'HORN', 'CAMERA', 'CAM', 'DOME', 'BEACON', 'STROBE', 'PHONE', 'TELEPHONE', 'READER', 'SENSOR', 'DETECTOR', 'CALL POINT'];
const TIER0_WORDS = ['CABINET', 'CAB', 'RACK', 'CORE', 'SERVER', 'SRV', 'NVR', 'VMS', 'PANEL', 'PNL'];
const TIER1_WORDS = ['SWITCH', 'JB', 'J B', 'JUNCTION BOX', 'GATEWAY', 'MEDIA CONVERTER', 'ROUTER', 'SPLITTER'];

/**
 * 0 = cabinets / racks / core / servers / panels, 1 = switches / JBs / patch panels / gateways,
 * 2 = field devices (speakers, cameras, beacons, phones, readers) and anything unrecognised.
 * @param {{ materialKey?: string, description?: string, tag?: string }} device
 */
export function classifyTier(device) {
  const hay = normalise(`${device.materialKey ?? ''} ${device.description ?? ''}`);
  if (hasWord(hay, PATCH_PANEL)) return 1;
  if (hasWord(hay, FIELD_WORDS)) return 2;
  if (hasWord(hay, TIER0_WORDS)) return 0;
  if (hasWord(hay, TIER1_WORDS)) return 1;
  return 2;
}

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------
/** Catalogue id used by `element.presetId`: built-in library key -> `LIB:<key>`, otherwise a project custom material. */
export const presetIdFor = (materialKey) => (!materialKey ? '' : `${LIBRARY_KEYS.has(materialKey) ? LIB_PREFIX : MTO_PREFIX}${materialKey}`);
export const isLibraryKey = (key) => LIBRARY_KEYS.has(key);

/** Custom material for an MTO material that the bundled library does not know. Never invents symbols. */
export function customMaterialFromMto(material) {
  const name = material.name || material.key;
  return {
    id: `${MTO_PREFIX}${material.key}`,
    name,
    libraryKey: material.key,
    viewBox: '0 0 100 100',
    svg: '',
    metadata: {
      name,
      materialId: material.key,
      subsystem: material.subsystem || (material.key.includes('.') ? material.key.split('.')[0] : 'MTO'),
      category: material.category || 'MTO',
      unit: material.unit || '',
      takeoffType: material.type || 'point',
      layer: material.layer || '',
      color: material.color || '',
      ...(material.slack !== undefined ? { slack: material.slack } : {}),
      ...(material.waste !== undefined ? { waste: material.waste } : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------
/** Fully-shaped db element (matches schema.normalizeElement output) from a parsed MTO point. */
export function elementFromMto(me, id = me.sourceId, { keepMtoMetadata = false } = {}) {
  const metadata = { mtoSourceId: me.sourceId };
  if (me.zone) metadata.zone = me.zone;
  // Diagram facts from a logical block diagram: design status, block kind, system, WBS / CWA, closure placement.
  for (const key of ['designStatus', 'nodeKind', 'system', 'wbs', 'cwa', 'spliceOnLink', 'atNode']) if (me[key]) metadata[key] = me[key];
  if (keepMtoMetadata && me.mtoMetadata) metadata.mtoMetadata = clone(me.mtoMetadata);
  if (me.elevationLabel) metadata.cableEntryElevation = me.elevationLabel;
  if (me.materialKey) metadata.materialKey = me.materialKey;
  return {
    id,
    tag: me.tag || me.sourceId,
    materialId: me.materialId || me.materialKey || '',
    presetId: presetIdFor(me.materialKey),
    deviceType: 'MTO Material',
    description: me.description || '',
    quantity: me.quantity ?? 1,
    status: (keepMtoMetadata && text(me.mtoMetadata?.status)) || 'Active',
    subsystem: me.subsystem || '',
    category: '',
    layer: '',
    elevationM: me.elevationM ?? null,
    powerW: null,
    portCount: null,
    ports: [],
    sourceRef: '',
    mtoLink: clone(me.mtoLink),
    metadata,
    _extra: {},
  };
}

/** Fully-shaped db connection (matches schema.normalizeConnection output) from a parsed MTO path. */
export function connectionFromMto(mc, fromElementId, toElementId, id = mc.sourceId, { keepMtoMetadata = false } = {}) {
  const metadata = { mtoSourceId: mc.sourceId, manualRoute: mc.manualRoute === true };
  if (mc.linkTag) metadata.linkTag = mc.linkTag;
  if (keepMtoMetadata && mc.mtoMetadata) metadata.mtoMetadata = clone(mc.mtoMetadata);
  if (mc.materialKey) metadata.materialKey = mc.materialKey;
  if (mc.routeSegmentIds?.length) metadata.routeSegmentIds = [...mc.routeSegmentIds];
  if (mc.routeVerticalM !== null && mc.routeVerticalM !== undefined) metadata.routeVerticalM = mc.routeVerticalM;
  return {
    id,
    tag: (keepMtoMetadata && mc.cableTag) || mc.tag || mc.sourceId,
    fromElementId,
    toElementId,
    fromPortId: null,
    toPortId: null,
    medium: keepMtoMetadata ? mc.medium || '' : '',
    service: keepMtoMetadata ? mc.service || '' : '',
    cableType: mc.cableType || '',
    cableOdMm: mc.cableOdMm ?? null,
    cores: null,
    status: 'Connected',
    sourceRef: '',
    panelCircuit: mc.panelCircuit || '',
    subcircuitId: mc.subcircuitId || '',
    loopReturn: mc.loopReturn === true,
    mtoLink: clone(mc.mtoLink),
    lineStyle: 'solid',
    lineColor: '#2563eb',
    lineWidth: 2.5,
    metadata,
    _extra: {},
  };
}

/**
 * No-downgrade merge of an incoming libraryRef into the current one.
 * @returns {{ libraryRef: object|null, warning: string }}
 */
export function mergeLibraryRef(current, incoming) {
  if (!incoming) return { libraryRef: current ?? null, warning: '' };
  if (!current) return { libraryRef: clone(incoming), warning: '' };
  if (current.libraryId !== incoming.libraryId) {
    return { libraryRef: current, warning: `MTO library "${incoming.libraryId}" differs from the project's "${current.libraryId}"; the project libraryRef was kept.` };
  }
  if (incoming.revision < current.revision) {
    return { libraryRef: current, warning: `MTO library revision ${incoming.revision} is older than the project's ${current.revision}; libraryRef was not downgraded.` };
  }
  return { libraryRef: { ...clone(current), ...clone(incoming), revision: Math.max(current.revision, incoming.revision) }, warning: '' };
}
