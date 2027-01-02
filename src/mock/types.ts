/**
 * 演示数据库（Mock DB）的记录形状。
 *
 * 这些是「服务端内部记录」，不是接口 DTO。handler 负责把记录投影成
 * `src/api/generated/app/types.ts` 里的 DTO —— 字段真相以后者为准。
 *
 * 约定：
 * - 所有时间字段都是 ISO 字符串（UTC）。
 * - 软删用 `deletedAt`。
 * - 金额/时长在记录里用 number；DTO 要求字符串时由 handler 转换。
 */

import type { AppManagedActivityClosureDto, AppSavedActivityPlaceDto } from '@/api/generated/app/types';

export type ActivityStatus = 'draft' | 'published' | 'cancelled' | 'completed' | 'terminated' | 'archived';
export type RegistrationStatus = 'pending' | 'pass' | 'reject' | 'cancelled' | 'waitlisted';
export type AllocationMode = 'first_come' | 'qualification_rank' | 'lottery';
export type RegistrationMode = 'open_apply' | 'invitation_only' | 'admin_only' | 'paused';
export type TimeCategory = 'volunteer_service' | 'training' | 'organization' | 'non_creditable';
export type SettlementResultCode =
  | 'present'
  | 'leave'
  | 'absent'
  | 'cancelled'
  | 'not_selected'
  | 'waitlist_expired'
  | 'review_expired'
  | 'invitation_expired'
  | 'exempt'
  | 'early_departure_zero';
export type PunchEventType = 'check_in' | 'check_out' | 'early_departure_close' | 'void' | 'replace';

export interface MockUser {
  id: string;
  username: string;
  /** 演示口令（真实后端只存哈希）。 */
  password: string;
  role: 'SUPER_ADMIN' | 'ADMIN' | 'USER';
  status: 'ACTIVE' | 'DISABLED';
  nickname: string | null;
  phone: string | null;
  phoneVerifiedAt: string | null;
  email: string | null;
  avatarUrl: string | null;
  memberId: string | null;
  wechatOpenid: string | null;
  wecomUserId: string | null;
  wecomBoundAt: string | null;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface MockMember {
  id: string;
  memberNo: string;
  realName: string;
  nickname: string | null;
  hasMemberProfile?: boolean;
  gender: 'male' | 'female' | null;
  gradeCode: string | null;
  status: 'ACTIVE' | 'INACTIVE';
  organizationIds: string[];
  /** 部门发起模式 B 下有发布权的组织；演示数据默认空。 */
  publishOrganizationIds?: string[];
  primaryOrganizationId: string;
  birthDate: string | null;
  joinedAt: string;
}

export interface MockOrganization {
  id: string;
  name: string;
  pathLabel: string;
  nodeTypeCode: string;
  parentId: string | null;
  /** null / 'A' 继承全队默认；'B' 还要求操作人对目标组织有发布权。 */
  activityInitiationMode?: 'A' | 'B' | null;
}

export interface MockPublishReview {
  // 与提交快照一起冻结。老记录缺失时不能拿活动现名补齐。
  submittedTitle?: string;
  // 模拟服务保存提交当时的绑定。此字段仅用于内部核验，不加入接口返回。
  submittedByMemberId?: string;
  submittedByUserId?: string;
  requestId: string;
  requestType: 'initial' | 'change';
  requestVersion: number;
  status: 'pending' | 'approved' | 'returned' | 'withdrawn' | 'cancelled';
  reviewNote: string | null;
  submittedAt: string;
  reviewedAt: string | null;
  directPublish: boolean;
}

export type ClosureStatus = AppManagedActivityClosureDto['status'];

type MockPlaceVisibility = 'public' | 'accepted' | 'staff' | 'command';

export interface MockActivity {
  placeVisibility?: MockPlaceVisibility;
  id: string;
  code: string;
  title: string;
  description: string | null;
  activityTypeCode: string;
  allocationModeCode: AllocationMode;
  organizationId: string;
  statusCode: ActivityStatus;
  terminatedAt?: string;
  archivedFromStatusCode: ActivityStatus | null;
  startAt: string;
  endAt: string;
  location: string;
  capacity: number | null;
  genderRequirementCode: string | null;
  registrationDeadline: string | null;
  registrationNotes: string | null;
  isPublicRegistration: boolean;
  registrationModeCode: RegistrationMode | null;
  visibilityCode: 'internal' | 'department' | 'invitation' | null;
  requiresInsurance: boolean;
  defaultLocationRequired: boolean | null;
  defaultCheckInRadiusMeters: number | null;
  archiveWaitingDays: number;
  coverImageUrl: string | null;
  content?: { format: 'markdown'; body: string } | null;
  isOnline?: boolean;
  locationSupplement?: string | null;
  locationLongitude?: number | null;
  locationLatitude?: number | null;
  galleryImageUrls: string[];
  initiatorMemberId: string | null;
  ownerMemberId: string | null;
  workflowRevision: number;
  origin: 'legacy' | 'quick' | 'professional' | 'emergency';
  templateVersionId: string | null;
  publishReview: MockPublishReview | null;
  previousPublishReviews?: MockPublishReview[];
  closureStatus: ClosureStatus;
  nextAction: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface MockSession {
  terminationCheckOutDeadline?: string | null;
  placeVisibility?: MockPlaceVisibility;
  id: string;
  activityId: string;
  code: string;
  name: string;
  startAt: string;
  endAt: string;
  locationText: string;
  locationSupplement?: string | null;
  longitude?: number | null;
  latitude?: number | null;
  meetingPoint: string | null;
  executionPoint: string | null;
  evacuationPoint: string | null;
  capacity: number | null;
  checkInOpenAt: string;
  checkInCloseAt: string;
  checkOutOpenAt: string;
  checkOutCloseAt: string;
  preparationStartAt: string | null;
  locationRequired: boolean;
  radiusMeters: number | null;
  locationPolicySourceCode: 'system' | 'template' | 'activity' | 'session' | 'position';
  accuracyWarningMeters: number;
  lateGraceMinutes: number;
  earlyLeaveThresholdMinutes: number;
  statusCode: string;
  workflowRevision: number;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface MockPosition {
  id: string;
  activityId: string;
  /** null = 活动级岗位；否则属于某场次。 */
  sessionId: string | null;
  code: string;
  name: string;
  attendanceRoleCode: string;
  capacity: number | null;
  startAt: string | null;
  endAt: string | null;
  genderRequirementCode: string | null;
  locationRequired: boolean | null;
  radiusMeters: number | null;
  leaderMemberId: string | null;
  description: string | null;
  equipmentNotes: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export type FormFieldType =
  'short_text' | 'long_text' | 'number' | 'date' | 'single_choice' | 'multi_choice' | 'file' | 'confirmation';

export interface MockFormField {
  fieldCode: string;
  typeCode: FormFieldType;
  label: string;
  helpText: string | null;
  required: boolean;
  visibilityCode: 'self_and_registration_staff' | 'self_and_owner' | 'self_only';
  exportable: boolean;
  sortOrder: number;
  minValue: string | null;
  maxValue: string | null;
  minLength: number | null;
  maxLength: number | null;
  maxSelections: number | null;
  options: { value: string; label: string }[] | null;
  governance?: {
    purposeCode:
      | 'transport_logistics'
      | 'accommodation_logistics'
      | 'dietary_accommodation'
      | 'equipment_clothing'
      | 'activity_specific_note'
      | 'file_confirmation';
    dataClassCode: 'ordinary' | 'sensitive';
    retentionPolicyCode: 'activity_lifecycle';
    maskingPolicyCode: 'none';
    prefillSourceCode: string | null;
  };
}

export interface MockRegistrationForm {
  version: number;
  fields: MockFormField[];
}

export interface MockQualificationRule {
  ruleTypeCode: 'grade' | 'gender' | 'organization' | 'certificate' | 'training' | 'age' | 'insurance';
  enforcementCode: 'block' | 'warn';
  operator: 'in' | 'in_subtree' | 'has_any' | 'between' | 'covers_activity';
  codes?: string[];
  organizationIds?: string[];
  standardIds?: string[];
  minYears?: number | null;
  maxYears?: number | null;
  warnScore: number | null;
  message: string | null;
  sortOrder: number;
}

export interface MockQualificationRuleSet {
  scope: { sessionId: string | null; positionId: string | null };
  version: number;
  rules: MockQualificationRule[];
}

export interface MockRegistration {
  id: string;
  activityId: string;
  memberId: string;
  statusCode: RegistrationStatus;
  waitlistPosition: number | null;
  registeredAt: string;
  reviewedAt: string | null;
  reviewNote: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  extras: Record<string, unknown> | null;
  /** canonical 报名：冻结表单答案与场次岗位志愿。 */
  formVersion: number | null;
  answers: { fieldCode: string; value?: unknown; uploadSessionId?: string }[];
  preferences: { sessionId: string; positionIds: string[] }[];
  /** 逐场审核：已拒绝的场次；已通过以 active participation 为准。 */
  sessionReview?: Record<string, 'rejected'>;
  /** 实际占用：审批通过后落位（活动级岗位或场次岗位）。 */
  sessionId: string | null;
  positionId: string | null;
  sourceCode: 'self' | 'onsite' | 'invitation' | 'allocation';
  revision: number;
  revisionId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

/** 参与身份：一次「某人参加某场次」的事实，结算与时长账本都挂在它上面。 */
export interface MockParticipation {
  requiresAttendanceTimes?: boolean;
  id: string;
  activityId: string;
  sessionId: string;
  memberId: string;
  registrationId: string;
  positionId: string | null;
  attendanceRoleCode: string;
  statusCode: 'active' | 'cancelled';
  revision: number;
  createdAt: string;
}

export interface MockPunchEvent {
  manualAttendance?: 'paper'|'short';
  id: string;
  activityId: string;
  sessionId: string;
  participationIdentityId: string;
  memberId: string;
  eventTypeCode: PunchEventType;
  occurredAt: string;
  eventKey: string;
  sourceCode: 'self' | 'staff' | 'proxy' | 'bulk' | 'offline';
  longitude: number | null;
  latitude: number | null;
  accuracy: number | null;
  distanceMeters: number | null;
  geoVerified: boolean;
  lowAccuracy: boolean;
  reason: string | null;
  /** void / replace 指向被更正的原始事件。 */
  targetEventId: string | null;
}

export interface MockInvitation {
  invitationId: string;
  activityId: string;
  memberId: string;
  sessionId: string | null;
  positionId: string | null;
  scope: 'activity' | 'session' | 'position';
  status: 'pending' | 'accepted' | 'declined' | 'revoked' | 'expired';
  expiresAt: string;
  respondedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface MockVisitor {
  visitorId: string;
  activityId: string;
  sessionId: string;
  name: string;
  organization: string | null;
  invitedByMemberId: string | null;
  note: string | null;
  createdAt: string;
}

export interface MockCollaborator {
  id: string;
  activityId: string;
  memberId: string;
  responsibilityType: 'owner' | 'collaborator';
  canManageRegistrations: boolean;
  canManageAttendance: boolean;
  status: 'active' | 'ended' | 'revoked';
  startedAt: string;
  endedAt: string | null;
  assignedByUserId: string;
  endedByUserId: string | null;
  source: string;
  reason: string | null;
}

export interface MockAllocationCandidate {
  participationIdentityId: string;
  registrationId: string;
  acceptedAt: string;
  qualificationScore: string | null;
  qualificationResultCode: 'pass' | 'warn' | 'fail';
  lotteryOrder: number | null;
  resultCode: 'allocated' | 'waitlisted' | 'not_selected' | null;
  waitlistRank: number | null;
  waitlistPositionId: string | null;
}

export interface MockAllocationBatch {
  batchId: string;
  activityId: string;
  sessionId: string;
  positionId: string | null;
  modeCode: 'qualification_rank' | 'lottery';
  statusCode: 'preparing' | 'committed' | 'voided';
  algorithmVersionCode: string;
  randomSeedReveal: string | null;
  committedAt: string | null;
  voidReason: string | null;
  voidedAt: string | null;
  candidates: MockAllocationCandidate[];
  createdAt: string;
}

export interface MockQrCredential {
  credentialId: string;
  activityId: string;
  sessionId: string;
  actionCode: 'check_in' | 'check_out';
  credentialVersion: number;
  statusCode: 'active' | 'revoked' | 'expired';
  validFrom: string;
  validUntil: string;
  issuedAt: string;
  revokedAt: string | null;
  /** 仅演示数据持有：真实后端只通过受保护 SVG 输出，不回 JSON token。 */
  token: string;
}

export interface MockUploadSession {
  id: string;
  activityId: string;
  memberId: string;
  token: string;
  expiresAt: string;
  formVersion: number;
  consumed: boolean;
  files: { attachmentId: string; originalName: string; mime: string; size: number; createdAt: string }[];
}

export interface MockFeedback {
  activityId: string;
  memberId: string;
  rating: number;
  comment: string | null;
  createdAt: string;
  updatedAt: string;
  eligibilityCorrected: boolean;
}

// ───────────────────────── 结算（活动结算 / 贡献） ─────────────────────────

export interface MockSeal {
  id: string;
  sealRevision: number;
  statusCode: 'current' | 'superseded';
  evidenceRevision: number;
  populationRevision: number;
  workflowRevision: number;
  manualReviewPendingCount: number;
  sealedAt: string;
  allWindowsClosedAt: string;
  openSegmentCount: number;
  populationCountDistinct: number;
  populationCountBySession: Record<string, number>;
  contentHash: string;
  supersededSealCount: number;
}

export interface MockSettlementVersion {
  id: string;
  version: number;
  statusCode: 'draft' | 'submitted' | 'returned' | 'posted' | 'superseded';
  evidenceSealId: string;
  submittedAt: string | null;
  contentHash: string;
  evidenceRevision: number;
  populationRevision: number;
  workflowRevision: number;
  personCount: number;
  sessionParticipationCount: number;
  serviceSegmentCount: number;
  resultRowCount: number;
  priorVersionId: string | null;
  returnFromStage: string | null;
  returnReason: string | null;
  postingBatchId: string | null;
  createdAt: string;
  /** 提交人（审核分离用：提交人不可自审）。可选：既有构造不必补齐。 */
  submittedByUserId?: string | null;
  /** 一审人（终审不可与一审同人）。可选：既有构造不必补齐。 */
  firstReviewedByUserId?: string | null;
  /** 终审人。可选：既有构造不必补齐。 */
  finalReviewedByUserId?: string | null;
}

export interface MockSettlementItem {
  identityId: string;
  sessionId: string;
  memberId: string;
  decisionCode: 'pending' | 'determined';
  resultCode: SettlementResultCode | null;
  recognizedServiceHours: number | null;
  recognizedContributionPoints: number | null;
  calculatedServiceHours: number | null;
  calculatedContributionPoints: number | null;
  adjustmentReason: string | null;
  lateFlag: boolean;
  earlyLeaveFlag: boolean;
}

export interface MockClosure {
  id: string;
  revision: number;
  statusCode: string;
  settlementVersionId: string;
  postingBatchId: string;
  closedAt: string;
  archiveWaitingUntil: string;
}

export interface MockSettlementState {
  run: {
    id: string;
    statusCode: string;
    currentDraftVersion: number | null;
    currentSubmittedVersion: number | null;
    currentPostedVersion: number | null;
    currentClosureRevision: number | null;
  };
  seals: MockSeal[];
  versions: MockSettlementVersion[];
  /** versionId → 该版本的逐人结果快照。 */
  items: Record<string, MockSettlementItem[]>;
  closure: MockClosure | null;
  /** 生成草稿时固化的缺口（gapCode → count）。 */
  gaps: { gapCode: string; count: number }[];
}

// ───────────────────────── 分类时长结算 ─────────────────────────

export interface MockTimeAllocationSlice {
  categoryCode: TimeCategory;
  startAt: string;
  endAt: string;
  intervalKindCode: 'service_segment';
}

export interface MockTimeAllocation {
  allocationRevisionId: string;
  activityId: string;
  sourceSegmentId: string;
  sourceSegmentRevision: number;
  revision: number;
  recognitionModeCode: 'automatic' | 'manual';
  allocationHash: string;
  participationIdentityId: string;
  manualReason: string | null;
  evidenceAttachmentIds: string[];
  slices: MockTimeAllocationSlice[];
  policyVersionId: string;
  definitionHash: string;
  evaluatorVersion: number;
  createdAt: string;
}

export interface MockTimeRevision {
  timeRevisionId: string;
  activityId: string;
  settlementRunId: string;
  settlementVersionId: string;
  settlementVersion: number;
  revision: number;
  kindCode: 'draft' | 'submitted';
  sourceDraftTimeRevisionId: string | null;
  evidenceSealId: string;
  evidenceRevision: number;
  populationRevision: number;
  workflowRevision: number;
  bucketContentHash: string;
  contentHash: string;
  bucketCount: number;
  sourceCount: number;
  postingBatchId: string | null;
  manifestId: string | null;
  createdAt: string;
}

export interface MockTimeBucket {
  bucketId: string;
  timeRevisionId: string;
  participationIdentityId: string;
  categoryCode: TimeCategory;
  calculatedSeconds: number | null;
  recognizedSeconds: number;
  rawCalculatedMilliseconds: string | null;
  rawRecognizedMilliseconds: string;
  timePolicyVersionId: string | null;
  definitionHash: string | null;
  evaluatorVersion: number | null;
  quantumSeconds: number | null;
  hasAdjustment: boolean;
  emptyReasonCode: 'no_valid_segment' | null;
}

export interface MockBucketSource {
  sourceId: string;
  bucketId: string;
  timeRevisionId: string;
  allocationRevisionId: string;
  sourceSegmentId: string;
  sourceSegmentRevision: number;
  rawCalculatedMilliseconds: string | null;
  rawRecognizedMilliseconds: string;
}

export interface MockTimeLedgerEntry {
  id: string;
  bucketId: string;
  participationIdentityId: string;
  categoryCode: TimeCategory;
  recognizedSeconds: number;
}

export interface MockTimeCorrectionEntry {
  id: string;
  rootEntryId: string;
  reversesCorrectionEntryId: string | null;
  participationIdentityId: string;
  categoryCode: TimeCategory;
  entryTypeCode: 'reversal' | 'credit';
  secondsDelta: number;
}

export interface MockTimeCorrectionReport {
  manifestId: string;
  postingBatchId: string;
  settlementVersionId: string;
  baseSettlementVersionId: string;
  rootManifestId: string;
  predecessorManifestId: string | null;
  contentHash: string;
  /** In-memory posting history for the member ledger and its accumulated proofs. */
  entries: MockTimeCorrectionEntry[];
  /** Exact rows in the current manifest, including unchanged root entries. */
  manifestEntries?: MockTimeCorrectionEntry[];
  createdAt: string;
}

export interface MockTimeShadowItem {
  participationIdentityId: string;
  status: 'matched' | 'different' | 'not_comparable';
  reasons: string[];
  legacyCalculatedSeconds: number | null;
  legacyRecognizedSeconds: number | null;
  calculatedDifferenceSeconds: number | null;
  recognizedDifferenceSeconds: number | null;
  categories: {
    bucketId: string;
    categoryCode: TimeCategory;
    calculatedSeconds: number | null;
    recognizedSeconds: number;
    manuallyAdjusted: boolean;
  }[];
}

export interface MockTimeSettlementState {
  run: {
    settlementRunId: string;
    statusCode: string;
    currentDraftVersion: number | null;
    currentSubmittedVersion: number | null;
  };
  revisions: MockTimeRevision[];
  /** timeRevisionId → 桶 */
  buckets: Record<string, MockTimeBucket[]>;
  /** timeRevisionId → 桶来源 */
  bucketSources: Record<string, MockBucketSource[]>;
  /** 当前有效的认定（按 sourceSegmentId）。 */
  allocations: MockTimeAllocation[];
  /** timeRevisionId → 正式时长账本分录（仅 submitted）。 */
  ledger: Record<string, MockTimeLedgerEntry[]>;
  /** settlementVersionId → 更正账本。 */
  correctionLedgers: Record<string, MockTimeCorrectionReport>;
  /** timeRevisionId → 新旧影子对账。 */
  shadow: Record<string, MockTimeShadowItem[]>;
}

// ───────────────────────── 事实更正 ─────────────────────────

export interface MockTimeCorrection {
  requestId: string;
  activityId: string;
  requestVersion: number;
  baseSettlementVersionId: string;
  /** 申请时的关账修订号（基础漂移判定用；无生效关账为 0）。可选：既有构造不必补齐。 */
  baseClosureRevision?: number;
  statusCode: 'pending' | 'approved' | 'returned' | 'rejected' | 'voided' | 'applying' | 'applied';
  requestTypeCode: 'result' | 'service' | 'time' | 'points' | 'person_identity' | 'other';
  participationIdentityId: string | null;
  requestedChangeJson: Record<string, unknown>;
  reason: string;
  attachmentIds: string[];
  submittedByUserId: string;
  submittedByMemberId: string | null;
  submittedAt: string;
  reviewedByUserId: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  evidenceStatusCode: 'not_frozen' | 'frozen';
  resubmittedFromRequestId: string | null;
  resubmittedSuccessorRequestId: string | null;
  /** 审批通过后的准备与提交。 */
  application: {
    applicationId: string;
    postingBatchId: string;
    settlementVersionId: string;
    requestHash: string;
    preparedByUserId: string;
    preparedAt: string;
    committedAt: string | null;
  } | null;
  job: {
    jobId: string;
    createdAt?: string;
    stage: 'queued' | 'executing' | 'verifying' | 'failed' | 'applied';
    applied: boolean;
    attempt: number;
    retryAllowed: boolean;
  } | null;
}

// ───────────────────────── 成果与指标 ─────────────────────────

export interface MockOutcomeValue {
  valueRevisionId: string;
  metricDefinitionId: string;
  value: number | string | boolean;
  sourceCode: 'manual' | 'system' | 'import' | 'ai_suggested_confirmed';
  evidenceAttachmentIds: string[];
  /** 确认时引用的来源值（草稿值或候选值）id。 */
  sourceValueId?: string | null;
  /** 系统值在更正草稿里所针对的修订号。 */
  preparedAgainstRevision?: number | null;
}

export interface MockOutcomeRevision {
  outcomeRevisionId: string;
  activityId: string;
  revision: number;
  metricSetVersionId: string;
  metricSetDefinitionHash: string;
  statusCode: 'draft' | 'confirmed' | 'superseded';
  kind: 'initial' | 'correction';
  priorRevisionId: string | null;
  createdAt: string;
  confirmedAt: string | null;
  values: MockOutcomeValue[];
  /** 更正草稿所针对的已确认修订。 */
  baseConfirmedRevisionId?: string | null;
}

export interface MockMetricCandidate {
  candidateId: string;
  activityId: string;
  revision: number;
  /** 计算时的最新成果修订号；成果链前进后该候选即过期（后端 expectedOutcomeRevision）。 */
  expectedOutcomeRevision: number;
  /** 计算时采用的参与来源条数（后端 sourceCount，读取时不再重算）。 */
  sourceCount: number;
  metricSetVersionId: string;
  metricSetDefinitionHash: string;
  createdAt: string;
  freshness: 'fresh' | 'stale' | 'unavailable';
  reproducible: boolean;
  /** 计算时的参与来源摘要；与当前来源一致为 fresh。 */
  sourceDigest?: string;
  values: {
    metricDefinitionId: string;
    definitionHash: string;
    value: number | string;
    valueHash: string;
    ruleCode: 'actual_participant_count_v1' | 'actual_participation_hours_v1';
    evaluatorVersion: 1;
    unitCode: 'count' | 'hours';
    scale: number;
  }[];
}

export interface MockOutcomeState {
  metricRequirementCode: 'unconfigured' | 'not_required' | 'required';
  metricSelectionRevision: number;
  metricSetVersionId: string | null;
  metricSetName: string | null;
  selectable: boolean;
  revisions: MockOutcomeRevision[];
  confirmedRevisionId: string | null;
  candidates: MockMetricCandidate[];
}

export interface MockPolicySelectionItem {
  scope: {
    layerCode: 'activity' | 'session' | 'position';
    sessionId: string | null;
    positionId: string | null;
  };
  selection: {
    mode: 'inherit' | 'explicit';
    pointer: { policyId: string; versionId: string; definitionHash: string };
  };
}

export interface MockPolicySelectionState {
  time: {
    selectionRevisionId: string | null;
    revision: number;
    selectionHash: string | null;
    createdAt: string | null;
    items: MockPolicySelectionItem[];
  } | null;
  contribution: {
    selectionRevisionId: string | null;
    revision: number;
    selectionHash: string | null;
    createdAt: string | null;
    items: MockPolicySelectionItem[];
  } | null;
}

// ───────────────────────── 现场作业 / 批任务 ─────────────────────────

export interface MockOfflinePackage {
  id: string;
  activityId: string;
  sessionId: string;
  deviceId: string;
  packageVersion: number;
  statusCode: 'active' | 'review_required' | 'revoked' | 'expired';
  validFrom: string;
  validUntil: string;
  uploadUntil: string;
  sequenceStart: number;
  nextExpectedSequence: number;
  ruleSnapshotHash: string;
  workflowRevision: number;
  participantSnapshotHash: string;
  packageToken: string;
}

export interface MockOfflineReviewItem {
  id: string;
  packageId: string;
  activityId: string;
  sessionId: string;
  sequence: number;
  eventKey: string;
  statusCode: 'pending' | 'approved' | 'rejected';
  anomalyCode:
    | 'operator_authorization_revoked'
    | 'package_revoked'
    | 'package_expired'
    | 'device_mismatch'
    | 'sequence_gap'
    | 'sequence_duplicate'
    | 'future_time'
    | 'time_out_of_window'
    | 'hash_chain_invalid'
    | 'signature_invalid'
    | 'participant_snapshot_mismatch';
  approvalPolicyCode: 'approvable' | 'reject_only';
  participationIdentityId: string | null;
  actionCode: 'check_in' | 'check_out' | null;
  deviceTime: string | null;
  stagedAt: string;
  reviewedAt: string | null;
  reviewReason: string | null;
  formalPunchEventId: string | null;
}

export interface MockImportPreview {
  jobId: string;
  activityId: string;
  sessionId: string;
  statusCode: string;
  total: number;
  succeeded: number;
  failed: number;
  skipped: number;
  fileDigest: string;
  parserVersion: string;
  previewHash: string;
  executed: boolean;
  items: { line: number; statusCode: string; lastErrorCode: string | null; safeMessage: string | null }[];
}

export interface MockOnsiteState {
  offlinePackages: MockOfflinePackage[];
  reviewItems: MockOfflineReviewItem[];
  importPreviews: MockImportPreview[];
}

export type BatchJobType =
  | 'settlement_prepare'
  | 'bulk_proxy'
  | 'import_preview'
  | 'import_execute'
  | 'export'
  | 'notification_expand'
  | 'reconciliation';

export interface MockBatchJob {
  jobId: string;
  jobTypeCode: BatchJobType;
  activityId: string;
  createdByMemberId: string;
  statusCode: 'pending' | 'processing' | 'succeeded' | 'partial_failed' | 'failed' | 'cancelled' | 'dead';
  total: number;
  succeeded: number;
  failed: number;
  skipped: number;
  leaseStateText: string;
  retryStateText: string;
  /** 自动重试次数（0 = 尚未重试）。 */
  attempts?: number;
  /** 执行占用到期时间；null = 无占用。 */
  leaseExpiresAt?: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  items: {
    itemId: string;
    itemKey: string;
    statusCode: string;
    attempts: number;
    lastErrorCode: string | null;
    safeMessage: string | null;
  }[];
}

// ───────────────────────── 会员侧内容 ─────────────────────────

export interface MockNotification {
  id: string;
  title: string;
  body: string;
  notificationTypeCode: string;
  visibilityCode: 'member' | 'formal_member' | 'department' | 'management';
  /** department 档的可见部门；缺省视为空（谁也看不到）。 */
  visibleOrganizationIds?: string[];
  pinned: boolean;
  publishedAt: string;
  createdAt: string;
  /** 定向通知：只有本人可见；null 为按可见级广播。 */
  targetMemberId: string | null;
}

export interface MockContent {
  id: string;
  title: string;
  summary: string | null;
  body: string;
  contentTypeCode: string;
  visibilityCode: 'public' | 'member' | 'formal_member' | 'department' | 'management';
  /** department 档的可见部门；缺省视为空（谁也看不到）。 */
  visibleOrganizationIds?: string[];
  tags: string[];
  coverImageUrl: string | null;
  attachments: {
    id: string;
    kind: string;
    mime: string;
    originalName: string;
    size: number;
    url: string | null;
  }[];
  pinned: boolean;
  viewCount: number;
  publishedAt: string;
  createdAt: string;
}

export interface MockCertificate {
  id: string;
  memberId: string;
  standardId: string;
  standardName: string;
  certCategoryCode: string;
  certLevelCode: string | null;
  issuingOrg: string;
  certNumber: string | null;
  issuedAt: string;
  expiredAt: string | null;
  certStatusCode: 'pending' | 'verified' | 'expired' | 'rejected';
  isInternal: boolean;
  verifyNote: string | null;
  verifiedAt: string | null;
  createdAt: string;
}

export interface MockInsurance {
  id: string;
  memberId: string;
  insurerName: string;
  policyNumber: string;
  coverageStart: string | null;
  coverageEnd: string;
  createdAt: string;
  reviewStatusCode: string;
  version: number;
  reviewedAt: string | null;
  deletedAt: string | null;
}

export interface MockTeamJoinGate {
  code: string;
  professional: boolean;
  marked: boolean;
  passed: boolean | null;
  satisfied: boolean;
  completionDate: string | null;
  extendedUntil: string | null;
}

export interface MockTeamJoinApplication {
  id: string;
  memberId: string;
  cycleId: string;
  cycleName: string;
  cycleYear: number;
  statusCode: string;
  targetOrganizationIds: string[];
  openOrganizationIds: string[];
  maxTargetOrgs: number;
  selectedOrganizationId: string | null;
  gates: MockTeamJoinGate[];
  generalGatesSatisfied: boolean;
  contributionPoints: string;
  contributionSatisfied: boolean;
  evaluationNote: string | null;
  eliminationStage: string | null;
  createdAt: string;
}

/** 我的参与账本分录（已生效）。 */
export interface MockLedgerEntry {
  entryKey: string;
  memberId: string;
  activityId: string;
  sessionId: string;
  participationIdentityId: string;
  ledgerDate: string;
  entryTypeCode: string;
  serviceHoursDelta: number;
  recognizedPointsDelta: number;
  creditedPointsDelta: number;
  cappedOutPointsDelta: number;
}

/** 我的正式参与时长证明分项。 */
export interface MockTimeProofItem {
  memberId: string;
  ledgerDate: string;
  activityId: string;
  rootManifestId: string | null;
  participationIdentityId: string;
  sourceCategoryCode: 'legacy_recognized_service' | TimeCategory;
  sourceEntryId: string;
  latestCorrectionManifestId: string | null;
  sourceMode: 'legacy_ledger' | 'classified_time_ledger';
  recognizedSeconds: number;
}

export interface MockMetricDefinition {
  schemaVersion: 1;
  code: string;
  version: number;
  name: string;
  configuration:
    | { kindCode: 'non_negative_integer'; unit: string; minimum: number; maximum: number }
    | { kindCode: 'non_negative_decimal'; unit: string; scale: number; minimum: string; maximum: string }
    | { kindCode: 'boolean'; unit: null }
    | { kindCode: 'single_choice'; unit: null; options: { code: string; label: string }[] };
}

export interface MockMetricSetItem {
  key: string;
  sortOrder: number;
  required: boolean;
  metricDefinitionId: string;
  definitionHash: string;
  definition: MockMetricDefinition;
}

/** 指标定义与系统计算规则的绑定（候选计算按它取规则）。 */
export interface MockMetricBinding {
  bindingId: string;
  metricDefinitionId: string;
  definitionHash: string;
  ruleCode: 'actual_participant_count_v1' | 'actual_participation_hours_v1';
  evaluatorVersion: 1;
  unitCode: 'count' | 'hours';
  scale: number;
  bindingHash: string;
}

export interface MockCatalog {
  timePolicies: {
    policyId: string;
    versionId: string;
    definitionHash: string;
    policyCode: string;
    policyName: string;
    effectiveFrom: string;
    effectiveUntil: string | null;
  }[];
  contributionPolicies: {
    policyId: string;
    versionId: string;
    definitionHash: string;
    evaluatorVersion: number;
    policyCode: string;
    policyName: string;
    effectiveFrom: string;
    effectiveUntil: string | null;
  }[];
  metricSets: {
    id: string;
    code: string;
    version: number;
    schemaVersion: 1;
    definitionHash: string;
    name: string;
  }[];
  templateVersions: {
    visibilityCode: NonNullable<MockActivity['visibilityCode']>;
    capacity?: number | null;
    sessionLocationText?: string;
    id: string;
    code: string;
    name: string;
    version: number;
    schemaVersion: 1 | 2 | 3 | 4 | 5;
    definitionHash: string;
    statusCode: 'active';
    activityTypeCode: string;
    family: { id: string; code: string; name: string; categoryCode: string };
    effectiveFrom: string;
    effectiveTo: string | null;
    createdAt: string;
    updatedAt: string;
  }[];
  /** metricSetVersionId → 指标集条目（含指标定义）。 */
  metricDefinitions: Record<string, MockMetricSetItem[]>;
  /** 系统指标规则绑定（bindingId → 规则）。 */
  metricBindings: MockMetricBinding[];
}

/** 演示用的鉴权副状态：refresh family、step-up proof、绑定票据、找回密码验证码。 */
export interface MockAuthState {
  refreshTokens: Record<string, { userId: string; familyId: string; expiresAt: string; revoked: boolean }>;
  stepUpTokens: Record<string, { userId: string; action: string; expiresAt: string }>;
  bindingTickets: Record<string, { userId: string | null; expiresAt: string }>;
  resetCodes: Record<string, { code: string; expiresAt: string }>;
}

export interface MockDb {
  activityPlacePresets?: Record<string, AppSavedActivityPlaceDto[]>;
  version: number;
  seededAt: string;
  session: { userId: string | null; loginAt: string | null };
  counters: Record<string, number>;
  users: MockUser[];
  members: MockMember[];
  organizations: MockOrganization[];
  activities: MockActivity[];
  sessions: MockSession[];
  positions: MockPosition[];
  registrationForms: Record<string, MockRegistrationForm>;
  qualificationRules: Record<string, MockQualificationRuleSet[]>;
  // 只保留已移除范围的末次版本，防止删除重建后与旧编辑页同号。
  retiredQualificationVersions?: Record<string, number>;
  registrations: MockRegistration[];
  participations: MockParticipation[];
  punchEvents: MockPunchEvent[];
  invitations: MockInvitation[];
  visitors: MockVisitor[];
  collaborators: MockCollaborator[];
  allocationBatches: MockAllocationBatch[];
  qrCredentials: MockQrCredential[];
  uploadSessions: MockUploadSession[];
  feedback: MockFeedback[];
  settlement: Record<string, MockSettlementState>;
  timeSettlement: Record<string, MockTimeSettlementState>;
  timeCorrections: MockTimeCorrection[];
  outcomes: Record<string, MockOutcomeState>;
  policySelections: Record<string, MockPolicySelectionState>;
  onsite: Record<string, MockOnsiteState>;
  batchJobs: MockBatchJob[];
  notifications: MockNotification[];
  /** userId → 已读通知 id */
  notificationReads: Record<string, string[]>;
  /** memberId → 微信订阅模板 id → 剩余可发送次数（封顶 5）。 */
  wechatSubscriptionQuotas?: Record<string, Record<string, number>>;
  contents: MockContent[];
  certificates: MockCertificate[];
  insurances: MockInsurance[];
  teamJoin: MockTeamJoinApplication[];
  ledger: MockLedgerEntry[];
  timeProof: MockTimeProofItem[];
  catalog: MockCatalog;
  auth: MockAuthState;
  /** operationKey → 首次意图指纹与结果（幂等重放）。 */
  opKeys: Record<string, { fingerprint: string; result: unknown }>;
  /** 活动新建控制面（后端读部署配置）；缺省按 active / enabled 处理。 */
  controlPlane?: {
    mode: 'off' | 'shadow' | 'active';
    creationAvailability: 'unavailable' | 'pilot' | 'enabled';
  };
}
