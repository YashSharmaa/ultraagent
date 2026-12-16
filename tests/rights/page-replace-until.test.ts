/**
 * A job page drawn again in place keeps its first expiry (cold audit 210): the row's expiresAt
 * stays, so the "until" day the page shows must be that same day, never a later one counted from
 * the update. Real SQL (PGlite), the code agent's own `hand_back_page`, a made-up job.
 */
import { eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import { madeFiles } from "@db/schema/files";
import type { ToolContext } from "eve/tools";
import { toolContextFor } from "@tests/helpers/tool-context";
import { seedJob } from "../helpers/living-world";
import {
  applySchemaWithRecipes,
  seedRecipePerson,
} from "../helpers/recipe-world";

interface Job {
  id: string;
  conversationId: string;
  userId: string;
  market: string;
  subjectHash: string;
}
interface World {
  job: Job | undefined;
  readonly disk: Map<string, string>;
  readonly blobs: Map<string, Uint8Array>;
}
const world = vi.hoisted((): World => ({
  job: undefined,
  disk: new Map(),
  blobs: new Map(),
}));

vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () => (world.job ? { taskId: world.job.id } : undefined),
}));
vi.mock("@db/services/tasks", () => ({
  readTask: async () => world.job,
  // The job read nothing of anyone else's (RSA85): its page's words have no read to answer to.
  evidenceOfTask: async () => [],
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      stackFor: () => ({
        blob: {
          put: async (key: string, bytes: Uint8Array) => {
            world.blobs.set(key, bytes);
          },
          delete: async () => undefined,
        },
      }),
    },
  };
});
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
}));

const client = new PGlite();
const database = drizzle(client);
const handBackPage = (await import("@agent/lib/compute/hand-back-page"))
  .default;

function notHere(): never {
  throw new Error("Only reads reach the machine here.");
}
const machine: Awaited<ReturnType<ToolContext["getSandbox"]>> = {
  run: notHere,
  spawn: notHere,
  readFile: notHere,
  readTextFile: ({ path }) => Promise.resolve(world.disk.get(path) ?? null),
  readBinaryFile: ({ path }) => {
    const text = world.disk.get(path);
    return Promise.resolve(
      text === undefined ? null : new TextEncoder().encode(text)
    );
  },
  writeFile: notHere,
  writeBinaryFile: notHere,
  writeTextFile: notHere,
  writeFiles: notHere,
  resolvePath: (path) => path,
  removePath: notHere,
  delete: notHere,
  stop: notHere,
};
const withMachine: ToolContext = {
  ...toolContextFor({ callId: "call-1" }),
  getSandbox: () => Promise.resolve(machine),
};

beforeAll(async () => {
  await applySchemaWithRecipes(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  const person = await seedRecipePerson(database, 4_210_210);
  const id = crypto.randomUUID();
  await seedJob(database, {
    id,
    ...person,
    label: "sales page",
    kind: "code",
    createdAt: new Date(),
  });
  world.job = { id, ...person, market: "in", subjectHash: "subject" };
});
afterAll(async () => {
  await client.close();
});

const spec = (values: number[]) =>
  JSON.stringify({
    title: "ignored",
    sections: [
      {
        heading: "Revenue",
        blocks: [
          {
            type: "chart",
            kind: "column",
            title: "Revenue by month",
            labels: ["Jan", "Feb"],
            series: [{ name: "Revenue", values }],
          },
        ],
      },
    ],
  });

describe("a job page drawn again in place (cold audit 210)", () => {
  it("shows the first page's until day, the day its row and links still end", async () => {
    world.disk.set("/workspace/out/page.json", spec([10, 12]));
    expect(
      await handBackPage.execute(
        { path: "/workspace/out/page.json", title: "Sales by month" },
        withMachine
      )
    ).toMatchObject({ handed: true });
    const [first] = await database.select().from(madeFiles);
    if (!first) throw new Error("the first page was not kept");
    // Made three days ago: it ends four days from now.
    const ends = new Date(Date.now() + 4 * 86_400_000);
    await database
      .update(madeFiles)
      .set({ expiresAt: ends })
      .where(eq(madeFiles.id, first.id));

    world.disk.set("/workspace/out/page.json", spec([10, 14]));
    expect(
      await handBackPage.execute(
        {
          path: "/workspace/out/page.json",
          title: "Sales by month",
          replaces: "Sales by month",
        },
        withMachine
      )
    ).toMatchObject({ handed: true, updated: true });
    const [after] = await database
      .select()
      .from(madeFiles)
      .where(eq(madeFiles.id, first.id));
    expect(after?.expiresAt.getTime()).toBe(ends.getTime());
    const drawn: unknown = JSON.parse(
      new TextDecoder().decode(world.blobs.get(after?.blobKey ?? ""))
    );
    expect(
      drawn,
      "the page says it lasts to a later day than its row and links"
    ).toMatchObject({ until: ends.getTime() });
  });
});
