import { check, code, hash, iso } from '../input.mjs';
import { authorize, decodeBatch } from '../ipv6/observation.mjs';
import { inspectFact } from '../topology/classify.mjs';
import { buildPolicy, getBinding, scopeKey } from '../topology/policy.mjs';

export function policyAt(db, effective, known) {
  const raw = db.policyAt(effective, known);
  check(raw, 'no_policy', '指定时点未登记政策');
  return buildPolicy(raw);
}

export function installInitial(db, raw, at) {
  const policy = buildPolicy(raw);
  check(!db.policyAt(Number.MAX_SAFE_INTEGER, at), 'already_registered', '初始政策已存在');
  check(policy.starts <= at, 'initial_future', '初始政策不能在未来生效');
  const event = db.append('initial', policy.id, at, { raw });
  db.addPolicy(policy, event);
  return { policy: policy.id, digest: policy.digest, sequence: event.seq };
}

export function ingest(db, raw, at) {
  const id = code(raw?.id, 'capture.id');
  const known = db.operation('capture', id);
  if (known) {
    check(known.body.digest === hash(raw), 'capture_reused', '该批次编号已有不同原始材料');
    return { duplicate: true, sequence: known.seq, entries: known.body.entries };
  }
  const capture = decodeBatch(raw, at);
  const versions = new Map();
  const scopeKeyValue = scopeKey(capture.scope);
  const prepared = capture.entries.map((item) => {
    check(!db.factExists(item.id), 'fact_reused', '观察编号已登记：' + item.id);
    if (!versions.has(item.captured)) versions.set(item.captured, policyAt(db, item.captured, at));
    const policy = versions.get(item.captured);
    const binding = getBinding(policy, capture.scope);
    let collector;
    try {
      collector = authorize(binding, item);
    } catch (error) {
      if (error?.code !== 'collector_unauthorized') throw error;
      const registered = db.collectorRegAt(scopeKeyValue, item.collector, item.captured);
      check(registered && registered.ports.includes(item.port) && registered.kinds.includes(item.kind),
        'collector_unauthorized', '采集端无该网段、交换口或记录类型的提交权限');
      collector = registered;
    }
    return {
      policy: policy.id,
      event: {
        item, assessment: inspectFact(binding, item), recorded: at,
        evidenceUntil: item.captured + collector.maxAgeSeconds * 1000,
      },
    };
  });
  const entries = prepared.map(({ policy, event }) => ({
    id: event.item.id, policy, reasons: event.assessment.violations,
  }));
  const batch = db.append('capture', capture.id, at, { raw, digest: capture.digest, entries });
  for (const { policy, event } of prepared) {
    db.addFact(scopeKey(capture.scope), policy, event, batch);
  }
  return { duplicate: false, sequence: batch.seq, entries };
}

export function fact(db, id) {
  code(id, 'observation.id');
  const stored = db.factById(id);
  check(stored, 'missing_fact', '未找到该观察');
  return {
    scope: stored.scope, policy: stored.policy, capturedAt: iso(stored.captured),
    recordedAt: iso(stored.recorded), sequence: stored.seq, ...stored.body,
  };
}
