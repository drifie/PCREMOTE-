/**
 * Keyboard inset of a full-height form sheet: window height − keyboard top (KeyboardAvoidingView measures the sheet
 * relative to itself and comes out short by the sheet's top offset). jest-expo runs as iOS.
 */
import { act, renderHook } from '@testing-library/react-native';
import { DeviceEventEmitter, Dimensions, LayoutAnimation, type KeyboardEvent } from 'react-native';
import { keyboardOverlap, useKeyboardInset } from './useKeyboardInset';

const frame = (screenY: number, height = 336): KeyboardEvent =>
  ({ duration: 250, easing: 'keyboard', endCoordinates: { screenX: 0, screenY, width: 393, height }, startCoordinates: { screenX: 0, screenY: 852, width: 393, height } }) as KeyboardEvent;

afterEach(() => jest.restoreAllMocks());

test('keyboardOverlap: the part of the window under the keyboard top, never negative', () => {
  expect(keyboardOverlap(frame(852 - 336), 852)).toBe(336);
  expect(keyboardOverlap(frame(852), 852)).toBe(0);
  expect(keyboardOverlap(frame(900), 852)).toBe(0);
  expect(keyboardOverlap(null, 852)).toBe(0);
});

test('follows the keyboard: full keyboard height in a sheet (not short by the sheet offset), 0 when it hides', async () => {
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 393, height: 852, scale: 3, fontScale: 1 });
  const anim = jest.spyOn(LayoutAnimation, 'configureNext').mockImplementation(() => undefined);
  const { result } = await renderHook(() => useKeyboardInset());
  expect(result.current).toBe(0);
  await act(async () => DeviceEventEmitter.emit('keyboardWillChangeFrame', frame(852 - 336)));
  expect(result.current).toBe(336);
  expect(anim).toHaveBeenCalledTimes(1);
  // QuickType bar shown: taller keyboard
  await act(async () => DeviceEventEmitter.emit('keyboardWillChangeFrame', frame(852 - 380, 380)));
  expect(result.current).toBe(380);
  await act(async () => DeviceEventEmitter.emit('keyboardWillHide', frame(852)));
  expect(result.current).toBe(0);
});
