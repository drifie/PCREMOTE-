import { attachmentLabel, isPermanentUploadStatus, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, MAX_PARALLEL_UPLOADS, photoCount, photosLabel, photoText, readyIds, room, stripProblem, stripReason, stripStatus, summarize, type Attachment } from './model';

const a = (key: string, p: Partial<Attachment> = {}): Attachment => ({ key, uri: `file:///${key}.jpg`, name: `${key}.jpg`, type: 'image/jpeg', state: 'ready', progress: 1, id: `id-${key}`, ...p });

test('summary: ready only when nothing uploads or failed', () => {
  expect(summarize([])).toEqual({ count: 0, uploading: 0, failed: 0, refused: 0, bytes: 0, tooLarge: false, ready: true });
  expect(summarize([a('1', { bytes: 900 }), a('2', { state: 'uploading', progress: 0.3, id: undefined })])).toEqual({
    count: 2,
    uploading: 1,
    failed: 0,
    refused: 0,
    bytes: 900,
    tooLarge: false,
    ready: false,
  });
  expect(summarize([a('1'), a('2', { state: 'failed', id: undefined })])).toMatchObject({ failed: 1, refused: 0, ready: false });
  expect(summarize([a('1', { state: 'failed', permanent: true }), a('2', { state: 'failed' })])).toMatchObject({ failed: 2, refused: 1, ready: false });
});

test('ready ids in pick order; room up to the server limit of 10', () => {
  expect(readyIds([a('1'), a('2', { state: 'uploading', id: undefined }), a('3')])).toEqual(['id-1', 'id-3']);
  expect(MAX_ATTACHMENTS).toBe(10);
  expect(room([a('1'), a('2')])).toBe(8);
  expect(room(Array.from({ length: 12 }, (_, i) => a(String(i))))).toBe(0);
});

test('the PC’s photo-only text both ways', () => {
  expect(photoText(1)).toBe('[Image]');
  expect(photoText(3)).toBe('[3 images]');
  expect(photoCount('[Image]')).toBe(1);
  expect(photoCount(' [2 images] ')).toBe(2);
  expect(photoCount('[Image] look')).toBeNull();
  expect(photoCount('Image')).toBeNull();
  expect(photosLabel(1)).toBe('Photo');
  expect(photosLabel(4)).toBe('4 photos');
});

test('VoiceOver labels and the strip status line', () => {
  expect(attachmentLabel({ state: 'uploading', progress: 0.416 }, 1, 3)).toBe('Photo 2 of 3, uploading 42%');
  expect(attachmentLabel({ state: 'failed', progress: 0 }, 0, 1)).toBe('Photo 1 of 1, didn’t upload');
  expect(attachmentLabel({ state: 'ready', progress: 1 }, 2, 3)).toBe('Photo 3 of 3');
  expect(stripStatus(summarize([a('1')]))).toBeNull();
  expect(stripStatus(summarize([a('1', { state: 'uploading' }), a('2', { state: 'uploading' })]))).toBe('Uploading 2 photos…');
  expect(stripStatus(summarize([a('1', { state: 'uploading' })]))).toBe('Uploading 1 photo…');
  expect(stripStatus(summarize([a('1', { state: 'failed' }), a('2', { state: 'uploading' })]))).toBe('1 photo didn’t upload · tap to try again');
});

test('the PC’s 8 MiB per message: over it the strip says so and the message can’t go', () => {
  expect(MAX_ATTACHMENT_BYTES).toBe(8 * 1024 * 1024);
  expect(MAX_PARALLEL_UPLOADS).toBe(2);
  const mb = 1024 * 1024;
  const fits = summarize([a('1', { bytes: 4 * mb }), a('2', { bytes: 4 * mb })]);
  expect(fits).toMatchObject({ bytes: 8 * mb, tooLarge: false, ready: true });
  expect(stripStatus(fits)).toBeNull();
  const over = summarize([a('1', { bytes: 4 * mb }), a('2', { bytes: 4 * mb }), a('3', { bytes: 1 }), a('4', { state: 'uploading', bytes: undefined })]);
  expect(over).toMatchObject({ bytes: 8 * mb + 1, tooLarge: true, ready: false });
  expect(stripStatus(over)).toBe('Too large together · remove a photo');
  expect(stripProblem(over)).toBe(true);
  expect(stripProblem(summarize([a('1', { state: 'uploading' })]))).toBe(false);
  expect(stripProblem(summarize([a('1', { state: 'failed' })]))).toBe(true);
});

test('uploads the PC refused for good (413 / 415 / 422) vs ones worth trying again', () => {
  for (const status of [413, 415, 422]) expect(isPermanentUploadStatus(status)).toBe(true);
  for (const status of [0, 400, 401, 404, 408, 429, 500, 503]) expect(isPermanentUploadStatus(status)).toBe(false);
});

test('a failed upload says why: status line, the PC’s reason under it, and the VoiceOver label', () => {
  const why = 'Only JPEG, PNG, HEIC, AVIF, WebP and GIF images are supported';
  const refused = a('1', { state: 'failed', id: undefined, permanent: true, error: why });
  const offline = a('2', { state: 'failed', id: undefined, error: 'Can’t reach LAPTOP.' });
  expect(stripStatus(summarize([refused]))).toBe('Can’t send this photo · remove it');
  expect(stripStatus(summarize([refused, { ...refused, key: '3' }]))).toBe('Can’t send 2 photos · remove them');
  // a refused photo wins the line (tapping won't help it), and its reason is the one shown
  expect(stripStatus(summarize([offline, refused]))).toBe('Can’t send this photo · remove it');
  expect(stripReason([offline, refused])).toBe(why);
  expect(stripStatus(summarize([offline]))).toBe('1 photo didn’t upload · tap to try again');
  expect(stripReason([offline])).toBe('Can’t reach LAPTOP.');
  expect(stripReason([a('1'), a('2', { state: 'uploading' })])).toBeNull();
  expect(stripReason([a('1', { state: 'failed' })])).toBeNull();
  expect(stripProblem(summarize([refused]))).toBe(true);
  expect(attachmentLabel(refused, 0, 2)).toBe(`Photo 1 of 2, can’t be sent: ${why}`);
  expect(attachmentLabel(offline, 1, 2)).toBe('Photo 2 of 2, didn’t upload: Can’t reach LAPTOP.');
});
