/**
 * A project's slot on disk to its sealed snapshot and back (decision HX24): the host side, run by
 * the runner's control service on the slot directory a machine has bound at `/workspace`, never
 * inside the machine, so it costs nothing under gVisor and the machine's code cannot touch it.
 *
 * Packing reads with the machine frozen or stopped (SR6): the caller pauses it first. Even so it
 * never follows a link, opens each file without following one, checks the file it opened is the
 * one it listed, and hashes every file twice, once for the manifest that leads the tar and once as
 * it streams, so a file that changed under it fails the snapshot instead of tearing it. Links,
 * devices and kernel scratch are left out and counted.
 *
 * Restoring writes only into an empty slot, creates every file and folder itself (so no link can
 * be waiting there), and checks each byte against the manifest. Anything wrong empties the slot
 * again: a machine then starts empty and is marked unsynced, never half restored.
 *
 * Both directions stream: tar, zstd and age a chunk at a time, so a project never has to fit in
 * memory. The SHA-256 of the sealed bytes is what the app records on commit and checks on restore.
 */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  chown,
  lstat,
  mkdir,
  open,
  readdir,
  rm,
  utimes,
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { Readable, pipeline } from "node:stream";
import type { Transform } from "node:stream";
import { createZstdCompress, createZstdDecompress } from "node:zlib";
import {
  buildManifest,
  isExcludedPath,
  manifestPath,
  ProjectFormatError,
  ProjectRestoreCheck,
  projectPathOf,
  TarReader,
  tarEnd,
  tarEntryHeader,
  tarPadding,
} from "@core/compute/project-format";
import type {
  Hasher,
  ManifestFile,
  ProjectCaps,
  ProjectManifest,
} from "@core/compute/project-format";
import { decryptWith, encryptTo } from "./age";

const readBytes = 1024 * 1024;

function sha256(): Hasher {
  const hash = createHash("sha256");
  return {
    update: (bytes) => {
      hash.update(bytes);
    },
    digest: () => hash.digest("hex"),
  };
}

interface Listed {
  readonly path: string;
  readonly bytes: number;
  readonly executable: boolean;
  readonly mtime: number;
  readonly dev: number;
  readonly ino: number;
}

/** Everything in the slot worth keeping, walked without following a single link. */
async function listSlot(root: string, caps: ProjectCaps) {
  const files: Listed[] = [];
  const directories: string[] = [];
  const skipped = { links: 0, special: 0, excluded: 0 };
  let total = 0;
  const walk = async (relative: string): Promise<void> => {
    const names = await readdir(relative === "" ? root : join(root, relative));
    names.sort();
    /* oxlint-disable eslint/no-await-in-loop -- One entry at a time, in a stable order. */
    for (const name of names) {
      const path = relative === "" ? name : `${relative}/${name}`;
      if (isExcludedPath(path)) {
        skipped.excluded += 1;
        continue;
      }
      if (projectPathOf(path) === undefined) {
        // A name no other disk could hold, or one meant to confuse: left out, and counted.
        skipped.special += 1;
        continue;
      }
      const stat = await lstat(join(root, path));
      if (stat.isSymbolicLink()) {
        skipped.links += 1;
      } else if (stat.isDirectory()) {
        directories.push(path);
        await walk(path);
      } else if (stat.isFile()) {
        total += stat.size;
        if (
          files.length + 1 > caps.maxFiles ||
          total > caps.maxBytes ||
          stat.size > caps.maxFileBytes
        ) {
          throw new ProjectFormatError("project.over_cap");
        }
        files.push({
          path,
          bytes: stat.size,
          executable: (stat.mode & 0o111) !== 0,
          mtime: Math.floor(stat.mtimeMs / 1000),
          dev: stat.dev,
          ino: stat.ino,
        });
      } else {
        skipped.special += 1;
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
  };
  await walk("");
  return { files, directories, skipped };
}

/** The file the walk listed, opened without following a link, or the snapshot fails. */
async function openListed(root: string, file: Listed) {
  const handle = await open(
    join(root, file.path),
    constants.O_RDONLY | constants.O_NOFOLLOW
  ).catch(() => {
    throw new ProjectFormatError("project.changed_while_copied");
  });
  const stat = await handle.stat();
  if (
    !stat.isFile() ||
    stat.dev !== file.dev ||
    stat.ino !== file.ino ||
    stat.size !== file.bytes
  ) {
    await handle.close();
    throw new ProjectFormatError("project.changed_while_copied");
  }
  return handle;
}

async function* readListed(root: string, file: Listed) {
  const handle = await openListed(root, file);
  try {
    let left = file.bytes;
    /* oxlint-disable eslint/no-await-in-loop -- A file is read in order, a megabyte at a time. */
    while (left > 0) {
      const buffer = Buffer.allocUnsafe(Math.min(readBytes, left));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0)
        throw new ProjectFormatError("project.changed_while_copied");
      left -= bytesRead;
      yield buffer.subarray(0, bytesRead);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  } finally {
    await handle.close();
  }
}

async function hashListed(root: string, file: Listed) {
  const hasher = sha256();
  for await (const bytes of readListed(root, file)) hasher.update(bytes);
  return hasher.digest();
}

async function* tarOf(
  root: string,
  manifest: ProjectManifest,
  listed: readonly Listed[]
) {
  const json = Buffer.from(JSON.stringify(manifest));
  yield tarEntryHeader({
    path: manifestPath,
    type: "file",
    size: json.length,
    executable: false,
    mtime: Math.floor(manifest.createdAt / 1000),
  });
  yield json;
  yield tarPadding(json.length);
  for (const directory of manifest.directories) {
    yield tarEntryHeader({
      path: directory,
      type: "directory",
      size: 0,
      executable: false,
      mtime: Math.floor(manifest.createdAt / 1000),
    });
  }
  for (const [index, file] of manifest.files.entries()) {
    const source = listed[index];
    if (source?.path !== file.path)
      throw new ProjectFormatError("project.changed_while_copied");
    yield tarEntryHeader({
      path: file.path,
      type: "file",
      size: file.bytes,
      executable: file.executable,
      mtime: source.mtime,
    });
    const hasher = sha256();
    // oxlint-disable-next-line eslint/no-await-in-loop -- Files go into the tar one after another.
    for await (const bytes of readListed(root, source)) {
      hasher.update(bytes);
      yield bytes;
    }
    // The file it read the second time must be the one the manifest promised.
    if (hasher.digest() !== file.sha256) {
      throw new ProjectFormatError("project.changed_while_copied");
    }
    yield tarPadding(file.bytes);
  }
  yield tarEnd();
}

/** A stream through a Node transform, as an async iterable that throws whatever either side threw. */
function through(
  source: AsyncIterable<Uint8Array>,
  transform: Transform
): AsyncIterable<Buffer> {
  // The pipeline destroys the transform with the source's error, so reading it throws that.
  pipeline(Readable.from(source), transform, () => undefined);
  return transform;
}

export interface SealedSnapshot {
  /** The sealed bytes, to upload as they come. */
  readonly chunks: AsyncIterable<Uint8Array>;
  /** Settles once `chunks` has been read to its end. */
  readonly result: Promise<{
    readonly manifest: ProjectManifest;
    readonly sha256: string;
    readonly bytes: number;
  }>;
}

/**
 * Packs a frozen slot into a sealed snapshot for one generation. The public key is all it needs:
 * a runner can write a project's snapshot and never read one back.
 */
export async function packProject(input: {
  readonly root: string;
  readonly project: string;
  readonly generation: number;
  readonly parent: number | null;
  readonly branch: string | null;
  readonly recipient: string;
  readonly caps: ProjectCaps;
  readonly now: () => number;
}): Promise<SealedSnapshot> {
  const { files, directories, skipped } = await listSlot(
    input.root,
    input.caps
  );
  const hashed: ManifestFile[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One file at a time keeps the disk and memory flat. */
  for (const file of files) {
    hashed.push({
      path: file.path,
      bytes: file.bytes,
      sha256: await hashListed(input.root, file),
      executable: file.executable,
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const manifest = buildManifest({
    project: input.project,
    generation: input.generation,
    parent: input.parent,
    branch: input.branch,
    createdAt: input.now(),
    files: hashed,
    directories,
    skipped,
    caps: input.caps,
  });
  const ciphertext = sha256();
  let bytes = 0;
  const done = Promise.withResolvers<Awaited<SealedSnapshot["result"]>>();
  // Settled only through `chunks`; a caller that never reads it has nothing to wait for.
  done.promise.catch(() => undefined);
  async function* chunks() {
    try {
      const compressed = through(
        tarOf(input.root, manifest, files),
        createZstdCompress()
      );
      for await (const part of encryptTo(input.recipient, compressed)) {
        ciphertext.update(part);
        bytes += part.length;
        yield part;
      }
      done.resolve({ manifest, sha256: ciphertext.digest(), bytes });
    } catch (cause) {
      done.reject(cause);
      throw cause;
    }
  }
  return { chunks: chunks(), result: done.promise };
}

async function isEmpty(root: string) {
  return (await readdir(root)).length === 0;
}

async function emptySlot(root: string) {
  const names = await readdir(root).catch(() => []);
  await Promise.all(
    names.map((name) => rm(join(root, name), { recursive: true, force: true }))
  );
}

/**
 * Restores a sealed snapshot into an empty slot, checking it as it goes, and returns its
 * manifest. On any failure the slot is emptied again and the error says why, by a closed code.
 */
export async function unpackProject(input: {
  readonly root: string;
  readonly project: string;
  readonly generation: number;
  readonly identity: string;
  readonly caps: ProjectCaps;
  /** The sealed bytes' SHA-256 as the app recorded it when the snapshot was committed. */
  readonly sha256: string;
  readonly sealed: AsyncIterable<Uint8Array>;
  /** Who the machine runs as, so its files are its own. Left as is when not given. */
  readonly owner?: { readonly uid: number; readonly gid: number } | undefined;
}): Promise<ProjectManifest> {
  if (!(await isEmpty(input.root))) {
    throw new ProjectFormatError("project.entry_refused");
  }
  const ciphertext = sha256();
  async function* hashed() {
    for await (const part of input.sealed) {
      ciphertext.update(part);
      yield part;
    }
  }
  const check = new ProjectRestoreCheck(
    { project: input.project, generation: input.generation, caps: input.caps },
    sha256
  );
  let writing:
    | {
        readonly handle: FileHandle;
        readonly path: string;
        readonly mtime: number;
      }
    | undefined;
  const owned = async (path: string) => {
    if (input.owner) await chown(path, input.owner.uid, input.owner.gid);
  };
  try {
    const plain = through(
      decryptWith(input.identity, hashed()),
      createZstdDecompress()
    );
    /* oxlint-disable eslint/no-await-in-loop -- Each write lands before the next is read. */
    for await (const chunk of plain) {
      for (const action of check.write(chunk)) {
        if (action.kind === "directory") {
          const path = join(input.root, action.path);
          await mkdir(path, { recursive: true, mode: 0o755 });
          await owned(path);
        } else if (action.kind === "file") {
          const path = join(input.root, action.path);
          const parent = join(
            input.root,
            action.path.split("/").slice(0, -1).join("/")
          );
          await mkdir(parent, { recursive: true, mode: 0o755 });
          writing = {
            handle: await open(
              path,
              constants.O_WRONLY |
                constants.O_CREAT |
                constants.O_EXCL |
                constants.O_NOFOLLOW,
              action.executable ? 0o755 : 0o644
            ),
            path,
            mtime: action.mtime,
          };
        } else if (action.kind === "data") {
          await writing?.handle.write(action.bytes);
        } else if (writing) {
          await writing.handle.close();
          await utimes(writing.path, writing.mtime, writing.mtime);
          await owned(writing.path);
          writing = undefined;
        }
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const manifest = check.finish();
    if (ciphertext.digest() !== input.sha256) {
      throw new ProjectFormatError("project.hash_mismatch");
    }
    return manifest;
  } catch (cause) {
    await writing?.handle.close().catch(() => undefined);
    await emptySlot(input.root);
    throw cause;
  }
}

/**
 * Writes a tar someone else made, such as the runner's copy of a machine's workspace, into an
 * empty private folder, keeping regular files and folders only: a link, a device or an odd name is
 * skipped and counted, never followed or made. Caps hold as it goes. The folder is then packed into
 * our format by `packProject`, which reads it twice (a manifest first), so the tar is read once.
 */
export async function extractForeignTar(input: {
  readonly tar: AsyncIterable<Uint8Array>;
  readonly root: string;
  readonly caps: ProjectCaps;
}) {
  if (!(await isEmpty(input.root)))
    throw new ProjectFormatError("project.entry_refused");
  const reader = new TarReader({ foreign: true });
  const skipped = { links: 0, special: 0, excluded: 0 };
  let files = 0;
  let total = 0;
  let writing: { readonly handle: FileHandle; left: number } | undefined;
  let dropping = false;
  try {
    /* oxlint-disable eslint/no-await-in-loop -- Each write lands before the next is read. */
    for await (const chunk of input.tar) {
      for (const event of reader.write(chunk)) {
        if (event.kind === "skipped") {
          if (event.why === "link") skipped.links += 1;
          else skipped.special += 1;
        } else if (event.kind === "entry") {
          if (isExcludedPath(event.path)) {
            skipped.excluded += 1;
            dropping = event.type === "file";
            continue;
          }
          const path = join(input.root, event.path);
          if (event.type === "directory") {
            await mkdir(path, { recursive: true, mode: 0o700 });
            continue;
          }
          files += 1;
          total += event.size;
          if (
            files > input.caps.maxFiles ||
            total > input.caps.maxBytes ||
            event.size > input.caps.maxFileBytes
          ) {
            throw new ProjectFormatError("project.over_cap");
          }
          await mkdir(join(path, ".."), { recursive: true, mode: 0o700 });
          writing = {
            handle: await open(
              path,
              constants.O_WRONLY |
                constants.O_CREAT |
                constants.O_EXCL |
                constants.O_NOFOLLOW,
              event.executable ? 0o700 : 0o600
            ),
            left: event.size,
          };
          dropping = false;
        } else if (event.kind === "data") {
          if (!dropping) await writing?.handle.write(event.bytes);
        } else if (writing) {
          await writing.handle.close();
          writing = undefined;
        }
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
    reader.end();
    return { skipped };
  } catch (cause) {
    await writing?.handle.close().catch(() => undefined);
    await emptySlot(input.root);
    throw cause;
  }
}

/**
 * A sealed snapshot opened back into a plain tar of the project for the runner to put into a
 * machine, checked as it streams: every entry against the manifest, every file's bytes against its
 * hash, and the sealed bytes against what the app recorded. Our own manifest is not passed on. A
 * check that fails throws part-way, and the runner then empties the machine's workspace: it starts
 * empty and is marked unsynced, never half restored.
 */
export async function* openProjectTar(input: {
  readonly project: string;
  readonly generation: number;
  readonly identity: string;
  readonly caps: ProjectCaps;
  /** The sealed bytes' SHA-256 as the app recorded it, when the runner was handed it. */
  readonly sha256?: string | undefined;
  readonly sealed: AsyncIterable<Uint8Array>;
}): AsyncGenerator<Uint8Array> {
  const ciphertext = sha256();
  async function* hashed() {
    for await (const part of input.sealed) {
      ciphertext.update(part);
      yield part;
    }
  }
  const check = new ProjectRestoreCheck(
    { project: input.project, generation: input.generation, caps: input.caps },
    sha256
  );
  let size = 0;
  for await (const chunk of through(
    decryptWith(input.identity, hashed()),
    createZstdDecompress()
  )) {
    for (const action of check.write(chunk)) {
      if (action.kind === "directory") {
        yield tarEntryHeader({
          path: action.path,
          type: "directory",
          size: 0,
          executable: false,
          mtime: 0,
        });
      } else if (action.kind === "file") {
        size = action.bytes;
        yield tarEntryHeader({
          path: action.path,
          type: "file",
          size: action.bytes,
          executable: action.executable,
          mtime: action.mtime,
        });
      } else if (action.kind === "data") {
        yield action.bytes;
      } else {
        yield tarPadding(size);
      }
    }
  }
  check.finish();
  if (input.sha256 !== undefined && ciphertext.digest() !== input.sha256) {
    throw new ProjectFormatError("project.hash_mismatch");
  }
  yield tarEnd();
}
