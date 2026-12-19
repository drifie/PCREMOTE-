/**
 * Choosing photos to show Claude: the system photo picker (PHPicker — no library permission needed), several at
 * once, in the order tapped. Originals are sent (HEIC stays HEIC); the PC converts them for Claude. Null on cancel.
 */
import * as ImagePicker from 'expo-image-picker';

export interface PickedImage {
  uri: string;
  name: string;
  /** MIME type. */
  type: string;
}

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
};

/** MIME type from a file name (the picker leaves mimeType out on some platforms). */
export function mimeFromName(name: string): string {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  if (ext === 'jpeg') return 'image/jpeg';
  const found = Object.entries(EXT).find(([, e]) => e === ext);
  return found ? found[0] : 'image/jpeg';
}

/** "IMG_3.jpg" for photos the system gave no name (limited library access). */
function fallbackName(mime: string | undefined, index: number): string {
  return `IMG_${index + 1}.${(mime && EXT[mime.toLowerCase()]) || 'jpg'}`;
}

export async function pickImages(limit: number): Promise<PickedImage[] | null> {
  if (limit <= 0) return null;
  const res = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: true,
    selectionLimit: limit,
    orderedSelection: true,
    preferredAssetRepresentationMode: 'current' as ImagePicker.UIImagePickerPreferredAssetRepresentationMode,
  });
  if (res.canceled || !res.assets?.length) return null;
  return res.assets
    .filter((a) => a.type === undefined || a.type === null || a.type === 'image' || a.type === 'livePhoto')
    .slice(0, limit)
    .map((a, i) => {
      const name = a.fileName?.trim() || fallbackName(a.mimeType, i);
      return { uri: a.uri, name, type: a.mimeType || mimeFromName(name) };
    });
}
