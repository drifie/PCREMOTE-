/** Mock mode's event source (one per app run). Dev demos can push events: getMockEvents().emit('pc.status', {...}). */
import { createMockEvents } from '@/shared/mock';

let instance: ReturnType<typeof createMockEvents> | null = null;

export function getMockEvents(): ReturnType<typeof createMockEvents> {
  instance ??= createMockEvents();
  return instance;
}
