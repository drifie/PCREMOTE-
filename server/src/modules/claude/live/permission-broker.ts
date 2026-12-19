import type { PermissionBroker, PermissionRequest, PermissionResult } from './types.ts';

/** Message Claude sees for every tool that needs approval until Wave C (approve/deny from the phone). */
export const NOT_READY_MESSAGE = 'Approval from phone not ready yet';

/** Wave B default: every permission question is denied (tools already allowed by settings still run). */
export class DenyAllBroker implements PermissionBroker {
  async decide(_request: PermissionRequest): Promise<PermissionResult> {
    return { behavior: 'deny', message: NOT_READY_MESSAGE };
  }
}

/**
 * Wraps a broker so that canUseTool always gets a valid answer: an aborted request, a thrown
 * error or a malformed result becomes a deny. Never allows by accident.
 */
export async function safeDecide(broker: PermissionBroker, request: PermissionRequest): Promise<PermissionResult> {
  if (request.signal.aborted) return { behavior: 'deny', message: 'Session stopped' };
  let result: PermissionResult;
  try {
    result = await broker.decide(request);
  } catch {
    return { behavior: 'deny', message: 'Permission check failed' };
  }
  if (request.signal.aborted) return { behavior: 'deny', message: 'Session stopped' };
  if (result?.behavior === 'allow') return result;
  if (result?.behavior === 'deny') {
    return typeof result.message === 'string' && result.message ? result : { ...result, message: 'Denied' };
  }
  return { behavior: 'deny', message: 'Permission check failed' };
}
