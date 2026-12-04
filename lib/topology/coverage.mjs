import { check, code, choose, compare, instant, integer, iso, items, shape, words } from '../input.mjs';
import { scopeKey } from './policy.mjs';

export const COVERAGE_KINDS = ['advertisement', 'neighbor', 'heartbeat'];
export const BUSINESS_KINDS = ['advertisement', 'neighbor'];

const kindOf = (value, label) => choose(value, COVERAGE_KINDS, label);

function scope(raw, label) {
  shape(raw, label, ['site', 'segment']);
  code(raw.site, label + '.site');
  code(raw.segment, label + '.segment');
  return { site: raw.site, segment: raw.segment };
}

function requirement(raw, index) {
  const label = 'coverage.requirements[' + index + ']';
  shape(raw, label, ['id', 'scope', 'port', 'kind', 'sources', 'maxAgeSeconds']);
  const id = code(raw.id, label + '.id');
  const scopeValue = scope(raw.scope, label + '.scope');
  const port = code(raw.port, label + '.port');
  const kind = kindOf(raw.kind, label + '.kind');
  const sources = items(raw.sources, label + '.sources', (value, name) => code(value, name),
    { min: 1, max: 8 });
  const maxAgeSeconds = integer(raw.maxAgeSeconds, 5, 86400, label + '.maxAgeSeconds');
  return { id, scope: scopeValue, port, kind, sources, maxAgeSeconds };
}

export function parseCoverageRequest(raw) {
  shape(raw, 'coverage', ['id', 'operator', 'activeFrom', 'requirements'], ['note']);
  const id = code(raw.id, 'coverage.id');
  const operator = code(raw.operator, 'coverage.operator');
  const starts = instant(raw.activeFrom, 'coverage.activeFrom');
  const note = raw.note === undefined ? null : words(raw.note, 'coverage.note', 400);
  const requirements = items(raw.requirements, 'coverage.requirements', requirement,
    { min: 1, max: 64, key: (item) => item.id });
  const slots = new Set();
  for (const req of requirements) {
    const slot = scopeKey(req.scope) + '/' + req.port + '/' + req.kind;
    check(!slots.has(slot), 'duplicate_requirement', '同一计划重复登记端口与观察类型：' + slot);
    slots.add(slot);
  }
  return { id, operator, starts, note, requirements };
}

function takeoverLink(raw, index) {
  const label = 'collector.takesOver[' + index + ']';
  shape(raw, label, ['collector'], ['port', 'kind']);
  const collector = code(raw.collector, label + '.collector');
  const port = raw.port === undefined ? null : code(raw.port, label + '.port');
  const kind = raw.kind === undefined ? null : kindOf(raw.kind, label + '.kind');
  return { collector, port, kind };
}

export function parseCollectorRequest(raw) {
  shape(raw, 'collector', ['id', 'operator', 'scope', 'activeFrom', 'ports', 'kinds', 'maxAgeSeconds'],
    ['note', 'takesOver']);
  const id = code(raw.id, 'collector.id');
  const operator = code(raw.operator, 'collector.operator');
  const scopeValue = scope(raw.scope, 'collector.scope');
  const starts = instant(raw.activeFrom, 'collector.activeFrom');
  const note = raw.note === undefined ? null : words(raw.note, 'collector.note', 400);
  const ports = items(raw.ports, 'collector.ports', (value, name) => code(value, name), { min: 1, max: 16 });
  const kinds = items(raw.kinds, 'collector.kinds', (value, name) => kindOf(value, name),
    { min: 1, max: 3 });
  const maxAgeSeconds = integer(raw.maxAgeSeconds, 5, 86400, 'collector.maxAgeSeconds');
  const takesOver = raw.takesOver === undefined ? [] :
    items(raw.takesOver, 'collector.takesOver', takeoverLink, { min: 1, max: 16,
      key: (link) => link.collector + '/' + (link.port ?? '*') + '/' + (link.kind ?? '*') });
  return { id, operator, scope: scopeValue, starts, ports, kinds, maxAgeSeconds, note, takesOver };
}

export function parseStopRequest(raw) {
  shape(raw, 'collection-stop', ['id', 'operator', 'scope', 'reason'],
    ['collector', 'port', 'kind', 'stoppedAt']);
  const id = code(raw.id, 'collection-stop.id');
  const operator = code(raw.operator, 'collection-stop.operator');
  const scopeValue = scope(raw.scope, 'collection-stop.scope');
  const reason = words(raw.reason, 'collection-stop.reason', 400);
  const collector = raw.collector === undefined ? null : code(raw.collector, 'collection-stop.collector');
  const port = raw.port === undefined ? null : code(raw.port, 'collection-stop.port');
  const kind = raw.kind === undefined ? null : kindOf(raw.kind, 'collection-stop.kind');
  const stopsAt = raw.stoppedAt === undefined ? null : instant(raw.stoppedAt, 'collection-stop.stoppedAt');
  check(collector || (port && kind), 'stop_scope',
    '停止采集须指明来源，或同时指明端口与观察类型');
  check(!kind || COVERAGE_KINDS.includes(kind), 'invalid_choice', 'collection-stop.kind 的值无效');
  return { id, operator, scope: scopeValue, collector, port, kind, stopsAt, reason };
}

export function parseGapRequest(raw) {
  shape(raw, 'coverage-gap', ['id', 'scope', 'port', 'kind', 'owner', 'operator', 'reason'],
    ['openedAt']);
  const id = code(raw.id, 'coverage-gap.id');
  const scopeValue = scope(raw.scope, 'coverage-gap.scope');
  const port = code(raw.port, 'coverage-gap.port');
  const kind = kindOf(raw.kind, 'coverage-gap.kind');
  const owner = code(raw.owner, 'coverage-gap.owner');
  const operator = code(raw.operator, 'coverage-gap.operator');
  const reason = words(raw.reason, 'coverage-gap.reason', 400);
  const openedAt = raw.openedAt === undefined ? null : instant(raw.openedAt, 'coverage-gap.openedAt');
  return { id, scope: scopeValue, port, kind, owner, operator, reason, openedAt };
}

export function syntheticRequirements(binding) {
  const slots = new Map();
  const add = (port, kind, collector) => {
    const key = port + '/' + kind;
    if (!slots.has(key)) slots.set(key, { id: 'synthetic:' + key, scope: binding.scope, port, kind,
      sources: [], maxAgeSeconds: 86400 });
    const req = slots.get(key);
    if (!req.sources.includes(collector.id)) req.sources.push(collector.id);
    req.maxAgeSeconds = Math.min(req.maxAgeSeconds, collector.maxAgeSeconds);
  };
  for (const router of binding.routers) {
    for (const collector of binding.collectors) {
      if (collector.ports.includes(router.port) && collector.kinds.includes('advertisement')) {
        add(router.port, 'advertisement', collector);
      }
    }
  }
  for (const neighbor of binding.neighbors) {
    for (const collector of binding.collectors) {
      if (collector.ports.includes(neighbor.port) && collector.kinds.includes('neighbor')) {
        add(neighbor.port, 'neighbor', collector);
      }
    }
  }
  for (const collector of binding.collectors) {
    for (const port of collector.ports) {
      if (collector.kinds.includes('heartbeat')) add(port, 'heartbeat', collector);
    }
  }
  return [...slots.values()].filter((req) => req.sources.length > 0)
    .sort((a, b) => compare(a.port + a.kind, b.port + b.kind));
}

function matchingStops(stops, req, time) {
  return stops.filter((stop) => stop.stops <= time &&
    stop.scope === scopeKey(req.scope) &&
    (stop.port === null || stop.port === req.port) &&
    (stop.kind === null || stop.kind === req.kind));
}

function sourceStop(stops, req, sourceId, time) {
  const matches = matchingStops(stops, req, time)
    .filter((stop) => stop.collector === sourceId)
    .sort((a, b) => compare(a.stops, b.stops) || compare(a.seq, b.seq));
  return matches.at(-1) ?? null;
}

function requirementStop(stops, req, time) {
  const matches = matchingStops(stops, req, time)
    .filter((stop) => stop.collector === null)
    .sort((a, b) => compare(a.stops, b.stops) || compare(a.seq, b.seq));
  return matches.at(-1) ?? null;
}

function deadlineOf(fact, req) {
  const planBound = fact.captured + req.maxAgeSeconds * 1000;
  return Math.min(fact.expires, planBound);
}

function sourceReport(req, sourceId, facts, stops, time) {
  const stop = sourceStop(stops, req, sourceId, time);
  const mine = facts.filter((fact) => fact.body.item.collector === sourceId)
    .sort((a, b) => compare(a.captured, b.captured) || compare(a.id, b.id));
  if (stop) {
    return { id: sourceId, state: 'stopped', evidence: [], lastCapturedAt: null, until: null,
      stop: serializeStop(stop) };
  }
  if (mine.length === 0) {
    return { id: sourceId, state: 'silent', evidence: [], lastCapturedAt: null, until: null, stop: null };
  }
  const latestCapture = mine.at(-1).captured;
  const group = mine.filter((fact) => fact.captured === latestCapture);
  const deadline = Math.min(...group.map((fact) => deadlineOf(fact, req)));
  const evidence = group.map((fact) => fact.id).sort(compare);
  if (deadline > time) {
    const fresh = mine.filter((fact) => deadlineOf(fact, req) > time);
    const freshDeadline = Math.min(...fresh.map((fact) => deadlineOf(fact, req)));
    return { id: sourceId, state: 'fresh', evidence: fresh.map((fact) => fact.id).sort(compare),
      lastCapturedAt: latestCapture, until: freshDeadline, stop: null };
  }
  return { id: sourceId, state: 'stale', evidence, lastCapturedAt: latestCapture,
    until: deadline, stop: null };
}

export function serializeStop(stop) {
  return {
    id: stop.raw.id, operator: stop.raw.operator,
    stoppedAt: iso(stop.stops), recordedAt: iso(stop.recorded ?? stop.stops),
    reason: stop.raw.reason, collector: stop.collector ?? null,
    port: stop.port ?? null, kind: stop.kind ?? null,
  };
}

export function evaluateRequirement(req, facts, stops, time, fallbackSince = null) {
  const reqStop = requirementStop(stops, req, time);
  const sources = req.sources.map((sourceId) => sourceReport(req, sourceId, facts, stops, time));
  const fresh = sources.filter((source) => source.state === 'fresh');
  const allStopped = sources.length > 0 && sources.every((source) => source.state === 'stopped');
  let state;
  let stop = null;
  if (reqStop) {
    state = 'stopped';
    stop = serializeStop(reqStop);
  } else if (fresh.length > 0) {
    state = 'covered';
  } else if (allStopped) {
    state = 'stopped';
    stop = sources.find((source) => source.stop)?.stop ?? null;
  } else {
    state = 'backfill';
  }
  const deadlines = facts.map((fact) => deadlineOf(fact, req));
  const gapSince = deadlines.length ? Math.max(...deadlines) : fallbackSince;
  return {
    id: req.id, port: req.port, kind: req.kind, scope: req.scope,
    maxAgeSeconds: req.maxAgeSeconds, sources, state, stop,
    trustedSources: fresh.map((source) => source.id),
    gapSince: state === 'backfill' ? gapSince : null,
  };
}

export function anomalyKey(item) {
  if (item.kind === 'neighbor') return item.body.address;
  return item.port + '/' + item.body.source + '/' + item.body.mac;
}

export function retainedAnomalies(violationRows) {
  const latest = new Map();
  for (const row of violationRows) {
    const { item } = row.body;
    for (const code of row.body.assessment.violations) {
      const key = anomalyKey(item);
      const mapKey = item.port + '|' + code + '|' + key;
      const existing = latest.get(mapKey);
      const entry = {
        code, key, port: item.port, kind: item.kind, collector: item.collector,
        factId: row.id, captured: row.captured, recorded: row.recorded,
        findingCode: item.kind === 'neighbor' ? 'neighbor_blocked' : code,
      };
      if (!existing || row.captured > existing.captured) latest.set(mapKey, entry);
    }
  }
  return [...latest.values()].sort((a, b) =>
    compare(a.port + a.code + a.key, b.port + b.code + b.key));
}

export function groupEvidenceBySlot(facts) {
  const groups = new Map();
  for (const fact of facts) {
    const item = fact.body.item;
    const key = item.port + '|' + item.kind;
    if (!groups.has(key)) groups.set(key, { port: item.port, kind: item.kind, facts: [] });
    groups.get(key).facts.push(fact);
  }
  return [...groups.values()].map((group) => {
    const captured = group.facts.map((fact) => fact.captured).sort(compare);
    const ids = group.facts.map((fact) => fact.id).sort(compare);
    return {
      port: group.port, kind: group.kind, count: group.facts.length,
      from: captured[0], to: captured.at(-1), evidence: ids,
    };
  }).sort((a, b) => compare(a.port + a.kind, b.port + b.kind));
}
