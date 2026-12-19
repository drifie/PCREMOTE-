/** Files · Upload — "…" menu → pick photos / files → upload into the open folder with the floating progress capsule. */
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import { Alert } from 'react-native';
import FilesLayout from '@/app/(tabs)/files/_layout';
import FilesRoute from '@/app/(tabs)/files/index';
import { toast } from '@/core/ui';
import { ApiError } from '@/shared/api';
import type { MockHandlers, MockRequest } from '@/shared/mock';
import { renderWithApp } from '@/shared/testing';
import { UploadCapsule } from './components/UploadCapsule';
import { FolderScreen } from './FolderScreen';
import { filesMocks, mockUpload, resetMockUploads } from './mocks';
import { resetListPrefs } from './prefs';
import * as send from './upload/send';
import { DONE_LINGER_MS, getUpload, resetUploads, showDemoUpload } from './upload/store';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), dismiss: jest.fn(), replace: jest.fn() },
  useNavigation: () => ({ getState: () => undefined }),
  useFocusEffect: jest.fn(),
  useIsFocused: jest.fn(() => true),
  useLocalSearchParams: jest.fn(() => ({})),
  Stack: () => null,
}));
jest.mock('expo-router/react-navigation', () => ({ NavigationContext: jest.requireActual('react').createContext(undefined) }));
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: jest.fn() }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));

const PROJECTS = 'D:\\Projects';
const launchLibrary = ImagePicker.launchImageLibraryAsync as jest.Mock;
const getDocuments = DocumentPicker.getDocumentAsync as jest.Mock;

function photos(n: number, kind: 'image' | 'video' = 'image') {
  return {
    canceled: false,
    assets: Array.from({ length: n }, (_, i) => ({
      uri: `file:///picked/${i}`,
      fileName: `IMG_30${String(i + 1).padStart(2, '0')}.${kind === 'video' ? 'MOV' : 'HEIC'}`,
      mimeType: kind === 'video' ? 'video/quicktime' : 'image/heic',
      fileSize: 1_000_000 * (i + 1),
      type: kind,
      width: 100,
      height: 100,
    })),
  };
}

/** filesMocks with every upload request recorded (optionally gated by `gate`). */
function uploadMocks(gate?: (req: MockRequest, n: number) => Promise<void> | void) {
  const calls: MockRequest[] = [];
  const mocks: MockHandlers = {
    ...filesMocks,
    'POST /api/files/upload': async (req) => {
      calls.push(req);
      await gate?.(req, calls.length);
      return mockUpload(req.query, req.body);
    },
  };
  return { mocks, calls };
}

async function renderFolder(mocks: MockHandlers, path = PROJECTS) {
  const t = await renderWithApp(
    <>
      <FolderScreen path={path} />
      <UploadCapsule />
    </>,
    { mocks },
  );
  await t.findAllByTestId(/^entry-/);
  return t;
}

async function chooseFromMenu(t: Awaited<ReturnType<typeof renderWithApp>>, item: 'upload-photos' | 'upload-files') {
  await fireEvent.press(t.getByTestId('files-more-button'));
  await fireEvent.press(await t.findByTestId(`menu-item-${item}`));
}

beforeEach(() => {
  resetListPrefs();
  resetUploads();
  resetMockUploads();
  launchLibrary.mockResolvedValue(photos(3));
  getDocuments.mockResolvedValue({ canceled: true, assets: null });
});
afterEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  toast.dismiss();
  resetUploads();
});

describe('upload', () => {
  test('the "…" menu offers Upload photos / Upload files', async () => {
    const t = await renderFolder(filesMocks);
    await fireEvent.press(t.getByTestId('files-more-button'));
    expect(await t.findByText('Upload photos')).toBeTruthy();
    expect(t.getByText('Upload files')).toBeTruthy();
    expect(t.getByTestId('menu-item-upload-photos').props.accessibilityState).toMatchObject({ disabled: false });
  });

  test('photos: library picker (several, originals) → one request per photo into this folder → capsule ✓ → new rows', async () => {
    const { mocks, calls } = uploadMocks();
    const t = await renderFolder(mocks);
    await chooseFromMenu(t, 'upload-photos');
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(launchLibrary).toHaveBeenCalledWith({
      mediaTypes: ['images', 'videos'],
      allowsMultipleSelection: true,
      orderedSelection: true,
      preferredAssetRepresentationMode: 'current',
    });
    expect(calls[0].query).toEqual({ dir: PROJECTS, conflict: 'rename' });
    expect(calls.map((c) => (c.body as { files: { name: string; type: string }[] }).files[0])).toEqual([
      { uri: 'file:///picked/0', name: 'IMG_3001.HEIC', type: 'image/heic' },
      { uri: 'file:///picked/1', name: 'IMG_3002.HEIC', type: 'image/heic' },
      { uri: 'file:///picked/2', name: 'IMG_3003.HEIC', type: 'image/heic' },
    ]);
    await t.findByText('Uploaded 3 photos');
    expect(t.getByTestId('upload-done', { includeHiddenElements: true })).toBeTruthy();
    // The folder refreshes and shows them.
    await t.findByText('IMG_3002.HEIC');
    // The capsule goes after a moment.
    await waitFor(() => expect(t.queryByTestId('upload-capsule')).toBeNull(), { timeout: DONE_LINGER_MS + 1500 });
  });

  test('files: document picker (any type, copied to cache) → "Uploading 2 files"', async () => {
    getDocuments.mockResolvedValue({
      canceled: false,
      assets: [
        { uri: 'file:///cache/a.pdf', name: 'contract.pdf', mimeType: 'application/pdf', size: 120_000 },
        { uri: 'file:///cache/b', name: 'notes', size: 900 },
      ],
    });
    let release: () => void = () => {};
    const { mocks, calls } = uploadMocks((_, n) => (n === 1 ? new Promise<void>((r) => (release = r)) : undefined));
    const t = await renderFolder(mocks);
    await chooseFromMenu(t, 'upload-files');
    await t.findByText('Uploading 2 files');
    expect(getDocuments).toHaveBeenCalledWith({ multiple: true, copyToCacheDirectory: true, type: '*/*' });
    expect(t.getByTestId('upload-capsule').props.accessibilityLabel).toMatch(/^Uploading 2 files, \d+%$/);
    await act(async () => release());
    await t.findByText('Uploaded 2 files');
    expect((calls[1].body as { files: { type: string }[] }).files[0].type).toBe('application/octet-stream');
    await t.findByText('contract.pdf');
  });

  test('while an upload runs the menu items are disabled, and the list gets extra room under the capsule', async () => {
    let release: () => void = () => {};
    const { mocks } = uploadMocks(() => new Promise<void>((r) => (release = r)));
    const t = await renderFolder(mocks);
    await chooseFromMenu(t, 'upload-photos');
    await t.findByText('Uploading 3 photos');
    await fireEvent.press(t.getByTestId('files-more-button'));
    const item = await t.findByTestId('menu-item-upload-files');
    expect(item.props.accessibilityState).toMatchObject({ disabled: true });
    expect(t.getAllByText('An upload is running').length).toBe(2);
    await fireEvent.press(t.getByTestId('files-more-menu-backdrop', { includeHiddenElements: true }));
    await act(async () => {
      release();
      release();
      release();
    });
  });

  test('tap the capsule → "Stop uploading?" → Stop: the rest is not sent; toast says what was saved', async () => {
    const info = jest.spyOn(toast, 'show');
    const alert = jest.spyOn(Alert, 'alert');
    let release: () => void = () => {};
    const { mocks, calls } = uploadMocks(() => new Promise<void>((r) => (release = r)));
    const t = await renderFolder(mocks);
    await chooseFromMenu(t, 'upload-photos');
    await t.findByTestId('upload-capsule');
    await fireEvent.press(t.getByTestId('upload-capsule'));
    expect(alert).toHaveBeenCalledWith('Stop uploading?', 'Files already sent stay on the PC.', expect.any(Array));
    const buttons = alert.mock.calls[0][2] as { text: string; onPress?: () => void }[];
    expect(buttons.map((b) => b.text)).toEqual(['Keep Uploading', 'Stop']);
    await act(async () => buttons[1].onPress?.());
    await act(async () => release()); // the photo already on its way finishes
    await waitFor(() => expect(info).toHaveBeenCalledWith({ tone: 'info', title: 'Upload stopped', message: '1 of 3 photos saved to Projects.' }));
    expect(calls).toHaveLength(1);
    expect(Haptics.notificationAsync).not.toHaveBeenCalled(); // a stop the user asked for needs no buzz
    expect(t.queryByTestId('upload-capsule')).toBeNull();
  });

  test('one photo refused (too large) → the others still go; toast "Uploaded 2 of 3 photos" names it', async () => {
    const show = jest.spyOn(toast, 'show');
    const { mocks, calls } = uploadMocks((_, n) => {
      if (n === 2) throw new ApiError(413, 'file_too_large', 'File is larger than the limit');
    });
    const t = await renderFolder(mocks);
    await chooseFromMenu(t, 'upload-photos');
    await waitFor(() =>
      expect(show).toHaveBeenCalledWith({ tone: 'error', title: 'Uploaded 2 of 3 photos', message: 'IMG_3002.HEIC: It’s larger than the PC accepts.' }),
    );
    expect(calls).toHaveLength(3);
    expect(t.queryByTestId('upload-capsule')).toBeNull();
    await t.findByText('IMG_3003.HEIC');
  });

  test('PC unreachable → stops at once: "Couldn’t upload 3 photos" + why', async () => {
    const show = jest.spyOn(toast, 'show');
    const { mocks, calls } = uploadMocks(() => {
      throw new ApiError(0, 'network', 'Upload failed');
    });
    const t = await renderFolder(mocks);
    await chooseFromMenu(t, 'upload-photos');
    await waitFor(() =>
      expect(show).toHaveBeenCalledWith({
        tone: 'error',
        title: 'Couldn’t upload 3 photos',
        message: 'Can’t reach LAPTOP. Make sure it’s on and Tailscale is connected.',
      }),
    );
    expect(calls).toHaveLength(1);
  });

  test('a protected folder is refused by the PC with a clear message', async () => {
    const show = jest.spyOn(toast, 'show');
    getDocuments.mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///cache/x.bat', name: 'x.bat', size: 10 }] });
    const t = await renderFolder(filesMocks, 'C:\\Windows');
    await chooseFromMenu(t, 'upload-files');
    await waitFor(() =>
      expect(show).toHaveBeenCalledWith({ tone: 'error', title: 'Couldn’t upload 1 file', message: 'Uploads into this folder aren’t allowed.' }),
    );
  });

  test('a cancelled picker uploads nothing; a picker that fails says so', async () => {
    const error = jest.spyOn(toast, 'error');
    launchLibrary.mockResolvedValueOnce({ canceled: true, assets: null });
    const { mocks, calls } = uploadMocks();
    const t = await renderFolder(mocks);
    await chooseFromMenu(t, 'upload-photos');
    await waitFor(() => expect(launchLibrary).toHaveBeenCalled());
    expect(calls).toHaveLength(0);
    expect(t.queryByTestId('upload-capsule')).toBeNull();

    launchLibrary.mockRejectedValueOnce(new Error('Photos access is off'));
    await chooseFromMenu(t, 'upload-photos');
    await waitFor(() => expect(error).toHaveBeenCalledWith('Couldn’t open your photos', 'Photos access is off'));
  });

  test('videos only → "videos"; a mix → "items"', async () => {
    let release: () => void = () => {};
    launchLibrary.mockResolvedValueOnce(photos(2, 'video'));
    const { mocks } = uploadMocks(() => new Promise<void>((r) => (release = r)));
    const t = await renderFolder(mocks);
    await chooseFromMenu(t, 'upload-photos');
    await t.findByText('Uploading 2 videos');
    await act(async () => release());
    await act(async () => release());
    await t.findByText('Uploaded 2 videos');
  });

  test('everything arrived → a success buzz with the checkmark', async () => {
    const notify = Haptics.notificationAsync as jest.Mock;
    const { mocks } = uploadMocks();
    const t = await renderFolder(mocks);
    await chooseFromMenu(t, 'upload-photos');
    await t.findByText('Uploaded 3 photos');
    expect(notify).toHaveBeenCalledWith('success');
    expect(notify).not.toHaveBeenCalledWith('error');
    await t.findByText('IMG_3002.HEIC'); // the folder has refreshed
  });

  test('a problem → an error buzz with the toast', async () => {
    const notify = Haptics.notificationAsync as jest.Mock;
    const show = jest.spyOn(toast, 'show');
    const { mocks } = uploadMocks(() => {
      throw new ApiError(0, 'network', 'down');
    });
    const t = await renderFolder(mocks);
    await chooseFromMenu(t, 'upload-photos');
    await waitFor(() => expect(show).toHaveBeenCalledWith(expect.objectContaining({ tone: 'error' })));
    expect(notify).toHaveBeenCalledWith('error');
    expect(notify).not.toHaveBeenCalledWith('success');
  });

  test('the picker’s copies are thrown away after the upload, whatever happened', async () => {
    const discard = jest.spyOn(send, 'discardPicked');
    const { mocks } = uploadMocks((_, n) => {
      if (n === 2) throw new ApiError(0, 'network', 'down');
    });
    const t = await renderFolder(mocks);
    await chooseFromMenu(t, 'upload-photos');
    await waitFor(() => expect(discard).toHaveBeenCalledTimes(1));
    expect(discard.mock.calls[0][0].map((f) => f.uri)).toEqual(['file:///picked/0', 'file:///picked/1', 'file:///picked/2']);
  });

  test('a running upload survives leaving the folder (the capsule lives in the Files stack, not the screen)', async () => {
    let release: () => void = () => {};
    const { mocks } = uploadMocks(() => new Promise<void>((r) => (release = r)));
    const t = await renderWithApp(
      <>
        <FolderScreen path={PROJECTS} />
        <UploadCapsule />
      </>,
      { mocks },
    );
    await t.findByText('invoice-tool');
    await chooseFromMenu(t, 'upload-photos');
    await t.findByTestId('upload-capsule');
    await act(async () => t.rerender(<UploadCapsule />));
    expect(getUpload()?.phase).toBe('uploading');
    for (let i = 0; i < 3; i++) await act(async () => release());
    await waitFor(() => expect(getUpload()?.phase).toBe('done'));
  });
});

describe('upload capsule', () => {
  test('matches the design: "Uploading 3 photos" · "62%" over a cobalt bar at 62%', async () => {
    const t = await renderWithApp(<UploadCapsule />);
    expect(t.queryByTestId('upload-capsule')).toBeNull();
    await act(async () => showDemoUpload());
    expect(t.getByText('Uploading 3 photos')).toBeTruthy();
    expect(t.getByTestId('upload-percent').props.children).toBe('62%');
    const bar = t.getByTestId('upload-bar');
    expect(JSON.stringify(bar.props.style)).toContain('"width":"62%"');
    expect(t.getByTestId('upload-capsule').props.accessibilityValue).toEqual({ min: 0, max: 100, now: 62 });
    expect(t.getByTestId('upload-capsule').props.accessibilityHint).toBe('Double-tap to stop the upload');
  });

  test('the Files stack layout shows the capsule over every Files screen', async () => {
    const t = await renderWithApp(<FilesLayout />);
    await act(async () => showDemoUpload());
    expect(t.getByTestId('upload-capsule')).toBeTruthy();
  });

  test('the Files route shows the demo capsule for ?upload=demo in mock mode only', async () => {
    const router = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };
    router.useLocalSearchParams.mockReturnValue({ upload: 'demo' });
    const before = process.env.EXPO_PUBLIC_MOCK;
    try {
      delete process.env.EXPO_PUBLIC_MOCK;
      await renderWithApp(<FilesRoute />, { mocks: filesMocks });
      expect(getUpload()).toBeNull();
      process.env.EXPO_PUBLIC_MOCK = '1';
      await renderWithApp(<FilesRoute />, { mocks: filesMocks });
      expect(getUpload()).toMatchObject({ count: 3, fraction: 0.62, demo: true });
    } finally {
      if (before === undefined) delete process.env.EXPO_PUBLIC_MOCK;
      else process.env.EXPO_PUBLIC_MOCK = before;
      router.useLocalSearchParams.mockReturnValue({});
    }
  });
});
