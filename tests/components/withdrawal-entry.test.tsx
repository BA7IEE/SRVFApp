import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { WithdrawalEntry } from '@/features/settlement/WithdrawalEntry';
import { createFlow } from '@/features/settlement/withdrawal-flow';
afterEach(cleanup);

it('确认前辨认活动和版本，取消不写，断包后仍需本人确认继续', async () => {
  const x = scene();
  const post = vi.spyOn(x.port, 'post').mockRejectedValue(new Error('丢包'));
  const flow = createFlow(x.port, 'a');
  render(<WithdrawalEntry flow={flow} />);
  fireEvent.click(await screen.findByRole('button', { name: '撤回送审' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText(/社区服务日/)).toBeVisible();
  expect(dialog.getByText(/第 2 版.*04:05/)).toBeVisible();
  fireEvent.click(dialog.getByRole('button', { name: '取消' }));
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '撤回送审' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '撤回送审' }));
  fireEvent.click(await screen.findByRole('button', { name: '继续办理撤回' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }));
  expect(post).toHaveBeenCalledTimes(1);
});

function scene() {
  const revisions = { evidenceRevision: 0, populationRevision: 1, workflowRevision: 2 };
  const submitted = { id: 'v', version: 2, statusCode: 'submitted', evidenceSealId: 's', submittedAt: '2026-12-30T20:05:00Z' };
  const board = {
    activityId: 'a', activityStatusCode: 'published', canUnlockAttendance: false, gaps: [],
    run: { id: 'r', statusCode: 'pending_first_review', currentSubmittedVersion: 2 },
    seal: { id: 's', ...revisions, sealRevision: 1, statusCode: 'active', manualReviewPendingCount: 0 },
    submitted, withdrawableVersionId: 'v',
  };
  const detail = { ...submitted, ...revisions, contentHash: 'a'.repeat(64), personCount: 1,
    sessionParticipationCount: 1, serviceSegmentCount: 1 };
  const port: Parameters<typeof createFlow>[0] = {
    identity: () => 1, key: () => 'one', uncertain: e => e instanceof Error,
    rights: async () => ({
      capability: { canSubmitManagedAttendance: true },
      activity: { activity: { id: 'a', title: '社区服务日' }, myResponsibility: {
        responsibilityType: 'owner', canManageAttendance: true, canManageRegistrations: false,
      } },
    }),
    board: async () => board, detail: async () => detail, post: async () => null,
  };
  return { port, board, detail };
}

it.each(['一审先过','同时间换版','失权','封场变化','摘要变化','换绑'])('确认前再次读取，%s 不写旧单', async kind => {
  const x = scene();
  const post = vi.spyOn(x.port, 'post');
  const f = createFlow(x.port, 'a');
  await f.refresh();
  f.open();
  if (kind === '一审先过') x.board.run.statusCode = 'pending_final_review';
  if (kind === '同时间换版') x.board.submitted.id = x.board.withdrawableVersionId = 'new';
  if (kind === '封场变化') x.board.seal.workflowRevision++;
  if (kind === '摘要变化') x.detail.contentHash = 'b'.repeat(64);
  if (kind === '失权') x.port.rights = async () => { throw { code: 30100 }; };
  if (kind === '换绑') x.port.identity = () => 2;
  await f.confirm();
  expect(post).not.toHaveBeenCalled();
  expect(['isolated', 'closed']).toContain(f.snapshot().phase);
});

it('双击一次写，明确继续沿同号同体，冲突后只读且保留未知', async () => {
  const x = scene();
  const post = vi.spyOn(x.port, 'post').mockRejectedValueOnce(new Error('丢包')).mockRejectedValue({ code: 20061 });
  const f = createFlow(x.port, 'a');
  await f.refresh();
  f.open();
  await Promise.all([f.confirm(), f.confirm()]);
  expect(post).toHaveBeenCalledTimes(1);
  f.open();
  await f.confirm();
  await f.refresh();
  f.open();
  await f.confirm();
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[0][0]).toBe(post.mock.calls[1][0]);
  expect(f.snapshot().message).toMatch(/待核.*记录不一致/);
  const reentry = createFlow(x.port, 'a', true);
  await reentry.refresh();
  reentry.open();
  await reentry.confirm();
  expect(post).toHaveBeenCalledTimes(2);
});

it.each(['复核中', '已交写入'] as const)('停止等待只核对，迟回不再写：%s', async stage => {
  const { port } = scene();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const detail = port.detail;
  const check = vi.spyOn(port, 'detail');
  const post = vi.spyOn(port, 'post').mockImplementation(async () => {
    await gate;
    return { activityId: 'a', settlementRunId: 'r', settlementVersionId: 'v',
      withdrawnAt: '2026-12-31T03:00:00Z', replayed: false };
  });
  const key = vi.spyOn(port, 'key');
  const flow = createFlow(port, 'a');
  const view = render(<WithdrawalEntry flow={flow} />);
  fireEvent.click(await screen.findByRole('button', { name: '撤回送审' }));
  if (stage === '复核中') check.mockImplementationOnce(async (...args) => {
    await gate;
    return detail(...args);
  });
  const dialog = within(screen.getByRole('dialog'));
  const confirm = dialog.getByRole('button', { name: '撤回送审' });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  const sent = stage === '已交写入';
  await waitFor(() => expect(sent ? post : check).toHaveBeenCalledTimes(sent ? 1 : 2));
  try {
    fireEvent.click(dialog.getByRole('button', { name: '停止等待并核对状态' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    if (sent) {
      expect(await screen.findByText(/待核/)).toBeVisible();
      const reread = await screen.findByRole('button', { name: '重新读取' });
      vi.spyOn(port, 'board').mockRejectedValueOnce(new Error('断网'));
      fireEvent.click(reread);
      expect(await screen.findByText(/待核.*无法核对/)).toBeVisible();
      fireEvent.click(await screen.findByRole('button', { name: '重新读取' }));
      await screen.findByRole('button', { name: '重新读取' });
      expect(screen.queryByRole('button', { name: /撤回/ })).toBeNull();
      view.unmount();
      render(<WithdrawalEntry flow={createFlow(port, 'a', true)} />);
      await screen.findByRole('button', { name: '重新读取' });
      port.identity = () => 2;
    }
  } finally {
    await act(async () => { release(); await gate; });
  }
  expect(post).toHaveBeenCalledTimes(sent ? 1 : 0);
  expect(key).toHaveBeenCalledTimes(sent ? 1 : 0);
  expect(screen.queryByText(/已撤回|取消成功|撤回失败/)).toBeNull();
  if (sent) expect(screen.queryByRole('button', { name: /撤回/ })).toBeNull();
});

it('待核重读也可停止，晚到详情不恢复写入口，换绑后不可继续', async () => {
  const x = scene();
  const post = vi.spyOn(x.port, 'post').mockRejectedValue(new Error('丢包'));
  const flow = createFlow(x.port, 'a');
  render(<WithdrawalEntry flow={flow} />);
  fireEvent.click(await screen.findByRole('button', { name: '撤回送审' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '撤回送审' }));
  await screen.findByRole('button', { name: '继续办理撤回' });
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const detail = vi.spyOn(x.port, 'detail').mockImplementationOnce(async () => {
    await gate;
    return x.detail;
  });
  fireEvent.click(screen.getByRole('button', { name: '重新读取' }));
  await waitFor(() => expect(detail).toHaveBeenCalledTimes(1));
  try {
    fireEvent.click(screen.getByRole('button', { name: '停止等待' }));
  } finally {
    await act(async () => { resume(); await gate; });
  }
  expect(screen.getByText(/待核/)).toBeVisible();
  expect(screen.queryByRole('button', { name: /撤回/ })).toBeNull();
  x.port.identity = () => 2;
  fireEvent.click(screen.getByRole('button', { name: '重新读取' }));
  await screen.findByText(/身份或权限已变化/);
  expect(post).toHaveBeenCalledTimes(1);
});
