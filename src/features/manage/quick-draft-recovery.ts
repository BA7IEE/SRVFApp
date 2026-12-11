import { api } from '@/api/client';
import { isApiError } from '@/api/errors';
import { getSettings } from '@/api/settings';

export function quickDraftStorageKey(userId: string, memberId: string) {
  const { source, baseUrl } = getSettings();
  return `srvfapp:quick-draft-receipt:v1:${JSON.stringify([source, baseUrl, userId, memberId])}`;
}

export function readQuickDraftKey(key: string): string | null {
  try {
    const value = localStorage.getItem(key);
    return value && /^[\w-]{8,128}$/u.test(value) ? value : null;
  } catch {
    return null;
  }
}

export async function reserveQuickDraftKey(key: string, operationKey: string) {
  const reserve = () => {
    const existing = readQuickDraftKey(key);
    if (existing) return existing;
    try {
      localStorage.setItem(key, operationKey);
    } catch {
      // The current page still holds the key if storage is unavailable.
    }
    return operationKey;
  };
  return navigator.locks ? navigator.locks.request(key, reserve) : reserve();
}

export function clearQuickDraftKey(key: string, operationKey: string) {
  try {
    if (readQuickDraftKey(key) === operationKey) localStorage.removeItem(key);
  } catch {
    // An old key still only resolves to its original draft.
  }
}

export async function readQuickDraftReceipt(operationKey: string) {
  try {
    const { data } = await api.app.AppManagedActivitiesControllerGetDraftCreationReceipt({ operationKey });
    return data.activityId;
  } catch (error) {
    if (isApiError(error) && error.isNotFound) return null;
    throw error;
  }
}
