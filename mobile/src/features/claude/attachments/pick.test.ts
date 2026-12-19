import * as ImagePicker from 'expo-image-picker';
import { mimeFromName, pickImages } from './pick';

jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: jest.fn() }));
const launch = ImagePicker.launchImageLibraryAsync as jest.Mock;

afterEach(() => jest.clearAllMocks());

test('opens the library for several photos, in tap order, up to the room left; originals kept', async () => {
  launch.mockResolvedValueOnce({
    canceled: false,
    assets: [
      { uri: 'file:///1.heic', fileName: 'IMG_0001.HEIC', mimeType: 'image/heic', type: 'image', width: 1, height: 1 },
      { uri: 'file:///2.png', fileName: null, mimeType: 'image/png', type: 'image', width: 1, height: 1 },
      { uri: 'file:///3', fileName: 'shot.jpeg', type: 'image', width: 1, height: 1 },
      { uri: 'file:///v.mov', fileName: 'v.mov', mimeType: 'video/quicktime', type: 'video', width: 1, height: 1 },
    ],
  });
  const got = await pickImages(4);
  expect(launch).toHaveBeenCalledWith(expect.objectContaining({ mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: 4, orderedSelection: true, preferredAssetRepresentationMode: 'current' }));
  expect(got).toEqual([
    { uri: 'file:///1.heic', name: 'IMG_0001.HEIC', type: 'image/heic' },
    { uri: 'file:///2.png', name: 'IMG_2.png', type: 'image/png' },
    { uri: 'file:///3', name: 'shot.jpeg', type: 'image/jpeg' },
  ]);
});

test('cancel or no room → null (no picker without room)', async () => {
  launch.mockResolvedValueOnce({ canceled: true, assets: null });
  expect(await pickImages(3)).toBeNull();
  expect(await pickImages(0)).toBeNull();
  expect(launch).toHaveBeenCalledTimes(1);
});

test('never more than the room left, even if the picker returns more', async () => {
  launch.mockResolvedValueOnce({ canceled: false, assets: [1, 2, 3].map((i) => ({ uri: `file:///${i}.jpg`, fileName: `${i}.jpg`, mimeType: 'image/jpeg', type: 'image', width: 1, height: 1 })) });
  expect(await pickImages(2)).toHaveLength(2);
});

test('MIME from the file name', () => {
  expect(mimeFromName('a.HEIC')).toBe('image/heic');
  expect(mimeFromName('a.jpeg')).toBe('image/jpeg');
  expect(mimeFromName('a.webp')).toBe('image/webp');
  expect(mimeFromName('noext')).toBe('image/jpeg');
});
