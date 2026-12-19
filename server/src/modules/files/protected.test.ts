import assert from 'node:assert/strict';
import { test } from 'node:test';
import { APP_ROOT, defaultProtectedFolders, findProtectedFolder } from './protected.ts';

/** A fake realpath: maps junction paths to their targets; anything else resolves to itself. */
function fakeRealpath(links: Record<string, string>, missing: string[] = []) {
  return async (p: string) => {
    if (missing.some((m) => m.toLowerCase() === p.toLowerCase())) {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    }
    for (const [from, to] of Object.entries(links)) {
      if (p.toLowerCase() === from.toLowerCase() || p.toLowerCase().startsWith(`${from.toLowerCase()}\\`)) {
        return to + p.slice(from.length);
      }
    }
    return p;
  };
}

test('defaultProtectedFolders: data dir, program folder, both Startup folders', () => {
  const f = defaultProtectedFolders('C:\\Data\\PCRemote', {
    APPDATA: 'C:\\Users\\me\\AppData\\Roaming',
    ProgramData: 'C:\\ProgramData',
  });
  assert.deepEqual(f, [
    'C:\\Data\\PCRemote',
    APP_ROOT,
    'C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup',
    'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\StartUp',
  ]);
  assert.deepEqual(defaultProtectedFolders('C:\\D', {}), ['C:\\D', APP_ROOT]);
  assert.ok(APP_ROOT.toLowerCase().endsWith('\\server'), APP_ROOT);
});

test('findProtectedFolder: the folder itself and anything below it, case-insensitive', async () => {
  const rp = fakeRealpath({});
  const folders = ['C:\\Data\\PCRemote'];
  assert.equal(await findProtectedFolder('C:\\Data\\PCRemote', folders, rp), 'C:\\Data\\PCRemote');
  assert.equal(await findProtectedFolder('c:\\data\\pcremote\\sub', folders, rp), 'C:\\Data\\PCRemote');
  assert.equal(await findProtectedFolder('C:\\Data\\PCRemote2', folders, rp), null);
  assert.equal(await findProtectedFolder('C:\\Data', folders, rp), null);
  assert.equal(await findProtectedFolder('C:\\Users\\me\\Downloads', folders, rp), null);
});

test('findProtectedFolder: a junction pointing INTO a protected folder is caught', async () => {
  const rp = fakeRealpath({ 'C:\\Users\\me\\Desktop\\sneaky': 'C:\\Data\\PCRemote' });
  assert.equal(
    await findProtectedFolder('C:\\Users\\me\\Desktop\\sneaky', ['C:\\Data\\PCRemote'], rp),
    'C:\\Data\\PCRemote',
  );
});

test('findProtectedFolder: a protected folder that is itself a junction is resolved too', async () => {
  const rp = fakeRealpath({ 'C:\\Data\\PCRemote': 'D:\\real\\pcr' });
  assert.equal(await findProtectedFolder('D:\\real\\pcr\\x', ['C:\\Data\\PCRemote'], rp), 'C:\\Data\\PCRemote');
});

test('findProtectedFolder: device-namespace realpath results are normalized', async () => {
  const rp = async (p: string) => (p === 'E:\\link' ? '\\\\?\\C:\\Data\\PCRemote' : p);
  assert.equal(await findProtectedFolder('E:\\link', ['C:\\Data\\PCRemote'], rp), 'C:\\Data\\PCRemote');
});

test('findProtectedFolder: unresolvable / invalid entries fall back to the path check', async () => {
  const rp = fakeRealpath({}, ['C:\\Data\\PCRemote', 'C:\\x']);
  assert.equal(await findProtectedFolder('C:\\Data\\PCRemote\\a', ['C:\\Data\\PCRemote'], rp), 'C:\\Data\\PCRemote');
  assert.equal(await findProtectedFolder('C:\\x', ['relative\\path', '\\\\server\\share'], rp), null);
});
