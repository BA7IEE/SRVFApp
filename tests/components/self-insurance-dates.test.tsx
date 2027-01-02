import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import InsurancesPage from '@/features/ledger/InsurancesPage';

const { load, remove, refresh, create, update } = vi.hoisted(() => ({
  load: vi.fn(),
  remove: vi.fn(),
  refresh: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
}));
vi.mock('@/features/ledger/api', () => ({
  useInsurances: load,
  useCreateInsurance: () => ({ isPending: false, mutate: create }),
  useUpdateInsurance: () => ({ isPending: false, mutate: update }),
  useDeleteInsurance: () => ({ isPending: false, mutate: remove }),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2030-06-09T16:05:00Z'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  load.mockReset();
  remove.mockReset();
  refresh.mockReset();
  create.mockReset();
  update.mockReset();
});

function showPolicy(coverageStart: string | null, coverageEnd: string, reviewStatusCode = 'verified') {
  load.mockReturnValue({
    refetch: refresh,
    data: {
      pages: [
        {
          total: 1,
          items: [
            {
              id: 'policy-1',
              insurerName: '合成保单',
              policyNumber: 'B08-１',
              coverageStart,
              coverageEnd,
              reviewStatusCode,
              version: 1,
            },
          ],
        },
      ],
    },
  });
  render(
    <MemoryRouter>
      <InsurancesPage />
    </MemoryRouter>,
  );
}

describe('自购保单的北京时间有效状态', () => {
  it.each(['2030-06-11', '2030-06-10T16:00:00.000Z'])(
    '核验通过但未来起保（%s），显示未生效',
    (coverageStart) => {
      showPolicy(coverageStart, '2030-12-31');
      expect(screen.getByText('未生效')).toBeVisible();
      expect(screen.getByText('2030-06-11 起保')).toBeVisible();
      expect(screen.queryByText('有效')).toBeNull();
    },
  );

  it.each(['2030-06-10', '2030-06-09T16:00:00.000Z', null])(
    '北京时间当天起保或无起保日期（%s），仍按到期日显示有效',
    (coverageStart) => {
      showPolicy(coverageStart, '2030-12-31');
      expect(screen.getByText('有效')).toBeVisible();
    },
  );

  it('审核中不代替当前活动的保险资格判断', () => {
    showPolicy('2030-06-01', '2031-06-30', 'pending');
    expect(screen.getByText('审核中')).toBeVisible();
    expect(screen.queryByText(/审核通过后才能用于报名/)).toBeNull();
    expect(screen.getByText('请在活动报名页查看保险是否符合要求')).toBeVisible();
  });

  it.each(['approved', 'unrecognized'])('不把非契约核验值 %s 当成有效保障', (state) => {
    showPolicy('2030-06-01', '2031-06-30', state);
    expect(screen.queryByText('有效')).toBeNull();
    expect(screen.getByText('核验状态待确认')).toBeVisible();
  });

  it('到期当天仍可用，前一天结束的已过期', () => {
    showPolicy('2030-06-01', '2030-06-10');
    expect(screen.getByText('即将到期')).toBeVisible();
    cleanup();
    showPolicy('2030-06-01', '2030-06-09');
    expect(screen.getByText('已过期')).toBeVisible();
  });

  it.each([
    ['pending', '审核中'],
    ['rejected', '未通过'],
  ])('保留审核状态 %s', (state, label) => {
    showPolicy('2030-06-11', '2030-12-31', state);
    expect(screen.getByText(label)).toBeVisible();
  });
});

describe('本人保险删除确认绑定看到的那一版', () => {
  function openActions() {
    fireEvent.click(screen.getByRole('button', { name: /合成保单/ }));
    expect(screen.getByRole('dialog', { name: '合成保单' })).toBeVisible();
  }
  function attempt(code: number, status: number) {
    remove.mockImplementation((_input, handlers) => {
      handlers.onError?.(new ApiError({ code, status, message: '请核对当前保单' }));
    });
    showPolicy('2030-06-10', '2030-12-31');
    openActions();
    fireEvent.click(screen.getByRole('button', { name: '删除保单' }));
    const dialog = screen.getByRole('dialog', { name: '删除这份保单？' });
    expect(within(dialog).getByText(/合成保单/)).toBeVisible();
    fireEvent.click(within(dialog).getByRole('button', { name: '删除保单' }));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls[0][0]).toEqual({ id: 'policy-1', expectedVersion: 1 });
  }

  it('列表行先展示状态与保障日期，操作收进底部抽屉', () => {
    showPolicy('2030-06-10', '2030-12-31');
    expect(screen.getByRole('button', { name: /合成保单/ })).toHaveAccessibleName(/2030-06-10 至 2030-12-31/);
    expect(screen.queryByRole('button', { name: '删除保单' })).not.toBeInTheDocument();
    openActions();
    expect(
      screen.getByText('保单需审核通过且覆盖活动日期，才能用于报名资格判定。修改保单信息后需要重新审核。'),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: '修改保单' })).toBeVisible();
    expect(screen.getByRole('button', { name: '删除保单' })).toBeVisible();
  });

  it.each([
    [26011, 409],
    [26001, 404],
  ])('原版本不可用（%i）后退出旧确认并重新读取', (code, status) => {
    attempt(code, status);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('删除这份保单？')).not.toBeInTheDocument();
    expect(screen.queryByText('保险已删除')).not.toBeInTheDocument();
  });

  it('其他拒绝不能冒充删除成功，也不能当成版本冲突', () => {
    attempt(30100, 403);
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByText('删除这份保单？')).toBeVisible();
    expect(screen.queryByText('保险已删除')).not.toBeInTheDocument();
  });
});

describe('起保日期允许留空，不能忽略无效输入', () => {
  function add() {
    showPolicy(null, '2030-12-31');
    fireEvent.click(screen.getAllByRole('button', { name: '新增保险' })[0]!);
    fireEvent.change(screen.getByPlaceholderText('如：中国人寿保险股份有限公司'), {
      target: { value: '合成保险' },
    });
    fireEvent.change(screen.getByPlaceholderText('保单上的编号'), { target: { value: 'A-01' } });
    fireEvent.change(screen.getByLabelText(/到期日期/), { target: { value: '2030-10-20' } });
    return screen.getByLabelText(/起保日期/);
  }

  it('未输入起保日可以提交，保持省略该字段', () => {
    add();
    fireEvent.click(screen.getByRole('button', { name: '提交保险' }));
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]![0]).not.toHaveProperty('coverageStart');
  });

  it('无效起保日不被当成留空，改正日期后仅提交一次', () => {
    const field = add();
    // 和浏览器的原生日期输入一致：错误日期读作空字符串，badInput 为真。
    const validity = { badInput: true };
    Object.defineProperty(field, 'validity', { value: validity });
    const submit = screen.getByRole('button', { name: '提交保险' });
    fireEvent.click(submit);
    expect(create).not.toHaveBeenCalled();
    expect(screen.getByText('请填写有效的起保日期')).toBeVisible();
    validity.badInput = false;
    fireEvent.change(field, { target: { value: '2030-02-28' } });
    fireEvent.click(submit);
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]![0]).toMatchObject({
      coverageStart: '2030-02-28',
      coverageEnd: '2030-10-20',
    });
  });

  it('原保单没有起保日期，编辑时输入无效日期也不得提交其他修改', () => {
    showPolicy(null, '2030-12-31');
    fireEvent.click(screen.getByRole('button', { name: /合成保单/ }));
    fireEvent.click(screen.getByRole('button', { name: '修改保单' }));
    const field = screen.getByLabelText(/起保日期/);
    Object.defineProperty(field, 'validity', { value: { badInput: true } });
    fireEvent.change(screen.getByLabelText(/到期日期/), { target: { value: '2030-11-30' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(update).not.toHaveBeenCalled();
    expect(screen.getByText('请填写有效的起保日期')).toBeVisible();
  });
});
