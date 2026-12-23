import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import type { AppManagedActivityProjectionDto } from '@/api/generated/app/types';
import type * as SetupApi from '@/features/manage/setup-api';
import { PositionSheet, SessionSheet } from '@/features/manage/ActivitySetupPage';
import { toast, ToastViewport } from '@/ui';

vi.mock('@/features/manage/setup-api', async (importOriginal) => ({
  ...(await importOriginal<typeof SetupApi>()),
  useLeaderOptions: () => ({ data: [] }),
}));

afterEach(() => {
  document.querySelectorAll('[aria-live="polite"] button').forEach((button) => fireEvent.click(button));
  cleanup();
  vi.restoreAllMocks();
});

const times = { startAt: '2026-12-19T03:00:00Z', endAt: '2026-12-19T04:00:00Z' };
const activity = {
  ...times,
  location: '合成地点',
  locationLongitude: 114.2,
  locationLatitude: 22.5,
  isOnline: false,
} as AppManagedActivityProjectionDto;
const session = { ...times, sessionId: 's01', name: '第一场', locationRequired: false, radiusMeters: null };

function Draft({ position }: { position: boolean }) {
  const [open, setOpen] = useState(true);
  const props = { activityId: 'a01', activity, onClose: () => setOpen(false) };
  if (!open) return null;
  return position
    ? <PositionSheet {...props} session={session} position={null} />
    : <SessionSheet {...props} session={null} />;
}

it.each(['场次', '岗位'])('%s 重名改正后不叠加上一次失败的提示', async (noun) => {
  const position = noun === '岗位';
  const conflict = '同名' + noun;
  const method = position
    ? 'AppManagedActivitiesControllerCreateSessionPosition'
    : 'AppManagedActivitiesControllerCreateSession';
  const save = vi.spyOn(api.app, method)
    .mockRejectedValueOnce(new ApiError({
      status: 409, code: position ? 20138 : 20132, message: conflict, method: 'POST',
      path: '/api/app/v1/my/managed-activities/a01/sessions' + (position ? '/s01/positions' : ''),
    }))
    .mockResolvedValueOnce({ code: 0, data: {}, message: 'ok' } as never);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Draft position={position} />
      <ToastViewport />
    </QueryClientProvider>,
  );
  const dialog = within(screen.getByRole('dialog', { name: '新增' + noun }));
  const name = dialog.getByLabelText(new RegExp(noun + '名称'));
  const code = dialog.getByLabelText(new RegExp(noun + '编号'));
  fireEvent.change(name, { target: { value: '原名' } });
  fireEvent.change(code, { target: { value: 'example02' } });
  act(() => { toast.info('独立的提示'); });
  const submit = dialog.getByRole('button', { name: '新增' + noun });
  fireEvent.click(submit);
  expect(await screen.findByText(conflict)).toBeVisible();
  expect(name).toHaveValue('原名');
  expect(code).toHaveValue('example02');
  fireEvent.change(name, { target: { value: '新名称' } });
  fireEvent.click(submit);
  expect(await screen.findByText(noun + '已新增')).toBeVisible();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(save).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(conflict)).toBeNull();
  expect(screen.getByText('独立的提示')).toBeVisible();
});
