/** What a file is, from its extension: picks the row's icon tile and whether it gets a thumbnail. */
import type { IconName } from '@/core/ui';
import { THUMB_MAX_BYTES } from './keys';
import type { FileEntry, KnownFolderId } from './types';

export type FileKind = 'folder' | 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'code' | 'script' | 'archive' | 'document' | 'other';

const KINDS: Record<string, FileKind> = {};
function add(kind: FileKind, exts: string) {
  for (const e of exts.split(' ')) KINDS[e] = kind;
}
add('image', 'jpg jpeg png gif webp heic heif bmp avif tif tiff');
add('video', 'mp4 mov m4v mkv avi webm wmv flv mpg mpeg 3gp ts');
add('audio', 'mp3 m4a aac wav flac ogg opus wma aiff');
add('pdf', 'pdf');
add('text', 'txt md log csv rtf ini cfg conf');
add('code', 'ts tsx js jsx mjs cjs json py rb go rs java kt c cc cpp h hpp cs php swift html htm css scss xml yaml yml toml sql lua vue svelte');
add('script', 'ps1 bat cmd sh exe msi');
add('archive', 'zip rar 7z tar gz tgz bz2 xz iso');
add('document', 'doc docx xls xlsx ppt pptx odt ods odp pages numbers key epub');

/** Image formats expo-image can draw (iOS decodes HEIC natively). */
const THUMBABLE = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp', 'avif']);

export function kindOf(entry: Pick<FileEntry, 'type' | 'ext'>): FileKind {
  if (entry.type === 'dir') return 'folder';
  return KINDS[entry.ext] ?? 'other';
}

const ICONS: Record<FileKind, IconName> = {
  folder: 'folder',
  image: 'photo',
  video: 'film',
  audio: 'music.note',
  pdf: 'doc',
  text: 'doc.text',
  code: 'chevron.left.forwardslash.chevron.right',
  script: 'terminal',
  archive: 'doc.zipper',
  document: 'doc.richtext',
  other: 'doc',
};

export function iconFor(entry: Pick<FileEntry, 'type' | 'ext'>): IconName {
  return ICONS[kindOf(entry)];
}

/** Small images get a real thumbnail (the row loads the file itself — the server has no file thumbnails). */
export function hasThumbnail(entry: Pick<FileEntry, 'type' | 'ext' | 'size'>): boolean {
  return entry.type === 'file' && THUMBABLE.has(entry.ext) && entry.size !== null && entry.size > 0 && entry.size <= THUMB_MAX_BYTES;
}

const SHORTCUT_ICONS: Record<KnownFolderId, IconName> = {
  desktop: 'desktopcomputer',
  documents: 'doc.text',
  downloads: 'arrow.down.circle',
  pictures: 'photo',
  videos: 'film',
};

export function shortcutIcon(id: KnownFolderId): IconName {
  return SHORTCUT_ICONS[id] ?? 'folder';
}

/** The file screen shows a picture preview for images up to this size (it loads the whole file). */
export const PREVIEW_IMAGE_MAX_BYTES = 40_000_000;

/** Images the file screen previews inline. */
export function canPreviewImage(entry: Pick<FileEntry, 'type' | 'ext' | 'size'>): boolean {
  return entry.type === 'file' && THUMBABLE.has(entry.ext) && entry.size !== null && entry.size > 0 && entry.size <= PREVIEW_IMAGE_MAX_BYTES;
}

/** Containers iPhone plays natively (streamed from the PC with Range requests). */
const PLAYABLE = new Set(['mp4', 'mov', 'm4v']);

export function canPlayVideo(entry: Pick<FileEntry, 'type' | 'ext' | 'size'>): boolean {
  return entry.type === 'file' && PLAYABLE.has(entry.ext) && entry.size !== null && entry.size > 0;
}
