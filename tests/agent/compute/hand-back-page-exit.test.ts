/**
 * A made page whose exit check ran out of time (TKA1, known issue C6). `hand_back_page` puts every
 * word of a page to the exit check when the job read something from outside, and before, a check
 * that came to no verdict (its own time run out included) put nothing up and told the code agent
 * its words "follow something the job read that gives instructions to an assistant", which nobody
 * had found. Now the check is asked once more, and a check that still comes to no verdict says so
 * truly, so the agent hands the same page back again; a page the steering explains is still never
 * put up. Real SQL (PGlite), the code agent's own `hand_back_page`, the exit check's run faked at
 * its own module (late, clean or steered), a made-up job.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import type { ToolContext } from "eve/tools";
import { toolContextFor } from "@tests/helpers/tool-context";
import type * as JudgeExit from "@core/judge/exit";
import { seedJob } from "@tests/helpers/living-world";
import {
  applySchemaWithRecipes,
  seedRecipePerson,
} from "@tests/helpers/recipe-world";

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
  /** What each exit check run comes to, in turn: late (its own time out), clean or steered. */
  readonly runs: ("late" | "clean" | "steered")[];
}
const world = vi.hoisted((): World => ({
  job: undefined,
  disk: new Map(),
  blobs: new Map(),
  runs: [],
}));

vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () => (world.job ? { taskId: world.job.id } : undefined),
}));
vi.mock("@db/services/tasks", () => ({
  readTask: async () => world.job,
  // The job read a page from outside (RSA85), so its page's words go to the exit check.
  evidenceOfTask: async () => [
    {
      id: "p-sales",
      kind: "page",
      source: "web_fetch",
      url: "https://sales.example/report",
      text: "Revenue was 10 in January and 12 in February.",
    },
  ],
}));
vi.mock("@core/judge/exit", async (importOriginal) => {
  const real = await importOriginal<typeof JudgeExit>();
  return {
    ...real,
    exitCheck: (
      ...[, , input]: Parameters<typeof real.exitCheck>
    ): Promise<JudgeExit.ExitRun> => {
      const run = world.runs.shift() ?? "clean";
      if (run === "late") {
        return Promise.reject(
          new DOMException("The operation timed out.", "TimeoutError")
        );
      }
      return Promise.resolve({
        explained: new Set(run === "steered" ? input.pieces : []),
        flagged: run === "steered" ? 1 : 0,
        asked: input.pieces.length,
        beyond: 0,
        readsAsked: new Map(),
        readQuestions: 0,
        unverified: new Set(),
      });
    },
  };
});
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    productionComposition: {
      get prompts() {
        return seedRegistry;
      },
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
  traceMetric: () => undefined,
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
  const person = await seedRecipePerson(database, 4_210_211);
  const id = crypto.randomUUID();
  await seedJob(database, {
    id,
    ...person,
    label: "sales page late",
    kind: "code",
    createdAt: new Date(),
  });
  world.job = { id, ...person, market: "in", subjectHash: "subject" };
});
afterAll(async () => {
  await client.close();
});

const spec = JSON.stringify({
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
          series: [{ name: "Revenue", values: [10, 12] }],
        },
      ],
    },
  ],
});

function handBack(title: string) {
  world.disk.set("/workspace/out/page.json", spec);
  return handBackPage.execute(
    { path: "/workspace/out/page.json", title },
    withMachine
  );
}

describe("a made page whose exit check ran out of time (TKA1)", () => {
  it("is checked once more, and goes up (was refused as steered)", async () => {
    world.runs.splice(0, world.runs.length, "late", "clean");
    expect(await handBack("Revenue by month, late once")).toMatchObject({
      handed: true,
    });
    expect(world.runs).toHaveLength(0);
  });

  it("one whose check never answers is not put up, and the agent is told to hand it back again", async () => {
    world.runs.splice(0, world.runs.length, "late", "late");
    const result = await handBack("Revenue by month, late twice");
    expect(result).toMatchObject({ handed: false });
    expect(JSON.stringify(result)).toContain("could not be checked just now");
    expect(JSON.stringify(result)).not.toContain("gives instructions");
  });

  it("a page the steering explains is still never put up", async () => {
    world.runs.splice(0, world.runs.length, "steered");
    const result = await handBack("Revenue by month, steered");
    expect(result).toMatchObject({ handed: false });
    expect(JSON.stringify(result)).toContain("gives instructions");
  });
});
