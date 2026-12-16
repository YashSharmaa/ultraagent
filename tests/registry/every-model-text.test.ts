/**
 * Every text the agent hands a model, walked as the framework gets it (design 5.3, decisions PRG19
 * and PRG21): on every agent folder, its instructions as eve reads them (`instructions.md` or
 * `instructions.ts` at the folder, then every `.md` and `.ts` of its `instructions/` directory, the
 * root's on every route a person's turn takes, system and user role alike), every tool's
 * description and every parameter's description and title, its tools at any depth of its tools
 * folder as eve finds them (PRG295), its memory slots' tools, a subagent's description, and its
 * skills: a flat `skills/<name>.md`, deferred or not, a `defineSkill` module's description, content
 * and files (the brand kit's with a team kit in reach, so its words are read), and a packaged
 * skill's `SKILL.md` and every markdown file beside it, which the model reads in its sandbox; and
 * since registry batch 7 (decisions PRG221 and PRG223), every message our code sends a running
 * session (a worker's first message and what it is told while it works, a reply's rerun, a
 * scheduled run's task and report), built by the code that builds it over the golden test's cases,
 * every schedule's prompt (a `.md` schedule's body, a `defineSchedule`'s `content`), and every
 * remote agent's description. A text is registered when it is a fill of a seed's words in
 * `config/prompts`, or, for a session's message the registry joined from several seeds, when every
 * piece of it is a deployed seed's, by id, version and digest; the rest is counted, and the count
 * may only fall: each migration batch lowers it, and a new text that is not registered fails here,
 * whichever road it took past the lint.
 *
 * Not counted here: eve's own words (its built-in tools and its notes about skills), a skill's
 * scripts and templates, which are code the model runs and not words it is told, and what a call
 * builds at run time, a quick question or a system message in code. `pnpm lint:registry` reads
 * those in the source and the gate counts them on every call (`registry.unregistered`).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SessionContext } from "eve/context";
import type * as Eve from "eve";
import type * as EveInstructions from "eve/instructions";
import type { MemoryProvider } from "eve/memory";
import type * as EveSkills from "eve/skills";
import type * as EveTools from "eve/tools";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { promptSeeds } from "@config/prompts/seeds";
import { textsOf } from "@core/control-plane/registry/seed";
import { schemeSlots } from "@core/design/themes";
import { brandKitSchema } from "@core/teams/kit";
import type * as Teams from "@db/services/teams";
import type * as TeamKits from "@agent/lib/teams/kits";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { dynamicContextFor, evaluateDynamic } from "@tests/helpers/dynamic";
import { seedPrompts } from "@tests/helpers/prompts";
import { registeredWords } from "@core/ports/registered-text";
import type { RegisteredText } from "@core/ports/registered-text";
import { everySessionMessage } from "./session-messages";

// No database: a read that cannot connect fails at once and offers everything (decision IC2), so
// each route's tools are walked at their fullest, as `tool-chokepoints` walks them.
vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

vi.mock("eve", async (importOriginal) => ({
  ...(await importOriginal<typeof Eve>()),
  defineDynamic: <T>(definition: T) => definition,
}));
vi.mock("eve/tools", async (importOriginal) => ({
  ...(await importOriginal<typeof EveTools>()),
  defineDynamic: <T>(definition: T) => definition,
}));
vi.mock("eve/instructions", async (importOriginal) => ({
  ...(await importOriginal<typeof EveInstructions>()),
  defineDynamic: <T>(definition: T) => definition,
}));
vi.mock("eve/skills", async (importOriginal) => ({
  ...(await importOriginal<typeof EveSkills>()),
  defineDynamic: <T>(definition: T) => definition,
}));

/**
 * The brand kit's skill says nothing with no team kit in reach, and a walk with no database has
 * none, so while skills are read a person is in reach of one kit, then of two: each of its texts is
 * read once. Everything else reads the module as it is.
 */
/** The team kits a person is in reach of while skills are read, or the module's own read. */
interface KitReading {
  seen: Awaited<ReturnType<(typeof Teams)["kitSeenBy"]>> | undefined;
}
const skillReading = vi.hoisted((): KitReading => ({ seen: undefined }));
vi.mock("@db/services/teams", async (importOriginal) => {
  const original = await importOriginal<typeof Teams>();
  return {
    ...original,
    kitSeenBy: (...args: Parameters<typeof original.kitSeenBy>) =>
      skillReading.seen === undefined
        ? original.kitSeenBy(...args)
        : Promise.resolve(skillReading.seen),
  };
});
vi.mock("@agent/lib/teams/kits", async (importOriginal) => {
  const original = await importOriginal<typeof TeamKits>();
  return {
    ...original,
    teamsOn: (market: string) =>
      skillReading.seen !== undefined || original.teamsOn(market),
  };
});

type SessionAuth = SessionContext["session"]["auth"];

/** A person's own turn, on a route triage picked, as the channel hands it to the framework. */
function turnAuth(
  route: "chat" | "tools" | "work",
  extra: { readonly inGroup?: boolean; readonly crisis?: boolean } = {}
): SessionAuth {
  return {
    current: messagingAuth({
      userId: "user-1",
      channel: "telegram",
      conversationId: "conversation-1",
      conversation: { channel: "telegram", conversationId: "chat-1" },
      market: "us",
      route,
      turnKey: "turn-1",
      inboundId: 1n,
      subjectHash: "a".repeat(32),
      traceId: "b".repeat(32),
      ...extra,
    }),
    initiator: null,
  };
}

const personTurns: readonly SessionAuth[] = [
  turnAuth("chat"),
  turnAuth("tools"),
  turnAuth("work"),
  turnAuth("tools", { inGroup: true }),
  turnAuth("chat", { crisis: true }),
];
const toolsTurn = turnAuth("tools");

const loadedFile = z.looseObject({ default: z.unknown() });
const toolDefinition = z.looseObject({
  description: z.string(),
  inputSchema: z.unknown().optional(),
});
const instructionsDefinition = z.looseObject({
  content: z.string(),
  role: z.enum(["system", "user"]).optional(),
});
const agentDefinition = z.looseObject({
  description: z.string().optional(),
});
const memoryDefinition = z.looseObject({
  provider: z.custom<MemoryProvider>(),
});
const jsonSchema = z.json();
const schemaNode = z.record(z.string(), jsonSchema);
const schemaList = z.array(jsonSchema);

const callable = z.instanceof(Function);

/** A file's default export as it resolves for one caller: itself, or what its resolver returns. */
async function resolvedFile(file: string, caller: SessionAuth) {
  const { default: definition } = loadedFile.parse(
    await import(/* @vite-ignore */ join(process.cwd(), file))
  );
  if (!callable.safeParse(definition).success) return definition;
  return evaluateDynamic(
    // SAFETY: the mocks above make a dynamic definition its own resolver, which this calls.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- eve keeps the sentinel opaque.
    definition as never,
    dynamicContextFor({ auth: caller })
  );
}

/** A tool's own words as the model reads them: its description and every parameter's. */
function toolTexts(tool: z.infer<typeof toolDefinition>) {
  const found: { kind: "tool" | "parameter"; text: string }[] = [
    { kind: "tool", text: tool.description },
  ];
  const walk = (schema: z.infer<typeof jsonSchema>): void => {
    const list = schemaList.safeParse(schema);
    if (list.success) {
      for (const each of list.data) walk(each);
      return;
    }
    const node = schemaNode.safeParse(schema);
    if (!node.success) return;
    const said = z.string().safeParse(node.data.description);
    if (said.success) found.push({ kind: "parameter", text: said.data });
    // A title is read too: zod's `.meta()` writes one into the JSON Schema a model reads, beside a
    // description (the convergence fixes' cold check, PRG295).
    const titled = z.string().safeParse(node.data.title);
    if (titled.success) found.push({ kind: "parameter", text: titled.data });
    for (const value of Object.values(node.data)) walk(value);
  };
  if (tool.inputSchema instanceof z.ZodType) {
    walk(
      jsonSchema.parse(
        z.toJSONSchema(tool.inputSchema, {
          io: "input",
          unrepresentable: "any",
        })
      )
    );
  }
  return found;
}

/** A tool file's tools for one caller: a static definition, or each a dynamic one resolves to. */
async function toolsIn(file: string, caller: SessionAuth) {
  const definition = await resolvedFile(file, caller);
  const single = toolDefinition.safeParse(definition);
  if (single.success) return [single.data];
  const map = z.record(z.string(), z.unknown()).safeParse(definition);
  if (!map.success) return [];
  return Object.values(map.data).flatMap((value) => {
    const tool = toolDefinition.safeParse(value);
    return tool.success ? [tool.data] : [];
  });
}

async function memoryToolsOf(file: string) {
  const { provider } = memoryDefinition.parse(
    await resolvedFile(file, toolsTurn)
  );
  const context = {
    abortSignal: new AbortController().signal,
    channel: { kind: "channel:eve", metadata: {} },
    session: {
      auth: toolsTurn,
      id: "session",
      turn: { id: "turn", sequence: 0 },
    },
    memory: {
      scope: { key: "key", namespace: "namespace", value: "value" },
      slot: "slot",
    },
  };
  // SAFETY: a provider's `tools` reads the session and the scope, and these are both real.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- What a tool list reads.
  const tools = await provider.tools?.(context as never);
  return Object.values(z.record(z.string(), toolDefinition).parse(tools));
}

const agentFolders = readdirSync("agent", { recursive: true, encoding: "utf8" })
  .filter((path) => path === "agent.ts" || path.endsWith("/agent.ts"))
  .map((path) => (path === "agent.ts" ? "agent" : `agent/${dirname(path)}`))
  .toSorted();

const kinds = [
  "instructions",
  "tool",
  "parameter",
  "memory",
  "subagent",
  "skill",
  // A message our code sends a running session, or a schedule's prompt (registry batch 7, PRG221).
  "session",
] as const;
type Kind = (typeof kinds)[number];

/** Every distinct text a model reads from an agent's definition, by the kind of place it stands. */
const walked = new Map<string, { kind: Kind; where: string }>();
function keep(kind: Kind, where: string, text: string) {
  if (text.trim() === "" || walked.has(text)) return;
  walked.set(text, { kind, where });
}

/** A seed's words as a pattern its fills match: each slot stands for any text. */
const escaped = (text: string) =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
/**
 * A seed's text with no words of its own between its slots, such as an option that is an email's
 * own sentence (`{{sentence}}`) or the eval framework's judge (`{{instructions}}`), would match any
 * text at all, so it never counts as a pattern: only a text's own words register it (PRG84).
 */
const ownWords = (text: string) =>
  text.replaceAll(/\{\{\s*[^{}\s]+\s*\}\}/gu, "").trim().length >= 12;
/**
 * The pieces of what a turn's memory recalls (a line, its brackets, a kind kept out) stand only
 * inside the document they are joined into, which the walk reads by its sources (PRG256), and a
 * piece of a few words of its own between what they told us would match texts it is not (a skill's
 * file read as a recall's line): no piece is a pattern, so none registers anything but itself.
 */
const recallPiece = (id: string) =>
  /^note\/memory\.(?:recall\.(?:line|more|close|moment|check-in)|keep-out\.)/u.test(
    id
  );
const seedPatterns = promptSeeds.flatMap((seed) =>
  textsOf(seed, recallPiece(seed.id) ? "" : seed.body)
    .filter(ownWords)
    .map(
      (text) =>
        new RegExp(
          `^${text
            .split(/\{\{\s*[^{}\s]+\s*\}\}/u)
            .map(escaped)
            .join("[\\s\\S]*")}$`,
          "u"
        )
    )
);
/** Words the walk read as registered text, each piece a deployed seed's (PRG221). */
const registeredBySource = new Set<string>();
const isRegistered = (text: string) =>
  registeredBySource.has(text) ||
  seedPatterns.some((pattern) => pattern.test(text));

/**
 * A message the registry joined from several seeds matches no one seed's pattern, so it is read by
 * where its words came from: every piece a deployed seed at its version, with its digest.
 */
function fromDeployedSeeds(text: RegisteredText) {
  return text.sources.every((source) => {
    const seed = promptSeeds.find((one) => one.id === source.id);
    return seed?.version === source.version && seed.digest === source.digest;
  });
}

/**
 * Texts a model reads that are not yet a seed's, as walked on 2026-11-25 after `main` was merged in
 * (PRG19). It may only fall: a batch that moves text in lowers it, and a new text in code raises
 * it and fails, until the text is a seed.
 *
 * Raised once, from 642 to 657, to the true count (decision PRG21, the cold check of reg0): the
 * walk had read only `SKILL.md` files and the root's `instructions/` modules, so it now also reads
 * the root's `instructions.md` (1), the code agent's design references and its `verify.md`,
 * `themes.md` and `pdf/forms.md` (10; the root's seven flat `design-*.md` skills are the same bytes
 * as seven of those references, and `design.md` as the code agent's `SKILL.md`, so each counts
 * once), and the brand kit's `defineSkill`, with one kit in reach and with two (4). From here it
 * only falls.
 *
 * Lowered from 657 to 541 by batch 4a (decision PRG53): the browser and code workers' tools, the
 * tools under `agent/lib` and the memory slots' tools take their words from `config/prompts/tool/`,
 * and the 116 of those texts this walk reaches are a seed's now. The 22 it does not reach (the
 * order, ride and team tools, off on this walk's market) are held by `tools-4a.test.ts`.
 *
 * With `main`'s v0.33.13 merged in, 559 (decision PRG91): batch 4a's 541 and the agent protocols'
 * 18 that AGB-REG-1 raised 657 to 675 for, `agent_apps.ts`'s two descriptions and one parameter's
 * and `agent_peers.ts`'s five descriptions and ten parameters'. Both files are in `agent/tools`,
 * outside batch 4a's four folders, so no seed holds them yet; batch 4b takes all 18 back. Neither
 * side's texts moved, so the walk finds 541 + 18, and from here it only falls.
 *
 * With `main`'s v0.33.14 (agents, round 2) merged in, 558 (decision PRG102). Round 2 brought four
 * texts this walk reaches and took one away, written before batches 1 and 2's rules were errors:
 * `find-time`'s description and its `with` and `address` parameters' (AGB2-REG-1; it took the place
 * of `circle-find-time`, whose description went), and `fresh`, the one parameter `agent_ask` and
 * `agent-request-answer` share (AGB2-REG-4), which would make 562. `find-time`, `business-errand`
 * and `agent-bots` now take every word from their seeds (`tools-agents-2.test.ts`), so the first
 * three are a seed's, and so is `request`'s "From agent-requests.", the same words as
 * `agent-request-answer`'s parameter, which this walk counts once: four fewer, 558, and 120
 * registered. `business-errand`'s five texts and `agent-bots`' three are offered only where their
 * switches are on, which this walk does not reach (AGB2-REG-2, AGB2-REG-3). `fresh` stays in
 * `agent_peers.ts` with AGB-REG-1's texts, for batch 4b. From here it only falls.
 *
 * Lowered from 558 to 549 by batch 3 (decision PRG110): the root's `instructions.md`, its role on a
 * person's turn and the group's rules, and the browser worker's, the code agent's and the item
 * reader's instructions and descriptions take their words from `config/prompts/instruction/` and
 * `config/prompts/agent/` (9 texts here). The root's eight design skills take their description
 * and content from `config/prompts/skill/` (16 registered texts), but each skill's file was the same
 * bytes as the code agent's copy under `agent/subagents/code-agent/skills`, an image input this
 * batch leaves alone, which this walk still counts once each as unregistered: they move with the
 * image's rebuild. 145 registered.
 *
 * Lowered from 558 to 380 by batch 4b, part 1 (decision PRG134): the first third of `agent/tools`
 * by file name, `after_sale.ts` to `forget_login.ts`, takes its words from `config/prompts/tool/`,
 * and the 178 of those texts this walk reaches are a seed's now, AGB-REG-1's 18 (`agent_apps.ts`
 * and `agent_peers.ts`) and AGB2-REG-4's `fresh` among them. The wordings it does not reach (a
 * connected CRM's, an appointment partner's, a followed order's, a market's connect-account words)
 * are held by `tools-4b1.test.ts`. The 23 parameter texts that stand in files other batches' tools
 * share (`accountField`, the meeting and event schemas, the read options and the ledger's rules)
 * stay counted here until the last part. From here it only falls.
 *
 * Lowered from 558 to 382 by batch 4b, part 2 (decision PRG175): the middle third of `agent/tools`
 * by file name, `github.ts` to `report_outcome.ts` (but `gmail.ts` and `pages.ts`), takes its words
 * from `config/prompts/tool/`, and the 176 of those texts this walk reaches are a seed's now. The
 * wordings it does not reach (the people and investor desks', make_video's, a market's switch-gated
 * tools) are held by `tools-4b2.test.ts`. The 7 parameter texts that stand in files other parts'
 * tools share or in pure `core/` stay in code until the part that holds every reader (PRG174):
 * Outlook's meeting and event schemas' four are counted here, and the routine's report's three are
 * not, since this walk never reaches `report_outcome`, a scheduled run's tool; only
 * `tools-4b2.test.ts` names those. From here it only falls.
 *
 * Lowered from 558 to 487 by batch 4b, part 3 (decision PRG186): the last third of `agent/tools`
 * by file name, `reservations.ts` to `workspace_files.ts` but the acceptance fix round's files
 * and the two workflow tools, takes its words from `config/prompts/tool/`, and 71 of the 72 of
 * those texts this walk reaches are a seed's now, the five words of the workspace finder that
 * stood in `core/compute/workspace.ts` among them; the 72nd, `google-tasks-add`'s `due`
 * ("YYYY-MM-DD."), is its seed's too, but is shorter than the twelve characters of its own a
 * pattern needs (PRG84), so it is still counted. The wordings it does not reach, offered only
 * behind a switch, a connection, a record or a seller's checkout this walk has none of (the team
 * tools but `team-disconnect`, Teams' four, `slack-search`, the trip tools but `trips-add`,
 * `buy_tickets`, `cancel_tickets`, `transcribe_audio`, both of `send_reaction_gif`'s, and
 * `hold_tickets` for when a browser holds the seats), are held by `tools-4b3.test.ts`.
 * `accountField`'s text stays counted here until the last part. From here it only falls.
 *
 * With every batch merged for the registry release (decisions PRG197 and PRG211), 124: each
 * batch's fall above, counted together, and no more, since the integration moved no text this
 * walk reaches. What is truly left is named where it stands: the seven files the acceptance fix
 * round is changing and the texts other rows keep in code, each excused by name in
 * `unregisteredTextLeft` (the registry lint, an error since this release), and the code machine's
 * skills, image inputs that move with its rebuild (PRG115). From here it only falls.
 *
 * Registry batch 7 (decisions PRG221 and PRG223) reads three places more: every message our code
 * sends a running session, built by the code that builds it over the golden test's cases (45 texts,
 * each the registry's words since the batch moved them into `config/prompts/message/`, so none is
 * counted here), every schedule's prompt (none: every schedule runs a handler) and every remote
 * agent's description (none: there is no remote agent). So 124 stands, and a new message, schedule
 * or remote agent written in code is counted and fails. Registry batch 7b (PRG235) reads the words a
 * worker's question is answered with too, which `respond` hands its session (13 texts over the
 * answer golden's cases, each the registry's words since the batch moved them into
 * `config/prompts/message/answer.*`), so 124 still stands. From here it only falls.
 *
 * Lowered from 124 to 111 by the merge with v0.33.20 (PRG297), which brought the seeds v0.33.20
 * defined its tools with: start_task's form, its description and its eight parameters, which stood
 * in `agent/tools/tasks.ts` (9, `tool/start-task`), the inbox card's description and its two
 * parameters, which stood in `agent/tools/triage.ts` (3, `tool/inbox-triage`), and make_document's
 * `slides`, whose "For pptx." was too short to register (PRG84) and is a sentence of its seed's now
 * (1). Each is read from its seed now, so none is counted, and every text still counted is word for
 * word what it was before the merge: the merge added none in code. From here it only falls.
 */
const unregisteredAtMost = 111;

interface Found {
  readonly kind: Kind;
  readonly where: string;
  readonly text: string;
}

/** Every file eve reads every walk opened, so the test can say which sources it read. */
const readFrom = new Set<string>();

const filesIn = (folder: string, ending: string) =>
  existsSync(folder) && statSync(folder).isDirectory()
    ? readdirSync(folder)
        .filter((name) => name.endsWith(ending))
        .toSorted()
        .map((name) => `${folder}/${name}`)
    : [];

/**
 * An agent's instructions for one caller, as eve reads them: the folder's `instructions.md` or
 * `instructions.ts` first, then the `.md` files and `.ts` modules of `instructions/` (not its
 * subdirectories, which a module imports), system and user role alike: a user-role one is the
 * code's words in the person's conversation.
 */
async function instructionsFor(
  folder: string,
  caller: SessionAuth
): Promise<readonly Found[]> {
  const markdown = [
    `${folder}/instructions.md`,
    ...filesIn(`${folder}/instructions`, ".md"),
  ].filter((file) => existsSync(file));
  const modules = [
    `${folder}/instructions.ts`,
    ...filesIn(`${folder}/instructions`, ".ts"),
  ].filter((file) => existsSync(file));
  const resolved = await Promise.all(
    modules.map(async (where) => {
      readFrom.add(where);
      const parsed = instructionsDefinition.safeParse(
        await resolvedFile(where, caller)
      );
      return parsed.success
        ? [{ kind: "instructions" as const, where, text: parsed.data.content }]
        : [];
    })
  );
  return [
    ...markdown.map((where) => {
      readFrom.add(where);
      return {
        kind: "instructions" as const,
        where,
        text: readFileSync(where, "utf8"),
      };
    }),
    ...resolved.flat(),
  ];
}

const skillDefinition = z.looseObject({
  description: z.string(),
  content: z.string(),
  files: z.record(z.string(), z.string()).optional(),
});

/** A packaged skill's `SKILL.md` and every markdown file beside it, at any depth. */
function packagedSkill(folder: string): readonly Found[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".md"))
    .toSorted()
    .map((name) => {
      const where = `${folder}/${name}`;
      readFrom.add(where);
      return {
        kind: "skill" as const,
        where,
        text: readFileSync(where, "utf8"),
      };
    });
}

/** A sample team kit, so the brand kit's skill says what it says to a person in reach of one. */
const sampleKit = brandKitSchema.parse({
  name: "Sample",
  theirs: Object.fromEntries(schemeSlots.map((slot) => [slot, "FFFF00"])),
  colors: Object.fromEntries(schemeSlots.map((slot) => [slot, "112233"])),
  fixes: [
    { slot: "accent1", theirs: "FFFF00", used: "112233", why: "Unread." },
  ],
  fonts: { heading: "Georgia", body: "Arial" },
  voice: "Plain.",
  forbidden: ["synergy"],
});
const kitsInReach: readonly NonNullable<typeof skillReading.seen>[] = [
  {
    kit: {
      teamId: "team-1",
      teamName: "Sample team",
      kit: sampleKit,
      logo: new Uint8Array([1]),
      baseTheme: undefined,
    },
    choices: [],
  },
  {
    kit: undefined,
    choices: [
      { teamId: "team-1", name: "Sample team" },
      { teamId: "team-2", name: "Other team" },
    ],
  },
];

/** A `defineSkill` module's description, content and files, for each kit a person may be near. */
async function definedSkill(
  where: string,
  caller: SessionAuth
): Promise<readonly Found[]> {
  const found: Found[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- The kit in reach is one shared setting at a time. */
  for (const seen of [undefined, ...kitsInReach]) {
    skillReading.seen = seen;
    try {
      const skill = skillDefinition.safeParse(
        await resolvedFile(where, caller)
      );
      if (skill.success) {
        for (const text of [
          skill.data.description,
          skill.data.content,
          ...Object.values(skill.data.files ?? {}),
        ]) {
          found.push({ kind: "skill", where, text });
        }
      }
    } finally {
      skillReading.seen = undefined;
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return found;
}

/** An agent's skills, as eve finds them under its own `skills/` (a skill is the agent's alone). */
async function skillsOf(
  folder: string,
  caller: SessionAuth
): Promise<readonly Found[]> {
  const skills = `${folder}/skills`;
  if (!existsSync(skills)) return [];
  const found: Found[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- `definedSkill` holds one shared setting at a time. */
  for (const name of readdirSync(skills).toSorted()) {
    const where = `${skills}/${name}`;
    if (statSync(where).isDirectory()) {
      found.push(...packagedSkill(where));
    } else if (name.endsWith(".md")) {
      readFrom.add(where);
      found.push({
        kind: "skill",
        where,
        text: readFileSync(where, "utf8"),
      });
    } else if (name.endsWith(".ts")) {
      readFrom.add(where);
      found.push(...(await definedSkill(where, caller)));
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return found;
}

/** An agent's memory slots' tools, as the provider offers them on a turn. */
async function memoryOf(folder: string): Promise<readonly Found[]> {
  const slots = filesIn(`${folder}/memory`, ".ts");
  const found = await Promise.all(
    slots.map(async (where) => {
      readFrom.add(where);
      return (await memoryToolsOf(where)).flatMap((tool) =>
        toolTexts(tool).map(({ text }) => ({
          kind: "memory" as const,
          where,
          text,
        }))
      );
    })
  );
  return found.flat();
}

/**
 * A file eve reads a tool from, by its path in a tools folder: TypeScript that is no declaration and
 * no test, at any depth, `__tests__` aside, as eve's own discovery leaves them out.
 */
function isToolFile(name: string) {
  return (
    name.endsWith(".ts") &&
    !name.endsWith(".d.ts") &&
    !/\.(?:test|spec)\.ts$/u.test(name) &&
    !name.split("/").includes("__tests__")
  );
}

/** One agent's tools, its own instructions and its description, for every caller that holds them. */
async function agentTexts(folder: string): Promise<readonly Found[]> {
  const tools = `${folder}/tools`;
  // Every tool at any depth, as eve finds them: `tools/x/y.ts` is its tool `x-y` (PRG295).
  const files = existsSync(tools)
    ? readdirSync(tools, { recursive: true, encoding: "utf8" })
        .filter((name) => isToolFile(name))
        .toSorted()
    : [];
  const callers = folder === "agent" ? personTurns : [toolsTurn];
  // One file at a time: importing tool files side by side raced the eve/tools mock
  // ('No "disableTool" export is defined on the "eve/tools" mock', reg-gate4).
  const fromTools: Found[][] = [];
  for (const file of files) {
    for (const caller of callers) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One import at a time, against the mock race.
      const found = await toolsIn(`${tools}/${file}`, caller);
      fromTools.push(
        found.flatMap((tool) =>
          toolTexts(tool).map(({ kind, text }) => ({
            kind,
            where: `${tools}/${file}`,
            text,
          }))
        )
      );
    }
  }
  for (const file of files) readFrom.add(`${tools}/${file}`);
  const own = await Promise.all(
    callers.map((caller) => instructionsFor(folder, caller))
  );
  const memory = await memoryOf(folder);
  if (folder === "agent") {
    return [...own.flat(), ...fromTools.flat(), ...memory];
  }
  const agent = agentDefinition.safeParse(
    await resolvedFile(`${folder}/agent.ts`, toolsTurn)
  );
  const described =
    agent.success && agent.data.description !== undefined
      ? [
          {
            kind: "subagent" as const,
            where: `${folder}/agent.ts`,
            text: agent.data.description,
          },
        ]
      : [];
  return [...own.flat(), ...fromTools.flat(), ...memory, ...described];
}

const scheduleDefinition = z.looseObject({
  content: z.string().optional(),
});

/**
 * Every schedule's prompt, as eve reads one (registry batch 7, PRG223): a `.md` schedule's body
 * whole, and a TypeScript schedule's `content`, the prompt it runs the agent on. A schedule that
 * runs a handler instead says nothing here: what it sends is a session's message, read below.
 */
async function scheduleTexts(): Promise<readonly Found[]> {
  const folder = "agent/schedules";
  if (!existsSync(folder)) return [];
  const found: Found[] = [];
  const files = readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".md") || name.endsWith(".ts"))
    .toSorted();
  /* oxlint-disable eslint/no-await-in-loop -- One import at a time, against the mock race. */
  for (const name of files) {
    const where = `${folder}/${name}`;
    readFrom.add(where);
    if (name.endsWith(".md")) {
      found.push({ kind: "session", where, text: readFileSync(where, "utf8") });
      continue;
    }
    const schedule = scheduleDefinition.safeParse(
      await resolvedFile(where, toolsTurn)
    );
    if (schedule.success && schedule.data.content !== undefined) {
      found.push({ kind: "session", where, text: schedule.data.content });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return found;
}

/**
 * Every remote agent's description, which the parent model reads as its subagent tool's (registry
 * batch 7, PRG223): a file under `agent/subagents/` itself, beside the folders of declared ones.
 */
async function remoteAgentTexts(): Promise<readonly Found[]> {
  const folder = "agent/subagents";
  const files = readdirSync(folder)
    .filter((name) => name.endsWith(".ts"))
    .toSorted();
  const found: Found[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One import at a time, against the mock race. */
  for (const name of files) {
    const where = `${folder}/${name}`;
    readFrom.add(where);
    const agent = agentDefinition.safeParse(
      await resolvedFile(where, toolsTurn)
    );
    if (agent.success && agent.data.description !== undefined) {
      found.push({ kind: "subagent", where, text: agent.data.description });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return found;
}

/**
 * What every memory slot recalls on a turn, which eve hands the root model as a message of its own
 * (the cold check on batch 7b, PRG256), over the golden test's cases: the profile memory's document
 * over every kind of line and moment and what they kept out, each built by the code that builds it,
 * and the personal info profile and the open work's index, by their seeds as their files fill them.
 */
async function recalledTexts(): Promise<readonly RegisteredText[]> {
  const { memoryEntries } = await import("@core/rights/memory");
  const { recallText } = await import("@core/memory/recall");
  const { keptOutLine } = await import("@agent/lib/memory/recall-words");
  const { profileCases, recallCases, workCases } =
    await import("./memory-recall-cases");
  const now = Date.parse("2026-11-27T09:30:00.000Z");
  const dayMs = 86_400_000;
  const texts: RegisteredText[] = recallCases.map((one) =>
    recallText(seedPrompts, memoryEntries(one.document), one.moments)
  );
  for (const one of profileCases) {
    if (one.profile !== undefined) {
      texts.push(
        seedPrompts.text("note/memory.personal-info.profile", {
          profile: JSON.stringify(one.profile),
        })
      );
    }
    const kept = keptOutLine(
      seedPrompts,
      one.kept.map(({ category, daysLeft }) =>
        daysLeft === undefined
          ? { category, standing: true, setAt: now - dayMs }
          : { category, standing: false, setAt: now - (30 - daysLeft) * dayMs }
      ),
      now
    );
    if (kept !== undefined) texts.push(kept);
  }
  for (const one of workCases) {
    texts.push(
      seedPrompts.text("note/memory.workstreams", {
        index: JSON.stringify(one.index),
      })
    );
  }
  return texts;
}

const connectionDefinition = z.looseObject({
  description: z.string().optional(),
});

/**
 * Every connection eve announces in a model's catalog (the cold check on batch 7b, PRG260): each
 * file under `agent/connections/`, resolved for a person's turn, and each connection it gives with
 * its description, which the model reads to choose one.
 */
async function connectionTexts(): Promise<readonly Found[]> {
  const folder = "agent/connections";
  if (!existsSync(folder)) return [];
  const found: Found[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One import at a time, against the mock race. */
  for (const name of readdirSync(folder)
    .filter((file) => file.endsWith(".ts"))
    .toSorted()) {
    const where = `${folder}/${name}`;
    readFrom.add(where);
    for (const caller of personTurns) {
      const resolved: unknown = await resolvedFile(where, caller);
      for (const each of Array.isArray(resolved) ? resolved : [resolved]) {
        const connection = connectionDefinition.safeParse(each);
        if (connection.success && connection.data.description !== undefined) {
          found.push({
            kind: "tool",
            where,
            text: connection.data.description,
          });
        }
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return found;
}

/** Every artifact the session messages the walk read were filled from. */
const sessionSources = new Set<string>();

beforeAll(async () => {
  const agents: Awaited<ReturnType<typeof agentTexts>>[] = [];
  for (const folder of agentFolders) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One agent at a time, against the mock race.
    agents.push(await agentTexts(folder));
  }
  // One after another: a skill module is read with one shared kit in reach at a time.
  const skills: Found[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- See above. */
  for (const folder of agentFolders) {
    for (const caller of folder === "agent" ? personTurns : [toolsTurn]) {
      skills.push(...(await skillsOf(folder, caller)));
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  // Kept in one order whatever finished first, so each text's kind is the same on every run.
  for (const found of [...agents.flat(), ...skills]) {
    keep(found.kind, found.where, found.text);
  }
  for (const found of [
    ...(await scheduleTexts()),
    ...(await remoteAgentTexts()),
    ...(await connectionTexts()),
  ]) {
    keep(found.kind, found.where, found.text);
  }
  // Every message a memory slot recalls, as eve hands the root model it: its words (PRG256).
  for (const recalled of await recalledTexts()) {
    const words = registeredWords(recalled);
    if (fromDeployedSeeds(recalled)) registeredBySource.add(words);
    keep("memory", `recall:${recalled.id}`, words);
  }
  // Every message our code sends a running session, as the framework gets it: its words.
  for (const message of await everySessionMessage(seedPrompts)) {
    const words = registeredWords(message);
    for (const source of message.sources) sessionSources.add(source.id);
    if (fromDeployedSeeds(message)) registeredBySource.add(words);
    keep("session", `session:${message.id}`, words);
  }
}, 240_000);

describe("every text the agent hands a model (design 5.3)", () => {
  it("is found on every kind of place a model reads one, so the count means something", () => {
    const byKind = Object.fromEntries(
      kinds.map((kind) => [
        kind,
        [...walked.values()].filter((found) => found.kind === kind).length,
      ])
    );
    for (const kind of kinds) expect(byKind[kind]).toBeGreaterThan(0);
    expect(walked.size).toBeGreaterThan(500);
    expect(agentFolders).toEqual(
      expect.arrayContaining([
        "agent",
        "agent/subagents/browser-agent",
        "agent/subagents/code-agent",
      ])
    );
  });

  it("reads every source eve hands a model: instructions files and folders, flat, defined and packaged skills", () => {
    const everyFile = readdirSync("agent", {
      recursive: true,
      encoding: "utf8",
    }).map((path) => `agent/${path}`);
    const sources = everyFile.filter(
      (path) =>
        /(?:^|\/)instructions\.(?:md|ts)$/u.test(path) ||
        /\/instructions\/[^/]+\.(?:md|ts)$/u.test(path) ||
        /\/skills\/[^/]+\.(?:md|ts)$/u.test(path) ||
        /\/skills\/[^/]+\/.+\.md$/u.test(path)
    );
    expect(sources).toEqual(
      expect.arrayContaining([
        "agent/instructions.ts",
        "agent/skills/design.ts",
        "agent/skills/design-docs.ts",
        "agent/skills/brand-kit.ts",
        "agent/subagents/code-agent/skills/design/SKILL.md",
        "agent/subagents/code-agent/skills/design/references/themes.md",
      ])
    );
    expect(sources.filter((path) => !readFrom.has(path))).toEqual([]);
    // Every tool of every agent, at any depth, as eve finds them (PRG295): a tool in a folder of its
    // own was read by eve and by no walk.
    const toolFiles = everyFile.filter(
      (path) =>
        /^agent\/(?:subagents\/[^/]+\/(?:subagents\/[^/]+\/)?)?tools\//u.test(
          path
        ) && isToolFile(path)
    );
    expect(toolFiles.length).toBeGreaterThan(100);
    expect(toolFiles.filter((path) => !readFrom.has(path))).toEqual([]);
    // Every schedule and every file beside the declared subagents' folders (PRG223).
    const scheduleFiles = everyFile.filter(
      (path) =>
        path.startsWith("agent/schedules/") && /\.(?:md|ts)$/u.test(path)
    );
    const remoteFiles = everyFile.filter((path) =>
      /^agent\/subagents\/[^/]+\.ts$/u.test(path)
    );
    expect(scheduleFiles.length).toBeGreaterThan(20);
    expect(
      [...scheduleFiles, ...remoteFiles].filter((path) => !readFrom.has(path))
    ).toEqual([]);
    // The brand kit's skill, with one kit in reach and with two: a description and content each.
    const brandKit = [...walked.values()].filter(
      (found) => found.where === "agent/skills/brand-kit.ts"
    );
    expect(brandKit.length).toBe(4);
  });

  it("reads every message seed in what our code sends a session, so a new one is read or fails (PRG221)", () => {
    const messageSeeds = promptSeeds
      .filter((seed) => seed.kind === "message")
      .map((seed) => seed.id);
    expect(messageSeeds.length).toBeGreaterThan(50);
    expect(messageSeeds.filter((id) => !sessionSources.has(id))).toEqual([]);
    // And what it read is the registry's words, each piece a deployed seed's.
    const sessions = [...walked.entries()].filter(
      ([, found]) => found.kind === "session"
    );
    expect(sessions.length).toBeGreaterThan(30);
    expect(sessions.filter(([text]) => !isRegistered(text))).toEqual([]);
  });

  it("reads every connection file and every memory recall, so a new one is read or fails (PRG256, PRG260)", () => {
    const connections = readdirSync("agent/connections")
      .filter((file) => file.endsWith(".ts"))
      .map((file) => `agent/connections/${file}`);
    expect(connections.length).toBeGreaterThan(0);
    expect(connections.filter((path) => !readFrom.has(path))).toEqual([]);
    // What memory recalls is the registry's words, each piece a deployed seed's.
    const recalls = [...walked.values()].filter((found) =>
      found.where.startsWith("recall:")
    );
    expect(recalls.length).toBeGreaterThan(10);
    expect(
      [...walked.entries()]
        .filter(([, found]) => found.where.startsWith("recall:"))
        .filter(([text]) => !isRegistered(text))
    ).toEqual([]);
  });

  it("reads a seed's fill as registered and a text in code as not", () => {
    // A seed with no slots, whose words are its one fill.
    const seed = promptSeeds.find((one) => Object.keys(one.slots).length === 0);
    expect(seed).toBeDefined();
    expect(isRegistered(seed?.body ?? "")).toBe(true);
    expect(isRegistered(`${seed?.body ?? ""} And one more thing.`)).toBe(false);
  });

  it("has no more unregistered texts than were counted, and the count may only fall", () => {
    const unregistered = [...walked].filter(([text]) => !isRegistered(text));
    const registered = walked.size - unregistered.length;
    // Batch 0's one artifact is a quick question, asked at run time, not on a definition; batch
    // 4a's tool words are 116 here, agents round 2's `find-time` 4 more (PRG102), batch 3's
    // instructions, subagents and skills 25 more (PRG110), and batch 4b's 178 (part 1, PRG134),
    // 176 (part 2, PRG175) and 71 (part 3, PRG186) more. Each batch's move shows here as this count
    // rising. Batch 7's 45 are the messages our code sends a running session, read since it moved
    // them into `message/` seeds, every one registered, so the count of what is not stays (PRG221),
    // and batch 7b's 13 the words a worker's question is answered with, read since it moved them
    // into `message/answer.*` seeds, every one registered too (PRG235). Batch 7b's 46 more are a
    // job's words and a routine's task by their pieces, each message seed they use read
    // (`job-words.ts`), every one registered, so that count stays too (PRG239). Its cold check's 14
    // are what a turn's memory recalls, read since they moved into `note/memory.*` seeds, every one
    // registered by its sources, so the count of what is not stays (PRG256). The convergence cold
    // check's 10 are the investor desk's plans built in code, worded by `message/intro.*` seeds,
    // every one registered, so the count of what is not stays (PRG288). The merge with v0.33.20
    // registers 21 more (PRG297): the 13 it took off the count of what is not, read from v0.33.20's
    // own seeds now (start_task's form, the inbox card and make_document's slides; see
    // `unregisteredAtMost`), and 8 more of its rounds' new words, each a seed's. Its fix round's
    // cases read 4 more, a code job's own lines and a worker's standing needs (PRG303, PRG307), and
    // the merge of v0.33.20's last commits none (PRG309). The 13 after them are what the message
    // seeds the merge made say where no case had reached them, each built by the code that sends it
    // (`job-words.ts` and `session-messages.ts`): a worker's clock on their own zone and with none
    // known, each option's brief of a planned comparison, a plan's two parts kept going and each
    // told its other part, a browser job's table listing, a reminder to check a row of the inbox
    // card of one mail and of several, run and reported, and the judge's note back to an option's
    // worker. Every one is registered, so the count of what is not stays. The fundamental-limits
    // round's start_task brief, the answer's form and its depth, registered from their first day
    // in each of its three forms' seeds (OWN7, PRG295), and a worker's market line, a seed of its
    // own since its slot takes the plane's words (OWN37). The cofounder's test of 2026-11-30 reads
    // 1 more, a plan's worker's first message, with its note and what they keep with us, each a
    // seed's (OWN46, OWN47; `job-words.ts`): registered, so the count of what is not stays. The
    // held-out round's second check registered 6 more, each a seed's: `github-list`'s description
    // and its three parameters, and linear-search's cycle and project (OWN81). Its
    // `mail-attachment-read` is a job's worker's alone, which no person's turn is handed (OWN82),
    // and since the mend round so are those 6, a routine's and a job's worker's reads, and
    // start_task's answer goes with no words of a seed's, its name and values saying its form: 7
    // fewer, so a person's turn keeps its room under the compaction line (XI2, OWN148). The
    // written-work round registered 2 more, each a seed's: the lines that lead a job's answer where
    // it gives fewer than they asked for and where a booking stopped at its details page (RSA108,
    // RSA110; `session-messages.ts`), so the count of what is not stays. Its fix round registered
    // 4 more, each a seed's: a line of written work left out, one or more, and written work held
    // back, steered or unchecked (RSA112, RSA115). Its last pass registered 3 more, each a
    // seed's: written work held for want of backing, a part of it no reading checked, and the
    // plain label a piece goes under (RSA117 to RSA119). Its fourth pass registered 1 more, a
    // seed's: written work held because a line of it could not be checked (RSA123). The timers
    // round registered 1 more, a seed's: what a worker or a run is told once the turn waiting on a
    // held question was stopped (TKA2, TKA3; `session-messages.ts`), so the count of what is not
    // stays. The own-records round registered 14 more, each a seed's: the lines that say what
    // their calendar, our finder and their mail held where every claim was cut, each in English
    // and Hinglish (ORL1; `session-messages.ts`), so the count of what is not stays. The everyday
    // answers round registered 1 more, a seed's: `time_at`'s `in_days` (EVA2).
    expect(registered).toBe(765);
    expect(unregistered.length).toBeLessThanOrEqual(unregisteredAtMost);
    // A fall is kept: lower the number above to the new count in the same change.
    expect(unregistered.length).toBe(unregisteredAtMost);
  });
});
