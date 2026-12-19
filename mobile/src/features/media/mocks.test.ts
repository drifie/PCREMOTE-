import { mockMedia } from '@/core/api/mock-media';
import { ApiError } from '@/shared/api';
import { createMockClient } from '@/shared/mock';
import { thumbSource } from './grid';
import { mediaMocks, mockFolders, mockLibrary, mockPlayback, mockStatus } from './mocks';
import type { MediaFolder, MediaItem } from './types';

const api = createMockClient(mediaMocks);
type Page = { items: MediaItem[]; nextCursor: string | null };

test('the first two days reproduce the design, and each tile maps to its design photo in mock mode', () => {
  const lib = mockLibrary();
  const photoOf = (i: MediaItem) => /photos\/(p\d+)\.jpg/.exec(mockMedia(`/api/media/items/${i.id}/thumb`, { size: 512 }).uri)?.[1];
  expect(lib.slice(0, 9).map(photoOf)).toEqual(['p1015', 'p1067', 'p1060', 'p1025', 'p1018', 'p42', 'p1050', 'p57', 'p1043']);
  expect(lib.slice(9, 12).map(photoOf)).toEqual(['p29', 'p76', 'p96']);
  expect(lib[1]).toMatchObject({ name: 'city-sunset.mov', type: 'video', durationSec: 42, playUrl: `/api/media/items/${lib[1].id}/play` });
  expect(lib[7]).toMatchObject({ name: 'street-walk.mp4', durationSec: 135 });
  // the thumbnail URL the app builds (with ?v=) still maps to the same photo
  expect(thumbSource({ ...api, media: mockMedia }, lib[0], 512).uri).toBe('/mock/photos/p1015.jpg');
});

test('library: ids are server-shaped (32 hex), unique, newest first, first item today', () => {
  const lib = mockLibrary();
  expect(lib.every((i) => /^[0-9a-f]{32}$/.test(i.id))).toBe(true);
  expect(new Set(lib.map((i) => i.id)).size).toBe(lib.length);
  const times = lib.map((i) => Date.parse(i.takenAt));
  expect([...times].sort((a, b) => b - a)).toEqual(times);
  expect(new Date(times[0]).toDateString()).toBe(new Date().toDateString());
  expect(lib.length).toBeGreaterThan(120); // more than one page
});

test('GET /api/media/items pages with cursor and filters by type', async () => {
  const first = await api.get<Page>('/api/media/items', { query: { limit: 100 } });
  expect(first.items).toHaveLength(100);
  expect(first.nextCursor).toBe('100');
  const second = await api.get<Page>('/api/media/items', { query: { limit: 100, cursor: first.nextCursor } });
  expect(second.items[0].id).not.toBe(first.items[0].id);
  const videos = await api.get<Page>('/api/media/items', { query: { type: 'video', limit: 500 } });
  expect(videos.items.length).toBeGreaterThan(3);
  expect(videos.items.every((i) => i.type === 'video')).toBe(true);
  expect(videos.nextCursor).toBeNull();
  await expect(api.get('/api/media/items', { query: { type: 'gif' } })).rejects.toMatchObject({ status: 400 });
  await expect(api.get('/api/media/items', { query: { cursor: 'x' } })).rejects.toMatchObject({ code: 'invalid_cursor' });
});

test('folder filter: direct, recursive, and 404 outside the gallery', async () => {
  const folders = mockFolders();
  const trips = folders.find((f) => f.name === 'Norway 2026') as MediaFolder;
  const page = await api.get<Page>('/api/media/items', { query: { folder: trips.path, limit: 500 } });
  expect(page.items).toHaveLength(trips.count);
  expect(page.items.every((i) => i.folder === trips.path)).toBe(true);
  const rec = await api.get<Page>('/api/media/items', { query: { folder: 'C:\\Users\\PC\\Pictures', recursive: true, limit: 500 } });
  expect(rec.items.length).toBeGreaterThan(trips.count);
  const err = await api.get('/api/media/items', { query: { folder: 'D:\\Elsewhere' } }).catch((e) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect(err).toMatchObject({ status: 404, code: 'not_found' });
});

test('folders, status, item, refresh', async () => {
  const folders = (await api.get<{ items: MediaFolder[] }>('/api/media/folders')).items;
  const status = mockStatus();
  expect(folders.reduce((n, f) => n + f.count, 0)).toBe(status.count);
  expect(status.photoCount + status.videoCount).toBe(status.count);
  expect(folders.every((f) => f.photoCount + f.videoCount === f.count && /^[0-9a-f]{32}$/.test(f.coverId))).toBe(true);
  const id = mockLibrary()[0].id;
  expect(await api.get<MediaItem>(`/api/media/items/${id}`)).toMatchObject({ id });
  await expect(api.get(`/api/media/items/${'0'.repeat(32)}`)).rejects.toMatchObject({ status: 404 });
  expect(await api.post('/api/media/refresh')).toEqual({ status: 'started' });
});

test('the library has clips the PC converts (MKV / AVI → HLS on the GPU), so mock mode shows that path too', () => {
  const videos = mockLibrary().filter((i) => i.type === 'video');
  const converted = videos.filter((i) => mockPlayback(i).mode === 'hls');
  expect(converted.map((i) => i.ext).sort()).toEqual(['avi', 'mkv']);
  expect(mockPlayback(converted[0])).toMatchObject({ reason: 'container_not_supported', device: 'gpu', contentType: 'application/vnd.apple.mpegurl' });
  expect(videos.filter((i) => mockPlayback(i).mode === 'direct').length).toBeGreaterThan(converted.length);
});
