import { describe, it, expect } from 'vitest';
import { TIME_SOURCE_RESULT } from '@/features/settlement/dict';
import { PUNCH_EVENT_TYPE, SETTLEMENT_RESULT, labelOf, batchJobItemLabel } from '@/lib/labels';

describe('代签明细与提前离场的含义', () => {
  it('代签逐人用名单上的称呼，不展示内部编号，也不猜姓名', () => {
    expect(batchJobItemLabel('bulk_proxy', 'identity:a', 'T-52 · 合成五二')).toBe('T-52 · 合成五二');
    expect(batchJobItemLabel('bulk_proxy', 'identity:a')).toBe('该队员信息当前不可见');
    expect(batchJobItemLabel('bulk_proxy', 'identity:a', '  ')).toBe('该队员信息当前不可见');
  });
  it('导入仍对应原始文件行，不显示多给的人员信息', () => {
    expect(batchJobItemLabel('import_preview', 'line:52', '张三')).toBe('第 52 行');
    expect(batchJobItemLabel('import_execute', 'preview:abc:line:51')).toBe('第 51 行');
    expect(batchJobItemLabel('other', 'row:2')).toBe('row:2');
  });
  it('提前离场记零与是否早退分开，早退只由实际标志表示', () => {
    expect(labelOf(PUNCH_EVENT_TYPE, 'early_departure_close')).toBe('提前离场');
    for (const dict of [SETTLEMENT_RESULT, TIME_SOURCE_RESULT]) {
      expect(labelOf(dict, 'early_departure_zero')).toBe('提前离场（零时长）');
    }
  });
});
