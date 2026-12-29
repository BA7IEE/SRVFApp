import { useContext, useEffect } from 'react';
import { UNSAFE_DataRouterContext, useBeforeUnload, useBlocker } from 'react-router-dom';
import { ConfirmDialog } from '@/ui';
import { toast } from '@/ui/Toast';

function MediaBlocker({ busy }: { busy: boolean }) {
  const route = useBlocker(({ nextLocation }) => nextLocation.pathname !== '/login');
  useEffect(() => {
    if (busy && route.state === 'blocked') {
      route.reset();
      toast.info('图片正在保存，请等待结果');
    }
  }, [route, busy]);
  return !busy && route.state === 'blocked' ? (
    <ConfirmDialog open title="还有图片未确认" description="草稿已创建，离开后未保存的图片需要重新选择。"
      confirmLabel="离开页面" cancelLabel="继续编辑" onConfirm={route.proceed} onCancel={route.reset} />
  ) : null;
}

export function DraftMediaGuard({ busy }: { busy: boolean }) {
  const router = useContext(UNSAFE_DataRouterContext);
  useBeforeUnload((event) => { event.preventDefault(); event.returnValue = ''; });
  return router ? <MediaBlocker busy={busy} /> : null;
}
