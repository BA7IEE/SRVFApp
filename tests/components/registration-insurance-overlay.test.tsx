import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import RegisterPage from '@/features/activities/RegisterPage';

const state = vi.hoisted(() => {
  const qualification = { resultCode: 'pass', unmetRules: [] };
  const position = { id: 'position-1', name: '现场岗位', qualification, attendanceRoleCode: 'member' };
  const session = { id: 'session-1', name: '上午场次', positions: [position], qualification, startAt: '2030-01-01T02:00:00Z', endAt: '2030-01-01T03:00:00Z', locationText: '现场' };
  const activity = {
    title: '合成活动', qualification, sessions: [session], requiresInsurance: true,
    myInvitations: [{ invitationId: 'invitation-1', sessionId: 'session-1', positionId: 'position-1', status: 'pending', expiresAt: '2031-01-01T00:00:00Z' }],
    publicRegistrationOpen: true, startAt: session.startAt, endAt: session.endAt,
    formVersion: 1, registrationForm: { version: 1, fields: [
      { fieldCode: 'note', label: '报名备注', typeCode: 'short_text', required: true, sortOrder: 1 },
      { fieldCode: 'proof', label: '报名附件', typeCode: 'file', required: true, sortOrder: 2 },
    ] },
  };
  return { activity, submit: vi.fn(), accept: vi.fn(), upload: vi.fn(), insuranceSave: vi.fn(), insuranceRead: vi.fn() };
});
vi.mock('@/features/activities/api', async () => {
  const { useQuery } = await import('@tanstack/react-query');
  return {
    activityKeys: { insurance: (activityId: string) => ['activities', 'insurance', activityId] },
    useActivityDetail: () => ({ isPending: false, isError: false, data: state.activity }),
    useMyActivity: () => ({ data: null }),
    useActivityPositions: () => ({ data: [] }),
    useRegistrationInsurance: (activityId: string) => useQuery({
      queryKey: ['activities', 'insurance', activityId], queryFn: state.insuranceRead, staleTime: Infinity,
    }),
    useSubmitRegistration: () => ({ mutate: state.submit }),
    useAcceptInvitation: () => ({ mutate: state.accept }),
    useCreateUploadSession: () => ({ mutateAsync: async () => ({ id: 'upload-1', token: 'secret', formVersion: 1, expiresAt: '2031-01-01T00:00:00Z' }) }),
    useUploadRegistrationFile: () => ({ mutateAsync: state.upload }),
  };
});
vi.mock('@/features/ledger/InsurancesPage', () => ({ default: ({ onClose }: { onClose: () => void }) => (
  <div><h2>保险覆盖页</h2><form onSubmit={(e) => { e.preventDefault(); state.insuranceSave(); }}><button type="submit">保存保险</button></form><button type="button" onClick={onClose}>返回报名</button></div>
) }));

beforeEach(() => { state.submit.mockReset(); state.accept.mockReset(); state.insuranceSave.mockReset(); state.upload.mockReset(); state.insuranceRead.mockReset().mockResolvedValue({ eligible: false }); document.body.style.overflow = ''; });
afterEach(cleanup);

function mount(path = '/activities/activity-1/register') {
  const router = createMemoryRouter([{ path: '/activities/:activityId/register', element: <RegisterPage /> }], { initialEntries: [path] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}

describe('报名期间查看保险', () => {
  it('保留文字、场次岗位和已上传附件，保险保存不会误提交报名', async () => {
    state.upload.mockResolvedValue({ originalName: '附件.pdf', size: 3 });
    const router = mount();
    fireEvent.change(screen.getByLabelText(/报名备注/), { target: { value: '测试备注' } });
    fireEvent.click(screen.getByLabelText(/上午场次/));
    fireEvent.click(screen.getByLabelText(/现场岗位/));
    const file = new File(['abc'], '附件.pdf', { type: 'application/pdf' });
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } });
    await screen.findByText('附件.pdf');
    fireEvent.click(await screen.findByRole('button', { name: '去我的保险' }));
    const dialog = screen.getByRole('dialog', { name: '我的保险' });
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.click(within(dialog).getByRole('button', { name: '保存保险' }));
    expect(state.insuranceSave).toHaveBeenCalledOnce();
    expect(state.submit).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '返回报名' }));
    expect(document.body.style.overflow).toBe('');
    expect(screen.getByLabelText(/报名备注/)).toHaveValue('测试备注');
    expect(screen.getByLabelText(/上午场次/)).toBeChecked();
    expect(screen.getByLabelText(/现场岗位/)).toBeChecked();
    expect(screen.getByText('附件.pdf')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '提交报名' }));
    expect(state.submit).toHaveBeenCalledWith(expect.objectContaining({ answers: expect.arrayContaining([
      { fieldCode: 'note', value: '测试备注' }, { fieldCode: 'proof', uploadSessionId: 'upload-1' },
    ]), preferences: [{ sessionId: 'session-1', positionIds: ['position-1'] }] }), expect.anything());
    router.dispose();
  });

  it('从保险返回重新读取这场资格，保留原报名资料', async () => {
    const router = mount();
    const action = await screen.findByRole('button', { name: '去我的保险' });
    fireEvent.change(screen.getByLabelText(/报名备注/), { target: { value: '回接后仍保留的备注' } });
    fireEvent.click(screen.getByLabelText(/上午场次/));
    fireEvent.click(screen.getByLabelText(/现场岗位/));
    fireEvent.click(action);
    state.insuranceRead.mockResolvedValue({ eligible: true });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '返回报名' }));
    expect(await screen.findByText('你的保险已覆盖活动日期')).toBeVisible();
    expect(state.insuranceRead).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText(/报名备注/)).toHaveValue('回接后仍保留的备注');
    expect(screen.getByLabelText(/上午场次/)).toBeChecked();
    expect(screen.getByLabelText(/现场岗位/)).toBeChecked();
    expect(state.submit).not.toHaveBeenCalled();
    router.dispose();
  });

  it('上传中打开保险，完成上传后关闭页面仍保留附件和邀请范围', async () => {
    let finish!: (result: { originalName: string; size: number }) => void;
    state.upload.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const router = mount('/activities/activity-1/register?invitation=invitation-1');
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['abc'], '进行中.pdf', { type: 'application/pdf' })] } });
    await waitFor(() => expect(state.upload).toHaveBeenCalledOnce());
    fireEvent.click(await screen.findByRole('button', { name: '去我的保险' }));
    finish({ originalName: '进行中.pdf', size: 3 });
    await screen.findByText('进行中.pdf');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '返回报名' }));
    expect(screen.getByText('进行中.pdf')).toBeInTheDocument();
    expect(screen.getByLabelText(/上午场次/)).toBeChecked();
    expect(screen.getByLabelText(/现场岗位/)).toBeChecked();
    expect(router.state.location.search).toBe('?invitation=invitation-1');
    expect(state.accept).not.toHaveBeenCalled();
    router.dispose();
  });
});
