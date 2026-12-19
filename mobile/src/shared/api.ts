/**
 * API client CONTRACT — implemented by Core (src/core/api), consumed by every section via useApi().
 * Talks to the PC program (server/) over Tailscale. ORCHESTRATOR-OWNED: read, never edit.
 * Backend routes: docs/api-reference.md. Exact request/response shapes: read the route + its tests in server/src.
 */
import { createContext, useContext } from 'react';

/** The server's error body: { error: { code, message } }. Network failures use status 0, code "network". */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/** Server list shape: ?limit=&cursor= → { items, nextCursor }. */
export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
}

export type Query = Record<string, string | number | boolean | undefined | null>;

export interface RequestOptions {
  query?: Query;
  signal?: AbortSignal;
  /** Default 15 s. */
  timeoutMs?: number;
}

export interface UploadFile {
  /** Local file URI (image picker / document picker). */
  uri: string;
  name: string;
  /** MIME type. */
  type: string;
}

export interface UploadOptions extends RequestOptions {
  /** Extra multipart text fields. */
  fields?: Record<string, string>;
  /** 0..1 */
  onProgress?: (fraction: number) => void;
}

export interface MediaSource {
  uri: string;
  /** Auth headers — pass to expo-image `source.headers`, expo-video `headers`, FileSystem downloads. */
  headers: Record<string, string>;
}

/** Paths are absolute API paths: "/api/claude/sessions". All methods throw ApiError. */
export interface ApiClient {
  get<T>(path: string, opts?: RequestOptions): Promise<T>;
  post<T>(path: string, body?: unknown, opts?: RequestOptions): Promise<T>;
  put<T>(path: string, body?: unknown, opts?: RequestOptions): Promise<T>;
  del<T>(path: string, opts?: RequestOptions): Promise<T>;
  upload<T>(path: string, files: UploadFile[], opts?: UploadOptions): Promise<T>;
  /** URL + headers for binary GETs: thumbnails, screenshots, downloads, video. */
  media(path: string, query?: Query): MediaSource;
}

export const ApiContext = createContext<ApiClient | null>(null);

export function useApi(): ApiClient {
  const client = useContext(ApiContext);
  if (!client) throw new Error('useApi() used outside <ApiContext.Provider>');
  return client;
}
