import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { TimePolicyPublishDialog, TimePolicyPublishWarning, TimePolicySummary } from '@/features/manage/TimePolicyPublishWarning';
import { KeyValue } from '@/ui';

function show(checking: boolean, error: boolean, revision?: number, issueCodes: string[] = []) {
  return render(
    <MemoryRouter>
      <TimePolicyPublishWarning checking={checking} error={error} revision={revision} issueCodes={issueCodes} setupPath="/manage/activities/a/setup" onClose={vi.fn()} />
    </MemoryRouter>,
  );
}

describe('发布前时长规则提示', () => {
  it('发布确认按本次草稿展示部门范围，不承诺向全队公开', () => {
    render(
      <MemoryRouter>
        <TimePolicyPublishDialog
          open
          busy={false}
          checking={false}
          error={false}
          revision={1}
          visibilityCode="department"
          setupPath="/setup"
          onClose={vi.fn()}
          onConfirm={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText(/仅本部门可见/)).toBeVisible();
    expect(screen.queryByText(/全队可见/)).toBeNull();
  });
  it('等待规则读取时不能提交；读取失败明确提示后仍可由发起人决定', () => {
    const confirm = vi.fn();
    const view = render(<MemoryRouter><TimePolicyPublishDialog open busy={false} checking error={false} revision={undefined} setupPath="/setup" onClose={vi.fn()} onConfirm={confirm} /></MemoryRouter>);
    const submit = screen.getByRole('button', { name: '确认提交审核' });
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(confirm).not.toHaveBeenCalled();
    view.rerender(<MemoryRouter><TimePolicyPublishDialog open busy={false} checking={false} error revision={undefined} setupPath="/setup" onClose={vi.fn()} onConfirm={confirm} /></MemoryRouter>);
    expect(screen.getByText(/暂时无法核对时长规则/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认提交审核' }));
    expect(confirm).toHaveBeenCalledOnce();
  });
  it('核对岗位贡献时等待，已确认指定岗位规则时保留草稿并指引编辑', () => {
    const confirm = vi.fn();
    const view = render(
      <MemoryRouter><TimePolicyPublishDialog open busy={false} checking={false} error={false} revision={1}
        issueCodes={[]} contributionReview="checking" setupPath="/setup" onClose={vi.fn()} onConfirm={confirm} /></MemoryRouter>,
    );
    expect(screen.getByText('正在核对岗位贡献分规则…')).toBeInTheDocument();
    const submit = screen.getByRole('button', { name: '确认提交审核' });
    expect(submit).toBeDisabled();
    view.rerender(
      <MemoryRouter><TimePolicyPublishDialog open busy={false} checking={false} error={false} revision={1}
        issueCodes={[]} contributionReview="position-override" setupPath="/setup" onClose={vi.fn()} onConfirm={confirm} /></MemoryRouter>,
    );
    expect(screen.getByText(/将该岗位改为「沿用默认规则」/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '取消' })).toBeEnabled();
    expect(screen.getByRole('link', { name: '打开活动设置，选择「规则」' })).toHaveAttribute('href', '/setup');
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(confirm).not.toHaveBeenCalled();
    view.rerender(
      <MemoryRouter><TimePolicyPublishDialog open busy={false} checking={false} error={false} revision={1}
        issueCodes={[]} contributionReview="unknown" setupPath="/setup" onClose={vi.fn()} onConfirm={confirm} /></MemoryRouter>,
    );
    expect(screen.getByText('暂时无法核对岗位贡献分规则。')).toBeInTheDocument();
    expect(submit).toBeEnabled();
  });
  it('未知结果时只显示核对审核状态入口', () => {
    const check = vi.fn();
    render(
      <MemoryRouter>
        <TimePolicyPublishDialog open busy={false} checking error={false} revision={undefined}
          contributionReview="position-override" setupPath="/setup" awaitingReceipt onClose={vi.fn()} onConfirm={check} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('button', { name: '确认提交审核' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('暂时无法确认提交结果');
    fireEvent.click(screen.getByRole('button', { name: '核对审核状态' }));
    expect(check).toHaveBeenCalledOnce();
  });
  it('创建确认摘要对空选择显示暂不选择，有选择时显示规则名', () => {
    const view = render(<KeyValue items={[{ label: '时长规则', value: <TimePolicySummary /> }]} />);
    expect(screen.getByText('暂不选择')).toBeInTheDocument();
    expect(screen.queryByText('沿用默认')).not.toBeInTheDocument();
    view.rerender(<KeyValue items={[{ label: '时长规则', value: <TimePolicySummary policyName="服务时长" /> }]} />);
    expect(screen.getByText('服务时长')).toBeInTheDocument();
  });
  it('未配置时提醒分类结算后果并提供设置入口', () => {
    show(false, false, 0);
    expect(screen.getByText(/尚未选择时长规则/)).toHaveTextContent('可能无法完成分类时长结算');
    expect(screen.getByRole('link', { name: '打开活动设置，选择「规则」' })).toHaveAttribute('href', '/manage/activities/a/setup');
  });
  it('核对失败时说明不能判断，不冒称未配置或通过', () => {
    show(false, true);
    expect(screen.getByText(/暂时无法核对时长规则/)).toBeInTheDocument();
    expect(screen.queryByText(/尚未选择时长规则/)).not.toBeInTheDocument();
  });
  it('配置有效时只确认当前时长规则', () => {
    show(false, false, 1);
    expect(screen.getByText('已核对当前活动的时长规则。')).toBeInTheDocument();
  });
  it('逐项提示缺少覆盖、版本不可用和未知的问题', () => {
    show(false, false, 2, ['TIME_POLICY_COVERAGE_INCOMPLETE', 'TIME_POLICY_REFERENCE_UNAVAILABLE', 'FUTURE_ISSUE']);
    expect(screen.getByText(/部分场次或岗位缺少时长规则/)).toBeInTheDocument();
    expect(screen.getByText(/所选时长规则已不可用/)).toBeInTheDocument();
    expect(screen.getByText(/有一项时长设置需要核对/)).toBeInTheDocument();
    expect(screen.queryByText(/已核对当前活动/)).not.toBeInTheDocument();
  });
});
