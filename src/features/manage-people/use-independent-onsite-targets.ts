import { useEffect, useState } from 'react';
import { matchesEarlyReceiptTarget, type OnsitePendingWrite } from './onsite-write-guard';

// 仅按本场永久参与身份比对。姓名、岗位、事件号或操作内容都不能证明不是同一个人。
export function useIndependentOnsiteTargets(
  pending: OnsitePendingWrite | null | undefined,
  ids: string[],
) {
  const early = pending?.kind === 'early' ? pending : null;
  const selection = early ? JSON.stringify([...new Set(ids.filter(id => typeof id === 'string' && id.trim()))]) : '';
  const [verified, setVerified] = useState<{ early: OnsitePendingWrite; selection: string; ids: Set<string> }>();
  useEffect(() => {
    if (!early) return;
    let active = true;
    const targets: string[] = JSON.parse(selection);
    void Promise.all(targets.map(async id => await matchesEarlyReceiptTarget(early, id) ? null : id))
      .then(results => {
        if (active) setVerified({ early, selection, ids: new Set(results.filter(id => id !== null)) });
      })
      .catch(() => { if (active) setVerified(undefined); });
    return () => { active = false; };
  }, [early, selection]);
  return (id: string) => !pending || (!!early && verified?.early === early && verified.selection === selection && verified.ids.has(id));
}
