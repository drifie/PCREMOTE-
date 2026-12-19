/**
 * Photos attached to the next message: pick (expo-image-picker, several at once) → one POST /api/claude/attachments
 * per photo (the PC takes one image per request) with progress → removable thumbnails → ids for start / send.
 * Uploads run at most MAX_PARALLEL_UPLOADS at a time (the rest wait as "uploading 0%"), so the first photos finish
 * early on a weak link instead of all sharing the bandwidth. Removing a photo cancels (or unqueues) its upload;
 * leaving the screen cancels them all. A failed upload keeps the PC's reason; one the PC refused for good (413 / 415 /
 * 422 — too large, not an image, unreadable) is marked `permanent` and can't be retried, only removed. `restore`
 * puts photos of a message the PC refused back into the strip.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { errorMessage, haptic, toast } from '@/core/ui';
import { ApiError, useApi, type ApiClient } from '@/shared/api';
import { useConnection } from '@/shared/events';
import { isPermanentUploadStatus, MAX_ATTACHMENTS, MAX_PARALLEL_UPLOADS, readyIds, room, summarize, type Attachment, type AttachmentInfo } from './model';
import { pickImages } from './pick';

export const ATTACHMENTS_PATH = '/api/claude/attachments';

let seq = 0;
const nextKey = () => {
  seq += 1;
  return `att-${seq}`;
};

export interface UseAttachmentsOptions {
  /** Start with these (mock-mode screenshots of the strip). */
  seed?: Attachment[];
}

interface Env {
  api: ApiClient;
  pcName: string | null;
}

/**
 * The upload queue: at most MAX_PARALLEL_UPLOADS requests in flight, the rest waiting in pick order.
 * `initial` is the api / PC name to start with; the hook keeps it current with setEnv.
 */
function createUploader(initial: Env, setItems: Dispatch<SetStateAction<Attachment[]>>) {
  let env = initial;
  const running = new Map<string, AbortController>();
  let waiting: Attachment[] = [];
  let alive = true;

  const update = (key: string, patch: Partial<Attachment>) => {
    if (!alive) return;
    setItems((cur) => cur.map((a) => (a.key === key ? { ...a, ...patch } : a)));
  };

  const pump = () => {
    while (alive && running.size < MAX_PARALLEL_UPLOADS && waiting.length) start(waiting.shift()!);
  };

  function start(a: Attachment) {
    const ctrl = new AbortController();
    running.set(a.key, ctrl);
    const { api, pcName } = env;
    api
      .upload<AttachmentInfo>(ATTACHMENTS_PATH, [{ uri: a.uri, name: a.name, type: a.type }], {
        signal: ctrl.signal,
        onProgress: (f) => {
          if (!ctrl.signal.aborted) update(a.key, { progress: Math.min(0.99, f) });
        },
      })
      .then(
        (info) => {
          if (!ctrl.signal.aborted) update(a.key, { state: 'ready', progress: 1, id: info.id, bytes: info.bytes, error: undefined, permanent: undefined });
        },
        (err: unknown) => {
          if (ctrl.signal.aborted || (err instanceof ApiError && err.code === 'aborted')) return;
          // Keep the reason (the strip shows it); a file the PC refused for good gets no retry.
          const permanent = err instanceof ApiError && isPermanentUploadStatus(err.status);
          update(a.key, { state: 'failed', error: errorMessage(err, pcName), permanent: permanent || undefined });
        },
      )
      .finally(() => {
        if (running.get(a.key) === ctrl) running.delete(a.key);
        pump();
      });
  }

  const cancelAll = () => {
    for (const c of running.values()) c.abort();
    running.clear();
    waiting = [];
  };

  return {
    /** The latest api client / PC name, used by uploads that start from now on. */
    setEnv(next: Env) {
      env = next;
    },
    update,
    enqueue(list: readonly Attachment[]) {
      waiting.push(...list);
      pump();
    },
    cancel(key: string) {
      running.get(key)?.abort();
      running.delete(key);
      waiting = waiting.filter((w) => w.key !== key);
      pump();
    },
    cancelAll,
    /** Mount (again — StrictMode runs effects twice). */
    open() {
      alive = true;
    },
    /** Unmount: cancel everything; late answers change nothing. */
    close() {
      alive = false;
      cancelAll();
    },
  };
}

export function useAttachments({ seed }: UseAttachmentsOptions = {}) {
  const api = useApi();
  const { pcName } = useConnection();
  const [items, setItems] = useState<Attachment[]>(() => seed ?? []);
  /** Always the latest list, for callbacks that run after awaits (picker). */
  const latest = useRef(items);
  useLayoutEffect(() => {
    latest.current = items;
  }, [items]);
  const [uploader] = useState(() => createUploader({ api, pcName }, setItems));
  useLayoutEffect(() => {
    uploader.setEnv({ api, pcName });
  }, [uploader, api, pcName]);
  const picking = useRef(false);

  useEffect(() => {
    uploader.open();
    return () => uploader.close();
  }, [uploader]);

  /** Opens the photo picker and uploads what was chosen. */
  const add = useCallback(async () => {
    if (picking.current) return;
    const left = room(latest.current);
    if (left <= 0) {
      toast.info(`${MAX_ATTACHMENTS} photos at most`, 'Remove one to add another.');
      return;
    }
    picking.current = true;
    let picked;
    try {
      picked = await pickImages(left);
    } catch (err) {
      toast.error('Couldn’t open your photos', errorMessage(err));
      return;
    } finally {
      picking.current = false;
    }
    if (!picked?.length) return;
    const fresh: Attachment[] = picked
      .slice(0, room(latest.current))
      .map((p) => ({ key: nextKey(), uri: p.uri, name: p.name, type: p.type, state: 'uploading', progress: 0 }));
    if (!fresh.length) return;
    haptic('selection');
    setItems((cur) => [...cur, ...fresh]);
    uploader.enqueue(fresh);
  }, [uploader]);

  const remove = useCallback(
    (key: string) => {
      uploader.cancel(key);
      setItems((cur) => cur.filter((a) => a.key !== key));
    },
    [uploader],
  );

  const retry = useCallback(
    (key: string) => {
      const a = latest.current.find((x) => x.key === key);
      // A refused file would fail the same way again: only removing it helps.
      if (!a || a.state !== 'failed' || a.permanent) return;
      const again: Attachment = { ...a, state: 'uploading', progress: 0, error: undefined, permanent: undefined };
      uploader.update(key, again);
      uploader.enqueue([again]);
    },
    [uploader],
  );

  /** Empties the strip (after a send / start) — cancels anything still uploading or waiting. */
  const clear = useCallback(() => {
    uploader.cancelAll();
    setItems([]);
  }, [uploader]);

  /**
   * Puts photos back at the front of the strip (a message the PC refused). `reupload`: their ids are no longer good
   * (expired on the PC) — upload them again for new ones. Only as many as still fit.
   */
  const restore = useCallback(
    (list: readonly Attachment[], opts: { reupload?: boolean } = {}) => {
      const back: Attachment[] = list.slice(0, room(latest.current)).map((a) =>
        opts.reupload
          ? { ...a, key: nextKey(), state: 'uploading', progress: 0, id: undefined, bytes: undefined, error: undefined, permanent: undefined }
          : { ...a, key: nextKey() },
      );
      if (!back.length) return;
      latest.current = [...back, ...latest.current];
      setItems((cur) => [...back, ...cur]);
      if (opts.reupload) uploader.enqueue(back);
    },
    [uploader],
  );

  const summary = useMemo(() => summarize(items), [items]);
  const ids = useMemo(() => readyIds(items), [items]);

  return { items, add, remove, retry, clear, restore, summary, ids, full: room(items) === 0 };
}

export type AttachmentsController = ReturnType<typeof useAttachments>;
