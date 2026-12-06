import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { TimePolicyPublishWarning } from '@/features/manage/TimePolicyPublishWarning';

function show(checking: boolean, error: boolean, revision?: number) {
  return render(
    <MemoryRouter>
      <TimePolicyPublishWarning checking={checking} error={error} revision={revision} setupPath="/manage/activities/a/setup" onClose={vi.fn()} />
    </MemoryRouter>,
  );
}

describe('发布前时长政策提示', () => {
  it('未配置时提醒分类结算后果并提供设置入口', () => {
    show(false, false, 0);
    expect(screen.getByText(/尚未选择时长政策/)).toHaveTextContent('可能无法完成分类时长结算');
    expect(screen.getByRole('link', { name: '打开活动设置，选择「政策」' })).toHaveAttribute('href', '/manage/activities/a/setup');
  });
  it('核对失败时说明不能判断，不冒称未配置或通过', () => {
    show(false, true);
    expect(screen.getByText(/暂时无法核对时长政策/)).toBeInTheDocument();
    expect(screen.queryByText(/尚未选择时长政策/)).not.toBeInTheDocument();
  });
  it('已选政策仍提醒检查场次覆盖，不声称发布验收通过', () => {
    show(false, false, 1);
    expect(screen.getByText(/请确认时长政策覆盖所有场次和岗位/)).toBeInTheDocument();
  });
});
