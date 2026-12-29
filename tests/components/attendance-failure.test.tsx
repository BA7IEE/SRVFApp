import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ApiError } from '@/api/errors';
import { AttendanceFailure } from '@/features/manage-people/AttendanceFailure';

const path = '/api/app/v1/my/managed-activities/a/sessions/s/post-end-checkouts';
const reason = '这段时间与该队员在本活动的其他到场记录重叠，请核对实际到离时间。';
const rows = ['甲', '乙'].map((memberLabel) => ({ memberLabel, participationIdentityId: memberLabel }));
function show(message: string, code = 20224, url = path) {
  const error = new ApiError({ method: 'POST', status: code === 40000 ? 400 : 409, code, message, path: url });
  render(<><AttendanceFailure error={error} rows={rows} submitted={[...rows].reverse()} form="checkout" />
    <input id="checkout-乙" aria-label="实际离开时间" /></>);
}
afterEach(cleanup);
it('按提交顺序定位到人，名单重新排序不改变归属', () => {
  show('整批未保存。第1项：' + reason);
  expect(screen.getByRole('alert')).toHaveFocus();
  expect(screen.getByText('第1项 · 乙')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '核对离开时间' }));
  expect(screen.getByLabelText('实际离开时间')).toHaveFocus();
});
it.each([
  ['未知请求内容', 40000, path],
  ['整批未保存。第1项：' + reason + '；第2项：其他活动的资料', 20224, path],
  ['整批未保存。第3项：' + reason, 20224, path],
  ['整批未保存。第1项：' + reason, 20224, '/unrelated'],
] as const)('没有有效的本次条目就不指认个人 %s', (message, code, url) => {
  show(message, code, url);
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.getByRole('alert')).not.toHaveTextContent(/其他活动的资料|甲|乙/);
  if (code === 40000) expect(screen.getByRole('alert')).not.toHaveTextContent('重叠');
});
