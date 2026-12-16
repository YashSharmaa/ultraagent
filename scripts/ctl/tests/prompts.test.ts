/**
 * `pnpm ctl prompt` (batch 0, the registry design's D1 step 1): one artifact taken end to end on real SQL, from a
 * proposal to what the cached source serves, each change with its audit row and its ledger row in
 * the same transaction, and each refusal the rules make.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openRegistrySource } from "@compose/registry-source";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { promptSeeds } from "@config/prompts/seeds";
import { parseSeedFile } from "@core/control-plane/registry/seed";
import { auditEvents } from "@db/schema/audit";
import {
  promptActive,
  promptApprovals,
  promptAudit,
  promptVersions,
} from "@db/schema/registry";
import { readRegistryRows } from "@db/services/registry-read";
import { runCtl } from "../commands";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-25T12:00:00Z");
const keys = new Map([
  ["AUDIT_MASTER_KEY", Buffer.alloc(32, 1).toString("base64")],
  ["AUDIT_SIGNING_KEY", Buffer.alloc(32, 2).toString("base64")],
]);
const id = "question/signs-as-them";
const folder = mkdtempSync(path.join(tmpdir(), "prompt-registry-"));
const seed = promptSeeds.find((entry) => entry.id === id);
const seedText = (
  await import("@config/prompts/manifest")
).promptSeedFiles.find((file) => file.path === `${id}.md`)?.text;

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(promptActive);
  await database.delete(promptApprovals);
  await database.delete(promptVersions);
  await database.delete(promptAudit);
});

afterAll(async () => {
  await client.close();
});

async function run(
  args: readonly string[],
  options: {
    readonly actor?: string;
    readonly env?: Record<string, string>;
  } = {}
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(args, {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: (name) => options.env?.[name] ?? keys.get(name),
    production: false,
    actor: options.actor ?? "yash",
    database,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now: () => now,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function candidate(name: string, change: (text: string) => string) {
  if (seedText === undefined) throw new Error("The seed is missing.");
  const file = path.join(folder, `${name}.md`);
  writeFileSync(file, change(seedText));
  return file;
}

const clearer = (text: string) =>
  text.replace(
    "Is the letter or message in `draft` one that the person in `person_asked` will sign and send under their own name?",
    "Will the person in `person_asked` sign the letter or message in `draft` and send it under their own name?"
  );

const reason = ["--reason", "A clearer question"];

describe("pnpm ctl prompt", () => {
  it("lists every seed with what serves where", async () => {
    const listed = await run(["prompt", "list"]);
    expect(listed.code).toBe(0);
    expect(listed.out).toContain(`${id}  question, tunable, seed v1`);
    expect(listed.out).toContain("the seed everywhere");
  });

  it("takes one version from a proposal to serving, each step on the record", async () => {
    const proposed = await run([
      "prompt",
      "propose",
      id,
      "--file",
      candidate("clearer", clearer),
      ...reason,
    ]);
    expect(proposed.code).toBe(0);
    expect(proposed.out).toContain(`${id}@2 proposed`);

    // Nothing serves before an approval.
    const early = await run(["prompt", "activate", `${id}@2`, ...reason]);
    expect(early.code).toBe(1);
    expect(early.err).toContain("Nobody has approved it");

    expect((await run(["prompt", "approve", `${id}@2`, ...reason])).code).toBe(
      0
    );
    const activated = await run([
      "prompt",
      "activate",
      `${id}@2`,
      "--population",
      "founder",
      ...reason,
    ]);
    expect(activated.err).toBe("");
    expect(activated.code).toBe(0);
    expect(activated.out).toContain("serves at population:founder");

    // What a running process reads within its refresh.
    const source = openRegistrySource({
      seeds: promptSeeds,
      readEnvOverrides: () => undefined,
      readRows: () => readRegistryRows(database),
      now: () => now,
    });
    const founders = (await source.snapshot()).view({ population: "founder" });
    expect(founders.artifact(id)).toMatchObject({
      version: 2,
      status: "active",
    });
    expect(founders.question(id).prompt.text).toContain(
      "Will the person in `person_asked` sign"
    );
    expect(
      (await source.snapshot()).view({ population: "public" }).artifact(id)
        .status
    ).toBe("seed");

    const audit = await database
      .select()
      .from(promptAudit)
      .where(eq(promptAudit.artifactId, id));
    expect(audit.map((row) => row.action).toSorted()).toEqual([
      "activated",
      "approved",
      "proposed",
    ]);
    const ledger = await database
      .select({ type: auditEvents.type })
      .from(auditEvents)
      .where(like(auditEvents.type, "registry.%"));
    expect(ledger.map((row) => row.type)).toEqual(
      expect.arrayContaining([
        "registry.proposed",
        "registry.approved",
        "registry.activated",
      ])
    );

    const diff = await run(["prompt", "diff", id]);
    expect(diff.out).toContain("- Is the letter or message");
    expect(diff.out).toContain("+ Will the person");

    const killed = await run(["prompt", "kill", id, ...reason]);
    expect(killed.code).toBe(0);
    await source.refresh();
    expect(
      (await source.snapshot()).view({ population: "founder" }).artifact(id)
        .status
    ).toBe("killed");

    const back = await run([
      "prompt",
      "rollback",
      id,
      "--population",
      "founder",
      ...reason,
    ]);
    expect(back.code).toBe(0);
    const shown = await run(["prompt", "show", id]);
    expect(shown.out).toContain("v2");
    expect(shown.out).toContain("killed");
  });

  it("refuses a wording that changes a threshold, a slot or the question's id", async () => {
    const moved = await run([
      "prompt",
      "propose",
      id,
      "--file",
      candidate("threshold", (text) =>
        text.replace('"value": 0.7', '"value": 0.5')
      ),
      ...reason,
    ]);
    expect(moved.code).toBe(1);
    expect(moved.err).toContain("the registry design's D9");
    const renamed = await run([
      "prompt",
      "propose",
      id,
      "--file",
      candidate("renamed", (text) =>
        text.replace('"questionId": "signs_as_them"', '"questionId": "other"')
      ),
      ...reason,
    ]);
    expect(renamed.code).toBe(1);
    expect(await database.select().from(promptVersions)).toHaveLength(0);
  });

  it("refuses an id with no seed, a file for another id, and a change with no reason", async () => {
    expect((await run(["prompt", "show", "question/nothing"])).code).toBe(1);
    const other = await run([
      "prompt",
      "propose",
      id,
      "--file",
      candidate("other-id", (text) =>
        text.replace(`"id": "${id}"`, '"id": "question/other"')
      ),
      ...reason,
    ]);
    expect(other.code).toBe(1);
    expect(
      (
        await run([
          "prompt",
          "propose",
          id,
          "--file",
          candidate("no-reason", clearer),
        ])
      ).code
    ).toBe(2);
  });

  it("will not activate what the env kills, and says so", async () => {
    await run([
      "prompt",
      "propose",
      id,
      "--file",
      candidate("clearer-2", clearer),
      ...reason,
    ]);
    await run(["prompt", "approve", `${id}@2`, ...reason]);
    const refused = await run(["prompt", "activate", `${id}@2`, ...reason], {
      env: {
        CONTROL_PLANE_OVERRIDES: JSON.stringify({ [`registry.${id}`]: "seed" }),
      },
    });
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("CONTROL_PLANE_OVERRIDES kills it");
  });

  it("records the seed a version was proposed against, so a deploy below its number still retires it", async () => {
    if (!seed) throw new Error("The seed is missing.");
    const first = await run([
      "prompt",
      "propose",
      id,
      "--file",
      candidate("numbered-first", clearer),
      ...reason,
    ]);
    expect(first.code).toBe(0);
    const second = await run([
      "prompt",
      "propose",
      id,
      "--file",
      candidate("numbered-second", (text) =>
        clearer(text).replace("own name?", "own name, alone?")
      ),
      ...reason,
    ]);
    expect(second.code).toBe(0);
    expect((await run(["prompt", "approve", `${id}@3`, ...reason])).code).toBe(
      0
    );
    expect((await run(["prompt", "activate", `${id}@3`, ...reason])).code).toBe(
      0
    );
    const stored = await database
      .select()
      .from(promptVersions)
      .where(eq(promptVersions.artifactId, id));
    expect(
      stored
        .toSorted((left, right) => left.version - right.version)
        .map((row) => [row.version, row.seedVersion, row.seedDigest])
    ).toEqual([
      [2, seed.version, seed.digest],
      [3, seed.version, seed.digest],
    ]);

    // A reviewed deploy rewrites the seed and raises it to v2, below the serving row's v3.
    if (seedText === undefined) throw new Error("The seed is missing.");
    const parsed = parseSeedFile(
      seedText
        .replace('"version": 1', '"version": 2')
        .replace(
          "Is the letter or message in `draft` one that",
          "Is the letter or message in `draft` a text that"
        )
    );
    if (!parsed.ok) throw new Error(parsed.issues.join(" "));
    const deployed = parsed.seed;
    const source = openRegistrySource({
      seeds: [deployed],
      readEnvOverrides: () => undefined,
      readRows: () => readRegistryRows(database),
      now: () => now,
    });
    const snapshot = await source.snapshot();
    expect(snapshot.view().artifact(id)).toMatchObject({
      status: "seed",
      version: 2,
    });
    expect(snapshot.view().question(id).prompt.text).toBe(deployed.body);
    expect(snapshot.issues.join("\n")).toContain("a deploy has superseded it");
  });

  it("has the seed the question was written with", () => {
    expect(seed?.class).toBe("tunable");
  });

  // PRG118 and PRG119: the console's founder forms call the same changes, so a command is held to
  // the same two-person rule, and never names its operator as a founder on the console is named.
  it("will not name its operator as a founder's console name", async () => {
    const posing = await run(
      [
        "prompt",
        "propose",
        id,
        "--file",
        candidate("posing", clearer),
        ...reason,
      ],
      { actor: "founder:0123456789abcdef" }
    );
    expect(posing.code).toBe(1);
    expect(posing.err).toContain("console name");
    expect(await database.select().from(promptVersions)).toHaveLength(0);
  });

  it("lets only the proposer approve alone", async () => {
    await run([
      "prompt",
      "propose",
      id,
      "--file",
      candidate("alone", clearer),
      ...reason,
    ]);
    const claimed = await run(
      ["prompt", "approve", `${id}@2`, "--solo", ...reason],
      { actor: "dhruv" }
    );
    expect(claimed.code).toBe(1);
    expect(claimed.err).toContain("for the founder who proposed it");
    expect(await database.select().from(promptApprovals)).toHaveLength(0);
    expect(
      (await run(["prompt", "approve", `${id}@2`, "--solo", ...reason])).code
    ).toBe(0);
  });
});
