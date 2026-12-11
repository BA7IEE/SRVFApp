import { getSettings } from '@/api/settings';
import { readGeneration } from './generation';

export const tokenGenerationKey = 'srvf.auth.token-generation';

export class ScanIdentityChangedError extends Error {
  constructor() { super('登录状态已变化，请重新进入。'); }
}

// A non-secret identity epoch, not a refresh token (normal refresh must preserve it).
export function advanceTokenScanGeneration(): string {
  try {
    const marker = crypto.randomUUID();
    localStorage.setItem(tokenGenerationKey, marker);
    return 'token:' + marker;
  } catch {
    // Ordinary token login still works when storage is unavailable.
    return 'token:unavailable';
  }
}

export function readTokenScanGeneration(): string | undefined {
  const { source, sessionMode } = getSettings();
  if (source !== 'real' || sessionMode !== 'token') return undefined;
  return readStoredTokenGeneration();
}

export function readStoredTokenGeneration(): string {
  return 'token:' + (localStorage.getItem(tokenGenerationKey) ?? '');
}

export function matchesTokenScanGeneration(expected: string | undefined): boolean {
  if (expected === undefined) return true;
  try {
    return expected === readTokenScanGeneration();
  } catch {
    return false;
  }
}

export async function readScanGeneration(): Promise<string | undefined> {
  const { source, sessionMode } = getSettings();
  if (source !== 'real') return undefined;
  return sessionMode === 'h5'
    ? readGeneration()
    : readTokenScanGeneration();
}

export async function assertScanGeneration(expected: string | undefined): Promise<void> {
  if (expected !== undefined && expected !== await readScanGeneration())
    throw new ScanIdentityChangedError();
}
