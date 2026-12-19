/** SheetScreen keyboard handling: form sheets pad by the real keyboard overlap (no KeyboardAvoidingView). */
import { act } from '@testing-library/react-native';
import { DeviceEventEmitter, Dimensions, LayoutAnimation, StyleSheet, Text, type KeyboardEvent } from 'react-native';
import { renderWithApp } from '@/shared/testing';
import { SheetScreen } from './Sheet';

const frame = (screenY: number, height = 336): KeyboardEvent =>
  ({ duration: 250, easing: 'keyboard', endCoordinates: { screenX: 0, screenY, width: 393, height }, startCoordinates: { screenX: 0, screenY: 852, width: 393, height } }) as KeyboardEvent;

beforeEach(() => {
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 393, height: 852, scale: 3, fontScale: 1 });
  jest.spyOn(LayoutAnimation, 'configureNext').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

test('pads the sheet body by the real keyboard overlap (not short by the sheet offset) and drops it on hide', async () => {
  const t = await renderWithApp(
    <SheetScreen keyboard testID="sheet">
      <Text>Device key</Text>
    </SheetScreen>,
  );
  const pad = () => StyleSheet.flatten(t.getByTestId('sheet-keyboard').props.style).paddingBottom;
  expect(pad()).toBe(0);
  await act(async () => DeviceEventEmitter.emit('keyboardWillChangeFrame', frame(852 - 336)));
  expect(pad()).toBe(336);
  await act(async () => DeviceEventEmitter.emit('keyboardWillHide', frame(852)));
  expect(pad()).toBe(0);
});

test('a sheet without `keyboard` ignores the keyboard', async () => {
  const t = await renderWithApp(
    <SheetScreen testID="sheet">
      <Text>Settings</Text>
    </SheetScreen>,
  );
  await act(async () => DeviceEventEmitter.emit('keyboardWillChangeFrame', frame(852 - 336)));
  expect(t.queryByTestId('sheet-keyboard')).toBeNull();
  expect(t.getByText('Settings')).toBeTruthy();
});
