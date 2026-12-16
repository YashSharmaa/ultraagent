/**
 * Checkpoints as files on this server's own disk, in a folder the database's container does not
 * mount (decision OPH28). Each one is written once and never again: its bytes go into a file of
 * their own first, flushed, made read-only, and only then linked under its key, which refuses a key
 * that is there already, so a key never holds half a copy and is never written twice. What is
 * there is read back and compared before the write counts.
 *
 * The folder is never made here. A missing one is a volume that is not mounted, and a copy written
 * into the container's own layer would go with the container, so nothing is written and the
 * checkpoint stays unanchored, which the alerts and verify say.
 */
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  chmod,
  link,
  mkdir,
  open,
  readFile,
  readdir,
  stat,
  unlink,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { AnchorPort } from "@core/ports/anchor";
import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";

const safeKey = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,255}$/u;
/** Where a copy's bytes wait, flushed, until they are linked under their key. Never listed. */
const incoming = ".waiting";
const readOnly = constants.S_IRUSR | constants.S_IRGRP;

function codeOf(cause: unknown) {
  return cause instanceof Error && "code" in cause ? cause.code : undefined;
}

async function syncFolder(path: string) {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export function createServerDiskAnchorPort(deps: AdapterDeps): AnchorPort {
  const root = () => {
    const configured = deps.env.AUDIT_ANCHOR_SERVER_DIR ?? "";
    if (!isAbsolute(configured)) {
      throw new PortError(
        "anchor.not_configured",
        "AUDIT_ANCHOR_SERVER_DIR names no absolute folder."
      );
    }
    return resolve(configured);
  };
  /** The folder as the host's volume left it: there, a folder, and open to nobody else. */
  const mounted = async () => {
    const folder = root();
    const found = await stat(folder).catch((cause: unknown) => {
      if (codeOf(cause) === "ENOENT") return undefined;
      throw cause;
    });
    if (!found?.isDirectory()) {
      throw new PortError(
        "anchor.store_missing",
        "The checkpoint folder is not here: its volume is not there, so nothing is written."
      );
    }
    if ((found.mode & 0o007) !== 0) {
      throw new PortError(
        "anchor.store_open",
        "The checkpoint folder is open to every account on this server, so nothing is written."
      );
    }
    // Another account's folder, closed to this one (made by hand, or by Docker before a release
    // set its owner): named as the store's own refusal, so verify records it rather than stops.
    await access(
      folder,
      constants.R_OK | constants.W_OK | constants.X_OK
    ).catch((cause: unknown) => {
      throw new PortError(
        "anchor.store_not_ours",
        "This process cannot read and write the checkpoint folder, so nothing is written or read.",
        { cause }
      );
    });
    return folder;
  };
  const pathFor = (folder: string, key: string) => {
    const path = resolve(folder, key);
    if (
      !safeKey.test(key) ||
      key.split("/").some((part) => part === "." || part === "..") ||
      key.startsWith(incoming) ||
      !path.startsWith(`${folder}${sep}`)
    ) {
      throw new PortError(
        "anchor.bad_key",
        "That is not a key this store takes."
      );
    }
    return path;
  };
  return {
    async put(key, document) {
      const folder = await mounted();
      const path = pathFor(folder, key);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await mkdir(join(folder, incoming), { recursive: true, mode: 0o700 });
      const waiting = join(folder, incoming, `${randomUUID()}.part`);
      const handle = await open(waiting, "wx", 0o600);
      try {
        await handle.writeFile(document);
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        await chmod(waiting, readOnly);
        // A hard link is made whole or not at all, and never over a file that is there.
        await link(waiting, path);
      } catch (cause) {
        if (codeOf(cause) === "EEXIST") {
          throw new PortError(
            "anchor.already_there",
            "That key has been written, and it is never written twice.",
            { cause }
          );
        }
        throw cause;
      } finally {
        await unlink(waiting).catch(() => undefined);
      }
      await syncFolder(dirname(path));
      const back = await readFile(path);
      if (!back.equals(Buffer.from(document))) {
        throw new PortError(
          "anchor.read_back_differs",
          "The copy read back is not the bytes written, so it is not counted as sent."
        );
      }
      return { key };
    },
    async get(key) {
      const folder = await mounted();
      try {
        return new Uint8Array(await readFile(pathFor(folder, key)));
      } catch (cause) {
        if (codeOf(cause) === "ENOENT") return undefined;
        throw cause;
      }
    },
    async list(prefix) {
      const folder = await mounted();
      const under = pathFor(folder, prefix);
      try {
        const names = await readdir(under, { recursive: true });
        return names
          .map((name) => relative(folder, join(under, name)))
          .filter((key) => key.endsWith(".json") && !key.startsWith(incoming))
          .toSorted();
      } catch (cause) {
        if (codeOf(cause) === "ENOENT") return [];
        throw cause;
      }
    },
  };
}
