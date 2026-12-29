import { useEffect, useState } from 'react';
import { useHref } from 'react-router-dom';
import { Check, Link2 } from 'lucide-react';
import { useCopyToClipboard } from '@/lib/hooks';
import type { ActivityVisibility } from '@/lib/activity-visibility';
import { Button, Input } from '@/ui';

export function ActivityLink({ activityId, visibility }: { activityId: string; visibility: ActivityVisibility }) {
  const href = useHref('/activities/' + encodeURIComponent(activityId));
  const { copy, copied } = useCopyToClipboard();
  const [manual, setManual] = useState(false);
  useEffect(() => {
    const original = document.title;
    document.title = '活动详情 · SRVF 队员端';
    return () => {
      document.title = original;
    };
  }, []);
  // 全队可见仍需授权。只复制标准详情入口，不携带活动名、筛选、邀请或授权参数。
  if (visibility !== 'internal' || !/^[A-Za-z0-9_-]+$/.test(activityId)) return null;
  const url = new URL(href, window.location.origin).href;
  const isCopied = copied && !manual;
  return (
    <div className="mt-3">
      <Button
        size="sm"
        variant="secondary"
        icon={isCopied ? <Check size={15} className="text-ok" /> : <Link2 size={15} className="text-navy" />}
        onClick={async () => setManual(!(await copy(url)))}
      >
        {isCopied ? '已复制活动链接' : '复制活动链接'}
      </Button>
      {manual && (
        <div role="status" className="mt-2.5 space-y-1.5 rounded-control bg-surface-2 p-3 text-sm text-ink-2">
          <p>未能自动复制，请长按下方链接复制。打开后仍需登录并核对权限。</p>
          <Input aria-label="活动链接" readOnly value={url} onFocus={(event) => event.target.select()} />
        </div>
      )}
    </div>
  );
}
