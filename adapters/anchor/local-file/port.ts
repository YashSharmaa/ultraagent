/**
 * Checkpoints as read-only files. `wx` refuses a file that is there already, which is the one
 * promise this store can make, and a directory listing is already in key order.
 */
import { constants } from "node:fs";
import { chmod, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import type { AnchorPort } from "@core/ports/anchor";
import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";

const safeKey = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,255}$/u;

function isFileMissing(cause: unknown) {
  return cause instanceof Error && "code" in cause && cause.code === "ENOENT";
}

export function createLocalFileAnchorPort(deps: AdapterDeps): AnchorPort {
  const root = () => resolve(deps.env.AUDIT_ANCHOR_DIR ?? ".eve/audit-anchor");
  const pathFor = (key: string) => {
    const path = resolve(root(), key);
    if (!safeKey.test(key) || !path.startsWith(`${root()}/`)) {
      throw new PortError(
        "anchor.bad_key",
        "That is not a key this store takes."
      );
    }
    return path;
  };
  return {
    async put(key, document) {
      const path = pathFor(key);
      await mkdir(dirname(path), { recursive: true });
      try {
        await writeFile(path, document, { flag: "wx", mode: 0o444 });
      } catch (cause) {
        if (
          cause instanceof Error &&
          "code" in cause &&
          cause.code === "EEXIST"
        ) {
          throw new PortError(
            "anchor.already_there",
            "That key has been written, and it is never written twice.",
            { cause }
          );
        }
        throw cause;
      }
      await chmod(path, constants.S_IRUSR | constants.S_IRGRP);
      return { key };
    },
    async get(key) {
      try {
        return new Uint8Array(await readFile(pathFor(key)));
      } catch (cause) {
        if (isFileMissing(cause)) return undefined;
        throw cause;
      }
    },
    async list(prefix) {
      const folder = pathFor(prefix);
      try {
        const names = await readdir(folder, { recursive: true });
        return names
          .map((name) => relative(root(), join(folder, name)))
          .filter((key) => key.endsWith(".json"))
          .toSorted();
      } catch (cause) {
        if (isFileMissing(cause)) return [];
        throw cause;
      }
    },
  };
}
