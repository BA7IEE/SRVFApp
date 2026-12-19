import { describe, expect, it } from 'vitest';
import { SETTLEMENT_RUN_STATUS } from '@/features/settlement/dict';
import { SETTLEMENT_VERSION_STATUS, labelOf } from '@/lib/labels';

describe('结算版本状态', () => {
  it('区分审核通过和该批次正式入账', () => {
    expect(labelOf(SETTLEMENT_VERSION_STATUS, 'approved')).toBe('审核通过');
    expect(labelOf(SETTLEMENT_RUN_STATUS, 'posted')).toBe('已入账');
    expect(labelOf(SETTLEMENT_VERSION_STATUS, 'posted')).toBe('已入账');
  });

  it('用中文显示已作废的结算版本', () => {
    expect(labelOf(SETTLEMENT_VERSION_STATUS, 'voided')).toBe('已作废');
  });
});
