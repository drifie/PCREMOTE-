import * as SecureStore from 'expo-secure-store';
import { PcStore } from './store';

jest.mock('expo-secure-store', () => {
  const mem = new Map<string, string>();
  return {
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 3,
    getItemAsync: jest.fn(async (k: string) => mem.get(k) ?? null),
    setItemAsync: jest.fn(async (k: string, v: string) => void mem.set(k, v)),
    deleteItemAsync: jest.fn(async (k: string) => void mem.delete(k)),
    __mem: mem,
  };
});

const pc = { baseUrl: 'http://laptop:7420', token: 'secret', deviceId: 'd1', pcName: 'LAPTOP' };

test('save → load → clear round-trip in the Keychain (this device only)', async () => {
  await expect(PcStore.load()).resolves.toBeNull();
  await PcStore.save({ ...pc, extra: 'dropped' } as typeof pc);
  expect(SecureStore.setItemAsync).toHaveBeenCalledWith('pcr.pc', JSON.stringify(pc), { keychainAccessible: 3 });
  await expect(PcStore.load()).resolves.toEqual(pc);
  await PcStore.clear();
  await expect(PcStore.load()).resolves.toBeNull();
});

test('fallback addresses are saved and loaded; junk in them is dropped', async () => {
  await PcStore.save({ ...pc, altUrls: ['http://100.1.2.3:7420'] });
  await expect(PcStore.load()).resolves.toEqual({ ...pc, altUrls: ['http://100.1.2.3:7420'] });
  const mem = (SecureStore as unknown as { __mem: Map<string, string> }).__mem;
  mem.set('pcr.pc', JSON.stringify({ ...pc, altUrls: ['http://ok:1', 5, '', null] }));
  await expect(PcStore.load()).resolves.toEqual({ ...pc, altUrls: ['http://ok:1'] });
  mem.set('pcr.pc', JSON.stringify({ ...pc, altUrls: 'nope' }));
  await expect(PcStore.load()).resolves.toEqual(pc);
  await PcStore.clear();
});

test('corrupt or incomplete data loads as null', async () => {
  const mem = (SecureStore as unknown as { __mem: Map<string, string> }).__mem;
  mem.set('pcr.pc', '{not json');
  await expect(PcStore.load()).resolves.toBeNull();
  mem.set('pcr.pc', JSON.stringify({ baseUrl: 'http://x:1', token: '' }));
  await expect(PcStore.load()).resolves.toBeNull();
});

test('a Keychain read failure loads as null', async () => {
  (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(new Error('keychain locked'));
  await expect(PcStore.load()).resolves.toBeNull();
});
