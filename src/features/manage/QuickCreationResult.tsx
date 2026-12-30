import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, ConfirmDialog, TopBar } from '@/ui';
import { CreateLeaveGuard } from './CreateLeaveGuard';
import { useManagementReturn } from './useManagementReturn';

interface Props {
  online: boolean;
  busy: boolean;
  failed: boolean;
  found: boolean;
  hasFiles: boolean;
  temporary: boolean;
  recheck: () => void;
  open: () => void;
  startOver: () => void;
}

export function QuickCreationResult({
  online,
  busy,
  failed,
  found,
  hasFiles,
  temporary,
  recheck,
  open,
  startOver,
}: Props) {
  const navigate = useNavigate();
  const returnToList = useManagementReturn('new');
  const [confirm, setConfirm] = useState(false);
  const saved = useRef(false);
  const warning = [
    temporary && '本机未能保存核对记录，离开后请先到「我的草稿」查看。',
    hasFiles && '所选图片还没上传，离开后需要重新选择。',
  ]
    .filter(Boolean)
    .join('');
  const title = !online
    ? '联网后再核对'
    : busy
      ? '正在核对上一次创建…'
      : failed
        ? '暂时读不到上一次创建结果。'
        : found
          ? '已找到你的草稿'
          : '暂时没查到创建结果。';
  return (
    <>
      <TopBar title="核对活动草稿" back={returnToList ?? '/manage'} />
      <CreateLeaveGuard
        dirty={!!warning}
        busy={false}
        saved={saved}
        unsaved={warning}
        onBack={confirm ? () => setConfirm(false) : undefined}
      />
      <section className="bg-surface px-5 pt-6 pb-4" aria-label="上次创建结果">
        <div aria-live="polite" role="status">
          <h2 className="text-lg font-semibold">{title}</h2>
          <p className="mt-2 text-base leading-relaxed text-ink-2">
            {found
              ? '这场活动尚未发布，可以打开原草稿继续。'
              : '上次可能已保存，核对不会重复创建。创建草稿不发招募通知。'}
          </p>
        </div>
        {warning && <p className="mt-2 text-sm text-warn-ink">{warning}</p>}
        <div className="mt-6 space-y-2">
          {found ? (
            <Button block onClick={open}>
              打开草稿
            </Button>
          ) : (
            <Button block onClick={recheck} loading={busy} disabled={!online}>
              重新核对
            </Button>
          )}
          <Button variant="secondary" block onClick={() => navigate('/manage?listStatus=draft')}>
            查看我的草稿
          </Button>
          <Button variant="ghost" block disabled={busy || !online} onClick={() => setConfirm(true)}>
            仍要另建活动
          </Button>
        </div>
      </section>
      <ConfirmDialog
        open={confirm}
        title="结束这次核对，另建活动？"
        danger
        description="上次可能已经创建成功，另建相同活动会重复。继续将清除本机的上次核对记录和未上传图片，打开空白表单。已保存的草稿不会删除。"
        cancelLabel="返回核对"
        confirmLabel="清除记录并另建"
        onCancel={() => setConfirm(false)}
        onConfirm={startOver}
      />
    </>
  );
}
