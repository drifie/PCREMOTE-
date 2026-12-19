import { checkFolderPath, hrefOf, parseDeepLink, type DeepLinkResult } from './parse';

const opened = (r: DeepLinkResult) => (r.kind === 'open' ? hrefOf(r.target) : r.kind);

describe('known links map to their screens', () => {
  test.each([
    // the exact URLs the server puts on Bark notifications
    ['pcremote://claude/session/7f3c2a10-9b1e-4c55-a2b4-0d9e8c6f1a23', '/session/7f3c2a10-9b1e-4c55-a2b4-0d9e8c6f1a23'],
    ['pcremote://pc', '/pc'],
    ['pcremote://claude', '/claude'],
    ['pcremote://files?path=D%3A%5CProjects%5Cinvoice-tool', `/files?path=${encodeURIComponent('D:\\Projects\\invoice-tool')}`],
    // tolerated spellings of the same links
    ['pcremote://pc/', '/pc'],
    ['pcremote:///pc', '/pc'],
    ['pcremote:///claude/session/abc', '/session/abc'],
    ['PCREMOTE://PC', '/pc'],
    ['pcremote://Claude/Session/AbC_1-2', '/session/AbC_1-2'],
    ['pcremote://files', '/files'],
    ['pcremote://files?path=', '/files'],
    ['pcremote://files/?path=C:/Users/me', `/files?path=${encodeURIComponent('C:/Users/me')}`],
    ['pcremote://files?path=D:\\Projects', `/files?path=${encodeURIComponent('D:\\Projects')}`],
    ['pcremote://pc?utm=bark&group=x', '/pc'],
    ['pcremote://claude/session/abc#frag', '/session/abc'],
    ['pcremote://claude/session/s%31', '/session/s1'],
    // Expo Go and already-stripped paths
    ['exp://192.168.1.5:8081/--/claude/session/abc', '/session/abc'],
    ['exps://u.expo.dev/x/--/pc', '/pc'],
    ['/claude/session/abc', '/session/abc'],
    ['/files?path=C%3A%5C', `/files?path=${encodeURIComponent('C:\\')}`],
  ])('%s → %s', (url, href) => {
    expect(opened(parseDeepLink(url))).toBe(href);
  });

  test('a plus in a folder name stays a plus; unicode names survive', () => {
    const r = parseDeepLink(`pcremote://files?path=${encodeURIComponent('D:\\Code\\C++ notes\\Résumé')}`);
    expect(r).toEqual({ kind: 'open', target: { kind: 'folder', path: 'D:\\Code\\C++ notes\\Résumé' } });
    expect(parseDeepLink('pcremote://files?path=D:\\a+b')).toEqual({ kind: 'open', target: { kind: 'folder', path: 'D:\\a+b' } });
  });

  test('href round-trips the folder path through encodeURIComponent', () => {
    const path = 'D:\\Projects\\a&b=c?#%';
    expect(hrefOf({ kind: 'folder', path })).toBe(`/files?path=${encodeURIComponent(path)}`);
    expect(decodeURIComponent(hrefOf({ kind: 'folder', path }).split('path=')[1])).toBe(path);
  });
});

describe('plain launches are the app root', () => {
  test.each(['', 'pcremote://', 'pcremote:///', '/', 'exp://192.168.1.5:8081', 'exp://192.168.1.5:8081/--/'])('%p → root', (url) => {
    expect(parseDeepLink(url)).toEqual({ kind: 'root' });
  });
});

describe('other apps’ URLs are ignored silently', () => {
  test.each([
    'exp+pc-remote://expo-development-client/?url=http%3A%2F%2F192.168.1.5%3A8081',
    'https://evil.example/claude/session/abc',
    'http://laptop:7420/api/pc/screen',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'pcremotex://pc',
  ])('%s → foreign', (url) => {
    expect(parseDeepLink(url).kind).toBe('foreign');
  });
});

describe('unknown and malicious pcremote links are rejected', () => {
  test.each([
    ['unknown host', 'pcremote://settings'],
    ['unknown host 2', 'pcremote://media/abc'],
    ['route-style path is not a link', 'pcremote://session/abc'],
    ['missing session id', 'pcremote://claude/session'],
    ['empty session id', 'pcremote://claude/session/'],
    ['extra segment', 'pcremote://claude/session/abc/stop'],
    ['unknown claude page', 'pcremote://claude/prompts'],
    ['pc subpage', 'pcremote://pc/screen'],
    ['files subpage', 'pcremote://files/download?path=C:\\a.txt'],
    ['traversal in id', 'pcremote://claude/session/..'],
    ['encoded traversal in id', 'pcremote://claude/session/%2E%2E'],
    ['encoded slash in id', 'pcremote://claude/session/a%2Fb'],
    ['encoded backslash in id', 'pcremote://claude/session/a%5Cb'],
    ['id starting with dash', 'pcremote://claude/session/-abc'],
    ['id with dot', 'pcremote://claude/session/a.b'],
    ['id with unicode', 'pcremote://claude/session/caf%C3%A9'],
    ['id too long', `pcremote://claude/session/${'a'.repeat(129)}`],
    ['NUL in id', 'pcremote://claude/session/a%00b'],
    ['newline', 'pcremote://pc\n'],
    ['raw space', 'pcremote://claude/session/a b'],
    ['raw control char', 'pcremote://pc\u0007'],
    ['malformed escape', 'pcremote://claude/session/%E0%A4%A'],
    ['malformed query escape', 'pcremote://files?path=%ZZ'],
    ['user info', 'pcremote://evil@pc'],
    ['port', 'pcremote://pc:80'],
    ['no //', 'pcremote:pc'],
    ['duplicate path param', 'pcremote://files?path=C%3A%5Ca&path=D%3A%5Cb'],
    ['relative folder', 'pcremote://files?path=Projects'],
    ['drive-relative folder', 'pcremote://files?path=C%3Afoo'],
    ['UNC share', 'pcremote://files?path=%5C%5Cserver%5Cshare'],
    ['device path', 'pcremote://files?path=%5C%5C%3F%5CC%3A%5C'],
    ['traversal in folder', 'pcremote://files?path=C%3A%5CUsers%5C..%5C..%5CWindows'],
    ['dot segment in folder', 'pcremote://files?path=C%3A%5C.%5CUsers'],
    ['alternate data stream', 'pcremote://files?path=C%3A%5Ca.txt%3Ahidden'],
    ['invalid Windows chars', 'pcremote://files?path=C%3A%5Ca%3Cb'],
    ['control char in folder', 'pcremote://files?path=C%3A%5Ca%0Ab'],
    ['folder too long', `pcremote://files?path=C%3A%5C${'a'.repeat(4100)}`],
    ['url too long', `pcremote://pc?x=${'a'.repeat(9000)}`],
  ])('%s', (_why, url) => {
    expect(parseDeepLink(url).kind).toBe('rejected');
  });

  test.each([null, undefined, 42, {}, ['pcremote://pc']])('non-strings (%p) are rejected', (v) => {
    expect(parseDeepLink(v).kind).toBe('rejected');
  });
});

describe('checkFolderPath', () => {
  test('accepts absolute drive paths with either separator', () => {
    expect(checkFolderPath('C:\\')).toBe('C:\\');
    expect(checkFolderPath('d:/media/Photos 2026')).toBe('d:/media/Photos 2026');
  });
  test('rejects everything the server would refuse, plus any .. segment', () => {
    for (const p of ['', 'C:', 'C:foo', '\\\\srv\\x', '//srv/x', 'C:\\a\\..\\b', 'C:\\a:b', 'C:\\a*b', 'C:\\a\u0001']) expect(checkFolderPath(p)).toBeNull();
  });
});
