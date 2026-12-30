import { useEffect, useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { api } from '@/api/client';
import { withSignal } from '@/api/transport';
import { useSession } from '@/auth/session';
import { useOnline } from '@/lib/hooks';
import { useManagementScope, accessDenied } from './managed-access';
import {
  clearQuickInput,
  currentCreator,
  revokeCreation,
  inputOwner,
  type CreationScope,
} from './quick-activity-input';

async function checkAccess(scope: CreationScope, signal: AbortSignal) {
  await useSession.getState().reloadIdentity();
  signal.throwIfAborted();
  if (!currentCreator(scope)) throw new IdentityChangedError();
  const [options, control, owner] = await Promise.all([
    withSignal(signal, () => api.app.AppManagedActivitiesControllerOrganizationOptions()),
    withSignal(signal, () => api.app.AppManagedActivityControlPlaneControllerStatus()),
    inputOwner(scope),
  ]);
  await authBridge.validateIdentity();
  signal.throwIfAborted();
  if (!currentCreator(scope)) throw new IdentityChangedError();
  const allowed = ['enabled', 'pilot'].includes(control.data.creationAvailability);
  if (!options.data.length) revokeCreation(scope);
  else if (!allowed) clearQuickInput();
  return { owner, allowed, organizations: options.data };
}

export type CreationAccess = Awaited<ReturnType<typeof checkAccess>>;

export function useCreationAccess() {
  const scope = useManagementScope();
  const online = useOnline();
  const instance = useId();
  const eligible = currentCreator(scope);
  // 重新进新建页不能用缓存中的部门先显示私人输入，再异步核验。
  const access = useQuery({
    queryKey: ['manage', 'creation-access', scope.key, instance],
    enabled: eligible && online,
    retry: false,
    gcTime: 0,
    networkMode: 'always',
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      try {
        return await checkAccess(scope, signal);
      } catch (error) {
        if (accessDenied(error) && currentCreator(scope) && !signal.aborted) revokeCreation(scope);
        throw error;
      }
    },
  });
  const { refetch } = access;
  useEffect(() => {
    if (!eligible) return;
    const verify = () => {
      if (navigator.onLine && !document.hidden && currentCreator(scope))
        void refetch({ cancelRefetch: false });
    };
    window.addEventListener('online', verify);
    window.addEventListener('pageshow', verify);
    window.addEventListener('focus', verify);
    document.addEventListener('visibilitychange', verify);
    return () => {
      window.removeEventListener('online', verify);
      window.removeEventListener('pageshow', verify);
      window.removeEventListener('focus', verify);
      document.removeEventListener('visibilitychange', verify);
    };
  }, [eligible, refetch, scope]);
  return { scope, eligible, online, access };
}
