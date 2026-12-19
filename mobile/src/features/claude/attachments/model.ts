/**
 * Pure logic of photo attachments: the per-photo upload state, what may be sent, the server's "[Image]" stand-in
 * text for photo-only messages, and accessibility wording. No React — unit-tested.
 */

/** Server limit (attachments/attachment-store.ts MAX_ATTACHMENTS_PER_MESSAGE). */
export const MAX_ATTACHMENTS = 10;

/**
 * Server limit (attachment-store.ts MAX_ATTACHMENT_BYTES_PER_MESSAGE): the stored JPEGs of one message together.
 * Past it the send / start fails with 400 attachments_too_large, so the strip says so before you try.
 */
export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

/** Concurrent uploads (the PC converts 2 at a time: attachment-store.ts MAX_CONCURRENT_CONVERTS). */
export const MAX_PARALLEL_UPLOADS = 2;

/** 201 body of POST /api/claude/attachments (server: AttachmentInfo). */
export interface AttachmentInfo {
  id: string;
  bytes: number;
  width?: number;
  height?: number;
  device: 'gpu' | 'cpu';
  /** ISO-8601 UTC — the PC deletes it after this. */
  expiresAt: string;
}

export type AttachmentState = 'uploading' | 'ready' | 'failed';

/** One photo picked on the phone, from pick to uploaded id. */
export interface Attachment {
  /** Local key (stable while the photo is in the strip). */
  key: string;
  /** Local file URI (thumbnail + upload source). */
  uri: string;
  name: string;
  /** MIME type. */
  type: string;
  state: AttachmentState;
  /** 0..1 while uploading. */
  progress: number;
  /** The PC's attachment id once uploaded. */
  id?: string;
  /** Size of the PC's stored JPEG (AttachmentInfo.bytes) once uploaded. */
  bytes?: number;
  /** Why the upload failed (shown under the strip and read by VoiceOver). */
  error?: string;
  /**
   * The PC refused this file itself (over 40 MB, not an image, unreadable, too large even compressed): uploading it
   * again fails the same way, so there is no retry — it has to be removed.
   */
  permanent?: boolean;
}

/**
 * Upload answers that no retry can change (server: attachments routes / attachment-store / image-convert):
 * 413 payload_too_large / image_too_large, 415 unsupported_media_type, 422 invalid_image.
 */
export function isPermanentUploadStatus(status: number): boolean {
  return status === 413 || status === 415 || status === 422;
}

export interface AttachmentsSummary {
  count: number;
  uploading: number;
  failed: number;
  /** Of `failed`: the ones the PC refused for good (no retry — remove them). */
  refused: number;
  /** Stored bytes of the uploaded photos together. */
  bytes: number;
  /** Over the PC's per-message limit: the message can't go until a photo is removed. */
  tooLarge: boolean;
  /** Everything uploaded (or nothing attached) and within the size limit: the message may go. */
  ready: boolean;
}

export function summarize(list: readonly Attachment[]): AttachmentsSummary {
  let uploading = 0;
  let failed = 0;
  let refused = 0;
  let bytes = 0;
  for (const a of list) {
    if (a.state === 'uploading') uploading++;
    else if (a.state === 'failed') {
      failed++;
      if (a.permanent) refused++;
    } else bytes += a.bytes ?? 0;
  }
  const tooLarge = bytes > MAX_ATTACHMENT_BYTES;
  return { count: list.length, uploading, failed, refused, bytes, tooLarge, ready: uploading === 0 && failed === 0 && !tooLarge };
}

/** The ids to send (uploaded photos, in the order they were picked). */
export function readyIds(list: readonly Attachment[]): string[] {
  return list.filter((a) => a.state === 'ready' && a.id).map((a) => a.id!);
}

/** How many more photos fit in one message. */
export function room(list: readonly Attachment[]): number {
  return Math.max(0, MAX_ATTACHMENTS - list.length);
}

/** The text the PC gives a photo-only message: "[Image]" or "[3 images]" (sessions/normalize.ts). */
export function photoText(n: number): string {
  return n === 1 ? '[Image]' : `[${n} images]`;
}

/** "[Image]" → 1, "[3 images]" → 3, anything else → null. */
export function photoCount(text: string): number | null {
  const t = text.trim();
  if (t === '[Image]') return 1;
  const m = /^\[(\d+) images\]$/.exec(t);
  return m ? Number(m[1]) : null;
}

/** "Photo" / "3 photos". */
export function photosLabel(n: number): string {
  return n === 1 ? 'Photo' : `${n} photos`;
}

/** The status line is a problem to fix (red), not progress. */
export function stripProblem(s: AttachmentsSummary): boolean {
  return s.tooLarge || s.failed > 0;
}

/** VoiceOver label of one thumbnail: "Photo 2 of 3, uploading 40%", "Photo 1 of 1, can’t be sent: <the PC's reason>". */
export function attachmentLabel(a: Pick<Attachment, 'state' | 'progress' | 'error' | 'permanent'>, index: number, total: number): string {
  const base = `Photo ${index + 1} of ${total}`;
  if (a.state === 'uploading') return `${base}, uploading ${Math.round(a.progress * 100)}%`;
  if (a.state === 'failed') {
    const what = a.permanent ? 'can’t be sent' : 'didn’t upload';
    return a.error ? `${base}, ${what}: ${a.error}` : `${base}, ${what}`;
  }
  return base;
}

/**
 * A one-line status under the strip, or null when all is well: "Uploading 2 photos…", "1 photo didn’t upload · tap
 * to try again", "Can’t send this photo · remove it" (the PC refused it for good — retrying can't help).
 */
export function stripStatus(s: AttachmentsSummary): string | null {
  if (s.tooLarge) return 'Too large together · remove a photo';
  if (s.refused > 0) return s.refused === 1 ? 'Can’t send this photo · remove it' : `Can’t send ${s.refused} photos · remove them`;
  if (s.failed > 0) return `${s.failed === 1 ? '1 photo' : `${s.failed} photos`} didn’t upload · tap to try again`;
  if (s.uploading > 0) return `Uploading ${s.uploading === 1 ? '1 photo' : `${s.uploading} photos`}…`;
  return null;
}

/**
 * Why, under the status line: the PC's reason for the failure the status talks about (a refused photo first, else
 * the first failed one), or null when the status isn't about a failure.
 */
export function stripReason(list: readonly Attachment[]): string | null {
  const s = summarize(list);
  if (s.tooLarge || s.failed === 0) return null;
  const a = list.find((x) => x.state === 'failed' && (s.refused === 0 || x.permanent));
  return a?.error ?? null;
}
