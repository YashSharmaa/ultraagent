/**
 * The QR codes the sign-up page shows on a computer (design 1.5, critic D3; decision TV2): the
 * iPhone's `SMSTO:` text and Android's `t.me` link, each with the visit's own tag, drawn on our
 * server by our own encoder (`core/commerce/qr`, which `decode.ts` reads back), never by a third
 * party's service. The page gets one SVG path per code and nothing else to run. Pure.
 */
import { makeQrCode } from "../commerce/qr/encode";

/** A code as the page draws it: `size` modules a side, the dark ones as one SVG path. */
export interface QrPicture {
  readonly size: number;
  readonly path: string;
}

/**
 * The code for this text as one path over its own grid, a rectangle for each run of dark modules
 * in a row, with no quiet zone: the page puts four light modules round it. Undefined past what a
 * code can hold, where the page shows the line to text instead.
 */
export function qrPictureOf(text: string): QrPicture | undefined {
  const code = makeQrCode(text);
  if (code === undefined) return undefined;
  const runs: string[] = [];
  code.modules.forEach((row, y) => {
    let x = 0;
    while (x < code.size) {
      if (row[x] !== true) {
        x += 1;
        continue;
      }
      let end = x + 1;
      while (end < code.size && row[end] === true) end += 1;
      runs.push(
        `M${String(x)} ${String(y)}h${String(end - x)}v1h-${String(end - x)}z`
      );
      x = end;
    }
  });
  return { size: code.size, path: runs.join("") };
}
