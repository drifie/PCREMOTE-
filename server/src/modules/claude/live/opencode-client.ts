import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Client for an OpenCode server (`opencode serve`): JSON request helpers + one live SSE event
 * stream per session query. Either connects to an existing server URL or lazily spawns its own
 * server on a free port (with a random basic-auth password it passes in the environment).
 * close() only kills a server this client spawned.
 */

export class OpenCodeError extends Error {
  readonly status: number;
  readonly tag: string | undefined;

  constructor(status: number, tag: string | undefined, message: string) {
    super(message);
    this.name = 'OpenCodeError';
    this.status = status;
    this.tag = tag;
  }
}

/** True for an OpenCode 404 (unknown session / message). */
export function isOpenCodeNotFound(err: unknown): boolean {
  return err instanceof OpenCodeError && err.status === 404;
}

export interface OpenCodeLogger {
  warn?(obj: object, msg: string): void;
  debug?(obj: object, msg: string): void;
}

export interface OpenCodeClientOptions {
  /** Existing server, e.g. "http://127.0.0.1:28894". Empty = spawn `command serve`. */
  url?: string;
  /** Executable spawned when url is empty (default "opencode"). */
  command?: string;
  /** Port for the spawned server; 0 picks a free port. */
  port?: number;
  /** Basic-auth password (user "opencode"). Empty: env / service.json for url, random for spawned. */
  password?: string;
  /** How long a spawned server may take to report its listening URL (default 30s). */
  startTimeoutMs?: number;
  log?: OpenCodeLogger;
  /** Test hooks (default: global fetch / node:child_process spawn). */
  fetch?: typeof fetch;
  spawn?: typeof spawn;
}

/** One decoded Server-Sent Event frame (OpenCode wraps every event as JSON). */
export interface OpenCodeEvent {
  type: string;
  id?: string;
  created?: number;
  data?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface OpenCodeEventStream extends AsyncIterable<OpenCodeEvent> {
  /** Aborts the request and stops the stream (idempotent). */
  close(): void;
}

interface Endpoint {
  baseUrl: string;
  authHeader: string;
}

const DEFAULT_START_TIMEOUT_MS = 30_000;
const MAX_ERROR_TEXT = 500;

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function abortError(): Error {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

/** Reads the password of the user's running OpenCode service (best effort). */
async function readServicePassword(): Promise<string> {
  try {
    const raw: unknown = JSON.parse(await readFile(join(homedir(), '.config', 'opencode', 'service.json'), 'utf8'));
    return isObj(raw) && typeof raw.password === 'string' ? raw.password : '';
  } catch {
    return '';
  }
}

function freePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else if (port) resolve(port);
        else reject(new Error('Could not find a free port for OpenCode'));
      });
    });
  });
}

function parseError(status: number, text: string): OpenCodeError {
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  if (isObj(json)) {
    const tag = typeof json._tag === 'string' ? json._tag : typeof json.name === 'string' ? json.name : undefined;
    const message = typeof json.message === 'string' && json.message.trim() ? json.message : '';
    if (message) return new OpenCodeError(status, tag, message);
  }
  const fallback = text.trim() ? text.trim().slice(0, MAX_ERROR_TEXT) : `OpenCode request failed (HTTP ${status})`;
  return new OpenCodeError(status, undefined, fallback);
}

export class OpenCodeClient {
  #opts: OpenCodeClientOptions;
  #fetch: typeof fetch;
  #spawn: typeof spawn;
  #baseUrl: string | null = null;
  #password = '';
  #ensuring: Promise<Endpoint> | null = null;
  #child: ChildProcess | null = null;
  #closed = false;

  constructor(opts: OpenCodeClientOptions = {}) {
    this.#opts = opts;
    this.#fetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
    this.#spawn = opts.spawn ?? spawn;
  }

  /** Base URL of the server (connects / spawns it first). */
  async endpoint(): Promise<Endpoint> {
    return this.#ensure();
  }

  get baseUrl(): string | null {
    return this.#baseUrl;
  }

  /** JSON request helper. Non-2xx responses become OpenCodeError. */
  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const { baseUrl, authHeader } = await this.#ensure();
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (authHeader) headers.Authorization = authHeader;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res: Response;
    try {
      res = await this.#fetch(`${baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (err) {
      throw new OpenCodeError(0, 'network_error', `OpenCode request failed: ${errText(err)}`);
    }
    const text = await res.text();
    if (!res.ok) throw parseError(res.status, text);
    if (res.status === 204 || !text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new OpenCodeError(res.status, 'invalid_response', 'OpenCode returned invalid JSON');
    }
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>('GET', path);
  }

  post<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>('POST', path, body);
  }

  del<T>(path: string): Promise<T> {
    return this.request<T>('DELETE', path);
  }

  /**
   * Opens the server's live event stream. Resolves once the response headers arrive (the
   * subscription is active), then yields decoded events until the stream ends or is closed.
   */
  async openEvents(signal?: AbortSignal): Promise<OpenCodeEventStream> {
    const { baseUrl, authHeader } = await this.#ensure();
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    if (signal) {
      if (signal.aborted) throw abortError();
      signal.addEventListener('abort', onAbort, { once: true });
    }
    let res: Response;
    try {
      res = await this.#fetch(`${baseUrl}/api/event`, {
        headers: { ...(authHeader ? { Authorization: authHeader } : {}), Accept: 'text/event-stream' },
        signal: ac.signal,
      });
    } catch (err) {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) throw abortError();
      throw new OpenCodeError(0, 'network_error', `OpenCode event stream failed: ${errText(err)}`);
    }
    if (!res.ok || !res.body) {
      signal?.removeEventListener('abort', onAbort);
      const text = await res.text().catch(() => '');
      throw parseError(res.status, text);
    }
    const reader = res.body.getReader();
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      signal?.removeEventListener('abort', onAbort);
      try {
        ac.abort();
      } catch {
        // ignore
      }
      reader.cancel().catch(() => undefined);
    };
    const log = this.#opts.log;

    async function* frames(): AsyncGenerator<OpenCodeEvent> {
      const decoder = new TextDecoder();
      let buf = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          buf = buf.replace(/\r\n/g, '\n');
          for (;;) {
            const sep = buf.indexOf('\n\n');
            if (sep < 0) break;
            const frame = buf.slice(0, sep);
            buf = buf.slice(sep + 2);
            const data: string[] = [];
            for (const line of frame.split('\n')) {
              if (line.startsWith(':')) continue; // heartbeat / comment
              if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
            }
            if (data.length === 0) continue;
            try {
              const ev = JSON.parse(data.join('\n')) as unknown;
              if (isObj(ev) && typeof ev.type === 'string') yield ev as OpenCodeEvent;
            } catch {
              log?.debug?.({ frame: frame.slice(0, 200) }, 'claude: skipping an undecodable OpenCode event');
            }
          }
        }
      } finally {
        close();
      }
    }

    return {
      [Symbol.asyncIterator]: () => frames(),
      close,
    };
  }

  /** Kills the server this client spawned (never an external server). Safe to call again. */
  close(): void {
    this.#closed = true;
    const child = this.#child;
    this.#child = null;
    this.#baseUrl = null;
    this.#ensuring = null;
    if (child) {
      try {
        child.kill('SIGTERM');
      } catch {
        // already gone
      }
    }
  }

  // ---- internals ----

  #auth(pw: string): string {
    return pw ? `Basic ${Buffer.from(`opencode:${pw}`).toString('base64')}` : '';
  }

  async #ensure(): Promise<Endpoint> {
    if (this.#closed) throw new OpenCodeError(0, 'closed', 'OpenCode client is closed');
    if (this.#ensuring) return this.#ensuring;
    if (this.#baseUrl !== null) return { baseUrl: this.#baseUrl, authHeader: this.#auth(this.#password) };
    const p = this.#connect().catch((err: unknown) => {
      if (this.#ensuring === p) this.#ensuring = null;
      throw err;
    });
    this.#ensuring = p;
    return p;
  }

  async #connect(): Promise<Endpoint> {
    const url = this.#opts.url?.trim();
    if (url) {
      const baseUrl = url.replace(/\/+$/, '');
      const configured = this.#opts.password?.trim();
      const password = configured || process.env.OPENCODE_SERVER_PASSWORD || (await readServicePassword());
      this.#baseUrl = baseUrl;
      this.#password = password;
      return { baseUrl, authHeader: this.#auth(password) };
    }
    return this.#spawnServer();
  }

  async #spawnServer(): Promise<Endpoint> {
    const command = this.#opts.command?.trim() || 'opencode';
    const port = this.#opts.port && this.#opts.port > 0 ? this.#opts.port : await freePort();
    const password = this.#opts.password?.trim() || randomBytes(24).toString('hex');
    const env: NodeJS.ProcessEnv = { ...process.env };
    // The server we spawn is independent: never inherit the host agent's OpenCode session markers.
    delete env.OPENCODE;
    delete env.OPENCODE_SESSION_ID;
    delete env.OPENCODE_SERVER_USERNAME;
    env.OPENCODE_SERVER_PASSWORD = password;
    const timeoutMs = this.#opts.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
    const log = this.#opts.log;

    return new Promise<Endpoint>((resolve, reject) => {
      let settled = false;
      let stdoutBuf = '';
      let stderrTail = '';
      let foundUrl = '';
      let foundPassword = password;
      let child: ChildProcess;
      try {
        child = this.#spawn(command, ['serve', '--port', String(port), '--hostname', '127.0.0.1'], {
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } catch (err) {
        reject(new OpenCodeError(0, 'spawn_failed', `Could not start OpenCode (${command}): ${errText(err)}`));
        return;
      }

      let timer: NodeJS.Timeout | undefined;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        child.stdout?.removeAllListeners('data');
        child.stderr?.removeAllListeners('data');
        child.removeListener('error', onError);
        child.removeListener('exit', onExit);
      };
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        reject(err);
      };
      const onError = (err: Error) => fail(new OpenCodeError(0, 'spawn_failed', `Could not start OpenCode (${command}): ${err.message}`));
      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        const tail = stderrTail.trim() ? `: ${stderrTail.trim().slice(-MAX_ERROR_TEXT)}` : '';
        fail(new OpenCodeError(0, 'spawn_failed', `OpenCode exited before it started (${signal ?? code ?? 'unknown'})${tail}`));
      };
      timer = setTimeout(() => {
        fail(new OpenCodeError(0, 'start_timeout', `OpenCode did not start in ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);

      const onListening = () => {
        if (settled || !foundUrl) return;
        settled = true;
        cleanup();
        if (this.#closed) {
          try {
            child.kill('SIGTERM');
          } catch {
            // ignore
          }
          reject(new OpenCodeError(0, 'closed', 'OpenCode client is closed'));
          return;
        }
        this.#baseUrl = foundUrl;
        this.#password = foundPassword;
        this.#child = child;
        child.on('exit', (code, signal) => {
          if (this.#child === child) {
            this.#child = null;
            this.#baseUrl = null;
            this.#ensuring = null;
          }
          if (!this.#closed) {
            log?.warn?.({ code, signal }, 'claude: the OpenCode server this program spawned exited');
          }
        });
        child.on('error', (err) => log?.warn?.({ err }, 'claude: spawned OpenCode process error'));
        // Keep draining output so the child never blocks on a full pipe.
        child.stdout?.resume();
        child.stderr?.resume();
        resolve({ baseUrl: foundUrl, authHeader: this.#auth(foundPassword) });
      };

      child.stdout?.on('data', (chunk: Buffer | string) => {
        stdoutBuf += chunk.toString();
        let nl: number;
        while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
          const line = stdoutBuf.slice(0, nl).replace(/\r$/, '');
          stdoutBuf = stdoutBuf.slice(nl + 1);
          const u = /server listening on (https?:\/\/\S+)/.exec(line);
          if (u) {
            foundUrl = u[1].replace(/\/+$/, '');
            continue;
          }
          const p = /server password (\S+)/.exec(line);
          if (p) foundPassword = p[1];
          if (line.trim()) log?.debug?.({ line }, 'claude: opencode server output');
        }
        onListening();
      });
      child.stderr?.on('data', (chunk: Buffer | string) => {
        stderrTail = (stderrTail + chunk.toString()).slice(-4_000);
      });
      child.once('error', onError);
      child.once('exit', onExit);
    });
  }
}
