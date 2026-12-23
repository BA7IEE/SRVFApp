import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import { usePunch, useSubmitRegistration } from '@/features/activities/api';
import { ToastViewport } from '@/ui/Toast';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test('does not duplicate inline punch errors in the global toast while other operations retain it', async () => {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const oldCode = new ApiError({ code: 22085, status: 409, message: '二维码凭证已作废' });
  const registrationError = new ApiError({ code: 21037, status: 409, message: '报名信息不完整' });
  vi.spyOn(api.app, 'AppActivityPunchesControllerCheckIn').mockRejectedValue(oldCode);
  vi.spyOn(api.app, 'AppActivityPunchesControllerCheckOut').mockRejectedValue(oldCode);
  vi.spyOn(api.app, 'AppActivityRegistrationsControllerSubmit').mockRejectedValue(registrationError);
  render(<ToastViewport />);
  const mutations = renderHook(() => ({
    punch: usePunch('activity-1', 'session-1'),
    signup: useSubmitRegistration('activity-1'),
    inlineSignup: useSubmitRegistration('activity-1', { showErrorToast: false }),
  }), { wrapper });

  await act(async () => {
    const command = { qrToken: 'fixture', eventKey: 'fixture-event' };
    await expect(mutations.result.current.punch.checkIn.mutateAsync(command)).rejects.toBe(oldCode);
    await expect(mutations.result.current.punch.checkOut.mutateAsync(command)).rejects.toBe(oldCode);
  });
  expect(screen.queryByText('二维码凭证已作废')).not.toBeInTheDocument();

  const registration = { operationKey: 'fixture-signup', formVersion: null, answers: [], preferences: [] };
  await act(async () => {
    await expect(mutations.result.current.inlineSignup.mutateAsync(registration)).rejects.toBe(registrationError);
  });
  expect(screen.queryByText('报名表有内容需要修改')).not.toBeInTheDocument();

  await act(async () => {
    await expect(mutations.result.current.signup.mutateAsync(registration)).rejects.toBe(registrationError);
  });
  expect(screen.getByText('报名表有内容需要修改')).toBeVisible();
  client.clear();
});
