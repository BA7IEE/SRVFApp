import React from 'react';
import { render, cleanup } from '@testing-library/react';
import { MemoryRouter, matchRoutes } from 'react-router-dom';
import { afterEach, expect, test } from 'vitest';
import type { AppMyActivityListItemDto } from '@/api/generated/app/types';
import { MyActivityItem } from '@/features/activities/components/MyActivityItem';
import { routes } from '@/app/router';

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
