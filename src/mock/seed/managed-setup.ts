import { bj } from '@/lib/format';
import { hash } from '../kit';
import type { MockDb, MockFormField, MockPolicySelectionItem, MockQualificationRule } from '../types';

/**
 * 管理端·活动结构与策略的演示数据：报名表单、资格规则、策略选择。
 * 只写自己负责的集合（registrationForms / qualificationRules / policySelections），
 * 不改 base 的集合；政策目录由 base 与活动总览域维护，这里只引用。
 */

type Governance = NonNullable<MockFormField['governance']>;
type PurposeCode = Governance['purposeCode'];

function governed(purposeCode: PurposeCode): Governance {
  return {
    purposeCode,
    dataClassCode: 'ordinary',
    retentionPolicyCode: 'activity_lifecycle',
    maskingPolicyCode: 'none',
    prefillSourceCode: null,
  };
}

function field(
  input: Partial<MockFormField> & Pick<MockFormField, 'fieldCode' | 'typeCode' | 'label' | 'sortOrder'>,
): MockFormField {
  return {
    helpText: null,
    required: false,
    visibilityCode: 'self_and_registration_staff',
    exportable: false,
    minValue: null,
    maxValue: null,
    minLength: null,
    maxLength: null,
    maxSelections: null,
    options: null,
    ...input,
  };
}

function rule(
  sortOrder: number,
  input: Omit<MockQualificationRule, 'sortOrder' | 'warnScore'> & { warnScore?: number | null },
): MockQualificationRule {
  return { warnScore: null, ...input, sortOrder };
}

const FORMAL = ['level-1', 'level-2', 'level-3', 'level-4', 'level-5', 'level-6', 'level-7'];
const SENIOR = ['level-4', 'level-5', 'level-6', 'level-7'];

function seedForms(db: MockDb): void {
  // 草稿·水域演练：带治理信息的报名表（普通数据、不可导出）。
  db.registrationForms['act-07'] = {
    version: 1,
    fields: [
      field({
        fieldCode: 'swim_ability',
        typeCode: 'single_choice',
        label: '游泳能力',
        helpText: '按能力分组，教练会现场复核',
        required: true,
        sortOrder: 0,
        options: [
          { value: 'basic', label: '基础（静水）' },
          { value: 'advanced', label: '进阶（激流）' },
        ],
        governance: governed('activity_specific_note'),
      }),
      field({
        fieldCode: 'wetsuit_size',
        typeCode: 'single_choice',
        label: '湿衣尺码',
        helpText: '用于配发训练湿衣',
        required: true,
        sortOrder: 1,
        options: [
          { value: 's', label: 'S' },
          { value: 'm', label: 'M' },
          { value: 'l', label: 'L' },
          { value: 'xl', label: 'XL' },
        ],
        governance: governed('equipment_clothing'),
      }),
      field({
        fieldCode: 'first_aid_cert',
        typeCode: 'file',
        label: '救护员证照片',
        helpText: '有证请上传，便于安排岗位',
        sortOrder: 2,
        governance: governed('file_confirmation'),
      }),
      field({
        fieldCode: 'health_note',
        typeCode: 'long_text',
        label: '健康说明',
        helpText: '如伤病史、过敏等',
        visibilityCode: 'self_and_owner',
        sortOrder: 3,
        maxLength: 200,
        governance: governed('activity_specific_note'),
      }),
      field({
        fieldCode: 'confirm_safety',
        typeCode: 'confirmation',
        label: '我已阅读演练安全须知并确认按时到场',
        required: true,
        sortOrder: 4,
        governance: governed('activity_specific_note'),
      }),
    ],
  };

  // 草稿·对外急救培训：不带治理信息的旧式报名表。
  db.registrationForms['act-09'] = {
    version: 1,
    fields: [
      field({
        fieldCode: 'teaching_experience',
        typeCode: 'single_choice',
        label: '授课经验',
        helpText: '用于安排课程分工',
        required: true,
        visibilityCode: 'self_and_owner',
        exportable: true,
        sortOrder: 0,
        options: [
          { value: 'none', label: '首次授课' },
          { value: 'assisted', label: '曾任助教' },
          { value: 'lead', label: '曾主讲' },
        ],
      }),
      field({
        fieldCode: 'available_topics',
        typeCode: 'multi_choice',
        label: '可讲主题',
        helpText: '最多选两项',
        visibilityCode: 'self_and_owner',
        exportable: true,
        sortOrder: 1,
        maxSelections: 2,
        options: [
          { value: 'cpr', label: '心肺复苏' },
          { value: 'aed', label: 'AED 使用' },
          { value: 'bleeding', label: '止血包扎' },
          { value: 'choking', label: '气道异物' },
        ],
      }),
      field({
        fieldCode: 'remark',
        typeCode: 'short_text',
        label: '备注',
        helpText: '其他需要负责人了解的情况',
        visibilityCode: 'self_and_owner',
        sortOrder: 2,
        maxLength: 60,
      }),
      field({
        fieldCode: 'confirm_rules',
        typeCode: 'confirmation',
        label: '我已阅读活动须知并确认按时到场',
        required: true,
        sortOrder: 3,
      }),
    ],
  };

  // 已发布·邀请制技术交流。
  db.registrationForms['act-03'] = {
    version: 1,
    fields: [
      field({
        fieldCode: 'topics',
        typeCode: 'multi_choice',
        label: '关注的议题',
        helpText: '最多选两项，主讲人据此准备',
        required: true,
        visibilityCode: 'self_and_owner',
        exportable: true,
        sortOrder: 0,
        maxSelections: 2,
        options: [
          { value: 'rope', label: '绳索系统' },
          { value: 'stretcher', label: '担架转运' },
          { value: 'comms', label: '通联协同' },
        ],
      }),
      field({
        fieldCode: 'confirm_rules',
        typeCode: 'confirmation',
        label: '我已阅读活动须知并确认按时到场',
        required: true,
        sortOrder: 1,
      }),
    ],
  };
}

function seedQualificationRules(db: MockDb): void {
  db.qualificationRules['act-07'] = [
    {
      scope: { sessionId: null, positionId: null },
      version: 1,
      rules: [
        rule(0, {
          ruleTypeCode: 'insurance',
          enforcementCode: 'block',
          operator: 'covers_activity',
          message: '演练期间须有覆盖活动日期的有效保险',
        }),
        rule(1, {
          ruleTypeCode: 'grade',
          enforcementCode: 'warn',
          operator: 'in',
          codes: FORMAL,
          warnScore: 5,
          message: '非正式队员报名需负责人确认',
        }),
      ],
    },
    {
      scope: { sessionId: 's-07a', positionId: null },
      version: 1,
      rules: [
        rule(0, {
          ruleTypeCode: 'certificate',
          enforcementCode: 'warn',
          operator: 'has_any',
          standardIds: ['std-first-aid'],
          warnScore: 10,
          message: '建议持有救护员证',
        }),
      ],
    },
    {
      scope: { sessionId: 's-07a', positionId: 'pos-07a-coach' },
      version: 1,
      rules: [
        rule(0, {
          ruleTypeCode: 'grade',
          enforcementCode: 'block',
          operator: 'in',
          codes: SENIOR,
          message: '教练须正式队员 4 级及以上',
        }),
      ],
    },
  ];

  db.qualificationRules['act-09'] = [
    {
      scope: { sessionId: 's-09a', positionId: 'pos-09a-instructor' },
      version: 1,
      rules: [
        rule(0, {
          ruleTypeCode: 'certificate',
          enforcementCode: 'block',
          operator: 'has_any',
          standardIds: ['std-first-aid'],
          message: '讲师须持有救护员证',
        }),
      ],
    },
    {
      scope: { sessionId: 's-09a', positionId: 'pos-09a-assistant' },
      version: 1,
      rules: [
        rule(0, {
          ruleTypeCode: 'organization',
          enforcementCode: 'warn',
          operator: 'in_subtree',
          organizationIds: ['org-training'],
          warnScore: 3,
          message: '助教建议来自培训部',
        }),
      ],
    },
  ];

  db.qualificationRules['act-13'] = [
    {
      scope: { sessionId: null, positionId: null },
      version: 1,
      rules: [
        rule(0, {
          ruleTypeCode: 'age',
          enforcementCode: 'warn',
          operator: 'between',
          minYears: 18,
          maxYears: 60,
          warnScore: 2,
          message: '建议年龄 18–60 周岁',
        }),
      ],
    },
    {
      scope: { sessionId: 's-13a', positionId: 'pos-13a-coach' },
      version: 1,
      rules: [
        rule(0, {
          ruleTypeCode: 'grade',
          enforcementCode: 'block',
          operator: 'in',
          codes: SENIOR,
          message: '教练须正式队员 4 级及以上',
        }),
      ],
    },
  ];
}

// ───────────────────────── 政策选择 ─────────────────────────

type LayerCode = 'activity' | 'session' | 'position';

interface SeedPointer {
  policyId: string;
  versionId: string;
  definitionHash: string;
}

type SeedItem =
  | {
      scope: { layerCode: LayerCode; sessionId: string | null; positionId: string | null };
      selection: { mode: 'inherit'; pointer: null };
    }
  | {
      scope: { layerCode: LayerCode; sessionId: string | null; positionId: string | null };
      selection: { mode: 'explicit'; pointer: SeedPointer };
    };

const activity = { layerCode: 'activity' as const, sessionId: null, positionId: null };
const session = (sessionId: string) => ({ layerCode: 'session' as const, sessionId, positionId: null });
const position = (sessionId: string, positionId: string) => ({
  layerCode: 'position' as const,
  sessionId,
  positionId,
});
const inherit = { mode: 'inherit' as const, pointer: null };
const explicit = (pointer: SeedPointer) => ({ mode: 'explicit' as const, pointer });

function itemKey(item: SeedItem): string {
  const pointer = item.selection.pointer;
  return `${item.scope.layerCode}:${item.scope.sessionId ?? ''}:${item.scope.positionId ?? ''}=${item.selection.mode}:${pointer?.versionId ?? ''}:${pointer?.definitionHash ?? ''}`;
}

/** 与 handler 的 selectionHash 同口径：按范围排序后逐项摘要。 */
function seedSelection(
  db: MockDb,
  activityId: string,
  kind: 'time' | 'contribution',
  items: SeedItem[],
): void {
  const last = '\uffff';
  const sorted = [...items].sort(
    (left, right) =>
      left.scope.layerCode.localeCompare(right.scope.layerCode) ||
      (left.scope.sessionId ?? last).localeCompare(right.scope.sessionId ?? last) ||
      (left.scope.positionId ?? last).localeCompare(right.scope.positionId ?? last),
  );
  const state = {
    selectionRevisionId: `${kind === 'time' ? 'tsel' : 'csel'}-${activityId}-1`,
    revision: 1,
    selectionHash: hash(kind, activityId, ...sorted.map(itemKey)),
    createdAt: bj().subtract(6, 'day').hour(10).toDate().toISOString(),
    // 演示库的类型把 pointer 写成必填；继承项在运行时是 null，与后端一致。
    items: sorted as unknown as MockPolicySelectionItem[],
  };
  const existing = db.policySelections[activityId];
  db.policySelections[activityId] = {
    time: kind === 'time' ? state : (existing?.time ?? null),
    contribution: kind === 'contribution' ? state : (existing?.contribution ?? null),
  };
}

function seedPolicySelections(db: MockDb): void {
  const time = (policyId: string): SeedPointer | null => {
    const entry = db.catalog.timePolicies.find((policy) => policy.policyId === policyId);
    return entry
      ? { policyId: entry.policyId, versionId: entry.versionId, definitionHash: entry.definitionHash }
      : null;
  };
  const contribution = (policyId: string): SeedPointer | null => {
    const entry = db.catalog.contributionPolicies.find((policy) => policy.policyId === policyId);
    return entry
      ? { policyId: entry.policyId, versionId: entry.versionId, definitionHash: entry.definitionHash }
      : null;
  };
  const seed = (activityId: string, kind: 'time' | 'contribution', items: (SeedItem | null)[]): void => {
    const usable = items.filter((item): item is SeedItem => item !== null);
    if (usable.length > 0) seedSelection(db, activityId, kind, usable);
  };

  const tpDefault = time('tp-default');
  const tpTraining = time('tp-training');
  const cpDefault = contribution('cp-default');
  const cpEvent = contribution('cp-event');
  const cpTraining = contribution('cp-training');

  // 进行中·夜巡备勤：活动级显式，场次与岗位继承。
  seed('act-01', 'time', [
    tpDefault && { scope: activity, selection: explicit(tpDefault) },
    { scope: session('s-01a'), selection: inherit },
    { scope: position('s-01a', 'pos-01a-info'), selection: inherit },
  ]);
  seed('act-01', 'contribution', [
    cpDefault && { scope: activity, selection: explicit(cpDefault) },
    { scope: position('s-01a', 'pos-01a-front'), selection: inherit },
  ]);

  // 已发布·赛事保障：活动级默认，场次继承，信息岗单独指定。
  seed('act-02', 'time', [
    tpDefault && { scope: activity, selection: explicit(tpDefault) },
    { scope: session('s-02a'), selection: inherit },
    { scope: session('s-02b'), selection: inherit },
    tpDefault && { scope: position('s-02a', 'pos-02a-info'), selection: explicit(tpDefault) },
  ]);
  seed('act-02', 'contribution', [
    cpEvent && { scope: activity, selection: explicit(cpEvent) },
    { scope: position('s-02a', 'pos-02a-front'), selection: inherit },
  ]);

  // 已发布·邀请制交流。
  seed('act-03', 'time', [tpDefault && { scope: activity, selection: explicit(tpDefault) }]);
  seed('act-03', 'contribution', [cpDefault && { scope: activity, selection: explicit(cpDefault) }]);

  // 草稿·水域演练：教练岗单独指定。
  seed('act-07', 'time', [
    tpTraining && { scope: activity, selection: explicit(tpTraining) },
    { scope: session('s-07a'), selection: inherit },
    tpDefault && { scope: position('s-07a', 'pos-07a-coach'), selection: explicit(tpDefault) },
  ]);
  seed('act-07', 'contribution', [
    cpTraining && { scope: activity, selection: explicit(cpTraining) },
    cpDefault && { scope: position('s-07a', 'pos-07a-coach'), selection: explicit(cpDefault) },
  ]);

  // 草稿·审核中：只选了活动级。
  seed('act-08-uav', 'time', [tpDefault && { scope: activity, selection: explicit(tpDefault) }]);
  seed('act-08-uav', 'contribution', [cpDefault && { scope: activity, selection: explicit(cpDefault) }]);

  // 已发布·体能训练。
  seed('act-13', 'time', [tpTraining && { scope: activity, selection: explicit(tpTraining) }]);
  seed('act-13', 'contribution', [cpTraining && { scope: activity, selection: explicit(cpTraining) }]);
}

export function seedManagedSetup(db: MockDb): void {
  seedForms(db);
  seedQualificationRules(db);
  seedPolicySelections(db);
}
