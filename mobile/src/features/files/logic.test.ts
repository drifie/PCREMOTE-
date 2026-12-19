import { ApiError } from '@/shared/api';
import { hasThumbnail, iconFor, kindOf, shortcutIcon } from './kinds';
import { driveSubtitle, fileDate, fileSubtitle, itemCount } from './labels';
import { createLimiter } from './limiter';
import { moreMenuSections, titleMenuSections } from './menus';
import { mockEntries, mockList, mockRoots, mockStat } from './mocks';
import { goToFolder } from './navigation';
import { ancestorsOf, baseName, fitFileName, fitTitle, isDriveRoot, parentOf, pathKey, samePath, shortPath } from './paths';
import { countMode, thumbnailAllowed } from './rowLoads';
import { chooseSort, DEFAULT_PREFS, getListPrefs, resetListPrefs, setListPrefs, toggleHidden } from './prefs';
import { fileSource, fileVersion } from './source';
import type { FileEntry } from './types';
import { createMockClient } from '@/shared/mock';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), dismiss: jest.fn(), replace: jest.fn() } }));
const { router } = jest.requireMock('expo-router') as { router: Record<string, jest.Mock> };

afterEach(() => {
  jest.clearAllMocks();
  resetListPrefs();
});

describe('paths', () => {
  test('pathKey is case-insensitive and drops a trailing backslash (not on drive roots)', () => {
    expect(pathKey('D:\\Projects\\')).toBe('d:\\projects');
    expect(pathKey('d:')).toBe('d:\\');
    expect(pathKey('D:\\')).toBe('d:\\');
    expect(samePath('D:\\Projects', 'd:\\PROJECTS\\')).toBe(true);
    expect(samePath('D:\\Projects', 'D:\\Project')).toBe(false);
  });

  test('baseName / parentOf / isDriveRoot', () => {
    expect(baseName('D:\\Projects\\invoice-tool')).toBe('invoice-tool');
    expect(baseName('d:\\')).toBe('D:');
    expect(baseName('\\\\nas\\share')).toBe('share');
    expect(parentOf('D:\\Projects\\invoice-tool')).toBe('D:\\Projects');
    expect(parentOf('D:\\Projects')).toBe('D:\\');
    expect(parentOf('D:\\')).toBeNull();
    expect(parentOf('\\\\nas\\share\\photos')).toBe('\\\\nas\\share');
    expect(parentOf('\\\\nas\\share')).toBeNull();
    expect(isDriveRoot('C:\\')).toBe(true);
    expect(isDriveRoot('C:\\Users')).toBe(false);
  });

  test('ancestorsOf lists the folders above, nearest first', () => {
    expect(ancestorsOf('D:\\Projects\\invoice-tool\\src')).toEqual(['D:\\Projects\\invoice-tool', 'D:\\Projects', 'D:\\']);
    expect(ancestorsOf('D:\\')).toEqual([]);
  });

  test('fitTitle shortens long folder names for the large title', () => {
    expect(fitTitle('Projects')).toBe('Projects');
    expect(fitTitle('System Volume Information')).toBe('System Volume Inf…');
    expect(fitTitle('exactly-eighteen!!')).toBe('exactly-eighteen!!');
  });

  test('shortPath keeps the drive and the end of a long path (the folder you are in)', () => {
    expect(shortPath('D:\\Projects')).toBe('D:\\Projects');
    const long = 'D:\\Projects\\invoice-tool\\src\\very-long-folder-name-here';
    expect(shortPath(long, 40)).toBe('D:\\…\\src\\very-long-folder-name-here');
    expect(shortPath(long, 40).length).toBeLessThanOrEqual(40);
    expect(shortPath(long, 60)).toBe(long);
    // a last name longer than the line keeps its end
    const huge = `D:\\${'x'.repeat(30)}${'end-of-name'}`;
    expect(shortPath(huge, 20)).toBe(`…${'x'.repeat(8)}end-of-name`);
    expect(Array.from(shortPath(huge, 20))).toHaveLength(20);
  });

  test('fitFileName keeps the start and the extension of a long file name', () => {
    expect(fitFileName('notes.txt')).toBe('notes.txt');
    const short = fitFileName('invoice-2026-12-final-signed.pdf');
    expect(short).toMatch(/^invoice-.*….*\.pdf$/);
    expect(Array.from(short)).toHaveLength(19);
    expect(fitFileName('a-very-long-name-without-any-extension')).toBe('a-very-long…tension');
  });
});

describe('kinds', () => {
  const f = (ext: string, size = 1000): Pick<FileEntry, 'type' | 'ext' | 'size'> => ({ type: 'file', ext, size });
  test('icons per kind (design: folder, doc for pdf, doc.text for txt)', () => {
    expect(iconFor({ type: 'dir', ext: '' })).toBe('folder');
    expect(iconFor(f('pdf'))).toBe('doc');
    expect(iconFor(f('txt'))).toBe('doc.text');
    expect(iconFor(f('mp4'))).toBe('film');
    expect(iconFor(f('zip'))).toBe('doc.zipper');
    expect(iconFor(f('ts'))).toBe('chevron.left.forwardslash.chevron.right');
    expect(iconFor(f('weird'))).toBe('doc');
    expect(kindOf(f('HEIC'.toLowerCase()))).toBe('image');
    expect(shortcutIcon('downloads')).toBe('arrow.down.circle');
  });

  test('only small images get a thumbnail (phone-photo size, the row loads the whole file)', () => {
    expect(hasThumbnail(f('jpg', 3_000_000))).toBe(true);
    expect(hasThumbnail(f('jpg', 4_000_000))).toBe(true);
    expect(hasThumbnail(f('png', 6_400_000))).toBe(false);
    expect(hasThumbnail(f('jpg', 40_000_000))).toBe(false);
    expect(hasThumbnail(f('jpg', 0))).toBe(false);
    expect(hasThumbnail(f('mp4', 1000))).toBe(false);
    expect(hasThumbnail({ type: 'dir', ext: '', size: null })).toBe(false);
  });
});

describe('labels', () => {
  const now = new Date(2026, 11, 18, 15, 0).getTime(); // Fri 18 Dec 2026
  test('fileDate: time today, Yesterday, weekday, date', () => {
    expect(fileDate(new Date(2026, 11, 18, 9, 5).toISOString(), now)).toBe('09:05');
    expect(fileDate(new Date(2026, 11, 17, 9).toISOString(), now)).toBe('Yesterday');
    expect(fileDate(new Date(2026, 11, 14, 9).toISOString(), now)).toBe('Mon');
    expect(fileDate(new Date(2026, 11, 12, 9).toISOString(), now)).toBe('12 Dec');
    expect(fileDate('garbage', now)).toBe('');
  });

  test('itemCount / fileSubtitle / driveSubtitle wording from the design', () => {
    expect(itemCount(24)).toBe('24 items');
    expect(itemCount(1)).toBe('1 item');
    expect(itemCount(0)).toBe('Empty');
    expect(itemCount(1260)).toBe('1,260 items');
    const pdf: FileEntry = { name: 'invoice-2026-12.pdf', path: 'D:\\Projects\\invoice-2026-12.pdf', type: 'file', size: 2_400_000, modifiedAt: new Date(2026, 11, 17, 9).toISOString(), ext: 'pdf', hidden: false };
    expect(fileSubtitle(pdf, now)).toBe('2.4 MB · Yesterday');
    expect(driveSubtitle({ name: 'C:', path: 'C:\\', totalBytes: 512e9, freeBytes: 182.4e9 })).toBe('182 GB free of 512 GB');
    expect(driveSubtitle({ name: 'E:', path: 'E:\\', totalBytes: null, freeBytes: 5e9 })).toBe('5 GB free');
    expect(driveSubtitle({ name: 'E:', path: 'E:\\', totalBytes: null, freeBytes: null })).toBe('Drive');
  });
});

describe('prefs', () => {
  test('defaults to newest first; picking the active sort flips the order, a new sort starts at its default', () => {
    expect(getListPrefs()).toEqual(DEFAULT_PREFS);
    expect(DEFAULT_PREFS).toEqual({ sort: 'date', order: 'desc', showHidden: false });
    chooseSort('date');
    expect(getListPrefs().order).toBe('asc');
    chooseSort('name');
    expect(getListPrefs()).toMatchObject({ sort: 'name', order: 'asc' });
    chooseSort('size');
    expect(getListPrefs()).toMatchObject({ sort: 'size', order: 'desc' });
    toggleHidden();
    expect(getListPrefs().showHidden).toBe(true);
    setListPrefs({ showHidden: false });
    expect(getListPrefs().showHidden).toBe(false);
  });
});

describe('row loads (counts and thumbnails only for rows the user looks at)', () => {
  const none = new Set<string>();
  test('counts: first 30 folders only, on screen only, never while the screen is hidden', () => {
    const view = { focused: true, onScreen: null, seen: none };
    expect(countMode(0, 'a', view)).toBe(true);
    expect(countMode(13, 'a', view)).toBe(true);
    expect(countMode(14, 'a', view)).toBe(false); // before the list reports: first screenful only
    expect(countMode(30, 'a', view)).toBeNull();
    const scrolled = { focused: true, onScreen: new Set(['b']), seen: new Set(['a', 'b']) };
    expect(countMode(2, 'a', scrolled)).toBe(false);
    expect(countMode(20, 'b', scrolled)).toBe(true);
    expect(countMode(40, 'b', scrolled)).toBeNull();
    expect(countMode(0, 'b', { ...scrolled, focused: false })).toBe(false);
  });

  test('thumbnails: first screenful, then once a row has been on screen', () => {
    expect(thumbnailAllowed(3, 'a', { focused: true, onScreen: null, seen: none })).toBe(true);
    expect(thumbnailAllowed(50, 'a', { focused: true, onScreen: null, seen: none })).toBe(false);
    expect(thumbnailAllowed(50, 'a', { focused: false, onScreen: new Set(), seen: new Set(['a']) })).toBe(true);
    expect(thumbnailAllowed(50, 'a', { focused: true, onScreen: new Set(['a']), seen: none })).toBe(true);
  });
});

describe('image source (versioned download URL shared by row thumbnail and preview)', () => {
  const api = createMockClient({});
  const entry = { path: 'C:\\Users\\me\\Pictures\\shot.png', size: 1200, modifiedAt: '2026-12-01T10:00:00.000Z' };
  test('same file → same URL (list → preview cache hit); re-saved file → new URL', () => {
    expect(fileSource(api, entry).uri).toBe(fileSource(api, { ...entry }).uri);
    expect(fileSource(api, entry).uri).toContain(`v=${fileVersion(entry)}`);
    expect(fileSource(api, { ...entry, size: 1300 }).uri).not.toBe(fileSource(api, entry).uri);
    expect(fileSource(api, { ...entry, modifiedAt: '2026-12-02T10:00:00.000Z' }).uri).not.toBe(fileSource(api, entry).uri);
  });
  test('the version ignores how the date is written (list vs stat)', () => {
    expect(fileVersion(entry)).toBe(fileVersion({ ...entry, modifiedAt: '2026-12-01T10:00:00Z' }));
    expect(fileVersion({ size: null, modifiedAt: 'garbage' })).toBe('0-garbage');
  });
});

describe('limiter', () => {
  test('runs at most N jobs at once and keeps going after failures', async () => {
    const run = createLimiter(2);
    let active = 0;
    let peak = 0;
    const job = (fail = false) => async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      if (fail) throw new Error('x');
      return 1;
    };
    const results = await Promise.allSettled([run(job()), run(job(true)), run(job()), run(job()), run(job())]);
    expect(peak).toBe(2);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled', 'fulfilled', 'fulfilled']);
  });

  test('a job aborted while waiting never starts', async () => {
    const run = createLimiter(1);
    let release!: () => void;
    const first = run(() => new Promise<void>((r) => (release = r)));
    const ctrl = new AbortController();
    const started = jest.fn(async () => 1);
    const second = run(started, ctrl.signal);
    ctrl.abort();
    release();
    await first;
    await expect(second).rejects.toBeDefined();
    expect(started).not.toHaveBeenCalled();
  });
});

describe('menus', () => {
  test('"…" menu: sort with a checkmark + order, show hidden, copy path', () => {
    const onSort = jest.fn();
    const sections = moreMenuSections({ sort: 'date', order: 'desc', showHidden: true }, { onSort, onToggleHidden: jest.fn(), onCopyPath: jest.fn() });
    const sort = sections[0].items;
    expect(sort.map((i) => [i.title, i.checked, i.subtitle])).toEqual([
      ['Name', false, undefined],
      ['Date', true, 'Newest first'],
      ['Size', false, undefined],
    ]);
    sort[2].onPress();
    expect(onSort).toHaveBeenCalledWith('size');
    expect(sections[1].items[0]).toMatchObject({ title: 'Show hidden files', checked: true });
    expect(sections[2].items[0].title).toBe('Copy path');
  });

  test('title menu: parent folders nearest first, then This PC', () => {
    const go = jest.fn();
    const [section] = titleMenuSections('D:\\Projects\\invoice-tool', 'LAPTOP', go);
    expect(section.items.map((i) => i.title)).toEqual(['Projects', 'D:', 'This PC']);
    expect(section.items.map((i) => i.icon)).toEqual(['folder', 'internaldrive', 'desktopcomputer']);
    section.items[1].onPress();
    expect(go).toHaveBeenCalledWith('D:\\');
    section.items[2].onPress();
    expect(go).toHaveBeenLastCalledWith(null);
  });
});

describe('goToFolder', () => {
  const state = {
    index: 3,
    routes: [
      { name: 'index', params: {} },
      { name: 'index', params: { path: 'D:\\' } },
      { name: 'index', params: { path: 'D:\\Projects' } },
      { name: 'index', params: { path: 'D:\\Projects\\invoice-tool' } },
    ],
  };
  test('goes back when the folder is already in the stack', () => {
    goToFolder('d:\\projects', state);
    expect(router.dismiss).toHaveBeenCalledWith(1);
    goToFolder(null, state);
    expect(router.dismiss).toHaveBeenLastCalledWith(3);
    expect(router.replace).not.toHaveBeenCalled();
  });
  test('replaces the screen when it is not (opened from a deep link)', () => {
    goToFolder('D:\\Projects', { index: 0, routes: [{ name: 'index', params: { path: 'D:\\Projects\\invoice-tool' } }] });
    expect(router.replace).toHaveBeenCalledWith({ pathname: '/files', params: { path: 'D:\\Projects' } });
    goToFolder(null, undefined);
    expect(router.replace).toHaveBeenLastCalledWith('/files');
  });
});

describe('mocks', () => {
  test('D:\\Projects matches the design, newest first by date', () => {
    const r = mockList({ path: 'D:\\Projects', sort: 'date', order: 'desc' });
    expect(r.items.map((e) => e.name)).toEqual(['invoice-tool', 'portfolio-site', 'scripts', 'invoice-2026-12.pdf', 'demo-recording.mp4', 'notes.txt']);
    expect(r).toMatchObject({ path: 'D:\\Projects', parent: 'D:\\', total: 6, nextCursor: null });
    expect(mockList({ path: 'D:\\Projects\\invoice-tool', limit: '1' }).total).toBe(24);
    expect(mockList({ path: 'D:\\Projects\\portfolio-site', limit: '1' }).total).toBe(57);
    expect(mockList({ path: 'D:\\Projects\\scripts', limit: '1' }).total).toBe(9);
  });

  test('hidden entries only with showHidden; name sort keeps folders first', () => {
    expect(mockList({ path: 'D:\\Projects', showHidden: 'true' }).total).toBe(7);
    const byName = mockList({ path: 'D:\\Projects', sort: 'name' }).items.map((e) => e.name);
    expect(byName.slice(0, 3)).toEqual(['invoice-tool', 'portfolio-site', 'scripts']);
    expect(byName[3]).toBe('demo-recording.mp4');
  });

  test('paging with cursors covers every row once', () => {
    const first = mockList({ path: 'C:\\Users\\me\\Downloads', limit: '200' });
    expect(first.items).toHaveLength(200);
    expect(first.total).toBe(260);
    const second = mockList({ path: 'C:\\Users\\me\\Downloads', limit: '200', cursor: first.nextCursor! });
    expect(second.items).toHaveLength(60);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.items, ...second.items].map((e) => e.path)).size).toBe(260);
    expect(() => mockList({ path: 'C:\\Users\\me\\Downloads', sort: 'size', cursor: first.nextCursor! })).toThrow(ApiError);
  });

  test('errors like the server', () => {
    const code = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return `${(e as ApiError).status} ${(e as ApiError).code}`;
      }
      return 'ok';
    };
    expect(code(() => mockEntries('D:\\System Volume Information'))).toBe('403 access_denied');
    expect(code(() => mockEntries('Z:\\x'))).toBe('503 drive_not_responding');
    expect(code(() => mockEntries('D:\\Nope'))).toBe('404 not_found');
    expect(code(() => mockEntries('D:\\Projects\\notes.txt'))).toBe('400 not_a_directory');
    expect(code(() => mockList({}))).toBe('400 invalid_request');
    expect(code(() => mockList({ path: 'relative\\x' }))).toBe('400 invalid_path');
    // like the server's checkWindowsPath: no UNC shares, no drive-relative "C:"
    expect(code(() => mockList({ path: '\\\\nas\\share' }))).toBe('400 invalid_path');
    expect(code(() => mockList({ path: '//nas/share' }))).toBe('400 invalid_path');
    expect(code(() => mockList({ path: 'C:' }))).toBe('400 invalid_path');
    expect(code(() => mockList({ path: 'C:Users' }))).toBe('400 invalid_path');
    expect(mockList({ path: 'd:/projects/' }).path).toBe('D:\\projects');
    expect(mockList({ path: 'd:\\' }).path).toBe('D:\\');
    // limit like the server's schema: integer 1–1000
    expect(code(() => mockList({ path: 'D:\\Projects', limit: '1001' }))).toBe('400 invalid_request');
    expect(code(() => mockList({ path: 'D:\\Projects', limit: '0' }))).toBe('400 invalid_request');
    expect(code(() => mockList({ path: 'D:\\Projects', limit: 'abc' }))).toBe('400 invalid_request');
    expect(mockList({ path: 'D:\\Projects', limit: '1000' }).items).toHaveLength(6);
  });

  test('stat and roots', () => {
    expect(mockStat('D:\\Projects\\notes.txt')).toMatchObject({ name: 'notes.txt', size: 3000, ext: 'txt', parent: 'D:\\Projects' });
    expect(mockStat('D:\\')).toMatchObject({ name: 'D:', type: 'dir', parent: null });
    expect(mockRoots.drives.map((d) => d.name)).toEqual(['C:', 'D:']);
    expect(mockRoots.shortcuts.map((s) => s.id)).toEqual(['desktop', 'documents', 'downloads', 'pictures', 'videos']);
    // every shortcut opens
    for (const s of mockRoots.shortcuts) expect(() => mockList({ path: s.path })).not.toThrow();
  });
});
