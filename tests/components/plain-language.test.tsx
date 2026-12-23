import { afterEach, it, expect, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ApiError, errorMessage } from '@/api/errors';
import { ErrorBoundary } from '@/app/ErrorBoundary';
import { describePunchError } from '@/features/activities/components/punch-errors';
import { describeRegistrationError } from '@/features/activities/components/registration-errors';
import { labelOf, metricSetLabel } from '@/lib/labels';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('已知业务码优先，不拿原始提示覆盖中文说明和下一步', () => {
  const raw = 'validation error: activityId must be a string';
  expect(describePunchError(new ApiError({ status: 404, code: 22084, message: raw }))).toMatchObject({
    message: '这张二维码无效', rescan: true,
  });
  expect(describeRegistrationError(new ApiError({ status: 409, code: 21032, message: raw }))).toMatchObject({
    message: '名额已满', section: 'preferences',
  });
  expect(errorMessage(new ApiError({ status: 429, code: 42900, message: raw }))).toBe('操作太频繁，请稍后再试');
});

it.each(['property code should not exist', '密码不正确 HTTP 400', '哈希链无效', '内部编号 87429878', '姓名字段校验失败'])('不展示技术提示 %s', (message) => {
  expect(errorMessage(new ApiError({status: 400, code: 40000, message}))).toBe('填写的内容有误，请检查后再提交');
  expect(errorMessage(new Error(message))).toBe('操作未完成，请稍后再试');
});

it('保留可操作的中文校验提示，未知选项和旧模板名称有中文显示', () => {
  expect(errorMessage(new ApiError({status: 400, code: 40000, message: '标题不能为空'}))).toBe('标题不能为空');
  expect(labelOf({}, 'SOMETHING_NEW')).toBe('暂未识别');
  expect(metricSetLabel('培训成果指标集')).toBe('培训成果统计项目');
});

it('页面出错时提供恢复入口，将原始错误收起', () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  function Broken(): never { throw new Error('unexpected rendering failure'); }
  render(<ErrorBoundary><Broken /></ErrorBoundary>);
  expect(screen.getByRole('button', { name: '重试' })).toBeVisible();
  const diagnostic = screen.getByText('unexpected rendering failure');
  expect(diagnostic).not.toBeVisible();
  fireEvent.click(screen.getByText('技术详情（仅排查用）'));
  expect(diagnostic).toBeVisible();
});
