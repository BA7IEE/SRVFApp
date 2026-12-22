import { errorMessage, isApiError, isResultUnknown } from '@/api/errors';
import { createOperationKey } from '@/lib/operation-key';
import { useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { MailPlus, UserPlus } from 'lucide-react';
import type {
  AppActivityInvitationDto,
  CreateAppManagedActivityVisitorDto,
  AppRegistrationMemberOptionDto,
  AppManagedActivitySessionDto,
  AppManagedActivitySessionPositionDto,
} from '@/api/generated/app/types';
import { fmtDateTimeShort, fromDateTimeLocal, shortId, toDateTimeLocal } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { asText, toNullable } from '@/lib/nullable';
import { useMe } from '@/auth/session';
import { authBridge } from '@/api/auth-bridge';
import type { Tone } from '@/lib/labels';
import { flattenPages } from '@/lib/query';
import {
  Button,
  EmptyState,
  ErrorState,
  Field,
  Input,
  List,
  LoadMore,
  Modal,
  Select,
  Sheet,
  SkeletonList,
  StatusBadge,
  Tabs,
  Textarea,
  TopBar,
} from '@/ui';
import {
  useCreateInvitation,
  type InvitationAttempt,
  useCreateVisitor,
  useInvitations,
  useManagedSessionPositions,
  useManagedSessions,
  useMemberOptions,
  useRevokeInvitation,
  useVisitors,
} from './api';

const INVITATION_STATUS: Record<string, { label: string; tone: Tone }> = {
  pending: { label: '待确认', tone: 'warn' },
  accepted: { label: '已接受', tone: 'ok' },
  declined: { label: '已谢绝', tone: 'neutral' },
  revoked: { label: '已撤回', tone: 'neutral' },
  expired: { label: '已过期', tone: 'neutral' },
};

const INVITATION_SCOPE: Record<string, string> = {
  activity: '整个活动',
  session: '指定场次',
  position: '指定岗位',
};

const DEFAULT_VALID_DAYS = 3;

function defaultExpiry(): string {
  const target = new Date(Date.now() + DEFAULT_VALID_DAYS * 24 * 3600_000);
  target.setMinutes(0, 0, 0);
  return toDateTimeLocal(target.toISOString());
}

function sessionName(sessions: AppManagedActivitySessionDto[], sessionId: unknown): string {
  const id = typeof sessionId === 'string' ? sessionId : '';
  return sessions.find((session) => session.sessionId === id)?.name ?? (id ? shortId(id) : '—');
}

function positionName(positions: AppManagedActivitySessionPositionDto[], positionId: unknown): string {
  const id = typeof positionId === 'string' ? positionId : '';
  return positions.find((position) => position.positionId === id)?.name ?? (id ? shortId(id) : '—');
}

/** 在协办人候选里找姓名；找不到返回 null（负责人已有职责，不会出现在候选名单里）。 */
function memberLabel(members: AppRegistrationMemberOptionDto[], memberId: unknown): string | null {
  const id = typeof memberId === 'string' ? memberId : '';
  return members.find((member) => member.id === id)?.label ?? null;
}

/** 邀请人姓名：候选里有就用姓名；是自己就写「你」；都不是就写「未知」，不把内部 ID 露给用户。 */
function inviterLabel(
  members: AppRegistrationMemberOptionDto[],
  memberId: unknown,
  myMemberId: string | null,
  pending: boolean,
): string {
  if (pending) return '…';
  return memberLabel(members, memberId) ?? (memberId === myMemberId ? '你' : '未知');
}

interface VisitorSheetProps {
  open: boolean;
  onClose: (result?: 'saved' | 'refresh') => void;
  activityId: string;
  sessions: AppManagedActivitySessionDto[];
  sessionsError: boolean;
  members: AppRegistrationMemberOptionDto[];
}

/** 登记外部访客：姓名、单位、场次、邀请人、备注。 */
function VisitorSheet({ open, onClose, activityId, sessions, sessionsError, members }: VisitorSheetProps) {
  const create = useCreateVisitor(activityId);
  // 只在打开时挂载（见 GuestsPage），所以初始值就是一次全新的表单。
  const [name, setName] = useState('');
  const [organization, setOrganization] = useState('');
  const [sessionId, setSessionId] = useState(sessions[0]?.sessionId ?? '');
  const [invitedByMemberId, setInvitedByMemberId] = useState('');
  const [note, setNote] = useState('');

  const sending = useRef(false);
  const [identity] = useState(() => authBridge.getIdentityVersion());
  const [pending, setPending] = useState<{
    kind: 'duplicate' | 'unknown';
    body: CreateAppManagedActivityVisitorDto;
  } | null>(null);
  const [verified, setVerified] = useState(false);
  const [failure, setFailure] = useState('');
  const duplicate = pending?.kind === 'duplicate';
  const uncertain = pending?.kind === 'unknown';
  const close = () => {
    if (!sending.current) onClose(pending ? 'refresh' : undefined);
  };
  const goBack = () => {
    if (sending.current) return;
    if (!duplicate) return close();
    setPending(null);
    setVerified(false);
  };
  const submit = async () => {
    if (sending.current || !name.trim() || !sessionId || (duplicate && !verified)) return;
    if (identity !== authBridge.getIdentityVersion()) return onClose();
    sending.current = true;
    setFailure('');
    // 重试复用整次提交，包含已核实的重名标记。明确返回修改才发起新登记。
    const body: CreateAppManagedActivityVisitorDto = pending
      ? duplicate ? { ...pending.body, confirmDuplicate: true } : pending.body
      : {
          operationKey: createOperationKey(),
          sessionId,
          name: name.trim(),
          organization: toNullable(organization.trim() || null),
          invitedByMemberId: toNullable(invitedByMemberId || null),
          note: toNullable(note.trim() || null),
        };
    try {
      await create.mutateAsync(body);
      if (identity === authBridge.getIdentityVersion()) onClose('saved');
    } catch (error) {
      if (identity !== authBridge.getIdentityVersion()) return;
      if (isApiError(error) && error.code === 21042) {
        setPending({ kind: 'duplicate', body });
        setVerified(false);
      } else if (isResultUnknown(error) || (isApiError(error) && (error.status >= 500 || error.status === 408))) {
        setPending({ kind: 'unknown', body });
      } else {
        setFailure(errorMessage(error));
        setPending(null);
      }
    } finally {
      sending.current = false;
    }
  };

  return (
    <Sheet
      open={open}
      onClose={close}
      title={duplicate ? '核对访客' : '登记访客'}
      description="访客只登记名单，不占报名名额，也不参与考勤。"
      footer={
        <div className="flex gap-2">
          <Button variant="secondary" block onClick={goBack} disabled={create.isPending}>
            {duplicate ? '返回修改' : uncertain ? '查看名单' : '返回'}
          </Button>
          <Button
            variant="primary"
            block
            onClick={() => void submit()}
            loading={create.isPending}
            disabled={!name.trim() || !sessionId || (duplicate && !verified)}
          >
            {uncertain ? '重试本次登记' : duplicate ? '继续登记' : '登记访客'}
          </Button>
        </div>
      }
    >
      {pending ? (
        <div className="space-y-3 text-base text-ink">
          <p role="alert" className="font-medium">
            {uncertain
              ? '暂时无法确认是否保存。请在网络恢复后重试本次登记，已保存的记录不会重复添加。'
              : organization.trim()
                ? '本场已有同名、同单位的访客。请核实是否为另一人。'
                : '本场已有同名且未填写单位的访客。请核实是否为另一人。'}
          </p>
          <p className="break-words">{pending.body.name} · {organization.trim() || '未填写单位'}</p>
          <p className="break-words text-sm text-ink-2">
            {sessions.find((session) => session.sessionId === sessionId)?.name || '已选场次'}
          </p>
          {duplicate && (
            <label className="flex min-h-12 items-center gap-2">
              <input
                type="checkbox"
                className="h-5 w-5"
                checked={verified}
                disabled={create.isPending}
                onChange={(event) => setVerified(event.target.checked)}
              />
              我已核实是另一人
            </label>
          )}
        </div>
      ) : (
        <fieldset disabled={create.isPending} className="min-w-0 space-y-4">
          {failure && <p role="alert" className="text-sm text-danger-ink">{failure}</p>}
          <Field label="访客姓名" htmlFor="visitor-name" required>
            <Input
              id="visitor-name"
              value={name}
              maxLength={40}
              placeholder="如：周启明"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field label="单位" htmlFor="visitor-organization" hint="可不填">
            <Input
              id="visitor-organization"
              value={organization}
              maxLength={80}
              placeholder="来访单位或团体"
              onChange={(event) => setOrganization(event.target.value)}
            />
          </Field>
          <Field
            label="场次"
            htmlFor="visitor-session"
            required
            error={sessionsError ? '暂时读不到场次，请返回重试' : undefined}
          >
            <Select
              id="visitor-session"
              value={sessionId}
              onChange={(event) => setSessionId(event.target.value)}
              disabled={sessions.length === 0}
            >
              <option value="">选择场次</option>
              {sessions.map((session) => (
                <option key={session.sessionId} value={session.sessionId}>
                  {session.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="邀请人" htmlFor="visitor-inviter" hint="可不填；只列出到场者或活动组织成员">
            <Select
              id="visitor-inviter"
              value={invitedByMemberId}
              onChange={(event) => setInvitedByMemberId(event.target.value)}
            >
              <option value="">不指定</option>
              {members.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="备注" htmlFor="visitor-note" hint="如：来访事由、是否需要访客证">
            <Textarea
              id="visitor-note"
              value={note}
              maxLength={200}
              rows={3}
              onChange={(event) => setNote(event.target.value)}
            />
          </Field>
        </fieldset>
      )}
    </Sheet>
  );
}

interface InvitationSheetProps {
  open: boolean;
  onClose: () => void;
  activityId: string;
  sessions: AppManagedActivitySessionDto[];
  sessionsError: boolean;
  members: AppRegistrationMemberOptionDto[];
  knownInvitationIds: readonly string[];
  unconfirmed: InvitationAttempt | null;
  onUnconfirmedChange: (attempt: InvitationAttempt | null) => void;
}

/** 发出定向邀请：成员、场次、岗位、有效期。 */
function InvitationSheet({
  open,
  onClose,
  activityId,
  sessions,
  sessionsError,
  members,
  knownInvitationIds,
  unconfirmed,
  onUnconfirmedChange,
}: InvitationSheetProps) {
  const create = useCreateInvitation(activityId);
  const [query, setQuery] = useState('');
  const [memberId, setMemberId] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [positionId, setPositionId] = useState('');
  const [expiresAt, setExpiresAt] = useState(defaultExpiry);
  const positions = useManagedSessionPositions(activityId, sessionId || undefined, open && !!sessionId);
  const now = useNow();

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return members;
    return members.filter((member) => member.label.toLowerCase().includes(keyword));
  }, [members, query]);

  const expiryIso = fromDateTimeLocal(expiresAt);
  const expiryInvalid = !expiryIso || Date.parse(expiryIso) <= now.getTime();

  const submit = async () => {
    if (create.isPending) return;
    const attempt = unconfirmed ?? {
      activityId,
      knownInvitationIds,
      identityVersion: authBridge.getIdentityVersion(),
      body: {
        memberId,
        sessionId: toNullable(sessionId || null),
        positionId: toNullable(sessionId && positionId ? positionId : null),
        expiresAt: expiryIso,
      },
    };
    try {
      const result = await create.mutateAsync({ attempt, checkOnly: unconfirmed !== null });
      if (attempt.identityVersion !== authBridge.getIdentityVersion()) return;
      if (result === 'unknown') {
        onUnconfirmedChange(attempt);
        return;
      }
      onUnconfirmedChange(null);
      onClose();
    } catch {
      // useAppMutation reports a definite rejection, or ignores a changed identity.
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="发出邀请"
      description={unconfirmed ? '暂时无法确认邀请结果。请先核对邀请列表。' : '受邀队员在有效期内确认后，按活动报名规则提交报名。'}
      footer={
        <div className="flex gap-2">
          <Button variant="secondary" block onClick={onClose} disabled={create.isPending}>
            返回
          </Button>
          <Button
            variant="primary"
            block
            onClick={() => void submit()}
            loading={create.isPending}
            disabled={!unconfirmed && (!memberId || expiryInvalid)}
          >
            {unconfirmed ? '核对邀请列表' : '发出邀请'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4" hidden={!!unconfirmed}>
        <Field
          label="受邀队员"
          htmlFor="invitation-member"
          required
          hint="只列出到场者或活动组织成员（最多 100 人）"
        >
          <div className="space-y-2">
            <Input
              id="invitation-member-query"
              aria-label="筛选队员"
              value={query}
              placeholder="输入姓名或编号筛选"
              onChange={(event) => setQuery(event.target.value)}
            />
            <Select
              id="invitation-member"
              value={memberId}
              onChange={(event) => setMemberId(event.target.value)}
            >
              <option value="">选择队员</option>
              {filtered.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.label}
                </option>
              ))}
            </Select>
          </div>
        </Field>
        <Field
          label="场次"
          htmlFor="invitation-session"
          hint="不选表示邀请整个活动"
          error={sessionsError ? '暂时读不到场次，请返回重试' : undefined}
        >
          <Select
            id="invitation-session"
            value={sessionId}
            disabled={sessions.length === 0}
            onChange={(event) => {
              setSessionId(event.target.value);
              setPositionId('');
            }}
          >
            <option value="">整个活动</option>
            {sessions.map((session) => (
              <option key={session.sessionId} value={session.sessionId}>
                {session.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="岗位"
          htmlFor="invitation-position"
          hint={sessionId ? '不选表示邀请该场次的所有岗位' : '先选场次才能指定岗位'}
        >
          <Select
            id="invitation-position"
            value={positionId}
            disabled={!sessionId || positions.isPending || positions.isError}
            onChange={(event) => setPositionId(event.target.value)}
          >
            <option value="">不指定岗位</option>
            {(positions.data ?? []).map((position) => (
              <option key={position.positionId} value={position.positionId}>
                {position.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="有效期至"
          htmlFor="invitation-expires"
          required
          error={expiryInvalid ? '有效期必须晚于当前时间' : undefined}
          hint="过期后邀请自动失效"
        >
          <Input
            id="invitation-expires"
            type="datetime-local"
            value={expiresAt}
            onChange={(event) => setExpiresAt(event.target.value)}
          />
        </Field>
      </div>
    </Sheet>
  );
}

interface InvitationRowProps {
  invitation: AppActivityInvitationDto;
  activityId: string;
  sessionList: AppManagedActivitySessionDto[];
  memberList: AppRegistrationMemberOptionDto[];
  onRevoke: () => void;
}

/** 一条邀请：成员、范围、有效期、状态；待确认的可以直接撤回。 */
function InvitationRow({ invitation, activityId, sessionList, memberList, onRevoke }: InvitationRowProps) {
  const sessionId = typeof invitation.sessionId === 'string' ? invitation.sessionId : undefined;
  const positions = useManagedSessionPositions(activityId, sessionId, invitation.scope === 'position');
  const status = INVITATION_STATUS[invitation.status] ?? {
    label: invitation.status,
    tone: 'neutral' as Tone,
  };
  const scope = INVITATION_SCOPE[invitation.scope] ?? invitation.scope;
  const target =
    invitation.scope === 'position'
      ? `${sessionName(sessionList, invitation.sessionId)} · ${positionName(positions.data ?? [], invitation.positionId)}`
      : invitation.scope === 'session'
        ? sessionName(sessionList, invitation.sessionId)
        : scope;
  return (
    <div className="px-4 py-3.5">
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 truncate text-base font-medium text-ink">
          {memberLabel(memberList, invitation.memberId) ?? '未知队员'}
        </p>
        <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
      </div>
      <div className="mt-0.5 flex items-center justify-between gap-3">
        <p className="min-w-0 truncate text-sm text-ink-2">
          {target} · 有效期至 {fmtDateTimeShort(invitation.expiresAt)}
        </p>
        {invitation.status === 'pending' && (
          <Button variant="danger" size="sm" className="shrink-0" onClick={onRevoke}>
            撤回
          </Button>
        )}
      </div>
    </div>
  );
}

export default function GuestsPage() {
  const { activityId = '' } = useParams();
  const [tab, setTab] = useState<'visitors' | 'invitations'>('visitors');
  const [visitorSheet, setVisitorSheet] = useState(false);
  const [savedFor, setSavedFor] = useState<string | null>(null);
  const openVisitorSheet = () => {
    setSavedFor(null);
    setVisitorSheet(true);
  };
  const [invitationSheet, setInvitationSheet] = useState(false);
  const [unconfirmedInvitation, setUnconfirmedInvitation] = useState<InvitationAttempt | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [revokeReason, setRevokeReason] = useState('');

  const visitors = useVisitors(activityId, tab === 'visitors');
  const invitations = useInvitations(activityId, tab === 'invitations');
  const sessions = useManagedSessions(activityId);
  const members = useMemberOptions(activityId);
  const revoke = useRevokeInvitation(activityId);

  const sessionList = sessions.data ?? [];
  const memberList = members.data ?? [];
  const myMemberId = asText(useMe()?.memberId);
  const visitorItems = flattenPages(visitors.data?.pages);
  const invitationItems = flattenPages(invitations.data?.pages);
  const revokingLabel = revoking
    ? (memberLabel(memberList, invitationItems.find((item) => item.invitationId === revoking)?.memberId) ??
      '未知队员')
    : '';

  const membersDenied = isApiError(members.error) && members.error.isForbidden;
  const activeList = tab === 'visitors' ? visitors : invitations;
  const listDenied = isApiError(activeList.error) && activeList.error.isForbidden;
  if (listDenied || membersDenied) {
    return (
      <div>
        <TopBar title="访客与邀请" back={`/manage/activities/${activityId}`} />
        <p role="status" className="p-4 text-ink-2">当前账号没有本活动的报名管理权限。请联系活动负责人。</p>
      </div>
    );
  }
  const closeRevoke = () => {
    setRevoking(null);
    setRevokeReason('');
  };

  return (
    <div>
      <TopBar title="访客与邀请" back={`/manage/activities/${activityId}`} />

      <Tabs
        ariaLabel="访客与邀请"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'visitors', label: '访客', count: visitors.data?.pages[0]?.total },
          { value: 'invitations', label: '邀请', count: invitations.data?.pages[0]?.total },
        ]}
      />

      {tab === 'visitors' ? (
        <div className="px-4 pt-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <p className="text-sm text-ink-2">来访的外部人员，只登记名单。</p>
            <Button
              variant="primary"
              size="sm"
              icon={<UserPlus size={16} />}
              onClick={openVisitorSheet}
            >
              登记访客
            </Button>
          </div>
          {savedFor === activityId && (
            <p role="status" className="mb-2 text-sm font-medium text-ink">访客已登记</p>
          )}
          {visitors.isPending ? (
            <SkeletonList rows={3} />
          ) : visitors.isError ? (
            <ErrorState error={visitors.error} onRetry={() => void visitors.refetch()} />
          ) : visitorItems.length === 0 ? (
            <EmptyState
              icon={<UserPlus size={22} />}
              title="还没有访客"
              description="有外部人员到场时，先登记姓名与场次。"
              action={
                <Button variant="primary" onClick={openVisitorSheet}>
                  登记访客
                </Button>
              }
            />
          ) : (
            <>
              <List>
                {visitorItems.map((visitor) => (
                  <div key={visitor.visitorId} className="px-4 py-3.5">
                    <p className="truncate text-base font-medium text-ink">{visitor.name}</p>
                    <p className="mt-0.5 truncate text-sm text-ink-2">
                      {typeof visitor.organization === 'string' && visitor.organization
                        ? `${visitor.organization} · `
                        : ''}
                      {sessionName(sessionList, visitor.sessionId)}
                    </p>
                    <p className="mt-0.5 truncate text-xs text-ink-3">
                      {visitor.invitedByMemberId
                        ? `邀请人 ${inviterLabel(memberList, visitor.invitedByMemberId, myMemberId, members.isPending)}`
                        : '无邀请人'}{' '}
                      · 登记于 {fmtDateTimeShort(visitor.createdAt)}
                    </p>
                    {typeof visitor.note === 'string' && visitor.note && (
                      <p className="mt-1.5 text-sm text-ink-2">{visitor.note}</p>
                    )}
                  </div>
                ))}
              </List>
              <LoadMore
                loading={visitors.isFetchingNextPage}
                hasMore={!!visitors.hasNextPage}
                onClick={() => void visitors.fetchNextPage()}
                endLabel="已显示全部访客"
              />
            </>
          )}
        </div>
      ) : (
        <div className="px-4 pt-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <p className="text-sm text-ink-2">定向邀请队员参加，逾期自动失效。</p>
            <Button
              variant="primary"
              size="sm"
              icon={<MailPlus size={16} />}
              onClick={() => setInvitationSheet(true)}
            >
              发出邀请
            </Button>
          </div>
          {invitations.isPending ? (
            <SkeletonList rows={3} />
          ) : invitations.isError ? (
            <ErrorState error={invitations.error} onRetry={() => void invitations.refetch()} />
          ) : invitationItems.length === 0 ? (
            <EmptyState
              icon={<MailPlus size={22} />}
              title="还没有邀请"
              description="报名方式为“仅邀请”或名额紧张时，可以单独邀请队员。"
              action={
                <Button variant="primary" onClick={() => setInvitationSheet(true)}>
                  发出邀请
                </Button>
              }
            />
          ) : (
            <>
              <List>
                {invitationItems.map((invitation) => (
                  <InvitationRow
                    key={invitation.invitationId}
                    invitation={invitation}
                    activityId={activityId}
                    sessionList={sessionList}
                    memberList={memberList}
                    onRevoke={() => {
                      setRevokeReason('');
                      setRevoking(invitation.invitationId);
                    }}
                  />
                ))}
              </List>
              <LoadMore
                loading={invitations.isFetchingNextPage}
                hasMore={!!invitations.hasNextPage}
                onClick={() => void invitations.fetchNextPage()}
                endLabel="已显示全部邀请"
              />
            </>
          )}
        </div>
      )}

      {visitorSheet && (
        <VisitorSheet
          key={activityId}
          open
          onClose={(result) => {
            setVisitorSheet(false);
            setSavedFor(result === 'saved' ? activityId : null);
            if (result === 'refresh') void visitors.refetch();
          }}
          activityId={activityId}
          sessions={sessionList}
          sessionsError={sessions.isError}
          members={memberList}
        />
      )}
      {invitationSheet && (
        <InvitationSheet
          open
          onClose={() => setInvitationSheet(false)}
          activityId={activityId}
          sessions={sessionList}
          sessionsError={sessions.isError}
          members={memberList}
          knownInvitationIds={invitationItems.map((invitation) => invitation.invitationId)}
          unconfirmed={unconfirmedInvitation?.activityId === activityId &&
            unconfirmedInvitation.identityVersion === authBridge.getIdentityVersion() ? unconfirmedInvitation : null}
          onUnconfirmedChange={setUnconfirmedInvitation}
        />
      )}

      <Modal
        open={revoking !== null}
        onClose={closeRevoke}
        title="撤回邀请"
        description={`${revokingLabel} 将不能再接受这条邀请。`}
        footer={
          <>
            <Button variant="secondary" block onClick={closeRevoke} disabled={revoke.isPending}>
              返回
            </Button>
            <Button
              variant="danger"
              block
              loading={revoke.isPending}
              disabled={revokeReason.trim().length === 0}
              onClick={() => {
                if (!revoking) return;
                revoke.mutate(
                  { invitationId: revoking, reason: revokeReason.trim() },
                  { onSuccess: closeRevoke },
                );
              }}
            >
              撤回邀请
            </Button>
          </>
        }
      >
        <Field label="撤回原因" htmlFor="revoke-reason" required>
          <Textarea
            id="revoke-reason"
            value={revokeReason}
            maxLength={200}
            placeholder="写清楚原因，便于后续追溯"
            onChange={(event) => setRevokeReason(event.target.value)}
          />
        </Field>
      </Modal>
    </div>
  );
}
