/**
 * Batch 4b of the prompt registry, part 1 (design 8; decisions PRG130 to PRG136): the first third
 * of `agent/tools`, by file name (`after_sale.ts` to `forget_login.ts`, 25 files with a tool), takes
 * every tool's words from its seed in `config/prompts/tool/`. The golden test: what eve is handed
 * for each tool, its description and its input's JSON schema with every parameter's text, is byte
 * for byte what the code handed it before the move (`golden/tools-4b1.json`, captured from the code
 * before the swap), every wording of a tool among them. And each of those words is now its seed's,
 * but the texts named below, which stand in files other batches' tools share. `drive-read`'s
 * description says a Sheet reads every tab since the held-out fixes (OWN64), its golden with it.
 */
import { slotFromControlPlane } from "@core/control-plane/registry/slot-text";
import type { SlotText } from "@core/control-plane/registry/slot-text";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type * as Eve from "eve";
import type * as EveTools from "eve/tools";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { promptSeeds } from "@config/prompts/seeds";
import { audioMaking } from "@config/settings";
import controlPlane from "@config/control-plane";
import { toolEntryOf } from "@core/control-plane/decide";
import { fillTemplate } from "@core/control-plane/registry/fill";
import { proposalIssues } from "@core/control-plane/registry/rules";
import { lockedSentencesOf } from "@core/control-plane/registry/sentences";

// No database: a read that cannot connect fails at once and offers everything (decision IC2).
vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

/** Every tool eve is handed while these modules load, as eve is handed it. */
const recorded = vi.hoisted(
  (): { description: string; schema: string }[] => []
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

/** The first third of `agent/tools` by file name, but `ask_question.ts` (eve's own tool, no words of ours). */
const toolFiles = [
  "after_sale",
  "agent_apps",
  "agent_bots",
  "agent_email",
  "agent_peers",
  "app",
  "appointments",
  "apps",
  "ask_location",
  "audio_making",
  "automations",
  "booking",
  "business_errand",
  "calendar",
  "capabilities",
  "cards",
  "check_bill",
  "circles",
  "commitment",
  "connections",
  "contacts",
  "crm",
  "documents",
  "drive",
  "edit_image",
  "errands",
  "find_time",
  "forget_login",
].map((name) => `agent/tools/${name}.ts`);

/** The three of them agents round 2 already moved (PRG102, `tools-agents-2.test.ts`). */
const movedBefore = new Set([
  "agent/tools/agent_bots.ts",
  "agent/tools/business_errand.ts",
  "agent/tools/find_time.ts",
]);

/**
 * Parameter texts this part leaves where they stand, each for a reason (decision PRG133): files
 * other batches' tools read too, or a pure module that cannot read the registry. They move with
 * the last part of batch 4b, which holds every reader of each.
 */
const leftInCode = new Map<string, readonly string[]>([
  [
    // `accountField`, on every Google and connected-account tool, Gmail's and Outlook's among them.
    "agent/lib/google-workspace/accounts.ts",
    ["Their name for the account, when not the default."],
  ],
  [
    // `meetingTimesSchema`, which Outlook's find-times reads too.
    "agent/lib/work/schedule.ts",
    [
      "Their IANA time zone, such as America/Los_Angeles for San Francisco. Leave it out for the person themselves.",
      '"mine" for the person, "shared" for a calendar they can see by its email, "unseen" for anyone else, such as someone at another company.',
      "A time someone proposed, as an instant with its offset: \"Thursday 9am your time\" in a mail to the person is 9:00 on the person's own clock. It is said back on everyone's clock and checked, instead of finding slots.",
    ],
  ],
  [
    // `calendarEventSchema`, which Outlook's create-event reads too.
    "agent/lib/google-workspace/calendar.ts",
    [
      "True to give it a video call the calendar makes itself: a Google Meet link on Google, a Teams link on Outlook. Say so in the invite.",
    ],
  ],
  [
    // `reportOptionsInput`, shared with the browser worker's report_options (PRG55).
    "agent/lib/cards/report.ts",
    [
      "What these are. product for things sold by a store, read off the store's own pages.",
      "A few words naming what the options are, such as DEL to SYD, Fri 5 Dec, or Baby cots under ₹15,000. Never a caveat or a note.",
    ],
  ],
  [
    // `readOptionSchema`, pure `core/`, which cannot read the registry, shared with it too (PRG55).
    "core/browser/read-options.ts",
    [
      "The evidence_id of the reading that shows this option.",
      "The option as the page names it: the airline and flight, the hotel, the product. Up to 160 characters: a longer one is cut at a word.",
      "Who sells it, as the page names them, if it does.",
      "The price exactly as the page writes it, symbol and all, such as ₹45,210 or A$1,204.50. Only the price, never cut.",
      "ISO 4217, such as INR or AUD.",
      "The departure or start time as the page writes it, such as 9:40 PM.",
      "The arrival or end time as the page writes it.",
      "The date it departs or starts, from the search.",
      "The duration as the page writes it, such as 13 hr 5 min.",
      "The stops as the page writes them, such as Nonstop or 1 stop.",
      "Where it is, as the page writes it.",
      "A product's or a place's rating as the page writes it, such as 4.3 out of 5 or 4.3 (1,234 ratings).",
      "A product's delivery or stock line as the page writes it, such as Delivery by Tue, 12 Nov or In stock.",
    ],
  ],
  [
    // `ledgerRulesSchema`, pure `core/`, which cannot read the registry.
    "core/documents/ledger.ts",
    [
      "Payee words to a category, such as {match: 'AWS', category: 'Cloud'}, covering every payee in their file: one left out shows as Other. The first match wins.",
      "Payee words that are subscriptions, such as 'Figma'. Monthly ones are found from the file; this adds one charged once in it, such as a yearly plan.",
      "Rows to mark beyond what the sheet finds, by payee words and optionally a date.",
    ],
  ],
]);
const leftTexts = [...leftInCode.values()].flat();

/**
 * The values a seed's slots take where the tool is defined: the control plane's copy and settings,
 * as slot text from the control plane (`agent/lib/registry/copy-slots.ts`, the registry release,
 * PRG210).
 */
const slotValues = new Map<string, Readonly<Record<string, SlotText>>>([
  [
    "tool/google-connect.offering",
    { offer: slotFromControlPlane(controlPlane.copy.calendarLink.offer) },
  ],
  [
    "tool/google-connect.not-yet",
    { not_yet: slotFromControlPlane(controlPlane.copy.calendarLink.notYet) },
  ],
  [
    "tool/make-audio",
    {
      voices: slotFromControlPlane(
        audioMaking.narration.voices
          .map((voice) => `${voice.label} (${voice.accent}, ${voice.about})`)
          .join("; ")
      ),
    },
  ],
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
    JSON.parse(readFileSync("tests/registry/golden/tools-4b1.json", "utf8"))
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

/** A tool seed by its id, which must exist. */
function seedNamed(id: string) {
  const seed = promptSeeds.find((each) => each.id === id);
  if (seed === undefined) throw new Error(`no seed ${id}`);
  return seed;
}

/**
 * The parameter texts a wording reads from another tool's seed, as v0.33.20's words have it, merged
 * in (PRG297, PRG309): make_document's plain form words three parameters its own way and reads every
 * other from make_document's seed (SXSY1-8), and the task's report_options reads the two fields P3b
 * added to every reading from the browser worker's `tool/report-options` (SXS2-P3b-2, PRG311).
 */
function sharedWordsOf(id: string): string[] {
  if (id === "tool/make-document.plain") {
    const own = new Set(Object.keys(seedNamed(id).tool?.parameters ?? {}));
    return Object.entries(
      seedNamed("tool/make-document").tool?.parameters ?? {}
    )
      .filter(([name]) => !own.has(name))
      .map(([, text]) => text);
  }
  if (id === "tool/report-options.task") {
    const words = seedNamed("tool/report-options").tool?.parameters ?? {};
    return ["options.price_basis_shown", "options.ends_on"].map((name) => {
      const text = words[name];
      if (text === undefined) throw new Error(`no ${name} in its seed`);
      return text;
    });
  }
  return [];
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
  for (const record of recorded) {
    handed.add(key(record.description, sha256(record.schema)));
  }
}, 240_000);

describe("batch 4b's first third of agent/tools, moved into the prompt registry", () => {
  it("is handed to eve byte for byte as before the move: every wording's description and JSON schema (the golden test)", () => {
    // 109 seeds the capture reached, make_audio's with and without its music bed. Six entries hold
    // v0.33.20's words, merged in (PRG297, PRG309): agent mail's allow and remove and what_i_can_do's
    // descriptions, and the schemas of make_document's two forms (SXSY1-8, SXSY1-9) and of the
    // task's report_options, with the two fields P3b added to every reading (SXS2-P3b-2).
    expect(golden).toHaveLength(110);
    expect(goldenIds).toHaveLength(109);
    const fromRound2 = new Set(
      ["tool/find-time", "tool/business-errand", "tool/agent-bots"].map((id) =>
        fillTemplate(seedNamed(id).body, seedNamed(id).slots)
      )
    );
    const ours = [...handed].filter(
      (each) =>
        !fromRound2.has(
          z.tuple([z.string(), z.string()]).parse(JSON.parse(each))[0]
        )
    );
    expect(ours.toSorted()).toEqual(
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
      const fromSeed = [
        ...Object.values(seed.tool?.parameters ?? {}).map(fill),
        ...sharedWordsOf(id),
      ];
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
    // Each text left in code still stands in the file named for it, and only those 23.
    expect(leftTexts).toHaveLength(23);
    for (const [file, texts] of leftInCode) {
      const source = readFileSync(file, "utf8").replaceAll(/\s+/gu, " ");
      for (const text of texts) {
        expect(source).toContain(text.slice(0, 30));
      }
    }
  });

  it("keeps make_audio's words for no listed voice, which no capture reaches while voices are listed, as the code wrote them", () => {
    const plain = seedNamed("tool/make-audio.no-voices");
    expect(plain.body).toBe("Narrate text as an MP3 track labelled AI voice.");
    expect(plain.tool).toEqual(seedNamed("tool/make-audio").tool);
    expect(seedNamed("tool/make-audio").body).toBe(
      "Narrate text as an MP3 track labelled AI voice. Voices: {{voices}}."
    );
  });

  it("is a seed apiece, and a tool that can do what cannot be undone is a safety seed, whose words a row cannot change", () => {
    const ids = [...goldenIds, "tool/make-audio.no-voices"];
    expect(ids).toHaveLength(110);
    const classes = ids.map((id) => {
      // A wording's seed is `tool/<name>.<wording>`, its tool `<name>`, in snake case or as it is.
      const name = id.slice("tool/".length).split(".")[0] ?? "";
      const entry =
        toolEntryOf(controlPlane, name.replaceAll("-", "_")) ??
        toolEntryOf(controlPlane, name);
      return {
        id,
        listed: entry !== undefined,
        ownedInTheThird: /^agent\/tools\/[a-z_]+\.ts$/u.test(
          seedNamed(id).owner.code
        ),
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
    const behaviour = [...goldenIds, "tool/make-audio.no-voices"]
      .map(seedNamed)
      .filter((seed) => seed.class === "behaviour");
    expect(behaviour).toHaveLength(91);
    for (const seed of behaviour) {
      expect(seed.tunable).toEqual([]);
      expect(proposalIssues({ seed, candidate: { ...seed } })).toEqual([]);
      expect(lockedSentencesOf(seed).length).toBeGreaterThan(0);
    }
    // A reworded sentence of a connect-account wording is refused, as any locked sentence is.
    const seed = seedNamed("tool/connect-account.no-teams");
    const from =
      "When a tool says it needs more, call this again with just those abilities.";
    expect(seed.body).toContain(from);
    const issues = proposalIssues({
      seed,
      candidate: { ...seed, body: seed.body.replace(from, "Call it again.") },
    }).join("\n");
    expect(issues).toContain("only a sentence the seed marks tunable");
  });

  it("leaves no tool of the third defined on eve directly and no parameter's words written in its code", () => {
    const written: string[] = [];
    for (const file of toolFiles.filter((each) => !movedBefore.has(each))) {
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
