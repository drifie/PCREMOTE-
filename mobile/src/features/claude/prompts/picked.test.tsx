import { act, render } from '@testing-library/react-native';
import { samplePrompts } from '../mocks';
import type { Prompt } from '../types';
import { pickPrompt, takePickedPrompt, usePickedPrompt } from './picked';

const [a, b] = samplePrompts();

function Receiver({ onPick }: { onPick: (p: Prompt) => void }) {
  usePickedPrompt(onPick);
  return null;
}

afterEach(() => takePickedPrompt());

test('takePickedPrompt returns the last pick once', () => {
  expect(takePickedPrompt()).toBeNull();
  pickPrompt(a);
  pickPrompt(b);
  expect(takePickedPrompt()).toBe(b);
  expect(takePickedPrompt()).toBeNull();
});

test('a mounted receiver gets each pick; a pick made before mounting is delivered on mount', async () => {
  pickPrompt(a);
  const onPick = jest.fn();
  const t = await render(<Receiver onPick={onPick} />);
  expect(onPick).toHaveBeenCalledWith(a);
  await act(async () => pickPrompt(b));
  expect(onPick).toHaveBeenLastCalledWith(b);
  expect(takePickedPrompt()).toBeNull();
  await t.unmount();
  pickPrompt(a);
  expect(onPick).toHaveBeenCalledTimes(2);
});
