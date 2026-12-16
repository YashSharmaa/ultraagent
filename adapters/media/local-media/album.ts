/**
 * An album as one picture (F91, decision SFC5): each photo fitted into a cell of a grid, in the
 * order they sent them, with its number drawn in its corner in our own words. A call carries a
 * message's newest few files only (decision S4), so six photos sent as six files lost the oldest
 * three; sent as one, every photo reaches the model, as a film's stills do (`video.ts`).
 */
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";
import type { DrawnSheet, DrawSheetRequest } from "@core/ports/media";

async function loadSharp() {
  try {
    return (await import("sharp")).default;
  } catch (cause) {
    throw new PortError(
      mediaFailureCodes.decoderMissing,
      "The image library would not load on this host.",
      { retryable: true, cause }
    );
  }
}

/** Between cells, so two photos never read as one. */
const gap = 8;
/** Tried in order until the sheet fits under its byte limit. */
const qualities = [82, 72, 62, 52] as const;

function stillInTime(deadline: number, ctl: Ctl) {
  if (ctl.signal.aborted || Date.now() > deadline) {
    throw new PortError(
      mediaFailureCodes.timedOut,
      "Drawing the album took too long."
    );
  }
}

/** Close to square, so no photo is drawn smaller than it has to be: 4 is 2 by 2, 6 is 3 by 2. */
export function albumColumns(count: number) {
  return Math.max(1, Math.ceil(Math.sqrt(count)));
}

function labelMarks(labels: readonly string[], columns: number, cell: number) {
  const size = Math.max(20, Math.round(cell / 12));
  return labels
    .map((text, at) => {
      const x = (at % columns) * (cell + gap);
      const y = Math.floor(at / columns) * (cell + gap);
      // Our own label only: a digit or two, never anything from the file.
      const safe = text.replaceAll(/[^0-9A-Za-z ]/gu, "").slice(0, 8);
      const boxWidth = Math.round(size * (0.62 * safe.length + 0.9));
      return `<rect x="${String(x + 6)}" y="${String(y + 6)}" width="${String(boxWidth)}" height="${String(Math.round(size * 1.5))}" rx="6" fill="#000000" fill-opacity="0.72"/><text x="${String(x + 6 + Math.round(size * 0.45))}" y="${String(y + 6 + Math.round(size * 1.1))}" font-family="Helvetica, Arial, sans-serif" font-size="${String(size)}" font-weight="700" fill="#ffffff">${safe}</text>`;
    })
    .join("");
}

export async function drawAlbumSheet(
  request: DrawSheetRequest,
  ctl: Ctl
): Promise<DrawnSheet> {
  const { pictures, labels } = request;
  if (pictures.length === 0 || labels.length !== pictures.length) {
    throw new PortError(
      mediaFailureCodes.unreadable,
      "An album needs a label for each of its pictures."
    );
  }
  const deadline = Date.now() + request.maxMs;
  const sharp = await loadSharp();
  const columns = albumColumns(pictures.length);
  const rows = Math.ceil(pictures.length / columns);
  // Every cell the same square, as large as the longer side allows.
  const cell = Math.floor(
    (request.maxSidePx - (Math.max(columns, rows) - 1) * gap) /
      Math.max(columns, rows)
  );
  const width = columns * cell + (columns - 1) * gap;
  const height = rows * cell + (rows - 1) * gap;
  const background = { r: 24, g: 24, b: 24 };
  const cells: Buffer[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One photo at a time holds one decoded photo in memory. */
  for (const picture of pictures) {
    stillInTime(deadline, ctl);
    cells.push(
      await sharp(Buffer.from(picture.bytes))
        .resize({ width: cell, height: cell, fit: "contain", background })
        .jpeg({ quality: 90 })
        .toBuffer()
        .catch((cause: unknown) => {
          throw new PortError(
            mediaFailureCodes.unreadable,
            "A photo in this album could not be drawn.",
            { cause }
          );
        })
    );
  }
  const overlay = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${String(height)}">${labelMarks(labels, columns, cell)}</svg>`
  );
  const composed = await sharp({
    create: { width, height, channels: 3, background },
  })
    .composite([
      ...cells.map((input, at) => ({
        input,
        left: (at % columns) * (cell + gap),
        top: Math.floor(at / columns) * (cell + gap),
      })),
      { input: overlay, left: 0, top: 0 },
    ])
    .png()
    .toBuffer();
  for (const quality of qualities) {
    stillInTime(deadline, ctl);
    const drawn = await sharp(composed).jpeg({ quality }).toBuffer();
    if (drawn.byteLength <= request.maxBytes) {
      return {
        bytes: new Uint8Array(drawn),
        mediaType: "image/jpeg",
        width,
        height,
        columns,
      };
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new PortError(
    mediaFailureCodes.tooLarge,
    "The album would not fit in one picture."
  );
}
