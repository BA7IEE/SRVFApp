import type { Dict, DictEntry, Tone } from '@/lib/labels';

/**
 * 结算域自己的字典：`@/lib/labels` 只覆盖队员端与通用状态，
 * 这里的运行状态、缺口、闸门、时长认定与更正流程文案只在本域使用。
 * 未知 code 原样显示（labelOf 的约定），不吞掉信息。
 */

const d = (label: string, tone?: Tone): DictEntry => ({ label, tone });

// ───────────────────────── 活动结算 ─────────────────────────

export const SETTLEMENT_RUN_STATUS: Dict = {
  not_started: d('尚未开始', 'neutral'),
  drafting: d('整理草稿', 'navy'),
  pending_first_review: d('待初审', 'warn'),
  pending_final_review: d('待终审', 'warn'),
  posting: d('入账中', 'navy'),
  posted: d('已入账', 'ok'),
  closed: d('已关账', 'ok'),
  correction_open: d('更正处理中', 'warn'),
};

/** 工作台缺口：还差什么才能提交。 */
export const SETTLEMENT_GAP: Dict = {
  onsite_times_missing: d('补录人员还缺到离时间', 'warn'),
  contribution_pending: d('贡献初分待计算', 'warn'),
  settlement_run_missing: d('还没有结算记录', 'neutral'),
  evidence_seal_missing: d('现场证据尚未封场', 'warn'),
  evidence_seal_stale: d('现场证据已变化，封场凭证过期', 'danger'),
  manual_review_pending: d('还有现场人工复核待处理', 'warn'),
  draft_missing: d('还没有结算草稿', 'neutral'),
  draft_version_stale: d('草稿与当前封场凭证不一致', 'danger'),
  posting_preparation_failed: d('上次入账准备未完成', 'warn'),
  pending_result: d('还有人员结果待认定', 'warn'),
  open_segment: d('还有未闭合的服务段', 'warn'),
  missing_contribution_rule: d('有到场人员缺少贡献分规则', 'danger'),
};

/** 缺口对应的下一步。 */
export const SEALED_OPEN_GUIDE = '已有封场记录。未送审或审核退回后，请由活动负责人在结算页解锁考勤，核对后重新封场。';

export const SETTLEMENT_GAP_NEXT: Record<string, string> = {
  onsite_times_missing: '签退截止后，在「考勤整理」选择场次，按纸质表录入实际到离时间',
  contribution_pending: '到「分类时长结算」准备分类时长，再核对贡献分',
  settlement_run_missing: '先封场，再生成草稿',
  evidence_seal_missing: '确认现场作业已全部结束后封场',
  evidence_seal_stale: '确认现场记录后重新封场',
  manual_review_pending: '到「现场签到」处理完待复核的记录',
  draft_missing: '生成草稿',
  draft_version_stale: '用当前封场凭证重新生成草稿；如封场凭证过期，请先重新封场',
  posting_preparation_failed: '核对现场记录后重新生成草稿',
  pending_result: '在下方逐人结果里把待认定项认定完',
  open_segment: '到「考勤整理」核对未签退人员，按实际离开时间补签退',
  missing_contribution_rule:
    '请管理员在后台「队务设置 → 贡献值规则」补齐活动类型和考勤角色对应的规则。再回到这里重新生成结算草稿，核对人工调整后送审。',
};

/** 关账八类闸门。 */
export const CLOSURE_CHECK: Dict = {
  execution_not_ended: d('执行态', 'neutral'),
  evidence_not_sealed: d('封场凭证', 'neutral'),
  pending_work_exists: d('待办事项', 'neutral'),
  participation_unresolved: d('报名与身份终态', 'neutral'),
  settlement_incomplete: d('结算覆盖', 'neutral'),
  result_inconsistent: d('结果一致性', 'neutral'),
  ledger_incomplete: d('账本完整性', 'neutral'),
  closure_already_active: d('关账状态', 'neutral'),
};

/** 逐人结果里可手工选的结果（后端 PATCH 不接受 early_departure_zero，它由现场推导）。 */
export const EDITABLE_RESULT_CODES = [
  'present',
  'leave',
  'absent',
  'cancelled',
  'not_selected',
  'waitlist_expired',
  'review_expired',
  'invitation_expired',
  'exempt',
] as const;

// ───────────────────────── 分类时长结算 ─────────────────────────

export const TIME_BLOCKER: Dict = {
  contribution_pending: d('贡献初分待计算', 'warn'),
  pending_result: d('还有人员结果待认定', 'warn'),
  open_segment: d('还有未闭合的服务段', 'warn'),
  allocation_required: d('还有服务段没做时长认定', 'warn'),
  policy_mixed: d('同一队员的时长政策不一致', 'danger'),
  overlap: d('同一队员的服务段时间重叠', 'danger'),
  invalid: d('认定与服务段现状不符', 'danger'),
  source_not_ready: d('结算草稿或封场凭证不可用', 'neutral'),
  stale: d('封场凭证已过期', 'warn'),
  scale_limit: d('认定规模超出上限', 'danger'),
};

export const TIME_BLOCKER_NEXT: Record<string, string> = {
  contribution_pending: '先完成服务段认定，再点「准备分类时长」计算建议分。已人工核定的分值会保留',
  pending_result: '到「活动结算」把待认定的人员结果认定完',
  open_segment: '到「考勤整理」核对未签退人员，按实际离开时间补签退',
  allocation_required: '在下方服务段列表里逐条认定，或一键自动认定',
  policy_mixed: '把同一队员的服务段重新认定为同一版本的时长政策',
  overlap: '到「现场签到」处理重叠的签到签退',
  invalid: '重新认定这条服务段',
  source_not_ready: '先在「活动结算」生成草稿并保持封场凭证有效',
  stale: '回到「活动结算」重新封场并重新生成草稿',
  scale_limit: '分批认定，或联系管理员调整上限',
};

export const TIME_SOURCE_RESULT: Dict = {
  valid: d('有效', 'ok'),
  early_departure_zero: d('提前离场（零时长）', 'warn'),
  voided: d('已作废', 'neutral'),
  open: d('未闭合', 'warn'),
};

export const TIME_SOURCE_BLOCKER: Dict = {
  open_segment: d('未闭合', 'warn'),
  allocation_required: d('待认定', 'warn'),
};

export const TIME_REVISION_KIND: Dict = {
  draft: d('草稿修订', 'neutral'),
  submitted: d('已送审修订', 'navy'),
};

export const RECOGNITION_MODE: Dict = {
  automatic: d('自动认定', 'neutral'),
  manual: d('手工调整', 'navy'),
};

// ───────────────────────── 时长对照 ─────────────────────────

export const SHADOW_STATUS: Dict = {
  matched: d('一致', 'ok'),
  different: d('有差异', 'warn'),
  not_comparable: d('不可比', 'neutral'),
};

export const SHADOW_REASON: Dict = {
  missing_legacy_result: d('旧链没有该人员的结果', 'neutral'),
  missing_bucket: d('分类记录不完整', 'danger'),
  legacy_unclassified: d('旧链结果未分类', 'neutral'),
  invalid_source: d('服务段来源无效', 'danger'),
  calculation_unknown: d('旧链没有计算值', 'neutral'),
  manual_recognition_present: d('存在手工认定', 'navy'),
  non_volunteer_time_present: d('含非志愿服务时长', 'navy'),
  unexplained: d('差异原因待查', 'warn'),
};

// ───────────────────────── 时长更正 ─────────────────────────

export const CORRECTION_ACTION: Dict = {
  approve: d('通过', 'ok'),
  return: d('退回', 'warn'),
  reject: d('拒绝', 'danger'),
};

export const CORRECTION_JOB_STAGE: Dict = {
  queued: d('排队中', 'neutral'),
  executing: d('执行中', 'navy'),
  verifying: d('核验中', 'navy'),
  failed: d('失败', 'danger'),
  applied: d('已生效', 'ok'),
};

export const CORRECTION_ENTRY_TYPE: Dict = {
  reversal: d('冲销', 'danger'),
  credit: d('补记', 'ok'),
};
