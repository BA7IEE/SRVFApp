import React from 'react';
import { render, cleanup } from '@testing-library/react';
import { MemoryRouter, matchRoutes } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import type { AppActivityFeedbackResponseDto, AppMyActivityListItemDto } from '@/api/generated/app/types';
import { ApiError } from '@/api/errors';
import FeedbackPage from '@/features/activities/FeedbackPage';
import { useActivityFeedback } from '@/features/activities/api';
import { MyActivityItem } from '@/features/activities/components/MyActivityItem';
import { routes } from '@/app/router';

vi.mock('@/features/activities/api', () => ({
  useActivityFeedback: vi.fn(),
  useMyActivity: () => ({ data: null }),
  useUpsertFeedback: () => ({ mutate: vi.fn(), isPending: false }),
}));

afterEach(cleanup);

test('completed activity feedback link matches the registered feedback page', () => {
  const item = {
    activityId: 'synthetic-completed-activity', myRegistrationId: 'synthetic-registration',
    title: 'Synthetic completed activity', activityTypeCode: 'training',
    startAt: '2026-12-01T00:00:00.000Z', endAt: '2026-12-01T01:00:00.000Z',
    location: 'Synthetic location', myRegistrationStatusCode: 'pass', statusCode: 'completed',
  } as AppMyActivityListItemDto;
  const page = render(React.createElement(MemoryRouter, null,
    React.createElement(MyActivityItem, { item })));
  const link = page.getByRole('link', { name: '评价活动' });
  const href = link.getAttribute('href');
  expect(href).toBe('/my/activities/synthetic-completed-activity/feedback');
  const actual = matchRoutes(routes, href!);
  expect(actual?.at(-1)?.route.path).toBe('my/activities/:activityId/feedback');
});

function renderFeedback(data?: AppActivityFeedbackResponseDto, error?: ApiError) {
  vi.mocked(useActivityFeedback).mockReturnValue({
    data, error, isPending: false, isError: !!error, refetch: vi.fn(),
  } as unknown as ReturnType<typeof useActivityFeedback>);
  return render(React.createElement(MemoryRouter, null, React.createElement(FeedbackPage)));
}

const reportingWindow = (hoursFromNow: number) => new Date(Date.now() + hoursFromNow * 3600000).toISOString();

test('open feedback window and current eligibility are presented independently', () => {
  const screen = renderFeedback({ feedback: null, canSubmit: false, windowClosesAt: reportingWindow(24) });
  expect(screen.getByText(/评价窗口开放到/)).toBeTruthy();
  expect(screen.getByText('你没有这次活动的有效到场结算记录，暂不能评价。')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '提交评价' })).toBeNull();
  expect(screen.queryByText(/评价窗口已于/)).toBeNull();
});

test('historical feedback remains readable after settlement eligibility is corrected', () => {
  const timestamp = reportingWindow(-24);
  const screen = renderFeedback({
    feedback: {
      rating: 4,
      comment: '评价原文',
      createdAt: timestamp,
      updatedAt: timestamp,
      eligibilityCorrected: true,
    },
    canSubmit: false,
    windowClosesAt: reportingWindow(24),
  });
  expect(screen.getByText(/评价窗口开放到/)).toBeTruthy();
  expect(screen.getByText('评价原文')).toBeTruthy();
  expect(screen.getByText('结算更正后，你已不具备评价资格。原评价仍保留。')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '保存修改' })).toBeNull();
});

test('closed feedback window does not imply there was no attendance', () => {
  const screen = renderFeedback({ feedback: null, canSubmit: false, windowClosesAt: reportingWindow(-24) });
  expect(screen.getByText(/评价窗口已于/)).toBeTruthy();
  expect(screen.getByText('本次活动的评价窗口已关闭，无法提交评价。')).toBeTruthy();
  expect(screen.queryByText(/没有这次活动的有效到场结算记录/)).toBeNull();
});

test.each([
  [409, 35030, '活动结算完成并正式完结后，有有效到场记录的队员可以在评价期内提交评价。'],
  [404, 20001, '找不到这场活动的评价信息。'],
])('feedback absence uses the observed service status (%s, %s)', (status, code, description) => {
  const screen = renderFeedback(undefined, new ApiError({ status, code, message: '当前不可评价' }));
  expect(screen.getByText(description)).toBeTruthy();
  expect(screen.getByRole('link', { name: '回到我的活动' })).toBeTruthy();
  expect(screen.queryByText(/7 天/)).toBeNull();
});
