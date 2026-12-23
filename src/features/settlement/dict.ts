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
  closed: d('结算已完成', 'ok'),
  correction_open: d('更正处理中', 'warn'),
};

/** 工作台缺口：还差什么才能提交。 */
export const SETTLEMENT_GAP: Dict = {
  onsite_times_missing: d('补录人员还缺到离时间', 'warn'),
  contribution_pending: d('还没计算建议贡献分', 'warn'),
  settlement_run_missing: d('还没有结算记录', 'neutral'),
  evidence_seal_missing: d('考勤还没锁定', 'warn'),
  evidence_seal_stale: d('考勤有变化，请重新锁定', 'danger'),
  manual_review_pending: d('还有现场人工复核待处理', 'warn'),
  draft_missing: d('还没有结算草稿', 'neutral'),
  draft_version_stale: d('草稿和刚锁定的考勤不一致', 'danger'),
  posting_preparation_failed: d('上次入账准备未完成', 'warn'),
  pending_result: d('还有人员结果待认定', 'warn'),
  open_segment: d('还有未签退的出勤时段', 'warn'),
  missing_contribution_rule: d('有到场人员缺少贡献分规则', 'danger'),
};

/** 缺口对应的下一步。 */
export const SEALED_OPEN_GUIDE = '已有锁定考勤记录。未送审或审核退回后，请由活动负责人在收尾页解锁考勤，核对后重新锁定考勤。';

export const SETTLEMENT_GAP_NEXT: Record<string, string> = {
  onsite_times_missing: '签退截止后，在「考勤整理」选择场次，按纸质表录入实际到离时间',
  contribution_pending: '核对人员结果后，系统会计算时长和贡献分',
  settlement_run_missing: '先锁定考勤，再生成草稿',
  evidence_seal_missing: '确认现场工作全部结束后，锁定考勤',
  evidence_seal_stale: '确认现场记录后重新锁定考勤',
  manual_review_pending: '到「现场签到」处理完待复核的记录',
  draft_missing: '生成草稿',
  draft_version_stale: '请用已锁定的考勤重新生成草稿。考勤有变化时，请先重新锁定',
  posting_preparation_failed: '核对现场记录后重新生成草稿',
  pending_result: '在下方逐人结果里把待认定项认定完',
  open_segment: '到「考勤整理」核对未签退人员，按实际离开时间补签退',
  missing_contribution_rule:
    '请管理员在后台「队务设置 → 贡献值规则」补齐活动类型和考勤角色对应的规则。再回到这里重新生成结算草稿，核对人工调整后送审。',
};

/** 关账八类闸门。 */
export const CLOSURE_CHECK: Dict = {
  execution_not_ended: d('活动是否已结束', 'neutral'),
  evidence_not_sealed: d('锁定考勤记录', 'neutral'),
  pending_work_exists: d('待办事项', 'neutral'),
  participation_unresolved: d('报名和参加情况', 'neutral'),
  settlement_incomplete: d('结算名单是否齐全', 'neutral'),
  result_inconsistent: d('结果是否一致', 'neutral'),
  ledger_incomplete: d('入账明细是否齐全', 'neutral'),
  closure_already_active: d('结算状态', 'neutral'),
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
  contribution_pending: d('还没计算建议贡献分', 'warn'),
  pending_result: d('还有人员结果待认定', 'warn'),
  open_segment: d('还有未签退的出勤时段', 'warn'),
  allocation_required: d('还有出勤时段没做时长认定', 'warn'),
  policy_mixed: d('同一队员的时长规则不一致', 'danger'),
  overlap: d('同一队员的出勤时段时间重叠', 'danger'),
  invalid: d('认定与出勤时段现状不符', 'danger'),
  source_not_ready: d('结算草稿或锁定考勤记录不可用', 'neutral'),
  stale: d('锁定考勤记录已过期', 'warn'),
  scale_limit: d('一次处理的记录太多', 'danger'),
};

export const TIME_BLOCKER_NEXT: Record<string, string> = {
  contribution_pending: '系统会在时段核对完后计算建议分，保留人工核定的分值',
  pending_result: '到「活动收尾」把待认定的人员结果认定完',
  open_segment: '到「考勤整理」核对未签退人员，按实际离开时间补签退',
  allocation_required: '到活动收尾页核对需要手工处理的时段',
  policy_mixed: '把同一队员的出勤时段重新认定为同一版本的时长规则',
  overlap: '到「现场签到」处理重叠的签到签退',
  invalid: '重新认定这条出勤时段',
  source_not_ready: '先在「活动收尾」生成草稿并保持锁定考勤记录有效',
  stale: '回到「活动收尾」重新锁定考勤并重新生成草稿',
  scale_limit: '分批认定，或联系管理员调整上限',
};

export const TIME_SOURCE_RESULT: Dict = {
  valid: d('有效', 'ok'),
  early_departure_zero: d('提前离场（零时长）', 'warn'),
  voided: d('已作废', 'neutral'),
  open: d('未签退', 'warn'),
};

export const TIME_SOURCE_BLOCKER: Dict = {
  open_segment: d('未签退', 'warn'),
  allocation_required: d('待认定', 'warn'),
};

export const TIME_REVISION_KIND: Dict = {
  draft: d('草稿', 'neutral'),
  submitted: d('已送审', 'navy'),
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
  missing_legacy_result: d('原结算没有该人员的结果', 'neutral'),
  missing_bucket: d('分类记录不完整', 'danger'),
  legacy_unclassified: d('原结算结果未分类', 'neutral'),
  invalid_source: d('出勤时段来源无效', 'danger'),
  calculation_unknown: d('原结算没有计算值', 'neutral'),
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
  reversal: d('扣回', 'danger'),
  credit: d('补记', 'ok'),
};
