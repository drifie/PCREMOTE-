import { copyFile, writeFile } from 'node:fs/promises';
import type { ConvertOptions, ConvertResult, ImageConverter } from './image-convert.ts';
import type { ImageKind } from './sniff.ts';

/** Test-only helpers for attachments: fake images, a fake converter and multipart bodies. */

export const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function fakePng(extra = 64): Buffer {
  return Buffer.concat([PNG_MAGIC, Buffer.alloc(extra, 1)]);
}

/** Minimal HEIC header: an ftyp box with major brand "heic". */
export function fakeHeic(): Buffer {
  const ftyp = Buffer.alloc(24);
  ftyp.writeUInt32BE(24, 0);
  ftyp.write('ftypheic', 4, 'latin1');
  ftyp.write('mif1heic', 16, 'latin1');
  return Buffer.concat([ftyp, Buffer.alloc(64, 2)]);
}

/** A JPEG-looking buffer whose SOF0 marker says width × height. */
export function fakeJpeg(width: number, height: number, size = 200): Buffer {
  const head = Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, // APP0 (len 4)
    0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03,
    0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
  ]);
  return Buffer.concat([head, Buffer.alloc(Math.max(0, size - head.length - 2), 0), Buffer.from([0xff, 0xd9])]);
}

export interface FakeConverter extends ImageConverter {
  calls: { input: string; kind: ImageKind; output: string }[];
}

/** Writes a fake JPEG (or runs `impl`) instead of calling ffmpeg. */
export function fakeConverter(
  impl?: (input: string, kind: ImageKind, output: string, opts?: ConvertOptions) => Promise<ConvertResult>,
): FakeConverter {
  const calls: FakeConverter['calls'] = [];
  return {
    calls,
    async toJpeg(input, kind, output, opts) {
      calls.push({ input, kind, output });
      if (impl) return impl(input, kind, output, opts);
      const jpg = fakeJpeg(1600, 1200);
      await writeFile(output, jpg);
      return { bytes: jpg.length, device: kind === 'heic' ? 'gpu' : 'cpu' };
    },
  };
}

/** Converter that copies the input (for tests that want the stored bytes = uploaded bytes). */
export function copyConverter(): FakeConverter {
  return fakeConverter(async (input, _kind, output) => {
    await copyFile(input, output);
    return { bytes: 1, device: 'cpu' };
  });
}

/** A multipart/form-data body for app.inject(). */
export function multipart(parts: { name: string; filename?: string; contentType?: string; data: Buffer | string }[]): {
  payload: Buffer;
  headers: Record<string, string>;
} {
  const boundary = '----pcrtest' + Math.random().toString(16).slice(2);
  const chunks: Buffer[] = [];
  for (const p of parts) {
    let head = `--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"`;
    if (p.filename !== undefined) head += `; filename="${p.filename}"`;
    head += '\r\n';
    if (p.contentType) head += `Content-Type: ${p.contentType}\r\n`;
    chunks.push(Buffer.from(`${head}\r\n`, 'utf8'), Buffer.isBuffer(p.data) ? p.data : Buffer.from(p.data, 'utf8'), Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

// ---- tiled HEIC fixture (iPhone layout: a 'grid' item made of HEVC tiles + a thumbnail item) ----

function box(type: string, ...payload: Buffer[]): Buffer {
  const body = Buffer.concat(payload);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
}

function fullBox(type: string, version: number, flags: number, ...payload: Buffer[]): Buffer {
  const vf = Buffer.alloc(4);
  vf.writeUInt32BE(((version & 0xff) << 24) | (flags & 0xffffff), 0);
  return box(type, vf, ...payload);
}

const u16 = (v: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(v, 0);
  return b;
};
const u32 = (v: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(v, 0);
  return b;
};

/** One coded HEVC picture as stored in an ISO-BMFF file: its hvcC box and the sample bytes. */
export interface HevcPicture {
  hvcC: Buffer;
  data: Buffer;
  width: number;
  height: number;
}

/** Pulls the hvcC box and the (single) sample out of a one-frame HEVC .mp4 written by ffmpeg. */
export function hevcPictureFromMp4(mp4: Buffer, width: number, height: number): HevcPicture {
  const at = mp4.indexOf('hvcC', 0, 'latin1');
  if (at < 4) throw new Error('no hvcC box');
  const hvcC = mp4.subarray(at - 4, at - 4 + mp4.readUInt32BE(at - 4));
  let off = 0;
  while (off + 8 <= mp4.length) {
    let size = mp4.readUInt32BE(off);
    let head = 8;
    if (size === 1) {
      size = Number(mp4.readBigUInt64BE(off + 8));
      head = 16;
    }
    if (mp4.toString('latin1', off + 4, off + 8) === 'mdat') {
      return { hvcC: Buffer.from(hvcC), data: Buffer.from(mp4.subarray(off + head, off + size)), width, height };
    }
    if (size < 8) break;
    off += size;
  }
  throw new Error('no mdat box');
}

interface HeifItem {
  id: number;
  type: string;
  hidden: boolean;
  /** 1-based ipco property indexes; 0x80 marks a property as essential. */
  props: number[];
  data: Buffer;
}

/** A minimal HEIF file: ftyp, meta (hdlr, pitm, iinf, iloc, iref, iprp) and one mdat. */
function heifFile(primary: number, items: HeifItem[], properties: Buffer[], refs: Buffer[]): Buffer {
  const ftyp = box('ftyp', Buffer.from('heic', 'latin1'), u32(0), Buffer.from('mif1heic', 'latin1'));
  const infe = (it: HeifItem) => fullBox('infe', 2, it.hidden ? 1 : 0, u16(it.id), u16(0), Buffer.from(it.type, 'latin1'), Buffer.from([0]));
  const assoc = (it: HeifItem) => Buffer.concat([u16(it.id), Buffer.from([it.props.length]), Buffer.from(it.props)]);
  const iprp = box('iprp', box('ipco', ...properties), fullBox('ipma', 0, 0, u32(items.length), ...items.map(assoc)));
  // Items with the very same data buffer share one extent (every tile of the fixture is one picture).
  const blobs = [...new Set(items.map((it) => it.data))];
  const build = (mdatStart: number) => {
    const offsets = new Map<Buffer, number>();
    let off = mdatStart;
    for (const b of blobs) {
      offsets.set(b, off);
      off += b.length;
    }
    const ext = (it: HeifItem) => Buffer.concat([u16(it.id), u16(0), u16(1), u32(offsets.get(it.data) ?? 0), u32(it.data.length)]);
    const hdlr = fullBox('hdlr', 0, 0, u32(0), Buffer.from('pict', 'latin1'), Buffer.alloc(12), Buffer.from([0]));
    return fullBox(
      'meta',
      0,
      0,
      hdlr,
      fullBox('pitm', 0, 0, u16(primary)),
      fullBox('iinf', 0, 0, u16(items.length), ...items.map(infe)),
      fullBox('iloc', 0, 0, Buffer.from([0x44, 0x00]), u16(items.length), ...items.map(ext)),
      ...(refs.length ? [fullBox('iref', 0, 0, ...refs)] : []),
      iprp,
    );
  };
  const meta = build(ftyp.length + build(0).length + 8);
  return Buffer.concat([ftyp, meta, box('mdat', ...blobs)]);
}

const ispe = (w: number, h: number) => fullBox('ispe', 0, 0, u32(w), u32(h));
const ref = (type: string, from: number, to: number[]) => box(type, u16(from), u16(to.length), ...to.map(u16));

/**
 * A HEIC still the way an iPhone writes it: the primary item is a `cols × rows` grid of HEVC
 * tiles (every tile reuses the same picture here) cropped to `out` (default: all tiles), plus a
 * small thumbnail item that comes first.
 */
export function tiledHeic(tile: HevcPicture, cols: number, rows: number, thumb: HevcPicture, out?: { width: number; height: number }): Buffer {
  const THUMB = 1;
  const GRID = 2;
  const tiles = Array.from({ length: cols * rows }, (_, i) => 3 + i);
  const outW = out?.width ?? tile.width * cols;
  const outH = out?.height ?? tile.height * rows;
  const grid = Buffer.concat([Buffer.from([0, 0, rows - 1, cols - 1]), u16(outW), u16(outH)]);
  // ipco: 1 tile hvcC, 2 tile ispe, 3 grid ispe, 4 thumb hvcC, 5 thumb ispe
  const props = [tile.hvcC, ispe(tile.width, tile.height), ispe(outW, outH), thumb.hvcC, ispe(thumb.width, thumb.height)];
  const items: HeifItem[] = [
    { id: THUMB, type: 'hvc1', hidden: false, props: [0x80 | 4, 5], data: thumb.data },
    { id: GRID, type: 'grid', hidden: false, props: [3], data: grid },
    ...tiles.map((id) => ({ id, type: 'hvc1', hidden: true, props: [0x80 | 1, 2], data: tile.data })),
  ];
  return heifFile(GRID, items, props, [ref('dimg', GRID, tiles), ref('thmb', THUMB, [GRID])]);
}

/** A HEIC with one (untiled) picture as the primary item, and a thumbnail item that comes first. */
export function singleHeic(main: HevcPicture, thumb: HevcPicture): Buffer {
  const props = [thumb.hvcC, ispe(thumb.width, thumb.height), main.hvcC, ispe(main.width, main.height)];
  const items: HeifItem[] = [
    { id: 1, type: 'hvc1', hidden: false, props: [0x80 | 1, 2], data: thumb.data },
    { id: 2, type: 'hvc1', hidden: false, props: [0x80 | 3, 4], data: main.data },
  ];
  return heifFile(2, items, props, [ref('thmb', 1, [2])]);
}
