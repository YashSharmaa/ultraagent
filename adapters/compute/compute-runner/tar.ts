/**
 * The little of tar the runner needs (POSIX ustar, with PAX records for long names): a writer for
 * the files it puts into a machine host-side, and a reader that re-roots a copy of the workspace
 * so every name in it is relative to `/workspace`, whichever way the engine named its root (Docker
 * writes `./`, others `workspace/`). Streams, so a 2 GiB project is never held whole.
 */

const block = 512;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface TarEntry {
  /** Relative, with `/` between segments. A folder ends in `/` or says so. */
  readonly name: string;
  readonly bytes?: Uint8Array | undefined;
  readonly folder?: boolean | undefined;
  readonly mode?: number | undefined;
  readonly uid: number;
  readonly gid: number;
  /** Epoch ms. */
  readonly mtime: number;
}

function octal(value: number, width: number) {
  return `${value.toString(8).padStart(width - 1, "0")}\0`;
}

function header(
  name: string,
  size: number,
  type: string,
  entry: Pick<TarEntry, "mode" | "uid" | "gid" | "mtime">,
  folder: boolean
) {
  const bytes = new Uint8Array(block);
  const put = (text: string, offset: number, width: number) => {
    const encoded = encoder.encode(text);
    bytes.set(encoded.subarray(0, width), offset);
  };
  put(name, 0, 100);
  put(octal((entry.mode ?? (folder ? 0o755 : 0o644)) & 0o7777, 8), 100, 8);
  put(octal(entry.uid, 8), 108, 8);
  put(octal(entry.gid, 8), 116, 8);
  put(octal(size, 12), 124, 12);
  put(octal(Math.floor(entry.mtime / 1000), 12), 136, 12);
  put("        ", 148, 8);
  put(type, 156, 1);
  put("ustar\0", 257, 6);
  put("00", 263, 2);
  let sum = 0;
  for (const byte of bytes) sum += byte;
  put(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  return bytes;
}

function padding(size: number) {
  const rest = size % block;
  return rest === 0 ? new Uint8Array(0) : new Uint8Array(block - rest);
}

/** A PAX record naming a path too long for the header, as `<length> path=<name>\n`. */
function paxPath(name: string) {
  const record = `path=${name}\n`;
  let length = encoder.encode(record).byteLength + 1;
  while (encoder.encode(`${String(length)} ${record}`).byteLength !== length) {
    length += 1;
  }
  return encoder.encode(`${String(length)} ${record}`);
}

function entryBlocks(entry: TarEntry): Uint8Array[] {
  const folder = entry.folder === true || entry.name.endsWith("/");
  const name = folder ? `${entry.name.replace(/\/+$/u, "")}/` : entry.name;
  const bytes = folder ? new Uint8Array(0) : (entry.bytes ?? new Uint8Array(0));
  const parts: Uint8Array[] = [];
  if (encoder.encode(name).byteLength > 99) {
    const pax = paxPath(name);
    parts.push(
      header("PaxHeader", pax.byteLength, "x", { ...entry, mode: 0o644 }, false)
    );
    parts.push(pax, padding(pax.byteLength));
  }
  parts.push(
    header(
      name.slice(0, 99),
      bytes.byteLength,
      folder ? "5" : "0",
      entry,
      folder
    )
  );
  if (!folder) parts.push(bytes, padding(bytes.byteLength));
  return parts;
}

/** A whole archive, for a few files at a time. */
export function writeTar(entries: readonly TarEntry[]) {
  const parts = entries.flatMap(entryBlocks);
  parts.push(new Uint8Array(block * 2));
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

function field(bytes: Uint8Array, offset: number, width: number) {
  const slice = bytes.subarray(offset, offset + width);
  const end = slice.indexOf(0);
  return decoder.decode(end === -1 ? slice : slice.subarray(0, end));
}

/** The root an engine gave the copy, dropped, so `workspace/a/b` and `./a/b` both read `a/b`. */
function rerooted(name: string) {
  const trimmed = name.replace(/^\.\//u, "");
  const slash = trimmed.indexOf("/");
  if (name.startsWith("./")) return trimmed;
  return slash === -1 ? "" : trimmed.slice(slash + 1);
}

/** A byte source read in exact amounts, across chunk boundaries. */
class Reader {
  readonly #source: AsyncIterator<Uint8Array>;
  #buffer = new Uint8Array(0);
  #done = false;

  constructor(source: AsyncIterable<Uint8Array>) {
    this.#source = source[Symbol.asyncIterator]();
  }

  async take(size: number): Promise<Uint8Array | undefined> {
    /* oxlint-disable eslint/no-await-in-loop -- A stream is read a chunk at a time. */
    while (this.#buffer.byteLength < size && !this.#done) {
      const next = await this.#source.next();
      if (next.done) {
        this.#done = true;
        break;
      }
      const joined = new Uint8Array(
        this.#buffer.byteLength + next.value.byteLength
      );
      joined.set(this.#buffer, 0);
      joined.set(next.value, this.#buffer.byteLength);
      this.#buffer = joined;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    if (this.#buffer.byteLength < size) return undefined;
    const out = this.#buffer.slice(0, size);
    this.#buffer = this.#buffer.slice(size);
    return out;
  }

  /**
   * Reads the source to its end, past an archive's end marker: a copy read from inside a machine
   * says only at its end whether it was whole (HX170), and that has to be heard.
   */
  async drain() {
    /* oxlint-disable eslint/no-await-in-loop -- A stream is read a chunk at a time. */
    while (!this.#done) {
      const next = await this.#source.next();
      if (next.done) this.#done = true;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    this.#buffer = new Uint8Array(0);
  }
}

/**
 * A copy of the workspace with every name made relative to it. The root's own entry goes, and so
 * does any link that points out of it by name, so nothing restored can reach past `/workspace`.
 * Ownership is the machine user's, whatever the copy said.
 */
export async function* rerootTar(
  source: AsyncIterable<Uint8Array>,
  owner: { readonly uid: number; readonly gid: number }
): AsyncGenerator<Uint8Array> {
  const reader = new Reader(source);
  let longName: string | undefined;
  /* oxlint-disable eslint/no-await-in-loop -- An archive is read an entry at a time, in order. */
  for (;;) {
    const head = await reader.take(block);
    if (!head || head.every((byte) => byte === 0)) break;
    const size = Number.parseInt(field(head, 124, 12).trim() || "0", 8);
    const type = field(head, 156, 1) || "0";
    const stored = Math.ceil(size / block) * block;
    const data = (await reader.take(stored)) ?? new Uint8Array(0);
    const body = data.subarray(0, size);
    if (type === "x") {
      const path = /(?:^|\n)\d+ path=([^\n]*)\n/u.exec(
        decoder.decode(body)
      )?.[1];
      longName = path ?? longName;
      continue;
    }
    if (type === "L") {
      longName = decoder.decode(body).replace(/\0.*$/su, "");
      continue;
    }
    if (type === "g") continue;
    const prefix = field(head, 345, 155);
    const plain =
      prefix === "" ? field(head, 0, 100) : `${prefix}/${field(head, 0, 100)}`;
    const name = rerooted(longName ?? plain);
    longName = undefined;
    // The root itself, or a name that climbs out, is not part of the copy.
    if (name === "" || name === "/" || name.split("/").includes("..")) continue;
    // Only plain files and folders: a link, a device or a fifo is left out of a project.
    if (type !== "0" && type !== "5" && type !== "\0") continue;
    const folder = type === "5";
    const mode = Number.parseInt(field(head, 100, 8).trim() || "644", 8);
    const mtime = Number.parseInt(field(head, 136, 12).trim() || "0", 8) * 1000;
    for (const part of entryBlocks({
      name,
      bytes: folder ? undefined : body,
      folder,
      mode: mode & 0o777,
      uid: owner.uid,
      gid: owner.gid,
      mtime,
    })) {
      if (part.byteLength > 0) yield part;
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  // What follows the end marker is read too, so a source that fails at its end fails the copy.
  await reader.drain();
  yield new Uint8Array(block * 2);
}
