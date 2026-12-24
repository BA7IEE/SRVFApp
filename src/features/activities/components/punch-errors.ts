import { isApiError, errorMessage, isResultUnknown } from '@/api/errors';

export interface PunchErrorInfo {
  /** 按业务原因翻译的提示。 */
  message: string;
  /** 下一步怎么做。 */
  next: string;
  /** 需要用户重新定位。 */
  relocate?: boolean;
  /** 需要用户重新扫码（当前二维码作废）。 */
  rescan?: boolean;
  /** 服务端状态已经变化，重新读取即可。 */
  refresh?: boolean;
}

const NEXT_STEPS: Record<number, Omit<PunchErrorInfo, 'message'>> = {
  22076: { next: '请核对本场次的报名结果，或联系活动负责人。' },
  22084: { next: '请重新扫描现场负责人展示的二维码。', rescan: true },
  22085: { next: '请联系现场负责人重新获取二维码后再扫。', rescan: true },
  22086: { next: '请重新扫描正确的二维码。', rescan: true },
  22087: { next: '二维码已更新，请重新扫描。', rescan: true },
  22088: { next: '请先刷新打卡状态，确认没有成功后再扫码。', rescan: true },
  22089: { next: '请核对本场次的打卡时间，或请现场负责人确认二维码是否有效。' },
  22090: { next: '请开启定位后重试。', relocate: true },
  22091: { next: '请到达签到点附近再试，或联系现场负责人。', relocate: true },
  22092: { next: '你已经签到，现在应该签退。', refresh: true },
  22093: { next: '还没有签到记录，请先签到。', refresh: true },
  22094: { next: '签到时长还不够，请稍后再签退。' },
  22101: { next: '请联系现场负责人更新签到码，再重新扫码。', rescan: true },
};

/** 把打卡失败的错误翻译成「哪里出了问题 + 下一步」。 */
export function describePunchError(error: unknown): PunchErrorInfo {
  if (!isApiError(error)) {
    return { message: errorMessage(error), next: '请稍后重试。' };
  }
  if (error.isNetwork || isResultUnknown(error)) {
    return {
      message: errorMessage(error),
      next: isResultUnknown(error)
        ? '暂时无法确认是否打卡成功。请先刷新打卡状态核对，不要直接重试。'
        : '请检查网络后重试。',
    };
  }
  const known = NEXT_STEPS[error.code];
  if (known) return { ...known, message: errorMessage(error) };
  if (error.isRetryable) return { message: errorMessage(error), next: '请稍后重试。' };
  return { message: errorMessage(error), next: '如果反复出现，请联系现场负责人。' };
}
