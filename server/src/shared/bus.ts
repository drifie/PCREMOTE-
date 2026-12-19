/** An event published inside the PC program. Core forwards every event to connected phones over /ws. */
export interface BusEvent {
  /** Dotted topic, section first: "claude.message", "pc.clipboard.changed", "core.pc_online". */
  topic: string;
  data: unknown;
  /** ISO timestamp. */
  at: string;
}

export type BusListener = (event: BusEvent) => void;

/**
 * In-process publish/subscribe.
 * subscribe("claude", fn) receives "claude" and every "claude.*" topic; subscribe("*", fn) receives everything.
 * A throwing listener is logged and never breaks the publisher or other listeners.
 */
export class EventBus {
  #listeners = new Set<{ prefix: string; fn: BusListener }>();

  publish(topic: string, data: unknown): BusEvent {
    const event: BusEvent = { topic, data, at: new Date().toISOString() };
    for (const l of [...this.#listeners]) {
      if (l.prefix === '*' || topic === l.prefix || topic.startsWith(`${l.prefix}.`)) {
        try {
          l.fn(event);
        } catch (err) {
          console.error(`[bus] listener for "${l.prefix}" threw on "${topic}":`, err);
        }
      }
    }
    return event;
  }

  /** Returns an unsubscribe function. */
  subscribe(prefix: string, fn: BusListener): () => void {
    const entry = { prefix, fn };
    this.#listeners.add(entry);
    return () => {
      this.#listeners.delete(entry);
    };
  }
}
