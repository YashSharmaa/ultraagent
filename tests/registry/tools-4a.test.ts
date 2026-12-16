/**
 * Batch 4a of the prompt registry (design 8; decisions PRG50 to PRG53): the browser worker's and
 * the code worker's tools, the tools under `agent/lib` and the memory slots' tools take their words
 * from their seeds in `config/prompts/tool/`. The golden test: what eve is handed for each tool, its
 * description and its input's JSON schema with every parameter's text, is byte for byte what the
 * code handed it before the move (`golden/tools-4a.json`, captured from the code before the swap),
 * so moving the words changed nothing a model reads. And each of those words is now its seed's.
 * `capture_browser_image`'s description says since its v2 that a picture goes while the job works
 * only once a booking is under way (PCM18). `browser_act`'s description says since its v2 that a
 * date is filled as YYYY-MM-DD, a fill's suggestions are pressed by ref, and a press on the page's
 * own link to another site goes on there (BW28 to BW30): its words moved and its schema did not.
 * The golden file keeps each schema as its SHA-256: one of them names a card's field, which only
 * the reviewed files of `tests/compliance/no-card-storage.test.ts` may write out.
 */
import { slotFromWorkspace } from "@core/control-plane/registry/slot-text";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type * as Eve from "eve";
import type * as EveTools from "eve/tools";
import type { MemoryProvider } from "eve/memory";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { promptSeeds } from "@config/prompts/seeds";
import { fillTemplate } from "@core/control-plane/registry/fill";
import { artifactDigest } from "@core/control-plane/registry/digest";
import { registryKillsOf } from "@core/control-plane/registry/kills";
import {
  proposalIssues,
  servingIssues,
} from "@core/control-plane/registry/rules";
import { lockedSentencesOf } from "@core/control-plane/registry/sentences";
import { buildSnapshot } from "@core/control-plane/registry/snapshot";
import { emptyRegistryRows } from "@core/control-plane/registry/types";
import { resultsPath } from "@core/compute/figures";
import { toolEntryOf } from "@core/control-plane/decide";
import controlPlane from "@config/control-plane";
import { sessionLimits } from "@agent/lib/compute/workspace/session";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { dynamicContextFor, evaluateDynamic } from "@tests/helpers/dynamic";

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

/** The modules that define batch 4a's tools, each loaded as eve loads it. */
const toolModules = [
  ...[
    "browser_act",
    "browser_snapshot",
    "capture_browser_image",
    "computer_action",
    "download_file",
    "fill_code_from_vault",
    "fill_from_link",
    "fill_from_vault",
    "fill_stand_ins",
    "hand_cart_over",
    "hand_to_person",
    "hand_upi_to_app",
    "list_vault",
    "manage_browsers",
    "report_options",
    "send_page_photo",
    "share_details",
    "site_recipe",
    "upload_file",
  ].map((name) => `agent/subagents/browser-agent/tools/${name}.ts`),
  ...[
    "bash",
    "bring_connector_data",
    "bring_file",
    "bring_page_file",
    "check_kept",
    "check_licence",
    "check_results",
    "hand_back_file",
    "python_session",
    "search_files",
    "unlock_file",
  ].map((name) => `agent/subagents/code-agent/tools/${name}.ts`),
  "agent/lib/compute/hand-back-page.ts",
  "agent/lib/compute/keep-recipe.ts",
  "agent/lib/money/keep-statement.ts",
  "agent/lib/orders/tools.ts",
  "agent/lib/teams/digest-tool.ts",
  "agent/lib/teams/folder-tool.ts",
];

/** The memory slots whose provider offers batch 4a's memory tools on a turn. */
const memorySlots = [
  "agent/memory/profile.ts",
  "agent/memory/personal_info.ts",
  "agent/memory/workstreams.ts",
];

const auth = {
  current: messagingAuth({
    userId: "user-1",
    channel: "telegram",
    conversationId: "conversation-1",
    conversation: { channel: "telegram", conversationId: "chat-1" },
    market: "us",
    route: "tools",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "a".repeat(32),
    traceId: "b".repeat(32),
  }),
  initiator: null,
};

const golden = z
  .array(
    z.strictObject({
      id: z.string(),
      description: z.string(),
      schemaSha256: z.string().regex(/^[0-9a-f]{64}$/u),
    })
  )
  .parse(
    JSON.parse(readFileSync("tests/registry/golden/tools-4a.json", "utf8"))
  );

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

/**
 * Parameter texts batch 4a leaves where they are, each for a reason: eve's own words on its `bash`
 * input, and every `report_options` field's but its own `session_id`'s, which
 * `core/browser/read-options.ts` (pure, so it cannot read the registry) and
 * `agent/lib/cards/report.ts` (shared with `agent/tools/cards.ts`, batch 4b) write.
 */
const leftInCode = new Map<string, readonly string[]>([
  [
    "tool/bash",
    [
      "The shell command to execute.",
      "Seconds to wait for the command before it keeps running in the background. Defaults to 60; values above 120 wait 120, and values below 1 wait 1.",
    ],
  ],
]);

const leftOfReport = (texts: readonly string[]) =>
  texts.filter(
    (text) =>
      !text.startsWith("The browser still showing these results") &&
      !Object.values(
        seedNamed("tool/report-options").tool?.parameters ?? {}
      ).includes(text)
  );

/**
 * The fields lane P's step P3b added to every reading (decisions SXS2-P3b-1, SXS2-P3b-2): what a
 * price is for and a stay's last day, each worded by `tool/report-options`. Taken back out, the
 * schema is the one captured before the move.
 */
const addedOptionFields = ["price_basis_shown", "ends_on"] as const;

/** A schema as handed, with the fields P3b added to a reading taken back out, as text. */
function withoutAddedOptionFields(id: string, schema: string) {
  if (id !== "tool/report-options") return schema;
  const keyed = z.record(z.string(), json);
  const read = keyed.parse(JSON.parse(schema));
  const properties = keyed.parse(read.properties);
  const options = keyed.parse(properties.options);
  const items = keyed.parse(options.items);
  const fields = keyed.parse(items.properties);
  const before = Object.fromEntries(
    Object.entries(fields).filter(
      ([key]) => !addedOptionFields.some((added) => added === key)
    )
  );
  return JSON.stringify({
    ...read,
    properties: {
      ...properties,
      options: { ...options, items: { ...items, properties: before } },
    },
  });
}

/** The values a seed's slots take where the tool is defined. */
const slotValues = new Map([
  ["tool/check-results", { results_path: slotFromWorkspace(resultsPath) }],
  [
    "tool/python-session",
    { default_seconds: sessionLimits.defaultCellSeconds },
  ],
]);

async function loadEveryTool() {
  /* oxlint-disable eslint/no-await-in-loop -- One module at a time, against the eve/tools mock race. */
  for (const file of toolModules) {
    await import(/* @vite-ignore */ join(process.cwd(), file));
  }
  for (const file of memorySlots) {
    const loaded = z
      .looseObject({ default: z.unknown() })
      .parse(await import(/* @vite-ignore */ join(process.cwd(), file)));
    const definition =
      loaded.default instanceof Function
        ? await evaluateDynamic(
            // SAFETY: the mocks above make a dynamic definition its own resolver, which this calls.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- eve keeps the sentinel opaque.
            loaded.default as never,
            dynamicContextFor({ auth })
          )
        : loaded.default;
    const { provider } = z
      .looseObject({ provider: z.custom<MemoryProvider>() })
      .parse(definition);
    // SAFETY: a provider's `tools` reads the session and the scope, and these are both real.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- What a tool list reads.
    await provider.tools?.({
      abortSignal: new AbortController().signal,
      channel: { kind: "channel:eve", metadata: {} },
      session: { auth, id: "session", turn: { id: "turn", sequence: 0 } },
      memory: {
        scope: { key: "key", namespace: "namespace", value: "value" },
        slot: "slot",
      },
    } as never);
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** Each golden tool's schemas as eve was handed them, found by its description. */
const handedSchemas = new Map<string, readonly string[]>();

beforeAll(async () => {
  await loadEveryTool();
  for (const entry of golden) {
    handedSchemas.set(entry.id, [
      ...new Set(
        recorded
          .filter((record) => record.description === entry.description)
          .map((record) => record.schema)
      ),
    ]);
  }
}, 240_000);

/** A tool seed by its id, which must exist. */
function seedNamed(id: string) {
  const seed = promptSeeds.find((each) => each.id === id);
  if (seed === undefined) throw new Error(`no seed ${id}`);
  return seed;
}

describe("batch 4a's tools, moved into the prompt registry", () => {
  it("are handed to eve byte for byte as before the move: each description and its JSON schema (the golden test)", () => {
    expect(golden).toHaveLength(53);
    expect(
      golden.map((entry) => ({
        id: entry.id,
        schemas: (handedSchemas.get(entry.id) ?? []).map((schema) =>
          sha256(withoutAddedOptionFields(entry.id, schema))
        ),
      }))
    ).toEqual(
      golden.map((entry) => ({ id: entry.id, schemas: [entry.schemaSha256] }))
    );
  });

  // The acceptance run of 2026-11-26 (SXS2-5): a birthday is among the occasions save_memory keeps
  // with its day in `on`, and a reminder is offered from that day. Its golden description and
  // digest moved for those words and nothing else: with " for later," and the old examples back,
  // the description and the schema are the ones captured before the move. Round 2 (SXS2-P1-5)
  // added one parameter, `need`, a standing need's tag, and nothing else: with it taken out too,
  // the schema is still the one captured before the move.
  it("hands report_options what a price is for and a stay's last day, each in its seed's words, and nothing else new (SXS2-P3b-2)", () => {
    const [schema = "{}"] = handedSchemas.get("tool/report-options") ?? [];
    expect(withoutAddedOptionFields("tool/report-options", schema)).not.toBe(
      schema
    );
    const keyed = z.record(z.string(), z.unknown());
    const fields = keyed.parse(
      keyed.parse(
        keyed.parse(
          keyed.parse(keyed.parse(JSON.parse(schema)).properties).options
        ).items
      ).properties
    );
    const words = seedNamed("tool/report-options").tool?.parameters ?? {};
    expect(fields.price_basis_shown).toEqual({
      type: "string",
      description: words["options.price_basis_shown"],
    });
    expect(fields.ends_on).toMatchObject({
      type: "string",
      description: words["options.ends_on"],
    });
  });

  it("hands save_memory the captured words but a birthday among on's examples, two words of its description and its need (SXS2-5, SXS2-P1-5)", () => {
    const entry = golden.find(({ id }) => id === "tool/profile.save-memory");
    expect(
      entry?.description.replace(
        "Save one short note about them,",
        "Save one short note about them for later,"
      )
    ).toBe(
      "Save one short note about them for later, as they said it, and an occasion coming up in their life with its day in on. Use profile__correct_memory instead when it changes something you already hold."
    );
    const [schema] = handedSchemas.get("tool/profile.save-memory") ?? [];
    expect(schema).toContain(
      "such as an interview, an exam, a launch, a match, a birthday or a wedding"
    );
    // A record keeps each key where it stood, so the schema reads back in its own order.
    const keyed = z.record(z.string(), z.unknown());
    const handed = keyed.parse(JSON.parse(schema ?? "{}"));
    const properties = keyed.parse(handed.properties);
    expect(properties.need).toEqual({
      type: "string",
      enum: ["diet", "access", "budget"],
      description: seedNamed("tool/profile.save-memory").tool?.parameters.need,
    });
    // The schema as handed, with that one parameter left out.
    const { need: _need, ...without } = properties;
    const before = JSON.stringify({ ...handed, properties: without });
    expect(
      sha256(
        before.replace(
          "a launch, a match, a birthday or a wedding",
          "a launch, a match or a wedding"
        )
      )
    ).toBe("6551886de315610e07993e2c3032b8c0a9937337d0a203b075ad6cd38f2a3a13");
  });

  it("take every word from their seeds: the description, and each parameter's text but those named as left in code", () => {
    const read = golden.map((entry) => {
      const seed = promptSeeds.find((each) => each.id === entry.id);
      const values = slotValues.get(entry.id) ?? {};
      const fill = (text: string) =>
        seed === undefined ? "" : fillTemplate(text, seed.slots, values);
      const fromSeed = Object.values(seed?.tool?.parameters ?? {}).map(fill);
      // The schema as handed, which the case above holds to the golden digest.
      const inSchema = (handedSchemas.get(entry.id) ?? []).flatMap(
        parameterTexts
      );
      const left =
        entry.id === "tool/report-options"
          ? leftOfReport(inSchema)
          : (leftInCode.get(entry.id) ?? []);
      return {
        id: entry.id,
        kind: seed?.kind,
        description: seed === undefined ? undefined : fill(seed.body),
        // Every text the seed holds is read by the schema, and every text the schema reads is
        // the seed's, or one named above as left in code for now.
        unread: fromSeed.filter((text) => !inSchema.includes(text)),
        notTheSeeds: [...new Set(inSchema)].filter(
          (text) => !fromSeed.includes(text) && !left.includes(text)
        ),
      };
    });
    expect(read).toEqual(
      golden.map((entry) => ({
        id: entry.id,
        kind: "tool",
        description: entry.description,
        unread: [],
        notTheSeeds: [],
      }))
    );
    // Batch 4a's own count of what it leaves on report_options: its 15 field texts.
    expect(
      leftOfReport(
        (handedSchemas.get("tool/report-options") ?? []).flatMap(parameterTexts)
      )
    ).toHaveLength(15);
  });
  it("are a seed apiece, and a tool that can do what cannot be undone is a safety seed, whose words a row cannot change", () => {
    const ids = [...new Set(golden.map((entry) => entry.id))];
    expect(ids).toHaveLength(53);
    const classes = ids.map((id) => {
      // `tool/workstreams.save` is `workstreams__save`; `tool/meeting-digest` keeps its dash.
      const name = id.slice("tool/".length).replace(".", "__");
      const entry =
        toolEntryOf(controlPlane, name.replaceAll("-", "_")) ??
        toolEntryOf(controlPlane, name);
      return {
        id,
        listed: entry !== undefined,
        class: promptSeeds.find((seed) => seed.id === id)?.class,
        expected:
          entry?.effectClass === "irreversible" ? "safety" : "behaviour",
      };
    });
    expect(classes).toEqual(
      classes.map((each) => ({
        ...each,
        listed: true,
        class: each.expected,
      }))
    );
    expect(classes.filter((each) => each.class === "safety")).toHaveLength(8);
  });

  // PRG53: a sentence that makes a promise is marked, so a row can never drop it (design 3.1;
  // `rules.ts` keeps every marked line). A promise here is any sentence, of the description or of
  // a parameter's text, that limits, refuses or waits for a yes: one with any of these words.
  it("mark every sentence of their words that limits, refuses or waits for a yes as a promise line", () => {
    const promises =
      /\b(?:never|only|cannot|can't|can not|refuse[sd]?|refusing|untrusted|must|always|not an? instructions?|not instructions?|is data|are data|their yes|without asking|asked first|asks first)\b/iu;
    // Every tool seed: batch 4a's 53, agents round 2's three (PRG102, `tools-agents-2.test.ts`),
    // and batch 4b's 110 (part 1, PRG131, `tools-4b1.test.ts`), 107 (part 2, PRG171,
    // `tools-4b2.test.ts`) and 59 (part 3, PRG181, `tools-4b3.test.ts`), and the fan-in's hand-back
    // tool on `complete()` (the registry release's fix, PRG215). v0.33.20's words, merged in
    // (PRG297, PRG309): 7 more, its six tool seeds (finish_task, the inbox triage, start_task's
    // three forms and weather) and the feedback tool's, `tool/send-feedback` (PRG297). The
    // fundamental-limits round's `records` (`tool/tally`), registered from its first day (OWN2),
    // and the round's held-out fixes' three: `work-out`, `onedrive-find` and `onedrive-read`
    // (OWN58, OWN68), and its second check's `github-list` and `mail-attachment-read` (OWN81,
    // OWN82).
    const toolSeeds = promptSeeds.filter((seed) => seed.kind === "tool");
    expect(toolSeeds).toHaveLength(346);
    const unmarked = toolSeeds.flatMap((seed) =>
      [seed.body, ...Object.values(seed.tool?.parameters ?? {})]
        .flatMap((text) => text.split(/(?<=[.!?])\s+/u))
        .filter((sentence) => promises.test(sentence))
        .filter(
          (sentence) => !seed.promise.some((line) => line.includes(sentence))
        )
        .map((sentence) => `${seed.id}: ${sentence}`)
    );
    expect(unmarked).toEqual([]);
  });

  // PRG53, fail closed: in a behaviour-class tool seed every sentence is a promise line a row cannot
  // drop or reword, whatever words it holds, unless the seed marks it tunable with a reason. The
  // word list above only fills the `promise` list a diff marks; it decides nothing.
  it("lock every sentence of a behaviour-class tool: share_details' consent sentence, a stop sentence and one with none of the old words", () => {
    const share = seedNamed("tool/share-details");
    const cart = seedNamed("tool/hand-cart-over");
    expect([share.class, cart.class]).toEqual(["behaviour", "behaviour"]);
    const changes = [
      {
        seed: share,
        from: "Ask them, once for this site, before any of their name, email, phone, address or date of birth goes into it.",
        to: "Ask them before their details go into a site.",
      },
      {
        seed: share,
        from: "Until they say yes, browser_act will not put any of those into the site.",
        to: "",
      },
      {
        seed: cart,
        from: "Call it once the cart or the review page shows its total, then stop: nothing more is pressed.",
        to: "Call it once the cart or the review page shows its total.",
      },
      // None of the old list's words (never, only, must, their yes, asks first...) is in it.
      { seed: share, from: "List every detail the form needs.", to: "" },
    ];
    for (const { seed, from, to } of changes) {
      expect(seed.body).toContain(from);
      const body = seed.body.replace(to === "" ? `${from} ` : from, to);
      expect(body).not.toBe(seed.body);
      const issues = proposalIssues({
        seed,
        candidate: { ...seed, body },
      }).join("\n");
      expect(issues).toContain(from.slice(0, 40));
      expect(issues).toContain("only a sentence the seed marks tunable");
    }
    // Every behaviour-class tool seed locks every sentence: none marks one tunable yet. Batch 4a's
    // 45, agents round 2's three (PRG102), and batch 4b's 91 (part 1, PRG131), 88 (part 2, PRG171)
    // and 48 (part 3, PRG181), and the hand-back tool's (PRG215). v0.33.20's words, merged in
    // (PRG297, PRG309): 6 more, its six tool seeds, each behaviour (the feedback tool's is safety).
    // And `records`, a behaviour seed (OWN2), the held-out fixes' three (OWN58, OWN68), and the
    // second check's `github-list` and `mail-attachment-read` (OWN81, OWN82).
    const behaviour = promptSeeds.filter(
      (seed) => seed.kind === "tool" && seed.class === "behaviour"
    );
    expect(behaviour).toHaveLength(288);
    expect(behaviour.flatMap((seed) => seed.tunable ?? [])).toEqual([]);
    for (const seed of behaviour) {
      expect(proposalIssues({ seed, candidate: { ...seed } })).toEqual([]);
      expect(lockedSentencesOf(seed).length).toBeGreaterThan(0);
    }
  });

  // PRG52: a tool's words are its deployed seed's, read once as its module loads, so a database
  // version of one would show as serving and never reach the wire. Until tools are worked out per
  // turn (batch 4b), no version of a tool serves: `pnpm ctl prompt activate` refuses it, and
  // /ops shows it refused, with the seed serving.
  it("serve as their seed alone: an approved, active version of a tool is refused, until tools are resolved per turn", () => {
    const seed = promptSeeds.find((each) => each.id === "tool/check-licence");
    if (seed === undefined) throw new Error("no seed");
    const words = {
      body: `${seed.body} Say which licence it was.`,
      slots: seed.slots,
      promise: seed.promise,
      question: seed.question,
      tool: seed.tool,
    };
    const version = {
      artifactId: seed.id,
      version: seed.version + 1,
      class: seed.class,
      proposedBy: "yash",
      reason: "clearer",
      createdAt: 1,
      seedVersion: seed.version,
      seedDigest: seed.digest,
      ...words,
      digest: artifactDigest(words),
    };
    const approval = {
      artifactId: seed.id,
      version: version.version,
      approvedBy: "dhruv",
      solo: false,
      reason: "",
      at: 2,
    };
    const snapshot = buildSnapshot({
      seeds: promptSeeds,
      rows: {
        ...emptyRegistryRows,
        versions: [version],
        approvals: [approval],
        active: [
          {
            artifactId: seed.id,
            scope: "all",
            mode: "version",
            version: version.version,
            killed: false,
            updatedBy: "yash",
            reason: "go",
            updatedAt: 3,
          },
        ],
      },
      kills: registryKillsOf(undefined),
    });
    expect(
      servingIssues({
        seed,
        version: { ...version, id: seed.id },
        approvals: [approval],
        evalPasses: [],
      }).join("\n")
    ).toContain("batch 4b");
    expect(snapshot.servable(seed.id, version.version)).toBe(false);
    expect(snapshot.view().artifact(seed.id)).toMatchObject({
      status: "seed",
      version: seed.version,
    });
  });
});
