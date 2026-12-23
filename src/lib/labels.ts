/**
 * 字典：后端只传 code，界面文案与语气（tone）在这里统一。
 * 未收录的新选项显示中文提示，避免把内部编号当成名称。
 */

export type Tone = 'neutral' | 'brand' | 'navy' | 'ok' | 'warn' | 'danger' | 'gold';

export interface DictEntry {
  label: string;
  tone?: Tone;
}

export type Dict = Record<string, DictEntry>;

const d = (label: string, tone?: Tone): DictEntry => ({ label, tone });

// ───────────────────────── 活动 ─────────────────────────

export const ACTIVITY_TYPE_PARENT: Dict = {
  rescue: d('救援'),
  support: d('保障'),
  outreach: d('外展活动'),
  training: d('训练'),
  exchange: d('交流'),
  joint_drill: d('联合演练'),
  duty_rotation: d('轮值'),
  logistics: d('物资'),
  other: d('其他'),
};

export const ACTIVITY_TYPE: Dict = {
  rescue_mission: d('救援', 'brand'),
  disaster_relief: d('救灾', 'brand'),
  assistance: d('救助', 'brand'),
  assembled_no_action: d('集结未行动'),
  event_support: d('赛事保障'),
  team_activity_support: d('队伍活动保障'),
  external_lecture: d('对外讲座'),
  external_promotion_federation: d('对外宣导（联合会）'),
  external_training: d('对外培训'),
  external_promotion_department: d('对外宣导（部门）'),
  team_training: d('队伍训练'),
  external_course: d('外部培训'),
  no_contribution_training: d('无贡献值训练'),
  competition_exchange: d('赛事比武交流'),
  key_meeting: d('重要会议'),
  external_joint_drill: d('外单位联合演练'),
  internal_multi_dept_drill: d('内部三个部门以上联合演练'),
  futian_ustation: d('福田 u 站'),
  wutongshan_duty: d('梧桐山轮值'),
  icc_duty: d('ICC 轮值、无人机小组轮值'),
  department_duty: d('部门轮值'),
  daily_supplies: d('日常物资'),
  event_support_supplies: d('赛事保障物资'),
  rescue_relief_supplies: d('救援救灾物资'),
  interview: d('采访'),
  general_meeting: d('一般会议'),
  psychological_assessment: d('心理评估'),
  department_team_building: d('部门团建'),
  transportation: d('交通类'),
  special_social_service: d('特殊社会服务'),
};

/** 子类型 → 父类型。 */
export const ACTIVITY_TYPE_PARENT_OF: Record<string, string> = {
  rescue_mission: 'rescue',
  disaster_relief: 'rescue',
  assistance: 'rescue',
  assembled_no_action: 'rescue',
  event_support: 'support',
  team_activity_support: 'support',
  external_lecture: 'outreach',
  external_promotion_federation: 'outreach',
  external_training: 'outreach',
  external_promotion_department: 'outreach',
  team_training: 'training',
  external_course: 'training',
  no_contribution_training: 'training',
  competition_exchange: 'exchange',
  key_meeting: 'exchange',
  external_joint_drill: 'joint_drill',
  internal_multi_dept_drill: 'joint_drill',
  futian_ustation: 'duty_rotation',
  wutongshan_duty: 'duty_rotation',
  icc_duty: 'duty_rotation',
  department_duty: 'duty_rotation',
  daily_supplies: 'logistics',
  event_support_supplies: 'logistics',
  rescue_relief_supplies: 'logistics',
  interview: 'other',
  general_meeting: 'other',
  psychological_assessment: 'other',
  department_team_building: 'other',
  transportation: 'other',
  special_social_service: 'other',
};

export const ACTIVITY_STATUS: Dict = {
  draft: d('草稿', 'neutral'),
  published: d('已发布', 'ok'),
  cancelled: d('已取消', 'neutral'),
  completed: d('已完成', 'navy'),
  terminated: d('已终止', 'warn'),
  archived: d('已归档', 'neutral'),
};

// 整场取消与提前终止以活动状态为准，不能从原定结束时间或报名状态推断。
export function activityStopLabel(status?: string): string | undefined {
  if (status === 'cancelled') return '活动已取消';
  if (status === 'terminated') return '活动已提前终止';
  return undefined;
}

export const ACTIVITY_PHASE: Dict = {
  upcoming: d('未开始', 'navy'),
  ongoing: d('进行中', 'brand'),
  ended: d('已结束', 'neutral'),
};

export const ALLOCATION_MODE: Dict = {
  first_come: d('先到先得'),
  qualification_rank: d('资格排序'),
  lottery: d('抽签'),
};

export const REGISTRATION_MODE: Dict = {
  open_apply: d('公开报名'),
  invitation_only: d('仅邀请'),
  admin_only: d('仅管理员'),
  paused: d('暂停报名'),
};

export const VISIBILITY: Dict = {
  public: d('公开'),
  member: d('队员可见'),
  formal_member: d('正式队员可见'),
  department: d('本部门可见'),
  management: d('管理层可见'),
  internal: d('内部'),
  invitation: d('仅邀请'),
};

export const GENDER_REQUIREMENT: Dict = {
  any: d('不限'),
  male: d('仅男'),
  female: d('仅女'),
};

export const GENDER: Dict = { male: d('男'), female: d('女') };

// ───────────────────────── 报名与考勤 ─────────────────────────

export const REGISTRATION_STATUS: Dict = {
  pending: d('待审核', 'warn'),
  pass: d('已通过', 'ok'),
  reject: d('未通过', 'danger'),
  cancelled: d('已取消', 'neutral'),
  waitlisted: d('候补中', 'navy'),
};

export const ATTENDANCE_ROLE: Dict = {
  member: d('队员'),
  instructor: d('讲师'),
  assistant: d('助教'),
  coach: d('教练'),
  front_command: d('前指'),
  back_command: d('后指'),
  info: d('信息'),
};

export const PUNCH_EVENT_TYPE: Dict = {
  check_in: d('签到', 'ok'),
  check_out: d('签退', 'navy'),
  early_departure_close: d('提前离场', 'warn'),
  void: d('作废', 'danger'),
  replace: d('替换', 'warn'),
};

export const SEGMENT_STATUS: Dict = {
  open: d('未签退', 'warn'),
  closed_valid: d('有效', 'ok'),
  closed_zero: d('零时长', 'neutral'),
  voided: d('已作废', 'danger'),
};

export const PUNCH_SOURCE: Dict = {
  self: d('本人扫码'),
  staff: d('现场扫码'),
  proxy: d('代签'),
  bulk: d('批量'),
  offline: d('离线补传'),
};

export const FORM_FIELD_TYPE: Dict = {
  short_text: d('短文本'),
  long_text: d('长文本'),
  number: d('数字'),
  date: d('日期'),
  single_choice: d('单选'),
  multi_choice: d('多选'),
  file: d('附件'),
  confirmation: d('确认项'),
};

// ───────────────────────── 身份 ─────────────────────────

export const MEMBER_GRADE: Dict = {
  volunteer: d('志愿者', 'neutral'),
  'level-1': d('正式队员 1 级', 'gold'),
  'level-2': d('正式队员 2 级', 'gold'),
  'level-3': d('正式队员 3 级', 'gold'),
  'level-4': d('正式队员 4 级', 'gold'),
  'level-5': d('正式队员 5 级', 'gold'),
  'level-6': d('正式队员 6 级', 'gold'),
  'level-7': d('正式队员 7 级', 'gold'),
  reserve: d('后备队员', 'navy'),
};

export const MEMBER_STATUS: Dict = { ACTIVE: d('在册', 'ok'), INACTIVE: d('已停用', 'neutral') };

export const APP_ACCESS_REASON: Dict = {
  MEMBER_NOT_LINKED: d('账号未关联队员'),
  MEMBER_INACTIVE: d('队员已停用'),
  MEMBER_DELETED: d('队员记录已删除'),
};

export const CERT_TYPE: Dict = {
  first_aid: d('救护员'),
  bsafe: d('BSAFE'),
  outdoor: d('户外'),
  coach: d('教练'),
  comm: d('通讯'),
  medical: d('医疗'),
  other: d('其他'),
};

export const CERT_STATUS: Dict = {
  pending: d('待核验', 'warn'),
  verified: d('已核验', 'ok'),
  expired: d('已失效', 'neutral'),
  rejected: d('已拒绝', 'danger'),
};

// ───────────────────────── 内容与通知 ─────────────────────────

export const CONTENT_TYPE: Dict = {
  announcement: d('公告', 'brand'),
  publicity: d('公示', 'navy'),
  briefing: d('简报'),
  post: d('推文'),
};

export const NOTIFICATION_TYPE: Dict = {
  'activity-reminder': d('活动提醒', 'navy'),
  recruitment: d('招募'),
  emergency: d('紧急', 'danger'),
  general: d('通知'),
  'expiry-reminder': d('到期提醒', 'warn'),
  'activity-published': d('活动发布', 'ok'),
  'activity-changed': d('活动变更', 'warn'),
  'registration-result': d('报名结果', 'ok'),
  'attendance-result': d('考勤结果', 'navy'),
};

// ───────────────────────── 结算与时长 ─────────────────────────

export const SETTLEMENT_RESULT: Dict = {
  present: d('到场', 'ok'),
  leave: d('请假', 'navy'),
  absent: d('缺席', 'danger'),
  cancelled: d('已取消', 'neutral'),
  not_selected: d('未入选', 'neutral'),
  waitlist_expired: d('候补过期', 'neutral'),
  review_expired: d('审核过期', 'neutral'),
  invitation_expired: d('邀请过期', 'neutral'),
  exempt: d('免计', 'navy'),
  early_departure_zero: d('提前离场（零时长）', 'warn'),
};

export const SETTLEMENT_VERSION_STATUS: Dict = {
  draft: d('草稿', 'neutral'),
  submitted: d('待审核', 'warn'),
  returned: d('已退回', 'danger'),
  approved: d('审核通过', 'ok'),
  voided: d('已作废', 'neutral'),
  posted: d('已入账', 'ok'),
  superseded: d('已被替代', 'neutral'),
};

export const CLOSURE_STATUS: Dict = {
  draft: d('草稿', 'neutral'),
  'publish-review-pending': d('发布审核中', 'warn'),
  published: d('已发布', 'ok'),
  cancelled: d('已取消', 'neutral'),
  closed: d('已闭环', 'ok'),
  archived: d('已归档', 'neutral'),
};

// 活动结束后，收尾状态 published 表示尚未闭环，不表示活动仍在进行。
export function closureBadge(status: string, closure: string) {
  if (closure === 'published' && (status === 'completed' || status === 'terminated')) {
    return d('结算未闭环', 'warn');
  }
  return { label: labelOf(CLOSURE_STATUS, closure), tone: toneOf(CLOSURE_STATUS, closure) };
}

export const TIME_CATEGORY: Dict = {
  volunteer_service: d('志愿服务'),
  training: d('培训'),
  organization: d('组织'),
  non_creditable: d('不计分'),
};

export const SOURCE_CATEGORY: Dict = {
  legacy_recognized_service: d('常规认定服务'),
  volunteer_service: d('志愿服务'),
  training: d('培训'),
  organization: d('组织'),
  non_creditable: d('不计分'),
};

/** 图表固定顺序：颜色跟着类别走，不跟着排名走。 */
export const TIME_CATEGORY_ORDER = ['volunteer_service', 'training', 'organization', 'non_creditable'] as const;
export const TIME_CATEGORY_COLOR: Record<string, string> = {
  volunteer_service: 'var(--series-1)',
  training: 'var(--series-2)',
  organization: 'var(--series-3)',
  non_creditable: 'var(--series-other)',
  legacy_recognized_service: 'var(--series-other)',
};

export const LEDGER_ENTRY_TYPE: Dict = {
  service_credit: d('原始时长入账', 'ok'),
  contribution_credit: d('贡献分入账', 'ok'),
  service_reversal: d('扣回原时长', 'danger'),
  contribution_reversal: d('扣回贡献分', 'danger'),
};

export const TIME_CORRECTION_STATUS: Dict = {
  pending: d('待审核', 'warn'),
  applying: d('生效处理中', 'warn'),
  approved: d('已通过', 'ok'),
  returned: d('已退回', 'danger'),
  rejected: d('已拒绝', 'danger'),
  voided: d('已作废', 'neutral'),
  applied: d('已生效', 'ok'),
};

export const TIME_CORRECTION_TYPE: Dict = {
  result: d('结算结果'),
  service: d('服务时长'),
  time: d('分类时长'),
  points: d('贡献分'),
  person_identity: d('人员身份'),
  other: d('其他'),
};

// ───────────────────────── 成果与任务 ─────────────────────────

export const OUTCOME_STATUS: Dict = {
  draft: d('草稿', 'neutral'),
  confirmed: d('已确认', 'ok'),
  superseded: d('已被替代', 'neutral'),
};

export const METRIC_REQUIREMENT: Dict = {
  unconfigured: d('未配置统计项目', 'warn'),
  not_required: d('无需填报', 'neutral'),
  required: d('必须填报', 'brand'),
};

export const BATCH_JOB_TYPE: Dict = {
  settlement_prepare: d('结算准备'),
  bulk_proxy: d('批量代签'),
  import_preview: d('导入预览'),
  import_execute: d('导入执行'),
  export: d('导出'),
  notification_expand: d('通知展开'),
  reconciliation: d('对账'),
};

export function batchJobTypeLabel(code: string, isSettlementDraftGeneration?: boolean) {
  return isSettlementDraftGeneration ? '生成结算草稿' : labelOf(BATCH_JOB_TYPE, code);
}

export function batchJobItemLabel(jobType: string, key: string, memberLabel?: string) {
  if (jobType === 'bulk_proxy') return memberLabel?.trim() || '该队员信息当前不可见';
  const pattern =
    jobType === 'import_preview'
      ? /^line:([1-9][0-9]{0,8})$/
      : jobType === 'import_execute'
        ? /^preview:[^:]+:line:([1-9][0-9]{0,8})$/
        : undefined;
  const line = pattern?.exec(key)?.[1];
  return line ? `第 ${line} 行` : key;
}

export const BATCH_JOB_STATUS: Dict = {
  pending: d('排队中', 'neutral'),
  processing: d('执行中', 'navy'),
  succeeded: d('已完成', 'ok'),
  partial_failed: d('部分失败', 'warn'),
  failed: d('失败', 'danger'),
  cancelled: d('已取消', 'neutral'),
  dead: d('多次发送失败', 'danger'),
};

export const OFFLINE_ANOMALY: Dict = {
  operator_authorization_revoked: d('操作员授权已撤销'),
  package_revoked: d('离线包已撤销'),
  package_expired: d('离线包已过期'),
  device_mismatch: d('设备不匹配'),
  sequence_gap: d('序号跳变'),
  sequence_duplicate: d('序号重复'),
  future_time: d('记录时间晚于当前时间'),
  time_out_of_window: d('不在允许的时间内'),
  hash_chain_invalid: d('离线记录不完整，请重新核对'),
  signature_invalid: d('无法确认记录来源'),
  participant_snapshot_mismatch: d('参加名单已变化，请重新核对'),
};

// ───────────────────────── 读取 ─────────────────────────

/** 旧模板的名称里也可能带有早期用语。只处理展示文本，选择和提交仍用原值。 */
export function metricSetLabel(name: string | null | undefined): string {
  return name?.trim().replace(/(?:成果)?指标集/g, '成果统计项目') || '项目名称暂不可用';
}

export function labelOf(dict: Dict, code: unknown): string {
  if (code === null || code === undefined || code === '') return '—';
  const key = String(code);
  return dict[key]?.label ?? '暂未识别';
}

export function toneOf(dict: Dict, code: unknown): Tone {
  if (code === null || code === undefined) return 'neutral';
  return dict[String(code)]?.tone ?? 'neutral';
}

// 现行类型目录可直接返回一级编码。展示用名称不改变子类清单。
export const ACTIVITY_TYPE_NAMES: Dict = { ...ACTIVITY_TYPE_PARENT, ...ACTIVITY_TYPE };

/** 活动类型：父类名 · 子类名。 */
export function activityTypeLabel(code: unknown): string {
  const key = String(code ?? '');
  const child = ACTIVITY_TYPE[key]?.label;
  if (!child) return labelOf(ACTIVITY_TYPE_PARENT, code);
  const parent = ACTIVITY_TYPE_PARENT[ACTIVITY_TYPE_PARENT_OF[key] ?? '']?.label;
  return parent && parent !== child ? `${parent} · ${child}` : child;
}
