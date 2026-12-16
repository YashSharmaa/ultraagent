/**
 * A key becomes a path under one root folder. Keys cannot traverse by their shape, which
 * the port refuses first, and this checks the resolved path anyway: a store that writes
 * outside its folder is the one bug here that would matter.
 */
import { randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { assertBlobKey } from "@core/ports/blob";
import type { BlobEntry, BlobPort } from "@core/ports/blob";
import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";

/** Under the framework's own ignored folder, so every process in a checkout agrees. */
const defaultRoot = ".eve/blob";

function storeFailed(cause: unknown) {
  return new PortError("blob.store_failed", "The local store failed.", {
    cause,
  });
}

function isMissing(cause: unknown) {
  return (
    cause instanceof Error &&
    "code" in cause &&
    (cause.code === "ENOENT" || cause.code === "ENOTDIR")
  );
}

export function createLocalFsBlobPort(deps: AdapterDeps): BlobPort {
  const root = resolve(deps.env.BLOB_LOCAL_DIR ?? defaultRoot);

  function pathFor(key: string) {
    assertBlobKey(key);
    const path = resolve(join(root, ...key.split("/")));
    if (!path.startsWith(`${root}${sep}`)) {
      throw new PortError("blob.invalid_key", "This is not a valid blob key.");
    }
    return path;
  }

  async function entriesUnder(prefix: string): Promise<readonly BlobEntry[]> {
    const directory = pathFor(prefix);
    let names: readonly string[];
    try {
      names = await readdir(directory, { recursive: true });
    } catch (cause) {
      if (isMissing(cause)) return [];
      throw storeFailed(cause);
    }
    const found = await Promise.all(
      names.map(async (name) => {
        const key = `${prefix}/${name.split(sep).join("/")}`;
        // Another replica can purge this between the listing and the look.
        const stats = await stat(join(directory, name)).catch(
          (cause: unknown) => {
            if (isMissing(cause)) return undefined;
            throw storeFailed(cause);
          }
        );
        return stats?.isFile() && !name.includes(".tmp-")
          ? [{ key, bytes: stats.size, modifiedAt: stats.mtimeMs }]
          : [];
      })
    );
    return found.flat();
  }

  return {
    async put(key, bytes, _options, ctl) {
      const path = pathFor(key);
      ctl.signal.throwIfAborted();
      // Written beside its final name and moved, so a reader never sees half a file.
      const partial = `${path}.tmp-${randomUUID()}`;
      try {
        await mkdir(join(path, ".."), { recursive: true, mode: 0o700 });
        await writeFile(partial, bytes, { mode: 0o600 });
        await rename(partial, path);
      } catch (cause) {
        await rm(partial, { force: true }).catch(() => undefined);
        throw storeFailed(cause);
      }
    },

    async get(key, ctl) {
      const path = pathFor(key);
      ctl.signal.throwIfAborted();
      try {
        return new Uint8Array(await readFile(path));
      } catch (cause) {
        if (isMissing(cause)) return undefined;
        throw storeFailed(cause);
      }
    },

    async delete(key, ctl) {
      const path = pathFor(key);
      ctl.signal.throwIfAborted();
      await rm(path, { force: true }).catch((cause: unknown) => {
        throw storeFailed(cause);
      });
    },

    list: (prefix, ctl) => {
      ctl.signal.throwIfAborted();
      return entriesUnder(prefix);
    },

    async deletePrefix(prefix, ctl) {
      ctl.signal.throwIfAborted();
      const entries = await entriesUnder(prefix);
      await rm(pathFor(prefix), { recursive: true, force: true }).catch(
        (cause: unknown) => {
          throw storeFailed(cause);
        }
      );
      return entries.length;
    },

    async copy(from, to, ctl) {
      const source = pathFor(from);
      const target = pathFor(to);
      ctl.signal.throwIfAborted();
      // As a put lands: whole, or not at all.
      const partial = `${target}.tmp-${randomUUID()}`;
      try {
        await mkdir(join(target, ".."), { recursive: true, mode: 0o700 });
        await copyFile(source, partial);
        await rename(partial, target);
      } catch (cause) {
        await rm(partial, { force: true }).catch(() => undefined);
        if (isMissing(cause)) {
          throw new PortError("blob.not_found", "There is no such object.");
        }
        throw storeFailed(cause);
      }
    },
  };
}
