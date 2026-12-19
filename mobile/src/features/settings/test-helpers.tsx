/** Test-only helpers for the Settings section (never imported by app code). */
import { Alert, type AlertButton } from 'react-native';
import type { ReactElement } from 'react';
import { PcSessionProvider, type PcRecord, type PcStoreLike } from '@/core/api';

export const TEST_PC: PcRecord = { baseUrl: 'http://laptop.tail1234.ts.net:7420', token: 'tok', deviceId: 'dev-iphone', pcName: 'LAPTOP' };

export function fakeStore(pc: PcRecord | null = TEST_PC) {
  let saved = pc;
  const store = {
    load: jest.fn(async () => saved),
    save: jest.fn(async (p: PcRecord) => {
      saved = p;
    }),
    clear: jest.fn(async () => {
      saved = null;
    }),
  };
  return store as typeof store & PcStoreLike;
}

/** Wrap a screen in a real PC session (paired with TEST_PC) backed by a fake store. */
export function withSession(ui: ReactElement, store: PcStoreLike = fakeStore()) {
  return (
    <PcSessionProvider store={store} mock={false}>
      {ui}
    </PcSessionProvider>
  );
}

/** Spy on Alert.alert; `press(label)` taps a button of the last alert. */
export function spyAlert() {
  const spy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const last = () => spy.mock.calls[spy.mock.calls.length - 1];
  return {
    spy,
    title: () => last()?.[0],
    message: () => last()?.[1],
    press: async (label: string) => {
      const buttons = (last()?.[2] ?? []) as AlertButton[];
      const b = buttons.find((x) => x.text === label);
      if (!b) throw new Error(`No alert button "${label}" in ${JSON.stringify(buttons.map((x) => x.text))}`);
      await b.onPress?.();
    },
  };
}
