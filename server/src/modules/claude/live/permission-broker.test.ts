import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DenyAllBroker, NOT_READY_MESSAGE, safeDecide } from './permission-broker.ts';
import type { PermissionBroker, PermissionRequest, PermissionResult } from './types.ts';

function req(signal = new AbortController().signal): PermissionRequest {
  return { sessionId: 's', cwd: 'C:\\work', toolName: 'Bash', input: { command: 'dir' }, signal };
}

const broker = (fn: () => Promise<PermissionResult>): PermissionBroker => ({ decide: fn });

describe('DenyAllBroker (Wave B default)', () => {
  it('denies every request with the "not ready" message', async () => {
    assert.deepEqual(await new DenyAllBroker().decide(req()), { behavior: 'deny', message: NOT_READY_MESSAGE });
    assert.match(NOT_READY_MESSAGE, /approval from phone not ready yet/i);
  });
});

describe('safeDecide', () => {
  it('passes allow and deny results through', async () => {
    const allow: PermissionResult = { behavior: 'allow', updatedInput: { command: 'dir' } };
    assert.deepEqual(await safeDecide(broker(async () => allow), req()), allow);
    const deny: PermissionResult = { behavior: 'deny', message: 'no' };
    assert.deepEqual(await safeDecide(broker(async () => deny), req()), deny);
  });

  it('turns a thrown error into a deny (never allows by accident)', async () => {
    const r = await safeDecide(
      broker(async () => {
        throw new Error('boom');
      }),
      req(),
    );
    assert.equal(r.behavior, 'deny');
    assert.ok(r.behavior === 'deny' && r.message && !r.message.includes('boom'));
  });

  it('turns malformed results into a deny', async () => {
    for (const bad of [null, undefined, {}, { behavior: 'maybe' }, 'allow']) {
      const r = await safeDecide(broker(async () => bad as unknown as PermissionResult), req());
      assert.equal(r.behavior, 'deny', JSON.stringify(bad));
    }
  });

  it('fills in a missing deny message', async () => {
    const r = await safeDecide(broker(async () => ({ behavior: 'deny', message: '' })), req());
    assert.deepEqual(r, { behavior: 'deny', message: 'Denied' });
  });

  it('denies without asking when the request is already aborted, and after an abort during the wait', async () => {
    const ac = new AbortController();
    ac.abort();
    let asked = false;
    const r1 = await safeDecide(
      broker(async () => {
        asked = true;
        return { behavior: 'allow' };
      }),
      req(ac.signal),
    );
    assert.equal(r1.behavior, 'deny');
    assert.equal(asked, false);

    const ac2 = new AbortController();
    const r2 = await safeDecide(
      broker(async () => {
        ac2.abort();
        return { behavior: 'allow' };
      }),
      req(ac2.signal),
    );
    assert.equal(r2.behavior, 'deny');
  });
});
