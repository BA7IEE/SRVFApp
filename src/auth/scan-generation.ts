import { getSettings } from '@/api/settings';
import { readGeneration } from './generation';

const tokenGenerationKey = 'srvf.auth.token-generation';

export class ScanIdentityChangedError extends Error {
  constructor() { super('登录状态已变化，请重新进入。'); }
}

// A non-secret identity epoch, not a refresh token (normal refresh must preserve it).
export function advanceTokenScanGeneration(): void {
  try {
    localStorage.setItem(tokenGenerationKey, crypto.randomUUID());
  } catch {
    // Ordinary token login still works when storage is unavailable.
  }
}

export async function readScanGeneration(): Promise<string | undefined> {
  const { source, sessionMode } = getSettings();
  if (source !== 'real') return undefined;
  return sessionMode === 'h5'
    ? readGeneration()
    : 'token:' + (localStorage.getItem(tokenGenerationKey) ?? '');
}

export async function assertScanGeneration(expected: string | undefined): Promise<void> {
  if (expected !== undefined && expected !== await readScanGeneration())
    throw new ScanIdentityChangedError();
}
