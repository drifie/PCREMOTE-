import { connect, createServer, type Server } from 'node:net';

export interface InstanceLock {
  readonly pipe: string;
  release(): Promise<void>;
}

/** Commands a client may send on the pipe (one line). Anything else is answered like `status`. */
export type PipeCommand = 'status' | 'stop';
const MAX_REQUEST = 256;

/**
 * Takes the single-instance lock by listening on a named pipe. Returns null when another supervisor already holds it.
 * Windows removes the pipe when the holder dies, so the lock can never go stale (unlike a PID file).
 * A client writes one command line: `status` → the status JSON; `stop` → `onStop()` is called (a graceful stop), then
 * the status JSON. Either way the client is then disconnected. The pipe's default DACL gives write access (needed to
 * send a command) only to the creating user, SYSTEM and administrators.
 */
export async function acquireInstanceLock(pipe: string, getStatus: () => unknown, onStop?: () => void): Promise<InstanceLock | null> {
  const server: Server = createServer({ allowHalfOpen: true }, (socket) => {
    socket.on('error', () => {});
    socket.setTimeout(2_000, () => socket.destroy());
    socket.setEncoding('utf8');
    let buf = '';
    let answered = false;
    const answer = (command: string) => {
      if (answered) return;
      answered = true;
      if (command === 'stop' && onStop) {
        try {
          onStop();
        } catch {
          // reported through the status below
        }
      }
      let body: string;
      try {
        body = JSON.stringify(getStatus());
      } catch {
        body = 'null';
      }
      socket.end(`${body}\n`);
    };
    socket.on('data', (d: string) => {
      if (answered) return;
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl >= 0) answer(buf.slice(0, nl).trim());
      else if (buf.length > MAX_REQUEST) socket.destroy();
    });
    socket.on('end', () => answer(buf.trim())); // client closed its side without a newline
  });
  const ok = await new Promise<boolean>((resolve, reject) => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') resolve(false);
      else reject(err);
    });
    server.listen({ path: pipe, exclusive: true }, () => resolve(true));
  });
  if (!ok) return null;
  server.unref();
  let released: Promise<void> | null = null;
  return {
    pipe,
    release: () => (released ??= new Promise<void>((r) => server.close(() => r()))),
  };
}

/**
 * Sends one command to a running supervisor and returns its status JSON (after the command). Null when none is running
 * (or it doesn't answer in time). `stop` asks it to stop the server gracefully and end.
 */
export function querySupervisor(pipe: string, timeoutMs = 2_000, command: PipeCommand = 'status'): Promise<unknown | null> {
  return new Promise((resolve) => {
    const socket = connect({ path: pipe }, () => socket.write(`${command}\n`));
    let buf = '';
    let done = false;
    const finish = (value: unknown | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.setEncoding('utf8');
    socket.on('data', (d: string) => {
      buf += d;
      if (buf.length > 64 * 1024) finish(null);
    });
    socket.on('end', () => {
      try {
        finish(JSON.parse(buf));
      } catch {
        finish(null);
      }
    });
    socket.on('error', () => finish(null));
  });
}
