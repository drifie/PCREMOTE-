/** Shared rules for the password-protected power actions (Restart PC / Shutdown PC). */
import type { PcAction } from './types';

/** Password asked by the app before Restart PC / Shutdown PC. The server checks the same one. */
export const POWER_PASSWORD = '0561';

export function isPowerAction(action: Pick<PcAction, 'id' | 'requiresPassword'>): boolean {
  return action.requiresPassword === true || action.id === 'restart' || action.id === 'shutdown';
}

/** Toast after a successful password-protected action. */
export function powerDoneText(action: Pick<PcAction, 'id'>, pcName: string | null | undefined): string {
  const name = pcName || 'PC';
  if (action.id === 'restart') return `${name} is restarting`;
  if (action.id === 'shutdown') return `${name} is shutting down`;
  return `${name} locked`;
}
