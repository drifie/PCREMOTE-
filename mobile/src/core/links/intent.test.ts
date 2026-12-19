import { redirectSystemPath } from './intent';
import { openTarget } from './open';
import { DUPLICATE_WINDOW_MS, PENDING_TTL_MS, REJECTED_TTL_MS, peekLink, queueLink, queueRejected, resetLinksForTests, takeLink } from './pending';

let now = 1_000_000;
beforeEach(() => {
  now = 1_000_000;
  resetLinksForTests(() => now);
});

describe('redirectSystemPath (the +native-intent hook)', () => {
  test('launch URL: the router always starts at "/" and the link waits in the queue', () => {
    expect(redirectSystemPath({ path: 'pcremote://claude/session/abc', initial: true })).toBe('/');
    expect(peekLink()).toMatchObject({ kind: 'open', href: '/session/abc', target: { kind: 'session', id: 'abc' } });
  });

  test('while running: the router is told to stay put (null) and the link is queued', () => {
    expect(redirectSystemPath({ path: 'pcremote://pc', initial: false })).toBeNull();
    expect(peekLink()).toMatchObject({ kind: 'open', href: '/pc' });
  });

  test('folder links queue the validated path', () => {
    redirectSystemPath({ path: 'pcremote://files?path=D%3A%5CProjects', initial: false });
    expect(peekLink()).toMatchObject({ target: { kind: 'folder', path: 'D:\\Projects' } });
  });

  test('a plain launch queues nothing', () => {
    expect(redirectSystemPath({ path: 'pcremote://', initial: true })).toBe('/');
    expect(redirectSystemPath({ path: 'exp+pc-remote://expo-development-client/?url=x', initial: true })).toBe('/');
    expect(peekLink()).toBeNull();
  });

  test('rejected links never reach the router; they queue a "can’t open" notice', () => {
    expect(redirectSystemPath({ path: 'pcremote://claude/session/../../etc', initial: false })).toBeNull();
    expect(redirectSystemPath({ path: 'pcremote://evil', initial: true })).toBe('/');
    expect(peekLink()).toMatchObject({ kind: 'rejected' });
  });

  test('foreign URLs (other apps, http) are ignored without a notice', () => {
    expect(redirectSystemPath({ path: 'https://evil.example/pc', initial: false })).toBeNull();
    expect(peekLink()).toBeNull();
  });

  test('never throws, even on garbage input', () => {
    expect(redirectSystemPath({ path: undefined as unknown as string, initial: true })).toBe('/');
    expect(redirectSystemPath({ path: {} as unknown as string, initial: false })).toBeNull();
  });
});

describe('pending queue', () => {
  test('the newest link wins', () => {
    queueLink({ kind: 'tab', tab: 'pc' });
    queueLink({ kind: 'session', id: 's2' });
    expect(takeLink()).toMatchObject({ href: '/session/s2' });
    expect(takeLink()).toBeNull();
  });

  test('the same link twice in a row (launch URL + url event) is queued once', () => {
    queueLink({ kind: 'session', id: 's1' });
    expect(takeLink()).not.toBeNull();
    now += DUPLICATE_WINDOW_MS - 1;
    queueLink({ kind: 'session', id: 's1' });
    expect(peekLink()).toBeNull();
    now += 2;
    queueLink({ kind: 'session', id: 's1' });
    expect(peekLink()).toMatchObject({ href: '/session/s1' });
  });

  test('links waiting longer than the TTL expire', () => {
    queueLink({ kind: 'tab', tab: 'pc' });
    now += PENDING_TTL_MS;
    expect(peekLink()).not.toBeNull();
    now += 1;
    expect(peekLink()).toBeNull();
    expect(takeLink()).toBeNull();
  });

  test('a refused link’s notice expires much sooner (no stray toast minutes later, e.g. after pairing)', () => {
    expect(REJECTED_TTL_MS).toBeLessThanOrEqual(30_000);
    queueRejected();
    now += REJECTED_TTL_MS;
    expect(peekLink()).toMatchObject({ kind: 'rejected' });
    now += 1;
    expect(peekLink()).toBeNull();
  });
});

describe('openTarget', () => {
  const nav = () => ({ dismissTo: jest.fn(), push: jest.fn(), dismissAll: jest.fn() });
  const at = (pathname: string, canDismiss = false) => ({ pathname, canDismiss });

  test('tabs: back to the tabs and select it; nothing when already there', () => {
    const r = nav();
    expect(openTarget({ kind: 'tab', tab: 'pc' }, at('/settings'), r)).toBeNull();
    expect(r.dismissTo).toHaveBeenCalledWith('/pc');
    const same = nav();
    openTarget({ kind: 'tab', tab: 'pc' }, at('/pc'), same);
    expect(same.dismissTo).not.toHaveBeenCalled();
  });

  test('session: Claude tab first, then the chat on top (Back → Sessions)', () => {
    const r = nav();
    openTarget({ kind: 'session', id: 'abc' }, at('/files'), r);
    expect(r.dismissTo).toHaveBeenCalledWith('/claude');
    expect(r.push).toHaveBeenCalledWith({ pathname: '/session/[id]', params: { id: 'abc' } });
    expect(r.dismissTo.mock.invocationCallOrder[0]).toBeLessThan(r.push.mock.invocationCallOrder[0]);
  });

  test('session already open: nothing', () => {
    const r = nav();
    openTarget({ kind: 'session', id: 'abc' }, at('/session/abc'), r);
    expect(r.dismissTo).not.toHaveBeenCalled();
    expect(r.push).not.toHaveBeenCalled();
  });

  test('folder from elsewhere: step 1 selects the Files tab and asks to be called again on /files', () => {
    const r = nav();
    expect(openTarget({ kind: 'folder', path: 'D:\\Projects' }, at('/claude'), r)).toBe('/files');
    expect(r.dismissTo).toHaveBeenCalledWith('/files');
    expect(r.push).not.toHaveBeenCalled();
  });

  test('folder on the Files tab: back to This PC, then the folder on top (Back → This PC)', () => {
    const r = nav();
    expect(openTarget({ kind: 'folder', path: 'D:\\Projects' }, at('/files'), r)).toBeNull();
    expect(r.dismissAll).not.toHaveBeenCalled(); // nothing to pop
    expect(r.dismissTo).toHaveBeenCalledWith('/files');
    expect(r.push).toHaveBeenCalledWith({ pathname: '/files', params: { path: 'D:\\Projects' } });
    expect(r.dismissTo.mock.invocationCallOrder[0]).toBeLessThan(r.push.mock.invocationCallOrder[0]);
  });

  test('folder from deeper in the Files stack (a folder, a file’s details): pop the stack first', () => {
    for (const here of ['/files', '/files/file']) {
      const r = nav();
      expect(openTarget({ kind: 'folder', path: 'D:\\Projects' }, at(here, true), r)).toBeNull();
      expect(r.dismissAll).toHaveBeenCalledTimes(1);
      expect(r.dismissAll.mock.invocationCallOrder[0]).toBeLessThan(r.push.mock.invocationCallOrder[0]);
    }
  });

  test('pcremote://files: from another tab in two steps; inside the Files stack straight back to This PC', () => {
    const away = nav();
    expect(openTarget({ kind: 'tab', tab: 'files' }, at('/claude'), away)).toBe('/files');
    expect(away.dismissTo).toHaveBeenCalledWith('/files');
    expect(away.dismissAll).not.toHaveBeenCalled();
    for (const here of ['/files', '/files/file']) {
      const r = nav();
      expect(openTarget({ kind: 'tab', tab: 'files' }, at(here, true), r)).toBeNull();
      expect(r.dismissAll).toHaveBeenCalledTimes(1);
      expect(r.dismissTo).toHaveBeenCalledWith('/files'); // also clears a ?path= on the stack's root
      expect(r.push).not.toHaveBeenCalled();
    }
  });
});
