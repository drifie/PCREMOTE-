/**
 * Screen Peek frame loop: GET /api/pc/screen (JPEG via api.media → expo-image with auth headers), one request at a
 * time. The next frame is asked for 5 s after the previous one ARRIVED (never piling captures up on the PC — its
 * capture queue answers 429 when flooded); failures back off 5 → 10 → 20 → 30 s. Paused while the screen isn't
 * focused or the app is in the background, and when the owner switches Live off. Every request has a unique `t` so
 * nothing is cached.
 */
import type { ImageErrorEventData, ImageLoadEventData } from 'expo-image';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { haptic } from '@/core/ui';
import { useApi, type MediaSource } from '@/shared/api';
import { PEEK_MAX_WIDTH, PEEK_QUALITY, POLL } from '../keys';
import { frameFailure, retryDelay, type PeekFailure, type Size } from './peek-format';

/** A frame that neither loads nor fails in this long counts as failed (stalled connection). */
export const FRAME_TIMEOUT_MS = 30_000;

export interface PeekFrames {
  source: MediaSource;
  /** Phone time the shown frame arrived (null before the first). */
  loadedAt: number | null;
  /** The latest request failed (the last good frame, if any, stays on screen). */
  failed: boolean;
  /** Why the latest request failed (null while it hasn't) — 409 locked, 429 busy, 5xx capture, stalled → timeout. */
  failure: PeekFailure | null;
  live: boolean;
  setLive: (on: boolean) => void;
  /** A Refresh the owner asked for is in flight. */
  refreshing: boolean;
  refresh: () => void;
  /** Pixel size of the latest frame (for fitting/zooming). */
  imageSize: Size | null;
  onLoad: (e: ImageLoadEventData) => void;
  onError: (e?: ImageErrorEventData) => void;
}

export function usePeekFrames(active: boolean): PeekFrames {
  const api = useApi();
  const [stamp, setStamp] = useState(() => Date.now());
  /** The request for `stamp` has finished (loaded or failed). */
  const [settled, setSettled] = useState(false);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [failure, setFailure] = useState<PeekFailure | null>(null);
  const [live, setLiveState] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [imageSize, setImageSize] = useState<Size | null>(null);
  const failures = useRef(0);
  const settledAt = useRef(0);
  /** URI of the last frame that loaded — if a new request maps to the same URI (mock mode ignores `t`), no load event comes. */
  const loadedUri = useRef<string | null>(null);

  const source = useMemo(() => api.media('/api/pc/screen', { maxWidth: PEEK_MAX_WIDTH, quality: PEEK_QUALITY, t: stamp }), [api, stamp]);

  const request = useCallback(() => {
    // Strictly increasing, so two requests in the same millisecond still differ.
    setStamp((s) => Math.max(Date.now(), s + 1));
    setSettled(false);
  }, []);

  /** `uri`: the source that settled (the one on screen when its load event came). */
  const succeed = useCallback((uri: string, size?: Size) => {
    failures.current = 0;
    settledAt.current = Date.now();
    loadedUri.current = uri;
    setLoadedAt(settledAt.current);
    setFailed(false);
    setFailure(null);
    setSettled(true);
    setRefreshing(false);
    if (size && size.w > 0 && size.h > 0) setImageSize((prev) => (prev && prev.w === size.w && prev.h === size.h ? prev : size));
  }, []);

  const fail = useCallback((reason: PeekFailure) => {
    failures.current += 1;
    settledAt.current = Date.now();
    setFailed(true);
    setFailure(reason);
    setSettled(true);
    setRefreshing(false);
  }, []);

  const onLoad = useCallback(
    (e: ImageLoadEventData) => succeed(source.uri, e?.source ? { w: e.source.width, h: e.source.height } : undefined),
    [succeed, source.uri],
  );
  const onError = useCallback((e?: ImageErrorEventData) => fail(frameFailure(e?.error)), [fail]);

  // Same URI as the frame already on screen → expo-image won't fire again; the frame is as fresh as it gets.
  useEffect(() => {
    if (!settled && loadedUri.current === source.uri) succeed(source.uri);
  }, [settled, source.uri, succeed]);

  // The loop: next frame `peekMs` after the last one settled (backing off on failures), only while on screen and live.
  useEffect(() => {
    if (!active) return;
    if (!settled) {
      const id = setTimeout(() => fail('timeout'), FRAME_TIMEOUT_MS);
      return () => clearTimeout(id);
    }
    if (!live) return;
    const delay = failed ? retryDelay(failures.current, POLL.peekMs) : POLL.peekMs;
    // Measured from when the last frame settled: coming back to a stale screen asks for a frame right away.
    const id = setTimeout(request, Math.max(0, settledAt.current + delay - Date.now()));
    return () => clearTimeout(id);
  }, [active, live, settled, failed, stamp, request, fail]);

  const refresh = useCallback(() => {
    haptic('light');
    failures.current = 0;
    setRefreshing(true);
    request();
  }, [request]);

  const setLive = useCallback((on: boolean) => {
    haptic('selection');
    if (on) failures.current = 0;
    setLiveState(on);
  }, []);

  return { source, loadedAt, failed, failure, live, setLive, refreshing, refresh, imageSize, onLoad, onError };
}
