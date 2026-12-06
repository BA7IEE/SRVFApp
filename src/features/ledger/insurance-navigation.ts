export function insuranceReturnPath(state: unknown): string {
  if (!state || typeof state !== 'object' || !('returnTo' in state)) return '/me';
  const returnTo = state.returnTo;
  if (typeof returnTo !== 'string') return '/me';
  // 只接受站内活动详情或报名页，不允许跳转任意地址。
  return /^\/activities\/[A-Za-z0-9_-]+(?:\/register)?(?:\?invitation=[A-Za-z0-9_-]+)?$/.test(returnTo)
    ? returnTo
    : '/me';
}

