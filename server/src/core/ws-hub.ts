import type { FastifyBaseLogger } from 'fastify';
import type { BusEvent, EventBus } from '../shared/bus.ts';
import type { Device } from '../shared/types.ts';

/** The slice of a `ws` WebSocket the hub uses (lets tests pass a fake). */
export interface HubSocket {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string): void;
  ping(): void;
  terminate(): void;
  close(code?: number, reason?: string): void;
  on(event: 'message', fn: (data: unknown, isBinary: boolean) => void): unknown;
  on(event: 'pong' | 'close', fn: () => void): unknown;
  on(event: 'error', fn: (err: Error) => void): unknown;
}

const OPEN = 1;
export const HEARTBEAT_MS = 30_000;
/** A phone that can't keep up (e.g. dead mobile link) is dropped instead of buffering forever. */
export const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;
/** Close codes (4000–4999 are app-defined). */
export const CLOSE_REVOKED = 4401;
export const CLOSE_GOING_AWAY = 1001;
/** After a server-initiated close, a peer that doesn't answer the close handshake is cut off after this long. */
export const CLOSE_GRACE_MS = 5_000;

interface Client {
  socket: HubSocket;
  device: Device;
  alive: boolean;
}

export interface WsHubOptions {
  bus: EventBus;
  serverVersion: string;
  log: Pick<FastifyBaseLogger, 'warn' | 'debug'>;
  heartbeatMs?: number;
  maxBufferedBytes?: number;
  closeGraceMs?: number;
}

function messageText(data: unknown): string | null {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data) && data.every((b) => Buffer.isBuffer(b))) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return null;
}

/**
 * Every phone connected to /ws. Sends `hello` on connect, forwards every bus event as
 * `{ type: 'event', topic, data, at }`, answers `{ type: 'ping' }` with `{ type: 'pong' }`,
 * and drops sockets that stop answering protocol pings (heartbeat).
 */
export class WsHub {
  #clients = new Set<Client>();
  #bus: EventBus;
  #version: string;
  #log: Pick<FastifyBaseLogger, 'warn' | 'debug'>;
  #heartbeatMs: number;
  #maxBuffered: number;
  #closeGraceMs: number;
  #timer: NodeJS.Timeout | undefined;
  #unsubscribe: (() => void) | undefined;

  constructor(opts: WsHubOptions) {
    this.#bus = opts.bus;
    this.#version = opts.serverVersion;
    this.#log = opts.log;
    this.#heartbeatMs = opts.heartbeatMs ?? HEARTBEAT_MS;
    this.#maxBuffered = opts.maxBufferedBytes ?? MAX_BUFFERED_BYTES;
    this.#closeGraceMs = opts.closeGraceMs ?? CLOSE_GRACE_MS;
  }

  get size(): number {
    return this.#clients.size;
  }

  start(): void {
    if (this.#unsubscribe) return;
    this.#unsubscribe = this.#bus.subscribe('*', (e) => this.broadcast(e));
    if (this.#heartbeatMs > 0) {
      this.#timer = setInterval(() => this.heartbeat(), this.#heartbeatMs);
      this.#timer.unref();
    }
  }

  attach(socket: HubSocket, device: Device): void {
    const client: Client = { socket, device, alive: true };
    this.#clients.add(client);
    socket.on('pong', () => {
      client.alive = true;
    });
    socket.on('close', () => {
      this.#clients.delete(client);
    });
    socket.on('error', (err) => {
      this.#log.debug({ err, deviceId: device.id }, 'websocket error');
      this.#drop(client);
    });
    socket.on('message', (data, isBinary) => this.#onMessage(client, data, isBinary));
    this.#send(client, JSON.stringify({ type: 'hello', serverVersion: this.#version }));
  }

  broadcast(event: BusEvent): void {
    if (this.#clients.size === 0) return;
    let frame: string;
    try {
      frame = JSON.stringify({ type: 'event', topic: event.topic, data: event.data, at: event.at });
    } catch (err) {
      this.#log.warn({ err, topic: event.topic }, 'bus event not serializable, not forwarded');
      return;
    }
    for (const c of [...this.#clients]) this.#send(c, frame);
  }

  /** One heartbeat round: drop sockets that didn't answer the previous ping, ping the rest. */
  heartbeat(): void {
    for (const c of [...this.#clients]) {
      if (!c.alive) {
        this.#log.debug({ deviceId: c.device.id }, 'websocket heartbeat missed, dropping');
        this.#drop(c);
        continue;
      }
      c.alive = false;
      try {
        c.socket.ping();
      } catch {
        this.#drop(c);
      }
    }
  }

  /** Closes every socket of a device (used when it's revoked). */
  closeDevice(deviceId: string, code = CLOSE_REVOKED, reason = 'revoked'): number {
    let n = 0;
    for (const c of [...this.#clients]) {
      if (c.device.id !== deviceId) continue;
      n++;
      this.#clients.delete(c);
      this.#closeGracefully(c.socket, code, reason);
    }
    return n;
  }

  stop(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    for (const c of [...this.#clients]) {
      this.#clients.delete(c);
      this.#closeGracefully(c.socket, CLOSE_GOING_AWAY, 'server shutting down');
    }
  }

  /** Close handshake, but never wait on an unresponsive peer longer than closeGraceMs. */
  #closeGracefully(socket: HubSocket, code: number, reason: string): void {
    try {
      socket.close(code, reason);
    } catch {
      socket.terminate();
      return;
    }
    setTimeout(() => {
      try {
        socket.terminate();
      } catch {
        // already gone
      }
    }, this.#closeGraceMs).unref();
  }

  #onMessage(client: Client, data: unknown, isBinary: boolean): void {
    client.alive = true;
    const text = isBinary ? null : messageText(data);
    let msg: unknown;
    try {
      msg = text === null ? undefined : JSON.parse(text);
    } catch {
      msg = undefined;
    }
    const type = (msg as { type?: unknown } | null | undefined)?.type;
    if (typeof msg !== 'object' || msg === null || typeof type !== 'string') {
      this.#sendError(client, 'invalid_message', 'Expected a JSON object with a "type"');
      return;
    }
    if (type === 'ping') {
      this.#send(client, JSON.stringify({ type: 'pong' }));
      return;
    }
    this.#sendError(client, 'unknown_message', `Unknown message type "${type.slice(0, 40)}"`);
  }

  #sendError(client: Client, code: string, message: string): void {
    this.#send(client, JSON.stringify({ type: 'error', error: { code, message } }));
  }

  #send(client: Client, frame: string): void {
    const s = client.socket;
    if (s.readyState !== OPEN) return;
    if (s.bufferedAmount > this.#maxBuffered) {
      this.#log.warn({ deviceId: client.device.id }, 'websocket too slow, dropping');
      this.#drop(client);
      return;
    }
    try {
      s.send(frame);
    } catch (err) {
      this.#log.debug({ err }, 'websocket send failed');
      this.#drop(client);
    }
  }

  #drop(client: Client): void {
    this.#clients.delete(client);
    try {
      client.socket.terminate();
    } catch {
      // already gone
    }
  }
}
