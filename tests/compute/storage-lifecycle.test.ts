/**
 * S22 of the workspace's scale tests (SR8; PO5): a
 * project used read-only every day is still there on day 9, though the bucket's own lifecycle rule
 * deletes every copy 7 days after it was created. A Spaces-like bucket (`fake-s3.ts`) on a clock
 * this test moves a day at a time holds a project's copy, sealed by the runner's real vault through
 * the real S3 adapter; each day the person uses the project, the reaper runs on real SQL, and then
 * the bucket's rule runs. The reaper writes the used project's newest copy onto itself, so the rule
 * counts from that day, and on day 9 the copy opens whole. A copy nobody uses is gone by day 8,
 * which shows the rule is really running. Made-up files only.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import { s3CompatibleDefinition } from "@adapters/blob/s3-compatible/definition";
import {
  fakeS3Bucket,
  fakeS3Credentials,
  fakeS3Region,
  startFakeS3,
} from "@adapters/blob/s3-compatible/tests/fake-s3";
import type { FakeS3 } from "@adapters/blob/s3-compatible/tests/fake-s3";
import { newAgeKeyPair } from "@compose/age";
import { blobSealedObjects, createProjectVault } from "@compose/project-vault";
import {
  commitSnapshot,
  openProject,
  readProject,
  touchProject,
} from "@db/services/compute-projects";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { applyTreeSchema } from "../helpers/living-world";

vi.mock("@compose/production", () => ({
  productionComposition: {
    telemetry: {
      metric: () => undefined,
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
  },
}));

const client = new PGlite();
const database = drizzle(client);
const { sweepCompute } = await import("@agent/lib/compute/reaper");
const { projectRefOf } = await import("@agent/lib/compute/snapshot");

const day = 24 * 3_600_000;
const start = Date.UTC(2026, 10, 11, 9);
/** The bucket's rule, as the cell's bucket is set up: a copy goes 7 days after it was created. */
const lifecycleDays = 7;
let clock = start;
let bucket: FakeS3;
const made: string[] = [];
const keys = newAgeKeyPair();

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  bucket = await startFakeS3({ now: () => clock });
});

afterAll(async () => {
  await bucket.close();
  await client.close();
  for (const path of made.splice(0))
    rmSync(path, { recursive: true, force: true });
});

function folder() {
  const path = mkdtempSync(join(tmpdir(), "oi-lifecycle-"));
  made.push(path);
  return path;
}

async function* once(bytes: Uint8Array) {
  yield bytes;
}

async function collect(stream: AsyncIterable<Uint8Array>) {
  const parts: Uint8Array[] = [];
  for await (const part of stream) parts.push(part);
  return Buffer.concat(parts);
}

function tarOf(root: string) {
  const run = spawnSync("/usr/bin/tar", ["-C", root, "-cf", "-", "."], {
    maxBuffer: 16 * 1024 * 1024,
    env: { NODE_ENV: "test", PATH: "/usr/bin:/bin", COPYFILE_DISABLE: "1" },
  });
  expect(run.status).toBe(0);
  return run.stdout;
}

let people = 0;
async function conversation() {
  people += 1;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: `lifecycle-${String(people)}`,
    market: "in",
    method: "channel_sender",
    syntheticEmail: `lifecycle-${String(people)}@example.invalid`,
  });
  return ensureConversation(database, {
    channel: "telegram",
    providerConversationId: `lifecycle-chat-${String(people)}`,
    userId: identity.userId,
    market: "in",
  });
}

describe("S22 a project used read-only every day, against the bucket's creation-based rule (PO5)", () => {
  it("is still there on day 9, opened whole, while a copy nobody uses is gone by day 8", async () => {
    // The app's store and the runner's vault, both the real S3 adapter on the bucket's clock.
    const store = s3CompatibleDefinition.create({
      env: {
        BLOB_S3_ENDPOINT: bucket.origin,
        BLOB_S3_BUCKET: fakeS3Bucket,
        BLOB_S3_REGION: fakeS3Region,
        BLOB_S3_ACCESS_KEY_ID: fakeS3Credentials.accessKeyId,
        BLOB_S3_SECRET_ACCESS_KEY: fakeS3Credentials.secretAccessKey,
      },
      fetch,
      now: () => clock,
      routeFor: () => ({ model: "none" }),
    });
    const vault = createProjectVault({
      objects: blobSealedObjects(
        store,
        (signal) => ({ market: "in", signal }),
        64 * 1024 * 1024
      ),
      spoolDir: folder(),
      now: () => clock,
    });
    const used = await conversation();
    const project = await openProject(database, {
      conversationId: used,
      ref: projectRefOf(used),
      market: "in",
      now: start,
    });
    const root = folder();
    mkdirSync(join(root, "out"));
    writeFileSync(
      join(root, "out/report.csv"),
      "month,total\n2026-10,4512.25\n"
    );
    const sealed = await vault.seal({
      project: projectRefOf(used),
      generation: 1,
      sealTo: keys.recipient,
      tar: once(tarOf(root)),
      signal: AbortSignal.timeout(30_000),
    });
    await commitSnapshot(database, {
      projectId: project.id,
      baseSnapshotId: null,
      generation: 1,
      objectKey: sealed.snapshot,
      bytes: sealed.bytes,
      unsynced: false,
      at: start,
    });
    // A copy of the same age that nothing uses or refreshes: the rule's own witness.
    const witness = `compute/${"e".repeat(32)}/g1-${"0".repeat(16)}`;
    await store.put(
      witness,
      Uint8Array.of(1, 2, 3),
      { mediaType: "application/octet-stream" },
      { market: "in", signal: AbortSignal.timeout(10_000) }
    );

    let witnessGoneOn: number | undefined;
    /* oxlint-disable eslint/no-await-in-loop -- One day after another, on the bucket's clock. */
    for (let today = 1; today <= 9; today += 1) {
      clock = start + today * day;
      // They open it read-only, as a question about last month's report would.
      await touchProject(database, {
        projectId: project.id,
        at: clock - 3_600_000,
      });
      const swept = await sweepCompute({
        cell: "in-2",
        holder: "agent-1",
        now: clock,
        markets: ["in"],
        reach: { computeFor: () => undefined, storeFor: () => store },
        heldConversations: () => Promise.resolve([]),
      });
      expect(swept.swept).toBe(true);
      // Then the bucket's own rule, which counts from creation, as Spaces runs it overnight.
      const gone = bucket.expireByCreation({
        days: lifecycleDays,
        prefix: "compute/",
      });
      if (gone.includes(witness)) witnessGoneOn ??= today;
      expect(gone).not.toContain(sealed.snapshot);
    }
    /* oxlint-enable eslint/no-await-in-loop */

    // The rule ran: the copy nobody used went on day 7, a week after it was made.
    expect(witnessGoneOn).toBe(lifecycleDays);
    // Day 9: their project and its copy are there, refreshed within the last day.
    expect(await readProject(database, used)).toBeDefined();
    const kept = bucket.objects.get(sealed.snapshot);
    expect(kept).toBeDefined();
    expect(kept?.at).toBeGreaterThanOrEqual(clock - day);
    const plain = await collect(
      await vault.open({
        project: projectRefOf(used),
        snapshot: sealed.snapshot,
        openWith: keys.identity,
        sha256: sealed.sha256,
        signal: AbortSignal.timeout(30_000),
      })
    );
    expect(plain.includes("month,total\n2026-10,4512.25\n")).toBe(true);
  }, 60_000);
});
