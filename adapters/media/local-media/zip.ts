/**
 * Just enough of ZIP to read named files out of an office document, written so a bomb
 * has nowhere to go. An entry's declared size is never believed: inflation stops at a
 * hard limit whatever the headers say, every read draws on one budget for the whole
 * file, and nothing is ever extracted to disk or opened recursively.
 */
import { promisify } from "node:util";
import { inflateRaw } from "node:zlib";
import { PortError } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";

const endOfDirectorySignature = 0x06054b50;
const directoryEntrySignature = 0x02014b50;
const localHeaderSignature = 0x04034b50;
const endOfDirectoryBytes = 22;
const maxCommentBytes = 65_535;
const maxEntries = 20_000;
const zip64Marker = 0xffffffff;

export interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly encrypted: boolean;
  readonly compressedSize: number;
  readonly declaredSize: number;
  readonly localHeaderAt: number;
}

function unreadable(detail: string) {
  return new PortError(mediaFailureCodes.unreadable, detail);
}

function view(bytes: Uint8Array) {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function findEndOfDirectory(buffer: Buffer) {
  const lowest = Math.max(
    0,
    buffer.length - endOfDirectoryBytes - maxCommentBytes
  );
  for (let at = buffer.length - endOfDirectoryBytes; at >= lowest; at -= 1) {
    if (buffer.readUInt32LE(at) === endOfDirectorySignature) return at;
  }
  throw unreadable("This is not a readable ZIP file.");
}

/** The file's table of contents. Nothing in it is decompressed or believed yet. */
export function readZipDirectory(bytes: Uint8Array): readonly ZipEntry[] {
  const buffer = view(bytes);
  if (buffer.length < endOfDirectoryBytes) {
    throw unreadable("This is not a readable ZIP file.");
  }
  const footer = findEndOfDirectory(buffer);
  const count = buffer.readUInt16LE(footer + 10);
  const size = buffer.readUInt32LE(footer + 12);
  const start = buffer.readUInt32LE(footer + 16);
  if (start === zip64Marker || size === zip64Marker || count === 0xffff) {
    throw new PortError(
      mediaFailureCodes.unsupported,
      "This ZIP file uses a form no office document needs."
    );
  }
  if (start + size > footer) {
    throw unreadable("This ZIP file's table of contents is damaged.");
  }
  const entries: ZipEntry[] = [];
  let at = start;
  while (at + 46 <= start + size) {
    if (buffer.readUInt32LE(at) !== directoryEntrySignature) {
      throw unreadable("This ZIP file's table of contents is damaged.");
    }
    if (entries.length >= maxEntries) {
      throw new PortError(
        mediaFailureCodes.tooLarge,
        "This ZIP file has more entries than any document needs."
      );
    }
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const nameEnd = at + 46 + nameLength;
    if (nameEnd > buffer.length) {
      throw unreadable("This ZIP file's table of contents is damaged.");
    }
    entries.push({
      name: buffer.toString("utf8", at + 46, nameEnd),
      encrypted: (buffer.readUInt16LE(at + 8) & 1) === 1,
      method: buffer.readUInt16LE(at + 10),
      compressedSize: buffer.readUInt32LE(at + 20),
      declaredSize: buffer.readUInt32LE(at + 24),
      localHeaderAt: buffer.readUInt32LE(at + 42),
    });
    at = nameEnd + extraLength + commentLength;
  }
  return entries;
}

/** What is left to inflate for this one file, across every entry read from it. */
export class InflationBudget {
  #remaining: number;

  constructor(maxBytes: number) {
    this.#remaining = maxBytes;
  }

  get remaining() {
    return this.#remaining;
  }

  spend(bytes: number) {
    this.#remaining -= bytes;
  }
}

function tooLarge(cause?: unknown) {
  return new PortError(
    mediaFailureCodes.tooLarge,
    "This file expands to more than can be read here.",
    { cause }
  );
}

/** An entry's name inside a zipped iWork package, without the package's own folder. */
function inner(name: string) {
  const parts = name.split("/");
  return parts.length > 1 && /\.(?:key|pages|numbers)$/iu.test(parts[0] ?? "")
    ? parts.slice(1).join("/")
    : name;
}

/**
 * A Keynote, Pages or Numbers file (decision MOF5): its own index part, and the PDF of every page
 * that iWork '09, and a newer file saved with a preview, keeps at `QuickLook/Preview.pdf`. A file
 * sent as a zipped package has one folder in front of both. Undefined for any other zip; `preview`
 * is undefined for a file with no PDF inside, which keeps only pictures of its first page.
 */
export function iworkPackage(entries: readonly ZipEntry[]) {
  const marked = entries.some((entry) =>
    /^(?:index\.(?:apxl|xml)(?:\.gz)?|Index\.zip|Index\/Document\.iwa)$/u.test(
      inner(entry.name)
    )
  );
  if (!marked) return undefined;
  return {
    preview: entries.find(
      (entry) => inner(entry.name) === "QuickLook/Preview.pdf"
    ),
  };
}

export async function readZipEntry(
  bytes: Uint8Array,
  entry: ZipEntry,
  budget: InflationBudget
): Promise<Buffer> {
  if (entry.encrypted) {
    throw new PortError(
      mediaFailureCodes.encrypted,
      "This ZIP file is protected by a password."
    );
  }
  // A cheap no before any work. A lie the other way is stopped by the limit below.
  if (entry.declaredSize > budget.remaining) throw tooLarge();
  const buffer = view(bytes);
  const at = entry.localHeaderAt;
  if (
    at + 30 > buffer.length ||
    buffer.readUInt32LE(at) !== localHeaderSignature
  ) {
    throw unreadable("This ZIP file is damaged.");
  }
  const start =
    at + 30 + buffer.readUInt16LE(at + 26) + buffer.readUInt16LE(at + 28);
  const end = start + entry.compressedSize;
  if (end > buffer.length) throw unreadable("This ZIP file is damaged.");
  const compressed = buffer.subarray(start, end);
  if (entry.method === 0) {
    if (compressed.length > budget.remaining) throw tooLarge();
    budget.spend(compressed.length);
    return compressed;
  }
  if (entry.method !== 8) {
    throw new PortError(
      mediaFailureCodes.unsupported,
      "This ZIP file uses a compression method no office document needs."
    );
  }
  try {
    const inflated = await promisify(inflateRaw)(compressed, {
      maxOutputLength: budget.remaining,
    });
    budget.spend(inflated.length);
    return inflated;
  } catch (cause) {
    if (
      cause instanceof Error &&
      "code" in cause &&
      cause.code === "ERR_BUFFER_TOO_LARGE"
    ) {
      throw tooLarge(cause);
    }
    throw unreadable("This ZIP file is damaged.");
  }
}
