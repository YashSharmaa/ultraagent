/**
 * The runner's project vault (`ProjectVault` in `core/ports/compute.ts`, decision HX24): where a
 * machine's workspace becomes a sealed copy in the cell's bucket, and a sealed copy becomes a
 * workspace again. It runs in the runner's control service, never in an agent, so a project's
 * bytes never pass through the app.
 *
 * Sealing needs only the project's public key: the runner's plain tar of the workspace is written
 * into a private folder on the runner's own disk (regular files and folders only), packed into our
 * portable format with its manifest first, compressed, sealed with age, and streamed to the bucket.
 * The folder is removed whatever happens. Opening needs the private key the app hands over for that
 * one restore; it is used in memory for that stream and kept nowhere.
 *
 * A copy's name says its project and generation, and a random part so no two collide:
 * `compute/<project>/g<generation>-<16 hex>`. A restore checks the manifest says the same.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectCaps } from "@core/compute/project-format";
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import {
  ProjectFormatError,
  projectRefSchema,
} from "@core/compute/project-format";
import { ProjectUnavailableError } from "@core/ports/compute";
import {
  extractForeignTar,
  openProjectTar,
  packProject,
} from "./project-archive";

/** The bucket as the vault needs it: whole objects in and out, as streams. */
export interface SealedObjects {
  put(
    key: string,
    body: AsyncIterable<Uint8Array>,
    signal: AbortSignal
  ): Promise<void>;
  /** Undefined when there is no such object. */
  get(
    key: string,
    signal: AbortSignal
  ): Promise<AsyncIterable<Uint8Array> | undefined>;
}

/** The most a project may hold when the runner is not told: `internal`'s caps (`decideMachine`). */
const vaultCeiling: ProjectCaps = {
  maxBytes: 20 * 1024 * 1024 * 1024,
  maxFiles: 50_000,
  maxFileBytes: 4 * 1024 * 1024 * 1024,
};

const snapshotKeyPattern =
  /^compute\/([0-9a-f]{32})\/g([0-9]{1,9})-[0-9a-f]{16}$/u;

/** The project and generation a copy's name says, or undefined for a name that is not one of ours. */
export function snapshotKeyParts(key: string) {
  const match = snapshotKeyPattern.exec(key);
  if (!match?.[1] || !match[2]) return undefined;
  return { project: match[1], generation: Number(match[2]) };
}

export interface SealingVault {
  seal(input: {
    readonly project: string;
    readonly generation: number;
    readonly sealTo: string;
    readonly tar: AsyncIterable<Uint8Array>;
    readonly signal: AbortSignal;
  }): Promise<{
    readonly snapshot: string;
    readonly bytes: number;
    /** The sealed bytes' SHA-256, for the app to record with the commit and check on restore. */
    readonly sha256: string;
    /** What was left out, by kind: links, devices and odd names, and kernel scratch. */
    readonly skipped: {
      readonly links: number;
      readonly special: number;
      readonly excluded: number;
    };
  }>;
  open(input: {
    readonly project: string;
    readonly snapshot: string;
    readonly openWith: string;
    readonly signal: AbortSignal;
    readonly sha256?: string | undefined;
  }): Promise<AsyncIterable<Uint8Array>>;
}

export function createProjectVault(options: {
  readonly objects: SealedObjects;
  /** A folder on the runner's own disk, never a machine's slot, for a seal's working copy. */
  readonly spoolDir: string;
  readonly capsFor?: ((project: string) => ProjectCaps) | undefined;
  readonly now: () => number;
}): SealingVault {
  const capsOf = (project: string) =>
    options.capsFor?.(project) ?? vaultCeiling;
  return {
    async seal(input) {
      const project = projectRefSchema.parse(input.project);
      const caps = capsOf(project);
      const work = await mkdtemp(join(options.spoolDir, "seal-"));
      try {
        const { skipped } = await extractForeignTar({
          tar: input.tar,
          root: work,
          caps,
        });
        const sealed = await packProject({
          root: work,
          project,
          generation: input.generation,
          parent: Math.max(0, input.generation - 1),
          branch: null,
          recipient: input.sealTo,
          caps,
          now: options.now,
        });
        const snapshot = `compute/${project}/g${String(input.generation)}-${randomBytes(8).toString("hex")}`;
        await options.objects.put(snapshot, sealed.chunks, input.signal);
        const { bytes, sha256, manifest } = await sealed.result;
        return {
          snapshot,
          bytes,
          sha256,
          skipped: {
            links: skipped.links + manifest.skipped.links,
            special: skipped.special + manifest.skipped.special,
            excluded: skipped.excluded + manifest.skipped.excluded,
          },
        };
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    },

    async open(input) {
      const parts = snapshotKeyParts(input.snapshot);
      if (parts?.project !== input.project)
        throw new ProjectFormatError("project.wrong_project");
      const body = await options.objects.get(input.snapshot, input.signal);
      if (!body) throw new ProjectUnavailableError("no_copy");
      return openProjectTar({
        project: input.project,
        generation: parts.generation,
        identity: input.openWith,
        caps: capsOf(input.project),
        sha256: input.sha256,
        sealed: body,
      });
    },
  };
}

/**
 * The bucket through the blob port, holding one sealed copy in memory at a time up to `maxBytes`:
 * the runner's store until a streaming one replaces it, since a project can be far larger than a
 * process should hold. A copy over the bound is refused, never cut.
 */
export function blobSealedObjects(
  store: Pick<BlobPort, "put" | "get">,
  ctlFor: (signal: AbortSignal) => Ctl,
  maxBytes: number
): SealedObjects {
  return {
    async put(key, body, signal) {
      const parts: Uint8Array[] = [];
      let size = 0;
      for await (const part of body) {
        size += part.length;
        if (size > maxBytes) throw new ProjectFormatError("project.over_cap");
        parts.push(part);
      }
      await store.put(
        key,
        Buffer.concat(parts),
        { mediaType: "application/octet-stream" },
        ctlFor(signal)
      );
    },
    async get(key, signal) {
      const bytes = await store.get(key, ctlFor(signal));
      if (!bytes) return undefined;
      return (async function* whole() {
        yield bytes;
      })();
    },
  };
}
