import { useState } from 'react';
import { useSession } from '@/auth/session';
import { Button } from '@/ui';

export function ManagementRefresh() {
  const reloadIdentity = useSession((state) => state.reloadIdentity);
  const [refreshing, setRefreshing] = useState(false);
  const [result, setResult] = useState('');
  async function refresh() {
    setRefreshing(true);
    try {
      await reloadIdentity();
      setResult('已更新，暂时没有需要你管理的活动。');
    } catch {
      setResult('暂时没能更新，请稍后再试。');
    } finally {
      setRefreshing(false);
    }
  }
  return (
    <div className="mx-4">
      <Button block variant="secondary" loading={refreshing} onClick={() => void refresh()}>
        刚被添加为协办？刷新看看
      </Button>
      {result && (
        <p role="status" className="mt-2 text-sm text-ink-2">
          {result}
        </p>
      )}
    </div>
  );
}
