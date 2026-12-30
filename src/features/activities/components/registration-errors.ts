import { isApiError, errorMessage, isResultUnknown, missingRegistrationProfileMessage } from '@/api/errors';

export type RegistrationErrorSection = 'page' | 'form' | 'preferences' | 'files' | 'insurance';

export interface RegistrationErrorInfo {
  /** 提示落在哪个区块。 */
  section: RegistrationErrorSection;
  /** 按业务原因翻译的提示。 */
  message: string;
  /** 下一步怎么做。 */
  next: string;
  /** 表单版本失效：需本人重新核对后再填写。 */
  reload?: boolean;
  /** 操作键与上一次请求不一致：下次提交前要换键。 */
  rotate?: boolean;
}

const NEXT_STEPS: Record<
  number,
  { section: RegistrationErrorSection; next: string; reload?: boolean; rotate?: boolean }
> = {
  20120: { section: 'page', next: '该活动当前不接受自助报名，如需参加请联系活动负责人。' },
  20121: { section: 'page', next: '活动已取消，无法报名。' },
  20123: { section: 'page', next: '报名已截止，如需补报请联系活动负责人。' },
  20125: { section: 'page', next: '活动已结束，无法报名。' },
  20126: { section: 'page', next: '活动尚未发布或已下线，暂时不能报名。' },
  21003: { section: 'page', next: '请核对已有报名，确认未成功后再点击「提交报名」。', rotate: true },
  21030: { section: 'page', next: '你已报名通过或已有打卡记录，不需要重复报名。可以到「我的报名」查看。' },
  21032: { section: 'preferences', next: '名额已满，可以换一个场次或岗位再试。' },
  21034: { section: 'page', next: '该活动对性别有要求，无法报名。' },
  21035: { section: 'preferences', next: '请至少选择一个场次，并在该场次下选择岗位。' },
  21036: { section: 'form', next: '报名表已更新，请先核对最新要求。', reload: true },
  21037: { section: 'form', next: '有一项填写不符合要求，请按提示修改后重新提交。' },
  21038: { section: 'page', next: '该活动需要从活动详情页进入报名流程。' },
  21040: {
    section: 'preferences',
    next: '请核对活动、场次和岗位的报名条件。如有疑问，请联系活动负责人。',
  },
  26030: {
    section: 'insurance',
    next: '本活动要求覆盖活动日期的有效保险。请先到「我的保险」补充或更新保险。',
  },
  13001: { section: 'files', next: '附件已过期或已被使用，请重新上传。' },
};

/** 把报名失败的错误翻译成「哪里出了问题 + 下一步」。 */
export function describeRegistrationError(error: unknown): RegistrationErrorInfo {
  if (!isApiError(error)) {
    return { section: 'page', message: errorMessage(error), next: '请稍后重试。' };
  }
  if (error.isNetwork || isResultUnknown(error)) {
    return {
      section: 'page',
      message: errorMessage(error),
      next: isResultUnknown(error)
        ? '暂时无法确认报名结果。请先到「我的报名」核对，不要直接重试。'
        : '请检查网络后重试。',
    };
  }
  const missing = missingRegistrationProfileMessage(error);
  if (missing) return { section: 'page', message: missing, next: '请联系管理员补录个人档案后再报名。' };
  const known = NEXT_STEPS[error.code];
  if (known) return { ...known, message: errorMessage(error) };
  if (error.isRetryable) return { section: 'page', message: errorMessage(error), next: '请稍后重试。' };
  return { section: 'page', message: errorMessage(error), next: '如果反复出现，请联系活动负责人。' };
}
