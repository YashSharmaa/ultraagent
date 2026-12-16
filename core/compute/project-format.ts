/**
 * A conversation's project when no machine holds it: our own portable format (decision HX24).
 *
 * A POSIX tar of `/workspace`, its first entry our manifest, then every file in the manifest's
 * order, compressed with zstd and sealed with age to the project's own public key. Decrypted and
 * decompressed, any tar reads it. The manifest names the project, its generation and the one it
 * came from, a branch when a write-back lost a race (HX24's compare-and-swap), and every file with
 * its size and SHA-256, so a restore can refuse anything it was not told about.
 *
 * A snapshot can be made by anyone holding the public key, a runner included, so it is read as
 * untrusted: no link, no device, no path outside the project, nothing unlisted, nothing over the
 * caps, and every byte hashed against the manifest before the restore says it is whole.
 *
 * Kernel scratch never enters (HX22, S-LEAK-2): IPython's history, notebook checkpoints, Jupyter's
 * runtime files with their connection keys, and caches the code can rebuild are left out by name.
 *
 * Pure: bytes and plain values only. Hashing is handed in.
 */
import { z } from "zod";

const projectFormat = "oi-project";
const projectFormatVersion = 1;
/** The first entry of every snapshot, so a restore can refuse a project before writing a byte. */
export const manifestPath = ".oi-project/manifest.json";

/**
 * How long a conversation's project is kept after its last use (decisions HX61 and AD10): the
 * reaper ends it then, and the published schedule says the same number.
 */
export const projectKeptDays = 7;
const reservedDirectory = ".oi-project";

const blockBytes = 512;
/** ustar holds 11 octal digits of size: just under 8 GiB, more than any one file may be. */
const maxOctalSize = 8 ** 11 - 1;
const maxPathBytes = 1024;
const maxSegmentBytes = 255;
const maxDepth = 32;
/** A manifest of 50,000 files is about 8 MB of JSON, and none is allowed to be more. */
const maxManifestBytes = 16 * 1024 * 1024;

/** Kernel scratch and caches: never in a snapshot, wherever they sit (S-LEAK-2, SR5). */
const excludedSegments: ReadonlySet<string> = new Set([
  ".ipython",
  ".ipynb_checkpoints",
  ".jupyter",
  "__pycache__",
  ".cache",
]);
/** Jupyter keeps a running kernel's connection files, with their keys, here under a home. */
const excludedPrefixes = [".local/share/jupyter/"] as const;

export type ProjectFormatErrorCode =
  | "project.tar_corrupt"
  | "project.entry_refused"
  | "project.path_refused"
  | "project.manifest_missing"
  | "project.manifest_invalid"
  | "project.wrong_project"
  | "project.wrong_generation"
  | "project.over_cap"
  | "project.hash_mismatch"
  | "project.unlisted_entry"
  | "project.missing_entry"
  | "project.changed_while_copied";

/** Why a project could not be read or written. The code is closed and names no file. */
export class ProjectFormatError extends Error {
  readonly code: ProjectFormatErrorCode;

  constructor(code: ProjectFormatErrorCode) {
    super(`The project could not be read: ${code}.`);
    this.name = "ProjectFormatError";
    this.code = code;
  }
}

/** What a restore and a snapshot may hold, from `decideMachine`'s envelope. */
export interface ProjectCaps {
  readonly maxBytes: number;
  readonly maxFiles: number;
  readonly maxFileBytes: number;
}

const hexDigest = z.string().regex(/^[a-f0-9]{64}$/u);
/** A keyed hash of the conversation, as `subjectHash` makes one. */
export const projectRefSchema = z.string().regex(/^[a-f0-9]{32}$/u);
/** A branch is named by our code, never by a person or the model: a lower-case code. */
const branchNameSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/u);

const projectManifestSchema = z.strictObject({
  format: z.literal(projectFormat),
  version: z.literal(projectFormatVersion),
  project: projectRefSchema,
  generation: z.number().int().nonnegative(),
  /** The generation this was made from, or null for a project's first. */
  parent: z.number().int().nonnegative().nullable(),
  /** Set only on a write-back that lost the race, so it never overwrites in silence. */
  branch: branchNameSchema.nullable(),
  createdAt: z.number().int().nonnegative(),
  files: z.array(
    z.strictObject({
      path: z.string(),
      bytes: z.number().int().nonnegative(),
      sha256: hexDigest,
      executable: z.boolean(),
    })
  ),
  directories: z.array(z.string()),
  totalBytes: z.number().int().nonnegative(),
  /** What the snapshot left out, by kind, so a restore can say so. Counts only. */
  skipped: z.strictObject({
    links: z.number().int().nonnegative(),
    special: z.number().int().nonnegative(),
    excluded: z.number().int().nonnegative(),
  }),
});
export type ProjectManifest = z.infer<typeof projectManifestSchema>;
export type ManifestFile = ProjectManifest["files"][number];

/** A running SHA-256, handed in because core has no hashing of its own. */
export interface Hasher {
  update(bytes: Uint8Array): void;
  /** Lower-case hex. */
  digest(): string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function utf8Length(text: string) {
  return encoder.encode(text).length;
}

/**
 * A path inside the project, relative to `/workspace`, as it may be stored: plain segments joined
 * by `/`, no `.` or `..`, no empty segment, no control character, and short enough for any disk.
 * Undefined for anything else.
 */
export function projectPathOf(path: string) {
  if (path.length === 0 || path.startsWith("/") || path.endsWith("/")) {
    return undefined;
  }
  // No control characters, no backslash, and nothing a terminal or a filesystem reads specially.
  // oxlint-disable-next-line no-control-regex -- Refusing control characters is the point.
  if (/[\u0000-\u001f\u007f\\]/u.test(path)) return undefined;
  if (utf8Length(path) > maxPathBytes) return undefined;
  const segments = path.split("/");
  if (segments.length > maxDepth) return undefined;
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") return undefined;
    if (utf8Length(segment) > maxSegmentBytes) return undefined;
  }
  return path;
}

/** Whether a project path is kernel scratch, a cache, or ours, and so never in a snapshot. */
export function isExcludedPath(path: string) {
  if (path === reservedDirectory || path.startsWith(`${reservedDirectory}/`)) {
    return true;
  }
  if (excludedPrefixes.some((prefix) => `${path}/`.startsWith(prefix))) {
    return true;
  }
  return path.split("/").some((segment) => excludedSegments.has(segment));
}

/** The manifest for files already hashed, in the order the tar will hold them. */
export function buildManifest(input: {
  readonly project: string;
  readonly generation: number;
  readonly parent: number | null;
  readonly branch: string | null;
  readonly createdAt: number;
  readonly files: readonly ManifestFile[];
  readonly directories: readonly string[];
  readonly skipped: ProjectManifest["skipped"];
  readonly caps: ProjectCaps;
}): ProjectManifest {
  const totalBytes = input.files.reduce((sum, file) => sum + file.bytes, 0);
  if (
    input.files.length > input.caps.maxFiles ||
    totalBytes > input.caps.maxBytes ||
    input.files.some((file) => file.bytes > input.caps.maxFileBytes)
  ) {
    throw new ProjectFormatError("project.over_cap");
  }
  for (const path of [
    ...input.files.map((file) => file.path),
    ...input.directories,
  ]) {
    if (projectPathOf(path) === undefined || isExcludedPath(path)) {
      throw new ProjectFormatError("project.path_refused");
    }
  }
  return projectManifestSchema.parse({
    format: projectFormat,
    version: projectFormatVersion,
    project: input.project,
    generation: input.generation,
    parent: input.parent,
    branch: input.branch,
    createdAt: input.createdAt,
    files: input.files,
    directories: input.directories,
    totalBytes,
    skipped: input.skipped,
  });
}

// The tar codec ------------------------------------------------------------------------------

function writeString(
  block: Uint8Array,
  offset: number,
  length: number,
  text: string
) {
  const bytes = encoder.encode(text);
  block.set(bytes.subarray(0, length), offset);
}

function writeOctal(
  block: Uint8Array,
  offset: number,
  length: number,
  value: number
) {
  writeString(
    block,
    offset,
    length - 1,
    value.toString(8).padStart(length - 1, "0")
  );
}

function checksumOf(block: Uint8Array) {
  let sum = 0;
  for (const [index, byte] of block.entries()) {
    sum += index >= 148 && index < 156 ? 0x20 : byte;
  }
  return sum;
}

function headerBlock(input: {
  readonly name: string;
  readonly type: "0" | "5" | "x";
  readonly size: number;
  readonly mode: number;
  readonly mtime: number;
}) {
  const block = new Uint8Array(blockBytes);
  writeString(block, 0, 100, input.name);
  writeOctal(block, 100, 8, input.mode);
  writeOctal(block, 108, 8, 0);
  writeOctal(block, 116, 8, 0);
  writeOctal(block, 124, 12, input.size);
  writeOctal(block, 136, 12, input.mtime);
  block[156] = input.type.charCodeAt(0);
  writeString(block, 257, 6, "ustar\0");
  writeString(block, 263, 2, "00");
  writeString(
    block,
    148,
    8,
    `${checksumOf(block).toString(8).padStart(6, "0")}\0 `
  );
  return block;
}

/** Zero bytes that bring an entry's data up to a whole block. */
export function tarPadding(size: number) {
  const rest = size % blockBytes;
  return new Uint8Array(rest === 0 ? 0 : blockBytes - rest);
}

/** The two empty blocks that end a tar. */
export function tarEnd() {
  return new Uint8Array(blockBytes * 2);
}

function paxRecord(key: string, value: string) {
  const body = ` ${key}=${value}\n`;
  // The length counts its own digits, so find the length that holds itself.
  let length = utf8Length(body) + 1;
  while (String(length).length + utf8Length(body) !== length) length += 1;
  return `${String(length)}${body}`;
}

/**
 * The header blocks for one entry. A path that does not fit ustar's 100 bytes gets a PAX record
 * of its own, as POSIX says, and a short stand-in name any reader ignores.
 */
export function tarEntryHeader(input: {
  readonly path: string;
  readonly type: "file" | "directory";
  readonly size: number;
  readonly executable: boolean;
  /** Seconds since 1970. */
  readonly mtime: number;
}) {
  if (input.size > maxOctalSize)
    throw new ProjectFormatError("project.over_cap");
  const name = input.type === "directory" ? `${input.path}/` : input.path;
  const mtime = Math.min(Math.max(0, Math.floor(input.mtime)), maxOctalSize);
  const mode = input.type === "directory" || input.executable ? 0o755 : 0o644;
  const type = input.type === "directory" ? "5" : "0";
  const header = headerBlock({ name, type, size: input.size, mode, mtime });
  if (utf8Length(name) <= 100) return header;
  const records = encoder.encode(paxRecord("path", name));
  const pax = headerBlock({
    name: "PaxHeader/entry",
    type: "x",
    size: records.length,
    mode: 0o644,
    mtime,
  });
  const out = new Uint8Array(
    pax.length +
      records.length +
      tarPadding(records.length).length +
      header.length
  );
  out.set(pax, 0);
  out.set(records, pax.length);
  out.set(header, out.length - header.length);
  return out;
}

function readOctal(block: Uint8Array, offset: number, length: number) {
  const text = String.fromCharCode(...block.subarray(offset, offset + length))
    .replace(/[\0 ]+$/u, "")
    .replace(/^ +/u, "");
  if (!/^[0-7]{1,12}$/u.test(text)) {
    throw new ProjectFormatError("project.tar_corrupt");
  }
  return Number.parseInt(text, 8);
}

function readName(block: Uint8Array, offset: number, length: number) {
  const field = block.subarray(offset, offset + length);
  const end = field.indexOf(0);
  try {
    return decoder.decode(end === -1 ? field : field.subarray(0, end));
  } catch {
    throw new ProjectFormatError("project.path_refused");
  }
}

/**
 * The path a PAX header sets. Records are `<length> <key>=<value>\n`, the length in bytes. Ours
 * set nothing else; a foreign tar's other records (times, owners, extended attributes) are passed
 * over, since nothing of them is kept.
 */
function parsePax(bytes: Uint8Array, foreign: boolean) {
  let path: string | undefined;
  let at = 0;
  while (at < bytes.length) {
    const space = bytes.indexOf(0x20, at);
    const digits = String.fromCharCode(...bytes.subarray(at, space));
    const length = /^[1-9][0-9]{0,5}$/u.test(digits) ? Number(digits) : 0;
    if (
      space === -1 ||
      length <= space - at + 1 ||
      at + length > bytes.length
    ) {
      throw new ProjectFormatError("project.tar_corrupt");
    }
    const record = bytes.subarray(space + 1, at + length);
    const equals = record.indexOf(0x3d);
    if (record.at(-1) !== 0x0a || equals < 1) {
      throw new ProjectFormatError("project.tar_corrupt");
    }
    // The key is plain ASCII; a value can be anything, such as an extended attribute's bytes.
    const key = String.fromCharCode(...record.subarray(0, equals));
    if (key === "path") {
      try {
        path = decoder.decode(record.subarray(equals + 1, -1));
      } catch {
        throw new ProjectFormatError("project.path_refused");
      }
    } else if (!foreign) {
      // Only a path is ours to set. Anything else in our own format is refused, not guessed at.
      throw new ProjectFormatError("project.entry_refused");
    }
    at += length;
  }
  return path;
}

export type TarEvent =
  | {
      readonly kind: "entry";
      readonly path: string;
      readonly type: "file" | "directory";
      readonly size: number;
      readonly executable: boolean;
      readonly mtime: number;
    }
  | { readonly kind: "data"; readonly bytes: Uint8Array }
  | { readonly kind: "entry_end" }
  /** A foreign tar's entry that is left out: a link, a device or FIFO, or a name no disk should hold. */
  | { readonly kind: "skipped"; readonly why: "link" | "special" | "name" };

type ReaderState =
  | { readonly at: "header" }
  | {
      readonly at: "pax";
      remaining: number;
      readonly padding: number;
      readonly parts: Uint8Array[];
      /** A GNU long name, NUL-terminated, rather than PAX records. */
      readonly gnu: boolean;
    }
  | { readonly at: "skip"; remaining: number }
  | { readonly at: "data"; remaining: number; readonly padding: number }
  | { readonly at: "padding"; remaining: number }
  | { readonly at: "end"; zeroBlocks: number };

/**
 * Reads a tar as it arrives, a chunk at a time, into entries and their bytes. By default it takes
 * only what we write: POSIX ustar, regular files and directories, and PAX records that set a path,
 * and a link, a device, a FIFO, a GNU long name or anything else ends the read.
 *
 * `foreign` reads a tar someone else wrote, such as the runner's copy of a machine's workspace, to
 * be put into our format: GNU headers and long names, and PAX records it does not use, are read
 * past; a link, a device or a name no disk should hold is skipped and said so, never followed.
 */
export class TarReader {
  #state: ReaderState = { at: "header" };
  #pending = new Uint8Array(0);
  #paxPath: string | undefined;
  readonly #foreign: boolean;

  constructor(options: { readonly foreign?: boolean | undefined } = {}) {
    this.#foreign = options.foreign === true;
  }

  write(chunk: Uint8Array): TarEvent[] {
    const events: TarEvent[] = [];
    let input = chunk;
    while (input.length > 0) {
      const state = this.#state;
      if (state.at === "data") {
        const take = Math.min(state.remaining, input.length);
        if (take > 0)
          events.push({ kind: "data", bytes: input.subarray(0, take) });
        state.remaining -= take;
        input = input.subarray(take);
        if (state.remaining === 0) {
          events.push({ kind: "entry_end" });
          this.#state = { at: "padding", remaining: state.padding };
        }
        continue;
      }
      if (state.at === "padding") {
        const take = Math.min(state.remaining, input.length);
        if (input.subarray(0, take).some((byte) => byte !== 0)) {
          throw new ProjectFormatError("project.tar_corrupt");
        }
        state.remaining -= take;
        input = input.subarray(take);
        if (state.remaining === 0) this.#state = { at: "header" };
        continue;
      }
      if (state.at === "skip") {
        const take = Math.min(state.remaining, input.length);
        state.remaining -= take;
        input = input.subarray(take);
        if (state.remaining === 0) this.#state = { at: "header" };
        continue;
      }
      if (state.at === "pax") {
        const take = Math.min(state.remaining, input.length);
        state.parts.push(input.subarray(0, take).slice());
        state.remaining -= take;
        input = input.subarray(take);
        if (state.remaining === 0) {
          const bytes = new Uint8Array(
            state.parts.reduce((sum, part) => sum + part.length, 0)
          );
          let at = 0;
          for (const part of state.parts) {
            bytes.set(part, at);
            at += part.length;
          }
          this.#paxPath = state.gnu
            ? readName(bytes, 0, bytes.length)
            : parsePax(bytes, this.#foreign);
          this.#state = { at: "padding", remaining: state.padding };
        }
        continue;
      }
      // A header or the end: whole blocks only.
      const need = blockBytes - this.#pending.length;
      const taken = input.subarray(0, need);
      // Past the end only zeros may follow, so anything else is refused the moment it arrives.
      if (state.at === "end" && taken.some((byte) => byte !== 0)) {
        throw new ProjectFormatError("project.tar_corrupt");
      }
      const joined = new Uint8Array(this.#pending.length + taken.length);
      joined.set(this.#pending, 0);
      joined.set(taken, this.#pending.length);
      input = input.subarray(taken.length);
      if (joined.length < blockBytes) {
        this.#pending = joined;
        continue;
      }
      this.#pending = new Uint8Array(0);
      events.push(...this.#block(joined));
    }
    return events;
  }

  #block(block: Uint8Array): TarEvent[] {
    const state = this.#state;
    const zero = block.every((byte) => byte === 0);
    if (state.at === "end") {
      if (!zero) throw new ProjectFormatError("project.tar_corrupt");
      state.zeroBlocks += 1;
      return [];
    }
    if (zero) {
      if (this.#paxPath !== undefined)
        throw new ProjectFormatError("project.tar_corrupt");
      this.#state = { at: "end", zeroBlocks: 1 };
      return [];
    }
    if (readOctal(block, 148, 8) !== checksumOf(block)) {
      throw new ProjectFormatError("project.tar_corrupt");
    }
    const posix =
      readName(block, 257, 6) === "ustar" && readName(block, 263, 2) === "00";
    const gnu =
      this.#foreign &&
      String.fromCharCode(...block.subarray(257, 265)) === "ustar  \0";
    if (!posix && !gnu) throw new ProjectFormatError("project.entry_refused");
    const type = String.fromCharCode(block[156] ?? 0);
    const size = readOctal(block, 124, 12);
    const padding = tarPadding(size).length;
    if (type === "x" || (this.#foreign && type === "L")) {
      if (this.#paxPath !== undefined || size > maxPathBytes * 64) {
        throw new ProjectFormatError("project.entry_refused");
      }
      this.#state = {
        at: "pax",
        remaining: size,
        padding,
        parts: [],
        gnu: type === "L",
      };
      return size === 0 ? this.#paxDone() : [];
    }
    const regular = type === "0" || type === "\0" || type === "5";
    if (!regular) {
      if (!this.#foreign) throw new ProjectFormatError("project.entry_refused");
      // A global header, a GNU long link name, a link, a device or anything else: passed over.
      this.#paxPath = undefined;
      if (size + padding > 0)
        this.#state = { at: "skip", remaining: size + padding };
      if (type === "g" || type === "K") return [];
      return [
        {
          kind: "skipped",
          why: type === "1" || type === "2" ? "link" : "special",
        },
      ];
    }
    const prefix = readName(block, 345, 155);
    const raw =
      this.#paxPath ??
      (prefix
        ? `${prefix}/${readName(block, 0, 100)}`
        : readName(block, 0, 100));
    this.#paxPath = undefined;
    const directory = type === "5";
    const name = this.#foreign ? raw.replace(/^(?:\.\/)+/u, "") : raw;
    const path = projectPathOf(
      directory && name.endsWith("/") ? name.slice(0, -1) : name
    );
    if (path === undefined) {
      if (!this.#foreign) throw new ProjectFormatError("project.path_refused");
      // The top of the archive itself (`./`), or a name no disk should hold: never written.
      if (!directory && size + padding > 0)
        this.#state = { at: "skip", remaining: size + padding };
      return name === "" || name === "." || name === "./"
        ? []
        : [{ kind: "skipped", why: "name" }];
    }
    const mode = readOctal(block, 100, 8);
    const entry: TarEvent = {
      kind: "entry",
      path,
      type: directory ? "directory" : "file",
      size: directory ? 0 : size,
      executable: !directory && (mode & 0o111) !== 0,
      mtime: readOctal(block, 136, 12),
    };
    if (directory) {
      if (size !== 0) throw new ProjectFormatError("project.tar_corrupt");
      return [entry, { kind: "entry_end" }];
    }
    if (size === 0) return [entry, { kind: "entry_end" }];
    this.#state = { at: "data", remaining: size, padding };
    return [entry];
  }

  #paxDone(): TarEvent[] {
    this.#paxPath = undefined;
    this.#state = { at: "header" };
    return [];
  }

  /** The tar must have ended with its two empty blocks, and nothing may be left part-read. */
  end() {
    const state = this.#state;
    if (
      state.at !== "end" ||
      state.zeroBlocks < 2 ||
      this.#pending.length > 0
    ) {
      throw new ProjectFormatError("project.tar_corrupt");
    }
  }
}

// Reading a snapshot back --------------------------------------------------------------------

export type RestoreAction =
  | { readonly kind: "directory"; readonly path: string }
  | {
      readonly kind: "file";
      readonly path: string;
      readonly bytes: number;
      readonly executable: boolean;
      readonly mtime: number;
    }
  | { readonly kind: "data"; readonly bytes: Uint8Array }
  | { readonly kind: "file_end" };

/**
 * Turns a snapshot's tar into what a restore may write, checking as it goes: the manifest first,
 * for this project and this generation and within the caps; then only entries it lists, each at
 * most once, each file's bytes matching its size and hash. `finish()` fails unless every listed
 * file arrived. Nothing here writes: the caller does what each action says, in order, and throws
 * the slot away if anything throws.
 */
export class ProjectRestoreCheck {
  readonly #expect: {
    readonly project: string;
    readonly generation: number;
    readonly caps: ProjectCaps;
  };
  readonly #newHasher: () => Hasher;
  readonly #tar = new TarReader();
  #manifest: ProjectManifest | undefined;
  #manifestParts: Uint8Array[] | undefined;
  #manifestBytes = 0;
  #expected = new Map<string, ManifestFile>();
  #directories = new Set<string>();
  #current:
    | { readonly file: ManifestFile; readonly hasher: Hasher; seen: number }
    | undefined;
  #done = new Set<string>();

  constructor(
    expect: {
      readonly project: string;
      readonly generation: number;
      readonly caps: ProjectCaps;
    },
    newHasher: () => Hasher
  ) {
    this.#expect = expect;
    this.#newHasher = newHasher;
  }

  /** The manifest, once it has been read and checked. */
  get manifest() {
    return this.#manifest;
  }

  write(chunk: Uint8Array): RestoreAction[] {
    const actions: RestoreAction[] = [];
    for (const event of this.#tar.write(chunk))
      actions.push(...this.#event(event));
    return actions;
  }

  #event(event: TarEvent): RestoreAction[] {
    if (!this.#manifest) return this.#manifestEvent(event);
    if (event.kind === "entry") {
      if (event.type === "directory") {
        if (
          !this.#directories.has(event.path) ||
          this.#done.has(`${event.path}/`)
        ) {
          throw new ProjectFormatError("project.unlisted_entry");
        }
        this.#done.add(`${event.path}/`);
        return [{ kind: "directory", path: event.path }];
      }
      const file = this.#expected.get(event.path);
      if (!file || this.#done.has(event.path)) {
        throw new ProjectFormatError("project.unlisted_entry");
      }
      if (file.bytes !== event.size)
        throw new ProjectFormatError("project.hash_mismatch");
      this.#current = { file, hasher: this.#newHasher(), seen: 0 };
      return [
        {
          kind: "file",
          path: event.path,
          bytes: event.size,
          executable: file.executable,
          mtime: event.mtime,
        },
      ];
    }
    const current = this.#current;
    if (event.kind === "data") {
      if (!current) return [];
      current.hasher.update(event.bytes);
      current.seen += event.bytes.length;
      return [{ kind: "data", bytes: event.bytes }];
    }
    if (!current) return [];
    this.#current = undefined;
    if (
      current.seen !== current.file.bytes ||
      current.hasher.digest() !== current.file.sha256
    ) {
      throw new ProjectFormatError("project.hash_mismatch");
    }
    this.#done.add(current.file.path);
    return [{ kind: "file_end" }];
  }

  #manifestEvent(event: TarEvent): RestoreAction[] {
    if (event.kind === "entry") {
      if (
        event.path !== manifestPath ||
        event.type !== "file" ||
        this.#manifestParts
      ) {
        throw new ProjectFormatError("project.manifest_missing");
      }
      if (event.size > maxManifestBytes)
        throw new ProjectFormatError("project.over_cap");
      this.#manifestParts = [];
      return [];
    }
    if (!this.#manifestParts)
      throw new ProjectFormatError("project.manifest_missing");
    if (event.kind === "data") {
      this.#manifestBytes += event.bytes.length;
      this.#manifestParts.push(event.bytes.slice());
      return [];
    }
    const bytes = new Uint8Array(this.#manifestBytes);
    let at = 0;
    for (const part of this.#manifestParts) {
      bytes.set(part, at);
      at += part.length;
    }
    let manifest: ProjectManifest;
    try {
      manifest = projectManifestSchema.parse(JSON.parse(decoder.decode(bytes)));
    } catch {
      throw new ProjectFormatError("project.manifest_invalid");
    }
    if (manifest.project !== this.#expect.project) {
      throw new ProjectFormatError("project.wrong_project");
    }
    if (manifest.generation !== this.#expect.generation) {
      throw new ProjectFormatError("project.wrong_generation");
    }
    const { caps } = this.#expect;
    const total = manifest.files.reduce((sum, file) => sum + file.bytes, 0);
    if (
      total !== manifest.totalBytes ||
      manifest.files.length > caps.maxFiles ||
      total > caps.maxBytes ||
      manifest.files.some((file) => file.bytes > caps.maxFileBytes)
    ) {
      throw new ProjectFormatError("project.over_cap");
    }
    for (const file of manifest.files) {
      if (
        projectPathOf(file.path) === undefined ||
        isExcludedPath(file.path) ||
        this.#expected.has(file.path)
      ) {
        throw new ProjectFormatError("project.path_refused");
      }
      this.#expected.set(file.path, file);
    }
    for (const directory of manifest.directories) {
      if (projectPathOf(directory) === undefined || isExcludedPath(directory)) {
        throw new ProjectFormatError("project.path_refused");
      }
      this.#directories.add(directory);
    }
    this.#manifest = manifest;
    return [];
  }

  /** Every listed file arrived whole, and the tar ended where a tar should. */
  finish() {
    this.#tar.end();
    if (!this.#manifest)
      throw new ProjectFormatError("project.manifest_missing");
    if (this.#current) throw new ProjectFormatError("project.tar_corrupt");
    for (const path of this.#expected.keys()) {
      if (!this.#done.has(path))
        throw new ProjectFormatError("project.missing_entry");
    }
    return this.#manifest;
  }
}
