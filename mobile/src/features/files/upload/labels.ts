/** Upload wording, as in the design: "Uploading 3 photos · 62%". */

/** What was picked: only photos, only videos, a mix from the library ("items"), or files from the Files app. */
export type UploadNoun = 'photo' | 'video' | 'item' | 'file';

export function countOf(n: number, noun: UploadNoun): string {
  return `${n.toLocaleString('en-US')} ${noun}${n === 1 ? '' : 's'}`;
}

/** Photos-library picks: "photo" when all are images, "video" when all are videos, otherwise "item". */
export function nounFor(media: readonly ('image' | 'video' | 'file')[]): UploadNoun {
  if (!media.length) return 'item';
  if (media.every((m) => m === 'file')) return 'file';
  if (media.every((m) => m === 'image')) return 'photo';
  if (media.every((m) => m === 'video')) return 'video';
  return 'item';
}

export function uploadingTitle(count: number, noun: UploadNoun): string {
  return `Uploading ${countOf(count, noun)}`;
}

export function uploadedTitle(count: number, noun: UploadNoun): string {
  return `Uploaded ${countOf(count, noun)}`;
}

/** 0..1 → "62%" (never "100%" before the last file is really saved). */
export function percent(fraction: number, finished = false): string {
  if (finished) return '100%';
  const p = Math.floor(Math.max(0, Math.min(1, fraction)) * 100);
  return `${Math.min(p, 99)}%`;
}
