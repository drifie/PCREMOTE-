/**
 * Turns a quick action's raw stdout/stderr bytes into text.
 *
 * Programs that write UTF-8 (Node, Python with UTF-8 mode, PowerShell 7 …) are decoded as UTF-8.
 * Classic Windows console programs (ipconfig, dir, robocopy, .bat files through cmd.exe) write in the
 * OEM code page instead, so bytes that are not valid UTF-8 are decoded with that code page — never
 * replaced by U+FFFD.
 */

/** OEM code page of this laptop (HKLM\…\Nls\CodePage\OEMCP = 437, checked 2026-12-18). */
export const DEFAULT_OEM_CODE_PAGE = 437;

/** Bytes 0x80–0xFF of the single-byte OEM pages WHATWG TextDecoder does not know. */
const HIGH_HALF: Record<number, string> = {
  437:
    'ÇüéâäàåçêëèïîìÄÅ' +
    'ÉæÆôöòûùÿÖÜ¢£¥₧ƒ' +
    'áíóúñÑªº¿⌐¬½¼¡«»' +
    '░▒▓│┤╡╢╖╕╣║╗╝╜╛┐' +
    '└┴┬├─┼╞╟╚╔╩╦╠═╬╧' +
    '╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀' +
    'αßΓπΣσµτΦΘΩδ∞φε∩' +
    '≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ',
  850:
    'ÇüéâäàåçêëèïîìÄÅ' +
    'ÉæÆôöòûùÿÖÜø£Ø×ƒ' +
    'áíóúñÑªº¿®¬½¼¡«»' +
    '░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐' +
    '└┴┬├─┼ãÃ╚╔╩╦╠═╬¤' +
    'ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀' +
    'ÓßÔÒõÕµþÞÚÛÙýÝ¯´' +
    '­±‗¾¶§÷¸°¨·¹³²■ ',
};

/** Other OEM pages that have a WHATWG TextDecoder label. */
const DECODER_LABEL: Record<number, string> = {
  866: 'ibm866',
  874: 'windows-874',
  932: 'shift_jis',
  936: 'gbk',
  949: 'euc-kr',
  950: 'big5',
};

const utf8Strict = new TextDecoder('utf-8', { fatal: true });

/**
 * Drops an incomplete UTF-8 sequence at the very end (left behind when the output was cut at the cap).
 * Complete or non-UTF-8 endings are returned unchanged.
 */
export function trimIncompleteUtf8(buf: Uint8Array): Uint8Array {
  const end = buf.length;
  for (let i = end - 1; i >= Math.max(0, end - 4); i--) {
    const b = buf[i]!;
    if ((b & 0xc0) === 0x80) continue; // continuation byte — keep looking for the lead byte
    const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
    return end - i < need ? buf.subarray(0, i) : buf;
  }
  return buf;
}

/** Decodes with a Windows OEM code page; unknown pages fall back to latin1 so no byte is lost. */
export function decodeOem(buf: Uint8Array, codePage: number): string {
  const high = HIGH_HALF[codePage];
  if (high) {
    let out = '';
    for (const b of buf) out += b < 0x80 ? String.fromCharCode(b) : high[b - 0x80];
    return out;
  }
  const label = DECODER_LABEL[codePage];
  if (label) {
    try {
      return new TextDecoder(label).decode(buf);
    } catch {
      // Label not supported by this Node build (small-icu) — fall through.
    }
  }
  return Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength).toString('latin1');
}

/**
 * UTF-8 when the bytes are valid UTF-8, else the OEM code page.
 * `truncated`: the stream was cut at the output cap, so a split last character is dropped first.
 */
export function decodeOutput(buf: Uint8Array, opts: { truncated?: boolean; oemCodePage?: number } = {}): string {
  try {
    return utf8Strict.decode(opts.truncated ? trimIncompleteUtf8(buf) : buf);
  } catch {
    return decodeOem(buf, opts.oemCodePage ?? DEFAULT_OEM_CODE_PAGE);
  }
}
