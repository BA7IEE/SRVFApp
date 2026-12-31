import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as activityApi from '@/features/activities/api';
import type * as TransportModule from '@/api/transport';
import type { FetchRequest } from '@/api/generated/shared/types';
import RegisterPage from '@/features/activities/RegisterPage';

const submit = vi.fn();
const accept = vi.fn();
const qualification = { resultCode: 'pass', unmetRules: [] };
const startAt = '2035-01-01T02:00:00Z';
const endAt = '2035-01-01T03:00:00Z';
const activity = {
  title: '合成报名', qualification, startAt, endAt, publicRegistrationOpen: true,
  sessions: ['上午', '下午'].map((name) => ({
    id: name, name, startAt, endAt, qualification,
    positions: [{ id: 'p', name: '引导岗', qualification, attendanceRoleCode: 'member' }],
  })),
  myInvitations: [{ invitationId: 'inv', status: 'pending', expiresAt: startAt }],
  formVersion: 1,
  registrationForm: { version: 1, fields: [
    { fieldCode: '1', typeCode: 'confirmation', label: '已读须知', required: true, sortOrder: 5 },
    { fieldCode: 'topics', typeCode: 'multi_choice', label: '议题', sortOrder: 3, maxSelections: 1,
      options: [{ value: 'a', label: '绳索' }, { value: 'b', label: '担架' }] },
    { fieldCode: 'note', typeCode: 'long_text', label: '备注', sortOrder: 4 },
    { fieldCode: 'proof', typeCode: 'file', label: '证明', required: true, sortOrder: 2 },
    { fieldCode: '9', typeCode: 'single_choice', label: '尺码', required: true, sortOrder: 1,
      options: [{ value: 'm', label: '中码' }, { value: 'l', label: '大码' }] },
  ] },
};

// 请求对照走本版真实写入 hook 和生成客户端，仅在传输边界截住合成请求。
const capture = vi.fn((_request: FetchRequest) => {
  return Promise.resolve({ code: 0, message: '', data: { registrationId: 'synthetic' } });
});
vi.mock('@/api/transport', async (importOriginal) => ({
  ...await importOriginal<typeof TransportModule>(),
  transport: () => ({ json: capture }),
}));

vi.mock('@/auth/session', () => ({ useMe: () => ({ userId: 'member' }) }));
vi.mock('@/features/ledger/InsurancesPage', () => ({ default: () => null }));
vi.mock('@/features/activities/api', () => ({
  useActivityDetail: () => ({ data: activity }),
  useMyActivity: () => ({}),
  useRegistrationInsurance: () => ({}),
  useSubmitRegistration: () => ({ mutate: submit }),
  useAcceptInvitation: () => ({ mutate: accept }),
  useCreateUploadSession: () => ({ mutateAsync: async () => ({
    id: 'upload', token: 'synthetic', formVersion: 1, expiresAt: startAt,
  }) }),
  useUploadRegistrationFile: () => ({ mutateAsync: async () => ({ originalName: '附件.pdf', size: 3 }) }),
}));

// jsdom 缺少滚动方法。只记实际接收元素和参数，不改变焦点或布局。
beforeEach(() => {
  const prototype = Element.prototype;
  if (typeof prototype.scrollIntoView === 'function') return;
  const original = Object.getOwnPropertyDescriptor(prototype, 'scrollIntoView');
  Object.defineProperty(prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value(this: Element, ...args: Parameters<Element['scrollIntoView']>) {
      console.info('scrollIntoView', {
        tag: this.tagName, id: this.id, className: this.className,
        label: this.matches('label') ? this.textContent : undefined,
        args,
      });
    },
  });
  return () => {
    if (original) Object.defineProperty(prototype, 'scrollIntoView', original);
    else Reflect.deleteProperty(prototype, 'scrollIntoView');
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(invited: boolean) {
  const router = createMemoryRouter([
    { path: '/activities/:activityId/register', element: <RegisterPage /> },
    { path: '/my/registrations/:id', element: <p>合成报名回执</p> },
  ], {
    initialEntries: ['/activities/demo/register' + (invited ? '?invitation=inv' : '')],
  });
  render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
  return screen.getByRole('button', { name: invited ? '接受邀请并提交报名' : '提交报名' });
}

it.each([false, true])('按显示顺序纠错，隐藏岗位不再拦截，保留附件并只写一次，邀请=%s', async (invited) => {
  const button = mount(invited);
  const send = () => fireEvent.click(button);
  const morning = screen.getByLabelText(/上午/);
  const afternoon = screen.getByLabelText(/下午/);
  send();
  expect(morning).toHaveFocus();
  fireEvent.click(afternoon);
  send();
  expect(screen.getByLabelText(/引导岗/)).toHaveFocus();
  fireEvent.click(afternoon);
  expect(screen.queryByLabelText(/引导岗/)).toBeNull();
  fireEvent.click(morning);
  fireEvent.click(screen.getByLabelText(/引导岗/));
  send();
  expect(screen.getByLabelText('中码')).toHaveFocus();
  fireEvent.click(screen.getByText('中码'));
  expect(screen.getByLabelText('大码')).not.toBeChecked();
  send();
  const file = screen.getByLabelText(/选择文件/);
  expect(file).toHaveFocus();
  fireEvent.change(file, { target: { files: [new File(['abc'], '附件.pdf', { type: 'application/pdf' })] } });
  await screen.findByText('附件.pdf');
  fireEvent.click(screen.getByText('绳索'));
  expect(screen.getByLabelText('担架')).toBeDisabled();
  fireEvent.click(screen.getByText('绳索'));
  expect(screen.getByLabelText('担架')).toBeEnabled();
  const note = screen.getByLabelText('备注');
  fireEvent.change(note, { target: { value: '自行到场' } });
  const confirm = screen.getByLabelText('已读须知');
  for (let attempt = 0; attempt < 2; attempt++) {
    send();
    expect(confirm).toHaveFocus();
    expect(screen.getByText('请确认「已读须知」')).toBeVisible();
  }
  expect(note).toHaveValue('自行到场');
  expect(screen.getByText('附件.pdf')).toBeVisible();
  expect(submit).not.toHaveBeenCalled();
  expect(accept).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  send();
  send();
  expect(invited ? submit : accept).not.toHaveBeenCalled();
  const write = invited ? accept : submit;
  expect(write).toHaveBeenCalledTimes(1);
  const input = write.mock.calls[0][0];
  if (invited) expect(input.invitationId).toBe('inv');
  const body = invited ? input.body : input;
  expect(body.answers).not.toContainEqual(expect.objectContaining({ fieldCode: 'topics' }));
  expect(body).toMatchObject({
    preferences: [{ sessionId: '上午', positionIds: ['p'] }],
    answers: [
      { fieldCode: '9', value: 'm' }, { fieldCode: 'proof', uploadSessionId: 'upload' },
      { fieldCode: 'note', value: '自行到场' }, { fieldCode: '1', value: true },
    ],
  });
});

// 独立于首错焦点用例，原版也必须走到纠正后有效提交。
it.each([false, true])('漏填不写，补齐后核对完整请求，邀请=%s', async (invited) => {
  const original = await vi.importActual<typeof activityApi>('@/features/activities/api');
  vi.spyOn(activityApi, 'useSubmitRegistration').mockImplementation(original.useSubmitRegistration);
  vi.spyOn(activityApi, 'useAcceptInvitation').mockImplementation(original.useAcceptInvitation);
  const button = mount(invited);
  fireEvent.click(screen.getByLabelText(/上午/));
  fireEvent.click(screen.getByLabelText(/引导岗/));
  fireEvent.click(screen.getByText('中码'));
  fireEvent.change(screen.getByLabelText(/选择文件/), {
    target: { files: [new File(['abc'], '附件.pdf', { type: 'application/pdf' })] },
  });
  await screen.findByText('附件.pdf');
  fireEvent.click(screen.getByText('绳索'));
  expect(screen.getByLabelText('绳索')).toBeChecked();
  fireEvent.click(screen.getByText('绳索'));
  expect(screen.getByLabelText('绳索')).not.toBeChecked();
  fireEvent.change(screen.getByLabelText('备注'), { target: { value: '自行到场' } });
  await act(async () => { fireEvent.click(button); });
  expect(screen.getByText('请确认「已读须知」')).toBeVisible();
  expect(capture).not.toHaveBeenCalled();
  expect(screen.getByText('附件.pdf')).toBeVisible();
  fireEvent.click(screen.getByLabelText('已读须知'));
  fireEvent.click(button);
  await screen.findByText('合成报名回执');
  expect(capture).toHaveBeenCalledTimes(1);
  const request = capture.mock.calls[0][0];
  expect(request).toStrictEqual({
    method: 'POST',
    path: invited ? '/api/app/v1/my/activity-invitations/inv/accept' : '/api/app/v1/activities/demo/registrations',
    body: {
      operationKey: expect.stringMatching(/.+/),
      formVersion: 1,
      preferences: [{ sessionId: '上午', positionIds: ['p'] }],
      answers: [
        { fieldCode: '9', value: 'm' }, { fieldCode: 'proof', uploadSessionId: 'upload' },
        { fieldCode: 'note', value: '自行到场' }, { fieldCode: '1', value: true },
      ],
    },
  });
  const body = request.body as { answers: unknown[] };
  expect(body.answers).not.toContainEqual(expect.objectContaining({ fieldCode: 'topics' }));
  console.info('registration-request', JSON.stringify({ ...request, body: { ...body, operationKey: '[key]' } }));
});

it.each([[640, 376], [844, 602]])('备注聚焦后可视高度从 %i 缩短再恢复', (height, top) => {
  const viewport = Object.assign(new EventTarget(), { height, offsetTop: 0 });
  vi.stubGlobal('visualViewport', viewport);
  vi.stubGlobal('innerHeight', height);
  const scroll = vi.fn<(options: ScrollToOptions) => void>();
  vi.stubGlobal('scrollBy', scroll);
  mount(false);
  const note = screen.getByLabelText('备注');
  vi.spyOn(note, 'getBoundingClientRect').mockReturnValue(new DOMRect(16, top, 300, 121));
  note.focus();
  fireEvent.change(note, { target: { value: '集合点见' } });
  scroll.mockClear();
  viewport.height -= 235;
  viewport.dispatchEvent(new Event('resize'));
  expect(scroll).toHaveBeenCalledOnce();
  const movement = scroll.mock.calls[0][0];
  expect(top + 121 - Number(movement.top)).toBeLessThanOrEqual(viewport.height);
  expect(top - Number(movement.top)).toBeGreaterThanOrEqual(64);
  viewport.height = height;
  viewport.dispatchEvent(new Event('resize'));
  expect(note.closest('form')?.style.paddingBottom).toBe('0px');
  expect(note).toHaveFocus();
  expect(note).toHaveValue('集合点见');
});

it.each([
  { header: 52, start: 56, bottom: 326 },
  { header: 60, start: -44, bottom: 342 },
])('岗位报错保留勾选顺序与场次标题的空间，顶栏 $header', ({ header, start, bottom }) => {
  const scroll = vi.fn<(options: ScrollToOptions) => void>();
  vi.stubGlobal('scrollBy', scroll);
  vi.stubGlobal('innerHeight', 640);
  const button = mount(false);
  fireEvent.click(screen.getByLabelText(/上午/));
  const position = screen.getByLabelText(/引导岗/);
  const measure = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('header')) return new DOMRect(0, 0, 360, header);
    if (this.id === 'registration-preference-error') return new DOMRect(16, start, 328, 44);
    if (this === position.closest('label')) return new DOMRect(32, bottom - 60, 296, 60);
    return measure.call(this);
  });
  fireEvent.click(button);
  expect(position).toHaveFocus();
  const message = screen.getByText('请为「上午」选择岗位');
  expect(message).not.toHaveClass('sticky');
  expect(scroll).toHaveBeenCalledOnce();
  const offset = Number(scroll.mock.calls[0][0].top);
  expect(start - offset).toBeGreaterThan(header);
  expect(bottom - offset).toBeLessThan(640);
});
