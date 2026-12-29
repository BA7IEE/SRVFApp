import { useContext, useEffect, type RefObject } from 'react';
import { UNSAFE_DataRouterContext, useBlocker, useBeforeUnload } from 'react-router-dom';
import { ConfirmDialog } from '@/ui';
import { toast } from '@/ui/Toast';

type GuardProps = { dirty: boolean; busy: boolean; saved: RefObject<boolean> };

function RouteGuard({ dirty, busy, saved }: GuardProps) {
  const blocker = useBlocker(({ nextLocation }) =>
    !saved.current && (dirty || busy) && nextLocation.pathname !== '/login',
  );
  useEffect(() => {
    if (busy && blocker.state === 'blocked') {
      blocker.reset();
      toast.info('正在保存，请等待结果');
    }
  }, [blocker, busy]);
  if (busy || blocker.state !== 'blocked') return null;
  return (
    <ConfirmDialog open title="放弃未保存的修改？" description="离开后，本次未保存的内容将丢失。"
      confirmLabel="放弃修改" cancelLabel="继续编辑" danger
      onConfirm={blocker.proceed} onCancel={blocker.reset} />
  );
}

export function CreateLeaveGuard(props: GuardProps) {
  const router = useContext(UNSAFE_DataRouterContext);
  useBeforeUnload((event) => {
    if (!props.saved.current && (props.dirty || props.busy)) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  return router ? <RouteGuard {...props} /> : null;
}
