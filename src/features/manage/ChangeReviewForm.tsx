import { ActivityBodyEditor } from './ActivityBodyEditor';
import { useRef, useState } from 'react';
import type {
  AppManagedActivityDetailDto,
  ChangeReviewDto,
  ChangeReviewSessionCreateDto,
  ChangeReviewSessionPositionCreateDto,
} from '@/api/generated/app/types';
import { fmtDateTime, fmtRange } from '@/lib/format';
import { markdownBody, markdownContent } from '@/features/activities/ActivityMarkdown';
import { createOperationKey } from '@/lib/operation-key';
import { ATTENDANCE_ROLE, GENDER_REQUIREMENT, labelOf } from '@/lib/labels';
import { Button, Checkbox, ErrorState, Field, SkeletonList, Textarea } from '@/ui';
import { PositionSheet, SessionSheet } from './ActivitySetupPage';
import { useSetupSessions, useSetupSessionPositions } from './setup-api';

export type ChangeProposal = Pick<ChangeReviewDto, 'activityPatch' | 'sessions' | 'positions'> &
  Required<Pick<ChangeReviewDto, 'expectedWorkflowRevision'>>;
type Session = ChangeReviewSessionCreateDto & { sessionId: string };
type Position = ChangeReviewSessionPositionCreateDto & { positionId: string };
type Edit<T> = { value: T; original?: T; cancelled?: boolean };
type Editor =
  | { kind: 'session'; session?: Edit<Session> }
  | { kind: 'position'; session: Edit<Session>; position?: Edit<Position> };
type Props = {
  detail: AppManagedActivityDetailDto;
  busy: boolean;
  canUploadImage?: boolean;
  separateSchedule?: boolean;
  reviewExpired: boolean;
  onRefresh: () => void;
  onCancel: () => void;
  onSubmit: (proposal: ChangeProposal) => Promise<boolean>;
};

function replaceEdit<T>(edits: Record<string, Edit<T>>, id: string, edit?: Edit<T>) {
  const next = { ...edits };
  if (edit) next[id] = edit;
  else delete next[id];
  return next;
}

const fieldLabels: Record<string, string> = {
  code: '编号',
  name: '名称',
  startAt: '开始时间',
  endAt: '结束时间',
  locationText: '地点',
  longitude: '地图选点经度',
  latitude: '地图选点纬度',
  locationSupplement: '具体集合点',
  meetingPoint: '工作人员集合点',
  executionPoint: '执行点',
  evacuationPoint: '撤离点',
  capacity: '容量',
  preparationStartAt: '准备开始',
  locationRequired: '要求定位',
  radiusMeters: '定位半径（米）',
  lateGraceMinutes: '迟到宽限（分钟）',
  earlyLeaveThresholdMinutes: '早退阈值（分钟）',
  attendanceRoleCode: '考勤角色',
  genderRequirementCode: '性别限制',
  leaderMemberId: '岗位负责人',
  description: '说明',
  equipmentNotes: '装备要求',
};

function changedFields<T extends object>(value: T, original?: T): Partial<T> {
  const patch: Partial<T> = {};
  for (const key of Object.keys(fieldLabels) as (keyof T)[]) {
    const next = value[key];
    const before = original?.[key];
    if ((next ?? null) === (before ?? null)) continue;
    if (
      String(key).endsWith('At') &&
      typeof next === 'string' &&
      typeof before === 'string' &&
      Date.parse(next) === Date.parse(before)
    )
      continue;
    patch[key] = next;
  }
  return patch;
}

function displayField(key: string, value: unknown): string {
  if (value == null || value === '') return '未设置';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (key.endsWith('At') && typeof value === 'string') return fmtDateTime(value);
  if (key === 'attendanceRoleCode') return labelOf(ATTENDANCE_ROLE, String(value));
  if (key === 'genderRequirementCode') return labelOf(GENDER_REQUIREMENT, String(value));
  return String(value);
}

function EditDiff<T extends Session | Position>({ edit }: { edit: Edit<T> }) {
  if (edit.cancelled) return <p className="text-sm text-warn-ink">申请取消「{edit.value.name}」</p>;
  const fields = Object.keys(changedFields(edit.value, edit.original)).filter(
    (key) => key !== 'code',
  ) as (keyof T)[];
  if (!fields.length) return null;
  return (
    <ul className="space-y-1 break-words text-sm text-ink-2">
      {fields.map((key) => (
        <li key={String(key)}>
          {fieldLabels[String(key)]}：
          {edit.original && <>{displayField(String(key), edit.original[key])} → </>}
          {displayField(String(key), edit.value[key])}
        </li>
      ))}
    </ul>
  );
}

export function ChangeReviewForm(props: Props) {
  const activityId = props.detail.activity.id;
  const sessions = useSetupSessions(activityId);
  const sessionList = sessions.data ?? [];
  const activeSessions = sessionList.filter((session) => session.statusCode === 'scheduled');
  const positions = useSetupSessionPositions(
    activityId,
    activeSessions.map((session) => session.sessionId),
  );
  const failed = positions.find((query) => query.isError);
  if (sessions.isError || failed) {
    return (
      <ErrorState
        title="场次或岗位加载失败"
        error={sessions.error ?? failed?.error}
        onRetry={() => {
          void sessions.refetch();
          positions.forEach((query) => void query.refetch());
        }}
      />
    );
  }
  if (sessions.isPending || positions.some((query) => query.isPending)) return <SkeletonList rows={4} />;
  return (
    <ProposalEditor
      {...props}
      sessions={activeSessions.map((session) => ({
        ...session,
        locationSupplement: session.locationSupplement ?? undefined,
      }))}
      positions={positions.flatMap((query) => query.data ?? [])}
    />
  );
}

function ProposalEditor({
  detail,
  sessions,
  positions,
  busy,
  canUploadImage = false,
  separateSchedule = false,
  reviewExpired,
  onRefresh,
  onCancel,
  onSubmit,
}: Props & {
  sessions: Session[];
  positions: Position[];
}) {
  const { activity } = detail;
  const [expectedWorkflowRevision] = useState(activity.workflowRevision);
  const [description, setDescription] = useState(activity.description ?? '');
  const savedBody = markdownBody(activity.content);
  const [content, setContent] = useState(savedBody);
  const [sessionEdits, setSessionEdits] = useState<Record<string, Edit<Session>>>({});
  const [positionEdits, setPositionEdits] = useState<Record<string, Edit<Position>>>({});
  const [editor, setEditor] = useState<Editor>();
  const [confirmed, setConfirmed] = useState(false);
  const [sending, setSending] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const submitting = useRef(false);

  const currentSessions = sessions.map(
    (session) => sessionEdits[session.sessionId] ?? { original: session, value: session },
  );
  currentSessions.push(...Object.values(sessionEdits).filter((edit) => !edit.original));
  const hasLiveSession = currentSessions.some((session) => !session.cancelled);
  const currentPositions = positions.map(
    (position) => positionEdits[position.positionId] ?? { original: position, value: position },
  );
  currentPositions.push(...Object.values(positionEdits).filter((edit) => !edit.original));

  const proposal: ChangeProposal = {
    expectedWorkflowRevision,
    activityPatch: {},
    sessions: { create: [], update: [], cancel: [] },
    positions: { create: [], update: [], cancel: [] },
  };
  const descriptionChanged = description.trim() !== (activity.description ?? '').trim();
  if (descriptionChanged) proposal.activityPatch.description = description.trim();
  if (content !== savedBody) proposal.activityPatch.content = markdownContent(content);
  for (const { value, original, cancelled } of Object.values(sessionEdits)) {
    const { sessionId, ...input } = value;
    if (!original) proposal.sessions.create.push({ ...input, clientRef: sessionId });
    else if (cancelled) proposal.sessions.cancel.push({ sessionId });
    else {
      const { code: _code, ...patch } = changedFields(input, original);
      if (patch.locationText !== undefined || patch.longitude !== undefined || patch.latitude !== undefined) {
        patch.locationText = input.locationText;
        if (input.longitude != null && input.latitude != null) {
          patch.longitude = input.longitude;
          patch.latitude = input.latitude;
        }
      }
      if (Object.keys(patch).length) proposal.sessions.update.push({ sessionId, ...patch });
    }
  }
  for (const { value, original, cancelled } of Object.values(positionEdits)) {
    if (sessionEdits[value.sessionId]?.cancelled) continue;
    const { positionId, sessionId, ...input } = value;
    if (!original) proposal.positions.create.push({ ...input, sessionId });
    else if (cancelled) proposal.positions.cancel.push({ sessionId, positionId });
    else {
      const { code: _code, ...patch } = changedFields(input, original);
      if (Object.keys(patch).length) proposal.positions.update.push({ sessionId, positionId, ...patch });
    }
  }
  const hasChange =
    descriptionChanged ||
    content !== savedBody ||
    Object.values(proposal.sessions).some((items) => items.length) ||
    Object.values(proposal.positions).some((items) => items.length);

  if (reviewExpired || activity.workflowRevision !== expectedWorkflowRevision) {
    return (
      <ErrorState
        title="活动已更新"
        description="重新加载后，请核对最新活动内容再提交变更。"
        onRetry={onRefresh}
      />
    );
  }

  const closeEditor = () => setEditor(undefined);
  if (editor?.kind === 'session') {
    return (
      <SessionSheet
        activityId={activity.id}
        activity={activity}
        session={editor.session?.value ?? null}
        onClose={closeEditor}
        onStage={(input) => {
          const sessionId = editor.session?.value.sessionId ?? `new-session:${createOperationKey()}`;
          setSessionEdits((edits) =>
            replaceEdit(edits, sessionId, {
              original: editor.session?.original,
              value: { ...input, sessionId },
            }),
          );
          setConfirmed(false);
        }}
      />
    );
  }
  if (editor?.kind === 'position') {
    return (
      <PositionSheet
        activityId={activity.id}
        activity={activity}
        session={editor.session.value}
        position={editor.position?.value ?? null}
        onClose={closeEditor}
        onStage={(input) => {
          const positionId = editor.position?.value.positionId ?? `new-position:${createOperationKey()}`;
          setPositionEdits((edits) =>
            replaceEdit(edits, positionId, {
              original: editor.position?.original,
              value: { ...input, positionId, sessionId: editor.session.value.sessionId },
            }),
          );
          setConfirmed(false);
        }}
      />
    );
  }

  const locked = busy || sending || uploadingImage;
  const submit = async () => {
    if (locked || submitting.current || !confirmed || !hasChange || !hasLiveSession) return;
    submitting.current = true;
    setSending(true);
    try {
      if (await onSubmit(proposal)) onCancel();
    } finally {
      submitting.current = false;
      setSending(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-2">
        批准前，队员仍看到原活动。取消场次的申请也会取消其下岗位。撤回变更申请不会改动原活动。
      </p>
      {!separateSchedule && (
        <Field label="变更后的活动说明" htmlFor="change-description">
          <Textarea
            id="change-description"
            value={description}
            disabled={locked}
            onChange={(event) => {
              setDescription(event.target.value);
              setConfirmed(false);
            }}
          />
        </Field>
      )}
      <Field label="变更后的详情正文" htmlFor="change-content" hint="支持 Markdown，审核通过后生效">
        <ActivityBodyEditor
          id="change-content"
          value={content}
          activityId={canUploadImage ? activity.id : undefined}
          imageUrls={activity.contentImageUrls}
          disabled={locked}
          onUploadStateChange={setUploadingImage}
          onChange={(body) => {
            setContent(body);
            setConfirmed(false);
          }}
        />
      </Field>
      {descriptionChanged && (
        <p className="break-words text-sm text-ink-2">当前说明：{activity.description || '未填写'}</p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">场次与岗位</h3>
        <Button variant="secondary" disabled={locked} onClick={() => setEditor({ kind: 'session' })}>
          新增场次
        </Button>
      </div>
      {!currentSessions.length && <p className="text-sm text-ink-2">没有可编辑的场次。</p>}
      {currentSessions.map((session) => {
        const { sessionId } = session.value;
        const baseline = session.original ?? session.value;
        const staged = sessionEdits[sessionId];
        const rows = currentPositions.filter(({ value }) => value.sessionId === sessionId);
        return (
          <section key={sessionId} className="space-y-3 rounded-card border border-hairline p-3">
            <h4 className="font-semibold">
              {session.original ? '当前场次' : '申请新增场次'} · {baseline.name}
            </h4>
            {session.original && (
              <p className="text-sm text-ink-2">
                {fmtRange(baseline.startAt, baseline.endAt)} · {baseline.locationText}
              </p>
            )}
            {staged && <EditDiff edit={staged} />}
            <div className="flex flex-wrap gap-2">
              {!session.cancelled && (!separateSchedule || !session.original) && (
                <Button
                  variant="secondary"
                  disabled={locked}
                  onClick={() => setEditor({ kind: 'session', session })}
                >
                  编辑场次
                </Button>
              )}
              {!session.cancelled && session.original && (
                <Button
                  variant="secondary"
                  disabled={locked}
                  onClick={() => {
                    setSessionEdits((edits) =>
                      replaceEdit(edits, sessionId, { ...session, cancelled: true }),
                    );
                    setConfirmed(false);
                  }}
                >
                  申请取消场次
                </Button>
              )}
              {staged && (
                <Button
                  variant="secondary"
                  disabled={locked}
                  onClick={() => {
                    setSessionEdits((edits) => replaceEdit(edits, sessionId));
                    if (!session.original)
                      setPositionEdits((edits) =>
                        Object.fromEntries(
                          Object.entries(edits).filter(([, edit]) => edit.value.sessionId !== sessionId),
                        ),
                      );
                    setConfirmed(false);
                  }}
                >
                  {session.original ? '撤销场次改动' : '移除新增场次'}
                </Button>
              )}
              {!session.cancelled && (
                <Button
                  variant="secondary"
                  disabled={locked}
                  onClick={() => setEditor({ kind: 'position', session })}
                >
                  新增岗位
                </Button>
              )}
            </div>
            {rows.map((position) => {
              const { positionId } = position.value;
              const stagedPosition = positionEdits[positionId];
              if (session.cancelled && !position.original) return null;
              return (
                <div key={positionId} className="space-y-2 border-t border-hairline pt-2">
                  <p className="font-medium">
                    {position.original ? '当前岗位' : '申请新增岗位'} ·{' '}
                    {(position.original ?? position.value).name}
                  </p>
                  {position.original && (position.original.startAt || position.original.capacity != null) && (
                    <p className="text-sm text-ink-2">
                      {position.original.startAt &&
                        fmtRange(position.original.startAt, position.original.endAt)}
                      {position.original.startAt && position.original.capacity != null && ' · '}
                      {position.original.capacity != null && `容量 ${position.original.capacity}`}
                    </p>
                  )}
                  {session.cancelled ? (
                    <p className="text-sm text-warn-ink">随场次取消</p>
                  ) : (
                    stagedPosition && <EditDiff edit={stagedPosition} />
                  )}
                  {!session.cancelled && (
                    <div className="flex flex-wrap gap-2">
                      {!position.cancelled && (
                        <Button
                          variant="secondary"
                          disabled={locked}
                          onClick={() => setEditor({ kind: 'position', session, position })}
                        >
                          编辑岗位
                        </Button>
                      )}
                      {!position.cancelled && position.original && (
                        <Button
                          variant="secondary"
                          disabled={locked}
                          onClick={() => {
                            setPositionEdits((edits) =>
                              replaceEdit(edits, positionId, { ...position, cancelled: true }),
                            );
                            setConfirmed(false);
                          }}
                        >
                          申请取消岗位
                        </Button>
                      )}
                      {stagedPosition && (
                        <Button
                          variant="secondary"
                          disabled={locked}
                          onClick={() => {
                            setPositionEdits((edits) => replaceEdit(edits, positionId));
                            setConfirmed(false);
                          }}
                        >
                          {position.original ? '撤销岗位改动' : '移除新增岗位'}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        );
      })}
      {!hasLiveSession && (
        <p role="alert" className="text-sm text-warn-ink">
          变更后至少需要保留一个有效场次。请撤销取消或新增场次。
        </p>
      )}
      <Checkbox
        checked={confirmed}
        onChange={setConfirmed}
        disabled={locked || !hasChange || !hasLiveSession}
        label="我核对了申请差异，确认提交审核"
      />
      <div className="flex gap-2">
        <Button variant="secondary" block onClick={onCancel} disabled={locked}>
          取消
        </Button>
        <Button
          block
          onClick={() => void submit()}
          disabled={!hasChange || !confirmed || !hasLiveSession || locked}
          loading={locked}
        >
          提交审核
        </Button>
      </div>
    </div>
  );
}
