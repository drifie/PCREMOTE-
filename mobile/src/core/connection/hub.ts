/** In-app pub/sub behind EventsContext: the socket publishes, useBusEvent() subscribers receive. */
import type { BusEvent, EventSource } from '@/shared/events';

export interface EventHub extends EventSource {
  publish(event: BusEvent): void;
}

/** prefix "claude" gets "claude" and "claude.*"; "*" gets everything (same rule as the server's bus). */
export function topicMatches(prefix: string, topic: string): boolean {
  return prefix === '*' || topic === prefix || topic.startsWith(`${prefix}.`);
}

export function createEventHub(): EventHub {
  const listeners = new Set<{ prefix: string; fn: (e: BusEvent) => void }>();
  return {
    subscribe(prefix, fn) {
      const entry = { prefix, fn };
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },
    publish(event) {
      for (const l of [...listeners]) {
        if (!topicMatches(l.prefix, event.topic)) continue;
        try {
          l.fn(event);
        } catch (err) {
          // One broken subscriber must not stop the others.
          console.warn(`[events] subscriber for "${l.prefix}" threw on ${event.topic}`, err);
        }
      }
    },
  };
}
