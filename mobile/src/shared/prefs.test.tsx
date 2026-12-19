import { render, waitFor } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import { Text } from 'react-native';
import { useLockEnabled } from './prefs';

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => {
    throw new Error('keychain unavailable');
  }),
  setItemAsync: jest.fn(async () => undefined),
}));

function Probe() {
  const [on] = useLockEnabled();
  return <Text testID="value">{on === null ? 'loading' : on ? 'on' : 'off'}</Text>;
}

test('a failed keychain read shows the default (ON) instead of loading forever, and no unhandled rejection', async () => {
  const t = await render(<Probe />);
  await waitFor(() => expect(t.getByTestId('value')).toHaveTextContent('on'));
  expect(SecureStore.getItemAsync).toHaveBeenCalled();
});
