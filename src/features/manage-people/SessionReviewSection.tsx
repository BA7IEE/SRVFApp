import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { errorMessage } from '@/api/errors';
import { IdentityChangedError } from '@/api/auth-bridge';
import type { AppManagedRegistrationSessionReviewTargetDto } from '@/api/generated/app/types';
import { createOperationKey } from '@/lib/operation-key';
import { useAppMutation } from '@/lib/query';
import { Button, Field, Modal, Textarea, toast } from '@/ui';

const NOTE_MAX = 500;

type SessionReviewAction = 'approve' | 'reject';

interface SessionReviewDialog {
  action: SessionReviewAction;
  target: AppManagedRegistrationSessionReviewTargetDto;
}

/**
 * 按场次审核待审报名：每个场次独立通过或拒绝，保留其他场次已有的录取和打卡记录。
 * 写入使用 operationKey 幂等；结果未知时留在当前弹层提示核对，不自动重试。
 */
export function SessionReviewSection({
  activityId,
  registrationId,
  memberName,
  targets,
  disabled = false,
}: {
  activityId: string;
  registrationId: string;
  memberName: string;
  targets: AppManagedRegistrationSessionReviewTargetDto[];
  disabled?: boolean;
}) {
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<SessionReviewDialog | null>(null);
  const [note, setNote] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const lastIntent = useRef<{ intent: string; key: string } | null>(null);
  const nextKey = (intent: string) => {
    if (lastIntent.current?.intent === intent) return lastIntent.current.key;
    const key = createOperationKey();
    lastIntent.current = { intent, key };
    return key;
  };
  const review = useAppMutation({
    showErrorToast: false,
    mutationFn: async ({
      action,
      target,
      reviewNote,
      operationKey,
    }: {
      action: SessionReviewAction;
      target: AppManagedRegistrationSessionReviewTargetDto;
      reviewNote: string | undefined;
      operationKey: string;
    }) => {
      const body = {
        participationIdentityId: target.participationIdentityId,
        expectedIdentityRevision: target.identityRevision,
        operationKey,
        ...(reviewNote === undefined ? {} : { reviewNote }),
      };
      const response =
        action === 'approve'
          ? await api.app.AppManagedActivityRegistrationsControllerApproveSession(
              activityId,
              registrationId,
              target.sessionId,
              body,
            )
          : await api.app.AppManagedActivityRegistrationsControllerRejectSession(
              activityId,
              registrationId,
              target.sessionId,
              { ...body, reviewNote: reviewNote ?? '' },
            );
      return response.data;
    },
    onSuccess: (_, variables) => {
      lastIntent.current = null;
      setDialog(null);
      setNote('');
      setFailure(null);
      toast.success(variables.action === 'reject' ? '本场报名已拒绝' : '本场报名已通过');
      void queryClient.invalidateQueries({
        queryKey: ['manage', 'people', activityId],
        predicate: (query) => query.queryKey[3] !== 'member-options',
      });
      void queryClient.invalidateQueries({ queryKey: ['activities'] });
    },
    onError: (error) => {
      if (error instanceof IdentityChangedError) return;
      setFailure(errorMessage(error));
    },
  });

  const open = (action: SessionReviewAction, target: AppManagedRegistrationSessionReviewTargetDto) => {
    if (disabled) return;
    setFailure(null);
    setNote('');
    setDialog({ action, target });
  };
  const close = () => {
    if (review.isPending) return;
    setDialog(null);
    setNote('');
    setFailure(null);
  };
  const submit = () => {
    if (!dialog || review.isPending) return;
    const trimmed = note.trim();
    if (dialog.action === 'reject' && trimmed.length === 0) return;
    const intent = `${dialog.action}:${registrationId}:${dialog.target.sessionId}:${dialog.target.participationIdentityId}:${dialog.target.identityRevision}:${trimmed}`;
    const operationKey = nextKey(intent);
    setFailure(null);
    review.mutate({
      action: dialog.action,
      target: dialog.target,
      reviewNote: trimmed.length > 0 ? trimmed : undefined,
      operationKey,
    });
  };

  return (
    <section aria-label={`待审场次 · ${memberName}`} className="mt-2 border-t border-hairline pt-2">
      <h3 className="text-sm font-medium text-ink">待审场次</h3>
      <p className="text-xs text-ink-3">逐场通过或拒绝，不影响其他场次的录取和打卡记录。</p>
      <ul className="mt-1 divide-y divide-hairline">
        {targets.map((target) => (
          <li
            key={`${target.sessionId}:${target.participationIdentityId}`}
            className="flex flex-wrap items-center justify-between gap-2 py-2"
          >
            <span className="min-w-0 break-words text-sm text-ink">{target.sessionName}</span>
            <span className="flex flex-wrap gap-2">
              {target.canApprove && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={disabled || review.isPending}
                  aria-label={`通过 ${target.sessionName}`}
                  onClick={() => open('approve', target)}
                >
                  通过本场
                </Button>
              )}
              {target.canReject && (
                <Button
                  variant="danger"
                  size="sm"
                  disabled={disabled || review.isPending}
                  aria-label={`拒绝 ${target.sessionName}`}
                  onClick={() => open('reject', target)}
                >
                  拒绝本场
                </Button>
              )}
            </span>
          </li>
        ))}
      </ul>
      <Modal
        open={dialog !== null}
        onClose={review.isPending ? undefined : close}
        title={dialog?.action === 'reject' ? '拒绝本场报名' : '通过本场报名'}
        description={
          dialog
            ? `${memberName} · ${dialog.target.sessionName}。只处理这个场次，其他场次保持不变。`
            : undefined
        }
        footer={
          <>
            <Button variant="secondary" block onClick={close} disabled={review.isPending}>
              返回
            </Button>
            <Button
              variant={dialog?.action === 'reject' ? 'danger' : 'primary'}
              block
              loading={review.isPending}
              disabled={dialog?.action === 'reject' && note.trim().length === 0}
              onClick={submit}
            >
              {dialog?.action === 'reject' ? '拒绝本场' : '通过本场'}
            </Button>
          </>
        }
      >
        {dialog && (
          <Field
            label={dialog.action === 'reject' ? '拒绝理由' : '审核备注'}
            htmlFor="session-review-note"
            required={dialog.action === 'reject'}
            hint={dialog.action === 'reject' ? '队员会看到拒绝理由。' : '可不填，队员会看到。'}
          >
            <Textarea
              id="session-review-note"
              value={note}
              maxLength={NOTE_MAX}
              placeholder={dialog.action === 'reject' ? '写清楚原因，队员会看到' : '可不填'}
              onChange={(event) => setNote(event.target.value)}
            />
          </Field>
        )}
        {failure && (
          <p role="alert" className="mt-2 text-sm text-danger-ink">
            {failure}
          </p>
        )}
      </Modal>
    </section>
  );
}
