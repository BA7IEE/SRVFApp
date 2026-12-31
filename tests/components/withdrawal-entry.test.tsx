import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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
