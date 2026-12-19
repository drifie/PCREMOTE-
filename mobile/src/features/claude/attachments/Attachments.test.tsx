/**
 * Attach from phone: the composer's photo button and New Session's Photo button → image picker (several) → one
 * POST /api/claude/attachments per photo with progress → removable thumbnails → attachmentIds on send / start.
 * Errors: failed upload (retry), picker failure, cancel, the 10-photo limit; uploads in flight block sending.
 * Side effects mocked: expo-image-picker, expo-router, haptics, Alert; toasts spied.
 */
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import { Alert } from 'react-native';
import { toast } from '@/core/ui';
import { ApiContext, ApiError, type ApiClient, type UploadOptions } from '@/shared/api';
import { createMockClient, type MockHandlers, type MockRequest } from '@/shared/mock';
import { renderClaude as renderWithApp } from '@/features/claude/testing';
import { ChatScreen } from '../chat/ChatScreen';
import { createClaudeMocks } from '../mocks';
import { NewSessionScreen } from '../new-session/NewSessionScreen';
import { demoAttachments } from './demo';
import { resetOutbox } from '@/features/claude/chat/outbox';

jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: jest.fn() }));
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) },
  usePreventRemove: jest.fn(() => jest.fn()),
}));
jest.mock('expo-router/react-navigation', () => ({ NavigationContext: jest.requireActual('react').createContext(undefined) }));

// Pending messages and drafts outlive the chat screen (outbox.ts): start every test empty.
afterEach(() => resetOutbox());
afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

const launch = ImagePicker.launchImageLibraryAsync as jest.Mock;

function picked(n: number, from = 1) {
  return {
    canceled: false,
    assets: Array.from({ length: n }, (_, i) => ({
      uri: `file:///photo-${from + i}.heic`,
      fileName: `IMG_${from + i}.HEIC`,
      mimeType: 'image/heic',
      type: 'image',
      width: 3024,
      height: 4032,
    })),
  };
}

/** Records requests; uploads can be held and released one by one. */
function setup(base: MockHandlers = createClaudeMocks({ permissions: [] }), opts: { hold?: boolean } = {}) {
  const calls: MockRequest[] = [];
  const held: (() => void)[] = [];
  const handlers: MockHandlers = {};
  for (const [key, fn] of Object.entries(base)) {
    handlers[key] = (req) => {
      calls.push(req);
      if (opts.hold && key === 'POST /api/claude/attachments') return new Promise((ok, bad) => held.push(() => Promise.resolve().then(() => fn(req)).then(ok, bad)));
      return fn(req);
    };
  }
  const uploads = () => calls.filter((c) => c.path === '/api/claude/attachments');
  return { handlers, calls, held, uploads };
}

describe('chat composer', () => {
  const render = (mocks: MockHandlers, id = 's4') => renderWithApp(<ChatScreen id={id} />, { mocks });

  test('pick 2 → one upload each (one image per request) → thumbnails → send carries both ids → photos in the conversation', async () => {
    launch.mockResolvedValueOnce(picked(2));
    const { handlers, calls, uploads } = setup();
    const t = await render(handlers);
    await t.findByText('Added a dark mode toggle');
    await fireEvent.press(t.getByTestId('composer-photo'));
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ allowsMultipleSelection: true, selectionLimit: 10 }));
    await waitFor(() => expect(uploads()).toHaveLength(2));
    expect((uploads()[0].body as { files: unknown[] }).files).toEqual([{ uri: 'file:///photo-1.heic', name: 'IMG_1.HEIC', type: 'image/heic' }]);
    expect(t.getAllByTestId(/^attachment-thumb-/)).toHaveLength(2);
    await waitFor(() => expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(false));
    expect(t.getByTestId('composer-input').props.placeholder).toBe('Add a message');

    await fireEvent.changeText(t.getByTestId('composer-input'), 'The toggle overlaps the header');
    await fireEvent.press(t.getByTestId('composer-send'));
    const send = calls.find((c) => c.method === 'POST' && c.path === '/api/claude/sessions/s4/messages')!;
    expect(send.body).toEqual({ text: 'The toggle overlaps the header', attachmentIds: [expect.any(String), expect.any(String)] });
    // strip cleared; the sent message shows its photos above the bubble
    expect(t.queryByTestId('attachment-strip')).toBeNull();
    const sent = await t.findByText('The toggle overlaps the header');
    expect(sent).toBeTruthy();
    await waitFor(() => expect(t.getAllByLabelText('2 photos').length).toBeGreaterThan(0));
  });

  test('photos alone may be sent: no text in the body; the bubble reads "Photo"', async () => {
    launch.mockResolvedValueOnce(picked(1));
    const { handlers, calls } = setup();
    const t = await render(handlers);
    await t.findByText('Added a dark mode toggle');
    expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(t.getByTestId('composer-photo'));
    await waitFor(() => expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(false));
    await fireEvent.press(t.getByTestId('composer-send'));
    const send = calls.find((c) => c.method === 'POST' && c.path === '/api/claude/sessions/s4/messages')!;
    expect(send.body).toEqual({ attachmentIds: [expect.any(String)] });
    await waitFor(() => expect(t.getAllByLabelText('Photo').length).toBeGreaterThan(0));
  });

  test('sending waits for uploads; removing a photo mid-upload drops it from the send', async () => {
    launch.mockResolvedValueOnce(picked(2));
    const { handlers, calls, held } = setup(undefined, { hold: true });
    const t = await render(handlers);
    await t.findByText('Added a dark mode toggle');
    await fireEvent.changeText(t.getByTestId('composer-input'), 'Look');
    await fireEvent.press(t.getByTestId('composer-photo'));
    await waitFor(() => expect(held).toHaveLength(2));
    expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(true);
    expect(t.getByTestId('attachment-strip-status').props.children).toBe('Uploading 2 photos…');
    const [first, second] = t.getAllByTestId(/^attachment-thumb-/);
    expect(first.props.accessibilityLabel).toMatch(/^Photo 1 of 2, uploading/);
    const secondKey = second.props.testID.replace('attachment-thumb-', '');
    await fireEvent.press(t.getByTestId(`attachment-remove-${secondKey}`));
    expect(t.getAllByTestId(/^attachment-thumb-/)).toHaveLength(1);
    await act(async () => held[0]());
    await act(async () => held[1]()); // the removed one finishing changes nothing
    await waitFor(() => expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(false));
    expect(t.getAllByTestId(/^attachment-thumb-/)).toHaveLength(1);
    await fireEvent.press(t.getByTestId('composer-send'));
    const send = calls.find((c) => c.method === 'POST' && c.path === '/api/claude/sessions/s4/messages')!;
    expect((send.body as { attachmentIds: string[] }).attachmentIds).toHaveLength(1);
  });

  test('a failed upload turns red, says why, blocks sending, and retries on tap', async () => {
    launch.mockResolvedValueOnce(picked(1));
    let fail = true;
    const base = createClaudeMocks({ permissions: [] });
    const { handlers, uploads } = setup({
      ...base,
      'POST /api/claude/attachments': (req) => {
        if (fail) throw new ApiError(0, 'network', 'offline');
        return base['POST /api/claude/attachments'](req);
      },
    });
    const t = await render(handlers);
    await t.findByText('Added a dark mode toggle');
    await fireEvent.changeText(t.getByTestId('composer-input'), 'Look');
    await fireEvent.press(t.getByTestId('composer-photo'));
    const thumb = (await t.findAllByTestId(/^attachment-failed-/))[0];
    expect(thumb).toBeTruthy();
    expect(t.getByTestId('attachment-strip-status').props.children).toBe('1 photo didn’t upload · tap to try again');
    expect(t.getByTestId('attachment-strip-reason').props.children).toMatch(/^Can’t reach LAPTOP/);
    expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(true);
    const key = thumb.props.testID.replace('attachment-failed-', '');
    expect(t.getByTestId(`attachment-retry-${key}`)).toBeTruthy();
    expect(t.getByTestId(`attachment-thumb-${key}`).props.accessibilityLabel).toMatch(/^Photo 1 of 1, didn’t upload: Can’t reach LAPTOP/);
    fail = false;
    await fireEvent.press(t.getByTestId(`attachment-thumb-${key}`));
    await waitFor(() => expect(t.queryByTestId(`attachment-failed-${key}`)).toBeNull());
    expect(uploads()).toHaveLength(2);
    await waitFor(() => expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(false));
    expect(t.queryByTestId('attachment-strip-reason')).toBeNull();
  });

  test('a photo the PC refuses for good (415) shows the reason, has no retry, and only removing it lets the message go', async () => {
    launch.mockResolvedValueOnce(picked(1));
    const why = 'Only JPEG, PNG, HEIC, AVIF, WebP and GIF images are supported';
    const { handlers, uploads } = setup({
      ...createClaudeMocks({ permissions: [] }),
      'POST /api/claude/attachments': () => {
        throw new ApiError(415, 'unsupported_media_type', why);
      },
    });
    const t = await render(handlers);
    await t.findByText('Added a dark mode toggle');
    await fireEvent.changeText(t.getByTestId('composer-input'), 'Look');
    await fireEvent.press(t.getByTestId('composer-photo'));
    const thumb = (await t.findAllByTestId(/^attachment-failed-/))[0];
    const key = thumb.props.testID.replace('attachment-failed-', '');
    expect(t.getByTestId('attachment-strip-status').props.children).toBe('Can’t send this photo · remove it');
    expect(t.getByTestId('attachment-strip-reason').props.children).toBe(why);
    expect(t.getByTestId(`attachment-refused-${key}`)).toBeTruthy();
    expect(t.queryByTestId(`attachment-retry-${key}`)).toBeNull();
    const photo = t.getByTestId(`attachment-thumb-${key}`);
    expect(photo.props.accessibilityLabel).toBe(`Photo 1 of 1, can’t be sent: ${why}`);
    expect(photo.props.accessibilityRole).toBe('image');
    expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(true);
    // tapping it does not upload the file again
    await fireEvent.press(photo);
    await act(async () => {});
    expect(uploads()).toHaveLength(1);
    expect(t.getByTestId(`attachment-refused-${key}`)).toBeTruthy();
    // removing it is the way out: the text alone may go
    await fireEvent.press(t.getByTestId(`attachment-remove-${key}`));
    expect(t.queryByTestId('attachment-strip')).toBeNull();
    expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(false);
  });

  test('cancel → nothing; picker error → toast; full at 10 photos', async () => {
    const error = jest.spyOn(toast, 'error').mockImplementation(() => 0);
    const { handlers, uploads } = setup();
    const t = await render(handlers);
    await t.findByText('Added a dark mode toggle');
    launch.mockResolvedValueOnce({ canceled: true, assets: null });
    await fireEvent.press(t.getByTestId('composer-photo'));
    expect(uploads()).toHaveLength(0);
    expect(t.queryByTestId('attachment-strip')).toBeNull();
    launch.mockRejectedValueOnce(new Error('Photos are restricted'));
    await fireEvent.press(t.getByTestId('composer-photo'));
    await waitFor(() => expect(error).toHaveBeenCalledWith('Couldn’t open your photos', 'Photos are restricted'));
    launch.mockResolvedValueOnce(picked(10));
    await fireEvent.press(t.getByTestId('composer-photo'));
    await waitFor(() => expect(uploads()).toHaveLength(10));
    expect(t.getByTestId('composer-photo').props.accessibilityState.disabled).toBe(true);
  });

  test('a send that fails keeps its photos in the bubble and retries with the same ids', async () => {
    launch.mockResolvedValueOnce(picked(1));
    let fail = true;
    const base = createClaudeMocks({ permissions: [] });
    const { handlers, calls } = setup({
      ...base,
      'POST /api/claude/sessions/:id/messages': (req) => {
        if (fail) throw new ApiError(0, 'network', 'offline');
        return base['POST /api/claude/sessions/:id/messages'](req);
      },
    });
    const t = await render(handlers);
    await t.findByText('Added a dark mode toggle');
    await fireEvent.changeText(t.getByTestId('composer-input'), 'See this');
    await fireEvent.press(t.getByTestId('composer-photo'));
    await waitFor(() => expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(false));
    await fireEvent.press(t.getByTestId('composer-send'));
    expect(await t.findByText('Not sent · Tap to try again')).toBeTruthy();
    const bubble = t.getByLabelText(/^See this, Photo\. Not sent/);
    fail = false;
    await fireEvent.press(bubble);
    await waitFor(() => expect(t.queryByText('Not sent · Tap to try again')).toBeNull());
    const sends = calls.filter((c) => c.method === 'POST' && c.path === '/api/claude/sessions/s4/messages');
    expect(sends).toHaveLength(2);
    expect(sends[1].body).toEqual(sends[0].body);
  });

  test('history: a photo-only message from the transcript reads "Photo"', async () => {
    const t = await render(createClaudeMocks({ permissions: [] }));
    expect(await t.findByTestId('msg-s4-m3')).toBeTruthy();
    expect(t.getByTestId('msg-s4-m3').props.accessibilityLabel).toBe('Photo sent');
  });

  test('live echo of a photo-only message settles the bubble (no duplicate) and keeps the photo', async () => {
    launch.mockResolvedValueOnce(picked(2));
    let release: (() => void) | undefined;
    const base = createClaudeMocks({ permissions: [] });
    const t = await render({
      ...base,
      'POST /api/claude/sessions/:id/messages': (req) => new Promise((ok) => (release = () => ok(base['POST /api/claude/sessions/:id/messages'](req)))),
    });
    await t.findByText('Added a dark mode toggle');
    await fireEvent.press(t.getByTestId('composer-photo'));
    await waitFor(() => expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(false));
    await fireEvent.press(t.getByTestId('composer-send'));
    expect(t.getByLabelText('2 photos. Sending')).toBeTruthy();
    await act(() => t.events.emit('claude.message', { sessionId: 's4', message: { id: 'echo-1', role: 'user', text: '[2 images]', at: new Date().toISOString() } }));
    expect(t.queryByLabelText('2 photos. Sending')).toBeNull();
    expect(t.getByTestId('msg-echo-1-photos')).toBeTruthy();
    await act(async () => release!());
  });
});

describe('limits and refusals', () => {
  const render = (mocks: MockHandlers, id = 's4') => renderWithApp(<ChatScreen id={id} />, { mocks });
  const MB = 1024 * 1024;

  test('uploads run two at a time (the rest wait at 0%); removing a waiting photo means it never uploads', async () => {
    launch.mockResolvedValueOnce(picked(4));
    const { handlers, held, uploads } = setup(undefined, { hold: true });
    const t = await render(handlers);
    await t.findByText('Added a dark mode toggle');
    await fireEvent.press(t.getByTestId('composer-photo'));
    await waitFor(() => expect(held).toHaveLength(2));
    const thumbs = t.getAllByTestId(/^attachment-thumb-/);
    expect(thumbs).toHaveLength(4);
    expect(thumbs[3].props.accessibilityLabel).toBe('Photo 4 of 4, uploading 0%');
    expect(t.getByTestId('attachment-strip-status').props.children).toBe('Uploading 4 photos…');
    await fireEvent.press(t.getByTestId(`attachment-remove-${thumbs[3].props.testID.replace('attachment-thumb-', '')}`));
    await act(async () => held[0]());
    await waitFor(() => expect(held).toHaveLength(3)); // the third starts when the first is done
    await act(async () => held[1]());
    await act(async () => held[2]());
    await waitFor(() => expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(false));
    expect(uploads()).toHaveLength(3);
    expect(uploads().map((u) => (u.body as { files: { uri: string }[] }).files[0].uri)).toEqual(['file:///photo-1.heic', 'file:///photo-2.heic', 'file:///photo-3.heic']);
  });

  test('photos over 8 MiB together: "Too large together · remove a photo" blocks sending until one goes', async () => {
    launch.mockResolvedValueOnce(picked(3));
    const base = createClaudeMocks({ permissions: [] });
    const { handlers } = setup({
      ...base,
      'POST /api/claude/attachments': async (req) => ({ ...((await base['POST /api/claude/attachments'](req)) as object), bytes: 3 * MB }),
    });
    const t = await render(handlers);
    await t.findByText('Added a dark mode toggle');
    await fireEvent.changeText(t.getByTestId('composer-input'), 'Three screenshots');
    await fireEvent.press(t.getByTestId('composer-photo'));
    await waitFor(() => expect(t.getByTestId('attachment-strip-status').props.children).toBe('Too large together · remove a photo'));
    expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(true);
    const first = t.getAllByTestId(/^attachment-thumb-/)[0].props.testID.replace('attachment-thumb-', '');
    await fireEvent.press(t.getByTestId(`attachment-remove-${first}`));
    expect(t.queryByTestId('attachment-strip-status')).toBeNull();
    expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(false);
  });

  test('the PC refuses the message (400 attachments_too_large): no stuck bubble — text and photos come back to the composer', async () => {
    const error = jest.spyOn(toast, 'error').mockImplementation(() => 0);
    launch.mockResolvedValueOnce(picked(2));
    let refuse = true;
    const base = createClaudeMocks({ permissions: [] });
    const { handlers, calls } = setup({
      ...base,
      'POST /api/claude/sessions/:id/messages': (req) => {
        if (refuse) throw new ApiError(400, 'attachments_too_large', 'This session already holds too many images for Claude; start a new session to send more');
        return base['POST /api/claude/sessions/:id/messages'](req);
      },
    });
    const t = await render(handlers);
    await t.findByText('Added a dark mode toggle');
    await fireEvent.changeText(t.getByTestId('composer-input'), 'See these');
    await fireEvent.press(t.getByTestId('composer-photo'));
    await waitFor(() => expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(false));
    await fireEvent.press(t.getByTestId('composer-send'));
    await waitFor(() => expect(error).toHaveBeenCalledWith('Not sent', 'This session already holds too many images for Claude; start a new session to send more'));
    expect(t.queryByText('Not sent · Tap to try again')).toBeNull();
    expect(t.queryByText('See these')).toBeNull(); // no bubble
    expect(t.getByTestId('composer-input').props.value).toBe('See these');
    expect(t.getAllByTestId(/^attachment-thumb-/)).toHaveLength(2);
    expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(false);
    // the owner removes a photo and sends again: the remaining (still valid) id goes, no new upload
    const sends = () => calls.filter((c) => c.method === 'POST' && c.path === '/api/claude/sessions/s4/messages');
    const firstIds = (sends()[0].body as { attachmentIds: string[] }).attachmentIds;
    const key = t.getAllByTestId(/^attachment-thumb-/)[1].props.testID.replace('attachment-thumb-', '');
    await fireEvent.press(t.getByTestId(`attachment-remove-${key}`));
    refuse = false;
    await fireEvent.press(t.getByTestId('composer-send'));
    await waitFor(() => expect(sends()).toHaveLength(2));
    expect(sends()[1].body).toEqual({ text: 'See these', attachmentIds: [firstIds[0]] });
    expect(calls.filter((c) => c.path === '/api/claude/attachments')).toHaveLength(2);
  });

  test('expired photos (400 attachment_not_found) come back and upload again for new ids; a draft typed meanwhile is kept', async () => {
    jest.spyOn(toast, 'error').mockImplementation(() => 0);
    launch.mockResolvedValueOnce(picked(1));
    let release: (() => void) | undefined;
    const base = createClaudeMocks({ permissions: [] });
    const { handlers, uploads } = setup({
      ...base,
      'POST /api/claude/sessions/:id/messages': () =>
        new Promise((_ok, bad) => (release = () => bad(new ApiError(400, 'attachment_not_found', 'An attachment was not found or has expired')))),
    });
    const t = await render(handlers);
    await t.findByText('Added a dark mode toggle');
    await fireEvent.changeText(t.getByTestId('composer-input'), 'Old photo');
    await fireEvent.press(t.getByTestId('composer-photo'));
    await waitFor(() => expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(false));
    await fireEvent.press(t.getByTestId('composer-send'));
    await fireEvent.changeText(t.getByTestId('composer-input'), 'and more');
    await act(async () => release!());
    await waitFor(() => expect(uploads()).toHaveLength(2));
    expect(t.getByTestId('composer-input').props.value).toBe('Old photo\nand more');
    expect(t.getAllByTestId(/^attachment-thumb-/)).toHaveLength(1);
    await waitFor(() => expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(false));
  });
});

describe('progress and cancelling (hand-driven uploads)', () => {
  interface HeldUpload {
    opts: UploadOptions;
    resolve: (v: unknown) => void;
    reject: (e: unknown) => void;
  }
  /** A real-ish client: everything from the mocks, but each upload waits until the test settles it. */
  function manual() {
    const base = createMockClient(createClaudeMocks({ permissions: [] }));
    const held: HeldUpload[] = [];
    const client: ApiClient = {
      ...base,
      upload: <T,>(_path: string, _files: unknown, opts?: UploadOptions) => new Promise<T>((resolve, reject) => held.push({ opts: opts!, resolve: resolve as (v: unknown) => void, reject })),
    };
    return { client, held };
  }
  const render = (client: ApiClient) =>
    renderWithApp(
      <ApiContext.Provider value={client}>
        <ChatScreen id="s4" />
      </ApiContext.Provider>,
      { mocks: createClaudeMocks({ permissions: [] }) },
    );
  const info = (id: string) => ({ id, bytes: 1000, device: 'gpu', expiresAt: new Date(Date.now() + 3_600_000).toISOString() });

  test('progress reads "uploading 40%"; removing the photo aborts its request and a late answer changes nothing', async () => {
    launch.mockResolvedValueOnce(picked(1));
    const { client, held } = manual();
    const t = await render(client);
    await t.findByText('Added a dark mode toggle');
    await fireEvent.press(t.getByTestId('composer-photo'));
    await waitFor(() => expect(held).toHaveLength(1));
    await act(async () => held[0].opts.onProgress!(0.4));
    const thumb = t.getAllByTestId(/^attachment-thumb-/)[0];
    expect(thumb.props.accessibilityLabel).toBe('Photo 1 of 1, uploading 40%');
    const key = thumb.props.testID.replace('attachment-thumb-', '');
    expect(held[0].opts.signal!.aborted).toBe(false);
    await fireEvent.press(t.getByTestId(`attachment-remove-${key}`));
    expect(held[0].opts.signal!.aborted).toBe(true);
    await act(async () => held[0].resolve(info('late')));
    await act(async () => held[0].opts.onProgress!(0.9));
    expect(t.queryByTestId('attachment-strip')).toBeNull();
  });

  test('leaving the screen aborts every upload, queued ones never start, and late answers are ignored', async () => {
    const consoleError = jest.spyOn(console, 'error');
    launch.mockResolvedValueOnce(picked(3));
    const { client, held } = manual();
    const t = await render(client);
    await t.findByText('Added a dark mode toggle');
    await fireEvent.press(t.getByTestId('composer-photo'));
    await waitFor(() => expect(held).toHaveLength(2));
    await t.unmount();
    expect(held.every((h) => h.opts.signal!.aborted)).toBe(true);
    await act(async () => {
      held[0].resolve(info('late-1'));
      held[1].reject(new ApiError(0, 'aborted', 'Cancelled'));
    });
    expect(held).toHaveLength(2); // the third photo was never sent
    expect(consoleError).not.toHaveBeenCalled();
  });
});

describe('New Session', () => {
  const render = (mocks: MockHandlers) => renderWithApp(<NewSessionScreen initialCwd="D:\Projects\invoice-tool" />, { mocks });

  test('Photo in the accessory bar → thumbnails above it → Start sends attachmentIds', async () => {
    launch.mockResolvedValueOnce(picked(2));
    const { handlers, calls } = setup();
    const t = await render(handlers);
    await fireEvent.changeText(t.getByTestId('new-prompt'), 'Fix the failing date test and explain what caused it.');
    await fireEvent.press(t.getByTestId('accessory-photo'));
    await waitFor(() => expect(t.getAllByTestId(/^attachment-thumb-/)).toHaveLength(2));
    expect(t.getByText('Photo · 2')).toBeTruthy();
    expect(t.getByTestId('accessory-photo').props.accessibilityLabel).toBe('Add photos, 2 attached');
    await waitFor(() => expect(t.getByTestId('start-session').props.accessibilityState.disabled).toBe(false));
    await fireEvent.press(t.getByTestId('start-session'));
    await waitFor(() => expect(router.replace).toHaveBeenCalled());
    const start = calls.find((c) => c.method === 'POST' && c.path === '/api/claude/sessions')!;
    expect(start.body).toEqual({ cwd: 'D:\\Projects\\invoice-tool', prompt: 'Fix the failing date test and explain what caused it.', attachmentIds: [expect.any(String), expect.any(String)] });
  });

  test('Start waits while photos upload; no photos → no attachmentIds in the body', async () => {
    launch.mockResolvedValueOnce(picked(1));
    const { handlers, held } = setup(undefined, { hold: true });
    const t = await render(handlers);
    await fireEvent.changeText(t.getByTestId('new-prompt'), 'Look at this');
    await fireEvent.press(t.getByTestId('accessory-photo'));
    await waitFor(() => expect(held).toHaveLength(1));
    expect(t.getByTestId('start-session').props.accessibilityState.disabled).toBe(true);
    await act(async () => held[0]());
    await waitFor(() => expect(t.getByTestId('start-session').props.accessibilityState.disabled).toBe(false));

    await t.unmount();
    const plain = setup();
    const u = await render(plain.handlers);
    await fireEvent.changeText(u.getByTestId('new-prompt'), 'No photos');
    await fireEvent.press(u.getByTestId('start-session'));
    await waitFor(() => expect(plain.calls.some((c) => c.path === '/api/claude/sessions' && c.method === 'POST')).toBe(true));
    expect(plain.calls.find((c) => c.path === '/api/claude/sessions' && c.method === 'POST')!.body).not.toHaveProperty('attachmentIds');
  });

  test('photos alone make the sheet "dirty": closing asks first', async () => {
    launch.mockResolvedValueOnce(picked(1));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const { handlers } = setup();
    const t = await render(handlers);
    await fireEvent.press(t.getByTestId('accessory-photo'));
    await waitFor(() => expect(t.getAllByTestId(/^attachment-thumb-/)).toHaveLength(1));
    await fireEvent.press(t.getByTestId('new-close'));
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Discard this session?', 'The attached photos will be removed.', expect.any(Array), expect.any(Object)));
    expect(router.back).not.toHaveBeenCalled();
  });

  test('mock-mode demo seed renders the strip like the design (ready + uploading)', async () => {
    const t = await renderWithApp(<NewSessionScreen initialCwd="D:\Projects\invoice-tool" demoPhotos />, { mocks: createClaudeMocks() });
    expect(t.getAllByTestId(/^attachment-thumb-/)).toHaveLength(demoAttachments().length);
    expect(t.getByTestId('attachment-progress-demo-2')).toBeTruthy();
  });
});
