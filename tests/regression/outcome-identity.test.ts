import React from 'react';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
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
  vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail').mockResolvedValue(envelope({ activity: { id: 'synthetic', statusCode: 'completed', title: 'synthetic activity' } }));
  vi.spyOn(api.app, 'AppManagedActivitiesControllerGetOutcomeReport').mockResolvedValue(envelope({ activityStatusCode: 'completed', metricRequirementCode: 'required', metricSelectionRevision: 1 }));
  vi.spyOn(api.app, 'AppManagedActivityOutcomeFinalizationsControllerGet').mockResolvedValue(envelope(null));
  vi.spyOn(api.app, 'AppManagedActivityMetricsControllerGet').mockResolvedValue(envelope({ metricSetName: 'synthetic set', metricSetPointer: { id: detail.metricSetVersionId }, selectable: true }));
  vi.spyOn(api.app, 'AppManagedActivityOutcomesControllerList').mockResolvedValue(envelope({ items: [detail], total: 1, page: 1, pageSize: 20 }));
  let releaseDetail: () => void = () => undefined;
  const pendingDetail = new Promise<never>((resolve) => { releaseDetail = () => resolve(envelope(detail)); });
  vi.spyOn(api.app, 'AppManagedActivityOutcomesControllerGet').mockReturnValue(pendingDetail);
  vi.spyOn(api.app, 'AppManagedActivityOutcomesControllerEntryContext').mockResolvedValue(envelope({
    metricSetVersionId: detail.metricSetVersionId,
    metricSetDefinitionHash: detail.metricSetDefinitionHash,
    expectedRevision: detail.revision,
    definitions: [{ metricDefinitionId: metricId, definition, required: true }],
  }));
  vi.spyOn(api.app, 'AppManagedActivityMetricCandidatesControllerList').mockResolvedValue(envelope({ calculationStatus: 'read_only', candidates: [], rules: [] }));
  const record = vi.spyOn(api.app, 'AppManagedActivityOutcomesControllerRecord').mockResolvedValue(envelope({}));
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const ui = render(React.createElement(QueryClientProvider, { client },
    React.createElement(MemoryRouter, { initialEntries: ['/manage/activities/synthetic/outcomes'] },
      React.createElement(Routes, null, React.createElement(Route, { path: '/manage/activities/:activityId/outcomes', element: React.createElement(OutcomesPage) })))));
  await ui.findByText('还没有草稿');
  expect(ui.queryByRole('button', { name: '录入草稿' })).not.toBeInTheDocument();
  releaseDetail();
  fireEvent.click(await ui.findByRole('button', { name: '重新录入' }));
  const sheet = within(ui.getByRole('dialog', { name: '重新录入' }));
  const input = sheet.getByLabelText(/synthetic rescued people（人）/) as HTMLInputElement;
  expect(input.value).toBe('12');
  fireEvent.change(input, { target: { value: '13' } });
  fireEvent.click(sheet.getByRole('button', { name: '保存草稿' }));
  await waitFor(() => expect(record).toHaveBeenCalledTimes(1));
  const values = record.mock.calls[0][1].values;
  expect(values[0]).toEqual({ metricDefinitionId: metricId, value: 13, evidenceAttachmentIds: [evidenceId] });
});

test('a completed outcome can be confirmed by a current owner without record permission', async () => {
  const metricId = 'scope-confirm-metric';
  const evidenceId = 'scope-confirm-evidence';
  const definition = { schemaVersion: 1, code: 'completed', version: 1, name: '合成成果',
    configuration: { kindCode: 'boolean', unit: null } };
  const detail = { outcomeRevisionId: 'scope-confirm-draft', activityId: 'synthetic', revision: 1,
    metricSetVersionId: 'scope-confirm-set', metricSetDefinitionHash: 'a'.repeat(64), statusCode: 'draft',
    priorRevisionId: null, createdAt: '2026-12-06T01:00:00Z', values: [{ valueRevisionId: 'scope-confirm-value',
      metricDefinitionId: metricId, definition, value: false, sourceCode: 'manual', evidence: [{ attachmentId: evidenceId, sortOrder: 0 }] }] };
  vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail').mockResolvedValue(envelope({ activity: { id: 'synthetic', statusCode: 'completed', title: 'synthetic activity' } }));
  vi.spyOn(api.app, 'AppManagedActivitiesControllerGetOutcomeReport').mockResolvedValue(envelope({ activityStatusCode: 'completed', metricRequirementCode: 'required', metricSelectionRevision: 1, actions: { canConfirm: true, canCorrect: false } }));
  vi.spyOn(api.app, 'AppManagedActivityOutcomeFinalizationsControllerGet').mockResolvedValue(envelope(null));
  vi.spyOn(api.app, 'AppManagedActivityMetricsControllerGet').mockResolvedValue(envelope({ metricSetName: 'synthetic set' }));
  vi.spyOn(api.app, 'AppManagedActivityOutcomesControllerList').mockResolvedValue(envelope({ items: [detail], total: 1, page: 1, pageSize: 20 }));
  vi.spyOn(api.app, 'AppManagedActivityOutcomesControllerGet').mockResolvedValue(envelope(detail));
  vi.spyOn(api.app, 'AppManagedActivityOutcomesControllerEntryContext').mockRejectedValue(new ApiError({
    status: 404, code: 20188, message: '没有录入授权',
  }));
  vi.spyOn(api.app, 'AppManagedActivityMetricCandidatesControllerList').mockResolvedValue(envelope({ calculationStatus: 'read_only', candidates: [], rules: [] }));
  const confirm = vi.spyOn(api.app, 'AppManagedActivityOutcomeFinalizationsControllerConfirm').mockResolvedValue(envelope({}));
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const ui = render(React.createElement(QueryClientProvider, { client },
    React.createElement(MemoryRouter, { initialEntries: ['/manage/activities/synthetic/outcomes'] },
      React.createElement(Routes, null, React.createElement(Route, { path: '/manage/activities/:activityId/outcomes', element: React.createElement(OutcomesPage) })))));
  expect(await ui.findByRole('button', { name: '重新录入' })).toBeDisabled();
  expect(ui.queryByRole('button', { name: /添加.+证据图片/ })).toBeNull();
  fireEvent.click(ui.getByRole('button', { name: '确认成果' }));
  const dialog = within(ui.getByRole('dialog', { name: '确认成果' }));
  fireEvent.click(dialog.getByRole('button', { name: '确认成果' }));
  await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
  expect(confirm.mock.calls[0][1].values).toEqual([
    { metricDefinitionId: metricId, sourceKind: 'manual', sourceValueId: 'scope-confirm-value', evidenceAttachmentIds: [evidenceId] },
  ]);
});

test('first outcome draft uses the selected set and preserves false, zero and exact decimal values', async () => {
  const metricSetVersionId = 'synthetic-selected-set';
  const metricSetDefinitionHash = 'b'.repeat(64);
  const definitions = [
    { metricDefinitionId: 'integer-id', required: true, definition: { schemaVersion: 1, code: 'count', version: 1, name: '服务人次',
      configuration: { kindCode: 'non_negative_integer', minimum: 0, maximum: 1000, unit: '人' } } },
    { metricDefinitionId: 'boolean-id', required: true, definition: { schemaVersion: 1, code: 'weather', version: 1, name: '恶劣天气',
      configuration: { kindCode: 'boolean', unit: null } } },
    { metricDefinitionId: 'decimal-id', required: true, definition: { schemaVersion: 1, code: 'water', version: 1, name: '水量',
      configuration: { kindCode: 'non_negative_decimal', minimum: '0', maximum: '1000', scale: 2, unit: '升' } } },
    { metricDefinitionId: 'choice-id', required: false, definition: { schemaVersion: 1, code: 'method', version: 1, name: '救援方式',
      configuration: { kindCode: 'single_choice', unit: null, options: [{ code: 'rope', label: '绳索' }] } } },
  ];
  vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail').mockResolvedValue(envelope({ activity: { id: 'synthetic', statusCode: 'published', title: '测试活动' } }));
  vi.spyOn(api.app, 'AppManagedActivitiesControllerGetOutcomeReport').mockResolvedValue(envelope({
    activityStatusCode: 'published', metricRequirementCode: 'required', metricSelectionRevision: 1,
  }));
  vi.spyOn(api.app, 'AppManagedActivityOutcomeFinalizationsControllerGet').mockResolvedValue(envelope(null));
  vi.spyOn(api.app, 'AppManagedActivityMetricsControllerGet').mockResolvedValue(envelope({ metricSetName: '测试指标集' }));
  vi.spyOn(api.app, 'AppManagedActivityOutcomesControllerList').mockResolvedValue(envelope({
    items: [], total: 0, page: 1, pageSize: 20,
  }));
  const previous = vi.spyOn(api.app, 'AppManagedActivityOutcomesControllerGet');
  vi.spyOn(api.app, 'AppManagedActivityOutcomesControllerEntryContext').mockResolvedValue(envelope({
    metricSetVersionId, metricSetDefinitionHash, expectedRevision: 0, definitions,
  }));
  vi.spyOn(api.app, 'AppManagedActivityMetricCandidatesControllerList').mockResolvedValue(envelope({
    calculationStatus: 'read_only', candidates: [], rules: [],
  }));
  const record = vi.spyOn(api.app, 'AppManagedActivityOutcomesControllerRecord').mockResolvedValue(envelope({}));
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const ui = render(React.createElement(QueryClientProvider, { client },
    React.createElement(MemoryRouter, { initialEntries: ['/manage/activities/synthetic/outcomes'] },
      React.createElement(Routes, null, React.createElement(Route, { path: '/manage/activities/:activityId/outcomes', element: React.createElement(OutcomesPage) })))));
  fireEvent.click(await ui.findByRole('button', { name: '录入草稿' }));
  const sheet = within(ui.getByRole('dialog', { name: '录入草稿' }));
  fireEvent.change(sheet.getByLabelText(/服务人次（人）/), { target: { value: '0' } });
  fireEvent.change(sheet.getByRole('combobox', { name: /恶劣天气/ }), { target: { value: 'false' } });
  fireEvent.change(sheet.getByLabelText(/水量（升）/), { target: { value: '01.20' } });
  expect(sheet.getByLabelText('救援方式')).toBeInTheDocument();
  fireEvent.click(sheet.getByRole('button', { name: '保存草稿' }));
  await waitFor(() => expect(record).toHaveBeenCalledOnce());
  expect(previous).not.toHaveBeenCalled();
  expect(record.mock.calls[0][1]).toMatchObject({
    expectedRevision: 0, metricSetVersionId, metricSetDefinitionHash,
    values: [
      { metricDefinitionId: 'integer-id', value: 0, evidenceAttachmentIds: [] },
      { metricDefinitionId: 'boolean-id', value: false, evidenceAttachmentIds: [] },
      { metricDefinitionId: 'decimal-id', value: '1.2', evidenceAttachmentIds: [] },
    ],
  });
});
