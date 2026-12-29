import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import type {
  AppActivityDetailDto,
  AppActivityDetailInvitationDto,
  AppActivityRegistrationCommandDto,
} from '@/api/generated/app/types';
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

function RegisterForm({
  activity,
  activityId,
  invitation,
  onOpenInsurance,
}: {
  activity: AppActivityDetailDto;
  activityId: string;
  invitation: AppActivityDetailInvitationDto | undefined;
  onOpenInsurance: () => void;
}) {
  const navigate = useNavigate();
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
  const formRef = useRef<HTMLDivElement>(null);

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

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    attempted.current = true;
    const nextErrors = validateFields(fields, values);
    const preferenceIssue = activity.sessions.length > 0 ? validatePreferences(sessions, preferences) : null;
    setErrors(nextErrors);
    setPreferenceError(preferenceIssue);
    if (preferenceIssue || Object.keys(nextErrors).length > 0) {
      const target = preferenceIssue ? preferencesRef.current : formRef.current;
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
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
      const info = describeRegistrationError(error);
      if (info.rotate) rotate();
      if (info.section === 'files') {
        // 附件会话已失效：清掉已上传的文件，让队员重新上传。
        setValues((previous) =>
          Object.fromEntries(Object.entries(previous).filter(([, value]) => !isFileAnswer(value))),
        );
      }
      setFailure(
        info.section === 'preferences' && activity.sessions.length === 0
          ? { ...info, section: 'page' }
          : info,
      );
    };
    if (invitation) accept.mutate({ invitationId: invitation.invitationId, body }, { onSuccess, onError });
    else submit.mutate(body, { onSuccess, onError });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4 pt-4">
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
          <div ref={preferencesRef} className="scroll-mt-16">
            <PreferencePicker
              sessions={sessions}
              value={preferences}
              onChange={changePreferences}
              error={preferenceError}
            />
          </div>
          {failure?.section === 'preferences' && (
            <RegistrationErrorBanner info={failure} className="mt-2.5" />
          )}
        </Section>
      )}

      {fields.length > 0 && (
        <Section title="报名信息">
          <div ref={formRef} className="scroll-mt-16">
            <Card className="space-y-5">
              {fields.map((field) => (
                <RegistrationField
                  key={field.fieldCode}
                  field={field}
                  value={values[field.fieldCode]}
                  error={errors[field.fieldCode]}
                  onChange={(value) => setValue(field.fieldCode, value)}
                  activityId={activityId}
                />
              ))}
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
        <Button type="submit" variant="primary" size="lg" block loading={pending}>
          {invitation ? '接受邀请并提交报名' : '提交报名'}
        </Button>
        <p className="mt-2.5 text-center text-xs text-ink-2">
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
      key={JSON.stringify([activityId, invitationId, me?.userId ?? null])}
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

  if (detail.isPending) {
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

  const deadline = asText(activity.registrationDeadline);
  const myStatus = mine.data?.myRegistrationStatusCode;
  const invitation = activity.myInvitations.find((item) => item.invitationId === invitationId);
  const invitationExpired =
    !!invitationId &&
    (!invitation || invitation.status !== 'pending' || Date.parse(invitation.expiresAt) <= now.getTime());
  const closedReason =
    deadline && Date.parse(deadline) <= now.getTime()
      ? '报名已截止。'
      : '你暂时不能自助报名，请核对报名条件或查看邀请。';

  const blocked = invitation?.status === 'accepted'
    ? { title: '邀请已接受', description: '可查看你在这场活动的报名状态。' }
    : invitationExpired
      ? { title: '邀请已失效', description: '这次邀请已过期或已被处理，如需参加请联系活动负责人。' }
      : !invitationId && myStatus === 'pass'
        ? { title: '你已报名通过', description: '不需要重复报名。' }
        : activity.qualification.resultCode === 'fail'
          ? { title: '不符合报名资格', description: null }
        : !invitationId && !activity.publicRegistrationOpen
          ? { title: '当前不能报名', description: closedReason }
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
