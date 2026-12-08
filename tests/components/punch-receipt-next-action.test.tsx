import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { AppActivityPunchReceiptDto } from '@/api/generated/app/types';
import { PunchReceiptCard } from '@/features/activities/components/PunchReceiptCard';

describe('考勤回执', () => {
  it.each(['check_in', 'check_out'] as const)('%s 回执不把交替动作误写成已可操作的下一步', (eventTypeCode) => {
    const receipt = { eventTypeCode, occurredAt: '2026-12-06T15:51:36.000Z', distanceMeters: null, geoVerified: false, lowAccuracy: false, nextAllowedAction: eventTypeCode === 'check_in' ? 'check_out' : 'check_in' } as AppActivityPunchReceiptDto;
    render(<PunchReceiptCard receipt={receipt} />);
    expect(screen.getByText(eventTypeCode === 'check_in' ? '签到已记录' : '签退已记录')).toBeInTheDocument();
    expect(screen.queryByText('下一步')).not.toBeInTheDocument();
  });
});
