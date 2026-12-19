/**
 * Choosing what to upload: the Photos library (several photos / videos, originals) or the Files app (any documents).
 * Both resolve null when the user cancels.
 */
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import type { PickedFile } from './run';

const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'video/quicktime': 'mov',
  'video/mp4': 'mp4',
};

/** "IMG_20261218_141503_2.jpg" — for library items the system gave no name (limited access). */
export function fallbackName(mime: string | undefined, kind: 'image' | 'video', index: number, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const ext = (mime && MIME_EXT[mime.toLowerCase()]) || (kind === 'video' ? 'mov' : 'jpg');
  return `${kind === 'video' ? 'VID' : 'IMG'}_${stamp}${index ? `_${index + 1}` : ''}.${ext}`;
}

function mimeFromName(name: string, kind: 'image' | 'video' | 'file'): string {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  const found = Object.entries(MIME_EXT).find(([, e]) => e === ext || (ext === 'jpeg' && e === 'jpg'));
  if (found) return found[0];
  return kind === 'image' ? 'image/jpeg' : kind === 'video' ? 'video/quicktime' : 'application/octet-stream';
}

/** Photos and videos from the library, as the originals (no re-encoding: HEIC stays HEIC, 4K video stays 4K). */
export async function pickPhotos(): Promise<PickedFile[] | null> {
  const res = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images', 'videos'],
    allowsMultipleSelection: true,
    orderedSelection: true,
    preferredAssetRepresentationMode: 'current' as ImagePicker.UIImagePickerPreferredAssetRepresentationMode,
  });
  if (res.canceled || !res.assets?.length) return null;
  const now = new Date();
  return res.assets.map((a, i) => {
    const kind = a.type === 'video' || a.type === 'pairedVideo' ? 'video' : 'image';
    const name = a.fileName?.trim() || fallbackName(a.mimeType, kind, i, now);
    return { uri: a.uri, name, type: a.mimeType || mimeFromName(name, kind), size: a.fileSize ?? null, media: kind };
  });
}

/** Any files from the Files app (iCloud Drive, On My iPhone, other providers). Copied to the cache so they can be read. */
export async function pickFiles(): Promise<PickedFile[] | null> {
  const res = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true, type: '*/*' });
  if (res.canceled || !res.assets?.length) return null;
  return res.assets.map((a) => ({
    uri: a.uri,
    name: a.name,
    type: a.mimeType || mimeFromName(a.name, 'file'),
    size: a.size ?? null,
    media: 'file' as const,
  }));
}
