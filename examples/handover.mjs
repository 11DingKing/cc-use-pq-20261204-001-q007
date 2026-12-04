// 本地端到端核对：正常交班 + 采集断档补核。
// 用真实 CLI 子进程、独立临时库、文档专用 IPv6 地址与合成证据，
// 以不同端口（uplink/terminal）、不同观察类型（advertisement/neighbor/heartbeat）
// 与交错来件核对覆盖判定、缺口恢复闸门、采集端交接和历史查询。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ORIGIN = Date.parse('2026-12-04T08:00:00.000Z');
const at = (seconds) => ORIGIN + seconds * 1000;
const stamp = (seconds) => new Date(at(seconds)).toISOString();

const EAST = { site: 'east-bank', segment: 'counter' };
const PREFIX = '2001:db8:30::/64';
const TERMINAL = '2001:db8:30::20';
const GATEWAY_MAC = '02:00:00:00:00:01';
const TERMINAL_MAC = '02:00:00:00:00:20';
const BAD_MAC = '02:00:00:00:00:77';

const directory = mkdtempSync(join(tmpdir(), 'townlink-handover-'));
const file = join(directory, 'handover.sqlite');

function invoke(command, input, second) {
  const outcome = spawnSync(process.execPath,
    ['--disable-warning=ExperimentalWarning', 'bin/townlink.mjs', '--db', file,
      '--at', stamp(second), command],
    { input: JSON.stringify(input), encoding: 'utf8', timeout: 10000 });
  if (outcome.status !== 0) {
    throw new Error(command + ' failed: ' + (outcome.stderr || outcome.stdout || outcome.error));
  }
  return JSON.parse(outcome.stdout);
}

function expectError(command, input, second, code) {
  const outcome = spawnSync(process.execPath,
    ['--disable-warning=ExperimentalWarning', 'bin/townlink.mjs', '--db', file,
      '--at', stamp(second), command],
    { input: JSON.stringify(input), encoding: 'utf8', timeout: 10000 });
  assert.equal(outcome.status, 2, command + ' 应被拒收');
  const reported = JSON.parse(outcome.stderr);
  assert.equal(reported.error, code, command + ' 错误码应为 ' + code + '，实际 ' + reported.error);
  return reported;
}

const policy = {
  id: 'shift-base', activeFrom: stamp(0),
  sites: [{
    id: EAST.site,
    segments: [{
      id: EAST.segment, requireDefault: true, heartbeatSeconds: 20,
      prefixes: [{ cidr: PREFIX, autonomous: true, required: true }],
      routers: [{ id: 'gw-uplink', port: 'uplink', address: 'fe80::30:1', mac: GATEWAY_MAC,
        default: true, prefixes: [PREFIX] }],
      collectors: [
        { id: 'uplink-cc', ports: ['uplink'], kinds: ['advertisement', 'heartbeat'], maxAgeSeconds: 120 },
        { id: 'terminal-a', ports: ['terminal'], kinds: ['neighbor', 'heartbeat'], maxAgeSeconds: 30 },
      ],
      neighbors: [{ id: 'counter-console', port: 'terminal', address: TERMINAL,
        mac: TERMINAL_MAC, required: true }],
    }],
  }],
};

const ra = (id, second, extra = {}) => ({
  id, collector: 'uplink-cc', port: 'uplink', kind: 'advertisement', capturedAt: stamp(second),
  body: { source: 'fe80::30:1', mac: GATEWAY_MAC, hopLimit: 255, routerSeconds: 120,
    preference: 'medium',
    prefixes: [{ prefix: PREFIX, validSeconds: 120, preferredSeconds: 90, autonomous: true, onLink: true }],
    ...extra },
});
const hb = (id, second, collector, port, sequence, healthy = true) => ({
  id, collector, port, kind: 'heartbeat', capturedAt: stamp(second), body: { healthy, sequence },
});
const neighbor = (id, second, extra = {}) => ({
  id, collector: 'terminal-a', port: 'terminal', kind: 'neighbor', capturedAt: stamp(second),
  body: { address: TERMINAL, mac: TERMINAL_MAC, state: 'present', ...extra },
});
const packet = (id, entries) => ({ id, scope: EAST, entries });

const coveragePlan = (id, active, terminalSources) => ({
  id, operator: 'shift-lead', activeFrom: stamp(active),
  note: '网点交班：上联口与终端接入口分别登记必需覆盖',
  requirements: [
    { id: id + '-uplink-ra', scope: EAST, port: 'uplink', kind: 'advertisement',
      sources: ['uplink-cc'], maxAgeSeconds: 120 },
    { id: id + '-uplink-hb', scope: EAST, port: 'uplink', kind: 'heartbeat',
      sources: ['uplink-cc'], maxAgeSeconds: 30 },
    { id: id + '-terminal-neighbor', scope: EAST, port: 'terminal', kind: 'neighbor',
      sources: terminalSources, maxAgeSeconds: 30 },
    { id: id + '-terminal-hb', scope: EAST, port: 'terminal', kind: 'heartbeat',
      sources: terminalSources, maxAgeSeconds: 30 },
  ],
});

const slot = (view, port, kind) =>
  view.scopes[0].requirements.find((item) => item.port === port && item.kind === kind);

const checkpoints = {};

try {
  invoke('initial', policy, 0);

  // 开班：两个端口、三类观察各有一份健康来件
  invoke('capture', packet('shift-start', [
    ra('up-ra-1', 2),
    hb('up-hb-1', 2, 'uplink-cc', 'uplink', 1),
    neighbor('tm-n-1', 2),
    hb('tm-hb-1', 2, 'terminal-a', 'terminal', 1),
  ]), 3);

  // 先前已确定的终端口异常（MAC 不符），后续断采也必须保留
  invoke('capture', packet('terminal-bad', [neighbor('tm-n-bad', 5, { mac: BAD_MAC })]), 5);
  invoke('coverage', coveragePlan('cov-day', 0, ['terminal-a']), 6);
  const incident = invoke('incident', { id: 'inc-terminal-identity', scope: EAST,
    code: 'neighbor_blocked', key: TERMINAL, owner: 'desk-terminal', operator: 'ops' }, 7);
  checkpoints.incidentEvidence = incident.issue.evidence;
  assert.deepEqual(checkpoints.incidentEvidence, ['tm-n-bad']);

  // 终端接入口随后掉线；上联口的健康心跳与通告按交错节奏继续到达
  invoke('capture', packet('uplink-round-1', [hb('up-hb-2', 8, 'uplink-cc', 'uplink', 2), ra('up-ra-2', 8)]), 10);
  invoke('capture', packet('uplink-round-2', [hb('up-hb-3', 18, 'uplink-cc', 'uplink', 3)]), 20);
  invoke('capture', packet('uplink-round-3', [hb('up-hb-4', 38, 'uplink-cc', 'uplink', 4)]), 40);

  // 旧汇总口径：只要有一份健康心跳，网段 collection 仍是 observed
  const oldStatus = invoke('status', { scope: EAST }, 36);
  checkpoints.oldCollection = oldStatus.collection.kind;
  assert.equal(oldStatus.collection.kind, 'observed');

  // 新的端口×类型覆盖视图：终端邻居/心跳断档，上联口仍可信
  const gapView = invoke('coverage-status', { scope: EAST }, 36);
  checkpoints.terminalNeighborAtGap = slot(gapView, 'terminal', 'neighbor').state;
  assert.equal(slot(gapView, 'terminal', 'neighbor').state, 'backfill');
  assert.equal(slot(gapView, 'terminal', 'neighbor').gapSince, stamp(35));
  assert.equal(slot(gapView, 'uplink', 'heartbeat').state, 'covered');

  // 登记断档补核待办
  const opened = invoke('coverage-gap', { id: 'gap-terminal-neighbor', scope: EAST,
    port: 'terminal', kind: 'neighbor', owner: 'desk-terminal', operator: 'shift-lead',
    reason: '终端接入口邻居观察中断，上联口心跳不能替代' }, 41);
  checkpoints.gapSince = opened.gapSince;
  assert.equal(opened.gapSince, stamp(35));

  // 非责任人不能办结
  expectError('gap-resolve', { id: 'gap-terminal-neighbor', operator: 'ops',
    decision: 'recovered', note: '越权办结' }, 42, 'wrong_owner');

  // 同端口但不同类型（终端心跳）的新来件
  invoke('capture', packet('terminal-heartbeat-late',
    [hb('tm-hb-late', 42, 'terminal-a', 'terminal', 2)]), 43);
  // 其他口/其他类型的来件都不能结束待办：缺口后尚无同口同类型业务观察
  expectError('gap-resolve', { id: 'gap-terminal-neighbor', operator: 'desk-terminal',
    decision: 'recovered', note: '看到心跳就认为修好' }, 45, 'recovery_missing');

  // 正常交班：登记新采集端 terminal-b 并声明接手旧端的两类证据
  const registered = invoke('collector', { id: 'terminal-b', operator: 'shift-lead', scope: EAST,
    activeFrom: stamp(45), ports: ['terminal'], kinds: ['neighbor', 'heartbeat'], maxAgeSeconds: 30,
    takesOver: [
      { collector: 'terminal-a', port: 'terminal', kind: 'neighbor' },
      { collector: 'terminal-a', port: 'terminal', kind: 'heartbeat' },
    ], note: '交班后终端接入口补核采集端' }, 46);
  assert.equal(registered.duplicate, false);

  // 新覆盖表允许新旧两个来源分担同一终端口
  invoke('coverage', coveragePlan('cov-handover', 45, ['terminal-a', 'terminal-b']), 47);
  const beforeBackfill = invoke('coverage-status', { scope: EAST }, 48);
  assert.equal(slot(beforeBackfill, 'terminal', 'neighbor').gap.id, 'gap-terminal-neighbor');
  assert.equal(slot(beforeBackfill, 'terminal', 'neighbor').gap.status, 'open');

  // 缺口之后，新采集端在同一终端口采到登记邻居的真实业务观察
  invoke('capture', packet('terminal-backfill', [
    { id: 'tm-n-recovered', collector: 'terminal-b', port: 'terminal', kind: 'neighbor',
      capturedAt: stamp(49), body: { address: TERMINAL, mac: TERMINAL_MAC, state: 'present' } },
    hb('tm-hb-b-1', 49, 'terminal-b', 'terminal', 1),
  ]), 51);

  const afterEvidence = invoke('coverage-status', { scope: EAST }, 52);
  const recoveredSlot = slot(afterEvidence, 'terminal', 'neighbor');
  checkpoints.afterBackfillState = recoveredSlot.state;
  assert.equal(recoveredSlot.state, 'covered');
  assert.deepEqual(recoveredSlot.trustedSources, ['terminal-b']);
  assert.equal(recoveredSlot.gap.status, 'open'); // 证据到位不自动销待办

  // 旧来源明确停止采集；该段仍有新来源的可信覆盖（三种状态的分界）
  invoke('collection-stop', { id: 'stop-terminal-a', operator: 'shift-lead', scope: EAST,
    collector: 'terminal-a', port: 'terminal', kind: 'neighbor', stoppedAt: stamp(53),
    reason: '旧终端采集人交班撤场，邻居采集由 terminal-b 接手' }, 53);
  const shared = invoke('coverage-status', { scope: EAST }, 54);
  const sharedSlot = slot(shared, 'terminal', 'neighbor');
  checkpoints.sharedSources = sharedSlot.sources.map((s) => [s.id, s.state]);
  assert.deepEqual(checkpoints.sharedSources, [['terminal-a', 'stopped'], ['terminal-b', 'fresh']]);
  assert.equal(sharedSlot.state, 'covered');

  // 责任人凭缺口之后同口同类型证据确认恢复
  const resolution = invoke('gap-resolve', { id: 'gap-terminal-neighbor', operator: 'desk-terminal',
    decision: 'recovered', note: 'terminal-b 在终端口补采到登记邻居 present' }, 56);
  checkpoints.recoveryEvidence = resolution.evidence;
  assert.deepEqual(resolution.evidence, ['tm-n-recovered']);
  const gapStatus = invoke('gap-status', { id: 'gap-terminal-neighbor' }, 57);
  assert.equal(gapStatus.status, 'recovered');

  // 交接查询：接手了哪类证据、哪些旧时段只剩历史
  const handover = invoke('collector-status', { id: 'terminal-b' }, 57);
  checkpoints.handoverKinds = handover.evidence.byKind;
  assert.deepEqual(checkpoints.handoverKinds, { neighbor: 1, heartbeat: 1 });
  const neighborHandover = handover.handover.find((h) => h.kind === 'neighbor');
  checkpoints.historyOnly = neighborHandover.historyOnly;
  assert.deepEqual(neighborHandover.historyOnly.map((s) => s.evidence), [['tm-n-1', 'tm-n-bad']]);
  assert.ok(handover.tookOver.some((item) => item.port === 'terminal' && item.kind === 'neighbor' &&
    item.fromCollector === 'terminal-a'));

  // 历史查询：旧采集端在交班前的邻居来件仍可按时间区间分页复查
  const historyPage = invoke('evidence', { scope: EAST, from: stamp(0), to: stamp(46),
    kind: 'neighbor', collector: 'terminal-a', limit: 50 }, 60);
  checkpoints.oldEvidenceIds = historyPage.page.map((item) => item.id).sort();
  assert.deepEqual(checkpoints.oldEvidenceIds, ['tm-n-1', 'tm-n-bad']);
  const timeline = invoke('timeline', { scope: EAST, start: stamp(0), end: stamp(90) }, 100);
  checkpoints.timelineStates = timeline.periods.map((p) => p.decision.state);
  assert.ok(checkpoints.timelineStates.includes('blocked'), '历史时间线应保留先前异常状态');

  // 断采很久以后：端口异常与事件仍在，不会被改成未发生
  const latePorts = invoke('ports', { scope: EAST, port: 'terminal', reference: stamp(100) }, 100);
  const retained = latePorts.ports[0].retainedAnomalies;
  checkpoints.retainedAnomaly = retained.map((a) => ({ code: a.code, fact: a.factId }));
  assert.ok(retained.some((a) => a.code === 'neighbor_identity' && a.factId === 'tm-n-bad'));
  const lateCoverage = invoke('coverage-status', { scope: EAST, reference: stamp(100) }, 100);
  assert.ok(lateCoverage.scopes[0].anomalies.some((a) => a.factId === 'tm-n-bad'));
  const incidentLate = invoke('incident-status', { id: 'inc-terminal-identity' }, 100);
  assert.equal(incidentLate.status, 'open');
  assert.deepEqual(incidentLate.opening.issue.evidence, ['tm-n-bad']);

  // 日志重放：新增办理类型同样可完整重放并比对物化登记
  const verified = invoke('verify', {}, 100);
  checkpoints.verified = { sequence: verified.sequence, coveragePlan: verified.coveragePlan,
    collectorReg: verified.collectorReg, collectionStop: verified.collectionStop };
  assert.equal(verified.coveragePlan, 2);
  assert.equal(verified.collectorReg, 1);
  assert.equal(verified.collectionStop, 1);
  const auditGaps = invoke('audit', { kind: 'gap-resolve', limit: 10 }, 100);
  assert.deepEqual(auditGaps.results.map((r) => r.subject), ['gap-terminal-neighbor']);

  console.log(JSON.stringify({
    scenario: 'shift-handover-and-gap-recheck',
    ...checkpoints,
    result: 'all-checks-passed',
  }, null, 2));
} finally {
  rmSync(directory, { recursive: true, force: true });
}
