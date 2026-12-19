/**
 * Image type detection from the file's first bytes. The phone's file name and MIME type are not
 * trusted: only these formats are passed to ffmpeg, each with its demuxer forced.
 */

export type ImageKind = 'jpeg' | 'png' | 'gif' | 'webp' | 'heic' | 'avif';

/** ISO-BMFF brands of HEIF stills (iPhone photos are "heic"; "mif1" is the generic HEIF brand). */
const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1']);
const AVIF_BRANDS = new Set(['avif', 'avis']);
const GENERIC_BRANDS = new Set(['mif1', 'msf1']);

function ascii(buf: Uint8Array, start: number, end: number): string {
  return Buffer.from(buf.subarray(start, end)).toString('latin1');
}

export function sniffImage(buf: Uint8Array): ImageKind | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 8 && ascii(buf, 0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
  if (buf.length >= 6 && (ascii(buf, 0, 6) === 'GIF87a' || ascii(buf, 0, 6) === 'GIF89a')) return 'gif';
  if (buf.length >= 12 && ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 12) === 'WEBP') return 'webp';
  if (buf.length >= 12 && ascii(buf, 4, 8) === 'ftyp') {
    const brands = [ascii(buf, 8, 12)];
    // Compatible brands follow the minor version (bytes 12..16) up to the end of the ftyp box.
    const boxSize = Math.min(buf.length, Buffer.from(buf.subarray(0, 4)).readUInt32BE(0), 256);
    for (let i = 16; i + 4 <= boxSize; i += 4) brands.push(ascii(buf, i, i + 4));
    if (AVIF_BRANDS.has(brands[0])) return 'avif';
    // mif1/msf1 are generic HEIF brands: the compatible brands tell HEVC (heic) from AV1 (avif).
    if (HEIF_BRANDS.has(brands[0]) && !GENERIC_BRANDS.has(brands[0])) return 'heic';
    if (brands.some((b) => AVIF_BRANDS.has(b))) return 'avif';
    if (brands.some((b) => HEIF_BRANDS.has(b))) return 'heic';
  }
  return null;
}

/** The ffmpeg demuxer for each kind (forced with -f, so ffmpeg never guesses the format). */
export const FFMPEG_DEMUXER: Record<ImageKind, string> = {
  jpeg: 'jpeg_pipe',
  png: 'png_pipe',
  gif: 'gif',
  webp: 'webp_pipe',
  // HEIF/AVIF stills are read by the ISO-BMFF (mov) demuxer.
  heic: 'mov',
  avif: 'mov',
};

/** Width/height of a baseline or progressive JPEG (from its SOF marker), or null. */
export function jpegSize(buf: Uint8Array): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    if (marker === 0xff) {
      i++; // fill byte
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null; // end / start of scan before any SOF
    const len = (buf[i + 2] << 8) | buf[i + 3];
    if (len < 2) return null;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (i + 9 > buf.length) return null;
      const height = (buf[i + 5] << 8) | buf[i + 6];
      const width = (buf[i + 7] << 8) | buf[i + 8];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += 2 + len;
  }
  return null;
}
