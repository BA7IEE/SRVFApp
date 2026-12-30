import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import { RegistrationField, type FieldValue } from '@/features/activities/components/RegistrationForm';
import { toast } from '@/ui/Toast';

function Proof() {
  const [value, setValue] = useState<FieldValue>(null);
  return (
    <RegistrationField
      field={{
        fieldCode: 'proof', typeCode: 'file', label: '报名附件', required: true,
        visibilityCode: 'self_and_registration_staff', exportable: false, sortOrder: 1,
      }}
      activityId="activity"
      guard={{ version: 1, recheck: async () => true, invalidate: vi.fn(), onBusy: vi.fn() }}
      value={value}
      onChange={setValue}
    />
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each(['会话', '文件', '拒绝'])('报名附件%s失败仅在原题说明，重新选择成功后清除', async (step) => {
  const alert = vi.spyOn(toast, 'error').mockImplementation(() => {});
  const token = crypto.randomUUID();
  const create = vi.spyOn(api.app, 'AppRegistrationUploadSessionsControllerCreate')
    .mockResolvedValue({ data: { id: 's2', token, formVersion: 1, expiresAt: '2031-01-01T00:00:00Z' } } as never);
  const upload = vi.spyOn(api, 'form')
    .mockResolvedValue({ data: { originalName: '重选.pdf', size: 1 } } as never);
  const rejection = step === '拒绝';
  const failure = new ApiError({
    status: rejection ? 400 : 0, code: rejection ? 99123 : 0, method: 'POST',
    message: rejection ? '不接受此类附件' : '网络中断',
  });
  if (step === '会话') create.mockRejectedValueOnce(failure);
  else upload.mockRejectedValueOnce(failure);
  const pick = (name: string) => fireEvent.change(document.querySelector('input[type=file]')!, {
    target: { files: [new File(['x'], name, { type: 'application/pdf' })] },
  });
  render(<QueryClientProvider client={new QueryClient()}><Proof /></QueryClientProvider>);
  pick('首次.pdf');
  const hint = rejection ? failure.message : '未收到附件上传结果，请重新选择文件。';
  expect(await screen.findByText(hint)).toBeVisible();
  expect(alert).not.toHaveBeenCalled();
  expect(upload).toHaveBeenCalledTimes(step === '会话' ? 0 : 1);
  pick('重选.pdf');
  expect(await screen.findByText('重选.pdf')).toBeVisible();
  expect(screen.queryByText(hint)).not.toBeInTheDocument();
  expect(create).toHaveBeenCalledTimes(2);
  expect(upload.mock.lastCall?.[1].get('token')).toBe(token);
  expect(upload).toHaveBeenCalledTimes(step === '会话' ? 1 : 2);
  expect(alert).not.toHaveBeenCalled();
});
