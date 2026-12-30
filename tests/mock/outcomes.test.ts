import { beforeEach, describe, expect, it } from 'vitest';
import { buildSegments } from '@/mock/domain/segments';
import { dispatch, getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';
import { isManager } from '@/mock/kit';

const call = (
  method: string,
  path: string,
  body?: Record<string, unknown>,
  query?: Record<string, unknown>,
) => dispatch({ method, path, body, query });

const login = (username: string) => call('POST', '/api/auth/v1/login', { username, password: DEMO_PASSWORD });

async function expectCode(promise: Promise<unknown>, code: number): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

const base = (activityId: string) => `/api/app/v1/my/managed-activities/${activityId}`;

function setHash(setId: string): string {
  const set = getDb().catalog.metricSets.find((item) => item.id === setId);
  if (!set) throw new Error(`seed: 缺少指标集 ${setId}`);
  return set.definitionHash;
}

const COUNT_BINDING = 'bind:md-count:actual_participant_count_v1';
const HOURS_BINDING = 'bind:md-hours:actual_participation_hours_v1';

/** 独立于 handler 的期望值：已闭合服务段求和后按两位小数 HALF_UP。 */
function expectedHours(activityId: string, scale = 2): string {
  const milliseconds = buildSegments(getDb(), activityId)
    .filter((segment) => segment.status === 'closed_valid')
    .reduce((sum, segment) => sum + segment.durationSeconds * 1000, 0);
  const factor = 10 ** scale;
  const scaled = Math.floor((milliseconds * factor + 1_800_000) / 3_600_000);
  const whole = Math.floor(scaled / factor);
  const fraction = String(scaled % factor)
    .padStart(scale, '0')
    .replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}

function expectedCount(activityId: string): number {
  return new Set(
    buildSegments(getDb(), activityId)
      .filter((segment) => segment.status === 'closed_valid')
      .map((segment) => segment.memberId),
  ).size;
}

/** 测试夹具：把活动置为指定生命周期状态（「完结」是管理端动作，App 契约里没有该端点）。 */
function setStatus(activityId: string, statusCode: string): void {
  const activity = getDb().activities.find((item) => item.id === activityId);
  if (!activity) throw new Error(`seed: 缺少活动 ${activityId}`);
  activity.statusCode = statusCode as typeof activity.statusCode;
}

beforeEach(() => {
  resetDb();
});

describe('指标要求与指标集选择', () => {
  it('未配置 / 无需填报 / 必须填报 三种状态都能读到，且 selectable 正确', async () => {
    await login('chenlan');
    const unconfigured = await call('GET', `${base('act-07')}/metric-selection`);
    expect(unconfigured.data).toMatchObject({
      activityId: 'act-07',
      metricRequirementCode: 'unconfigured',
      metricSetPointer: null,
      metricSelectionRevision: 0,
      metricSetName: null,
      selectable: false,
    });
    expect((await call('GET', `${base('act-01')}/metric-selection`)).data).toMatchObject({
      metricRequirementCode: 'not_required',
      metricSetPointer: null,
      selectable: true,
    });
    expect((await call('GET', `${base('act-06')}/metric-selection`)).data).toMatchObject({
      metricRequirementCode: 'required',
      metricSelectionRevision: 1,
      metricSetName: '活动参与指标集',
      selectable: true,
    });
  });

  it('非管理端成员读不到指标选择（与「活动不存在」同码）', async () => {
    await login('linhai');
    await expectCode(call('GET', `${base('act-06')}/metric-selection`), 20001);
    await expectCode(call('GET', `${base('act-01')}/metric-selection`), 20001);
    await expectCode(call('GET', `${base('act-99')}/metric-selection`), 20001);
    await login('chenlan');
    await expectCode(call('GET', `${base('act-13')}/metric-selection`), 20001);
  });

  it('草稿活动的发起人可以选指标集，revision 前进；同键重放返回原结果', async () => {
    await login('chenlan');
    const body = {
      operationKey: 'op-select-1',
      expectedRevision: 0,
      metricSelection: {
        metricRequirementCode: 'required',
        metricSetPointer: {
          id: 'ms-02',
          code: 'training_outcome',
          version: 1,
          schemaVersion: 1,
          definitionHash: setHash('ms-02'),
        },
      },
    };
    const first = await call('PUT', `${base('act-07')}/metric-selection`, body);
    expect(first.data).toMatchObject({
      activityId: 'act-07',
      metricRequirementCode: 'required',
      metricSelectionRevision: 1,
    });
    expect(await call('PUT', `${base('act-07')}/metric-selection`, body)).toEqual(first);

    const read = await call('GET', `${base('act-07')}/metric-selection`);
    expect(read.data).toMatchObject({
      metricRequirementCode: 'required',
      metricSetName: '训练成果指标集',
      metricSelectionRevision: 1,
    });
  });

  it('选择命令的各类拒绝：过期、冲突、引用不可用、输入无效、状态不允许', async () => {
    await login('chenlan');
    const pointer = {
      id: 'ms-02',
      code: 'training_outcome',
      version: 1,
      schemaVersion: 1,
      definitionHash: setHash('ms-02'),
    };
    const body = {
      operationKey: 'op-s',
      expectedRevision: 0,
      metricSelection: { metricRequirementCode: 'required', metricSetPointer: pointer },
    };
    const first = await call('PUT', `${base('act-07')}/metric-selection`, body);
    expect(first.data).toMatchObject({ metricRequirementCode: 'required', metricSelectionRevision: 1 });
    // 成功过的键：同请求重放返回原结果（不再判过期），换意图即冲突。
    expect(await call('PUT', `${base('act-07')}/metric-selection`, body)).toEqual(first);
    await expectCode(
      call('PUT', `${base('act-07')}/metric-selection`, {
        ...body,
        metricSelection: { metricRequirementCode: 'not_required', metricSetPointer: null },
      }),
      20176,
    );
    // 失败过的命令不占键：之后的请求按当前状态判定。
    await expectCode(
      call('PUT', `${base('act-07')}/metric-selection`, { ...body, operationKey: 'op-s2' }),
      20175,
    );
    await expectCode(
      call('PUT', `${base('act-07')}/metric-selection`, {
        operationKey: 'op-s3',
        expectedRevision: 1,
        metricSelection: {
          metricRequirementCode: 'required',
          metricSetPointer: { ...pointer, definitionHash: 'f'.repeat(64) },
        },
      }),
      20172,
    );
    await expectCode(
      call('PUT', `${base('act-07')}/metric-selection`, {
        operationKey: 'op-s4',
        expectedRevision: 1,
        metricSelection: { metricRequirementCode: 'unconfigured', metricSetPointer: null },
      }),
      20174,
    );
    // 已发布活动要走变更审核；待处理发布审核的草稿不能改。
    await expectCode(
      call('PUT', `${base('act-02')}/metric-selection`, {
        operationKey: 'op-s4',
        expectedRevision: 0,
        metricSelection: { metricRequirementCode: 'not_required', metricSetPointer: null },
      }),
      20037,
    );
    await expectCode(
      call('PUT', `${base('act-08-uav')}/metric-selection`, {
        operationKey: 'op-s5',
        expectedRevision: 0,
        metricSelection: { metricRequirementCode: 'not_required', metricSetPointer: null },
      }),
      20032,
    );
    // 负责人但不是发起人：与「活动不存在」同码。
    await expectCode(
      call('PUT', `${base('act-06')}/metric-selection`, {
        operationKey: 'op-s6',
        expectedRevision: 1,
        metricSelection: { metricRequirementCode: 'not_required', metricSetPointer: null },
      }),
      20001,
    );
    await expectCode(
      call('PUT', `${base('act-13')}/metric-selection`, {
        operationKey: 'op-s7',
        expectedRevision: 0,
        metricSelection: { metricRequirementCode: 'not_required', metricSetPointer: null },
      }),
      30100,
    );
  });
});

describe('成果读取', () => {
  it('历史按修订号倒序；明细按该修订自己的指标集解释', async () => {
    await login('chenlan');
    const list = (await call('GET', `${base('act-06')}/outcomes`)).data as {
      items: { revision: number; statusCode: string }[];
      total: number;
    };
    expect(list.total).toBe(2);
    expect(list.items.map((item) => item.revision)).toEqual([2, 1]);
    expect(list.items.map((item) => item.statusCode)).toEqual(['confirmed', 'superseded']);

    const detail = (await call('GET', `${base('act-06')}/outcomes/out-06-002`)).data as {
      values: {
        metricDefinitionId: string;
        sourceCode: string;
        definition: { code: string };
        evidence: unknown[];
      }[];
      statusCode: string;
    };
    expect(detail.statusCode).toBe('confirmed');
    expect(detail.values.map((value) => value.metricDefinitionId)).toEqual([
      'md-completed',
      'md-count',
      'md-hours',
      'md-level',
    ]);
    expect(detail.values.find((value) => value.metricDefinitionId === 'md-count')?.sourceCode).toBe('system');
    expect(detail.values[0].definition.code).toBe('training_completed');
    await expectCode(call('GET', `${base('act-06')}/outcomes/out-06-999`), 20188);
  });

  it('正式成果与成果报告；无正式成果时为 null 而不是零', async () => {
    await login('chenlan');
    const confirmed = (await call('GET', `${base('act-06')}/outcome-confirmed`)).data as {
      isCurrentConfirmed: boolean;
      revision: number;
      confirmedAt: string;
    };
    expect(confirmed).toMatchObject({ isCurrentConfirmed: true, revision: 2 });
    expect(typeof confirmed.confirmedAt).toBe('string');

    expect((await call('GET', `${base('act-05')}/outcome-confirmed`)).data).toBeNull();
    const report = (await call('GET', `${base('act-05')}/outcome-report`)).data as {
      formalStatus: string;
      currentConfirmed: unknown;
      metricRequirementCode: string;
    };
    expect(report).toMatchObject({
      formalStatus: 'not_confirmed',
      currentConfirmed: null,
      metricRequirementCode: 'required',
      activityStatusCode: 'published',
    });

    const formal = (await call('GET', `${base('act-06')}/outcome-report`)).data as {
      formalStatus: string;
      currentConfirmed: {
        metrics: { metricDefinitionId: string; definitionHash: string; sourceCode: string }[];
      };
    };
    expect(formal.formalStatus).toBe('confirmed');
    expect(formal.currentConfirmed.metrics.map((metric) => metric.metricDefinitionId)).toEqual([
      'md-completed',
      'md-count',
      'md-hours',
      'md-level',
    ]);
    expect(
      formal.currentConfirmed.metrics.every((metric) => /^[0-9a-f]{64}$/.test(metric.definitionHash)),
    ).toBe(true);
  });

  it('批量查询按活动 ID 排序；任一活动无权即整批失败', async () => {
    await login('chenlan');
    const batch = (
      await call('POST', '/api/app/v1/my/managed-activities/outcome-reports/query', {
        activityIds: ['act-06', 'act-05'],
      })
    ).data as {
      items: { activityId: string; formalStatus: string }[];
    };
    expect(batch.items.map((item) => item.activityId)).toEqual(['act-05', 'act-06']);
    expect(batch.items.map((item) => item.formalStatus)).toEqual(['not_confirmed', 'confirmed']);

    await expectCode(
      call('POST', '/api/app/v1/my/managed-activities/outcome-reports/query', {
        activityIds: ['act-06', 'act-13'],
      }),
      20188,
    );
    await expectCode(
      call('POST', '/api/app/v1/my/managed-activities/outcome-reports/query', {
        activityIds: ['act-06', 'act-06'],
      }),
      40000,
    );
    await expectCode(
      call('POST', '/api/app/v1/my/managed-activities/outcome-reports/query', { activityIds: [] }),
      40000,
    );
    await expectCode(
      call('POST', '/api/app/v1/my/managed-activities/outcome-reports/query', {
        activityIds: Array.from({ length: 21 }, (_, index) => `act-${index}`),
      }),
      40000,
    );
  });

  it('非管理端成员与不存在的活动同为 20188', async () => {
    await login('linhai');
    await expectCode(call('GET', `${base('act-06')}/outcomes`), 20188);
    await expectCode(call('GET', `${base('act-06')}/outcome-report`), 20188);
    await expectCode(call('GET', `${base('act-06')}/outcome-confirmed`), 20188);
    await login('chenlan');
    await expectCode(call('GET', `${base('act-99')}/outcomes`), 20188);
    await expectCode(call('GET', `${base('act-06')}/outcomes`, undefined, { pageSize: 101 }), 40000);
  });
});

describe('人工成果草稿', () => {
  const record = (overrides: Record<string, unknown> = {}) => ({
    operationKey: 'op-record-1',
    expectedRevision: 1,
    metricSetVersionId: 'ms-01',
    metricSetDefinitionHash: setHash('ms-01'),
    values: [
      { metricDefinitionId: 'md-count', value: 8, evidenceAttachmentIds: ['att-05-01'] },
      { metricDefinitionId: 'md-hours', value: '72.5', evidenceAttachmentIds: ['att-05-01'] },
    ],
    ...overrides,
  });

  it('追加完整草稿并把上一版草稿转 superseded；同键重放返回原创建事实', async () => {
    await login('chenlan');
    const created = await call('POST', `${base('act-05')}/outcomes`, record());
    expect(created.data).toMatchObject({
      revision: 2,
      createdStatusCode: 'draft',
      sourceCode: 'manual',
      valueCount: 2,
      evidenceCount: 2,
    });
    expect(await call('POST', `${base('act-05')}/outcomes`, record())).toEqual(created);

    const list = (await call('GET', `${base('act-05')}/outcomes`)).data as {
      items: { revision: number; statusCode: string }[];
    };
    expect(list.items.map((item) => [item.revision, item.statusCode])).toEqual([
      [2, 'draft'],
      [1, 'superseded'],
    ]);
  });

  it('取值、引用与锚点校验照后端错误码', async () => {
    await login('chenlan');
    // 小数必须是规范字符串；未知指标；未知附件；过期锚点；指标集哈希不符。每条失败命令各用新键（失败不占键）。
    await expectCode(
      call(
        'POST',
        `${base('act-05')}/outcomes`,
        record({ operationKey: 'op-r-a', values: [{ metricDefinitionId: 'md-hours', value: '72.50' }] }),
      ),
      20184,
    );
    await expectCode(
      call(
        'POST',
        `${base('act-05')}/outcomes`,
        record({ operationKey: 'op-r-b', values: [{ metricDefinitionId: 'md-unknown', value: 1 }] }),
      ),
      20184,
    );
    await expectCode(
      call(
        'POST',
        `${base('act-05')}/outcomes`,
        record({ operationKey: 'op-r-c', values: [{ metricDefinitionId: 'md-count', value: -1 }] }),
      ),
      20184,
    );
    await expectCode(
      call(
        'POST',
        `${base('act-05')}/outcomes`,
        record({
          operationKey: 'op-r-d',
          values: [{ metricDefinitionId: 'md-count', value: 8, evidenceAttachmentIds: ['att-05-999'] }],
        }),
      ),
      20188,
    );
    await expectCode(
      call('POST', `${base('act-05')}/outcomes`, record({ operationKey: 'op-r-e', expectedRevision: 0 })),
      20185,
    );
    await expectCode(
      call(
        'POST',
        `${base('act-05')}/outcomes`,
        record({ operationKey: 'op-r-f', metricSetDefinitionHash: 'a'.repeat(64) }),
      ),
      20185,
    );
    await expectCode(
      call('POST', `${base('act-05')}/outcomes`, record({ operationKey: 'op-r-g', values: [] })),
      20184,
    );
    // 未要求指标的活动不能录入成果；已取消的活动状态不允许。
    await expectCode(call('POST', `${base('act-01')}/outcomes`, record({ operationKey: 'op-r-h' })), 20185);
    await expectCode(call('POST', `${base('act-10')}/outcomes`, record({ operationKey: 'op-r-i' })), 20030);
    // 已有正式成果时不能再用 record 顶替。
    await expectCode(
      call('POST', `${base('act-06')}/outcomes`, record({ operationKey: 'op-r-j', expectedRevision: 2 })),
      20185,
    );
    // 成功过的键：同请求重放返回原创建事实，换意图即冲突。
    const created = await call('POST', `${base('act-05')}/outcomes`, record({ operationKey: 'op-r-ok' }));
    expect(await call('POST', `${base('act-05')}/outcomes`, record({ operationKey: 'op-r-ok' }))).toEqual(
      created,
    );
    await expectCode(
      call(
        'POST',
        `${base('act-05')}/outcomes`,
        record({ operationKey: 'op-r-ok', values: [{ metricDefinitionId: 'md-count', value: 9 }] }),
      ),
      20186,
    );
  });
});

describe('系统指标候选', () => {
  const calculate = (overrides: Record<string, unknown> = {}) => ({
    schemaVersion: 1,
    operationKey: 'op-candidate-1',
    expectedCandidateRevision: 0,
    expectedOutcomeRevision: 1,
    metricSetVersionId: 'ms-01',
    metricSetDefinitionHash: setHash('ms-01'),
    bindingIds: [COUNT_BINDING, HOURS_BINDING],
    ...overrides,
  });

  it('由参与身份与服务时段推导人数与时长，并记录 definitionHash / valueHash / freshness', async () => {
    await login('chenlan');
    const created = (await call('POST', `${base('act-05')}/metric-candidates`, calculate())).data as {
      candidateId: string;
      revision: number;
      valueCount: number;
      sourceCount: number;
    };
    expect(created).toMatchObject({
      revision: 1,
      valueCount: 2,
      sourceCount: 8,
      createdStatusCode: 'candidate',
      sourceCode: 'system',
    });

    const detail = (await call('GET', `${base('act-05')}/metric-candidates/${created.candidateId}`)).data as {
      freshness: string;
      reproducible: boolean;
      values: {
        metricDefinitionId: string;
        value: number | string;
        valueHash: string;
        definitionHash: string;
        ruleCode: string;
        unitCode: string;
        scale: number;
      }[];
    };
    expect(detail).toMatchObject({ freshness: 'fresh', reproducible: true });
    const count = detail.values.find((value) => value.metricDefinitionId === 'md-count');
    const hours = detail.values.find((value) => value.metricDefinitionId === 'md-hours');
    expect(count).toMatchObject({
      value: expectedCount('act-05'),
      ruleCode: 'actual_participant_count_v1',
      unitCode: 'count',
      scale: 0,
    });
    expect(hours).toMatchObject({
      value: expectedHours('act-05'),
      ruleCode: 'actual_participation_hours_v1',
      unitCode: 'hours',
      scale: 2,
    });
    expect(
      detail.values.every(
        (value) => /^[0-9a-f]{64}$/.test(value.valueHash) && /^[0-9a-f]{64}$/.test(value.definitionHash),
      ),
    ).toBe(true);
  });

  it('来源未闭合（存在未签退 / 重复签到）时拒绝计算，不以零值填充', async () => {
    await login('chenlan');
    await expectCode(
      call(
        'POST',
        `${base('act-04')}/metric-candidates`,
        calculate({
          metricSetVersionId: 'ms-02',
          metricSetDefinitionHash: setHash('ms-02'),
          expectedOutcomeRevision: 3,
        }),
      ),
      20193,
    );
    // 进行中的活动同样不能算。
    await expectCode(call('POST', `${base('act-01')}/metric-candidates`, calculate()), 20190);
  });

  it('锚点、绑定与幂等校验', async () => {
    await login('chenlan');
    await expectCode(
      call('POST', `${base('act-05')}/metric-candidates`, calculate({ expectedOutcomeRevision: 0 })),
      20190,
    );
    await expectCode(
      call('POST', `${base('act-05')}/metric-candidates`, calculate({ expectedCandidateRevision: 2 })),
      20190,
    );
    await expectCode(
      call(
        'POST',
        `${base('act-05')}/metric-candidates`,
        calculate({ bindingIds: ['bind:md-count:actual_participation_hours_v1'] }),
      ),
      20192,
    );
    await expectCode(
      call(
        'POST',
        `${base('act-05')}/metric-candidates`,
        calculate({ bindingIds: ['bind:md-level:actual_participant_count_v1'] }),
      ),
      20192,
    );
    await expectCode(
      call('POST', `${base('act-05')}/metric-candidates`, calculate({ bindingIds: [] })),
      20189,
    );
    await expectCode(
      call('POST', `${base('act-05')}/metric-candidates`, calculate({ schemaVersion: 2 })),
      20189,
    );
    await expectCode(
      call(
        'POST',
        `${base('act-05')}/metric-candidates`,
        calculate({ bindingIds: [COUNT_BINDING, COUNT_BINDING] }),
      ),
      20189,
    );

    const first = await call('POST', `${base('act-05')}/metric-candidates`, calculate());
    expect(await call('POST', `${base('act-05')}/metric-candidates`, calculate())).toEqual(first);
    await expectCode(
      call('POST', `${base('act-05')}/metric-candidates`, calculate({ bindingIds: [COUNT_BINDING] })),
      20191,
    );
    await expectCode(call('GET', `${base('act-05')}/metric-candidates/mc-9999`), 20192);
  });

  it('成果链前进后旧候选过期；来源变化后也过期', async () => {
    await login('chenlan');
    const created = (await call('POST', `${base('act-05')}/metric-candidates`, calculate())).data as {
      candidateId: string;
    };
    await call('POST', `${base('act-05')}/outcomes`, {
      operationKey: 'op-record-after-candidate',
      expectedRevision: 1,
      metricSetVersionId: 'ms-01',
      metricSetDefinitionHash: setHash('ms-01'),
      values: [{ metricDefinitionId: 'md-count', value: 8 }],
    });
    const stale = (await call('GET', `${base('act-05')}/metric-candidates/${created.candidateId}`)).data as {
      freshness: string;
    };
    expect(stale.freshness).toBe('stale');

    // 新候选对当前修订重算；补一条签退后来源变化，候选转 stale。
    const next = (
      await call(
        'POST',
        `${base('act-05')}/metric-candidates`,
        calculate({
          operationKey: 'op-candidate-2',
          expectedCandidateRevision: 1,
          expectedOutcomeRevision: 2,
        }),
      )
    ).data as {
      candidateId: string;
    };
    const fresh = (await call('GET', `${base('act-05')}/metric-candidates/${next.candidateId}`)).data as {
      freshness: string;
      values: { metricDefinitionId: string; value: number | string }[];
    };
    expect(fresh.freshness).toBe('fresh');
    const db = getDb();
    const open = db.punchEvents.find(
      (event) => event.activityId === 'act-05' && event.eventTypeCode === 'check_in',
    );
    if (open)
      db.punchEvents.push({
        ...open,
        id: 'pe-test-checkout',
        eventTypeCode: 'check_out',
        occurredAt: new Date(Date.parse(open.occurredAt) + 3_600_000).toISOString(),
      });
    const changed = (await call('GET', `${base('act-05')}/metric-candidates/${next.candidateId}`)).data as {
      freshness: string;
    };
    expect(changed.freshness).toBe('stale');
  });
});

describe('确认成果', () => {
  async function prepareDraftAndCandidate() {
    await login('chenlan');
    // 确认成果要求活动已完结或已终止；演示库里 act-05 已结束但尚未完结，这里显式置位。
    setStatus('act-05', 'completed');
    await call('POST', `${base('act-05')}/outcomes`, {
      operationKey: 'op-record-1',
      expectedRevision: 1,
      metricSetVersionId: 'ms-01',
      metricSetDefinitionHash: setHash('ms-01'),
      values: [
        { metricDefinitionId: 'md-count', value: 8, evidenceAttachmentIds: ['att-05-01'] },
        { metricDefinitionId: 'md-hours', value: '72.5', evidenceAttachmentIds: ['att-05-01'] },
      ],
    });
    const candidate = (
      await call('POST', `${base('act-05')}/metric-candidates`, {
        schemaVersion: 1,
        operationKey: 'op-candidate-1',
        expectedCandidateRevision: 0,
        expectedOutcomeRevision: 2,
        metricSetVersionId: 'ms-01',
        metricSetDefinitionHash: setHash('ms-01'),
        bindingIds: [COUNT_BINDING, HOURS_BINDING],
      })
    ).data as { candidateId: string };
    return candidate.candidateId;
  }

  const confirm = (candidateId: string, overrides: Record<string, unknown> = {}) => ({
    operationKey: 'op-confirm-1',
    expectedLatestRevision: 2,
    expectedConfirmedRevision: 0,
    metricSetVersionId: 'ms-01',
    metricSetDefinitionHash: setHash('ms-01'),
    candidateId,
    values: [
      {
        metricDefinitionId: 'md-count',
        sourceKind: 'system',
        sourceValueId: `${candidateId}:md-count`,
        evidenceAttachmentIds: ['att-05-01'],
      },
      {
        metricDefinitionId: 'md-hours',
        sourceKind: 'system',
        sourceValueId: `${candidateId}:md-hours`,
        evidenceAttachmentIds: ['att-05-01'],
      },
    ],
    ...overrides,
  });

  it('系统值引用候选、人工值引用草稿行；确认后草稿与旧正式成果转 superseded', async () => {
    const candidateId = await prepareDraftAndCandidate();
    const confirmed = await call('POST', `${base('act-05')}/outcome-confirmations`, confirm(candidateId));
    expect(confirmed.data).toMatchObject({
      revision: 3,
      createdStatusCode: 'confirmed',
      operationCode: 'confirm_outcome',
      valueCount: 2,
      evidenceCount: 2,
    });

    const report = (await call('GET', `${base('act-05')}/outcome-report`)).data as {
      formalStatus: string;
      currentConfirmed: {
        revision: number;
        metrics: { metricDefinitionId: string; value: number | string; sourceCode: string }[];
      };
    };
    expect(report.formalStatus).toBe('confirmed');
    expect(report.currentConfirmed.revision).toBe(3);
    expect(report.currentConfirmed.metrics).toEqual([
      {
        valueRevisionId: expect.any(String),
        metricDefinitionId: 'md-count',
        definitionHash: expect.any(String),
        definition: expect.any(Object),
        value: expectedCount('act-05'),
        sourceCode: 'system',
      },
      {
        valueRevisionId: expect.any(String),
        metricDefinitionId: 'md-hours',
        definitionHash: expect.any(String),
        definition: expect.any(Object),
        value: expectedHours('act-05'),
        sourceCode: 'system',
      },
    ]);
    const list = (await call('GET', `${base('act-05')}/outcomes`)).data as {
      items: { revision: number; statusCode: string }[];
    };
    expect(list.items.map((item) => [item.revision, item.statusCode])).toEqual([
      [3, 'confirmed'],
      [2, 'superseded'],
      [1, 'superseded'],
    ]);
  });

  it('确认必须完整：缺必填指标、缺证据、锚点不符、候选过期都拒绝', async () => {
    const candidateId = await prepareDraftAndCandidate();
    await expectCode(
      call(
        'POST',
        `${base('act-05')}/outcome-confirmations`,
        confirm(candidateId, { values: [confirm(candidateId).values[0]] }),
      ),
      20184,
    );
    await expectCode(
      call(
        'POST',
        `${base('act-05')}/outcome-confirmations`,
        confirm(candidateId, {
          values: [
            {
              metricDefinitionId: 'md-count',
              sourceKind: 'system',
              sourceValueId: `${candidateId}:md-count`,
              evidenceAttachmentIds: [],
            },
          ],
        }),
      ),
      20184,
    );
    // 必填指标齐全，但证据附件不属于本活动。
    await expectCode(
      call(
        'POST',
        `${base('act-05')}/outcome-confirmations`,
        confirm(candidateId, {
          values: [
            {
              metricDefinitionId: 'md-count',
              sourceKind: 'system',
              sourceValueId: `${candidateId}:md-count`,
              evidenceAttachmentIds: ['att-05-999'],
            },
            {
              metricDefinitionId: 'md-hours',
              sourceKind: 'system',
              sourceValueId: `${candidateId}:md-hours`,
              evidenceAttachmentIds: ['att-05-01'],
            },
          ],
        }),
      ),
      20188,
    );
    await expectCode(
      call(
        'POST',
        `${base('act-05')}/outcome-confirmations`,
        confirm(candidateId, { expectedLatestRevision: 1 }),
      ),
      20185,
    );
    await expectCode(
      call(
        'POST',
        `${base('act-05')}/outcome-confirmations`,
        confirm(candidateId, { expectedConfirmedRevision: 1 }),
      ),
      20185,
    );
    // 必填指标齐全，但人数引用的候选值 id 不对：引用不存在。
    await expectCode(
      call(
        'POST',
        `${base('act-05')}/outcome-confirmations`,
        confirm(candidateId, {
          values: [
            {
              metricDefinitionId: 'md-count',
              sourceKind: 'system',
              sourceValueId: 'nope',
              evidenceAttachmentIds: ['att-05-01'],
            },
            {
              metricDefinitionId: 'md-hours',
              sourceKind: 'system',
              sourceValueId: `${candidateId}:md-hours`,
              evidenceAttachmentIds: ['att-05-01'],
            },
          ],
        }),
      ),
      20188,
    );
    await expectCode(call('POST', `${base('act-05')}/outcome-confirmations`, confirm('mc-9999')), 20192);
    await expectCode(
      call('POST', `${base('act-05')}/outcome-confirmations`, confirm(candidateId, { candidateId: null })),
      20184,
    );
    // 活动未结束不能确认（人工值要带草稿，否则请求体本身就无效）。
    await expectCode(
      call('POST', `${base('act-02')}/outcome-confirmations`, {
        operationKey: 'op-confirm-early',
        expectedLatestRevision: 0,
        expectedConfirmedRevision: 0,
        metricSetVersionId: 'ms-01',
        metricSetDefinitionHash: setHash('ms-01'),
        manualDraftId: 'out-05-001',
        values: [
          {
            metricDefinitionId: 'md-count',
            sourceKind: 'manual',
            sourceValueId: 'x',
            evidenceAttachmentIds: ['att-05-01'],
          },
        ],
      }),
      20030,
    );
  });

  it('人工值必须引用当前草稿里的行；无草稿时不能确认', async () => {
    await login('chenlan');
    setStatus('act-05', 'completed');
    const draft = (await call('GET', `${base('act-05')}/outcomes/out-05-001`)).data as {
      values: { valueRevisionId: string; metricDefinitionId: string }[];
    };
    const countRow = draft.values.find((value) => value.metricDefinitionId === 'md-count');
    const hoursRow = draft.values.find((value) => value.metricDefinitionId === 'md-hours');
    const confirmed = await call('POST', `${base('act-05')}/outcome-confirmations`, {
      operationKey: 'op-confirm-manual',
      expectedLatestRevision: 1,
      expectedConfirmedRevision: 0,
      metricSetVersionId: 'ms-01',
      metricSetDefinitionHash: setHash('ms-01'),
      manualDraftId: 'out-05-001',
      values: [
        {
          metricDefinitionId: 'md-count',
          sourceKind: 'manual',
          sourceValueId: countRow?.valueRevisionId,
          evidenceAttachmentIds: ['att-05-01'],
        },
        {
          metricDefinitionId: 'md-hours',
          sourceKind: 'manual',
          sourceValueId: hoursRow?.valueRevisionId,
          evidenceAttachmentIds: ['att-05-01'],
        },
      ],
    });
    expect(confirmed.data).toMatchObject({ revision: 2, createdStatusCode: 'confirmed', valueCount: 2 });
    // 最新一版已是正式成果：再确认即过期。
    await expectCode(
      call('POST', `${base('act-05')}/outcome-confirmations`, {
        operationKey: 'op-confirm-again',
        expectedLatestRevision: 2,
        expectedConfirmedRevision: 2,
        metricSetVersionId: 'ms-01',
        metricSetDefinitionHash: setHash('ms-01'),
        manualDraftId: 'out-05-001',
        values: [
          {
            metricDefinitionId: 'md-count',
            sourceKind: 'manual',
            sourceValueId: countRow?.valueRevisionId,
            evidenceAttachmentIds: ['att-05-01'],
          },
        ],
      }),
      20185,
    );
  });
});

describe('更正与取消', () => {
  it('准备更正草稿 → 取消 → 重新准备 → 确认；旧正式成果在新确认前保持有效', async () => {
    await login('chenlan');
    // 全部人工取值：App 契约不暴露候选值 id，系统值只在管理端使用。
    const prepare = (operationKey: string, level: string, expectedLatestRevision: number) => ({
      operationKey,
      expectedLatestRevision,
      expectedConfirmedRevision: 2,
      metricSetVersionId: 'ms-01',
      metricSetDefinitionHash: setHash('ms-01'),
      values: [
        {
          metricDefinitionId: 'md-count',
          sourceKind: 'manual',
          value: 12,
          evidenceAttachmentIds: ['att-06-01'],
        },
        {
          metricDefinitionId: 'md-hours',
          sourceKind: 'manual',
          value: '100',
          evidenceAttachmentIds: ['att-06-01'],
        },
        {
          metricDefinitionId: 'md-completed',
          sourceKind: 'manual',
          value: true,
          evidenceAttachmentIds: ['att-06-02'],
        },
        {
          metricDefinitionId: 'md-level',
          sourceKind: 'manual',
          value: level,
          evidenceAttachmentIds: ['att-06-02'],
        },
      ],
    });

    const prepared = (
      await call('POST', `${base('act-06')}/outcome-corrections`, prepare('op-prepare-1', 'excellent', 2))
    ).data as { outcomeRevisionId: string };
    expect(prepared.outcomeRevisionId).toBeTruthy();
    // 更正草稿不隐藏旧正式成果。
    expect((await call('GET', `${base('act-06')}/outcome-confirmed`)).data).toMatchObject({ revision: 2 });

    const cancelled = await call(
      'POST',
      `${base('act-06')}/outcome-corrections/${prepared.outcomeRevisionId}/cancel`,
      {
        operationKey: 'op-cancel-1',
        expectedLatestRevision: 3,
        expectedConfirmedRevision: 2,
      },
    );
    expect(cancelled.data).toMatchObject({
      revision: 3,
      createdStatusCode: 'superseded',
      operationCode: 'cancel_outcome_correction',
    });
    // 取消后历史保留，最新一版是已取消的更正：不能再确认，但可以重新准备。
    const afterCancel = (await call('GET', `${base('act-06')}/outcomes`)).data as {
      items: { revision: number; statusCode: string }[];
    };
    expect(afterCancel.items.map((item) => [item.revision, item.statusCode])).toEqual([
      [3, 'superseded'],
      [2, 'confirmed'],
      [1, 'superseded'],
    ]);
    await expectCode(
      call('POST', `${base('act-06')}/outcome-confirmations`, {
        operationKey: 'op-confirm-cancelled',
        expectedLatestRevision: 3,
        expectedConfirmedRevision: 2,
        metricSetVersionId: 'ms-01',
        metricSetDefinitionHash: setHash('ms-01'),
        manualDraftId: prepared.outcomeRevisionId,
        values: [
          {
            metricDefinitionId: 'md-count',
            sourceKind: 'manual',
            sourceValueId: 'x',
            evidenceAttachmentIds: ['att-06-01'],
          },
        ],
      }),
      20185,
    );

    // 重新准备要锚定最新修订号（已取消的那一版）；沿用旧锚点即过期。
    await expectCode(
      call('POST', `${base('act-06')}/outcome-corrections`, prepare('op-prepare-stale', 'excellent', 2)),
      20185,
    );
    const preparedAgain = (
      await call('POST', `${base('act-06')}/outcome-corrections`, prepare('op-prepare-2', 'excellent', 3))
    ).data as { outcomeRevisionId: string; revision: number };
    expect(preparedAgain.revision).toBe(4);
    const draft = (await call('GET', `${base('act-06')}/outcomes/${preparedAgain.outcomeRevisionId}`))
      .data as {
      values: { valueRevisionId: string; metricDefinitionId: string; sourceCode: string; value: unknown }[];
    };
    expect(draft.values.find((value) => value.metricDefinitionId === 'md-level')?.value).toBe('excellent');

    const confirmed = await call('POST', `${base('act-06')}/outcome-confirmations`, {
      operationKey: 'op-confirm-correction',
      expectedLatestRevision: 4,
      expectedConfirmedRevision: 2,
      metricSetVersionId: 'ms-01',
      metricSetDefinitionHash: setHash('ms-01'),
      manualDraftId: preparedAgain.outcomeRevisionId,
      values: [
        {
          metricDefinitionId: 'md-count',
          sourceKind: 'manual',
          sourceValueId: draft.values.find((value) => value.metricDefinitionId === 'md-count')
            ?.valueRevisionId,
          evidenceAttachmentIds: ['att-06-01'],
        },
        {
          metricDefinitionId: 'md-hours',
          sourceKind: 'manual',
          sourceValueId: draft.values.find((value) => value.metricDefinitionId === 'md-hours')
            ?.valueRevisionId,
          evidenceAttachmentIds: ['att-06-01'],
        },
        {
          metricDefinitionId: 'md-completed',
          sourceKind: 'manual',
          sourceValueId: draft.values.find((value) => value.metricDefinitionId === 'md-completed')
            ?.valueRevisionId,
          evidenceAttachmentIds: ['att-06-02'],
        },
        {
          metricDefinitionId: 'md-level',
          sourceKind: 'manual',
          sourceValueId: draft.values.find((value) => value.metricDefinitionId === 'md-level')
            ?.valueRevisionId,
          evidenceAttachmentIds: ['att-06-02'],
        },
      ],
    });
    expect(confirmed.data).toMatchObject({
      revision: 5,
      createdStatusCode: 'confirmed',
      valueCount: 4,
      evidenceCount: 4,
    });

    const report = (await call('GET', `${base('act-06')}/outcome-report`)).data as {
      currentConfirmed: {
        revision: number;
        metrics: { metricDefinitionId: string; value: unknown; sourceCode: string }[];
      };
    };
    expect(report.currentConfirmed.revision).toBe(5);
    expect(
      report.currentConfirmed.metrics.find((metric) => metric.metricDefinitionId === 'md-level')?.value,
    ).toBe('excellent');
    const history = (await call('GET', `${base('act-06')}/outcomes`)).data as {
      items: { revision: number; statusCode: string }[];
    };
    expect(history.items.map((item) => [item.revision, item.statusCode])).toEqual([
      [5, 'confirmed'],
      [4, 'superseded'],
      [3, 'superseded'],
      [2, 'superseded'],
      [1, 'superseded'],
    ]);
  });

  it('没有正式成果不能准备更正；取消只对当前草稿有效；系统值必须来自候选', async () => {
    await login('chenlan');
    setStatus('act-04', 'completed');
    await expectCode(
      call('POST', `${base('act-05')}/outcome-corrections`, {
        operationKey: 'op-prepare-noformal',
        expectedLatestRevision: 1,
        expectedConfirmedRevision: 1,
        metricSetVersionId: 'ms-01',
        metricSetDefinitionHash: setHash('ms-01'),
        values: [
          { metricDefinitionId: 'md-count', sourceKind: 'manual', value: 8, evidenceAttachmentIds: [] },
        ],
      }),
      20185,
    );
    await expectCode(
      call('POST', `${base('act-06')}/outcome-corrections`, {
        operationKey: 'op-prepare-system-nocandidate',
        expectedLatestRevision: 2,
        expectedConfirmedRevision: 2,
        metricSetVersionId: 'ms-01',
        metricSetDefinitionHash: setHash('ms-01'),
        values: [
          {
            metricDefinitionId: 'md-count',
            sourceKind: 'system',
            sourceValueId: 'x',
            evidenceAttachmentIds: [],
          },
        ],
      }),
      20184,
    );
    await expectCode(
      call('POST', `${base('act-06')}/outcome-corrections`, {
        operationKey: 'op-prepare-system-badcand',
        expectedLatestRevision: 2,
        expectedConfirmedRevision: 2,
        metricSetVersionId: 'ms-01',
        metricSetDefinitionHash: setHash('ms-01'),
        candidateId: 'mc-9999',
        values: [
          {
            metricDefinitionId: 'md-count',
            sourceKind: 'system',
            sourceValueId: 'x',
            evidenceAttachmentIds: [],
          },
        ],
      }),
      20192,
    );
    // act-04 的待确认更正草稿：取消成功；再取消同一版即过期。
    const cancelled = await call('POST', `${base('act-04')}/outcome-corrections/out-04-003/cancel`, {
      operationKey: 'op-cancel-04',
      expectedLatestRevision: 3,
      expectedConfirmedRevision: 2,
    });
    expect(cancelled.data).toMatchObject({
      revision: 3,
      createdStatusCode: 'superseded',
      valueCount: 2,
      evidenceCount: 0,
    });
    await expectCode(
      call('POST', `${base('act-04')}/outcome-corrections/out-04-003/cancel`, {
        operationKey: 'op-cancel-04-again',
        expectedLatestRevision: 3,
        expectedConfirmedRevision: 2,
      }),
      20185,
    );
    await expectCode(
      call('POST', `${base('act-04')}/outcome-corrections/out-04-002/cancel`, {
        operationKey: 'op-cancel-04-wrong',
        expectedLatestRevision: 3,
        expectedConfirmedRevision: 2,
      }),
      20185,
    );
  });

  it('系统值必须来自「针对正式成果算出」的候选：换成草稿之后才算的候选即 20190', async () => {
    await login('chenlan');
    const calculate = (
      operationKey: string,
      expectedCandidateRevision: number,
      expectedOutcomeRevision: number,
    ) =>
      call('POST', `${base('act-06')}/metric-candidates`, {
        schemaVersion: 1,
        operationKey,
        expectedCandidateRevision,
        expectedOutcomeRevision,
        metricSetVersionId: 'ms-01',
        metricSetDefinitionHash: setHash('ms-01'),
        bindingIds: [COUNT_BINDING, HOURS_BINDING],
      });
    const first = (await calculate('op-c-1', 0, 2)).data as { candidateId: string };
    const prepared = await call('POST', `${base('act-06')}/outcome-corrections`, {
      operationKey: 'op-prepare-sys',
      expectedLatestRevision: 2,
      expectedConfirmedRevision: 2,
      metricSetVersionId: 'ms-01',
      metricSetDefinitionHash: setHash('ms-01'),
      candidateId: first.candidateId,
      values: [
        {
          metricDefinitionId: 'md-count',
          sourceKind: 'system',
          sourceValueId: `${first.candidateId}:md-count`,
          evidenceAttachmentIds: ['att-06-01'],
        },
        {
          metricDefinitionId: 'md-hours',
          sourceKind: 'system',
          sourceValueId: `${first.candidateId}:md-hours`,
          evidenceAttachmentIds: ['att-06-01'],
        },
      ],
    });
    expect(prepared.data).toMatchObject({
      revision: 3,
      createdStatusCode: 'draft',
      operationCode: 'prepare_outcome_correction',
    });

    const later = (await calculate('op-c-2', 1, 3)).data as { candidateId: string };
    const confirm = (candidateId: string, operationKey: string) =>
      call('POST', `${base('act-06')}/outcome-confirmations`, {
        operationKey,
        expectedLatestRevision: 3,
        expectedConfirmedRevision: 2,
        metricSetVersionId: 'ms-01',
        metricSetDefinitionHash: setHash('ms-01'),
        manualDraftId: (prepared.data as { outcomeRevisionId: string }).outcomeRevisionId,
        candidateId,
        values: [
          {
            metricDefinitionId: 'md-count',
            sourceKind: 'system',
            sourceValueId: `${candidateId}:md-count`,
            evidenceAttachmentIds: ['att-06-01'],
          },
          {
            metricDefinitionId: 'md-hours',
            sourceKind: 'system',
            sourceValueId: `${candidateId}:md-hours`,
            evidenceAttachmentIds: ['att-06-01'],
          },
        ],
      });
    await expectCode(confirm(later.candidateId, 'op-confirm-later'), 20190);
    const confirmed = await confirm(first.candidateId, 'op-confirm-sys');
    expect(confirmed.data).toMatchObject({ revision: 4, createdStatusCode: 'confirmed', valueCount: 2 });

    const report = (await call('GET', `${base('act-06')}/outcome-report`)).data as {
      currentConfirmed: {
        metrics: { metricDefinitionId: string; value: number | string; sourceCode: string }[];
      };
    };
    expect(
      report.currentConfirmed.metrics.find((metric) => metric.metricDefinitionId === 'md-count'),
    ).toMatchObject({ value: expectedCount('act-06'), sourceCode: 'system' });
    expect(
      report.currentConfirmed.metrics.find((metric) => metric.metricDefinitionId === 'md-hours'),
    ).toMatchObject({ value: expectedHours('act-06'), sourceCode: 'system' });
  });
});

describe('批任务', () => {
  const jobs = '/api/app/v1/my/activity-batch-jobs';

  it('列表按责任范围过滤、创建时间倒序；可按活动过滤', async () => {
    await login('chenlan');
    const list = (await call('GET', jobs, undefined, { pageSize: 50 })).data as {
      items: {
        jobId: string;
        activity: { id: string; title: string };
        createdBy: { label: string; nickname: string | null };
        statusCode: string;
        createdAt: string;
      }[];
      total: number;
    };
    // 期望集合按「活动当前责任范围」独立推算，不写死条数（其他域的种子也会往批任务里写）。
    const db = getDb();
    const inScope = (memberId: string) =>
      db.batchJobs
        .filter((job) => {
          const activity = db.activities.find((item) => item.id === job.activityId);
          return !!activity && isManager(db, activity, memberId);
        })
        .map((job) => job.jobId)
        .sort();
    expect(list.total).toBe(inScope('m-01').length);
    expect(list.items.map((item) => item.jobId).sort()).toEqual(inScope('m-01'));
    expect(list.items.map((item) => item.jobId)).not.toContain('job-seed-08');
    // 按创建时间倒序。
    const times = list.items.map((item) => Date.parse(item.createdAt));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    const exportJob = list.items.find((item) => item.jobId === 'job-seed-04');
    expect(exportJob?.activity.title).toBe('梧桐山轮值（11 月）');
    expect(exportJob?.createdBy).toMatchObject({
      memberId: 'm-07',
      nickname: '老郑',
      label: 'SRVF-2017-0923 · 郑宇(老郑)',
    });

    const filtered = (await call('GET', jobs, undefined, { activityId: 'act-06' })).data as {
      items: { jobId: string }[];
      total: number;
    };
    expect(filtered.items.map((item) => item.jobId).sort()).toEqual(['job-seed-04', 'job-seed-06']);
    // 超出责任范围的活动恒返回空页。
    expect((await call('GET', jobs, undefined, { activityId: 'act-13' })).data).toMatchObject({
      total: 0,
      items: [],
    });

    await login('linhai');
    const mine = (await call('GET', jobs, undefined, { pageSize: 50 })).data as {
      items: { jobId: string }[];
      total: number;
    };
    // 林海管 act-13（负责人），并在 act-02、act-05 任协办：只看得到这些活动上的任务。
    expect(mine.items.map((item) => item.jobId).sort()).toEqual(inScope('m-02'));
    expect(mine.items.map((item) => item.jobId)).toContain('job-seed-08');
    expect(mine.items.map((item) => item.jobId)).not.toContain('job-seed-01');
  });

  it('详情与明细项：越权与不存在同为 40400；明细可按状态过滤', async () => {
    await login('chenlan');
    const detail = (await call('GET', `${jobs}/job-seed-03`)).data as {
      statusCode: string;
      total: number;
      failed: number;
      retryFailedAllowed: boolean;
      cancelAllowed: boolean;
      startedAt: string;
      completedAt: string;
      leaseStateText: string;
    };
    expect(detail).toMatchObject({
      statusCode: 'partial_failed',
      total: 8,
      failed: 2,
      retryFailedAllowed: true,
      cancelAllowed: true,
    });
    expect(typeof detail.startedAt).toBe('string');
    expect(typeof detail.completedAt).toBe('string');
    expect(detail.leaseStateText).toBe('当前没有执行中的占用');

    const failed = (await call('GET', `${jobs}/job-seed-03/items`, undefined, { status: 'failed' })).data as {
      items: {
        itemKey: string;
        statusCode: string;
        attempts: number;
        lastErrorCode: string;
        safeMessage: string;
      }[];
      total: number;
    };
    expect(failed.total).toBe(2);
    expect(failed.items.map((item) => item.itemKey)).toEqual(['line:003', 'line:006']);
    expect(failed.items[0]).toMatchObject({
      statusCode: 'failed',
      lastErrorCode: 'IMPORT_ROW_INVALID',
      safeMessage: '第 3 行：手机号格式不正确',
    });

    const all = (await call('GET', `${jobs}/job-seed-03/items`, undefined, { pageSize: 3 })).data as {
      items: { itemKey: string }[];
      total: number;
      pageSize: number;
    };
    expect(all).toMatchObject({ total: 8, pageSize: 3 });
    expect(all.items.map((item) => item.itemKey)).toEqual(['line:001', 'line:002', 'line:003']);

    await expectCode(call('GET', `${jobs}/job-seed-08`), 40400);
    await expectCode(call('GET', `${jobs}/job-seed-08/items`), 40400);
    await expectCode(call('POST', `${jobs}/job-seed-08/cancel`), 40400);
    await expectCode(call('POST', `${jobs}/job-seed-08/retry-failed`), 40400);
    await expectCode(call('GET', `${jobs}/job-9999`), 40400);
    await expectCode(call('GET', `${jobs}/job-seed-03/items`, undefined, { status: 'unknown' }), 40000);
  });

  it('取消：进行中与失败态可取消，终态不可取消', async () => {
    await login('chenlan');
    const cancelled = (await call('POST', `${jobs}/job-seed-02/cancel`)).data as {
      statusCode: string;
      completedAt: string;
      cancelAllowed: boolean;
      retryStateText: string;
    };
    expect(cancelled.statusCode).toBe('cancelled');
    expect(cancelled.cancelAllowed).toBe(false);
    expect(cancelled.retryStateText).toBe('已取消，不再自动重试');
    expect(typeof cancelled.completedAt).toBe('string');

    await expectCode(call('POST', `${jobs}/job-seed-01/cancel`), 20030);
    await expectCode(call('POST', `${jobs}/job-seed-02/cancel`), 20030);
    await expectCode(call('POST', `${jobs}/job-seed-06/cancel`), 20030);
    expect((await call('GET', `${jobs}/job-seed-02`)).data).toMatchObject({ statusCode: 'cancelled' });
  });

  it('重试失败项：只把失败项打回排队，计数同额扣减；无失败项或状态不符即拒绝', async () => {
    await login('chenlan');
    const retried = (await call('POST', `${jobs}/job-seed-03/retry-failed`)).data as {
      statusCode: string;
      failed: number;
      succeeded: number;
      skipped: number;
      total: number;
      completedAt: unknown;
    };
    expect(retried).toMatchObject({
      statusCode: 'pending',
      failed: 0,
      succeeded: 6,
      skipped: 0,
      total: 8,
      completedAt: null,
    });
    const items = (await call('GET', `${jobs}/job-seed-03/items`, undefined, { pageSize: 50 })).data as {
      items: { itemKey: string; statusCode: string; lastErrorCode: unknown }[];
    };
    expect(items.items.filter((item) => item.statusCode === 'pending').map((item) => item.itemKey)).toEqual([
      'line:003',
      'line:006',
    ]);
    expect(items.items.every((item) => item.lastErrorCode === null)).toBe(true);

    // 死信任务可人工重试。
    expect((await call('POST', `${jobs}/job-seed-06/retry-failed`)).data).toMatchObject({
      statusCode: 'pending',
      failed: 0,
      succeeded: 2,
    });
    await expectCode(call('POST', `${jobs}/job-seed-01/retry-failed`), 20030);
    await expectCode(call('POST', `${jobs}/job-seed-05/retry-failed`), 20030);
    await expectCode(call('POST', `${jobs}/job-seed-03/retry-failed`), 20030);
  });
});
