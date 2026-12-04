import { check, choose, code, compare, hash, instant, iso, shape, words } from '../input.mjs';
import { buildPolicy, parseScope, scopeKey } from '../topology/policy.mjs';
import {
  evaluateRequirement, groupEvidenceBySlot, parseCollectorRequest, parseCoverageRequest,
  parseGapRequest, parseStopRequest, retainedAnomalies, syntheticRequirements,
} from '../topology/coverage.mjs';

function timeQuery(raw, now) {
  const reference = Object.hasOwn(raw, 'reference') ? instant(raw.reference, 'reference') : now;
  const known = Object.hasOwn(raw, 'knownAt') ? instant(raw.knownAt, 'knownAt') : reference;
  check(reference <= now && known <= now, 'future_query', '不能引用未来状态或材料');
  return { reference, known };
}

function policyAtOrNull(db, reference, known) {
  const raw = db.policyAt(reference, known);
  return raw ? buildPolicy(raw) : null;
}

export function resolveRequirements(db, key, reference, known, policy, scope) {
  const plan = db.coveragePlanAt(reference, known);
  if (plan) {
    return { plan, requirements: plan.requirements.filter((req) => scopeKey(req.scope) === key) };
  }
  const binding = policy?.bindings.get(key);
  if (!binding) return { plan: null, requirements: [] };
  return { plan: null, requirements: syntheticRequirements(binding) };
}

function loadGapIndex(db) {
  const index = new Map();
  for (const row of db.list('coverage-gap', 0, 5000)) {
    const gap = row.body.gap;
    if (!gap) continue;
    const resolved = db.operation('gap-resolve', row.subject);
    const key = scopeKey(gap.scope) + '|' + gap.port + '|' + gap.kind;
    index.set(key, {
      id: row.subject,
      status: resolved ? resolved.body.raw.decision : 'open',
      openedAt: iso(row.at), owner: gap.owner, operator: gap.operator, reason: gap.reason,
      gapSince: gap.gapSince ? iso(gap.gapSince) : null,
      resolution: resolved ? {
        decision: resolved.body.raw.decision, at: iso(resolved.at),
        operator: resolved.body.raw.operator, note: resolved.body.raw.note,
        evidence: resolved.body.evidence ?? [],
      } : null,
    });
  }
  return index;
}

function serializeSource(source) {
  return {
    id: source.id, state: source.state, evidence: source.evidence,
    lastCapturedAt: source.lastCapturedAt ? iso(source.lastCapturedAt) : null,
    until: source.until ? iso(source.until) : null, stop: source.stop,
  };
}

function serializeRequirement(report, gap, anomalies) {
  return {
    id: report.id, port: report.port, kind: report.kind, scope: report.scope,
    maxAgeSeconds: report.maxAgeSeconds, state: report.state,
    gapSince: report.gapSince ? iso(report.gapSince) : null,
    stop: report.stop ?? null,
    trustedSources: report.trustedSources,
    sources: report.sources.map(serializeSource),
    gap: gap ?? null,
    anomalies,
  };
}

const STATE_RANK = { backfill: 3, stopped: 2, covered: 1 };

function buildScopeReport(db, scope, policy, reference, known, gapIndex) {
  const key = scopeKey(scope);
  const { plan, requirements } = resolveRequirements(db, key, reference, known, policy, scope);
  const stops = db.stopsForScope(key, known).filter((stop) => stop.stops <= reference);
  const violations = db.violationFacts(key, reference, known);
  const allAnomalies = retainedAnomalies(violations);
  const serialized = requirements.map((req) => {
    const facts = db.coverageFacts(key, req.port, req.kind, reference, known);
    const fallbackSince = plan ? plan.starts : policy?.starts ?? reference;
    const report = evaluateRequirement(req, facts, stops, reference, fallbackSince);
    const gapKey = key + '|' + req.port + '|' + req.kind;
    const gap = gapIndex?.get(gapKey) ?? null;
    const anomalies = allAnomalies.filter((item) => item.port === req.port && item.kind === req.kind)
      .map(({ captured, recorded, ...rest }) => ({ ...rest,
        capturedAt: iso(captured), recordedAt: iso(recorded) }));
    return serializeRequirement(report, gap, anomalies);
  });
  const anomalyOut = allAnomalies.map(({ captured, recorded, ...rest }) => ({ ...rest,
    capturedAt: iso(captured), recordedAt: iso(recorded) }));
  const ports = [...new Set(serialized.map((req) => req.port))].sort(compare).map((port) => {
    const items = serialized.filter((req) => req.port === port);
    const state = items.map((req) => req.state)
      .sort((a, b) => (STATE_RANK[b] ?? 0) - (STATE_RANK[a] ?? 0))[0];
    return {
      port, state,
      requirements: items.map(({ scope: _scope, ...compact }) => compact),
      anomalies: anomalyOut.filter((item) => item.port === port),
    };
  });
  return {
    scope,
    plan: plan ? { id: plan.id, activeFrom: iso(plan.starts), operator: plan.operator } : null,
    requirements: serialized, ports, anomalies: anomalyOut,
    counts: {
      covered: serialized.filter((req) => req.state === 'covered').length,
      backfill: serialized.filter((req) => req.state === 'backfill').length,
      stopped: serialized.filter((req) => req.state === 'stopped').length,
    },
  };
}

export function coverageStatus(db, raw, now) {
  shape(raw, 'coverage-status', [], ['scope', 'site', 'reference', 'knownAt']);
  const scopeFilter = Object.hasOwn(raw, 'scope') ? parseScope(raw.scope) : null;
  const siteFilter = Object.hasOwn(raw, 'site') ? code(raw.site, 'site') : null;
  const { reference, known } = timeQuery(raw, now);
  const policy = policyAtOrNull(db, reference, known);
  let scopes;
  if (scopeFilter) {
    scopes = [scopeFilter];
  } else {
    const plan = db.coveragePlanAt(reference, known);
    const planScopes = plan ? plan.requirements.map((req) => req.scope) : [];
    const policyScopes = policy ? [...policy.bindings.values()].map((binding) => binding.scope) : [];
    const merged = new Map();
    for (const scope of [...policyScopes, ...planScopes]) merged.set(scopeKey(scope), scope);
    scopes = [...merged.values()].sort((a, b) => compare(scopeKey(a), scopeKey(b)));
    if (siteFilter) scopes = scopes.filter((scope) => scope.site === siteFilter);
  }
  check(scopes.length > 0, 'unknown_scope', '没有匹配的登记网段或覆盖计划');
  const gapIndex = loadGapIndex(db);
  const scopesReports = scopes.map((scope) =>
    buildScopeReport(db, scope, policy, reference, known, gapIndex));
  const gapCounts = { open: 0, recovered: 0, closed: 0 };
  for (const report of scopesReports) {
    for (const req of report.requirements) {
      if (req.gap) gapCounts[req.gap.status]++;
    }
  }
  return {
    reference: iso(reference), knownAt: iso(known), policy: policy?.id ?? null,
    counts: {
      requirements: scopesReports.reduce((sum, report) => sum + report.requirements.length, 0),
      covered: scopesReports.reduce((sum, report) => sum + report.counts.covered, 0),
      backfill: scopesReports.reduce((sum, report) => sum + report.counts.backfill, 0),
      stopped: scopesReports.reduce((sum, report) => sum + report.counts.stopped, 0),
      gaps: gapCounts,
    },
    scopes: scopesReports,
  };
}

export function portCoverage(db, scope, at) {
  const policy = policyAtOrNull(db, at, at);
  const gapIndex = loadGapIndex(db);
  const report = buildScopeReport(db, scope, policy, at, at, gapIndex);
  return { plan: report.plan, byPort: new Map(report.ports.map((port) => [port.port, port])) };
}

export function registerCoverage(db, raw, at) {
  const plan = parseCoverageRequest(raw);
  check(plan.starts <= at, 'coverage_future', '覆盖计划不能在办理时间之后生效');
  check(!db.operation('coverage', plan.id), 'coverage_exists', '覆盖计划编号已使用：' + plan.id);
  const policyRaw = db.policyAt(plan.starts, at);
  check(policyRaw, 'no_policy', '计划生效时点尚未登记网段政策');
  const policy = buildPolicy(policyRaw);
  for (const req of plan.requirements) {
    const binding = policy.bindings.get(scopeKey(req.scope));
    check(binding, 'unknown_scope', '覆盖计划引用未登记网段：' + scopeKey(req.scope));
    const registeredPorts = new Set([
      ...binding.routers.map((router) => router.port),
      ...binding.neighbors.map((neighbor) => neighbor.port),
      ...binding.collectors.flatMap((collector) => collector.ports),
    ]);
    check(registeredPorts.has(req.port), 'unknown_port', '该网段没有登记端口：' + req.port);
    for (const sourceId of req.sources) {
      const policyCollector = binding.collectors.find((collector) => collector.id === sourceId);
      const policyGrant = policyCollector && policyCollector.ports.includes(req.port) &&
        policyCollector.kinds.includes(req.kind);
      const registered = db.collectorRegAt(scopeKey(req.scope), sourceId, plan.starts);
      const registryGrant = registered && registered.ports.includes(req.port) &&
        registered.kinds.includes(req.kind);
      check(policyGrant || registryGrant, 'coverage_source_unauthorized',
        '来源 ' + sourceId + ' 没有 ' + req.port + '/' + req.kind + ' 的采集权限');
    }
  }
  const event = db.append('coverage', plan.id, at, { raw, plan });
  db.addCoveragePlan(plan, event);
  return { sequence: event.seq, id: plan.id, activeFrom: iso(plan.starts),
    requirements: plan.requirements.length };
}

export function registerCollector(db, raw, at) {
  const registration = parseCollectorRequest(raw);
  check(registration.starts <= at, 'collector_future', '采集端生效时间不能晚于办理时间');
  const prior = db.operation('collector', registration.id);
  if (prior && hash(prior.body.raw) === hash(raw)) {
    return { duplicate: true, sequence: prior.seq, id: registration.id };
  }
  const policyRaw = db.policyAt(at, at);
  check(policyRaw, 'no_policy', '登记采集端前须先登记网段政策');
  const policy = buildPolicy(policyRaw);
  const binding = policy.bindings.get(scopeKey(registration.scope));
  check(binding, 'unknown_scope', '采集端所属网段未登记：' + scopeKey(registration.scope));
  for (const link of registration.takesOver) {
    const policyCollector = binding.collectors.find((collector) => collector.id === link.collector);
    const oldRegistration = db.collectorRegAt(scopeKey(registration.scope), link.collector,
      registration.starts);
    check(policyCollector || oldRegistration, 'unknown_collector',
      '交接来源未登记：' + link.collector);
    const grants = policyCollector ? { ports: policyCollector.ports, kinds: policyCollector.kinds }
      : oldRegistration;
    if (link.port) check(grants.ports.includes(link.port), 'handover_port',
      '交接来源未登记端口：' + link.port);
    if (link.kind) check(grants.kinds.includes(link.kind), 'handover_kind',
      '交接来源未登记观察类型：' + link.kind);
  }
  const record = { ...registration, scopeKey: scopeKey(registration.scope) };
  const event = db.append('collector', registration.id, at, { raw, registration: record });
  db.addCollectorReg(record, event);
  return { duplicate: false, sequence: event.seq, id: registration.id,
    activeFrom: iso(registration.starts), scope: registration.scope,
    ports: registration.ports, kinds: registration.kinds, takesOver: registration.takesOver.length };
}

export function stopCollection(db, raw, at) {
  const stop = parseStopRequest(raw);
  check(!db.operation('collection-stop', stop.id), 'stop_exists', '停止采集登记编号已使用：' + stop.id);
  const policyRaw = db.policyAt(at, at);
  check(policyRaw, 'no_policy', '登记停止前须先登记网段政策');
  const policy = buildPolicy(policyRaw);
  const binding = policy.bindings.get(scopeKey(stop.scope));
  check(binding, 'unknown_scope', '停止登记引用未登记网段');
  const stopsAt = stop.stopsAt ?? at;
  check(stopsAt <= at, 'stop_future', '停止生效时间不能晚于办理时间');
  if (stop.collector) {
    const policyCollector = binding.collectors.find((collector) => collector.id === stop.collector);
    const registered = db.collectorRegAt(scopeKey(stop.scope), stop.collector, stopsAt);
    check(policyCollector || registered, 'unknown_collector', '停止的采集端未登记：' + stop.collector);
    const grantedPorts = new Set([...(policyCollector?.ports ?? []), ...(registered?.ports ?? [])]);
    const grantedKinds = new Set([...(policyCollector?.kinds ?? []), ...(registered?.kinds ?? [])]);
    if (stop.port) check(grantedPorts.has(stop.port), 'stop_port', '该采集端未登记端口：' + stop.port);
    if (stop.kind) check(grantedKinds.has(stop.kind), 'stop_kind', '该采集端未登记观察类型：' + stop.kind);
  }
  const record = { ...stop, stopsAt, scopeKey: scopeKey(stop.scope) };
  const event = db.append('collection-stop', stop.id, at, { raw, stop: record });
  db.addStop(record, event);
  return { sequence: event.seq, id: stop.id, stopsAt: iso(stopsAt), scope: stop.scope };
}

export function openGap(db, raw, at) {
  const draft = parseGapRequest(raw);
  check(!db.operation('coverage-gap', draft.id), 'gap_exists', '补核任务编号已使用：' + draft.id);
  const openedAt = draft.openedAt ?? at;
  check(openedAt <= at, 'gap_future', '补核任务不能在办理时间之后开启');
  const key = scopeKey(draft.scope);
  const policyRaw = db.policyAt(openedAt, at);
  check(policyRaw, 'no_policy', '开启补核时该网段尚无政策登记');
  const policy = buildPolicy(policyRaw);
  check(policy.bindings.has(key), 'unknown_scope', '补核范围未登记：' + key);
  const { requirements } = resolveRequirements(db, key, openedAt, at, policy);
  const req = requirements.find((item) => item.port === draft.port && item.kind === draft.kind);
  check(req, 'coverage_requirement_missing',
    '端口 ' + draft.port + ' 的 ' + draft.kind + ' 不在必需覆盖登记中');
  const stops = db.stopsForScope(key, at).filter((stop) => stop.stops <= openedAt);
  const facts = db.coverageFacts(key, draft.port, draft.kind, openedAt, at);
  const report = evaluateRequirement(req, facts, stops, openedAt, policy.starts);
  check(report.state === 'backfill', 'gap_not_needed',
    '该覆盖项当前为 ' + report.state + '：仍有可信覆盖或已明确停止，不应开补核任务');
  for (const row of db.list('coverage-gap', 0, 5000)) {
    const existing = row.body.raw;
    const sameSlot = scopeKey(existing.scope) === key &&
      existing.port === draft.port && existing.kind === draft.kind;
    if (sameSlot && !db.operation('gap-resolve', row.subject)) {
      check(false, 'gap_open', '同一端口与观察类型已有未结补核任务：' + row.subject);
    }
  }
  const gapSince = report.gapSince ?? openedAt;
  const gap = {
    ...draft, openedAt, gapSince, state: report.state,
    requirement: { id: req.id, sources: req.sources, maxAgeSeconds: req.maxAgeSeconds },
  };
  const event = db.append('coverage-gap', draft.id, at, { raw, gap });
  return { sequence: event.seq, id: draft.id, state: report.state, gapSince: iso(gapSince) };
}

export function resolveGap(db, raw, at) {
  shape(raw, 'gap-resolution', ['id', 'operator', 'decision', 'note']);
  code(raw.id, 'gap.id');
  code(raw.operator, 'gap.operator');
  choose(raw.decision, ['recovered', 'closed'], 'gap.decision');
  words(raw.note, 'gap.note', 400);
  const original = db.operation('coverage-gap', raw.id);
  check(original && !db.operation('gap-resolve', raw.id), 'gap_unavailable', '没有待处理的补核任务');
  check(original.body.raw.owner === raw.operator, 'wrong_owner', '仅任务责任人可办理补核结论');
  const gap = original.body.gap;
  let evidence = [];
  if (raw.decision === 'recovered') {
    const key = scopeKey(gap.scope);
    const policyRaw = db.policyAt(at, at);
    check(policyRaw, 'no_policy', '办理恢复时网段政策缺失');
    const policy = buildPolicy(policyRaw);
    const { requirements } = resolveRequirements(db, key, at, at, policy);
    const req = requirements.find((item) => item.port === gap.port && item.kind === gap.kind);
    check(req, 'recovery_missing', '对应的端口与观察类型覆盖要求已不存在');
    const stops = db.stopsForScope(key, at);
    const facts = db.coverageFacts(key, gap.port, gap.kind, at, at);
    const report = evaluateRequirement(req, facts, stops, at, policy.starts);
    check(report.state === 'covered', 'recovery_missing',
      '该端口×类型仍无当前可信覆盖，其他端口来件不能代替');
    const boundary = gap.gapSince ?? original.at;
    evidence = facts.filter((fact) => fact.captured > boundary).map((fact) => fact.id).sort(compare);
    check(evidence.length > 0, 'recovery_missing',
      '缺口之后未在该端口采到该类型的实际观察，不能确认恢复');
  }
  const outcome = { raw, evidence, original: original.seq };
  const event = db.append('gap-resolve', raw.id, at, outcome);
  return { sequence: event.seq, id: raw.id, decision: raw.decision, evidence };
}

export function gapStatus(db, id) {
  code(id, 'gap.id');
  const original = db.operation('coverage-gap', id);
  check(original, 'missing_gap', '未找到补核任务');
  const resolved = db.operation('gap-resolve', id);
  const gap = original.body.gap;
  return {
    id, openedAt: iso(original.at),
    opening: {
      ...original.body.raw,
      openedAt: iso(gap.openedAt),
      gapSince: gap.gapSince ? iso(gap.gapSince) : null,
      state: gap.state, requirement: gap.requirement,
    },
    status: resolved ? resolved.body.raw.decision : 'open',
    resolution: resolved ? {
      at: iso(resolved.at), operator: resolved.body.raw.operator,
      decision: resolved.body.raw.decision, note: resolved.body.raw.note,
      evidence: resolved.body.evidence ?? [],
    } : null,
  };
}

export function collectorStatus(db, raw, now) {
  shape(raw, 'collector-status', [], ['id', 'collector', 'scope', 'reference']);
  const id = code(raw.id ?? raw.collector, 'collector.id');
  const scopeFilter = Object.hasOwn(raw, 'scope') ? parseScope(raw.scope) : null;
  const at = Object.hasOwn(raw, 'reference') ? instant(raw.reference, 'reference') : now;
  check(at <= now, 'future_query', '不能查看未来的采集端交接情况');
  const keyFilter = scopeFilter ? scopeKey(scopeFilter) : null;
  const registrations = db.collectorRegistrations(id, keyFilter);
  const policy = policyAtOrNull(db, at, at);
  const policyBindings = [];
  if (policy) {
    for (const binding of policy.bindings.values()) {
      if (keyFilter && scopeKey(binding.scope) !== keyFilter) continue;
      const collector = binding.collectors.find((item) => item.id === id);
      if (collector) {
        policyBindings.push({ scope: binding.scope, origin: 'policy', ports: collector.ports,
          kinds: collector.kinds, maxAgeSeconds: collector.maxAgeSeconds });
      }
    }
  }
  const facts = db.collectorFacts(id, keyFilter, at);
  const bySlot = groupEvidenceBySlot(facts).map((slot) => ({
    port: slot.port, kind: slot.kind, count: slot.count,
    from: iso(slot.from), to: iso(slot.to), evidence: slot.evidence,
  }));
  const byKind = {};
  for (const fact of facts) {
    const kind = fact.body.item.kind;
    byKind[kind] = (byKind[kind] ?? 0) + 1;
  }
  const plan = db.coveragePlanAt(at, at);
  const assignments = [];
  if (plan) {
    const scopeKeys = new Set(plan.requirements.map((req) => scopeKey(req.scope)));
    for (const key of scopeKeys) {
      const stops = db.stopsForScope(key, at);
      for (const req of plan.requirements) {
        if (scopeKey(req.scope) !== key || !req.sources.includes(id)) continue;
        const report = evaluateRequirement(req,
          db.coverageFacts(key, req.port, req.kind, at, at), stops, at, plan.starts);
        const source = report.sources.find((item) => item.id === id);
        assignments.push({ plan: plan.id, scope: req.scope, port: req.port, kind: req.kind,
          requirementState: report.state, sourceState: source?.state ?? 'not_assigned',
          until: source?.until ? iso(source.until) : null });
      }
    }
  }
  const handover = [];
  const tookOver = [];
  const seenTakeover = new Set();
  const addTakeover = (entry) => {
    const key = JSON.stringify(entry);
    if (seenTakeover.has(key)) return;
    seenTakeover.add(key);
    tookOver.push(entry);
  };
  for (const row of registrations) {
    const reg = row.registration;
    const effective = reg.starts;
    for (const link of reg.takesOver ?? []) {
      const oldFacts = db.collectorFacts(link.collector, scopeKey(reg.scope), at)
        .filter((fact) => (!link.port || fact.body.item.port === link.port) &&
          (!link.kind || fact.body.item.kind === link.kind));
      const before = oldFacts.filter((fact) => fact.captured < effective);
      const after = oldFacts.filter((fact) => fact.captured >= effective);
      const historyOnly = groupEvidenceBySlot(before).map((slot) => ({
        port: slot.port, kind: slot.kind, count: slot.count,
        from: iso(slot.from), to: iso(slot.to), evidence: slot.evidence }));
      const overlap = groupEvidenceBySlot(after).map((slot) => ({
        port: slot.port, kind: slot.kind, count: slot.count,
        from: iso(slot.from), to: iso(slot.to), evidence: slot.evidence }));
      handover.push({ scope: reg.scope, fromCollector: link.collector, toCollector: id,
        port: link.port, kind: link.kind, effective: iso(effective), historyOnly, overlap });
      for (const slot of historyOnly) {
        addTakeover({ scope: reg.scope, port: slot.port, kind: slot.kind,
          fromCollector: link.collector, via: 'evidence',
          historyFrom: slot.from, historyTo: slot.to });
      }
      if (link.port && link.kind) {
        addTakeover({ scope: reg.scope, port: link.port, kind: link.kind,
          fromCollector: link.collector, via: 'declared' });
      }
    }
  }
  for (const assignment of assignments) {
    addTakeover({ scope: assignment.scope, port: assignment.port, kind: assignment.kind,
      fromCollector: null, via: 'plan', plan: assignment.plan, sourceState: assignment.sourceState });
  }
  return {
    id, reference: iso(at),
    registrations: registrations.map((row) => ({
      id: row.registration.id, scope: row.registration.scope, activeFrom: iso(row.starts),
      registeredAt: iso(row.recorded), operator: row.registration.operator,
      ports: row.registration.ports, kinds: row.registration.kinds,
      maxAgeSeconds: row.registration.maxAgeSeconds, note: row.registration.note,
      takesOver: row.registration.takesOver,
    })),
    policyBindings,
    evidence: { total: facts.length, byKind, bySlot },
    assignments, handover, tookOver,
  };
}
