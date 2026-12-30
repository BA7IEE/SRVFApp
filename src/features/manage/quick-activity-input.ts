import { authBridge } from '@/api/auth-bridge';
import type { AppActivityMetricSelectionInputDto, AppManagedActivityProjectionDto } from '@/api/generated/app/types';
import { getSettings } from '@/api/settings';
import { readScanGeneration } from '@/auth/scan-generation';
import { useSession } from '@/auth/session';
import { validPoint } from '@/lib/activity-defaults';
import { activityVisibility } from '@/lib/activity-visibility';
import { ALLOCATION_MODE, GENDER_REQUIREMENT, MEMBER_GRADE, REGISTRATION_MODE } from '@/lib/labels';
import { clearQuickDraftKey, quickDraftStorageKey, readQuickDraftKey } from './quick-draft-recovery';
import type { FormState } from './CreateActivityPage';
import type { useManagementScope } from './managed-access';

// 每个标签页只暂存一份未提交的普通表单。绝不拿它更新一份已有的服务器草稿。
const slot = 'srvfapp:quick-activity-input:v1';
const createdSlot = 'srvfapp:quick-activity-created:v1';
const lifetime = 24 * 60 * 60 * 1000;
export type CreationScope = ReturnType<typeof useManagementScope>;

export function currentCreator(scope: CreationScope) {
  const { status, me, capabilities } = useSession.getState();
  return (
    status === 'authenticated' &&
    scope.version === authBridge.getIdentityVersion() &&
    !!scope.userId &&
    scope.userId === me?.userId &&
    !!scope.memberId &&
    scope.memberId === me?.memberId &&
    !!capabilities?.activities.canInitiateActivity
  );
}

export async function inputOwner(scope: CreationScope) {
  const { source, baseUrl, sessionMode } = getSettings();
  // 只用登录代次（非凭据）。无法区分两次登录时，仍可填写，但不恢复之前的内容。
  const generation = await readScanGeneration().catch(() => null);
  if (
    source === 'real' &&
    (!generation || !/^(active|token):[\w-]+$/u.test(generation) || generation === 'token:unavailable')
  )
    return null;
  return JSON.stringify([source, baseUrl, sessionMode, scope.userId, scope.memberId, generation]);
}

export function clearQuickInput() {
  try {
    sessionStorage.removeItem(slot);
  } catch {
    // 浏览器可能禁用了网页存储。
  }
}

// 预选不是已保存的成果要求。只在本页内存中带回一次，离开本次登录或草稿有更新就失效。
let suggestion: {
  id: string;
  version: number;
  stamp: string;
  selection: AppActivityMetricSelectionInputDto;
} | undefined;

export function createdStamp(activity: AppManagedActivityProjectionDto) {
  const { id, organizationId, updatedAt, workflowRevision } = activity;
  if (!id || !organizationId || !Number.isFinite(Date.parse(updatedAt)) || !Number.isSafeInteger(workflowRevision))
    return undefined;
  return JSON.stringify([id, organizationId, updatedAt, workflowRevision]);
}

export function readMetricSuggestion(id: string, stamp?: string) {
  if (suggestion?.id !== id) return;
  if (!stamp || suggestion.stamp !== stamp || suggestion.version !== authBridge.getIdentityVersion()) {
    suggestion = undefined;
    return;
  }
  return suggestion.selection;
}

// 只记当前标签页最近一次经服务器确认的普通建稿，不存正文、操作号或附件。
// 该标记只用于提供首场便捷入口，实际读写还须逐次核对本人的草稿和服务端状态。
export function markCreatedDraft(
  id: string,
  owner: string | null,
  stamp?: string,
  selection?: AppActivityMetricSelectionInputDto,
) {
  suggestion = undefined;
  try {
    if (!owner) sessionStorage.removeItem(createdSlot);
    else {
      sessionStorage.setItem(createdSlot, JSON.stringify({ id, owner, time: Date.now() }));
      if (stamp && selection)
        suggestion = { id, stamp, selection, version: authBridge.getIdentityVersion() };
    }
  } catch {
    /* 无法确认来源时保留原设置入口。 */
  }
}

// 只记录通过“按整场安排”明确保存并拿到回执的场次号，供首发确认时识别来源。
// 不能据此推断场次仍然存在、安排相同或仍有发布权限。
export function rememberWholeSession(id: string, sessionId: string) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(createdSlot) || 'null');
    if (saved?.id === id) sessionStorage.setItem(createdSlot, JSON.stringify({ ...saved, sessionId }));
  } catch {
    /* 无法核实来源时，逐项展示。 */
  }
}

export function wholeSessionId(id: string): string | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(createdSlot) || 'null');
    if (saved?.id === id && typeof saved.sessionId === 'string') return saved.sessionId;
  } catch {
    /* 无法核实来源时，逐项展示。 */
  }
}

export function forgetCreatedDraft(id?: string) {
  if (!id || suggestion?.id === id) suggestion = undefined;
  try {
    if (id && JSON.parse(sessionStorage.getItem(createdSlot) || 'null')?.id !== id) return;
    sessionStorage.removeItem(createdSlot);
  } catch {
    /* 浏览器可能禁用了存储。 */
  }
}

export async function isNewQuickDraft(id: string, scope: CreationScope) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(createdSlot) || 'null');
    if (!saved || saved.id !== id) return false;
    const age = Date.now() - saved.time;
    if (!Number.isFinite(saved.time) || age < 0 || age >= lifetime) {
      forgetCreatedDraft(id);
      return false;
    }
    return !!saved.owner && saved.owner === (await inputOwner(scope)) && currentCreator(scope);
  } catch {
    return false;
  }
}

export function revokeCreation(scope: Pick<CreationScope, 'userId' | 'memberId'>) {
  clearQuickInput();
  forgetCreatedDraft();
  if (!scope.userId || !scope.memberId) return;
  const key = quickDraftStorageKey(scope.userId, scope.memberId);
  const operation = readQuickDraftKey(key);
  if (operation) clearQuickDraftKey(key, operation);
}

// 离开表单以后在“我的”退出、改绑或失去资格，也必须使原输入失效。
useSession.subscribe((next, previous) => {
  if (previous.status !== 'authenticated') return;
  const sameAccount = next.status === 'authenticated' && next.me?.userId === previous.me?.userId;
  if (
    sameAccount &&
    (next.me?.memberId !== previous.me?.memberId ||
      next.capabilities?.activities.canInitiateActivity === false)
  ) {
    revokeCreation({ userId: previous.me?.userId, memberId: String(previous.me?.memberId ?? '') });
    return;
  }
  if (
    next.status !== 'authenticated' ||
    !next.capabilities?.activities.canInitiateActivity ||
    next.me?.userId !== previous.me?.userId ||
    next.me?.memberId !== previous.me?.memberId
  ) {
    clearQuickInput();
    forgetCreatedDraft();
  }
});

const keys = [
  'title',
  'organizationId',
  'activityTypeCode',
  'startAt',
  'endAt',
  'endEdited',
  'isOnline',
  'location',
  'coordinates',
  'locationSupplement',
  'description',
  'content',
  'registrationNotes',
  'capacity',
  'registrationDeadline',
  'registrationModeCode',
  'visibilityCode',
  'allocationModeCode',
  'gradeCodes',
  'genderRequirementCode',
  'requiresInsurance',
  'defaultLocationRequired',
  'defaultRadiusMeters',
  'metricChoice',
  'metricSetId',
] as const;
type Input = Pick<FormState, (typeof keys)[number]>;

function select(form: Input): Input {
  const result = Object.fromEntries(keys.map((key) => [key, form[key]])) as Input;
  // 参与方式可能包含会议口令。文件、附件编号等也不属于可以恢复的本机输入。
  if (form.isOnline) result.location = '';
  if (form.coordinates) {
    const { longitude, latitude } = form.coordinates;
    result.coordinates = { longitude, latitude };
  }
  return result;
}

function valid(input: Input) {
  if (
    !input ||
    !input.organizationId ||
    !keys.every((key) => {
      switch (key) {
        case 'endEdited':
        case 'isOnline':
        case 'requiresInsurance':
        case 'defaultLocationRequired':
          return typeof input[key] === 'boolean';
        case 'coordinates':
          return input.coordinates === null || (!input.isOnline && validPoint(input.coordinates));
        case 'gradeCodes':
          return (
            Array.isArray(input.gradeCodes) &&
            input.gradeCodes.every((code) => typeof code === 'string' && Object.hasOwn(MEMBER_GRADE, code))
          );
        case 'startAt':
        case 'endAt':
        case 'registrationDeadline':
          return (
            typeof input[key] === 'string' &&
            (!input[key] ||
              (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/u.test(input[key]) &&
                Number.isFinite(Date.parse(input[key]))))
          );
        default:
          return typeof input[key] === 'string';
      }
    })
  )
    return false;
  return (
    Object.hasOwn(activityVisibility, input.visibilityCode) &&
    Object.hasOwn(REGISTRATION_MODE, input.registrationModeCode) &&
    Object.hasOwn(ALLOCATION_MODE, input.allocationModeCode) &&
    (!input.genderRequirementCode || Object.hasOwn(GENDER_REQUIREMENT, input.genderRequirementCode)) &&
    ['', 'required', 'not_required'].includes(input.metricChoice)
  );
}

export function readQuickInput(owner: string | null, organizations: readonly { organizationId: string }[]) {
  try {
    const raw = sessionStorage.getItem(slot);
    if (!raw) return null;
    const item = JSON.parse(raw);
    const age = Date.now() - item?.updated;
    if (
      owner &&
      item?.owner === owner &&
      Number.isFinite(item.updated) &&
      age >= 0 &&
      age < lifetime &&
      valid(item.input) &&
      organizations.some((org) => org.organizationId === item.input.organizationId)
    ) {
      return select(item.input);
    }
  } catch {
    // 不能读取或已损坏时，保持空表单。
  }
  clearQuickInput();
  return null;
}

export function saveQuickInput(owner: string | null, form: Input) {
  if (!owner) return false;
  try {
    const value = JSON.stringify({ owner, updated: Date.now(), input: select(form) });
    sessionStorage.setItem(slot, value);
    if (sessionStorage.getItem(slot) === value) return true;
  } catch {
    // 不应在配额不足后把更早的内容当作最新输入。
  }
  clearQuickInput();
  return false;
}
