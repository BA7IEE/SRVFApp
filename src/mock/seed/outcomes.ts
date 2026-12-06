import { bj } from '@/lib/format';
import { buildSegments } from '../domain/segments';
import { hash } from '../kit';
import type {
  MockDb,
  MockMetricBinding,
  MockOutcomeRevision,
  MockOutcomeState,
  MockOutcomeValue,
} from '../types';

/** 成果与指标域种子：db.outcomes（指标选择、成果修订链）。 */
const at = (day: number, hour: number, minute = 0) =>
  bj().add(day, 'day').hour(hour).minute(minute).second(0).millisecond(0).toDate().toISOString();

/** 秒 → 规范小数字符串（去尾零），与后端 decimal 取值形态一致。 */
function hoursOf(seconds: number, scale: number): string {
  const factor = 10 ** scale;
  const scaled = Math.round((seconds / 3600) * factor);
  const whole = Math.floor(scaled / factor);
  const fraction = String(scaled % factor)
    .padStart(scale, '0')
    .replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}

/** 已闭合服务段折算出的参与人数与总秒数（种子里的「系统计算」取值与候选口径一致）。 */
function attendance(db: MockDb, activityId: string): { count: number; seconds: number } {
  const segments = buildSegments(db, activityId).filter((segment) => segment.status === 'closed_valid');
  return {
    count: new Set(segments.map((segment) => segment.memberId)).size,
    seconds: segments.reduce((sum, segment) => sum + segment.durationSeconds, 0),
  };
}

export function seedOutcomes(db: MockDb): void {
  const setHash = (id: string) =>
    db.catalog.metricSets.find((set) => set.id === id)?.definitionHash ?? hash(id);
  const setName = (id: string) => db.catalog.metricSets.find((set) => set.id === id)?.name ?? null;

  // ── 系统计算规则绑定：人数 / 时长两个指标由服务段推导，App 端只传 bindingId ──
  const binding = (
    metricDefinitionId: string,
    ruleCode: MockMetricBinding['ruleCode'],
    unitCode: MockMetricBinding['unitCode'],
    scale: number,
  ): MockMetricBinding => ({
    bindingId: `bind:${metricDefinitionId}:${ruleCode}`,
    metricDefinitionId,
    definitionHash: hash(metricDefinitionId),
    ruleCode,
    evaluatorVersion: 1,
    unitCode,
    scale,
    bindingHash: hash(metricDefinitionId, ruleCode, scale),
  });
  db.catalog.metricBindings.push(
    binding('md-count', 'actual_participant_count_v1', 'count', 0),
    binding('md-hours', 'actual_participation_hours_v1', 'hours', 2),
  );

  const required = (setId: string): MockOutcomeState => ({
    metricRequirementCode: 'required',
    metricSelectionRevision: 1,
    metricSetVersionId: setId,
    metricSetName: setName(setId),
    selectable: true,
    revisions: [],
    confirmedRevisionId: null,
    candidates: [],
  });
  const notRequired = (): MockOutcomeState => ({
    metricRequirementCode: 'not_required',
    metricSelectionRevision: 1,
    metricSetVersionId: null,
    metricSetName: null,
    selectable: true,
    revisions: [],
    confirmedRevisionId: null,
    candidates: [],
  });

  const value = (
    valueRevisionId: string,
    metricDefinitionId: string,
    input: number | string | boolean,
    sourceCode: MockOutcomeValue['sourceCode'],
    evidenceAttachmentIds: string[] = [],
  ): MockOutcomeValue => ({
    valueRevisionId,
    metricDefinitionId,
    value: input,
    sourceCode,
    evidenceAttachmentIds,
  });

  const revision = (
    activityId: string,
    setId: string,
    input: Omit<MockOutcomeRevision, 'activityId' | 'metricSetVersionId' | 'metricSetDefinitionHash'>,
  ): MockOutcomeRevision => ({
    ...input,
    activityId,
    metricSetVersionId: setId,
    metricSetDefinitionHash: setHash(setId),
  });

  // ── 进行中 / 未开始的活动：明确决定不要求成果指标 ──
  db.outcomes['act-01'] = notRequired();
  db.outcomes['act-03'] = notRequired();

  // ── act-04 城市搜救队季度训练：已确认 + 一份待确认的更正草稿（缺证据，确认时补齐） ──
  const a04 = attendance(db, 'act-04');
  const a04Hours = hoursOf(a04.seconds, 2);
  db.outcomes['act-04'] = {
    ...required('ms-02'),
    confirmedRevisionId: 'out-04-002',
    revisions: [
      revision('act-04', 'ms-02', {
        outcomeRevisionId: 'out-04-001',
        revision: 1,
        statusCode: 'superseded',
        kind: 'initial',
        priorRevisionId: null,
        createdAt: at(-2, 20, 10),
        confirmedAt: null,
        values: [
          value('ov-04-001', 'md-count', a04.count, 'manual', ['att-04-01']),
          value('ov-04-002', 'md-hours', a04Hours, 'manual', ['att-04-01']),
        ],
      }),
      revision('act-04', 'ms-02', {
        outcomeRevisionId: 'out-04-002',
        revision: 2,
        statusCode: 'confirmed',
        kind: 'initial',
        priorRevisionId: 'out-04-001',
        createdAt: at(-2, 21, 30),
        confirmedAt: at(-2, 21, 30),
        values: [
          value('ov-04-003', 'md-count', a04.count, 'manual', ['att-04-01']),
          value('ov-04-004', 'md-hours', a04Hours, 'manual', ['att-04-01', 'att-04-02']),
        ],
      }),
      revision('act-04', 'ms-02', {
        outcomeRevisionId: 'out-04-003',
        revision: 3,
        statusCode: 'draft',
        kind: 'correction',
        priorRevisionId: 'out-04-002',
        createdAt: at(-1, 10, 15),
        confirmedAt: null,
        baseConfirmedRevisionId: 'out-04-002',
        values: [
          value('ov-04-005', 'md-count', a04.count + 1, 'manual'),
          value('ov-04-006', 'md-hours', a04Hours, 'manual'),
        ],
      }),
    ],
  };

  // ── act-05 福田 u 站周末值守：必填指标，人工草稿待确认（可计算候选、可确认） ──
  const a05 = attendance(db, 'act-05');
  db.outcomes['act-05'] = {
    ...required('ms-01'),
    revisions: [
      revision('act-05', 'ms-01', {
        outcomeRevisionId: 'out-05-001',
        revision: 1,
        statusCode: 'draft',
        kind: 'initial',
        priorRevisionId: null,
        createdAt: at(-5, 20, 5),
        confirmedAt: null,
        values: [
          value('ov-05-001', 'md-count', a05.count, 'manual', ['att-05-01']),
          // 人工填报按 0.1 小时取整，与系统候选的精确值会有差别。
          value('ov-05-002', 'md-hours', hoursOf(Math.round(a05.seconds / 360) * 360, 2), 'manual', [
            'att-05-01',
          ]),
        ],
      }),
    ],
  };

  // ── act-06 梧桐山轮值（11 月）：已确认（两项系统计算 + 两项人工），可准备更正 ──
  const a06 = attendance(db, 'act-06');
  const a06Hours = hoursOf(a06.seconds, 2);
  db.outcomes['act-06'] = {
    ...required('ms-01'),
    confirmedRevisionId: 'out-06-002',
    revisions: [
      revision('act-06', 'ms-01', {
        outcomeRevisionId: 'out-06-001',
        revision: 1,
        statusCode: 'superseded',
        kind: 'initial',
        priorRevisionId: null,
        createdAt: at(-21, 20, 0),
        confirmedAt: null,
        values: [
          value('ov-06-001', 'md-count', a06.count, 'manual', ['att-06-01']),
          value('ov-06-002', 'md-hours', a06Hours, 'manual', ['att-06-01']),
        ],
      }),
      revision('act-06', 'ms-01', {
        outcomeRevisionId: 'out-06-002',
        revision: 2,
        statusCode: 'confirmed',
        kind: 'initial',
        priorRevisionId: 'out-06-001',
        createdAt: at(-20, 9, 30),
        confirmedAt: at(-20, 9, 30),
        values: [
          value('ov-06-003', 'md-count', a06.count, 'system', ['att-06-01']),
          value('ov-06-004', 'md-hours', a06Hours, 'system', ['att-06-01', 'att-06-02']),
          value('ov-06-005', 'md-completed', true, 'manual', ['att-06-02']),
          value('ov-06-006', 'md-level', 'good', 'manual', ['att-06-02']),
        ],
      }),
    ],
  };

  // ── act-11 赛事保障（提前结束）：已终止的活动也要交成果，人工草稿待确认 ──
  db.outcomes['act-11'] = {
    ...required('ms-01'),
    revisions: [
      revision('act-11', 'ms-01', {
        outcomeRevisionId: 'out-11-001',
        revision: 1,
        statusCode: 'draft',
        kind: 'initial',
        priorRevisionId: null,
        createdAt: at(-14, 20, 30),
        confirmedAt: null,
        values: [
          value('ov-11-001', 'md-count', 0, 'manual', ['att-11-01']),
          value('ov-11-002', 'md-hours', '0', 'manual', ['att-11-01']),
        ],
      }),
    ],
  };
}
