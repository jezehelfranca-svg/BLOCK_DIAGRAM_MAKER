// Tag convention v2: a pure, data-driven tag formatter. No eval / Function / dynamic code of any kind:
// a convention is plain JSON (segments + options) interpreted by a fixed switch.

export const TAG_KINDS = Object.freeze(['device', 'cable', 'containment']);
export const SEGMENT_TYPES = Object.freeze(['project', 'system', 'type', 'area', 'wbs', 'location', 'zone', 'network', 'from', 'to', 'text', 'seq']);

/** Mirrors `tagSchema` of the vendored ultimate-mto-telecom library (a test guards against drift). */
export const DEFAULT_TAG_CONVENTION = Object.freeze({
  kind: 'ultimate-mto-tag-schema',
  version: 2,
  uppercase: true,
  returnSuffix: 'RET',
  schemas: {
    device: {
      separator: '-',
      segments: [{ type: 'project', ifEmpty: 'omit' }, { type: 'system', ifEmpty: 'omit' }, {
        type: 'seq', ifEmpty: 'omit', digits: 3, scope: 'perTag',
      }],
    },
    cable: {
      separator: '-',
      segments: [{ type: 'project', ifEmpty: 'omit' }, { type: 'from', ifEmpty: 'block' }, { type: 'to', ifEmpty: 'block' }, { type: 'text', ifEmpty: 'omit', value: 'CBL' }, {
        type: 'seq', ifEmpty: 'omit', digits: 2, scope: 'perTag',
      }],
    },
    containment: {
      separator: '-',
      segments: [{ type: 'project', ifEmpty: 'omit' }, { type: 'system', ifEmpty: 'omit' }, {
        type: 'seq', ifEmpty: 'omit', digits: 3, scope: 'perTag',
      }],
    },
  },
  systemOverrides: [],
  typeCodes: {},
  containmentCodes: {
    tray: 'CT', perforated: 'PT', trench: 'TR', ductBank: 'DB', conduit: 'CDT', other: 'CONT',
  },
});

// Subsystem names used by preset symbols -> canonical system codes (superset check lives in tests).
const SYSTEM_ALIASES = {
  DATA_NETWORK: 'DAT', 'DATA NETWORK': 'DAT', TELEPHONE: 'TEL', RADIO: 'RDO', CCTV: 'PCCTV', ACS: 'SACS', 'ACCESS CONTROL': 'SACS', IDAS: 'IDS', 'WIRELESS LAN': 'WLAN',
};

export class TagGenerationError extends Error {
  constructor(code, message) { super(message); this.name = 'TagGenerationError'; this.code = code; }
}

const clean = (value) => String(value ?? '').trim().replace(/\s+/g, '');

/** Fill missing convention parts from the defaults. Does not mutate the input. */
export function resolveConvention(convention) {
  const conv = convention && typeof convention === 'object' ? convention : {};
  const schemas = {};
  for (const kind of TAG_KINDS) {
    const own = conv.schemas?.[kind];
    schemas[kind] = own && Array.isArray(own.segments) ? own : DEFAULT_TAG_CONVENTION.schemas[kind];
  }
  return {
    ...DEFAULT_TAG_CONVENTION,
    ...conv,
    schemas,
    systemOverrides: Array.isArray(conv.systemOverrides) ? conv.systemOverrides : [],
    typeCodes: { ...DEFAULT_TAG_CONVENTION.typeCodes, ...(conv.typeCodes || {}) },
  };
}

function systemCode(conv, raw) {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  for (const o of conv.systemOverrides) {
    const match = o?.match ?? o?.system;
    if (typeof match === 'string' && match.toUpperCase() === value.toUpperCase() && typeof o.code === 'string') return o.code;
  }
  return SYSTEM_ALIASES[value.toUpperCase()] || value;
}

function segmentValue(conv, segment, context) {
  switch (segment.type) {
    case 'project': return clean(conv.project || context.project);
    case 'system': return clean(systemCode(conv, context.system));
    case 'type': return clean(conv.typeCodes[context.type] ?? context.type);
    case 'text': return clean(segment.value);
    case 'area': case 'wbs': case 'location': case 'zone': case 'network': case 'from': case 'to':
      return clean(context[segment.type]);
    default:
      throw new TagGenerationError('UNKNOWN_SEGMENT', `Unknown tag segment type "${segment.type}".`);
  }
}

const freshCounters = () => ({ perTag: {}, running: {} });

/**
 * Format one tag.
 * @param {object} convention  tagConvention (v2); missing parts fall back to DEFAULT_TAG_CONVENTION
 * @param {'device'|'cable'|'containment'} kind
 * @param {object} context     { project, system, type, area, wbs, location, zone, network, from, to, loopReturn }
 * @param {{perTag: object, running: object}} [counters]  mutated: seq segments advance it. Pass a fresh
 *   `{ perTag: {}, running: {} }` per batch; omit for a one-off tag (seq = 1).
 * @throws {TagGenerationError} when a `block` segment is empty, or the kind / segment type is unknown.
 */
export function generateTag(convention, kind, context = {}, counters = freshCounters()) {
  const conv = resolveConvention(convention);
  const schema = conv.schemas[kind];
  if (!schema) throw new TagGenerationError('UNKNOWN_KIND', `Unknown tag kind "${kind}".`);
  if (!counters.perTag) counters.perTag = {};
  if (!counters.running) counters.running = {};
  const separator = schema.separator ?? conv.separator ?? '-';

  // Pass 1: everything except seq, so perTag counters can be keyed on the tag prefix.
  const parts = schema.segments.map((segment) => {
    if (segment.type === 'seq') return { segment, seq: true };
    const value = segmentValue(conv, segment, context);
    if (value) return { segment, value };
    if (segment.ifEmpty === 'block') throw new TagGenerationError('EMPTY_SEGMENT', `Tag segment "${segment.type}" is empty and the convention blocks generation.`);
    if (segment.ifEmpty === 'placeholder') return { segment, value: clean(segment.placeholder ?? 'XXX') };
    return { segment, value: '' };
  });
  const prefix = parts.filter((p) => !p.seq && p.value).map((p) => p.value).join(separator);

  const out = [];
  for (const part of parts) {
    if (!part.seq) { if (part.value) out.push(part.value); continue; }
    const { segment } = part;
    const digits = Math.max(1, Math.min(Number.isInteger(segment.digits) ? segment.digits : 3, 12));
    let n;
    if (segment.scope === 'running') {
      n = (counters.running[kind] || 0) + 1;
      counters.running[kind] = n;
    } else {
      const key = `${kind}|${prefix}`;
      n = (counters.perTag[key] || 0) + 1;
      counters.perTag[key] = n;
    }
    out.push(String(n).padStart(digits, '0'));
  }
  if (kind === 'cable' && context.loopReturn === true) out.push(clean(conv.returnSuffix || 'RET'));
  const tag = out.join(separator);
  return conv.uppercase === false ? tag : tag.toUpperCase();
}

// ---------------------------------------------------------------------------
// Renumber preview
// ---------------------------------------------------------------------------
function zoneContext(project, element) {
  const sheet = project.sheets?.[0];
  const at = sheet?.elementLayouts?.[element.id];
  if (!at) return null;
  let best = null;
  let bestArea = Infinity;
  for (const zone of project.db.zones) {
    const z = sheet.zoneLayouts?.[zone.id];
    if (!z || at.x < z.x || at.y < z.y || at.x > z.x + z.w || at.y > z.y + z.h) continue;
    if (z.w * z.h < bestArea) { best = zone; bestArea = z.w * z.h; }
  }
  return best;
}

/**
 * Propose new tags for every element (device) and connection (cable) without mutating the project.
 * Elements are processed first so cable tags use the *proposed* from/to tags. Zone context comes from the
 * smallest zone on sheet #1 containing the element's top-left layout point.
 * @returns {{ changes: {kind: string, id: string, oldTag: string, newTag: string}[], unchanged: number,
 *   blocked: {kind: string, id: string, reason: string}[], collisions: {tag: string, ids: string[]}[] }}
 */
export function previewRenumber(project, convention) {
  const conv = resolveConvention(convention ?? project.db.tagConvention);
  const counters = freshCounters();
  const changes = [];
  const blocked = [];
  const proposed = new Map(); // `${kind}:${id}` -> tag
  let unchanged = 0;
  const record = (kind, item, newTag) => {
    proposed.set(`${kind}:${item.id}`, newTag);
    if (newTag === item.tag) unchanged += 1;
    else changes.push({
      kind, id: item.id, oldTag: item.tag, newTag,
    });
  };
  const meta = project.db.meta || {};
  const newDeviceTag = new Map();
  for (const el of project.db.elements) {
    const zone = zoneContext(project, el);
    const context = {
      project: meta.project,
      system: el.subsystem,
      type: el.metadata?.typeCode ?? '',
      area: zone?.cwaArea || el.metadata?.area,
      wbs: zone?.wbsCode || el.metadata?.wbs,
      location: el.metadata?.location,
      zone: zone?.label,
      network: el.metadata?.network,
    };
    try {
      const tag = generateTag(conv, 'device', context, counters);
      newDeviceTag.set(el.id, tag);
      record('device', el, tag);
    } catch (error) {
      if (!(error instanceof TagGenerationError)) throw error;
      blocked.push({ kind: 'device', id: el.id, reason: error.message });
    }
  }
  const byId = new Map(project.db.elements.map((e) => [e.id, e]));
  for (const c of project.db.connections) {
    const from = byId.get(c.fromElementId);
    const to = byId.get(c.toElementId);
    const identity = parsePagaCircuitIdentity(c);
    const context = {
      project: meta.project,
      system: from?.subsystem || to?.subsystem,
      from: newDeviceTag.get(c.fromElementId) ?? from?.tag,
      to: newDeviceTag.get(c.toElementId) ?? to?.tag,
      network: identity.network,
      loopReturn: identity.loopReturn,
    };
    try { record('cable', c, generateTag(conv, 'cable', context, counters)); } catch (error) {
      if (!(error instanceof TagGenerationError)) throw error;
      blocked.push({ kind: 'cable', id: c.id, reason: error.message });
    }
  }
  const owners = new Map();
  for (const [key, tag] of proposed) {
    const group = `${key.startsWith('device:') ? 'device' : 'cable'}|${tag}`;
    owners.set(group, [...(owners.get(group) || []), key.slice(key.indexOf(':') + 1)]);
  }
  const collisions = [...owners].filter(([, ids]) => ids.length > 1).map(([group, ids]) => ({ tag: group.slice(group.indexOf('|') + 1), ids }));
  return {
    changes, unchanged, blocked, collisions,
  };
}

// ---------------------------------------------------------------------------
// PAGA circuit identity
// ---------------------------------------------------------------------------
/**
 * Circuit identity of a connection. Structured fields win; legacy tag patterns fill the gaps
 * (`...CBL-A-C01-S02...`, trailing `-RET` = loop return, `-FDR` = feeder).
 * `loopReturn` is boolean in the model with no "unset" state, so only `true` is treated as authoritative;
 * `false` defers to the tag.
 * @returns {{ network: string|null, panelCircuit: string|null, subcircuitId: string|null, loopReturn: boolean,
 *   feeder: boolean, circuitKey: string|null, source: {panelCircuit: string, subcircuitId: string, loopReturn: string} }}
 */
export function parsePagaCircuitIdentity(connection) {
  const c = connection || {};
  const tokens = String(c.tag || '').toUpperCase().split('-').filter(Boolean);
  let network = null;
  let tagCircuit = null;
  let tagSub = null;
  const at = tokens.indexOf('CBL');
  if (at !== -1) {
    let j = at + 1;
    if (/^[AB]$/.test(tokens[j] || '')) { network = tokens[j]; j += 1; }
    if (/^C\d+$/.test(tokens[j] || '')) {
      tagCircuit = tokens[j]; j += 1;
      if (/^(?:S|SC)?\d+[A-Z]?$/.test(tokens[j] || '')) tagSub = tokens[j];
    }
  }
  const last = tokens[tokens.length - 1];
  const tagReturn = last === 'RET';
  const feeder = last === 'FDR';
  if (!network) {
    const m = /\b(?:PAGA?|PAGING)[-\s]?([AB])\b/i.exec(`${c.service || ''} ${c.medium || ''}`);
    if (m) network = m[1].toUpperCase();
  }
  const fieldCircuit = typeof c.panelCircuit === 'string' && c.panelCircuit.trim() ? c.panelCircuit.trim() : null;
  const fieldSub = typeof c.subcircuitId === 'string' && c.subcircuitId.trim() ? c.subcircuitId.trim() : null;
  const fieldReturn = c.loopReturn === true;
  const panelCircuit = fieldCircuit ?? tagCircuit;
  const subcircuitId = fieldSub ?? tagSub;
  const loopReturn = fieldReturn || tagReturn;
  return {
    network,
    panelCircuit,
    subcircuitId,
    loopReturn,
    feeder: feeder && !loopReturn,
    circuitKey: [network, panelCircuit, subcircuitId].filter(Boolean).join('-') || null,
    source: {
      panelCircuit: fieldCircuit ? 'field' : tagCircuit ? 'tag' : 'none',
      subcircuitId: fieldSub ? 'field' : tagSub ? 'tag' : 'none',
      loopReturn: fieldReturn ? 'field' : tagReturn ? 'tag' : 'none',
    },
  };
}
