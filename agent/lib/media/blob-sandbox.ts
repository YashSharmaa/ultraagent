/**
 * A sandbox with no machine behind it: a folder of named objects in the market's blob
 * store. The framework stages a person's attachments into a session's sandbox and reads
 * them back for every model call, and that is all this agent asks of one, since it has
 * no shell tools. So attachments work on any host with no Docker, and on every replica,
 * because the store is the one thing they all reach.
 *
 * Nothing about a key can be guessed or walked out of. A session's name is a keyed hash
 * of its id, each path segment is hashed so a sender's file name never reaches the store,
 * and the port refuses anything that is not a plain key.
 */
import { createHash } from "node:crypto";
import { posix } from "node:path";
import {
  defineSandboxProvider,
  type SandboxConnection,
} from "eve/sandbox/provider";
import type { SessionContext } from "eve/context";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import type { Ctl } from "@core/ports/common";
import { logFailure } from "@agent/lib/messaging/trace";
import { resolveTurnRouting } from "@agent/lib/turn-routing";
import { subjectHash } from "@shared/identity/subject-hash";
import { sessionEndUploadSweep } from "./uploads";

const workspaceRoot = "/workspace";

/** Everything a session stores, beneath one name nobody can work out from its id. */
function sessionPrefix(sessionId: string) {
  return `attachments/${subjectHash("sandbox", sessionId)}`;
}

/** The same name, for a deletion that has to find a session's files with no session open. */
export const attachmentPrefixOf = sessionPrefix;

function hashedSegment(segment: string) {
  return createHash("sha256").update(segment).digest("hex").slice(0, 32);
}

/**
 * Where a sandbox path lives in the store, or undefined for a path outside the sandbox.
 * Segments keep their nesting, so a folder can be removed as a whole, and lose their
 * names, so a person's file name is not sitting in a bucket listing.
 */
export function blobKeyForPath(prefix: string, path: string) {
  const normalized = posix.normalize(path);
  const inside = posix.relative(workspaceRoot, normalized);
  if (inside === "" || inside === ".." || inside.startsWith("../")) {
    return undefined;
  }
  return `${prefix}/${inside.split("/").map(hashedSegment).join("/")}`;
}

function outsideTheSandbox() {
  return new Error("That path is outside this sandbox.");
}

function storeControl(market: string, signal: AbortSignal | undefined): Ctl {
  return { market, signal: signal ?? new AbortController().signal };
}

function storeFor(market: string) {
  return productionComposition.stackFor(market, { asDeployment: true }).blob;
}

function connect(prefix: string, market: string): SandboxConnection {
  return {
    workspaceRoot,
    // Nothing in this agent has a shell tool, and nothing here could run one anyway.
    spawn: () => Promise.reject(new Error("This sandbox has no shell.")),

    async readFile({ path, signal }) {
      const key = blobKeyForPath(prefix, path);
      if (key === undefined) throw outsideTheSandbox();
      try {
        const bytes = await storeFor(market).get(
          key,
          storeControl(market, signal)
        );
        return bytes ?? null;
      } catch (cause) {
        // A store outage must not break every turn of a session with a photo in it. The
        // framework tells the model the file is not there, which is true for now.
        logFailure("attachment read", cause);
        return null;
      }
    },

    async writeFiles({ files, signal }) {
      await Promise.all(
        files.map(async ({ path, content }) => {
          const key = blobKeyForPath(prefix, path);
          if (key === undefined) throw outsideTheSandbox();
          await storeFor(market).put(
            key,
            content,
            {},
            storeControl(market, signal)
          );
        })
      );
    },

    async removePath({ path, force, recursive, signal }) {
      const key = blobKeyForPath(prefix, path);
      if (key === undefined) throw outsideTheSandbox();
      const store = storeFor(market);
      const ctl = storeControl(market, signal);
      if (recursive) {
        await store.deletePrefix(key, ctl);
      }
      if (!force && (await store.get(key, ctl)) === undefined && !recursive) {
        throw new Error("There is nothing at that path.");
      }
      await store.delete(key, ctl);
    },

    // No compute to release.
    stop: () => Promise.resolve(),
  };
}

const stateSchema = z.object({
  prefix: z.string().min(1),
  market: z.string().min(1),
});

type SessionAuth = SessionContext["session"]["auth"];

async function marketOf(auth: SessionAuth) {
  return (await resolveTurnRouting(auth)).market;
}

export const BlobSandbox = defineSandboxProvider({
  name: "blob-attachments",
  environment() {
    return {
      async prepare(context) {
        // There is nothing to bake a template into, so nothing can be seeded. Better said
        // at build time than found out when a session looks for the file. Skills alone are
        // fine: the root agent's are flat files, which eve lists and `eve__skill` loads with
        // no sandbox, and none has a file of its own to read (DSK1, FDX9).
        if (!context.isEmpty && (await context.files.list()).length > 0) {
          throw new Error(
            "This sandbox holds attachments only, and cannot seed workspace files."
          );
        }
        if (!context.isEmpty) {
          context.log(
            "skills are loaded by name, so none is copied into the attachments store"
          );
        }
        return { version: 1 };
      },

      async start(context) {
        const prefix = sessionPrefix(context.session.id);
        const market = await marketOf(context.session.auth);
        return {
          connection: connect(prefix, market),
          state: { prefix, market },
        };
      },

      resume(_context, _artifact, state) {
        // No round trip. This runs at the start of every turn, used or not, and a session
        // whose objects have gone finds that out on the read, which is handled there.
        const { prefix, market } = stateSchema.parse(state);
        return Promise.resolve(connect(prefix, market));
      },

      async onSessionEnd(context, state, { signal }) {
        const prefix = state?.prefix ?? sessionPrefix(context.session.id);
        const market = state?.market ?? (await marketOf(context.session.auth));
        await storeFor(market).deletePrefix(
          prefix,
          storeControl(market, signal)
        );
        await sessionEndUploadSweep(context.session.auth, market, signal);
      },
    };
  },
});
