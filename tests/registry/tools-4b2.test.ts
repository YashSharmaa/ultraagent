/**
 * Batch 4b of the prompt registry, part 2 (design 8; decisions PRG170 to PRG179): the middle third
 * of `agent/tools`, by file name (`github.ts` to `report_outcome.ts`, 25 files with a tool of their
 * own; `gmail.ts` and `pages.ts` move in a later part), takes every tool's words from its seed in
 * `config/prompts/tool/`. The golden test: what eve is handed for each tool these files define, its
 * description and its input's JSON schema with every parameter's text, is byte for byte what the
 * code handed it before the move (`golden/tools-4b2.json`, captured from the code before the swap),
 * every wording of a tool among them. And each of those words is now its seed's, but the texts
 * named below, which stand in files other parts' tools share or in pure `core/`.
 */
import { unregisteredTextLeftIn } from "@tools/oxlint/registry/owners.ts";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type * as Eve from "eve";
import type * as EveTools from "eve/tools";
import { RuleTester } from "oxlint/plugins-dev";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { promptSeeds } from "@config/prompts/seeds";
import { madeVideo } from "@config/settings";
import controlPlane from "@config/control-plane";
import { toolEntryOf } from "@core/control-plane/decide";
import { fillTemplate } from "@core/control-plane/registry/fill";
import { proposalIssues } from "@core/control-plane/registry/rules";
import { lockedSentencesOf } from "@core/control-plane/registry/sentences";
import { noUnregisteredModelTextRule } from "@tools/oxlint/registry/rules/no-unregistered-model-text.ts";

// No database: a read that cannot connect fails at once and offers everything (decision IC2).
vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

/**
 * Every tool eve is handed while these modules load, as eve is handed it, with the file that
 * defined it: the first file of ours on the call's stack past the registry's own `registeredTool`.
 * A module these files import may define tools of its own (another part's, or batch 4a's); the
 * file keeps them apart.
 */
const recorded = vi.hoisted(
  (): { file: string; description: string; schema: string }[] => []
);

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
  const root = `${process.cwd()}/`;
  /** A stack line's file, as a path from the repository's root, where it is one of ours. */
  const fileOf = (line: string) => {
    const at = line.indexOf(root);
    if (at === -1) return [];
    const path = /^[^:)\s]+\.ts/u.exec(line.slice(at + root.length))?.[0];
    return path === undefined ||
      path.startsWith("node_modules/") ||
      path.startsWith("tests/") ||
      path === "agent/lib/registry/define.ts"
      ? []
      : [path];
  };
  return {
    ...original,
    defineDynamic: <T>(definition: T) => definition,
    defineTool: (definition: Parameters<typeof original.defineTool>[0]) => {
      const schema: unknown = definition.inputSchema;
      const emitted = standard.safeParse(schema);
      const [file = ""] = (new Error().stack ?? "").split("\n").flatMap(fileOf);
      recorded.push({
        file,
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
 * The middle third of `agent/tools` by file name, `github.ts` to `report_outcome.ts`, each file
 * that defines a tool of its own: not `gmail.ts` and `pages.ts`, which the acceptance-run fixes are
 * changing and a later part moves, nor `meeting_digest.ts` and `orders.ts`, which hand on batch
 * 4a's tools (`agent/lib/teams/digest-tool.ts`, `agent/lib/orders/tools.ts`, PRG53).
 */
const toolFiles = [
  "github",
  "groups",
  "investors",
  "linear",
  "live_view",
  "look_at_video",
  "make_video",
  "marketing",
  "meeting_notes",
  "memory_page",
  "money",
  "monitors",
  "notion",
  "outlook",
  "pay_mandates",
  "pay",
  "pdf_form",
  "people-links",
  "people-send",
  "purchases",
  "read_parked",
  "recipes",
  "replies",
  "report_findings",
  "report_outcome",
].map((name) => `agent/tools/${name}.ts`);

/**
 * Parameter texts this part leaves where they stand, each for a reason (decision PRG174): a file
 * another part's tools read too, which moves with the part that holds every reader, as batch 4b's
 * first part leaves the same texts, or a pure module that cannot read the registry.
 */
const leftInCode = new Map<string, readonly string[]>([
  [
    // `meetingTimesSchema`, which Google Calendar's find-times (part 1) reads too.
    "agent/lib/work/schedule.ts",
    [
      "Their IANA time zone, such as America/Los_Angeles for San Francisco. Leave it out for the person themselves.",
      '"mine" for the person, "shared" for a calendar they can see by its email, "unseen" for anyone else, such as someone at another company.',
      "A time someone proposed, as an instant with its offset: \"Thursday 9am your time\" in a mail to the person is 9:00 on the person's own clock. It is said back on everyone's clock and checked, instead of finding slots.",
    ],
  ],
  [
    // `calendarEventSchema`'s `videoLink`, which Google Calendar's create-event (part 1) reads too.
    "agent/lib/google-workspace/calendar.ts",
    [
      "True to give it a video call the calendar makes itself: a Google Meet link on Google, a Teams link on Outlook. Say so in the invite.",
    ],
  ],
  [
    // `reportOutcomeSchema`, pure `core/`, which cannot read the registry.
    "core/orchestration/routine.ts",
    [
      "What they read, written to them, for update and needs_you. Empty for no_update.",
      "Each checkable fact in message, one per line, as it was read: a rate, a time, a name, a price.",
      "What the next run should compare against: the values you read and anything already told them. Left out, the last state stays.",
    ],
  ],
]);
const leftTexts = [...leftInCode.values()].flat();

/**
 * Whether `pnpm lint:registry` names a file's texts left in code, as PRG174's known issue says: its
 * rule reads a parameter's words written in code only in files under `agent/`, so it names the four
 * there and not the routine's three in pure `core/`. The walk does not reach those three either
 * (`report_outcome` is a scheduled run's tool), so this list alone names them. The last describe
 * below runs the rule on the three files as they stand and holds the known issue's words to it.
 */
const namedByTheLint = (file: string) => file.startsWith("agent/");

/** The code-era words of a tool whose seed takes `{{name}}` as a placeholder (PRG173). */
const placeAsWritten = { name: "{{name}}" };

/** The values a seed's slots take where the tool is defined: settings, and PRG173's placeholder. */
const slotValues = new Map<string, Readonly<Record<string, string | number>>>([
  ["tool/make-video.sound", { max_effects: madeVideo.sound.maxEffects }],
  ["tool/make-video.sound-asked", { max_effects: madeVideo.sound.maxEffects }],
  ["tool/people-say", placeAsWritten],
  ["tool/people-send", placeAsWritten],
]);

const golden = z
  .array(
    z.strictObject({
      id: z.string(),
      description: z.string(),
      schemaSha256: z.string().regex(/^[0-9a-f]{64}$/u),
    })
  )
  .parse(
    JSON.parse(readFileSync("tests/registry/golden/tools-4b2.json", "utf8"))
  );
const goldenIds = [...new Set(golden.map((entry) => entry.id))];

/** Every seed of this part: the golden's, and the one wording no capture reaches. */
const partIds = [...goldenIds, "tool/make-video.sound-asked"];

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

/** A tool seed by its id, which must exist. */
function seedNamed(id: string) {
  const seed = promptSeeds.find((each) => each.id === id);
  if (seed === undefined) throw new Error(`no seed ${id}`);
  return seed;
}

/** What eve was handed from this part's files, once each: a description with its schema. */
const handed = new Set<string>();
const key = (description: string, schemaSha256: string) =>
  JSON.stringify([description, schemaSha256]);
const fromThisPart = () =>
  recorded.filter((record) => toolFiles.includes(record.file));

beforeAll(async () => {
  /* oxlint-disable eslint/no-await-in-loop -- One module at a time, against the eve/tools mock race. */
  for (const file of toolFiles) {
    await import(/* @vite-ignore */ join(process.cwd(), file));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  for (const record of fromThisPart()) {
    handed.add(key(record.description, sha256(record.schema)));
  }
}, 240_000);

describe("batch 4b's middle third of agent/tools, moved into the prompt registry", () => {
  it("is handed to eve byte for byte as before the move: every wording's description and JSON schema (the golden test)", () => {
    // 109 definitions as the modules load, split_bill's twice (in a group, in their chat) with the
    // same words and schema: 108 pairs, one per seed the capture reached but linear-search's two
    // (below). monitors-create's entry
    // holds v0.33.20's words and schema, merged in (PRG297, PRG309): an email watch by subject with
    // pull, and the patterns its schema no longer carries. `github-list` is the held-out round's
    // second check's (OWN81). linear-search is two wordings of one seed: a person's own turn's, as
    // before OWN81 byte for byte, and a routine's and a job's worker's, with its cycle and project
    // (OWN81, OWN148).
    expect(fromThisPart()).toHaveLength(109);
    expect(golden).toHaveLength(108);
    expect(goldenIds).toHaveLength(107);
    // Each file defines what it defined before: no tool of theirs is defined anywhere else.
    expect(
      [...new Set(fromThisPart().map((record) => record.file))].toSorted()
    ).toEqual(toolFiles.toSorted());
    expect([...handed].toSorted()).toEqual(
      golden
        .map((entry) => key(entry.description, entry.schemaSha256))
        .toSorted()
    );
  });

  it("takes every word from its seeds: each description, and each parameter's text but those named as left in code", () => {
    const read = goldenIds.map((id) => {
      const seed = seedNamed(id);
      const values = slotValues.get(id) ?? {};
      const fill = (text: string) => fillTemplate(text, seed.slots, values);
      const fromSeed = Object.values(seed.tool?.parameters ?? {}).map(fill);
      const entries = golden.filter((entry) => entry.id === id);
      // The schemas handed with this seed's description, which the case above holds to the golden.
      const inSchema = fromThisPart()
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
        descriptions: golden
          .filter((entry) => entry.id === id)
          .map((entry) => entry.description),
        unread: [],
        notTheSeeds: [],
      }))
    );
    // Each text left in code still stands in the file named for it, and only those 7.
    expect(leftTexts).toHaveLength(7);
    for (const [file, texts] of leftInCode) {
      const source = readFileSync(file, "utf8").replaceAll(/\s+/gu, " ");
      for (const text of texts) {
        expect(source).toContain(text.slice(0, 30));
      }
    }
  });

  it("keeps make_video's words for sound only when asked, which no capture reaches while sound comes by default, as the code wrote them", () => {
    const asked = seedNamed("tool/make-video.sound-asked");
    const sound = seedNamed("tool/make-video.sound");
    expect(madeVideo.sound.byDefault).toBe(true);
    // The code's words for a market that adds sound only when asked, with its setting in place.
    expect(
      fillTemplate(asked.body, asked.slots, slotValues.get(asked.id))
    ).toBe(
      `Make a short vertical video of their kept photos with a narration you write, captions and an AI label, and send it. Music or up to ${String(madeVideo.sound.maxEffects)} sound effects only when they ask, described only by the sound. Leave music out when they say no music, and use what they ask for ('add rain and soft piano' is effects [{sound: steady light rain on a window, whole: true}] and music 'soft solo piano, calm').`
    );
    expect(asked.tool).toEqual(sound.tool);
    expect(asked.slots).toEqual({ max_effects: "number" });
    expect(sound.slots).toEqual({ max_effects: "number" });
    // The number is the setting's, never a word: a string in its place is refused.
    expect(() =>
      fillTemplate(sound.body, sound.slots, { max_effects: "three" })
    ).toThrow("takes a number");
  });

  // PRG173: people-say's and people-send's words carried `{{name}}` unfilled before the move, and
  // the model read it so; the seed keeps those bytes and nothing else can take the slot's place.
  it("keeps people-say's and people-send's unfilled `{{name}}` byte for byte, and refuses any other word in its place", () => {
    for (const id of ["tool/people-say", "tool/people-send"]) {
      const seed = seedNamed(id);
      expect(seed.slots).toEqual({ name: { enum: ["{{name}}"] } });
      const filled = fillTemplate(seed.body, seed.slots, placeAsWritten);
      expect(filled).toBe(seed.body);
      expect(filled).toContain("connected to on {{name}}");
      expect(() =>
        fillTemplate(seed.body, seed.slots, {
          name: controlPlane.product.name,
        })
      ).toThrow("takes one of");
    }
  });

  it("is a seed apiece, and a tool that can do what cannot be undone is a safety seed, whose words a row cannot change", () => {
    // 108 since `github-list`, read only, a behaviour seed (OWN81).
    expect(partIds).toHaveLength(108);
    const classes = partIds.map((id) => {
      // A wording's seed is `tool/<name>.<wording>`, its tool `<name>`, as it is or in snake case.
      const name = id.slice("tool/".length).split(".")[0] ?? "";
      const entry =
        toolEntryOf(controlPlane, name) ??
        toolEntryOf(controlPlane, name.replaceAll("-", "_"));
      return {
        id,
        listed: entry !== undefined,
        ownedInTheThird: toolFiles.includes(seedNamed(id).owner.code),
        class: seedNamed(id).class,
        expected:
          entry?.effectClass === "irreversible" ? "safety" : "behaviour",
      };
    });
    expect(
      classes.filter(
        (each) =>
          !each.listed || !each.ownedInTheThird || each.class !== each.expected
      )
    ).toEqual([]);
    expect(classes.filter((each) => each.class === "safety")).toHaveLength(19);
  });

  // PRG53 holds here too: in a behaviour-class tool seed every sentence is locked, and none of
  // these marks one tunable, so no row may change a word of any of them.
  it("locks every sentence of each behaviour-class seed, and marks none tunable", () => {
    const behaviour = partIds
      .map(seedNamed)
      .filter((seed) => seed.class === "behaviour");
    expect(behaviour).toHaveLength(89);
    for (const seed of behaviour) {
      expect(seed.tunable).toEqual([]);
      expect(proposalIssues({ seed, candidate: { ...seed } })).toEqual([]);
      expect(lockedSentencesOf(seed).length).toBeGreaterThan(0);
    }
    // A reworded sentence of a chaser's words is refused, as any locked sentence is.
    const seed = seedNamed("tool/chasers-find");
    const from = "It only reads.";
    expect(seed.body).toContain(from);
    const issues = proposalIssues({
      seed,
      candidate: { ...seed, body: seed.body.replace(from, "It reads.") },
    }).join("\n");
    expect(issues).toContain("only a sentence the seed marks tunable");
  });

  it("leaves no tool of the third defined on eve directly and no parameter's words written in its code", () => {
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
    expect(written).toEqual([]);
  });
});

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;
const ruleTester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

/** A file that holds texts left in code, as it stands, for the registry lint's rule to read. */
function asItStands(file: string) {
  return {
    name: file,
    code: readFileSync(file, "utf8"),
    cwd: process.cwd(),
    filename: join(process.cwd(), file),
  };
}

// `pnpm lint:registry` does not name all seven texts left in code (PRG174): it names the four under
// `agent/`, and only this list names the routine's three.
describe("what names each text this part leaves in code (PRG174)", () => {
  it("the lint's list of what is left names the four under agent/, and only this list the routine's three in core/", () => {
    const textsWhere = (named: boolean) =>
      [...leftInCode]
        .filter(([file]) => namedByTheLint(file) === named)
        .flatMap(([, texts]) => texts);
    expect(textsWhere(true)).toHaveLength(4);
    expect(textsWhere(false)).toHaveLength(3);
    for (const [file, texts] of leftInCode) {
      if (!namedByTheLint(file)) continue;
      // The list holds each as the code writes it, its quotes and escapes and all.
      const left = (unregisteredTextLeftIn(file)?.describes ?? []).map((each) =>
        each.startsWith('"')
          ? z.string().parse(JSON.parse(each))
          : each.slice(1, -1).replaceAll("\\'", "'")
      );
      for (const words of texts) expect(left).toContain(words);
    }
  });

  // The registry lint's own rule on the three files as they stand: an error since every batch
  // landed, which excuses each text left under `agent/` by name alone (PRG211), so none is
  // reported, and none in the routine's file; a new text beside them is (the plugin's tests).
  ruleTester.run(
    "local-registry/no-unregistered-model-text",
    noUnregisteredModelTextRule,
    {
      valid: [...leftInCode.keys()].map(asItStands),
      invalid: [],
    }
  );
});
