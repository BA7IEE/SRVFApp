/** 内容分类胶囊：分类不用状态红，避免「公告」被误读为告警。 */
export function contentTypePillClass(code: string): string {
  switch (code) {
    case 'announcement':
      return 'bg-brand-tint text-navy';
    case 'publicity':
      return 'bg-info-tint text-info-ink';
    default:
      return 'bg-surface-2 text-ink-2 ring-1 ring-inset ring-hairline';
  }
}
