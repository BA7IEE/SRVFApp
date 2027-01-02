import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import type {
  AppActivityDetailDto,
  AppActivityDetailInvitationDto,
  AppActivityRegistrationCommandDto,
} from '@/api/generated/app/types';
import { isApiError } from '@/api/errors';
import { authBridge } from '@/api/auth-bridge';
import { allowsSelfRegistration, registrationStop, validInvitation } from './registration-access';
import { fmtDateTime } from '@/lib/format';
import { ActivityFacts } from './components/ActivityFacts';
import { activityListReturnPath } from './navigation';
import { useNow } from '@/lib/hooks';
import { asText } from '@/lib/nullable';
import { useOperationKey } from '@/lib/operation-key';
import { useMe } from '@/auth/session';
import InsurancesPage from '@/features/ledger/InsurancesPage';
import { Button, ButtonLink, Card, ErrorState, Section, Skeleton, TopBar } from '@/ui';
import {
  activityKeys,
  readRegistrationActivity,
  useAcceptInvitation,
  useActivityDetail,
  useMyActivity,
  useRegistrationInsurance,
  useSubmitRegistration,
} from './api';
import {
  PreferencePicker,
  buildPreferences,
  validatePreferences,
  type PreferenceValue,
} from './components/PreferencePicker';
import { RegistrationErrorBanner } from './components/RegistrationErrorBanner';
import {
  RegistrationField,
  buildAnswers,
  isFileAnswer,
  validateFields,
  type FieldValue,
  type FormValues,
} from './components/RegistrationForm';
import { QualificationNotice } from './components/QualificationNotice';
import { describeRegistrationError, type RegistrationErrorInfo } from './components/registration-errors';
import { invitationSessions } from './invitation-scope';

function FormSkeleton() {
  return (
    <div className="space-y-4 px-4 pt-4" aria-hidden>
      <Skeleton className="h-24 rounded-card" />
      <Skeleton className="h-40 rounded-card" />
      <Skeleton className="h-56 rounded-card" />
    </div>
  );
}

/** 受邀报名时按邀请范围预选：场次 / 岗位确定就直接选中，之后仍可调整。 */
function initialPreferences(invitation: AppActivityDetailInvitationDto | undefined): PreferenceValue {
  if (!invitation?.sessionId) return {};
  return { [invitation.sessionId]: invitation.positionId ? [invitation.positionId] : [] };
}

function registrationSnapshot(activity: AppActivityDetailDto, invitation?: AppActivityDetailInvitationDto) {
  const scope = invitationSessions(activity.sessions, invitation).map((session) => [
    session.id, session.qualification.resultCode,
    session.positions.map((position) => [position.id, position.qualification.resultCode]),
  ]);
  return JSON.stringify([activity.formVersion, activity.registrationForm, invitation, scope]);
}

type ReviewReason = 'changed' | 'expired' | 'unavailable' | 'closed';

// 场次勾选框之后才是该场已展开的岗位。复用原校验定位，不按提示文字猜场次。
function preferenceControl(root: HTMLElement, sessions: AppActivityDetailDto['sessions'], values: PreferenceValue) {
  const controls = Array.from(root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  let index = 0;
  for (const session of sessions) {
    const toggle = controls[index++];
    const picked = values[session.id];
    if (!picked) continue;
    if (validatePreferences([session], values)) {
      if (session.qualification.resultCode === 'fail') return toggle;
      const options = controls.slice(index, index + session.positions.length);
      return options.find((option, i) => option.checked && session.positions[i].qualification.resultCode === 'fail')
        ?? options.find((option) => !option.disabled) ?? toggle;
    }
    index += session.positions.length;
  }
  return controls.find((control) => !control.disabled);
}

function revealControl(control: HTMLElement, message?: HTMLElement | null) {
  // 原生选择框视觉隐藏，滚动到实际可点击的标签。
  const target = control.closest('label') ?? control;
  if (message) {
    // 将提示、志愿规则、场次和首个可改的岗位一起放在顶栏下方。
    const header = control.closest('form')?.parentElement?.querySelector('header');
    const top = (header?.getBoundingClientRect().height ?? 0) + 12;
    const bottom = window.innerHeight - 12;
    const first = message.getBoundingClientRect().top;
    const last = target.getBoundingClientRect().bottom;
    if (last > first) {
      // 多个场次全部展开时可能超出一屏，至少让目标标签完整露出。
      window.scrollBy({ top: Math.max(first - top, last - bottom), behavior: 'instant' });
      return;
    }
  }
  target.scrollIntoView?.({ block: 'center', behavior: 'instant' });
}

function RegisterForm({
  activity,
  activityId,
  invitation,
  onOpenInsurance,
  onBackToActivity,
}: {
  activity: AppActivityDetailDto;
  activityId: string;
  invitation: AppActivityDetailInvitationDto | undefined;
  onOpenInsurance: () => void;
  onBackToActivity: () => void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const insurance = useRegistrationInsurance(activityId, activity.requiresInsurance);
  const submit = useSubmitRegistration(activityId, { showErrorToast: false });
  const accept = useAcceptInvitation({ showErrorToast: false });
  const { key, rotate } = useOperationKey();

  const [values, setValues] = useState<FormValues>({});
  const [preferences, setPreferences] = useState<PreferenceValue>(() => initialPreferences(invitation));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [preferenceError, setPreferenceError] = useState<string | null>(null);
  const [failure, setFailure] = useState<RegistrationErrorInfo | null>(null);
  const attempted = useRef(false);
  const preferencesRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const sending = useRef(false);
  const focusIssue = useRef(false);

  const fields = useMemo(
    () => [...(activity.registrationForm?.fields ?? [])].sort((a, b) => a.sortOrder - b.sortOrder),
    [activity.registrationForm],
  );
  const sessions = useMemo(
    () => invitationSessions(activity.sessions, invitation),
    [activity.sessions, invitation],
  );
  const deadline = asText(activity.registrationDeadline);
  const pending = submit.isPending || accept.isPending;
  const [uploads, setUploads] = useState(0);
  const [checking, setChecking] = useState(false);
  const [review, setReview] = useState<ReviewReason | null>(null);
  const [notice, setNotice] = useState('');
  const noticeRef = useRef<HTMLDivElement>(null);
  const snapshot = registrationSnapshot(activity, invitation);
  const [previous, setPrevious] = useState({ snapshot, fields, version: activity.formVersion });
  const version = activity.registrationForm?.version === activity.formVersion ? activity.formVersion : null;
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const liveSnapshot = useRef(snapshot);
  useLayoutEffect(() => { liveSnapshot.current = snapshot; }, [snapshot]);
  useEffect(() => {
    if (!notice || !noticeRef.current) return;
    noticeRef.current.focus({ preventScroll: true });
    noticeRef.current.scrollIntoView?.({ block: 'center' });
  }, [notice]);

  // 等行内提示排版后再找第一个可改项。再次提交同一错误也要重新定位。
  useLayoutEffect(() => {
    if (!focusIssue.current) return;
    focusIssue.current = false;
    const group = preferencesRef.current;
    const control = preferenceError && group
      ? preferenceControl(group, sessions, preferences) ?? group
      : formRef.current?.querySelector<HTMLElement>('[data-registration-error] input:enabled, [data-registration-error] textarea:enabled');
    if (!control) return;
    control.focus({ preventScroll: true });
    revealControl(control, preferenceError ? group?.querySelector<HTMLElement>('#registration-preference-error') : null);
  }, [errors, preferenceError, sessions, preferences]);

  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    const viewport = window.visualViewport;
    // 部分手机只缩小可视区域，页面布局高度不变。给最后一题留够可滚动空间。
    const align = () => {
      const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
      form.style.paddingBottom = Math.max(0, window.innerHeight - bottom) + 'px';
      const input = document.activeElement;
      if (!(input instanceof HTMLElement) || !form.contains(input) ||
        !input.matches('textarea, input:not(.sr-only)')) return;
      const rect = input.getBoundingClientRect();
      if (!rect.height) return;
      const top = (viewport?.offsetTop ?? 0) + 64;
      if (rect.top < top || rect.bottom > bottom - 48) {
        window.scrollBy({ top: (rect.top + rect.bottom - top - bottom) / 2, behavior: 'instant' });
      }
    };
    window.addEventListener('resize', align);
    viewport?.addEventListener('resize', align);
    form.addEventListener('focusin', align);
    return () => {
      window.removeEventListener('resize', align);
      viewport?.removeEventListener('resize', align);
      form.removeEventListener('focusin', align);
    };
  }, []);

  // 包括切回应用后的后台刷新。新题目首次显示时就不能带出旧文件、承诺或失效岗位。
  if (snapshot !== previous.snapshot) {
    setPrevious({ snapshot, fields, version: activity.formVersion });
    setValues(Object.fromEntries(fields.flatMap((field) => {
      const old = previous.fields.find((item) => item.fieldCode === field.fieldCode);
      if (!old || field.typeCode === 'file' || field.typeCode === 'confirmation') return [];
      const unchanged = JSON.stringify({ ...old, sortOrder: 0 }) === JSON.stringify({ ...field, sortOrder: 0 });
      return unchanged ? [[field.fieldCode, values[field.fieldCode]]] : [];
    })));
    setPreferences(Object.fromEntries(sessions.flatMap((session) => {
      const selected = preferences[session.id];
      if (!selected || session.qualification.resultCode === 'fail') return [];
      return [[session.id, selected.filter((id) => session.positions.some((position) =>
        position.id === id && position.qualification.resultCode !== 'fail'))]];
    })));
    setErrors({});
    setPreferenceError(null);
    setFailure(null);
    setUploads(0);
    setChecking(false);
    if (review !== 'changed' || previous.version !== activity.formVersion) {
      setReview(null);
      setNotice(fields.some((field) => field.typeCode === 'file')
        ? '报名要求已更新。请重新选择文件，核对其他答案后再提交。'
        : '报名要求已更新。请核对场次和答案后再提交。');
    }
    rotate();
  }

  function invalidate(reason: Exclude<ReviewReason, 'closed'>) {
    setReview(reason);
    setNotice(reason === 'changed' ? '报名表已更新，请先核对最新要求。'
      : reason === 'expired' ? '附件已失效，请核对后重新选择文件。'
      : '暂时无法核实报名条件，请联网后重新核对。');
    setValues((current) => Object.fromEntries(Object.entries(current).filter(([, value]) => !isFileAnswer(value))));
    setFailure(null);
  }

  async function recheck() {
    setChecking(true);
    const current = () => active.current && liveSnapshot.current === snapshot;
    try {
      const latest = await readRegistrationActivity(activityId);
      if (!current()) return false;
      if (!latest) {
        invalidate('unavailable');
        return false;
      }
      const invited = latest.myInvitations.find((item) => item.invitationId === invitation?.invitationId);
      const now = Date.now();
      const valid = !registrationStop(latest, now) && latest.qualification.resultCode !== 'fail' &&
        (invitation ? validInvitation(latest, invited, now) : allowsSelfRegistration(latest));
      const same = registrationSnapshot(latest, invited) === snapshot;
      const queryKey = activityKeys.detail(activityId);
      await queryClient.cancelQueries({ queryKey, exact: true });
      if (!current()) return false;
      queryClient.setQueryData(queryKey, latest);
      if (!valid || !same) return false;
      if (review === 'changed' || (latest.registrationForm && version == null)) {
        setNotice('暂时读不到新版报名表，请稍后再核对。');
        return false;
      }
      if (review) {
        setReview(null);
        setNotice('已核对报名条件，请重新选择文件，检查无误后再提交。');
      }
      return true;
    } catch (error) {
      if (current() && isApiError(error) && [401, 403, 404].includes(error.status)) {
        // 当前身份已不能读这份表，卸载输入并按现有详情查询重新验权。
        await queryClient.resetQueries({ queryKey: activityKeys.detail(activityId), exact: true });
      } else if (current()) {
        setReview(review ?? 'unavailable');
        setNotice('暂时无法核实报名条件，请联网后重新核对。');
      }
      return false;
    } finally {
      if (current()) setChecking(false);
    }
  }

  // 表单一改就是新意图：提交过之后每次修改都换操作键；不改内容直接重试沿用同一个键。
  const touch = () => {
    if (attempted.current) rotate();
  };

  const setValue = (fieldCode: string, value: FieldValue) => {
    touch();
    setValues((previous) => ({ ...previous, [fieldCode]: value }));
    setErrors((previous) => {
      if (!previous[fieldCode]) return previous;
      const next = { ...previous };
      delete next[fieldCode];
      return next;
    });
  };

  const changePreferences = (next: PreferenceValue) => {
    touch();
    setPreferences(next);
    setPreferenceError(null);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending.current || pending || uploads || checking || review) return;
    if (!navigator.onLine) {
      setNotice('当前未联网，报名尚未提交。请联网后再次提交。');
      return;
    }
    const now = Date.now();
    if (registrationStop(activity, now) || (invitation && !validInvitation(activity, invitation, now))) {
      invalidate('unavailable');
      return;
    }
    if (activity.registrationForm && version == null) {
      invalidate('changed');
      return;
    }
    if (Object.values(values).some((value) => isFileAnswer(value) && !(Date.parse(value.expiresAt) > now))) {
      invalidate('expired');
      return;
    }
    setNotice('');
    attempted.current = true;
    const nextErrors = validateFields(fields, values, event.currentTarget);
    const preferenceIssue = activity.sessions.length > 0 ? validatePreferences(sessions, preferences) : null;
    setErrors(nextErrors);
    setPreferenceError(preferenceIssue);
    if (preferenceIssue || Object.keys(nextErrors).length > 0) {
      focusIssue.current = true;
      return;
    }
    // 先按页面顺序定位，再让浏览器拦住其余原生约束，避免后面的越界项抢先获焦。
    if (!event.currentTarget.reportValidity()) return;
    setFailure(null);
    const body: AppActivityRegistrationCommandDto = {
      operationKey: key,
      formVersion: activity.formVersion ?? null,
      answers: buildAnswers(fields, values),
      preferences: buildPreferences(sessions, preferences),
    };
    const onSuccess = (receipt: { registrationId: string }) =>
      navigate(`/my/registrations/${receipt.registrationId}`, { replace: true });
    const onError = (error: unknown) => {
      sending.current = false;
      if (isApiError(error) && error.code === 20120) {
        // 旧入口已被拒绝，不能将原文件或提交意图切换到另一份邀请。
        setFailure(null);
        setReview('closed');
        setNotice('这次报名未被受理。请返回活动详情，核对报名方式和邀请。');
        return;
      }
      const info = describeRegistrationError(error);
      if (info.rotate) rotate();
      if (info.reload || info.section === 'files') {
        invalidate(info.reload ? 'changed' : 'expired');
        return;
      }
      setFailure(
        info.section === 'preferences' && activity.sessions.length === 0
          ? { ...info, section: 'page' }
          : info,
      );
    };
    sending.current = true;
    if (invitation) accept.mutate({ invitationId: invitation.invitationId, body }, { onSuccess, onError });
    else submit.mutate(body, { onSuccess, onError });
  };

  return (
    <form ref={formRef} noValidate onSubmit={handleSubmit} className="space-y-4 pt-4">
      {notice && (
        <Section>
          <div ref={noticeRef} tabIndex={-1} role="status" className="rounded-control bg-warn-tint px-3 py-3 text-sm text-warn-ink">
            <p>{notice}</p>
            {review === 'closed' ? (
              <Button type="button" variant="secondary" className="mt-2" onClick={onBackToActivity}>
                返回活动详情
              </Button>
            ) : review && (
              <Button type="button" variant="secondary" className="mt-2" loading={checking}
                disabled={uploads > 0} onClick={() => void recheck()}>
                重新核对报名表
              </Button>
            )}
          </div>
        </Section>
      )}
      {(preferenceError || Object.keys(errors).length > 0) && (
        <RegistrationErrorBanner info={{
          section: 'form',
          message: '还有必填项没有完成',
          next: '已标出需要补充的地方。',
        }} />
      )}
      {failure?.section === 'page' && (
        <Section>
          <RegistrationErrorBanner info={failure} />
        </Section>
      )}

      <Section>
        <Card>
          <h2 className="mb-2 text-md font-semibold text-ink wrap-anywhere">{activity.title}</h2>
          <ActivityFacts startAt={activity.startAt} endAt={activity.endAt} location={activity.location} />
          {activity.location && activity.locationSupplement && (
            <p className="mt-1 break-words text-sm text-ink-2">具体集合点 {activity.locationSupplement}</p>
          )}
          {deadline && <p className="mt-2 border-t border-hairline pt-2 text-sm text-ink-2">报名截止 {fmtDateTime(deadline)}</p>}
          {asText(activity.registrationNotes) && (
            <p className="mt-3 border-t border-hairline pt-3 text-sm leading-relaxed whitespace-pre-line text-ink-2">
              {asText(activity.registrationNotes)}
            </p>
          )}
        </Card>
        <QualificationNotice qualification={activity.qualification} compact className="mt-2.5" />
      </Section>

      {activity.sessions.length > 0 && (
        <Section
          title="场次与岗位"
          hint={invitation?.sessionId ? '请在邀请范围内选择。' : '选择你要参加的场次和岗位。'}
        >
          <div ref={preferencesRef} tabIndex={-1} className="scroll-mt-16 [&_label]:min-h-[44px] [&_label]:py-1">
            {preferenceError && (
              <p id="registration-preference-error" className="mb-2 rounded-control bg-danger-tint px-3 py-2 text-sm text-danger-ink wrap-anywhere">
                {preferenceError}
              </p>
            )}
            <fieldset
              aria-describedby={preferenceError ? 'registration-preference-error' : undefined}
              className="min-w-0"
              disabled={!!review || checking || pending}
            >
              <PreferencePicker
                sessions={sessions}
                value={preferences}
                onChange={changePreferences}
              />
            </fieldset>
          </div>
          {failure?.section === 'preferences' && (
            <RegistrationErrorBanner info={failure} className="mt-2.5" />
          )}
        </Section>
      )}

      {fields.length > 0 && (
        <Section title="报名信息">
          <div className="scroll-mt-16">
            <Card>
              <fieldset key={snapshot} className="min-w-0 space-y-5" disabled={!!review || pending || checking}>
                {fields.map((field) => (
                  <RegistrationField
                    key={field.fieldCode}
                    field={field}
                    guard={{
                      version: version ?? null,
                      recheck,
                      invalidate,
                      onBusy: (busy) => setUploads((count) => count + (busy ? 1 : -1)),
                    }}
                    value={values[field.fieldCode]}
                    error={errors[field.fieldCode]}
                    onChange={(value) => setValue(field.fieldCode, value)}
                    activityId={activityId}
                  />
                ))}
              </fieldset>
            </Card>
          </div>
          {(failure?.section === 'form' || failure?.section === 'files') && (
            <RegistrationErrorBanner info={failure} className="mt-2.5" />
          )}
        </Section>
      )}

      {activity.requiresInsurance && insurance.data && (
        <Section title="保险">
          <div
            className={`flex gap-2 rounded-control px-3 py-2.5 text-sm ${
              insurance.data.eligible ? 'bg-ok-tint text-ok-ink' : 'bg-warn-tint text-warn-ink'
            }`}
          >
            {insurance.data.eligible ? (
              <ShieldCheck aria-hidden size={16} className="mt-0.5 shrink-0" />
            ) : (
              <ShieldAlert aria-hidden size={16} className="mt-0.5 shrink-0" />
            )}
            <div className="min-w-0">
              <p className="font-medium">
                {insurance.data.eligible ? '你的保险已覆盖活动日期' : '需要覆盖活动日期的有效保险'}
              </p>
              {!insurance.data.eligible && (
                <>
                  <p className="mt-1">当前保险不符合本次活动要求，请核对保障日期和审核状态。</p>
                  <Button
                    type="button"
                    onClick={onOpenInsurance}
                    variant="ghost"
                    size="sm"
                    className="mt-1 -ml-3"
                  >
                    去我的保险
                  </Button>
                </>
              )}
            </div>
          </div>
          {failure?.section === 'insurance' && <RegistrationErrorBanner info={failure} className="mt-2.5" />}
        </Section>
      )}

      <div className="px-4">
        <Button type="submit" variant="primary" block loading={pending} disabled={!!review || checking || uploads > 0}>
          {invitation ? '接受邀请并提交报名' : '提交报名'}
        </Button>
        <p className="mt-2 text-center text-sm text-ink-2">
          提交后可在「我的报名」查看结果。
        </p>
      </div>
    </form>
  );
}

export default function RegisterPage() {
  const { activityId = '' } = useParams();
  const [params] = useSearchParams();
  const invitationId = params.get('invitation');
  const me = useMe();
  return (
    <RegisterActivity
      key={JSON.stringify([activityId, invitationId, me?.userId, me?.memberId, authBridge.getIdentityVersion()])}
      activityId={activityId}
      invitationId={invitationId}
    />
  );
}

function RegisterActivity({ activityId, invitationId }: { activityId: string; invitationId: string | null }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const activityListReturnTo = activityListReturnPath(useLocation().state);
  const backToActivity = () => navigate(`/activities/${activityId}`, {
    replace: true,
    state: { activityListReturnTo },
  });
  const [insuranceOpen, setInsuranceOpen] = useState(false);
  const closeInsurance = () => {
    setInsuranceOpen(false);
    // 审核可能在另一个账号完成，返回时重新读取本场资格。
    void queryClient.invalidateQueries({ queryKey: activityKeys.insurance(activityId), exact: true });
  };
  useEffect(() => {
    if (!insuranceOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [insuranceOpen]);
  const now = useNow();
  const detail = useActivityDetail(activityId);
  const mine = useMyActivity(activityId);
  const activity = detail.data;

  if (detail.isPending || (detail.isFetching && !detail.isFetchedAfterMount)) {
    return (
      <div>
        <TopBar title="报名" back={backToActivity} />
        <FormSkeleton />
      </div>
    );
  }

  if (detail.isError || !activity) {
    return (
      <div>
        <TopBar title="报名" back={backToActivity} />
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} className="pt-16" />
      </div>
    );
  }

  const myStatus = mine.data?.myRegistrationStatusCode;
  const invitation = activity.myInvitations.find((item) => item.invitationId === invitationId);
  const invitationExpired = invitationId !== null && !validInvitation(activity, invitation, now.getTime());
  const stop = registrationStop(activity, now.getTime());
  const blocked = invitation?.status === 'accepted'
    ? { title: '邀请已接受', description: '可查看你在这场活动的报名状态。' }
    : invitationExpired
      ? { title: '邀请已失效', description: '这次邀请已过期或已被处理，如需参加请联系活动负责人。' }
      : !invitationId && myStatus === 'pass'
        ? { title: '你已报名通过', description: '不需要重复报名。' }
        : activity.qualification.resultCode === 'fail'
          ? { title: '不符合报名资格', description: null }
          : stop || (!invitation && !allowsSelfRegistration(activity))
            ? { title: '当前不能报名', description: stop ?? '你暂时不能自助报名，请核对报名条件或查看邀请。' }
            : null;

  if (blocked) {
    return (
      <div>
        <TopBar title="报名" back={backToActivity} />
        <div className="px-4 pt-16 text-center">
          {blocked.description === null ? (
            <QualificationNotice qualification={activity.qualification} className="text-left" />
          ) : (
            <>
              <p className="text-md font-medium text-ink">{blocked.title}</p>
              <p className="mt-1 text-sm text-ink-2">{blocked.description}</p>
            </>
          )}
          <div className="mx-auto mt-5 flex max-w-[320px] flex-col gap-2">
            {mine.data && (
              <ButtonLink to={`/my/registrations/${mine.data.myRegistrationId}`} variant="primary">
                查看报名
              </ButtonLink>
            )}
            <ButtonLink to={`/activities/${activityId}`} variant="secondary">
              返回活动详情
            </ButtonLink>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <TopBar title={invitation ? '接受邀请' : '报名'} back={backToActivity} />
      <RegisterForm
        key={invitation?.invitationId ?? 'self'}
        activity={activity}
        activityId={activityId}
        invitation={invitation}
        onOpenInsurance={() => setInsuranceOpen(true)}
        onBackToActivity={backToActivity}
      />
      {insuranceOpen &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="我的保险"
            className="fixed inset-0 z-40 overflow-y-auto bg-surface"
          >
            <div className="mx-auto max-w-[560px] pb-8">
              <InsurancesPage onClose={closeInsurance} />
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
