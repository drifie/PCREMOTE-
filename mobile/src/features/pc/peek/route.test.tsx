import { act, fireEvent } from '@testing-library/react-native';
import PcScreenRoute from '@/app/pc-screen';
import { clearRenderedClients, renderPc } from '../test-utils';
import { pcMocks } from '../mocks';
import { forgetPeekView } from './view-memory';

jest.mock('expo-image', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { Image: (props: Record<string, unknown>) => createElement(View, props) };
});
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(), shareAsync: jest.fn() }));
jest.mock('expo-file-system', () => ({ Directory: jest.fn(), File: { downloadFileAsync: jest.fn() }, Paths: {} }));
const mockParams: { current: Record<string, string> } = { current: {} };
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) },
  useLocalSearchParams: () => mockParams.current,
  useIsFocused: () => true,
}));

beforeEach(() => {
  jest.useFakeTimers();
  forgetPeekView();
});
afterEach(() => {
  clearRenderedClients();
  jest.useRealTimers();
});

async function open(params: Record<string, string>) {
  mockParams.current = params;
  const t = await renderPc(<PcScreenRoute />, { mocks: pcMocks });
  await act(async () => fireEvent(t.getByTestId('peek-frame'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 874 } } }));
  return t;
}

test('/pc-screen opens the full-screen peek at fit', async () => {
  const t = await open({});
  expect(t.getByTestId('screen-peek')).toBeTruthy();
  expect(t.getByTestId('peek-zoom')).toHaveTextContent('1×');
});

test('/pc-screen?zoom=2.5&x=0.4&y=0.45 opens zoomed in; junk params are ignored', async () => {
  expect((await open({ zoom: '2.5', x: '0.4', y: '0.45' })).getByTestId('peek-zoom')).toHaveTextContent('2.5×');
  clearRenderedClients();
  expect((await open({ zoom: 'javascript:alert(1)' })).getByTestId('peek-zoom')).toHaveTextContent('1×');
});
