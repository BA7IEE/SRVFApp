import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  RegistrationDeadlineText,
  registrationDeadlineText,
} from '@/features/activities/components/RegistrationDeadline';

const deadline = '2027-01-08T00:00:00.000Z';

afterEach(cleanup);

describe('报名截止倒计时', () => {
  it('超过 24 小时显示天和小时', () => {
    expect(registrationDeadlineText(deadline, new Date('2027-01-03T15:00:00.000Z'))).toEqual({
      label: '距截止 4天9小时',
      tone: 'future',
    });
    expect(registrationDeadlineText(deadline, new Date('2027-01-07T00:00:00.000Z'))).toEqual({
      label: '距截止 1天0小时',
      tone: 'future',
    });
  });

  it('24 小时内按秒倒计时，最后一小时转救援红', () => {
    expect(registrationDeadlineText(deadline, new Date('2027-01-07T20:35:45.000Z'))).toEqual({
      label: '距截止 03:24:15',
      tone: 'soon',
    });
    expect(registrationDeadlineText(deadline, new Date('2027-01-07T23:35:45.000Z'))).toEqual({
      label: '距截止 00:24:15',
      tone: 'urgent',
    });
  });

  it('截止后统一置灰', () => {
    expect(registrationDeadlineText(deadline, new Date('2027-01-08T00:00:01.000Z'))).toEqual({
      label: '报名已截止',
      tone: 'expired',
    });
    render(<RegistrationDeadlineText deadline={deadline} now={new Date('2027-01-08T00:00:01.000Z')} icon />);
    expect(screen.getByLabelText('报名截止：报名已截止')).toHaveClass('text-ink-3');
  });
});
