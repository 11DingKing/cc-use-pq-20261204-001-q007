import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execute } from '../lib/service.mjs';
import { at, stamp } from '../examples/lab.mjs';

const EAST = { site: 'east', segment: 'counter' };
const WEST = { site: 'west', segment: 'counter' };
const P30 = '2001:db8:30::/64';
const P40 = '2001:db8:40::/64';
const TERM = '2001:db8:30::20';
const WEST_TERM = '2001:db8:40::20';
const TERM_MAC = '02:00:00:00:00:20';
const WEST_MAC = '02:00:00:00:00:40';
const BAD_MAC = '02:00:00:00:00:77';

function workspace(t) {
  const folder = mkdtempSync(join(tmpdir(), 'townlink-coverage-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, 'cases.sqlite');
  return { path, run(command, body, second) { return execute(path, command, body, at(second)); } };
}

function policy(twoSites = true) {
  const east = {
    id: 'east',
    segments: [{
      id: 'counter', requireDefault: true, heartbeatSeconds: 20,
      prefixes: [{ cidr: P30, autonomous: true, required: true }],
      routers: [{ id: 'gw', port: 'uplink', address: 'fe80::30:1', mac: '02:00:00:00:00:01',
        default: true, prefixes: [P30] }],
      collectors: [
        { id: 'uplink-cc', ports: ['uplink'], kinds: ['advertisement', 'heartbeat'], maxAgeSeconds: 120 },
        { id: 'term-a', ports: ['terminal'], kinds: ['neighbor', 'heartbeat'], maxAgeSeconds: 30 },
      ],
      neighbors: [{ id: 'console', port: 'terminal', address: TERM, mac: TERM_MAC, required: true }],
    }],
  };
  const west = {
    id: 'west',
    segments: [{
      id: 'counter', requireDefault: true, heartbeatSeconds: 20,
      prefixes: [{ cidr: P40, autonomous: true, required: true }],
      routers: [{ id: 'gw-w', port: 'uplink', address: 'fe80::40:1', mac: '02:00:00:00:00:41',
        default: true, prefixes: [P40] }],
      collectors: [
        { id: 'west-up', ports: ['uplink'], kinds: ['advertisement', 'heartbeat'], maxAgeSeconds: 120 },
        { id: 'west-term', ports: ['terminal'], kinds: ['neighbor', 'heartbeat'], maxAgeSeconds: 30 },
      ],
      neighbors: [{ id: 'console-w', port: 'terminal', address: WEST_TERM, mac: WEST_MAC, required: true }],
    }],
  };
  return { id: 'cov-base', activeFrom: stamp(0), sites: twoSites ? [east, west] : [east] };
}

function ra(id, second, overrides = {}) {
  return { id, collector: 'uplink-cc', port: 'uplink', kind: 'advertisement', capturedAt: stamp(second),
    body: { source: 'fe80::30:1', mac: '02:00:00:00:00:01', hopLimit: 255, routerSeconds: 120,
      preference: 'medium', prefixes: [{ prefix: P30, validSeconds: 120, preferredSeconds: 90,
        autonomous: true, onLink: true }], ...overrides } };
}

function hb(id, second, collector, port, sequence, healthy = true) {
  return { id, collector, port, kind: 'heartbeat', capturedAt: stamp(second),
    body: { healthy, sequence } };
}

function nb(id, second, overrides = {}) {
  return { id, collector: 'term-a', port: 'terminal', kind: 'neighbor', capturedAt: stamp(second),
    body: { address: TERM, mac: TERM_MAC, state: 'present', ...overrides } };
}

function westNb(id, second) {
  return { id, collector: 'west-term', port: 'terminal', kind: 'neighbor', capturedAt: stamp(second),
    body: { address: WEST_TERM, mac: WEST_MAC, state: 'present' } };
}

function westRa(id, second) {
  return { id, collector: 'west-up', port: 'uplink', kind: 'advertisement', capturedAt: stamp(second),
    body: { source: 'fe80::40:1', mac: '02:00:00:00:00:41', hopLimit: 255, routerSeconds: 120,
      preference: 'medium', prefixes: [{ prefix: P40, validSeconds: 120, preferredSeconds: 90,
        autonomous: true, onLink: true }] } };
}

const packet = (id, entries, scope = EAST) => ({ id, scope, entries });

const dayPlan = (id = 'cov-day', active = 0, terminalSources = ['term-a']) => {
  const term = (scope, site, sources) => [
    { id: id + '-req-' + site + '-up-ra', scope, port: 'uplink', kind: 'advertisement',
      sources: site === 'east' ? ['uplink-cc'] : ['west-up'], maxAgeSeconds: 120 },
    { id: id + '-req-' + site + '-up-hb', scope, port: 'uplink', kind: 'heartbeat',
      sources: site === 'east' ? ['uplink-cc'] : ['west-up'], maxAgeSeconds: 30 },
    { id: id + '-req-' + site + '-tm-n', scope, port: 'terminal', kind: 'neighbor',
      sources, maxAgeSeconds: 30 },
    { id: id + '-req-' + site + '-tm-hb', scope, port: 'terminal', kind: 'heartbeat',
      sources, maxAgeSeconds: 30 },
  ];
  return { id, operator: 'dispatch', activeFrom: stamp(active),
    note: '白班端口×类型覆盖表',
    requirements: [...term(EAST, 'east', terminalSources), ...term(WEST, 'west', ['west-term'])] };
};

const eastPlan = (id = 'cov-east', active = 0, terminalSources = ['term-a']) => ({
  id, operator: 'dispatch', activeFrom: stamp(active), note: '东网点覆盖表',
  requirements: [
    { id: id + '-up-ra', scope: EAST, port: 'uplink', kind: 'advertisement',
      sources: ['uplink-cc'], maxAgeSeconds: 120 },
    { id: id + '-up-hb', scope: EAST, port: 'uplink', kind: 'heartbeat',
      sources: ['uplink-cc'], maxAgeSeconds: 30 },
    { id: id + '-tm-n', scope: EAST, port: 'terminal', kind: 'neighbor',
      sources: terminalSources, maxAgeSeconds: 30 },
    { id: id + '-tm-hb', scope: EAST, port: 'terminal', kind: 'heartbeat',
      sources: terminalSources, maxAgeSeconds: 30 },
  ],
});

const reqAt = (view, port, kind) =>
  view.scopes[0].requirements.find((item) => item.port === port && item.kind === kind);

test('port×kind coverage exposes the terminal gap that an uplink heartbeat still hides', (t) => {
  const { run } = workspace(t);
  run('initial', policy(true), 0);
  run('capture', packet('start-east', [ra('up-ra-1', 2), hb('up-hb-1', 2, 'uplink-cc', 'uplink', 1),
    nb('tm-n-1', 2), hb('tm-hb-1', 2, 'term-a', 'terminal', 1)]), 3);
  run('capture', packet('start-west', [westRa('west-ra-1', 2), westNb('west-n-1', 2),
    hb('west-hb-1', 2, 'west-term', 'terminal', 1)], WEST), 3);
  run('coverage', dayPlan(), 6);

  const early = run('coverage-status', { scope: EAST }, 8);
  assert.equal(early.scopes[0].plan.id, 'cov-day');
  assert.equal(early.scopes[0].counts.backfill, 0);
  assert.equal(reqAt(early, 'terminal', 'neighbor').state, 'covered');

  // 终端接入口停止来件；上联口的健康心跳与通告持续交错到达
  run('capture', packet('up-r1', [hb('up-hb-2', 8, 'uplink-cc', 'uplink', 2), ra('up-ra-2', 8)]), 10);
  run('capture', packet('up-r2', [hb('up-hb-3', 18, 'uplink-cc', 'uplink', 3)]), 20);
  run('collection-stop', { id: 'stop-west-terminal', operator: 'lead', scope: WEST,
    collector: 'west-term', port: 'terminal', kind: 'neighbor', stoppedAt: stamp(26),
    reason: '西网点终端接入交换机断电，停用邻居采集' }, 28);
  run('capture', packet('up-r3', [hb('up-hb-4', 38, 'uplink-cc', 'uplink', 4)]), 40);

  // 旧汇总仍因上联口心跳认为网段有观察覆盖
  const old = run('status', { scope: EAST }, 36);
  assert.equal(old.collection.kind, 'observed');
  assert.ok(old.collection.heartbeat.some((item) => item.key === 'uplink-cc/uplink' && item.kind === 'healthy'));

  // 新的端口×类型视图：终端两类观察已断档，上联口仍可信
  const view = run('coverage-status', { scope: EAST }, 36);
  assert.equal(reqAt(view, 'uplink', 'heartbeat').state, 'covered');
  assert.equal(reqAt(view, 'uplink', 'advertisement').state, 'covered');
  const terminalNeighbor = reqAt(view, 'terminal', 'neighbor');
  assert.equal(terminalNeighbor.state, 'backfill');
  assert.equal(terminalNeighbor.gapSince, stamp(32));
  assert.equal(terminalNeighbor.sources[0].state, 'stale');
  assert.equal(reqAt(view, 'terminal', 'heartbeat').state, 'backfill');

  // 西网点终端邻居被明确停止：第三种状态，且不会被开成补核任务
  const westView = run('coverage-status', { scope: WEST }, 31);
  const westTmN = westView.scopes[0].requirements.find((r) => r.port === 'terminal' && r.kind === 'neighbor');
  assert.equal(westTmN.state, 'stopped');
  assert.equal(westTmN.sources[0].state, 'stopped');
  assert.equal(westTmN.stop.id, 'stop-west-terminal');
  assert.throws(() => run('coverage-gap', { id: 'gap-west', scope: WEST, port: 'terminal',
    kind: 'neighbor', owner: 'desk-w', operator: 'duty', reason: 'x' }, 31), { code: 'gap_not_needed' });

  const region = run('coverage-status', {}, 36);
  assert.deepEqual(region.scopes.map((s) => s.scope.site), ['east', 'west']);
  assert.equal(region.counts.backfill >= 2, true);
  assert.equal(run('verify', {}, 41).coveragePlan, 1);
});

test('gap recovery only closes after post-gap same-port same-kind business evidence and a new collector takes over', (t) => {
  const { run } = workspace(t);
  run('initial', policy(false), 0);
  run('capture', packet('start', [ra('up-ra-1', 2), hb('up-hb-1', 2, 'uplink-cc', 'uplink', 1),
    nb('tm-n-1', 2), hb('tm-hb-1', 2, 'term-a', 'terminal', 1)]), 3);
  run('coverage', eastPlan('cov-day'), 6);
  run('capture', packet('up-r1', [hb('up-hb-2', 8, 'uplink-cc', 'uplink', 2), ra('up-ra-2', 8)]), 10);
  run('capture', packet('up-r2', [hb('up-hb-3', 18, 'uplink-cc', 'uplink', 3)]), 20);
  run('capture', packet('up-r3', [hb('up-hb-4', 38, 'uplink-cc', 'uplink', 4)]), 40);

  const opened = run('coverage-gap', { id: 'gap-tm-n', scope: EAST, port: 'terminal', kind: 'neighbor',
    owner: 'desk-terminal', operator: 'duty', reason: '终端接入口邻居观察断档，需补核' }, 41);
  assert.equal(opened.state, 'backfill');
  assert.equal(opened.gapSince, stamp(32));
  assert.throws(() => run('coverage-gap', { id: 'gap-tm-n-2', scope: EAST, port: 'terminal',
    kind: 'neighbor', owner: 'desk-terminal', operator: 'duty', reason: '重复' }, 42), { code: 'gap_open' });

  // 责任人校验
  assert.throws(() => run('gap-resolve', { id: 'gap-tm-n', operator: 'ops',
    decision: 'recovered', note: '冒名办结' }, 42), { code: 'wrong_owner' });

  // 同口不同类型的新件（终端心跳）与其他口来件都不能结束待办
  run('capture', packet('wrong-kind', [hb('tm-hb-late', 42, 'term-a', 'terminal', 2)]), 43);
  assert.throws(() => run('gap-resolve', { id: 'gap-tm-n', operator: 'desk-terminal',
    decision: 'recovered', note: '以为心跳恢复即可' }, 45), { code: 'recovery_missing' });

  // 登记新采集端并声明接手关系；它随后获得与政策采集端同等的来件授权
  const registered = run('collector', { id: 'term-b', operator: 'dispatch', scope: EAST,
    activeFrom: stamp(45), ports: ['terminal'], kinds: ['neighbor', 'heartbeat'], maxAgeSeconds: 30,
    takesOver: [
      { collector: 'term-a', port: 'terminal', kind: 'neighbor' },
      { collector: 'term-a', port: 'terminal', kind: 'heartbeat' },
    ], note: '终端口补核采集端' }, 46);
  assert.equal(registered.duplicate, false);

  // 新交班覆盖表允许两个来源分担同一终端口
  run('coverage', eastPlan('cov-handover', 45, ['term-a', 'term-b']), 47);
  const before = run('coverage-status', { scope: EAST }, 48);
  const slot = reqAt(before, 'terminal', 'neighbor');
  assert.equal(slot.state, 'backfill');
  assert.equal(slot.gap.id, 'gap-tm-n');
  assert.equal(slot.gap.status, 'open');

  // 缺口之后由新采集端在同一端口、同一类型采到真实邻居业务观察
  run('capture', packet('backfill', [
    { id: 'tm-n-new', collector: 'term-b', port: 'terminal', kind: 'neighbor', capturedAt: stamp(49),
      body: { address: TERM, mac: TERM_MAC, state: 'present' } },
    { id: 'tm-hb-b', collector: 'term-b', port: 'terminal', kind: 'heartbeat', capturedAt: stamp(49),
      body: { healthy: true, sequence: 1 } },
  ]), 51);
  const after = run('coverage-status', { scope: EAST }, 52);
  const recoveredSlot = reqAt(after, 'terminal', 'neighbor');
  assert.equal(recoveredSlot.state, 'covered');
  assert.deepEqual(recoveredSlot.trustedSources, ['term-b']);
  assert.equal(recoveredSlot.gap.status, 'open'); // 有证据不等于待办自动结束

  // 旧来源明确停止；该端口仍有新来源的可信覆盖
  run('collection-stop', { id: 'stop-term-a-neighbor', operator: 'lead', scope: EAST,
    collector: 'term-a', port: 'terminal', kind: 'neighbor', stoppedAt: stamp(53),
    reason: '旧终端采集人撤场，邻居采集交由 term-b' }, 53);
  const shared = run('coverage-status', { scope: EAST }, 54);
  const sharedSlot = reqAt(shared, 'terminal', 'neighbor');
  assert.equal(sharedSlot.state, 'covered');
  assert.deepEqual(sharedSlot.sources.map((s) => [s.id, s.state]),
    [['term-a', 'stopped'], ['term-b', 'fresh']]);

  const resolution = run('gap-resolve', { id: 'gap-tm-n', operator: 'desk-terminal',
    decision: 'recovered', note: 'term-b 在终端口补采到登记邻居的 present 观察' }, 56);
  assert.deepEqual(resolution.evidence, ['tm-n-new']);
  const status = run('gap-status', { id: 'gap-tm-n' }, 57);
  assert.equal(status.status, 'recovered');
  assert.deepEqual(status.resolution.evidence, ['tm-n-new']);
  assert.equal(status.opening.gapSince, stamp(32));

  // 交接查询：接手的证据类型 + 旧时段只剩历史
  const handover = run('collector-status', { id: 'term-b' }, 57);
  assert.equal(handover.evidence.total, 2);
  assert.deepEqual(handover.evidence.byKind, { neighbor: 1, heartbeat: 1 });
  const neighborHandover = handover.handover.find((h) => h.kind === 'neighbor');
  assert.deepEqual(neighborHandover.historyOnly.map((slot) => slot.evidence), [['tm-n-1']]);
  assert.equal(neighborHandover.historyOnly[0].from, stamp(2));
  assert.equal(neighborHandover.historyOnly[0].to, stamp(2));
  assert.ok(handover.tookOver.some((item) => item.port === 'terminal' && item.kind === 'neighbor' &&
    item.fromCollector === 'term-a' && item.via === 'evidence'));
  assert.ok(handover.assignments.some((a) => a.port === 'terminal' && a.kind === 'neighbor' &&
    a.sourceState === 'fresh'));

  // 完全相同的采集端登记重复提交是幂等的，不追加日志
  const duplicateBody = { id: 'term-b', operator: 'dispatch', scope: EAST,
    activeFrom: stamp(45), ports: ['terminal'], kinds: ['neighbor', 'heartbeat'], maxAgeSeconds: 30,
    takesOver: [
      { collector: 'term-a', port: 'terminal', kind: 'neighbor' },
      { collector: 'term-a', port: 'terminal', kind: 'heartbeat' },
    ], note: '终端口补核采集端' };
  const duplicate = run('collector', duplicateBody, 58);
  assert.equal(duplicate.duplicate, true);

  const verified = run('verify', {}, 60);
  assert.equal(verified.collectorReg, 1);
  assert.equal(verified.coveragePlan, 2);
  assert.equal(verified.collectionStop, 1);
  const resolvedAudit = run('audit', { kind: 'gap-resolve', limit: 10 }, 60);
  assert.deepEqual(resolvedAudit.results.map((r) => r.subject), ['gap-tm-n']);
});

test('a confirmed port anomaly stays visible after collection stops and evidence ages out', (t) => {
  const { run } = workspace(t);
  run('initial', policy(false), 0);
  run('capture', packet('start', [nb('tm-n-1', 2), hb('tm-hb-1', 2, 'term-a', 'terminal', 1)]), 3);
  run('capture', packet('bad', [nb('tm-n-bad', 5, { mac: BAD_MAC })]), 5);
  run('coverage', eastPlan('cov-day'), 6);
  const incident = run('incident', { id: 'inc-terminal-bad', scope: EAST, code: 'neighbor_blocked',
    key: TERM, owner: 'desk-terminal', operator: 'ops' }, 7);
  assert.deepEqual(incident.issue.evidence, ['tm-n-bad']);
  run('collection-stop', { id: 'stop-term-a-all', operator: 'lead', scope: EAST,
    collector: 'term-a', reason: '终端采集端整体停用' }, 60);

  // 很久以后：证据全部过有效期、来源已停止，异常记录仍在
  const late = run('coverage-status', { scope: EAST }, 100);
  const terminal = late.scopes[0].ports.find((p) => p.port === 'terminal');
  assert.ok(terminal.anomalies.some((a) => a.code === 'neighbor_identity' && a.factId === 'tm-n-bad'));
  assert.ok(late.scopes[0].anomalies.some((a) => a.factId === 'tm-n-bad'));

  const portView = run('ports', { scope: EAST, port: 'terminal', reference: stamp(100) }, 100);
  assert.equal(portView.ports[0].retainedAnomalies[0].factId, 'tm-n-bad');
  assert.equal(portView.ports[0].retainedAnomalies[0].key, TERM);

  const incidentStatus = run('incident-status', { id: 'inc-terminal-bad' }, 100);
  assert.equal(incidentStatus.status, 'open');
  assert.deepEqual(incidentStatus.opening.issue.evidence, ['tm-n-bad']);

  assert.equal(run('verify', {}, 100).collectionStop, 1);
});

test('coverage registration rejects unknown sources, unknown slots and duplicate slots', (t) => {
  const { run } = workspace(t);
  run('initial', policy(false), 0);
  const east = eastPlan('cov-east');
  east.requirements[0].sources = ['ghost-collector'];
  assert.throws(() => run('coverage', east, 6), { code: 'coverage_source_unauthorized' });
  east.requirements[0].sources = ['uplink-cc'];
  east.requirements[0].port = 'core-switch';
  assert.throws(() => run('coverage', east, 6), { code: 'unknown_port' });
  east.requirements[0].port = 'uplink';
  east.requirements.push({ ...east.requirements[0], id: 'dup-slot' });
  assert.throws(() => run('coverage', east, 6), { code: 'duplicate_requirement' });
  east.requirements.pop();
  const ok = run('coverage', east, 6);
  assert.equal(ok.requirements, 4);
  assert.throws(() => run('coverage', east, 7), { code: 'coverage_exists' });
  // 新采集端登记后即可被覆盖计划引用并授权来件
  run('collector', { id: 'term-b', operator: 'dispatch', scope: EAST, activeFrom: stamp(10),
    ports: ['terminal'], kinds: ['neighbor', 'heartbeat'], maxAgeSeconds: 30 }, 11);
  const plan2 = eastPlan('cov-b', 10, ['term-b']);
  assert.equal(run('coverage', plan2, 12).requirements, 4);
});

test('synthetic policy coverage, requirement-level stop, closed gap and command aliases', (t) => {
  const { run } = workspace(t);
  run('initial', policy(false), 0);
  run('capture', packet('start', [ra('up-ra-1', 2), hb('up-hb-1', 2, 'uplink-cc', 'uplink', 1),
    nb('tm-n-1', 2), hb('tm-hb-1', 2, 'term-a', 'terminal', 1)]), 3);

  // 未登记覆盖计划时，coverage-status 按政策拓扑合成端口×类型要求
  const view = run('coverage-status', { scope: EAST }, 8);
  assert.equal(view.scopes[0].plan, null);
  assert.deepEqual(view.scopes[0].requirements.map((r) => r.port + '/' + r.kind).sort(),
    ['terminal/heartbeat', 'terminal/neighbor', 'uplink/advertisement', 'uplink/heartbeat']);
  assert.equal(view.scopes[0].counts.covered, 4);

  // 不带 collector 的停止记录表示整个端口×类型覆盖项明确停止
  run('collection-stop', { id: 'stop-tm-hb-slot', operator: 'lead', scope: EAST,
    port: 'terminal', kind: 'heartbeat', reason: '终端心跳通道停用' }, 10);
  const stopped = run('coverage-status', { scope: EAST }, 11);
  const tmHb = reqAt(stopped, 'terminal', 'heartbeat');
  assert.equal(tmHb.state, 'stopped');
  assert.equal(tmHb.stop.id, 'stop-tm-hb-slot');

  // 邻居证据过有效期后进入应补观察，待办可由责任人 closed 办结
  const late = run('coverage-status', { scope: EAST }, 40);
  assert.equal(reqAt(late, 'terminal', 'neighbor').state, 'backfill');
  run('coverage-gap', { id: 'gap-close', scope: EAST, port: 'terminal', kind: 'neighbor',
    owner: 'desk', operator: 'duty', reason: '终端口改造' }, 41);
  const closed = run('gap-resolve', { id: 'gap-close', operator: 'desk',
    decision: 'closed', note: '该端口撤销，不再补采' }, 42);
  assert.equal(closed.decision, 'closed');
  assert.deepEqual(closed.evidence, []);
  const gapView = run('coverage-gap-status', { id: 'gap-close' }, 43);
  assert.equal(gapView.status, 'closed');
  assert.equal(gapView.resolution.note, '该端口撤销，不再补采');

  // handover 别名可查政策内既有采集端的证据与分工
  const ho = run('handover', { id: 'term-a' }, 43);
  assert.equal(ho.id, 'term-a');
  assert.equal(ho.evidence.total, 2);
  assert.ok(ho.policyBindings.some((b) => b.origin === 'policy' && b.ports.includes('terminal')));
  assert.ok(ho.assignments.length >= 0);

  // 别名命令与规范命令落到同一处理器
  const viaAlias = run('coverage-view', { site: 'east' }, 43);
  assert.equal(viaAlias.scopes[0].scope.site, 'east');
  assert.equal(run('verify', {}, 43).collectionStop, 1);
});
