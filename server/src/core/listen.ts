import { createServer as createHttpServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { isTailscaleIPv4 } from './tailscale.ts';

export const LOCALHOST = '127.0.0.1';

/** Only loopback and a Tailscale address may ever be bound. Never 0.0.0.0 / :: / a LAN address. */
export function isAllowedBindHost(host: string): boolean {
  return host === LOCALHOST || isTailscaleIPv4(host);
}

export interface Listening {
  /** "host:port" of every bound address. */
  readonly addresses: string[];
  /** Also serve the same app on another allowed address (e.g. the Tailscale IP once it shows up). */
  addHost(host: string): Promise<string>;
  /**
   * Stops serving on an extra host (e.g. the old Tailscale IP after it changed or went away) and closes its connections,
   * so a later addHost(host) binds a fresh socket. Returns false when nothing was bound there. The primary 127.0.0.1
   * listener is never removed.
   */
  removeHost(host: string): Promise<boolean>;
  /**
   * Stops accepting on every listener, closes the app (WebSocket clients closed, modules stopped), then waits for the
   * extra listeners to drain. Upgraded sockets still open after `upgradeCloseGraceMs` are destroyed.
   * Every call returns the same promise, so a second caller (signal handler + crash guard) waits for the real shutdown.
   */
  close(): Promise<void>;
}

/** Backstop for upgraded (WebSocket) sockets on extra listeners that outlive app.close(). Below the 10 s force-exit. */
export const UPGRADE_CLOSE_GRACE_MS = 6_000;

function listenServer(server: Server, host: string, port: number): Promise<AddressInfo> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => reject(err);
    server.once('error', onError);
    server.listen({ host, port, exclusive: true }, () => {
      server.off('error', onError);
      resolve(server.address() as AddressInfo);
    });
  });
}

export interface StartListeningOptions {
  port: number;
  extraHosts?: string[];
  upgradeCloseGraceMs?: number;
  /**
   * An extra listener failed after it was bound (e.g. its Tailscale IP vanished and Windows failed the pending accept).
   * It has already been dropped from `addresses` and closed; addHost(host) can bind it again.
   */
  onHostLost?: (host: string, err: Error) => void;
  /** Factory for the extra listeners (tests capture the server to emit errors on it). */
  createServer?: (handler: RequestListener) => Server;
}

interface Extra {
  host: string;
  address: string;
  server: Server;
  /** WebSocket sockets accepted on this listener (closeAllConnections() doesn't reach upgraded sockets). */
  upgraded: Set<Duplex>;
}

/**
 * Listens on 127.0.0.1:<port> through Fastify, then serves the same app on each extra host through a plain
 * http.Server that hands requests to Fastify's router and WebSocket upgrades to Fastify's upgrade handler.
 */
export async function startListening(
  app: FastifyInstance,
  opts: StartListeningOptions,
): Promise<Listening> {
  const upgradeCloseGraceMs = opts.upgradeCloseGraceMs ?? UPGRADE_CLOSE_GRACE_MS;
  const createServer = opts.createServer ?? ((handler: RequestListener) => createHttpServer(handler));
  for (const h of opts.extraHosts ?? []) {
    if (!isAllowedBindHost(h)) throw new Error(`refusing to listen on ${h}: only 127.0.0.1 and a Tailscale IP are allowed`);
  }
  try {
    await app.listen({ host: LOCALHOST, port: opts.port });
  } catch (err) {
    await app.close().catch(() => {}); // e.g. EADDRINUSE: still stop the modules that were registered
    throw err;
  }
  const primary = app.server.address() as AddressInfo;
  const addresses = [`${LOCALHOST}:${primary.port}`];
  const extras: Extra[] = [];
  /** Sockets handed to Fastify's upgrade handler by an extra listener: closeAllConnections() doesn't cover them. */
  const upgraded = new Set<Duplex>();
  let closed = false;
  /** The one shutdown in progress: every close() call (signal handler, crash guard, ...) waits for the same one. */
  let closing: Promise<void> | null = null;

  async function addHost(host: string): Promise<string> {
    if (closed) throw new Error('server is closed');
    if (!isAllowedBindHost(host)) throw new Error(`refusing to listen on ${host}: only 127.0.0.1 and a Tailscale IP are allowed`);
    const server = createServer((req, res) => app.routing(req, res));
    server.keepAliveTimeout = app.server.keepAliveTimeout;
    server.headersTimeout = app.server.headersTimeout;
    server.requestTimeout = app.server.requestTimeout;
    const mine = new Set<Duplex>();
    server.on('upgrade', (req, socket, head) => {
      upgraded.add(socket);
      mine.add(socket);
      socket.once('close', () => {
        upgraded.delete(socket);
        mine.delete(socket);
      });
      app.server.emit('upgrade', req, socket, head);
    });
    server.on('clientError', (_err, socket) => {
      socket.destroy();
    });
    const info = await listenServer(server, host, opts.port === 0 ? 0 : primary.port);
    const extra: Extra = { host, address: `${host}:${info.port}`, server, upgraded: mine };
    // From now on this listener must never be without an 'error' handler: if its address disappears (Tailscale logout,
    // adapter reset, sleep), Windows can fail the pending accept and an unhandled 'error' would crash the process.
    // Instead drop it, so isListeningOn() turns false and the Tailscale watcher binds a fresh socket on its next check.
    server.on('error', (err) => {
      if (closed || !extras.includes(extra)) return; // already being closed: nothing left to do
      void dropExtra(extra).catch(() => {});
      app.log.warn({ err, address: extra.address }, 'listener failed (address gone?); dropped it, will rebind when it is back');
      try {
        opts.onHostLost?.(host, err);
      } catch {
        // a failing callback must not turn a handled listener error into a crash
      }
    });
    if (closed) {
      // close() ran while this bind was in progress and has already taken its snapshot of `extras`: undo the bind.
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      throw new Error('server is closed');
    }
    extras.push(extra);
    addresses.push(extra.address);
    return extra.address;
  }

  /** Forgets the listener at once (so a rebind can start), then stops it and ends its connections. */
  function dropExtra(extra: Extra): Promise<void> {
    const i = extras.indexOf(extra);
    if (i >= 0) extras.splice(i, 1);
    const j = addresses.indexOf(extra.address);
    if (j >= 0) addresses.splice(j, 1);
    const done = new Promise<void>((resolve) => extra.server.close(() => resolve()));
    // Connections on a vanished address are dead anyway; the phone reconnects on the new one.
    extra.server.closeAllConnections();
    for (const sock of extra.upgraded) sock.destroy();
    return done;
  }

  async function removeHost(host: string): Promise<boolean> {
    if (closed) return false; // shutdown owns the listeners now
    const found = extras.filter((e) => e.host === host);
    if (!found.length) return false;
    await Promise.all(found.map((e) => dropExtra(e)));
    return true;
  }

  async function shutdown(): Promise<void> {
    closed = true;
    // Stop accepting first, but don't wait yet: an open WebSocket on an extra listener only ends once app.close()
    // has run @fastify/websocket's preClose and hub.stop(). Waiting first would deadlock shutdown.
    const servers = extras.map((e) => e.server);
    const drained = Promise.all(servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
    for (const s of servers) s.closeIdleConnections();
    try {
      await app.close();
    } finally {
      for (const s of servers) s.closeAllConnections();
      let timer: NodeJS.Timeout | undefined;
      const backstop = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          for (const sock of upgraded) sock.destroy();
          resolve();
        }, upgradeCloseGraceMs);
      });
      await Promise.race([drained, backstop]);
      clearTimeout(timer);
      await drained;
    }
  }

  try {
    for (const h of opts.extraHosts ?? []) await addHost(h);
  } catch (err) {
    await Promise.allSettled(extras.map((e) => new Promise<void>((r) => e.server.close(() => r()))));
    await app.close();
    throw err;
  }

  return {
    get addresses() {
      return [...addresses];
    },
    addHost,
    removeHost,
    close() {
      return (closing ??= shutdown());
    },
  };
}
