/**
 * Batch 4b of the prompt registry, part 3 (design 8; decisions PRG180 to PRG188): the last third of
 * `agent/tools`, by file name (`reservations.ts` to `workspace_files.ts`), takes every tool's words
 * from its seed in `config/prompts/tool/`, but the seven files the acceptance fix round is
 * changing, which move in a later part, and the two workflow tools, which wait on a wrapper an eve
 * build proves (PRG55). The golden test: what eve is handed for each tool, its description and its
 * input's JSON schema with every parameter's text, is byte for byte what the code handed it before
 * the move (`golden/tools-4b3.json`, captured from the code before the swap), both of
 * `hold_tickets`' wordings among them. And each of those words is now its seed's, but the one text
 * named below, which stands in a file other parts' tools share.
 */
import { unregisteredTextLeftIn } from "@tools/oxlint/registry/owners.ts";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type * as Eve from "eve";
import type * as EveTools from "eve/tools";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { promptSeeds } from "@config/prompts/seeds";
import controlPlane from "@config/control-plane";
import { toolEntryOf } from "@core/control-plane/decide";
import { fillTemplate } from "@core/control-plane/registry/fill";
import { proposalIssues } from "@core/control-plane/registry/rules";
import { lockedSentencesOf } from "@core/control-plane/registry/sentences";
import type * as Verticals from "@agent/lib/bookings/verticals";

// No database: a read that cannot connect fails at once and offers everything (decision IC2).
vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

/** Every tool eve is handed while these modules load, as eve is handed it. */
const recorded = vi.hoisted(
  (): { description: string; schema: string }[] => []
);

/**
 * Whether a browser drives a seller's checkout from here: never yet (`ticketHandsHere`, TAT4), so
 * `hold_tickets` is defined with the words that hold nothing. The test loads `tickets.ts` once
 * more with it on, to read the wording kept for when one does.
 */
const handsHere = vi.hoisted(() => ({ on: false }));

vi.mock("@agent/lib/bookings/verticals", async (importOriginal) => ({
  ...(await importOriginal<typeof Verticals>()),
  ticketHandsHere: () => handsHere.on,
}));
vi.mock("eve", async (importOriginal) => ({
  ...(await importOriginal<typeof Eve>()),
  defineDynamic: <T>(definition: T) => definition,
}));
vi.mock("eve/tools", async (importOriginal) => {
  const original = await importOriginal<typeof EveTools>();
  const { z: zod } = await import("zod");
  const standard = zod.object({
    "~standard": zod.object({
      jsonSchema: zod.object({
        input: zod.custom<(options: { target: string }) => object>(
          (value) => value instanceof Function
        ),
      }),
    }),
  });
  return {
    ...original,
    defineDynamic: <T>(definition: T) => definition,
    defineTool: (definition: Parameters<typeof original.defineTool>[0]) => {
      const schema: unknown = definition.inputSchema;
      const emitted = standard.safeParse(schema);
      recorded.push({
        // eve's brand is the description's own string at run time (registry batch 7b, PRG230).
        description: zod.string().parse(definition.description),
        schema: JSON.stringify(
          schema instanceof zod.ZodType
            ? zod.toJSONSchema(schema, { io: "input", unrepresentable: "any" })
            : emitted.success
              ? emitted.data["~standard"].jsonSchema.input({
                  target: "draft-2020-12",
                })
              : (schema ?? null)
        ),
      });
      return original.defineTool(definition);
    },
  };
});

/**
 * The last third of `agent/tools` by file name, but the acceptance fix round's (`tasks.ts`,
 * `triage.ts`, `web_fetch.ts`; with `documents.ts`, `gmail.ts`, `connections.ts` and `pages.ts`
 * from the thirds before, they move in a later part) and the two workflow tools below.
 */
const toolFiles = [
  "reservations",
  "restore_version",
  "rights",
  "schedules",
  "search_messages",
  "send_reaction_gif",
  "set_time_zone",
  "show_page",
  "site_recipes",
  "slack",
  "social",
  "tasks_google",
  "team",
  "teams",
  "tickets",
  "time_at",
  "transcribe_audio",
  "travel_desk",
  "trips",
  "upload_link",
  "vault",
  "voice_replies",
  "web_search",
  "workspace_files",
].map((name) => `agent/tools/${name}.ts`);

/**
 * `run_browser` and `run_code` are eve's `defineWorkflowTool`, whose build reads the default
 * export's first argument as the object holding the `"use workflow"` entry point, so they wait
 * for a `registeredWorkflowTool` an eve build proves, with `fan_out` and `run_job` (PRG55, PRG185).
 */
const workflowTools = ["agent/tools/run_browser.ts", "agent/tools/run_code.ts"];

/**
 * The one parameter text this part leaves where it stands (decision PRG184): `accountField`, on
 * every Google and connected-account tool, Gmail's and Outlook's among them, as part 1 leaves it.
 * It moves with the last part, which holds every reader of it.
 */
const leftInCode = new Map<string, readonly string[]>([
  [
    "agent/lib/google-workspace/accounts.ts",
    ["Their name for the account, when not the default."],
  ],
]);
const leftTexts = [...leftInCode.values()].flat();

const golden = z
  .array(
    z.strictObject({
      id: z.string(),
      description: z.string(),
      schemaSha256: z.string().regex(/^[0-9a-f]{64}$/u),
    })
  )
  .parse(
    JSON.parse(readFileSync("tests/registry/golden/tools-4b3.json", "utf8"))
  );
const goldenIds = [...new Set(golden.map((entry) => entry.id))];

const json = z.json();
type Json = z.infer<typeof json>;

/** Every parameter's text in a JSON schema, in the order the model reads them. */
function parameterTexts(schema: string): string[] {
  const found: string[] = [];
  const walk = (node: Json): void => {
    const list = z.array(json).safeParse(node);
    if (list.success) {
      for (const each of list.data) walk(each);
      return;
    }
    const object = z.record(z.string(), json).safeParse(node);
    if (!object.success) return;
    const said = z.string().safeParse(object.data.description);
    if (said.success) found.push(said.data);
    for (const value of Object.values(object.data)) walk(value);
  };
  walk(json.parse(JSON.parse(schema)));
  return found;
}

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** The registry lint's report, as oxlint's JSON format writes it. */
const lintReport = z.looseObject({
  number_of_files: z.number(),
  diagnostics: z.array(
    z.looseObject({
      filename: z.string(),
      code: z.string(),
      severity: z.string(),
      message: z.string(),
    })
  ),
});

/** What `pnpm lint:registry`'s own config reports on these files, and how many it read. */
function registryLint(files: readonly string[]) {
  const run = spawnSync(
    process.execPath,
    [
      "node_modules/oxlint/bin/oxlint",
      "-c",
      "tools/oxlint/registry/oxlintrc.jsonc",
      "-f",
      "json",
      ...files,
    ],
    { encoding: "utf8" }
  );
  const report = lintReport.parse(JSON.parse(run.stdout));
  return {
    status: run.status,
    read: report.number_of_files,
    diagnostics: report.diagnostics
      .map(({ filename, code, severity, message }) => ({
        filename,
        code,
        severity,
        message,
      }))
      .toSorted((one, other) =>
        `${one.filename} ${one.message}`.localeCompare(
          `${other.filename} ${other.message}`
        )
      ),
  };
}

/** A tool seed by its id, which must exist. */
function seedNamed(id: string) {
  const seed = promptSeeds.find((each) => each.id === id);
  if (seed === undefined) throw new Error(`no seed ${id}`);
  return seed;
}

/** What eve was handed, once each: a description with one schema it was handed with. */
const handed = new Set<string>();
const key = (description: string, schemaSha256: string) =>
  JSON.stringify([description, schemaSha256]);

beforeAll(async () => {
  /* oxlint-disable eslint/no-await-in-loop -- One module at a time, against the eve/tools mock race. */
  for (const file of toolFiles) {
    await import(/* @vite-ignore */ join(process.cwd(), file));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  // tickets.ts again, as a module of its own, with a browser driving the seller's checkout.
  handsHere.on = true;
  await import(
    /* @vite-ignore */ `${join(process.cwd(), "agent/tools/tickets.ts")}?held-here`
  );
  handsHere.on = false;
  for (const record of recorded) {
    handed.add(key(record.description, sha256(record.schema)));
  }
}, 240_000);

describe("batch 4b's last third of agent/tools, moved into the prompt registry", () => {
  it("is handed to eve byte for byte as before the move: every wording's description and JSON schema (the golden test)", () => {
    // 59 seeds, hold_tickets' two wordings among them.
    expect(golden).toHaveLength(59);
    expect(goldenIds).toHaveLength(59);
    // `team.ts` offers batch 4a's `team-folder` (`agent/lib/teams/folder-tool.ts`, PRG50) beside
    // its own, so its module loads with this part's; it is that batch's to hold.
    const elsewhere = new Set(
      promptSeeds
        .filter(
          (seed) =>
            seed.kind === "tool" &&
            !toolFiles.includes(seed.owner.code) &&
            Object.keys(seed.slots).length === 0
        )
        .map((seed) => seed.body)
    );
    const ours = [...handed].filter(
      (each) =>
        !elsewhere.has(
          z.tuple([z.string(), z.string()]).parse(JSON.parse(each))[0]
        )
    );
    expect(ours.toSorted()).toEqual(
      golden
        .map((entry) => key(entry.description, entry.schemaSha256))
        .toSorted()
    );
    expect(handed.size - ours.length).toBe(1);
  });

  it("takes every word from its seeds: each description, and each parameter's text but the one named as left in code", () => {
    const read = goldenIds.map((id) => {
      const seed = seedNamed(id);
      const fill = (text: string) => fillTemplate(text, seed.slots);
      const fromSeed = Object.values(seed.tool?.parameters ?? {}).map(fill);
      const entries = golden.filter((entry) => entry.id === id);
      // The schemas handed with this seed's description, which the case above holds to the golden.
      const inSchema = recorded
        .filter((record) =>
          entries.some(
            (entry) =>
              entry.description === record.description &&
              entry.schemaSha256 === sha256(record.schema)
          )
        )
        .flatMap((record) => parameterTexts(record.schema));
      return {
        id,
        kind: seed.kind,
        slots: Object.keys(seed.slots),
        descriptions: entries.map(() => fill(seed.body)),
        unread: fromSeed.filter((text) => !inSchema.includes(text)),
        notTheSeeds: [...new Set(inSchema)].filter(
          (text) => !fromSeed.includes(text) && !leftTexts.includes(text)
        ),
      };
    });
    expect(read).toEqual(
      goldenIds.map((id) => ({
        id,
        kind: "tool",
        slots: [],
        descriptions: golden
          .filter((entry) => entry.id === id)
          .map((entry) => entry.description),
        unread: [],
        notTheSeeds: [],
      }))
    );
    // The text left in code still stands in the file named for it, and only that one.
    expect(leftTexts).toHaveLength(1);
    for (const [file, texts] of leftInCode) {
      const source = readFileSync(file, "utf8").replaceAll(/\s+/gu, " ");
      for (const text of texts) {
        expect(source).toContain(text);
      }
    }
  });

  it("keeps hold_tickets' words for when a browser holds the seats, which nothing serves yet, with the same parameters' words", () => {
    const served = seedNamed("tool/hold-tickets");
    const heldHere = seedNamed("tool/hold-tickets.held-here");
    expect(heldHere.tool).toEqual(served.tool);
    expect(heldHere.body).toMatch(/^Hold seats for a show from find_events/u);
    expect(served.body).toMatch(/nothing is held from here yet\.$/u);
  });

  it("is a seed apiece, and a tool that can do what cannot be undone is a safety seed, whose words a row cannot change", () => {
    const classes = goldenIds.map((id) => {
      // A wording's seed is `tool/<name>.<wording>`, its tool `<name>`, in snake case or as it is.
      const name = id.slice("tool/".length).split(".")[0] ?? "";
      const entry =
        toolEntryOf(controlPlane, name.replaceAll("-", "_")) ??
        toolEntryOf(controlPlane, name);
      return {
        id,
        listed: entry !== undefined,
        ownedInThePart: toolFiles.includes(seedNamed(id).owner.code),
        class: seedNamed(id).class,
        expected:
          entry?.effectClass === "irreversible" ? "safety" : "behaviour",
      };
    });
    expect(
      classes.filter(
        (each) =>
          !each.listed || !each.ownedInThePart || each.class !== each.expected
      )
    ).toEqual([]);
    expect(
      classes.filter((each) => each.class === "safety").map((each) => each.id)
    ).toEqual([
      "tool/manage-table",
      "tool/delete-everything",
      "tool/slack-post",
      "tool/linkedin-post",
      "tool/google-tasks-delete",
      "tool/team-leave",
      "tool/team-disconnect",
      "tool/teams-post",
      "tool/buy-tickets",
      "tool/cancel-tickets",
      "tool/manage-trip",
    ]);
  });

  // PRG53 holds here too: in a behaviour-class tool seed every sentence is locked, and none of
  // these marks one tunable, so no row may change a word of any of them.
  it("locks every sentence of each behaviour-class seed, and marks none tunable", () => {
    const behaviour = goldenIds
      .map(seedNamed)
      .filter((seed) => seed.class === "behaviour");
    expect(behaviour).toHaveLength(48);
    for (const seed of behaviour) {
      expect(seed.tunable).toEqual([]);
      expect(proposalIssues({ seed, candidate: { ...seed } })).toEqual([]);
      expect(lockedSentencesOf(seed).length).toBeGreaterThan(0);
    }
    // A reworded sentence of a reminder's words is refused, as any locked sentence is.
    const seed = seedNamed("tool/schedules-create");
    const from =
      "Then say each back in one line: when it goes and any condition.";
    expect(seed.body).toContain(from);
    const issues = proposalIssues({
      seed,
      candidate: { ...seed, body: seed.body.replace(from, "Say it is set.") },
    }).join("\n");
    expect(issues).toContain("only a sentence the seed marks tunable");
  });

  it("leaves no tool of the part defined on eve directly and no parameter's words written in its code", () => {
    const written: string[] = [];
    for (const file of toolFiles) {
      const source = readFileSync(file, "utf8");
      if (/\bdefineTool\b/u.test(source)) written.push(`${file}: defineTool`);
      for (const _ of source.match(/\.describe\(\s*["'`]/gu) ?? []) {
        written.push(`${file}: a written .describe`);
      }
      if (/^\s*description:\s*["'`]/mu.test(source)) {
        written.push(`${file}: a written description`);
      }
    }
    // The finder's fields `workspace_files` reads hold no words of their own in pure `core/`.
    if (
      /\.describe\(/u.test(readFileSync("core/compute/workspace.ts", "utf8"))
    ) {
      written.push("core/compute/workspace.ts: a written .describe");
    }
    expect(written).toEqual([]);
  });

  it("names the two workflow tools that wait for a wrapper an eve build proves, still on eve's defineWorkflowTool", () => {
    for (const file of workflowTools) {
      expect(readFileSync(file, "utf8")).toMatch(
        /^export default defineWorkflowTool\(\{$/mu
      );
    }
  });

  // The third's three other files, `tasks.ts`, `triage.ts` and `web_fetch.ts`, are the acceptance
  // fix round's until a later part moves them (PRG184), and hold 20 of the third's 21 warnings
  // (PRG188), so this holds the 26 files this part owns.
  it("leaves the registry lint nothing in the 26 files the part owns, run_code's files text excused by name as it waits with its tool (PRG185, PRG211)", () => {
    const owned = [...toolFiles, ...workflowTools];
    expect(owned).toHaveLength(26);
    expect(registryLint(owned)).toEqual({
      status: 0,
      read: 26,
      diagnostics: [],
    });
    // The one text left, named in the rule's list of what is left, with its row.
    expect(unregisteredTextLeftIn("agent/tools/run_code.ts")).toMatchObject({
      row: "PRG185",
    });
    expect(
      unregisteredTextLeftIn("agent/tools/run_code.ts")?.describes
    ).toHaveLength(1);
  }, 60_000);
});
