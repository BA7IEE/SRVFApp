import React from 'react';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '@/api/client';
import OutcomesPage from '@/features/outcomes/OutcomesPage';

let client: QueryClient;
afterEach(() => { cleanup(); client?.clear(); vi.restoreAllMocks(); });
const envelope = (data: unknown) => ({ code: 0, data, message: 'ok' }) as never;

test('outcome edit preserves the immutable metric ID and existing evidence', async () => {
  const metricId = '11111111-1111-4111-8111-111111111111';
  const evidenceId = '22222222-2222-4222-8222-222222222222';
  const definition = { schemaVersion: 1, code: 'rescued_people', version: 1, name: 'synthetic rescued people',
    configuration: { kindCode: 'non_negative_integer', minimum: 0, maximum: 1000, unit: '人' } };
  const detail = { outcomeRevisionId: '33333333-3333-4333-8333-333333333333', activityId: 'synthetic', revision: 1,
    metricSetVersionId: '44444444-4444-4444-8444-444444444444', metricSetDefinitionHash: 'a'.repeat(64), statusCode: 'draft',
    priorRevisionId: null, createdAt: '2026-12-06T01:00:00Z', values: [{ valueRevisionId: '55555555-5555-4555-8555-555555555555',
      metricDefinitionId: metricId, definition, value: 12, sourceCode: 'manual', evidence: [{ attachmentId: evidenceId, sortOrder: 0 }] }] };
  vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail').mockResolvedValue(envelope({ activity: { title: 'synthetic activity' } }));
  vi.spyOn(api.app, 'AppManagedActivitiesControllerGetOutcomeReport').mockResolvedValue(envelope({ activityStatusCode: 'completed', metricRequirementCode: 'required', metricSelectionRevision: 1 }));
  vi.spyOn(api.app, 'AppManagedActivityOutcomeFinalizationsControllerGet').mockResolvedValue(envelope(null));
  vi.spyOn(api.app, 'AppManagedActivityMetricsControllerGet').mockResolvedValue(envelope({ metricSetName: 'synthetic set', metricSetPointer: { id: detail.metricSetVersionId }, selectable: true }));
  vi.spyOn(api.app, 'AppManagedActivityOutcomesControllerList').mockResolvedValue(envelope({ items: [detail], total: 1, page: 1, pageSize: 20 }));
  vi.spyOn(api.app, 'AppManagedActivityOutcomesControllerGet').mockResolvedValue(envelope(detail));
  vi.spyOn(api.app, 'AppManagedActivityMetricCandidatesControllerList').mockResolvedValue(envelope({ calculationStatus: 'read_only', candidates: [], rules: [] }));
  const record = vi.spyOn(api.app, 'AppManagedActivityOutcomesControllerRecord').mockResolvedValue(envelope({}));
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const ui = render(React.createElement(QueryClientProvider, { client },
    React.createElement(MemoryRouter, { initialEntries: ['/manage/activities/synthetic/outcomes'] },
      React.createElement(Routes, null, React.createElement(Route, { path: '/manage/activities/:activityId/outcomes', element: React.createElement(OutcomesPage) })))));
  fireEvent.click(await ui.findByRole('button', { name: '重新录入' }));
  const sheet = within(ui.getByRole('dialog', { name: '重新录入' }));
  const input = sheet.getByLabelText('synthetic rescued people（人）') as HTMLInputElement;
  expect(input.value).toBe('12');
  fireEvent.change(input, { target: { value: '13' } });
  fireEvent.click(sheet.getByRole('button', { name: '保存草稿' }));
  await waitFor(() => expect(record).toHaveBeenCalledTimes(1));
  const values = record.mock.calls[0][1].values;
  expect(values[0]).toEqual({ metricDefinitionId: metricId, value: 13, evidenceAttachmentIds: [evidenceId] });
});
