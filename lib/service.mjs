import { check, instant, iso, shape } from './input.mjs';
import { parseScope } from './topology/policy.mjs';
import { Registry } from './registry/database.mjs';
import { audit, verify } from './registry/audit.mjs';
import { fact, ingest, installInitial } from './registry/captures.mjs';
import { evidencePage, reasoning } from './review/evidence.mjs';
import { inventory } from './topology/inventory.mjs';
import { ports } from './review/ports.mjs';
import { horizon, readinessHorizon } from './review/horizon.mjs';
import { readiness, regional, timeline } from './review/views.mjs';
import { proposalStatus, propose, review } from './review/changes.mjs';
import { incidentStatus, openIncident, resolveIncident } from './review/incidents.mjs';
import {
  collectorStatus, coverageStatus, gapStatus, openGap, portCoverage,
  registerCollector, registerCoverage, resolveGap, stopCollection,
} from './review/coverage.mjs';

const identity = (read) => (db, request) => {
  shape(request, 'lookup', ['id']);
  return read(db, request.id);
};

const actions = {
  initial: installInitial,
  capture: ingest,
  proposal: propose,
  review,
  incident: openIncident,
  'incident-resolve': resolveIncident,
  coverage: registerCoverage,
  'coverage-register': registerCoverage,
  'cover-plan': registerCoverage,
  collector: registerCollector,
  'collector-register': registerCollector,
  'collection-stop': stopCollection,
  'collector-stop': stopCollection,
  'coverage-gap': openGap,
  'coverage-gap-open': openGap,
  gap: openGap,
  'gap-resolve': resolveGap,
  'coverage-gap-resolve': resolveGap,
};

const views = {
  status: readiness,
  region: regional,
  timeline,
  horizon,
  'district-horizon': readinessHorizon,
  evidence: evidencePage,
  reasoning,
  ports,
  inventory,
  observation: identity(fact),
  'proposal-status': identity(proposalStatus),
  'incident-status': identity(incidentStatus),
  'coverage-status': coverageStatus,
  'coverage-view': coverageStatus,
  coverages: coverageStatus,
  'coverage-ports': (db, request, at) => {
    shape(request, 'coverage-ports', ['scope'], ['reference']);
    const scope = parseScope(request.scope);
    const reference = Object.hasOwn(request, 'reference') ? instant(request.reference) : at;
    check(reference <= at, 'future_query', '不能查看未来覆盖');
    const summary = portCoverage(db, scope, reference);
    return { scope, reference: iso(reference), plan: summary.plan,
      ports: [...summary.byPort.values()].map((port) => ({
        port: port.port, state: port.state, requirements: port.requirements, anomalies: port.anomalies,
      })) };
  },
  'collector-status': collectorStatus,
  handover: collectorStatus,
  'collector-handover': collectorStatus,
  'gap-status': identity(gapStatus),
  'coverage-gap-status': identity(gapStatus),
  audit,
};

export const usage = {
  initial: '登记初始网段政策',
  capture: '收录同一网段的观察批次',
  status: '核验一个网段的当前状态',
  region: '汇总已登记服务点多网段的状态',
  timeline: '复查当时收到的材料能够证明的状态',
  horizon: '在没有新观察的假设下估计网段证据可支持到何时',
  'district-horizon': '按最先失去依据的时间排序场站网段',
  evidence: '按范围、类别与采集者分页核对观察',
  reasoning: '查现行结论依赖的来件及各自用途',
  ports: '核对交换口登记范围、采集状态与运行证据',
  inventory: '检查各网段登记清单和待生效政策',
  observation: '查单条观察采集及收录时所用政策',
  proposal: '预览候选政策对已有观察的影响',
  review: '批准或驳回影响说明',
  'proposal-status': '查提案及其处置',
  incident: '登记一个仍存在的现场异常',
  'incident-resolve': '确认异常恢复或办结',
  'incident-status': '查异常及最终依据',
  coverage: '登记详细到端口与观察类型的必需覆盖计划（可多来源分担）',
  'coverage-register': 'coverage 的别名',
  'cover-plan': 'coverage 的别名',
  'coverage-status': '按端口×类型核对覆盖、可信来源、应补观察与停止状态',
  'coverage-view': 'coverage-status 的别名',
  coverages: 'coverage-status 的别名',
  'coverage-ports': '按端口汇总覆盖要求状态与保留异常',
  collector: '登记新的采集端及其端口、类型权限与交接来源',
  'collector-register': 'collector 的别名',
  'collector-status': '查采集端接手的证据类型、当前分工与只剩历史的旧时段',
  handover: 'collector-status 的交接查询别名',
  'collector-handover': 'collector-status 的别名',
  'collection-stop': '登记某来源或某端口×类型明确停止采集',
  'collector-stop': 'collection-stop 的别名',
  'coverage-gap': '登记端口×类型的采集断档补核待办',
  'coverage-gap-open': 'coverage-gap 的别名',
  gap: 'coverage-gap 的别名',
  'gap-resolve': '凭缺口之后同端口同类型的实际观察确认补核恢复或办结',
  'coverage-gap-resolve': 'gap-resolve 的别名',
  'gap-status': '查断档补核任务及恢复依据',
  'coverage-gap-status': 'gap-status 的别名',
  audit: '分页查询办理日志摘要',
  verify: '验证日志及物化记录能够按原办理重放',
};

function replayRegistry() {
  const registry = new Registry(':memory:');
  return {
    apply: (kind, request, at) => registry.transact(true, () => actions[kind](registry, request, at)),
    anchor: () => registry.anchor(),
    counts: () => registry.projectionCounts(),
    projectionPage: (table, cursor) => registry.projectionPage(table, cursor),
    close: () => registry.close(),
  };
}

export function execute(directory, command, request, at) {
  check(Object.hasOwn(usage, command), 'unknown_command', '未知运行命令');
  const registry = new Registry(directory);
  try {
    if (Object.hasOwn(actions, command)) {
      return registry.transact(true, () => actions[command](registry, request, at));
    }
    if (command === 'verify') {
      const replay = replayRegistry();
      try {
        return registry.transact(false, () => verify(registry, request, replay));
      } finally {
        replay.close();
      }
    }
    return registry.transact(false, () => views[command](registry, request, at));
  } finally {
    registry.close();
  }
}
