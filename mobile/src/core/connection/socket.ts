/**
 * LiveSocket — the phone's WebSocket to the PC (/ws?token=). Protocol (server/src/core/ws-hub.ts):
 *   server → { type: 'hello', serverVersion } on connect, { type: 'event', topic, data, at }, { type: 'pong' }
 *   phone  → { type: 'ping' }  (heartbeat; any frame counts as alive)
 *   close 4401 = this device was revoked → unpaired, never reconnect.
 * Reconnects with exponential backoff 1 s → 30 s; pause()/resume() follow the app going to background/foreground.
 */
import type { BusEvent } from '@/shared/events';

export type SocketState = 'connecting' | 'online' | 'offline';

/** The slice of WebSocket we use (tests pass a fake). */
export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export const CLOSE_REVOKED = 4401;
const OPEN = 1;

export interface LiveSocketOptions {
  url: string;
  onEvent: (event: BusEvent) => void;
  onState: (state: SocketState) => void;
  /** After every `hello`; `reconnected` = there was a connection before (time to refetch). */
  onOpen?: (info: { reconnected: boolean; serverVersion?: string }) => void;
  onRevoked?: () => void;
  createSocket?: (url: string) => WebSocketLike;
  heartbeatMs?: number;
  /** No frame for this long after a ping → the link is dead, reconnect. */
  pongTimeoutMs?: number;
  /** Give up on a connect attempt that hasn't said hello after this long. */
  connectTimeoutMs?: number;
  minDelayMs?: number;
  maxDelayMs?: number;
  /** Failed attempts in a row before the state shows "offline" instead of "connecting". */
  offlineAfter?: number;
}

/** Backoff delay for the n-th retry (0-based): 1 s, 2 s, 4 s … capped at 30 s. */
export function backoffDelay(attempt: number, min = 1000, max = 30_000): number {
  return Math.min(max, min * 2 ** Math.max(0, attempt));
}

export class LiveSocket {
  private ws: WebSocketLike | null = null;
  private attempt = 0;
  private everOnline = false;
  private stopped = true;
  private paused = false;
  private state: SocketState | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly o: Required<Omit<LiveSocketOptions, 'onOpen' | 'onRevoked' | 'createSocket'>> & Pick<LiveSocketOptions, 'onOpen' | 'onRevoked' | 'createSocket'>;

  constructor(opts: LiveSocketOptions) {
    this.o = {
      heartbeatMs: 25_000,
      pongTimeoutMs: 10_000,
      connectTimeoutMs: 10_000,
      minDelayMs: 1000,
      maxDelayMs: 30_000,
      offlineAfter: 2,
      ...opts,
    };
  }

  get currentState(): SocketState | null {
    return this.state;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.paused = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.teardown(1000, 'client stop');
  }

  /** App went to the background: close quietly, don't retry. */
  pause(): void {
    if (this.stopped || this.paused) return;
    this.paused = true;
    this.teardown(1000, 'background');
  }

  /** App is active again (or the user asked): connect now with a fresh backoff, or verify a live link. */
  resume(): void {
    if (this.stopped) return;
    this.paused = false;
    if (this.ws && this.ws.readyState === OPEN && this.state === 'online') {
      this.ping();
      return;
    }
    this.attempt = 0;
    this.teardown(1000, 'reconnect');
    this.connect();
  }

  private setState(s: SocketState) {
    if (this.state === s) return;
    this.state = s;
    this.o.onState(s);
  }

  private connect() {
    if (this.stopped || this.paused) return;
    this.clearRetry();
    // First tries show "Connecting…"; after `offlineAfter` failures stay "Offline" while retrying quietly.
    this.setState(this.attempt >= this.o.offlineAfter ? 'offline' : 'connecting');
    let ws: WebSocketLike;
    try {
      ws = this.o.createSocket ? this.o.createSocket(this.o.url) : (new WebSocket(this.o.url) as unknown as WebSocketLike);
    } catch {
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    this.connectTimer = setTimeout(() => {
      if (this.ws === ws && this.state !== 'online') this.drop(ws);
    }, this.o.connectTimeoutMs);

    ws.onmessage = (ev) => this.ws === ws && this.onMessage(ev.data);
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearLinkTimers();
      if (ev?.code === CLOSE_REVOKED) {
        this.stopped = true;
        this.setState('offline');
        this.o.onRevoked?.();
        return;
      }
      this.scheduleRetry();
    };
    ws.onerror = () => {
      // onclose follows; nothing else to do.
    };
  }

  private onMessage(data: unknown) {
    this.alive();
    let msg: { type?: unknown; topic?: unknown; data?: unknown; at?: unknown; serverVersion?: unknown } | null = null;
    try {
      msg = typeof data === 'string' ? JSON.parse(data) : null;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'hello': {
        const reconnected = this.everOnline;
        this.everOnline = true;
        this.attempt = 0;
        if (this.connectTimer) clearTimeout(this.connectTimer);
        this.connectTimer = null;
        this.setState('online');
        this.startHeartbeat();
        this.o.onOpen?.({ reconnected, serverVersion: typeof msg.serverVersion === 'string' ? msg.serverVersion : undefined });
        break;
      }
      case 'event':
        if (typeof msg.topic === 'string') {
          this.o.onEvent({ topic: msg.topic, data: msg.data, at: typeof msg.at === 'string' ? msg.at : new Date().toISOString() });
        }
        break;
      default:
        break; // pong / error frames only prove the link is alive
    }
  }

  private startHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => this.ping(), this.o.heartbeatMs);
  }

  private ping() {
    const ws = this.ws;
    if (!ws || ws.readyState !== OPEN) return;
    try {
      ws.send(JSON.stringify({ type: 'ping' }));
    } catch {
      this.drop(ws);
      return;
    }
    if (!this.pongTimer) {
      this.pongTimer = setTimeout(() => {
        this.pongTimer = null;
        if (this.ws === ws) this.drop(ws);
      }, this.o.pongTimeoutMs);
    }
  }

  private alive() {
    if (this.pongTimer) clearTimeout(this.pongTimer);
    this.pongTimer = null;
  }

  /** Dead link: forget it and retry (don't wait for a close event that may never come). */
  private drop(ws: WebSocketLike) {
    if (this.ws !== ws) return;
    this.ws = null;
    this.clearLinkTimers();
    try {
      ws.close(4000, 'timeout');
    } catch {
      // already closed
    }
    this.scheduleRetry();
  }

  private scheduleRetry() {
    if (this.stopped || this.paused) return;
    const delay = backoffDelay(this.attempt, this.o.minDelayMs, this.o.maxDelayMs);
    this.attempt++;
    this.setState(this.attempt >= this.o.offlineAfter ? 'offline' : 'connecting');
    this.clearRetry();
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  private clearRetry() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private clearLinkTimers() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.pongTimer) clearTimeout(this.pongTimer);
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.heartbeatTimer = null;
    this.pongTimer = null;
    this.connectTimer = null;
  }

  private teardown(code: number, reason: string) {
    this.clearRetry();
    this.clearLinkTimers();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close(code, reason);
      } catch {
        // ignore
      }
    }
  }
}
