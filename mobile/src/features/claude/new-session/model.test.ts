import { renderHook } from '@testing-library/react-native';
import { sampleSessions } from '../mocks';
import type { SessionSummary } from '../types';
import { pickFolder, takePickedFolder, usePickedFolder } from './handoff';
import { canStart, folderChips, folderName, parentFolder, recentFolders, sameFolder } from './model';

const NOW = Date.parse('2026-12-18T12:00:00Z');

test('folderName / parentFolder on Windows paths', () => {
  expect(folderName('D:\\Projects\\invoice-tool')).toBe('invoice-tool');
  expect(folderName('D:\\Projects\\invoice-tool\\')).toBe('invoice-tool');
  expect(folderName('D:\\')).toBe('D:');
  expect(parentFolder('D:\\Projects\\invoice-tool')).toBe('D:\\Projects');
  expect(parentFolder('D:\\Projects\\')).toBe('D:\\');
  expect(parentFolder('D:\\')).toBeNull();
  expect(parentFolder('D:')).toBeNull();
  expect(parentFolder('C:/Users/me')).toBe('C:/Users');
  expect(parentFolder('relative')).toBeNull();
});

test('sameFolder ignores case, slashes and a trailing separator', () => {
  expect(sameFolder('D:\\Projects\\A', 'd:/projects/a/')).toBe(true);
  expect(sameFolder('D:\\Projects\\A', 'D:\\Projects\\B')).toBe(false);
  expect(sameFolder(null, 'x')).toBe(false);
});

test('recent folders: newest first, one per folder, no folderless sessions, capped', () => {
  const list = sampleSessions(NOW);
  const dup: SessionSummary = { ...list[3], id: 'dup', cwd: 'd:\\projects\\PORTFOLIO-SITE', updatedAt: new Date(NOW - 90 * 86_400_000).toISOString() };
  const none: SessionSummary = { ...list[0], id: 'none', cwd: null, updatedAt: new Date(NOW + 1).toISOString() };
  const recent = recentFolders([...list.reverse(), dup, none]);
  expect(recent.slice(0, 4).map((f) => f.name)).toEqual(['portfolio-site', 'invoice-tool', 'pc-remote', 'notes-app']);
  expect(recent.filter((f) => f.name.toLowerCase() === 'portfolio-site')).toHaveLength(1);
  expect(recentFolders(list, 3)).toHaveLength(3);
});

test('chips leave out the chosen folder; canStart needs a folder and a prompt', () => {
  const recent = recentFolders(sampleSessions(NOW));
  expect(folderChips(recent, 'D:\\Projects\\invoice-tool').map((f) => f.name).slice(0, 3)).toEqual(['portfolio-site', 'pc-remote', 'notes-app']);
  expect(folderChips(recent, null, 2)).toHaveLength(2);
  expect(canStart('D:\\x', ' go ')).toBe(true);
  expect(canStart('D:\\x', '   ')).toBe(false);
  expect(canStart(null, 'go')).toBe(false);
  expect(canStart('  ', 'go')).toBe(false);
});

test('folder hand-off: picked before mounting is taken once; picks while mounted arrive', async () => {
  pickFolder('D:\\early');
  const fn = jest.fn();
  const h = await renderHook(() => usePickedFolder(fn));
  expect(fn).toHaveBeenCalledWith('D:\\early');
  pickFolder('D:\\later');
  expect(fn).toHaveBeenLastCalledWith('D:\\later');
  expect(takePickedFolder()).toBeNull();
  await h.unmount();
  pickFolder('D:\\after');
  expect(fn).toHaveBeenCalledTimes(2);
  expect(takePickedFolder()).toBe('D:\\after');
});
