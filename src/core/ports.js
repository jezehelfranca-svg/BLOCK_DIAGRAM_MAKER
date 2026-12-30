// Typed ports: default templates per subsystem/category, compatibility and utilisation checks.
// A port descriptor is a *port group*: `capacity` is how many connections it can carry at once.

export const PORT_FAMILIES = Object.freeze(['FOC', 'ETH', 'POE', 'PAGA-A', 'PAGA-B', 'PWR', 'SERIAL', 'DRY-CONTACT', 'RF', 'GENERIC']);
export const PORT_DIRECTIONS = Object.freeze(['in', 'out', 'bidir']);

const FAMILY_SET = new Set(PORT_FAMILIES);
const DIRECTION_SET = new Set(PORT_DIRECTIONS);

const port = (id, label, family, direction, capacity = 1) => ({ id, label, family, direction, capacity });

// Subsystem aliases seen in the preset symbols / MTO library -> canonical code.
const SUBSYSTEM_ALIASES = {
  DATA_NETWORK: 'DAT', DATA: 'DAT', TELEPHONE: 'TEL', RADIO: 'RDO', CCTV: 'PCCTV', ACS: 'SACS', IDAS: 'IDS', UPS_POWER: 'PWR', POWER: 'PWR',
};
const canonicalSubsystem = (value) => {
  const code = String(value || '').trim().toUpperCase();
  return SUBSYSTEM_ALIASES[code] || code;
};

const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : null; };

function networkOf(el, text) {
  const declared = String(el.metadata?.network || '').trim().toUpperCase();
  if (declared === 'A') return 'PAGA-A';
  if (declared === 'B') return 'PAGA-B';
  const id = String(el.materialId || el.presetId || '');
  if (/[-_.]b$/i.test(id) || /network\s*b(?![a-z])|feed\s*b(?![a-z])|"b"/.test(text)) return 'PAGA-B';
  return 'PAGA-A';
}

/**
 * Ordered template rules; first match wins. `test` sees { el, sub, text } where `text` is a lower-case
 * haystack of the element's descriptive fields. Capacities are defaults, overridable via element.portCount.
 */
const RULES = [
  {
    name: 'paga-speaker',
    test: ({ sub, text }) => sub === 'PAGA' && /spk|speaker|horn|loudspeaker|sounder/.test(text),
    build: ({ el, text }) => { const fam = networkOf(el, text); return [port('IN', 'Line In', fam, 'in'), port('THRU', 'Line Through', fam, 'out')]; },
  },
  {
    name: 'paga-head-end',
    test: ({ sub }) => sub === 'PAGA',
    build: ({ el }) => [
      port('ETH', 'Network', 'ETH', 'bidir'),
      port('PAGA-A-OUT', 'PAGA A Outputs', 'PAGA-A', 'out', num(el.portCount) || 4),
      port('PAGA-B-OUT', 'PAGA B Outputs', 'PAGA-B', 'out', num(el.portCount) || 4),
      port('PWR-IN', 'Power In', 'PWR', 'in'),
    ],
  },
  {
    name: 'camera',
    test: ({ text }) => /\bcam\b|camera|cctv/.test(text) && !/switch|server|recorder|nvr/.test(text),
    build: () => [port('POE-IN', 'PoE In', 'POE', 'in')],
  },
  {
    name: 'access-point',
    test: ({ sub, text }) => /\bap\b|access point|wap|wifi|wi-fi/.test(text) || (sub === 'WLAN' && !/controller/.test(text)),
    build: () => [port('POE-IN', 'PoE In', 'POE', 'in')],
  },
  {
    name: 'switch',
    test: ({ text }) => /switch/.test(text),
    build: ({ el, text }) => {
      const declared = num(el.portCount) || num((/(\d+)\s*-?\s*port/.exec(text) || [])[1]) || 24;
      const poe = /poe/.test(text);
      return [
        port('ETH-DOWN', poe ? 'PoE Access Ports' : 'Access Ports', poe ? 'POE' : 'ETH', 'out', declared),
        port('FOC-UP', 'Fibre Uplinks', 'FOC', 'bidir', 4),
        port('ETH-UP', 'Copper Uplink', 'ETH', 'bidir', 2),
        port('PWR-IN', 'Power In', 'PWR', 'in'),
      ];
    },
  },
  {
    name: 'fibre-panel',
    test: ({ text }) => /fodp|fib(er|re)|odf|splice|closure|handhole/.test(text),
    build: ({ el }) => [port('FOC-A', 'Fibre Side A', 'FOC', 'bidir', num(el.portCount) || 12), port('FOC-B', 'Fibre Side B', 'FOC', 'bidir', num(el.portCount) || 12)],
  },
  {
    name: 'access-control-lock',
    test: ({ sub, text }) => sub === 'SACS' && /lock|strike|maglock/.test(text),
    build: () => [port('DRY-IN', 'Control Input', 'DRY-CONTACT', 'in'), port('PWR-IN', 'Power In', 'PWR', 'in')],
  },
  {
    name: 'access-control-contact',
    test: ({ sub, text }) => sub === 'SACS' && /contact|rex|exit|sensor/.test(text),
    build: () => [port('DRY-OUT', 'Contact Output', 'DRY-CONTACT', 'out')],
  },
  {
    name: 'access-control',
    test: ({ sub }) => sub === 'SACS',
    build: () => [port('SER', 'Reader / Controller Bus', 'SERIAL', 'bidir'), port('PWR-IN', 'Power In', 'PWR', 'in')],
  },
  {
    name: 'radio',
    test: ({ sub, text }) => sub === 'RDO' || sub === 'IDS' || /\brf\b|antenna|radio|bda|idas/.test(text),
    build: () => [port('RF', 'RF', 'RF', 'bidir')],
  },
  {
    name: 'power',
    test: ({ sub, text }) => sub === 'PWR' || /\bups\b|\bpdu\b|power supply|battery/.test(text),
    build: ({ el }) => [port('PWR-IN', 'Power In', 'PWR', 'in'), port('PWR-OUT', 'Power Outputs', 'PWR', 'out', num(el.portCount) || 8)],
  },
  {
    name: 'telephone',
    test: ({ sub, text }) => sub === 'TEL' || /phone|telephone/.test(text),
    build: () => [port('ETH', 'Network', 'ETH', 'in')],
  },
  {
    name: 'outlet',
    test: ({ text }) => /outlet|socket|faceplate/.test(text),
    build: () => [port('ETH-OUT', 'Outlet', 'ETH', 'out')],
  },
  {
    name: 'rack',
    test: ({ text }) => /rack|cabinet|enclosure|pedestal|cabin/.test(text),
    build: () => [port('ANY', 'Rack Connections', 'GENERIC', 'bidir', 64)],
  },
];
const FALLBACK = () => [port('P1', 'Port', 'GENERIC', 'bidir', 8)];

function normalizePort(raw, index, used) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const base = String(src.id || `P${index + 1}`);
  let id = base;
  for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`;
  used.add(id);
  const family = FAMILY_SET.has(src.family) ? src.family : 'GENERIC';
  const direction = DIRECTION_SET.has(src.direction) ? src.direction : 'bidir';
  return { id, label: String(src.label ?? id), family, direction, capacity: num(src.capacity) || 1 };
}

/**
 * Ports for an element: its own `ports` when defined, otherwise the subsystem/category template.
 * @returns {{id: string, label: string, family: string, direction: 'in'|'out'|'bidir', capacity: number}[]}
 */
export function getDefaultPortsForElement(element) {
  const el = element || {};
  if (Array.isArray(el.ports) && el.ports.length) {
    const used = new Set();
    return el.ports.map((p, i) => normalizePort(p, i, used));
  }
  const text = [el.deviceType, el.description, el.materialId, el.presetId, el.category, el.tag, el.metadata?.name].filter(Boolean).join(' ').toLowerCase();
  const ctx = { el, sub: canonicalSubsystem(el.subsystem || el.metadata?.subsystem), text };
  const rule = RULES.find((r) => r.test(ctx));
  const used = new Set();
  return (rule ? rule.build(ctx) : FALLBACK()).map((p, i) => normalizePort(p, i, used));
}

const DATA_FAMILIES = new Set(['ETH', 'POE']);

/**
 * Can `sourcePort` drive `targetPort`? Source must be able to send (out|bidir), target to receive (in|bidir).
 * @returns {{ compatible: boolean, reason: string, reversible?: boolean }}
 */
export function checkPortCompatibility(sourcePort, targetPort) {
  if (!sourcePort || !targetPort) return { compatible: false, reason: 'Both ports are required.' };
  const s = sourcePort;
  const t = targetPort;
  const can = (p, dir) => p.direction === 'bidir' || p.direction === dir;
  let familyOk;
  let familyReason = '';
  if (s.family === 'GENERIC' || t.family === 'GENERIC') familyOk = true;
  else if (s.family === t.family) familyOk = true;
  else if (DATA_FAMILIES.has(s.family) && DATA_FAMILIES.has(t.family)) familyOk = true;
  else {
    familyOk = false;
    if (s.family.startsWith('PAGA-') && t.family.startsWith('PAGA-')) familyReason = `PAGA network segregation: ${s.family} must not be connected to ${t.family}.`;
    else if ((s.family === 'FOC' && DATA_FAMILIES.has(t.family)) || (t.family === 'FOC' && DATA_FAMILIES.has(s.family))) familyReason = `${s.family} to ${t.family} needs a media converter.`;
    else familyReason = `Incompatible port families: ${s.family} and ${t.family}.`;
  }
  if (!familyOk) return { compatible: false, reason: familyReason };
  if (!can(s, 'out') || !can(t, 'in')) {
    const reversible = can(t, 'out') && can(s, 'in');
    return {
      compatible: false,
      reason: `Direction mismatch: ${s.direction.toUpperCase()} port cannot drive ${t.direction.toUpperCase()} port${reversible ? ' (valid if reversed)' : ''}.`,
      reversible,
    };
  }
  return { compatible: true, reason: `${s.family} to ${t.family}: compatible.` };
}

/**
 * Port usage for one element. Each connection end touching the element counts once; ends without a port id
 * are "unassigned" and only count against the element's total capacity.
 * @returns {{ used: number, total: number, overSubscribed: boolean, byPort: Record<string, {used: number, capacity: number, over: boolean}>, unassigned: number }}
 */
export function getPortUtilization(element, connections = []) {
  const ports = getDefaultPortsForElement(element);
  const byPort = Object.fromEntries(ports.map((p) => [p.id, { used: 0, capacity: p.capacity, over: false }]));
  let used = 0;
  let unassigned = 0;
  for (const c of connections) {
    if (!c) continue;
    const ends = [];
    if (c.fromElementId === element.id) ends.push(c.fromPortId);
    if (c.toElementId === element.id) ends.push(c.toPortId);
    for (const portId of ends) {
      used += 1;
      if (portId && byPort[portId]) byPort[portId].used += 1;
      else unassigned += 1;
    }
  }
  let anyOver = false;
  for (const entry of Object.values(byPort)) { entry.over = entry.used > entry.capacity; anyOver = anyOver || entry.over; }
  const total = ports.reduce((sum, p) => sum + p.capacity, 0);
  return {
    used, total, overSubscribed: anyOver || used > total, byPort, unassigned,
  };
}
