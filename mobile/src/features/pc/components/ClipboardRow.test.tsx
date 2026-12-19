import { notifyManager } from '@tanstack/react-query';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import { toast } from '@/core/ui';
import { ApiError } from '@/shared/api';
import type { MockHandlers } from '@/shared/mock';
import { clearRenderedClients, renderPc as renderWithApp } from '../test-utils';
import { pcMocks, resetPcMocks } from '../mocks';
import { utf8Bytes } from '../hooks/usePcClipboard';
import { ClipboardRow } from './ClipboardRow';

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(() => Promise.resolve(true)), getStringAsync: jest.fn(() => Promise.resolve('')) }));

notifyManager.setScheduler((cb) => cb());

const setString = Clipboard.setStringAsync as jest.Mock;
const getString = Clipboard.getStringAsync as jest.Mock;
let success: jest.SpyInstance;
let error: jest.SpyInstance;
let info: jest.SpyInstance;

beforeEach(() => {
  resetPcMocks();
  success = jest.spyOn(toast, 'success');
  error = jest.spyOn(toast, 'error');
  info = jest.spyOn(toast, 'info');
});
afterEach(() => {
  clearRenderedClients();
  jest.restoreAllMocks();
  jest.clearAllMocks();
  toast.dismiss();
});

test('shows the PC clipboard in mono with copy and send buttons', async () => {
  const t = await renderWithApp(<ClipboardRow active />, { mocks: pcMocks });
  expect(t.getByText('Clipboard')).toBeTruthy();
  expect(await t.findByText('git push origin main')).toBeTruthy();
  expect(t.getByLabelText('Copy to iPhone')).toBeTruthy();
  expect(t.getByLabelText('Send iPhone clipboard to LAPTOP')).toBeTruthy();
  expect(t.getByLabelText('LAPTOP clipboard: git push origin main')).toBeTruthy();
});

test('copy to iPhone re-reads the PC clipboard and copies the fresh text', async () => {
  let text = 'git push origin main';
  const t = await renderWithApp(<ClipboardRow active />, { mocks: { ...pcMocks, 'GET /api/pc/clipboard': () => ({ text, truncated: false }) } });
  await t.findByText('git push origin main');
  text = 'npm run build';
  await fireEvent.press(t.getByTestId('clipboard-copy'));
  await waitFor(() => expect(setString).toHaveBeenCalledWith('npm run build'));
  expect(success).toHaveBeenCalledWith('Copied to iPhone', undefined);
  expect(await t.findByText('npm run build')).toBeTruthy();
});

test('copy falls back to the shown text when the re-read fails', async () => {
  let fail = false;
  const t = await renderWithApp(<ClipboardRow active />, {
    mocks: {
      ...pcMocks,
      'GET /api/pc/clipboard': () => {
        if (fail) throw new ApiError(503, 'clipboard_unavailable', 'Could not read the PC clipboard');
        return { text: 'git push origin main', truncated: false };
      },
    },
  });
  await t.findByText('git push origin main');
  fail = true;
  await fireEvent.press(t.getByTestId('clipboard-copy'));
  await waitFor(() => expect(setString).toHaveBeenCalledWith('git push origin main'));
  // It may be old (PC-side copies send no event) — say so instead of a plain success.
  await waitFor(() => expect(info).toHaveBeenCalledWith('Copied to iPhone', 'Couldn’t reach LAPTOP — this is the last text shown'));
  expect(success).not.toHaveBeenCalled();
});

test('send to PC: reads the iPhone clipboard, PUTs it, shows it, toasts', async () => {
  getString.mockResolvedValueOnce('hello from iPhone');
  const bodies: unknown[] = [];
  const mocks: MockHandlers = {
    ...pcMocks,
    'PUT /api/pc/clipboard': (req) => {
      bodies.push(req.body);
      return pcMocks['PUT /api/pc/clipboard'](req);
    },
  };
  const t = await renderWithApp(<ClipboardRow active />, { mocks });
  await t.findByText('git push origin main');
  await fireEvent.press(t.getByTestId('clipboard-send'));
  await waitFor(() => expect(success).toHaveBeenCalledWith('Sent to LAPTOP'));
  expect(bodies).toEqual([{ text: 'hello from iPhone' }]);
  expect(await t.findByText('hello from iPhone')).toBeTruthy();
});

test('send with an empty iPhone clipboard sends nothing', async () => {
  getString.mockResolvedValueOnce('');
  const bodies: unknown[] = [];
  const t = await renderWithApp(<ClipboardRow active />, { mocks: { ...pcMocks, 'PUT /api/pc/clipboard': (req) => (bodies.push(req.body), { ok: true, length: 0 }) } });
  await t.findByText('git push origin main');
  await fireEvent.press(t.getByTestId('clipboard-send'));
  await waitFor(() => expect(info).toHaveBeenCalledWith('Your iPhone clipboard is empty'));
  expect(bodies).toEqual([]);
});

test('send error → error toast with the server message', async () => {
  getString.mockResolvedValueOnce('x'.repeat(10));
  const t = await renderWithApp(<ClipboardRow active />, {
    mocks: {
      ...pcMocks,
      'PUT /api/pc/clipboard': () => {
        throw new ApiError(503, 'clipboard_unavailable', 'Could not write the PC clipboard');
      },
    },
  });
  await t.findByText('git push origin main');
  await fireEvent.press(t.getByTestId('clipboard-send'));
  await waitFor(() => expect(error).toHaveBeenCalledWith('Couldn’t send to LAPTOP', 'Could not write the PC clipboard'));
});

test('a 413 from the server (text_too_large / body too large) → friendly "over 1 MB" message', async () => {
  const TOO_BIG = 'Your iPhone clipboard is over 1 MB — too big to send.';
  let err = new ApiError(413, 'text_too_large', 'Clipboard text is limited to 1048576 bytes');
  const t = await renderWithApp(<ClipboardRow active />, {
    mocks: {
      ...pcMocks,
      'PUT /api/pc/clipboard': () => {
        throw err;
      },
    },
  });
  await t.findByText('git push origin main');
  getString.mockResolvedValueOnce('x'.repeat(10));
  await fireEvent.press(t.getByTestId('clipboard-send'));
  await waitFor(() => expect(error).toHaveBeenCalledWith('Couldn’t send to LAPTOP', TOO_BIG));
  err = new ApiError(413, 'FST_ERR_CTP_BODY_TOO_LARGE', 'Request body is too large');
  getString.mockResolvedValueOnce('x'.repeat(10));
  await fireEvent.press(t.getByTestId('clipboard-send'));
  await waitFor(() => expect(error).toHaveBeenCalledTimes(2));
  expect(error).toHaveBeenLastCalledWith('Couldn’t send to LAPTOP', TOO_BIG);
});

test('an iPhone clipboard over 1 MB is refused before sending', async () => {
  getString.mockResolvedValueOnce('é'.repeat(600_000)); // 600k chars but 1.2 MB of UTF-8
  const bodies: unknown[] = [];
  const t = await renderWithApp(<ClipboardRow active />, { mocks: { ...pcMocks, 'PUT /api/pc/clipboard': (req) => (bodies.push(req.body), { ok: true, length: 0 }) } });
  await t.findByText('git push origin main');
  await fireEvent.press(t.getByTestId('clipboard-send'));
  await waitFor(() => expect(error).toHaveBeenCalledWith('Couldn’t send to LAPTOP', 'Your iPhone clipboard is over 1 MB — too big to send.'));
  expect(bodies).toEqual([]);
});

test('utf8Bytes counts like TextEncoder and stops early past the limit', () => {
  for (const s of ['', 'abc', 'é', '€', '😀', 'a😀é€\ud800x', 'x\udc00']) {
    expect(utf8Bytes(s)).toBe(new TextEncoder().encode(s).length);
  }
  expect(utf8Bytes('a'.repeat(1000), 10)).toBeLessThan(20);
});

test('copy is disabled only until the clipboard first loads', async () => {
  let resolve: (v: unknown) => void = () => undefined;
  const t = await renderWithApp(<ClipboardRow active />, { mocks: { ...pcMocks, 'GET /api/pc/clipboard': () => new Promise((r) => (resolve = r)) } });
  expect(t.getByTestId('clipboard-copy').props.accessibilityState).toMatchObject({ disabled: true });
  await act(async () => resolve({ text: 'x', truncated: false }));
  await waitFor(() => expect(t.getByTestId('clipboard-copy').props.accessibilityState).toMatchObject({ disabled: false }));
});

test('empty PC clipboard → "Clipboard is empty"; copy stays enabled and says so if the fresh read is still empty', async () => {
  const t = await renderWithApp(<ClipboardRow active />, { mocks: { ...pcMocks, 'GET /api/pc/clipboard': () => ({ text: '', truncated: false }) } });
  expect(await t.findByTestId('clipboard-empty')).toBeTruthy();
  expect(t.getByTestId('clipboard-copy').props.accessibilityState).toMatchObject({ disabled: false });
  await fireEvent.press(t.getByTestId('clipboard-copy'));
  await waitFor(() => expect(info).toHaveBeenCalledWith('LAPTOP’s clipboard is empty'));
  expect(setString).not.toHaveBeenCalled();
});

test('shown empty but the PC copied something since (no event for PC copies) → copy gets the fresh text', async () => {
  let text = '';
  const t = await renderWithApp(<ClipboardRow active />, { mocks: { ...pcMocks, 'GET /api/pc/clipboard': () => ({ text, truncated: false }) } });
  await t.findByTestId('clipboard-empty');
  text = 'copied on the PC';
  await fireEvent.press(t.getByTestId('clipboard-copy'));
  await waitFor(() => expect(setString).toHaveBeenCalledWith('copied on the PC'));
  expect(success).toHaveBeenCalledWith('Copied to iPhone', undefined);
});

test('a huge clipboard renders and announces a bounded preview', async () => {
  const big = 'a'.repeat(500_000);
  const t = await renderWithApp(<ClipboardRow active />, { mocks: { ...pcMocks, 'GET /api/pc/clipboard': () => ({ text: big, truncated: false }) } });
  const node = await t.findByTestId('clipboard-text');
  const rendered = [node.props.children].flat().join('');
  expect(rendered.length).toBeLessThanOrEqual(2001);
  expect(rendered.endsWith('…')).toBe(true);
  const label = t.getByLabelText(/^LAPTOP clipboard: a+…$/).props.accessibilityLabel as string;
  expect(label.length).toBeLessThan(250);
});

test('copying a truncated (over 1 MB) clipboard says only the first 1 MB fits', async () => {
  const t = await renderWithApp(<ClipboardRow active />, { mocks: { ...pcMocks, 'GET /api/pc/clipboard': () => ({ text: 'long log', truncated: true }) } });
  await t.findByText('long log');
  await fireEvent.press(t.getByTestId('clipboard-copy'));
  await waitFor(() => expect(success).toHaveBeenCalledWith('Copied to iPhone', 'Only the first 1 MB fits'));
  expect(setString).toHaveBeenCalledWith('long log');
});

test('read error → message, tap the row to retry', async () => {
  let fail = true;
  const t = await renderWithApp(<ClipboardRow active />, {
    mocks: {
      ...pcMocks,
      'GET /api/pc/clipboard': () => {
        if (fail) throw new ApiError(503, 'clipboard_unavailable', 'Could not read the PC clipboard');
        return { text: 'back again', truncated: false };
      },
    },
  });
  expect(await t.findByTestId('clipboard-error')).toHaveTextContent(/Could not read the PC clipboard/);
  fail = false;
  await fireEvent.press(t.getByLabelText('Couldn’t read the LAPTOP clipboard'));
  expect(await t.findByText('back again')).toBeTruthy();
});

test('pc.clipboard.changed (length only) refetches the text', async () => {
  let text = 'git push origin main';
  const t = await renderWithApp(<ClipboardRow active />, { mocks: { ...pcMocks, 'GET /api/pc/clipboard': () => ({ text, truncated: false }) } });
  await t.findByText('git push origin main');
  text = 'changed on another phone';
  await act(async () => t.events.emit('pc.clipboard.changed', { source: 'phone', length: 24 }));
  expect(await t.findByText('changed on another phone')).toBeTruthy();
});

test('tapping long text expands it', async () => {
  const t = await renderWithApp(<ClipboardRow active />, { mocks: pcMocks });
  const text = await t.findByTestId('clipboard-text');
  expect(text.props.numberOfLines).toBe(1);
  await fireEvent.press(t.getByLabelText('LAPTOP clipboard: git push origin main'));
  expect(t.getByTestId('clipboard-text').props.numberOfLines).toBe(8);
});
