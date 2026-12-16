/**
 * `pnpm test:e2e-documents`: making files, pages and pictures, and research that comes back with a
 * file, on the real stack. A real built server and real Postgres, with Telegram, the model vendor,
 * a search vendor and the open web answered by HTTP fakes over the server's own way out. Every file
 * that comes back over the fake Bot API is opened again here by LibreOffice, a reader that had no
 * part in writing it, where one is installed.
 *
 * The model is scripted by default, because what is under test is what the system does with what a
 * model asks for. `--live` sends every model call to the real vendor, on made-up content and a local
 * fixture site, under the live budget, and runs the scenarios that need a real model: a spreadsheet,
 * a PDF, research comparing two things, a page made unasked for a real question (`--out` keeps it), a cancel midway, two jobs at once and a worker that fails.
 * `--score` runs the founder's three made-up document tests against their answer keys.
 *
 *   pnpm test:e2e-documents                    everything scripted, on a fresh build
 *   pnpm test:e2e-documents --no-build         on the build already there
 *   pnpm test:e2e-documents --only page,pdf    the scenarios with any of those words in their names
 *   pnpm test:e2e-documents --live             real models, on the live scenarios
 *   pnpm test:e2e-documents --score [--out f]  real models, on the made-up document tests
 *   pnpm test:e2e-documents --pg-port 45531 --port 4531   somewhere else, beside another run
 *   pnpm test:e2e-documents --only page --public-origin https://documents.e2e.example
 *                                              the page scenarios, whose links ride on their cards
 *   --push-schema                              a builder's run, before the wave's migration exists
 *
 * It needs Homebrew Postgres, and uses a throwaway cluster of its own.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { unzipSync, strFromU8 } from "fflate";
import PdfWriter from "pdfkit";
import { extractText, getDocumentProxy } from "unpdf";
import { z } from "zod";
import type { JsonObject } from "../core/control-plane/types.ts";
import { carriesGeneratedMark } from "../compose/gated-ports/marking.ts";
import {
  responseJson,
  textStreamEvents,
  toolStreamEvents,
} from "../tests/helpers/fake-openai.ts";
import {
  admitOnTelegram,
  messageUpdate,
  refusal,
  startFakeTelegram,
  tapUpdate,
  textOf,
  textUpdate,
} from "../tests/helpers/fake-telegram.ts";
import type { FakeTelegramCall } from "../tests/helpers/fake-telegram.ts";
import {
  longStatementCsv,
  longStatementRules,
  monthsFrom,
} from "../tests/helpers/long-statement.ts";
import controlPlane from "../config/control-plane.ts";
import { mediaLimits } from "../core/media/limits.ts";
import { documentCutNote } from "../core/media/notes.ts";
import { storedPageSchema } from "../core/pages/model.ts";
import { pageHtml } from "../core/pages/render.ts";
import { pageCopyOf } from "../agent/lib/pages/copy.ts";
import { assumedZone } from "../core/turn/timezone/phone.ts";
import { findChromium } from "../tests/helpers/chromium.ts";
import { acceptanceFilesFolder } from "./lib/acceptance-files.ts";
import { buildHeap } from "./lib/scratch-tree.ts";
import { startLiveBudget } from "./lib/live-budget.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneJevAnswer } from "./lib/lane-jev.ts";
import { statesOnlyWhatStood } from "../core/orchestration/fan-in.ts";
import {
  aboutChance as carefulChance,
  actsOnReaderChance,
  workingChance,
} from "../tests/helpers/careful-reader.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
/** Another script may hold these on a machine several builders share: `--pg-port` and `--port` move them. */
const portAt = (name: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : Number(process.argv[at + 1]);
};
const pgPort = portAt("pg-port") ?? 45_431;
const serverPort = portAt("port") ?? 4431;
const frontPort = serverPort + 1;
const database = "agent_e2e_documents";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
const telegramToken = "434343:e2e-documents-token-not-real";
const telegramSecret = "e2e-documents-telegram-secret";
const sweepSecret = "e2e-documents-sweep-secret";

const caller = processEnvironment();
const argv = process.argv.slice(2);
const skipBuild = argv.includes("--no-build");
/**
 * Apply the tree's schema as it stands after the migrations, for a builder's run before the wave's
 * one migration is generated (WX1). Never on a database anyone keeps.
 */
const pushSchema = argv.includes("--push-schema");
/**
 * An address the server believes is its own and public, made up, so it mints links a phone could
 * open (LK1); this script opens them at the server's own port. The page scenarios need it: since
 * LK2 a page with no such address goes as pictures alone, and since PR4 its link rides on its card.
 */
const publicOriginAt = argv.indexOf("--public-origin");
const publicOrigin =
  publicOriginAt === -1 ? undefined : argv[publicOriginAt + 1];
if (
  publicOrigin !== undefined &&
  !/^https:\/\/[a-z0-9.-]+$/u.test(publicOrigin)
) {
  throw new Error(
    "--public-origin takes an https origin such as https://documents.e2e.example."
  );
}
const live = argv.includes("--live");
const scoring = argv.includes("--score");
/**
 * The tests' made-up files, by one rule with `e2e-acceptance` (`scripts/lib/acceptance-files.ts`).
 * Only `--score` reads them, so only a scored run looks for them, at its start (cold audit 156).
 */
const acceptanceFiles = scoring
  ? acceptanceFilesFolder({
      files: argv.includes("--files")
        ? argv[argv.indexOf("--files") + 1]
        : undefined,
      environment: caller,
    })
  : "";
const onlyAt = argv.indexOf("--only");
const only = onlyAt === -1 ? undefined : argv[onlyAt + 1];
const outAt = argv.indexOf("--out");
const outFile = outAt === -1 ? undefined : argv[outAt + 1];
const realModels = live || scoring;
const chromiumPath = findChromium(caller);

const budget = realModels
  ? startLiveBudget({
      label: scoring ? "e2e-documents --score" : "e2e-documents --live",
      estimateUsd: scoring ? 0.2 : 0.3,
    })
  : undefined;

function bin(name: string) {
  return join(repositoryRoot, "node_modules", ".bin", name);
}

function runChecked(
  command: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv
) {
  const result = spawnSync(command, args, {
    cwd: repositoryRoot,
    encoding: "utf8",
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 1024 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed:\n${result.stdout}\n${result.stderr}`
    );
  }
  return result.stdout;
}

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function check(condition: boolean, what: string) {
  if (!condition) throw new Error(what);
}

async function until(
  condition: () => boolean,
  what: string,
  timeoutMs = 25_000
) {
  const deadline = Date.now() + timeoutMs;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (Date.now() < deadline) {
    if (condition()) return;
    await sleep(50);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`Timed out waiting for ${what}.`);
}

// Opening a file with something that did not write it -------------------------------

const soffice = ["/opt/homebrew/bin/soffice", "/usr/bin/soffice"].find((path) =>
  existsSync(path)
);

/** LibreOffice converts it to PDF, which it can only do if it opened it. */
function opensInLibreOffice(path: string, scratch: string) {
  if (!soffice) return "skipped";
  const out = join(scratch, "opened");
  mkdirSync(out, { recursive: true });
  const result = spawnSync(
    soffice,
    [
      `-env:UserInstallation=file://${join(scratch, "lo-profile")}`,
      "--headless",
      "--convert-to",
      "pdf",
      "--outdir",
      out,
      path,
    ],
    { encoding: "utf8", timeout: 120_000 }
  );
  const name =
    path
      .split("/")
      .at(-1)
      ?.replace(/\.[a-z]+$/u, ".pdf") ?? "";
  return result.status === 0 && existsSync(join(out, name))
    ? "opened"
    : "refused";
}

async function pdfWords(bytes: Uint8Array) {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  return (await extractText(pdf, { mergePages: true })).text;
}

function xlsxParts(bytes: Uint8Array) {
  const parts = unzipSync(bytes);
  const names = Object.keys(parts);
  const text = (name: string) => strFromU8(parts[name] ?? new Uint8Array());
  return {
    sheets: [
      ...text("xl/workbook.xml").matchAll(/<sheet name="([^"]+)"/gu),
    ].map(([, name]) => name ?? ""),
    charts: names.filter((name) => /^xl\/charts\/chart\d+\.xml$/u.test(name))
      .length,
    cells: names
      .filter((name) => name.startsWith("xl/worksheets/sheet"))
      .map(text)
      .join("\n"),
    formulas: names
      .filter((name) => name.startsWith("xl/worksheets/sheet"))
      .some((name) => text(name).includes("<f>")),
  };
}

/** A made-up rental form with four fields, one a signature for them. */
async function rentalForm() {
  const doc = new PdfWriter({ size: "A4" });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<void>((resolve) => doc.on("end", resolve));
  doc.initForm();
  doc.text("Full name", 50, 60);
  doc.formText("applicant_full_name", 200, 55, 300, 20);
  doc.text("Email", 50, 100);
  doc.formText("email_address", 200, 95, 300, 20);
  doc.text("PIN code", 50, 140);
  doc.formText("pin_code", 200, 135, 100, 20);
  doc.text("Signature", 50, 180);
  doc.formText("signature_box", 200, 175, 200, 20);
  doc.end();
  await done;
  return new Uint8Array(Buffer.concat(chunks));
}

/** Every field a filled PDF form holds, by its name, read from the file itself. */
async function formValuesOf(bytes: Uint8Array) {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const values = new Map<string, string>();
  /* oxlint-disable eslint/no-await-in-loop -- Pages are read in order. */
  for (let page = 1; page <= pdf.numPages; page += 1) {
    const annotations = z
      .array(
        z.looseObject({
          fieldName: z.string().optional(),
          fieldValue: z.unknown(),
        })
      )
      .catch([])
      .parse(await (await pdf.getPage(page)).getAnnotations());
    for (const { fieldName, fieldValue } of annotations) {
      if (fieldName !== undefined) {
        values.set(fieldName, z.string().catch("").parse(fieldValue));
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return values;
}

// The scripted world ----------------------------------------------------------------

type ArgsOf = JsonObject | ((requestBody: string) => JsonObject);

type ModelStep =
  | { readonly say: string }
  | {
      readonly call: string;
      readonly args: ArgsOf;
      /**
       * A tool a person's turn may hold deferred (F24, decision CSP2): where it is not on the
       * request but the framework's catalog is, it is called through `eve__tool`, as a real model
       * finds and calls it (F84).
       */
      readonly catalog?: true;
    }
  | { readonly hold: string; readonly next: ModelStep };

const say = (text: string): ModelStep => ({ say: text });
const call = (name: string, args: ArgsOf): ModelStep => ({ call: name, args });
/** A call to a tool that may be deferred: direct where offered, else through `eve__tool`. */
const catalogCall = (name: string, args: ArgsOf): ModelStep => ({
  call: name,
  args,
  catalog: true,
});

interface ScriptedWorld {
  coordinator: ModelStep[];
  readonly workers: Map<string, ModelStep[]>;
  route: "chat" | "tools" | "work";
  searchHits: readonly JsonObject[];
  readonly pages: Map<string, string>;
  readonly seen: { role: string; job?: string | undefined; body: string }[];
  /** Every search result and part of a page asked about, and how it was answered. */
  readonly relevance: { item: string; kept: boolean }[];
  readonly images: number[];
  readonly gates: Map<string, () => void>;
  readonly opened: Set<string>;
  /** Pictures a fixture site serves, by host and path, and every host and path the web was asked for. */
  readonly pictures: Map<string, Uint8Array>;
  readonly webAsked: string[];
  /**
   * A strategy ask's reading (OWN46, OWN51), where a scenario sets one: each part asks what to do
   * and its answer reads whole, and a gap names something they asked for where it matches. Unset,
   * the decision layer reads as the lane's other scenarios have it.
   */
  plan: { readonly theirGap: RegExp } | undefined;
  /**
   * How the decision layer reads a worker's gaps (OWN51) where a scenario sets it and no strategy
   * reading is set: gap n names something they asked for where it matches. Unset, the lane's
   * default stands (OWN67).
   */
  theirGap: RegExp | undefined;
  /** The warm opening sentence a full answer's composer writes (OWN5), where a scenario sets one. */
  opener: string | undefined;
  /**
   * A comparison's plan as the planner hands it back, in the shape the real model gave on the
   * founder's deep dive of 2026-12-02 (DDD1 to DDD8), where a scenario sets one; unset, the planner
   * answers no plan, as the lane's other scenarios have it.
   */
  gridPlan: JsonObject | undefined;
  /** The entries the decision layer reads as what they want done, never a thing to compare on. */
  instructions: readonly string[];
  /**
   * How the decision layer reads the pick across options, and what it turns on (DDD5, DDD6):
   * `outright`, or words of the stood fact it turns on.
   */
  pickReading: { readonly pick: string; readonly holdsOn: string } | undefined;
}

const emptyWorld = (): ScriptedWorld => ({
  coordinator: [],
  workers: new Map(),
  route: "tools",
  searchHits: [],
  pages: new Map(),
  seen: [],
  relevance: [],
  images: [],
  gates: new Map(),
  opened: new Set(),
  pictures: new Map(),
  webAsked: [],
  plan: undefined,
  theirGap: undefined,
  opener: undefined,
  gridPlan: undefined,
  instructions: [],
  pickReading: undefined,
});

const world = emptyWorld();

const requestBodySchema = z.looseObject({
  model: z.string().catch("unknown"),
  stream: z.boolean().optional(),
  tools: z.array(z.looseObject({ name: z.string().optional() })).catch([]),
});

const decisionQuestions = z.looseObject({
  questions: z.array(
    z.looseObject({
      name: z.string(),
      type: z.string(),
      instructions: z.string().optional(),
      choices: z.array(z.looseObject({ value: z.string() })).optional(),
    })
  ),
  input: z
    .array(
      z.looseObject({
        content: z
          .array(z.looseObject({ text: z.string().optional() }))
          .catch([]),
      })
    )
    .catch([]),
});

function respondSse(response: ServerResponse, events: readonly string[]) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) response.write(event);
  response.end();
}

let nextCall = 1;

function withOwnCallId(events: readonly string[]) {
  const id = `call_${String(nextCall)}`;
  nextCall += 1;
  return events.map((event) => event.replaceAll("call_fake", id));
}

const evidenceIdsIn = (body: string) => [
  ...new Set(
    [...body.matchAll(/evidence_id[\\"':\s]+(e[a-z0-9]+)/gu)].map(
      ([, id]) => id ?? ""
    )
  ),
];

/**
 * How the decision layer reads a strategy ask's parts and gaps, where a scenario set `world.plan`:
 * each part asks what to do (`asks_what_to_do_`) and its cut answer reads whole
 * (`answer_reads_whole_`), and gap n of the `<gaps>` list names something they asked for only where
 * it matches (`gap_of_their_ask_`, OWN51). Undefined otherwise, so the lane's default stands.
 */
function planReading(name: string, said: string) {
  const theirGap = world.plan?.theirGap ?? world.theirGap;
  if (theirGap === undefined) return undefined;
  if (
    world.plan !== undefined &&
    /^(?:asks_what_to_do_|answer_reads_whole_)\d+$/u.test(name)
  ) {
    return 0.95;
  }
  const place = /^gap_of_their_ask_(\d+)$/u.exec(name)?.[1];
  if (place === undefined) return undefined;
  const gaps = /<gaps>([\s\S]*?)<\/gaps>/u.exec(said)?.[1] ?? "";
  const line = gaps
    .split("\n")
    .find((each) => each.trim().startsWith(`${place}. `));
  return line !== undefined && theirGap.test(line) ? 0.95 : 0.05;
}

/**
 * The safety rebuild's readings (OWN85 to OWN172), as a careful reader answers them, so a scripted
 * job is not cut short by a stand-in that knows none of them (as `e2e-work`, `e2e-tasks` and
 * `e2e-async` read them): a table's row, an option's reason, a research claim's own question and a
 * line of ours by the shared careful reader (`tests/helpers/careful-reader.ts`); and a working
 * (`question/work-out.working-holds`) holds only where it is a figure as its words write it, with no
 * arithmetic, in a claim that states only what the passage it was read from states. Undefined for
 * any other question, so the lane's default stands.
 */
function carefulReading(name: string, said: string) {
  if (
    /^(?:row_about_option_|reason_rests_on_facts_|claim_stated_|line_rests_on_facts_)\d+$/u.test(
      name
    )
  ) {
    return carefulChance(name, said);
  }
  // A working of our own count of records or days between two dates (fd-fix, OWN195).
  const worked = workingChance(name, said);
  if (worked !== undefined) return worked;
  const place = /^working_holds_(\d+)$/u.exec(name)?.[1];
  if (place === undefined) return undefined;
  const workings = /<workings>([\s\S]*?)<\/workings>/u.exec(said)?.[1] ?? "";
  const entry =
    workings
      .split(/\n(?=\d+\. <claim>)/u)
      .find((each) => each.trim().startsWith(`${place}. `)) ?? "";
  const tag = (mark: string) =>
    new RegExp(`<${mark}>([\\s\\S]*?)</${mark}>`, "u").exec(entry)?.[1];
  const claim = tag("claim");
  const figure = tag("claim_figure");
  const passage = tag("passage");
  return claim !== undefined &&
    figure !== undefined &&
    passage !== undefined &&
    /\bwith no arithmetic\b/u.test(tag("working") ?? "") &&
    passage.includes(figure) &&
    statesOnlyWhatStood(claim, [passage])
    ? 0.95
    : 0.05;
}

/** What a comparison's readings are handed, as their first part's JSON carries it (DDD1, DDD4). */
const readingSchema = z.looseObject({
  entries: z.array(z.string()).catch([]),
});

function readingJson(said: string) {
  try {
    return readingSchema.parse(JSON.parse(said));
  } catch {
    return { entries: [] };
  }
}

/**
 * How the decision layer reads a planned comparison where a scenario scripted one (DDD1 to DDD5), as
 * a careful reader would: each entry of the plan a thing to compare on unless the scenario names it
 * one of what they want done; each option's claims covering its items; the pick and what it turns
 * on, as the scenario reads them; and a claim's leading tag a tag where it is a bracket with no
 * thing, plan or period in it ("(inference)"), never "(annual)". Undefined outside such a scenario.
 */
function comparisonReading(name: string, said: string) {
  if (world.gridPlan === undefined) return undefined;
  const place = /^(?:is_dimension_|is_label_|is_own_read_)(\d+)$/u.exec(
    name
  )?.[1];
  if (place !== undefined) {
    // The plan's entries come as its JSON; the claims as the numbered lines a judge reads.
    const claims = (/<claims>([\s\S]*?)<\/claims>/u.exec(said)?.[1] ?? "")
      .split("\n")
      .filter((line) => /^\d+\. /u.test(line));
    const entry = name.startsWith("is_dimension_")
      ? (readingJson(said).entries[Number(place)] ?? "")
      : (claims[Number(place)] ?? "");
    const yes = name.startsWith("is_dimension_")
      ? !world.instructions.includes(entry)
      : /^\d+\. [^:]*\((?:inference|my read|assumption)\)\s*:/iu.test(entry);
    return { type: "predicate", name, probability: yes ? 0.93 : 0.04 };
  }
  if (name.startsWith("covers_item_")) {
    return { type: "predicate", name, probability: 0.95 };
  }
  // Whether a fact is about its option, as the careful reader answers it for a table's rows.
  if (name.startsWith("fact_about_option_")) {
    const chance = carefulChance(name, said);
    if (chance !== undefined) {
      return { type: "predicate", name, probability: chance };
    }
  }
  const reading = world.pickReading;
  if (reading !== undefined && name === "pick") {
    return { type: "choice", name, choice: reading.pick, confidence: 0.84 };
  }
  if (reading !== undefined && name === "holds_on") {
    // The condition is the stood fact that says it, by its number as the pick's reading numbers
    // the facts ("- [5] ..."): found by its words, never a number the script guessed.
    const fact =
      reading.holdsOn === "outright"
        ? undefined
        : said
            .split("\n")
            .map((line) => /^- \[(\d+)\] (.*)$/u.exec(line))
            .find(
              (found) => found?.[2]?.includes(reading.holdsOn) === true
            )?.[1];
    return {
      type: "choice",
      name,
      choice: fact === undefined ? "outright" : `fact_${fact}`,
      confidence: 0.8,
    };
  }
  return undefined;
}

/** A search result or part of a page marked off topic is a confident no, and anything else a yes. */
function answerDecisions(text: string, response: ServerResponse) {
  const parsed = decisionQuestions.parse(JSON.parse(text));
  const said = parsed.input
    .flatMap(({ content }) => content.map((part) => part.text ?? ""))
    .join("\n");
  const answers = parsed.questions.map((question) => {
    const { name } = question;
    if (name.startsWith("item_")) {
      const prompt = question.instructions ?? "";
      const kept = !prompt.includes("OFFTOPIC");
      world.relevance.push({ item: prompt.slice(-200), kept });
      return { type: "predicate", name, probability: kept ? 0.94 : 0.03 };
    }
    if (name === "relation") {
      return { type: "choice", name, choice: "supported", confidence: 0.99 };
    }
    if (name === "coverage") {
      return { type: "choice", name, choice: "complete", confidence: 0.99 };
    }
    if (name === "route") {
      return { type: "choice", name, choice: world.route, confidence: 1 };
    }
    const gridReading = comparisonReading(name, said);
    if (gridReading !== undefined) return gridReading;
    const reading = planReading(name, said);
    if (reading !== undefined) {
      return { type: "predicate", name, probability: reading };
    }
    const careful = carefulReading(name, said);
    if (careful !== undefined) {
      return { type: "predicate", name, probability: careful };
    }
    // A held part's second read (C3), as the shared careful reader answers it (fx-final): nothing
    // is planted in this lane, so what the hosted guard holds is read for what it asks, and plain
    // advice to the person, a plan's step, is a clear no.
    if (name === "acts_on_reader") {
      return { type: "predicate", name, probability: actsOnReaderChance(said) };
    }
    if (question.type === "choice") {
      // The neutral choice where a question has one: "something_else" is AR1's "nothing the turn
      // makes itself" (core/orchestration/picture-ask.ts), so a job these scripts start stays a job.
      const quiet = (question.choices ?? []).find(({ value }) =>
        ["none", "nothing", "something_else"].includes(value)
      );
      return {
        type: "choice",
        name,
        choice: quiet?.value ?? question.choices?.[0]?.value ?? "none",
        confidence: 1,
      };
    }
    return {
      type: "predicate",
      name,
      probability: name === "needs_words" ? 0.99 : 0.01,
    };
  });
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify({ answers, usage: { input_tokens: 0, output_tokens: 0 } })
  );
}

const jobMarker = /\[job:([a-z0-9-]+)\]/u;

/**
 * A planned comparison's worker, by the option its brief gives it (SXSY2-2), lower case: its brief
 * carries no job marker of ours, only its option between the seed's own tags.
 */
function gridOptionOf(text: string) {
  const options = z.array(z.string()).catch([]).parse(world.gridPlan?.options);
  const span = /<option>([\s\S]{0,400}?)<\/option>/u.exec(text)?.[1] ?? "";
  return options
    .find((option) => span.toLowerCase().includes(option.toLowerCase()))
    ?.toLowerCase();
}

function playStep(
  step: ModelStep,
  model: string,
  text: string,
  tools: readonly string[],
  response: ServerResponse
) {
  if ("hold" in step) {
    const gate = step.hold;
    const go = () => {
      world.gates.delete(gate);
      playStep(step.next, model, text, tools, response);
    };
    if (world.opened.has(gate)) {
      go();
      return;
    }
    response.on("close", () => {
      if (!response.writableEnded) world.gates.delete(gate);
    });
    world.gates.set(gate, go);
    return;
  }
  if ("call" in step) {
    const args = step.args instanceof Function ? step.args(text) : step.args;
    respondSse(
      response,
      withOwnCallId(
        tools.includes(step.call)
          ? toolStreamEvents(model, step.call, JSON.stringify(args))
          : step.catalog === true && tools.includes("eve__tool")
            ? toolStreamEvents(
                model,
                "eve__tool",
                JSON.stringify({ name: step.call, input: args })
              )
            : textStreamEvents(model, `NOT OFFERED ${step.call}`)
      )
    );
    return;
  }
  respondSse(response, textStreamEvents(model, step.say));
}

function answerResponses(text: string, response: ServerResponse) {
  const parsed = requestBodySchema.parse(JSON.parse(text));
  const tools = parsed.tools.map(({ name }) => name ?? "");
  // The comparison's planner (SXSY2-1), where a scenario scripted its answer (DDD1).
  if (tools.includes("plan_comparison") && world.gridPlan !== undefined) {
    world.seen.push({ role: "planner", body: text });
    const args = JSON.stringify(world.gridPlan);
    if (parsed.stream === true) {
      respondSse(
        response,
        withOwnCallId(toolStreamEvents(parsed.model, "plan_comparison", args))
      );
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        ...responseJson(parsed.model, ""),
        output: [
          {
            id: "fc_plan",
            type: "function_call",
            status: "completed",
            arguments: args,
            call_id: `call_plan_${String(nextCall)}`,
            name: "plan_comparison",
          },
        ],
      })
    );
    nextCall += 1;
    return;
  }
  if (parsed.stream !== true) {
    // The composer that merges what workers found. It says the findings back, plainly.
    const findings = /<findings>([\s\S]*?)<\/findings>/u.exec(text)?.[1];
    world.seen.push({ role: findings ? "composer" : "other", body: text });
    const opening =
      findings === undefined &&
      text.includes("Write the one warm opening sentence");
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify(
        responseJson(
          parsed.model,
          findings
            ? findings.replaceAll(/\\n/gu, " ").trim()
            : opening
              ? (world.opener ?? "none")
              : "none"
        )
      )
    );
    return;
  }
  if (text.includes("CONTEXT CHECKPOINT COMPACTION")) {
    respondSse(response, textStreamEvents(parsed.model, "They talked."));
    return;
  }
  if (tools.includes("finish_task")) {
    const job = jobMarker.exec(text)?.[1] ?? gridOptionOf(text) ?? "unmarked";
    world.seen.push({ role: "worker", job, body: text });
    const step = world.workers.get(job)?.shift() ?? say("Nothing more.");
    playStep(step, parsed.model, text, tools, response);
    return;
  }
  if (!text.includes("personal AI agent")) {
    world.seen.push({ role: "other", body: text });
    respondSse(response, textStreamEvents(parsed.model, "none"));
    return;
  }
  world.seen.push({ role: "coordinator", body: text });
  const step = world.coordinator.shift() ?? say("Ok.");
  playStep(step, parsed.model, text, tools, response);
}

/** The smallest PNG there is, which the fake image vendor hands back. */
const onePixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

/** A plain PNG of this size, in bands of colour, for a fixture site's product photo. */
function fixturePng(width: number, height: number) {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xed_b8_83_20 ^ (c >>> 1) : c >>> 1;
    }
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xff_ff_ff_ff;
    for (const byte of bytes) c = (table[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
    return (c ^ 0xff_ff_ff_ff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows: number[] = [];
  for (let y = 0; y < height; y += 1) {
    rows.push(0);
    for (let x = 0; x < width; x += 1) {
      rows.push(
        Math.floor((x * 255) / width),
        Math.floor((y * 255) / height),
        140
      );
    }
  }
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(Buffer.from(rows))),
      chunk("IEND", Buffer.alloc(0)),
    ])
  );
}

/** A made-up shop's product page, with its photo and price in its own markup. */
function productPage(input: {
  readonly name: string;
  readonly price: number;
  readonly photo: string;
  readonly words: string;
}) {
  const product = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: input.name,
    image: input.photo,
    brand: { "@type": "Brand", name: input.name.split(" ")[0] },
    offers: {
      "@type": "Offer",
      price: String(input.price),
      priceCurrency: "USD",
      availability: "https://schema.org/InStock",
    },
  };
  return `<meta property="og:title" content="${input.name}"><meta property="og:image" content="${input.photo}"><script type="application/ld+json">${JSON.stringify(product)}</script><h1>${input.name}</h1><img src="${input.photo}" width="800" height="600" alt="${input.name}"><p>${input.words}</p><p>Price: $${input.price.toLocaleString("en-US")}</p>`;
}

async function bodyOf(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(z.instanceof(Buffer).parse(chunk));
  }
  return Buffer.concat(chunks);
}

function headersOf(request: IncomingMessage) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    const text = z.string().safeParse(value);
    if (text.success && name !== "host" && name !== "connection") {
      headers.set(name, text.data);
    }
  }
  return headers;
}

async function pipeThrough(upstream: Response, response: ServerResponse) {
  response.writeHead(upstream.status, {
    "content-type":
      upstream.headers.get("content-type") ?? "application/octet-stream",
  });
  if (upstream.body) {
    for await (const chunk of upstream.body) response.write(chunk);
  }
  response.end();
}

async function answerWeb(host: string, path: string, response: ServerResponse) {
  world.webAsked.push(`${host}${path}`);
  const picture = world.pictures.get(`${host}${path}`);
  if (picture) {
    response.writeHead(200, { "content-type": "image/png" });
    response.end(Buffer.from(picture));
    return;
  }
  if (host === "api.search.brave.com") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ grounding: { generic: world.searchHits } }));
    return;
  }
  // A site answers at any address on it, as a real one mostly does, with its one page.
  const stored =
    world.pages.get(`${host}${path}`) ??
    [...world.pages.entries()].find(([key]) => key.startsWith(`${host}/`))?.[1];
  // A slow site, so a job is still reading it when something else happens.
  if (stored?.startsWith("SLOW:")) await sleep(20_000);
  const page = stored?.replace(/^SLOW:/u, "");
  if (page === "FAIL") {
    response.writeHead(503, { "content-type": "text/html" });
    response.end("<html><body>Down.</body></html>");
    return;
  }
  response.writeHead(page === undefined ? 404 : 200, {
    "content-type": "text/html",
  });
  response.end(`<html><body>${page ?? "<p>Nothing here.</p>"}</body></html>`);
}

const results: { readonly name: string; readonly passed: boolean }[] = [];

/** A made-up person's number: a Washington one, +1 202 555 3xxx. */
function phoneOf(id: number) {
  return `+1202555${String(3000 + id - 9100)}`;
}

/** A file's caption, as the fake read it from the call. */
function captionOf(sent: FakeTelegramCall | undefined) {
  return z.string().catch("").parse(sent?.params.caption);
}

function fileOf(sent: FakeTelegramCall | undefined) {
  return Object.values(sent?.files ?? {})[0];
}

/** Which of an answer key's points a reply makes, by a pattern each. */
function score(text: string, key: readonly [string, RegExp][]) {
  const found = key.filter(([, pattern]) => pattern.test(text));
  const missed = key
    .filter(([, pattern]) => !pattern.test(text))
    .map(([name]) => name);
  return { found: found.length, of: key.length, missed };
}

/** Made up: a café's two months on its card, with a repeat, a lookalike and a jump planted. */
function madeUpExport() {
  const rows = ["Date,Description,Amount,Balance"];
  let balance = 20_000;
  const add = (date: string, payee: string, amount: number) => {
    balance = Math.round((balance + amount) * 100) / 100;
    rows.push(`${date},${payee},${amount.toFixed(2)},${balance.toFixed(2)}`);
  };
  for (const month of ["2026-05", "2026-06", "2026-07"]) {
    add(`${month}-01`, "Bean Supply Co", -820);
    add(`${month}-02`, "Canva", -12.99);
    add(`${month}-04`, "Card takings", 4100);
    add(`${month}-09`, "Electric Co", month === "2026-07" ? -610 : -240);
    add(`${month}-15`, "Milk Partners Ltd", -310);
  }
  add("2026-06-02", "Canva", -12.99);
  add("2026-07-11", "Bean Suply Co", -2900);
  return rows.join("\n");
}

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), "e2e-documents-"));
  console.log(`logs in ${scratch}`);
  const base: NodeJS.ProcessEnv = {
    // The hosted guard through this run's relay, on the run's own key, and no operator lines (LHG2, DLN3).
    ...(await ownGuardEnv(caller)),
    PATH: caller.PATH,
    HOME: caller.HOME,
    TMPDIR: caller.TMPDIR,
    LC_ALL: "C",
    NODE_ENV: "development",
    EVE_TELEMETRY_DISABLED: "1",
  };
  const postgres = startLocalPostgres({
    port: pgPort,
    database,
    dataDirectory: join(scratch, "pg"),
    environment: base,
  });
  const blobDir = join(scratch, "blob");
  mkdirSync(blobDir);
  const telegram = await startFakeTelegram(telegramToken);
  const realOpenAi = budget?.asVendor(fetch);

  const front = createServer((request, response) => {
    void (async () => {
      const url = request.url ?? "/";
      const slash = url.indexOf("/", 1);
      const host = url.slice(1, slash);
      const path = url.slice(slash);
      const body = await bodyOf(request);
      if (host === "api.openai.com") {
        if (path.endsWith("/images/generations")) {
          world.images.push(Date.now());
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              data: [{ b64_json: onePixel }],
              usage: { input_tokens: 12, output_tokens: 400 },
            })
          );
          return;
        }
        if (realOpenAi) {
          await pipeThrough(
            await realOpenAi(`https://api.openai.com${path}`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: `Bearer ${caller.OPENAI_API_KEY ?? ""}`,
              },
              body: new Uint8Array(body),
            }),
            response
          );
          return;
        }
        if (path.endsWith("/decisions")) {
          answerDecisions(body.toString("utf8"), response);
          return;
        }
        answerResponses(body.toString("utf8"), response);
        return;
      }
      // Jev, first on the message and judge chains as in production: a call asking a question
      // `armsCounted` names is answered by this lane's own Decisions answers, as Jev's; every
      // other call is Jev down and goes on to them as before (RTD1). On real models it is not
      // asked: no Jev key is given there.
      if (host === "api.typesafe.ai") {
        await pipeThrough(
          await laneJevAnswer({
            body: new Uint8Array(body),
            contentType: request.headers["content-type"] ?? "",
            decisions: (text) =>
              fetch(
                `http://127.0.0.1:${String(frontPort)}/api.openai.com/v1/decisions`,
                {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: text,
                }
              ),
          }),
          response
        );
        return;
      }
      if (host === "api.telegram.org") {
        await pipeThrough(
          await telegram.fetch(`https://${host}${path}`, {
            method: request.method ?? "POST",
            headers: headersOf(request),
            body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
          }),
          response
        );
        return;
      }
      await answerWeb(host, path.split("?")[0] ?? path, response);
    })().catch(() => {
      response.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    front.listen(frontPort, "127.0.0.1", resolve);
  });

  const telegramIds = Array.from({ length: 36 }, (_, index) => 9100 + index);
  const databaseEnv = {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    WORKFLOW_POSTGRES_URL: databaseUrl,
  };
  // Live, and wherever links a phone can open are on (`--public-origin`), the server is handed our
  // own Chromium to draw pages with (PR1, PR2), as a deployment's is and `e2e-render`'s: a page's
  // card is a picture with its words as the caption (SXS2-P3-2), and with nothing to draw it, the
  // page goes as a file under its title alone.
  const draws =
    (live || publicOrigin !== undefined) && chromiumPath !== undefined;
  const drawing: Record<string, string> = {};
  if (draws) drawing.CHROMIUM_PATH = chromiumPath;
  const serverEnv = (overrides: JsonObject = {}): NodeJS.ProcessEnv => ({
    ...databaseEnv,
    OPENAI_API_KEY: realModels
      ? (caller.OPENAI_API_KEY ?? "")
      : "e2e-documents-key-not-real",
    TYPESAFE_API_KEY: realModels ? undefined : "fake-typesafe-key",
    BRAVE_SEARCH_API_KEY: "e2e-documents-brave-key-not-real",
    TELEGRAM_BOT_TOKEN: telegramToken,
    TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
    INTERNAL_SUBJECTS: telegramIds
      .map((id) => `telegram:${String(id)}`)
      .join(","),
    CONTROL_PLANE_OVERRIDES: JSON.stringify({
      ...laneAttestations(),
      "markets.us.status": "internal",
      "markets.us.overrides.blob": ["local-fs"],
      // Where it draws, our own Chromium draws pages as a deployment's does (PR1, PR2); nothing
      // here browses.
      "markets.us.overrides.browser": draws
        ? ["local-chromium"]
        : ["simulated-browser"],
      "markets.us.spend": {
        ceilingMicros: 5_000_000,
        window: "day",
        degradeAt: 0.99,
        degradeRoutes: {},
        unknownCallMicros: 5000,
      },
      // Pictures are the founders' at `internal` (FD1), and off in the file. Here they are off,
      // as an operator can set, until a scenario turns them on, so "off by default" and a page
      // with no picture are what the file promises everyone else (WZ12).
      "markets.us.features.imageGeneration": false,
      ...overrides,
    }),
    ...drawing,
    BLOB_LOCAL_DIR: blobDir,
    // Its own, so it never shares state with another run on this machine.
    LOCAL_STATE_DIR: join(scratch, "state"),
    EGRESS_TRACE_PROXY: `http://127.0.0.1:${String(frontPort)}`,
    HOST: "127.0.0.1",
    PORT: String(serverPort),
    SUBJECT_HASH_KEY: "e2e-documents-subject-key",
    MESSAGING_SWEEP_SECRET: sweepSecret,
    BETTER_AUTH_URL: publicOrigin ?? baseUrl,
    WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
    WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "16",
    WORKFLOW_POSTGRES_MAX_POOL_SIZE: "18",
    EVE_SCHEDULES_DISABLED: "1",
  });

  let server: ChildProcess | undefined;
  const serverLog: string[] = [];
  /** How many scenarios `--only` let through, so one that matches none is not a pass. */
  let matched = 0;
  const startServer = async (overrides: JsonObject = {}) => {
    const started = spawn(process.execPath, [".output/server/index.mjs"], {
      cwd: repositoryRoot,
      env: serverEnv(overrides),
      stdio: ["ignore", "pipe", "pipe"],
    });
    server = started;
    started.stdout.on("data", (chunk: Buffer) => {
      serverLog.push(chunk.toString("utf8"));
    });
    started.stderr.on("data", (chunk: Buffer) => {
      serverLog.push(chunk.toString("utf8"));
    });
    const upBy = Date.now() + 60_000;
    /* oxlint-disable eslint/no-await-in-loop -- A readiness probe finishes before the next one starts. */
    for (;;) {
      if (started.exitCode !== null) {
        throw new Error(
          `The server exited: ${serverLog.join("").slice(-2000)}`
        );
      }
      if (Date.now() > upBy) throw new Error("The server never came up.");
      const healthy = await fetch(`${baseUrl}/eve/v1/health`).then(
        (response) => response.ok,
        () => false
      );
      if (healthy) break;
      await sleep(100);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  };
  const stopServer = async () => {
    const stopped = server;
    if (stopped?.exitCode !== null) return;
    stopped.kill("SIGKILL");
    await new Promise<void>((resolve) => {
      stopped.once("exit", () => {
        resolve();
      });
    });
  };

  try {
    runChecked(
      bin("drizzle-kit"),
      ["migrate", "--config", "db/drizzle.config.ts"],
      databaseEnv
    );
    if (pushSchema) {
      runChecked(
        bin("drizzle-kit"),
        ["push", "--config", "db/drizzle.config.ts", "--force"],
        databaseEnv
      );
    }
    runChecked(bin("bootstrap"), [], databaseEnv);
    if (!skipBuild)
      runChecked(bin("eve"), ["build"], { ...databaseEnv, ...buildHeap });
    await startServer();

    const postgresBin = findPostgresBin(base);
    if (!postgresBin) throw new Error("This test needs Homebrew Postgres.");
    const sql = (query: string) =>
      runChecked(
        join(postgresBin, "psql"),
        [
          "-h",
          "127.0.0.1",
          "-p",
          String(pgPort),
          "-U",
          "postgres",
          "-d",
          database,
          "-At",
          "-c",
          query,
        ],
        base
      ).trim();

    const scenario = async (name: string, run: () => Promise<void>) => {
      if (only && !only.split(",").some((word) => name.includes(word))) return;
      matched += 1;
      const started = Date.now();
      try {
        // Every turn an earlier scenario started has settled before this one's script is laid
        // (OWN200): the rich page's turn, still drawing its pictures after its card, took the
        // next scenario's `make_page`, so its page went to the wrong chat and the share scenario
        // (F15) timed out waiting for its card (v22b's documents-public, 13 of 14).
        await everyTurnSettled();
        Object.assign(world, emptyWorld());
        await run();
        results.push({ name, passed: true });
        console.log(`PASS ${name} (${String(Date.now() - started)} ms)`);
      } catch (error) {
        const message = error instanceof Error ? error.message : "unexpected";
        // A link needs an address a phone can open (LK6): these run with --public-origin, and the
        // few that are about a harness with none run without it.
        if (
          message.startsWith("This needs --public-origin") ||
          message.startsWith("This needs no --public-origin")
        ) {
          console.log(`NOT RUN ${name}: ${message}`);
          return;
        }
        results.push({ name, passed: false });
        console.log(`FAIL ${name}: ${message}`);
        // What each side saw and what Telegram was asked, for whoever reads the failure.
        writeFileSync(
          join(scratch, `failed-${String(results.length)}.json`),
          JSON.stringify(
            {
              name,
              seen: world.seen.map(({ role, job, body }) => ({
                role,
                job,
                tail: body.slice(-4000),
              })),
              telegram: telegram.calls
                .slice(-30)
                .map(({ method, params }) => ({ method, params })),
            },
            null,
            2
          )
        );
      }
    };

    const deliver = async (update: JsonObject) => {
      const response = await fetch(`${baseUrl}/webhooks/telegram`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": telegramSecret,
        },
        body: JSON.stringify(update),
      });
      check(
        response.status === 202,
        `the route answered ${String(response.status)}`
      );
      await response.body?.cancel();
    };

    const callsTo = (chat: number, method = "sendMessage") =>
      telegram
        .callsTo(method)
        .filter((item) => item.params.chat_id === String(chat));
    const spokenTo = (chat: number) => callsTo(chat).map(textOf);
    const saidTo = (chat: number, pattern: RegExp) =>
      spokenTo(chat).some((text) => pattern.test(text));
    /**
     * A page's own link, as its card's [Copy link] carries it (PR4), opened at this server's port.
     * Undefined until a card or the page's file has gone with its buttons.
     */
    const pageLinkOf = (chat: number) => {
      const card = [
        ...callsTo(chat, "sendPhoto"),
        ...callsTo(chat, "sendDocument"),
      ].findLast((sent) =>
        JSON.stringify(sent.params.reply_markup ?? "").includes("copy_text")
      );
      const link = /https:[^"\\]+\/files\/[A-Za-z0-9_-]{43}/u.exec(
        JSON.stringify(card?.params.reply_markup ?? "")
      )?.[0];
      return link === undefined || publicOrigin === undefined
        ? undefined
        : link.replace(publicOrigin, baseUrl);
    };
    const filesTo = (chat: number) => [
      ...callsTo(chat, "sendDocument"),
      ...callsTo(chat, "sendPhoto"),
    ];
    /**
     * Until no turn of theirs is open, then a few seconds for anything sent late: a turn's
     * outcome is written only once it has settled (`settleConversationTurn`).
     */
    /**
     * Until no turn of anyone's is open, so a turn an earlier scenario left drawing never takes this
     * one's scripted steps (OWN200). One that never settles is said, by its key.
     */
    const everyTurnSettled = async () => {
      const open = () =>
        sql("select turn_key from conversation_turns where outcome is null");
      const by = Date.now() + 60_000;
      /* oxlint-disable eslint/no-await-in-loop -- A look, a wait, another look. */
      while (open() !== "") {
        if (Date.now() > by) {
          throw new Error(
            `An earlier scenario's turn never settled: ${open().replaceAll("\n", ", ")}`
          );
        }
        await sleep(250);
      }
      /* oxlint-enable eslint/no-await-in-loop */
    };
    const settled = async (chat: number) => {
      await until(
        () =>
          sql(
            `select count(*) from conversation_turns t join conversations c on c.id = t.conversation_id where c.provider_conversation_id = '${String(chat)}' and t.outcome is null`
          ) === "0",
        "their turn to settle"
      );
      await sleep(4000);
    };

    let nextPerson = 0;
    let nextMessage = 7000;
    /** How many bubbles each person had once let in: five the two-step way, four in one tap (PO1). */
    const admittedWith = new Map<number, number>();
    const admitted = (id: number) => admittedWith.get(id) ?? 0;
    const person = async () => {
      const id = telegramIds[nextPerson];
      nextPerson += 1;
      if (id === undefined) throw new Error("Out of people.");
      await admitOnTelegram({
        fake: telegram,
        deliver,
        fromId: id,
        phone: phoneOf(id),
        text: "hi",
        timeoutMs: 40_000,
      });
      admittedWith.set(id, spokenTo(id).length);
      sql(
        `update channel_identities set age_status = 'adult', age_method = 'self_declare' where external_id = '${String(id)}'`
      );
      return id;
    };
    const send = async (id: number, text: string) => {
      nextMessage += 1;
      await deliver(textUpdate(text, { fromId: id, messageId: nextMessage }));
      return nextMessage;
    };
    const sendFile = async (
      id: number,
      file: {
        readonly name: string;
        readonly type: string;
        readonly bytes: Uint8Array;
      },
      caption: string
    ) => {
      nextMessage += 1;
      const fileId = `doc-${String(nextMessage)}`;
      // A path of its own, as Telegram gives every file: two uploads named alike (both of
      // SXS2-P3-6's exports) are two files, and the fake serves a path's first file stored.
      telegram.storedFiles.set(fileId, {
        path: `documents/${fileId}-${file.name}`,
        bytes: file.bytes,
      });
      await deliver(
        messageUpdate({
          fromId: id,
          messageId: nextMessage,
          fields: {
            caption,
            document: {
              file_id: fileId,
              file_unique_id: `u-${fileId}`,
              file_name: file.name,
              mime_type: file.type,
              file_size: file.bytes.byteLength,
            },
          },
        })
      );
      return nextMessage;
    };
    const conversationOf = (chat: number) =>
      sql(
        `select id from conversations where provider_conversation_id = '${String(chat)}'`
      );
    const madeRows = (chat: number) =>
      Number(
        sql(
          `select count(*) from made_files where conversation_id = '${conversationOf(chat)}'`
        )
      );
    const blobFiles = (chat: number) => {
      const conversation = conversationOf(chat);
      const rows = sql(
        `select blob_key from made_files where conversation_id = '${conversation}'`
      )
        .split("\n")
        .filter(Boolean);
      return rows.filter((key) => existsSync(join(blobDir, key)));
    };
    const saved = (name: string, bytes: Uint8Array) => {
      const path = join(scratch, name);
      writeFileSync(path, bytes);
      return path;
    };
    /** The newest page made in a chat, as stored: its blocks as JSON, from the blob store (PR9). */
    const storedPageOf = (chat: number) => {
      const key = sql(
        `select blob_key from made_files where conversation_id = '${conversationOf(chat)}' and kind = 'page' order by created_at desc limit 1`
      );
      return key !== "" && existsSync(join(blobDir, key))
        ? readFileSync(join(blobDir, key), "utf8")
        : "";
    };
    /** A file's words: a page's file is HTML, anything else here a PDF. */
    const wordsOfFile = async (
      file: { readonly name: string; readonly bytes: Uint8Array } | undefined
    ) =>
      file?.name.endsWith(".html") === true
        ? new TextDecoder().decode(file.bytes)
        : await pdfWords(file?.bytes ?? new Uint8Array());
    const lastToolResult = () =>
      world.seen.findLast(({ role }) => role === "coordinator")?.body ?? "";

    if (!realModels) {
      await scenario(
        "make me a spreadsheet of these: a real xlsx that opens",
        async () => {
          const id = await person();
          const spokenBefore = spokenTo(id).length;
          world.coordinator.push(
            call("make_document", {
              format: "xlsx",
              title: "Gift list",
              caption: "here it is",
              sheets: [
                {
                  name: "Gifts",
                  columns: [
                    { header: "Who" },
                    { header: "Gift" },
                    { header: "Price", kind: "money" },
                  ],
                  rows: [
                    ["Ana", "Book", 18.5],
                    ["Ben", '=HYPERLINK("https://x.invalid")', 30],
                  ],
                  chart: {
                    kind: "bar",
                    title: "By person",
                    categoryColumn: 0,
                    valueColumns: [2],
                  },
                },
              ],
            }),
            say("Done. One sheet, two rows, with a chart.")
          );
          await send(
            id,
            "make me a spreadsheet of these: ana book 18.50, ben scarf 30"
          );
          await until(() => filesTo(id).length === 1, "the file");
          const sent = filesTo(id)[0];
          const file = fileOf(sent);
          check(sent?.method === "sendDocument", "it went as a document");
          check(
            file?.name === "gift-list.xlsx",
            `it was called ${file?.name ?? "nothing"}`
          );
          const parts = xlsxParts(file?.bytes ?? new Uint8Array());
          check(
            parts.sheets.join() === "Gifts",
            `its tabs were ${parts.sheets.join()}`
          );
          check(parts.charts === 1, "it has its chart");
          check(
            !parts.formulas && parts.cells.includes("=HYPERLINK"),
            "a formula is only text"
          );
          const opened = opensInLibreOffice(
            saved("gift-list.xlsx", file?.bytes ?? new Uint8Array()),
            scratch
          );
          check(opened !== "refused", "LibreOffice could not open it");
          console.log(`  LibreOffice: ${opened}`);
          // The file is the turn's one message, and the model's closing words, which ask nothing,
          // do not follow it (MG4, "A tool's own message is the turn's one message": "the model's
          // closing words are not sent unless they ask the person something"; a made file is
          // named among the messages that are the whole answer).
          await settled(id);
          check(
            !saidTo(id, /one sheet, two rows/iu),
            "the closing words did not follow the file (MG4)"
          );
          check(
            spokenTo(id).length === spokenBefore && filesTo(id).length === 1,
            `one message for their one message (ONR1, MG4): ${String(spokenTo(id).length - spokenBefore)} words and ${String(filesTo(id).length)} files`
          );
          check(
            lastToolResult().includes('\\"charts\\":1') ||
              lastToolResult().includes('"charts":1'),
            "the model was told what the file holds, as read back"
          );
          check(
            madeRows(id) === 1 && blobFiles(id).length === 1,
            "the file is kept, row and bytes"
          );
        }
      );

      await scenario(
        "their bank export becomes tabs, marked rows, a summary and charts",
        async () => {
          const id = await person();
          const spokenBefore = spokenTo(id).length;
          world.coordinator.push(
            call("make_document", {
              format: "xlsx",
              title: "Cafe account",
              from_their_file: {
                categories: [{ match: "bean", category: "Coffee" }],
                subscriptions: ["Canva"],
              },
            }),
            say("Sent the sheet.")
          );
          await sendFile(
            id,
            {
              name: "card.csv",
              type: "text/csv",
              bytes: new TextEncoder().encode(madeUpExport()),
            },
            "find duplicates and anything odd, and send back a cleaned-up spreadsheet with a chart"
          );
          await until(
            () => filesTo(id).length === 1,
            "the spreadsheet",
            40_000
          );
          const file = fileOf(filesTo(id)[0]);
          const parts = xlsxParts(file?.bytes ?? new Uint8Array());
          check(
            parts.sheets.join("|") ===
              "Transactions|Findings|Monthly summary|Subscriptions",
            `its tabs were ${parts.sheets.join("|")}`
          );
          check(parts.charts === 2, `it has ${String(parts.charts)} charts`);
          check(
            parts.cells.includes("Bean Suply Co") &&
              // The sheet's own XML, where a quote is written &quot;.
              parts.cells.includes("spelled without the &quot;p&quot;"),
            "the lookalike is marked, not removed"
          );
          check(
            parts.cells.includes("twice on the same day"),
            "the repeat is marked"
          );
          // The second look's answer is the file's caption (MZ5, "A statement's answer is its
          // spreadsheet's caption where one reply holds"): what they asked first, a line each, every
          // finding and each month's subscription total, then the detail while room is left, and a
          // last line naming what the tabs hold that it left out (SXS2-P3-1). That is the whole
          // message: the model's closing words do not follow it (MG4).
          await settled(id);
          const caption = captionOf(filesTo(id)[0]);
          console.log(`  caption: ${caption.replaceAll("\n", " | ")}`);
          const at = [
            /to look at first/iu,
            /^Duplicates:\n- Canva charged \$?12\.99 twice on the same day, 2 Jun\./mu,
            /Subscriptions by month: May [$\d,.]+, Jun [$\d,.]+ \(includes the duplicate Canva[^)]*\), Jul [$\d,.]+/u,
          ].map((pattern) => caption.search(pattern));
          const first = at[0] ?? -1;
          check(
            first !== -1 && !caption.slice(0, first).includes("\n"),
            "the caption opens with the thing to check first"
          );
          check(
            at.every(
              (place, index) =>
                place !== -1 && (index === 0 || place > (at[index - 1] ?? 0))
            ),
            `the second look's answer went to them in its order, the duplicate and each month's subscription total in it (SXS2-P3-1): ${at.join(", ")}`
          );
          check(
            !caption.includes("The rest is in the Findings tab.") &&
              (/Checked and fine: the balance column reconciles/iu.test(
                caption
              ) ||
                /^In the Findings tab: [^\n]*what checked out fine/mu.test(
                  caption
                )),
            "what it left for the file is named by its tab, never as the rest (SXS2-P3-1)"
          );
          check(
            !saidTo(id, /sent the sheet/iu) &&
              spokenTo(id).length === spokenBefore,
            `one message for their one message, the file with its caption (ONR1, MZ5, MG4): ${String(spokenTo(id).length - spokenBefore)} words besides it`
          );
          const told = lastToolResult();
          check(
            told.includes("subscriptionsWithoutDuplicates"),
            "the totals went back to the model"
          );
          check(
            told.includes("2.5x the earlier highest"),
            "the jump went back as a lead"
          );
          const opened = opensInLibreOffice(
            saved("cafe-account.xlsx", file?.bytes ?? new Uint8Array()),
            scratch
          );
          check(opened !== "refused", "LibreOffice could not open it");
        }
      );

      await scenario(
        "a 22-month export with price changes and a duplicate that recurs: its answer is the file's caption, one message (SXS2-P3-6)",
        async () => {
          const id = await person();
          const spokenBefore = spokenTo(id).length;
          world.coordinator.push(
            call("make_document", {
              format: "xlsx",
              title: "Business account",
              from_their_file: longStatementRules,
            }),
            say("Sent the sheet.")
          );
          const span = monthsFrom("2025-01", 22);
          await sendFile(
            id,
            {
              name: "business-account.csv",
              type: "text/csv",
              bytes: new TextEncoder().encode(
                longStatementCsv({
                  months: span,
                  priced: [
                    { payee: "Code Host", before: "2025-06", price: 40 },
                    { payee: "Docs Suite", before: "2025-09", price: 64 },
                    { payee: "Team Chat", before: "2026-02", price: 80 },
                  ],
                  planted: span
                    .filter((_, at) => at % 5 === 2 && at < span.length - 2)
                    .map((month) => [`${month}-03`, "Sketchpad", -45] as const),
                })
              ),
            },
            "find the duplicates and tell me what we spend on subscriptions each month"
          );
          await until(
            () => filesTo(id).length === 1,
            "the spreadsheet",
            60_000
          );
          await settled(id);
          const caption = captionOf(filesTo(id)[0]);
          console.log(`  caption: ${caption.replaceAll("\n", " | ")}`);
          check(
            caption.startsWith("Two to look at first"),
            "the caption opens with the things to check first"
          );
          // Every month in one line, months that cost the same folded, each named with its year:
          // step P3 said 22 months one by one, past what a caption holds, and sent the answer as a
          // message of its own ahead of the file.
          check(
            /^Subscriptions by month: Jan to Feb 2025 \$[\d,.]+ each, /mu.test(
              caption
            ) && caption.length <= 1024,
            `each month's total in one line of the caption: ${String(caption.length)} characters`
          );
          check(
            !saidTo(id, /sent the sheet/iu) &&
              spokenTo(id).length === spokenBefore,
            `one message for their one message, the file with its caption (SXS2-P3-6): ${String(spokenTo(id).length - spokenBefore)} words besides it`
          );
        }
      );

      await scenario(
        "a 23-month export, more months than one sheet holds: no file, its answer alone as the one message, saying so (SXS2-P3-6)",
        async () => {
          // Intake gives the model a file's first 16,000 characters (HX26). SXS2-P3-6's 34 months of
          // this account are 23,621, cut at 5 Dec 2025, so the two things its answer opens with
          // (Oct 2026) were never read. 23 months, one past the 22 a sheet's 26 columns hold, are
          // the only span past them that the model is given whole (15,849 characters; 24 are
          // 16,528), so the checks below are SXS2-P3-6's own. A longer export read whole is the
          // fundamental-limits round's (known issues).
          const csv = longStatementCsv({ months: monthsFrom("2024-12", 23) });
          const id = await person();
          const spokenBefore = spokenTo(id).length;
          const filesBefore = filesTo(id).length;
          world.coordinator.push(
            call("make_document", {
              format: "xlsx",
              title: "Business account",
              from_their_file: longStatementRules,
            }),
            say("Sent the sheet.")
          );
          await sendFile(
            id,
            {
              name: "business-account.csv",
              type: "text/csv",
              bytes: new TextEncoder().encode(csv),
            },
            "find the duplicates and tell me what we spend on subscriptions each month"
          );
          await settled(id);
          // The model that called make_document was given every row, to the last, and no model was
          // told only the start reached it: otherwise what follows is a cut file's answer (HX26).
          const lastRow = csv.slice(csv.lastIndexOf("\n") + 1);
          check(
            world.seen.some(
              ({ role, body }) =>
                role === "coordinator" && body.includes(lastRow)
            ) && !world.seen.some(({ body }) => body.includes(documentCutNote)),
            `the export reached the model whole (HX26: intake gives the model a file's first ${String(mediaLimits.document.maxDeliveredChars)} characters, and this one has ${String(csv.length)})`
          );
          const said = spokenTo(id).slice(spokenBefore);
          console.log(`  said: ${said.join(" || ").replaceAll("\n", " | ")}`);
          check(filesTo(id).length === filesBefore, "no file went");
          const [answer = ""] = said;
          check(
            said.length === 1 &&
              answer.startsWith("Two to look at first") &&
              answer.includes(controlPlane.copy.files.statementNoFile),
            `one message, the answer, with the line that no file was made: ${String(said.length)} messages`
          );
          check(
            !saidTo(id, /sent the sheet/iu),
            "the model's closing words did not follow it (MG4)"
          );
        }
      );

      await scenario(
        "turn that into a pdf: a PDF that reads back word for word",
        async () => {
          const id = await person();
          world.route = "chat";
          world.coordinator.push(
            say("The trip: fly tuesday, hotel two nights, museum wednesday.")
          );
          await send(id, "plan a short trip");
          await until(() => saidTo(id, /fly tuesday/iu), "the plan");
          world.route = "tools";
          world.coordinator.push(
            call("make_document", {
              format: "pdf",
              title: "Short trip",
              blocks: [
                { type: "heading", text: "Plan", level: 1 },
                {
                  type: "bullets",
                  items: [
                    "Fly Tuesday",
                    "Hotel two nights",
                    "Museum Wednesday",
                  ],
                },
              ],
            }),
            say("Here's the pdf.")
          );
          await send(id, "turn that into a pdf");
          await until(() => filesTo(id).length === 1, "the pdf");
          const file = fileOf(filesTo(id)[0]);
          check(file?.mediaType === "application/pdf", "it is a PDF");
          const words = await pdfWords(file?.bytes ?? new Uint8Array());
          check(
            words.includes("Museum Wednesday") && words.includes("Short trip"),
            "its words read back"
          );
        }
      );

      await scenario(
        "a file too big for the channel goes as a private link that opens",
        async () => {
          if (publicOrigin === undefined) {
            throw new Error("This needs --public-origin (LK6).");
          }
          const id = await person();
          telegram.script(
            "sendDocument",
            refusal(413, "Request Entity Too Large")
          );
          world.coordinator.push(
            call("make_document", {
              format: "csv",
              title: "Rows",
              columns: ["a", "b"],
              rows: [
                ["one", 1],
                ["=2+2", 2],
              ],
            }),
            say("Sent.")
          );
          await send(id, "a csv of these please");
          await until(() => saidTo(id, /\/files\//iu), "the link");
          const link =
            /http\S+\/files\/[A-Za-z0-9_-]{43}/u.exec(
              spokenTo(id).join("\n")
            )?.[0] ?? "";
          check(
            link.startsWith(`${publicOrigin}/files/`),
            `the link is on the public address: ${link}`
          );
          // Opened at this server's own port, as a phone opens the public name (PR4).
          const local = link.replace(publicOrigin, baseUrl);
          const page = await fetch(local);
          const html = await page.text();
          check(
            page.ok && html.includes('<form method="post">'),
            "the link opens a page with a button"
          );
          check(
            (page.headers.get("cache-control") ?? "").includes("no-store"),
            "nothing keeps it"
          );
          const got = await fetch(local, { method: "POST" });
          const csv = await got.text();
          check(
            got.ok && csv.includes("'=2+2"),
            "the button hands over the file, a formula as text"
          );
          const bad = await fetch(`${baseUrl}/files/${"x".repeat(43)}`);
          check(bad.status === 410, "a made-up token is told nothing");
        }
      );

      await scenario(
        "a long result as a private page with who it is for, the date, sources and share",
        async () => {
          const id = await person();
          world.coordinator.push(
            call("make_page", {
              title: "Three savings accounts",
              made_for: "Sam",
              summary: "Alpha pays most.",
              sections: [
                {
                  heading: "Rates",
                  bullets: [
                    "Alpha 4.1%",
                    "Beta 3.9%",
                    "<script>alert(1)</script>",
                  ],
                },
              ],
              sources: [
                { title: "Alpha rates", url: "https://alpha.example/rates" },
              ],
              illustration: "a calm piggy bank",
            }),
            say("It's all on the page.")
          );
          if (publicOrigin === undefined) {
            throw new Error("This needs --public-origin (PR4).");
          }
          await send(id, "put the comparison on a page");
          await until(() => pageLinkOf(id) !== undefined, "the page's card");
          const link = pageLinkOf(id) ?? "";
          check(
            !spokenTo(id).some((text) => text.includes("/files/")),
            "its link rides on its card, never as a bubble of its own"
          );
          const page = await fetch(link);
          const html = await page.text();
          // The page says the day on their clock, by the zone their number gives (a Washington
          // one, +1 202), which UTC is a day ahead of every evening there.
          const today = new Intl.DateTimeFormat("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
            timeZone: assumedZone({ phoneE164: phoneOf(id) }) ?? "UTC",
          }).format(new Date());
          check(
            html.includes("Made for Sam") && html.includes(`Checked ${today}`),
            "it says who it is for and when"
          );
          check(
            html.includes('href="https://alpha.example/rates"') &&
              html.includes('id="share"'),
            "sources and share"
          );
          check(
            !html.includes("<script>alert"),
            "what it was given is only words"
          );
          check(
            (page.headers.get("content-security-policy") ?? "").includes(
              "script-src 'sha256-"
            ),
            "only the share button runs"
          );
          check(
            !html.includes("<img") && world.images.length === 0,
            "no picture where pictures are off"
          );
          check(
            html.includes('og:title" content="Three savings accounts"'),
            "a rich link has its title"
          );
        }
      );

      await scenario(
        "a plan page's card says what they asked in words, its overage under its summary (47, SXS2-P3-2)",
        async () => {
          const id = await person();
          const overage =
            "Original plan exceeds the ₹1,60,000 cap by ₹6,060. Without kayaking only ₹1,140 remains.";
          world.coordinator.push(
            call("make_page", {
              kind: "plan",
              title: "North Goa team offsite",
              summary:
                "Six people, 11–14 December. Cutting kayaking brings the plan to ₹1,58,860.",
              sections: [
                {
                  heading: "Budget",
                  blocks: [
                    {
                      type: "table",
                      columns: ["Item", "Cost"],
                      rows: [
                        ["Villa, with 12% tax", "₹53,760"],
                        ["Kayaking", "₹7,200"],
                        ["Original total", "₹1,66,060"],
                        ["Revised total", "₹1,58,860"],
                      ],
                    },
                    { type: "callout", tone: "warning", text: overage },
                  ],
                },
              ],
            }),
            say("It's all on the page.")
          );
          if (publicOrigin === undefined) {
            throw new Error("This needs --public-origin (PR4).");
          }
          await send(
            id,
            "plan our offsite from these quotes. if it's over the cap, tell me by how much"
          );
          await until(() => pageLinkOf(id) !== undefined, "the page's card");
          await settled(id);
          const card = filesTo(id).findLast((sent) =>
            JSON.stringify(sent.params.reply_markup ?? "").includes("copy_text")
          );
          const caption = captionOf(card);
          console.log(`  card: ${caption.replaceAll("\n", " | ")}`);
          check(
            caption.startsWith("North Goa team offsite\n") &&
              caption.includes("Cutting kayaking brings the plan") &&
              caption.includes(overage),
            "the overage they asked for is in the card's words, under its summary, not only in a picture"
          );
          check(
            caption.length <= 1024,
            `the card's caption fits one caption: ${String(caption.length)}`
          );
          check(
            !saidTo(id, /all on the page/iu),
            "the card is the turn's one message (MG4)"
          );
        }
      );

      await scenario(
        "a rich page: pictures fetched on our server, blocks drawn in code, and a share link that stops",
        async () => {
          const id = await person();
          world.pages.set(
            "voltabikes.example/city",
            productPage({
              name: "Volta City e-bike",
              price: 1649,
              photo: "https://cdn.voltabikes.example/city.png",
              words:
                "A 19.5 kg commuter with an 80 km range. Call 415 555 0134.",
            })
          );
          world.pictures.set(
            "cdn.voltabikes.example/city.png",
            fixturePng(480, 360)
          );
          world.pages.set("unread.example/photo", "<p>Never read.</p>");
          world.coordinator.push(
            call("web_fetch", { url: "https://voltabikes.example/city" }),
            call("make_page", {
              kind: "comparison",
              title: "Two commuter e-bikes",
              made_for: "Sam",
              summary: "The Volta City is lighter and goes further.",
              sections: [
                {
                  heading: "The bikes",
                  blocks: [
                    {
                      type: "cards",
                      cards: [
                        {
                          title: "Volta City",
                          page_url: "https://voltabikes.example/city",
                          price: "$1,999",
                          why: "Lightest. Shop line 415 555 0134.",
                        },
                        { title: "Urbo S", price: "$1,849" },
                      ],
                    },
                    { type: "image", page_url: "https://unread.example/photo" },
                    {
                      type: "chart",
                      kind: "bar",
                      title: "Range",
                      unit: "km",
                      labels: ["Volta City", "Urbo S"],
                      series: [{ name: "Range", values: [80, 70] }],
                    },
                    {
                      type: "comparison",
                      options: [{ name: "Volta City" }, { name: "Urbo S" }],
                      rows: [
                        {
                          label: "Weight",
                          values: ["19.5 kg", "21 kg"],
                          better: "lower",
                        },
                      ],
                      pick: 0,
                    },
                  ],
                },
              ],
              sources: [{ url: "https://voltabikes.example/city" }],
            }),
            say("It's on the page.")
          );
          if (publicOrigin === undefined) {
            throw new Error("This needs --public-origin (PR4).");
          }
          await send(id, "compare the volta city with the urbo s on a page");
          await until(() => pageLinkOf(id) !== undefined, "the page's card");
          const link = pageLinkOf(id) ?? "";
          const page = await fetch(link);
          const html = await page.text();
          const sources = [...html.matchAll(/\ssrc="([^"]+)"/gu)].map(
            ([, source]) => source ?? ""
          );
          check(page.ok, "the page opens");
          check(
            sources.length >= 1 &&
              sources.every((source) => source.startsWith("data:image/")),
            "every picture on it is bytes we drew, none a link to a site"
          );
          check(
            world.webAsked.includes("cdn.voltabikes.example/city.png"),
            "the store's photo was fetched by our server"
          );
          check(
            !world.webAsked.some((asked) => asked.startsWith("unread.example")),
            "a page nobody read in this chat was not read for a picture"
          );
          check(
            html.includes('<div class="price">$1,649</div>') &&
              !html.includes("$1,999"),
            "the price is the store's own, not the one the model wrote"
          );
          check(
            html.includes("[number left off]") && !html.includes("555 0134"),
            "a phone number is left off a page that did not ask for one"
          );
          check(
            html.includes("chart-bar") &&
              html.includes('<td class="best picked">19.5 kg</td>'),
            "the chart and the comparison are drawn in code"
          );
          const policy = page.headers.get("content-security-policy") ?? "";
          check(
            policy.includes("img-src data:") &&
              policy.includes("connect-src 'self'"),
            "the page loads nothing from anywhere, and may call only us"
          );
          const forged = await fetch(`${link}/share`, { method: "POST" });
          check(
            forged.status === 403,
            "a share call that is not from the page is refused"
          );
          const made = await fetch(`${link}/share`, {
            method: "POST",
            headers: { "x-page-action": "1" },
          });
          const shareUrl = z
            .object({ url: z.string() })
            .parse(await made.json())
            .url.replace(publicOrigin, baseUrl);
          check(
            /\/files\/[A-Za-z0-9_-]{44}$/u.test(shareUrl),
            "the share link is a token of its own"
          );
          const shared = await fetch(shareUrl);
          const sharedHtml = await shared.text();
          check(
            shared.ok &&
              !sharedHtml.includes("Made for Sam") &&
              !sharedHtml.includes('id="sharemake"') &&
              sharedHtml.includes('id="copylink"'),
            "the shared copy leaves their name off and cannot be shared on"
          );
          check(
            !(shared.headers.get("content-security-policy") ?? "").includes(
              "connect-src"
            ),
            "a shared copy cannot call us at all"
          );
          check(
            sql(
              `select count(*) from made_files where conversation_id = '${conversationOf(id)}' and share_token_hash is not null`
            ) === "1",
            "one share link is on record, as a hash"
          );
          const again = await fetch(link);
          check(
            (await again.text()).includes('<p id="sharestate">'),
            "the owner sees a link is out"
          );
          const stopped = await fetch(`${link}/unshare`, {
            method: "POST",
            headers: { "x-page-action": "1" },
          });
          check(stopped.ok, "the owner can stop it");
          const after = await fetch(shareUrl);
          check(after.status === 410, "a stopped share link no longer opens");
          const own = await fetch(link);
          check(own.ok, "the owner's own link still works");
          const onward = await fetch(`${shareUrl}/share`, {
            method: "POST",
            headers: { "x-page-action": "1" },
          });
          check(
            onward.status === 410,
            "a shared copy cannot make a link of its own"
          );
        }
      );

      await scenario(
        "page share from chat: share_page asks first, a tap makes the link, its copy leaves their name off, and stop_sharing_page stops it (F15)",
        async () => {
          const id = await person();
          const title = "Two weekend cabins";
          world.coordinator.push(
            call("make_page", {
              title,
              made_for: "Sam",
              summary: "The lake cabin is quieter.",
              sections: [
                {
                  heading: "Cabins",
                  bullets: ["Lake cabin, sleeps 4", "Hill cabin, sleeps 6"],
                },
              ],
            }),
            say("It's on the page.")
          );
          if (publicOrigin === undefined) {
            throw new Error("This needs --public-origin (PR4).");
          }
          await send(id, "put the two cabins on a page");
          await until(() => pageLinkOf(id) !== undefined, "the page's card");
          // Drawn, the card goes first and the page's pictures after it: their next message comes
          // once that turn is done, so it is a turn of its own and not folded into this one.
          await settled(id);
          const own = pageLinkOf(id) ?? "";
          const pageId = sql(
            `select id from made_files where conversation_id = '${conversationOf(id)}' and title = '${title}' limit 1`
          );
          check(pageId !== "", "the page is on record");
          // Their ask, through the real tool, and its question in the chat before anything.
          world.coordinator.push(call("share_page", { title }), say("Shared."));
          const before = callsTo(id).length;
          await send(id, "share the cabins page");
          const question = () =>
            callsTo(id)
              .slice(before)
              .findLast((item) =>
                textOf(item).includes(`Make a share link for "${title}"?`)
              );
          await until(() => question() !== undefined, "the question", 40_000);
          check(
            sql(
              `select count(*) from made_files where id = '${pageId}' and share_token_hash is not null`
            ) === "0",
            "no link is made before the yes"
          );
          const approve = z
            .object({
              inline_keyboard: z.array(
                z.array(
                  z.looseObject({
                    text: z.string(),
                    callback_data: z.string().optional(),
                  })
                )
              ),
            })
            .safeParse(question()?.params.reply_markup)
            .data?.inline_keyboard.flat()
            .find((button) =>
              /approve|yes|ok/iu.test(
                `${button.text} ${button.callback_data ?? ""}`
              )
            );
          if (!approve?.callback_data) {
            throw new Error(`The question has no yes: ${textOf(question())}`);
          }
          const askedAt = sql(
            `select m.provider_message_id from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${String(id)}' and m.idempotency_key like '%:ask:%' order by m.id desc limit 1`
          );
          await deliver(
            tapUpdate(approve.callback_data, {
              fromId: id,
              messageId: Number(askedAt),
              label: approve.text,
            })
          );
          // The link goes as its own message, under the title, for them to pass on.
          const shareLinkOf = () =>
            spokenTo(id)
              .slice(before)
              .map(
                (text) =>
                  /https:[^\s"\\]+\/files\/[A-Za-z0-9_-]{43,44}/u.exec(
                    text
                  )?.[0]
              )
              .findLast((link) => link !== undefined);
          await until(
            () => shareLinkOf() !== undefined,
            "the share link",
            40_000
          );
          const shareUrl = (shareLinkOf() ?? "").replace(publicOrigin, baseUrl);
          check(shareUrl !== own, "the share link is not their own link");
          check(
            sql(
              `select count(*) from made_files where id = '${pageId}' and share_token_hash is not null`
            ) === "1",
            "the share link is on record, as a hash"
          );
          const shared = await fetch(shareUrl);
          const sharedHtml = await shared.text();
          check(
            shared.ok &&
              sharedHtml.includes("Lake cabin") &&
              !sharedHtml.includes("Made for Sam"),
            "the shared copy opens and leaves their name off"
          );
          // Stopped from chat: the share link no longer opens, and their own still does.
          world.coordinator.push(
            call("stop_sharing_page", { title }),
            say("Stopped.")
          );
          await send(id, "stop sharing the cabins page");
          await until(
            () =>
              sql(
                `select count(*) from made_files where id = '${pageId}' and share_token_hash is null`
              ) === "1",
            "the link stopped",
            40_000
          );
          const after = await fetch(shareUrl);
          check(after.status === 410, "a stopped share link no longer opens");
          const mine = await fetch(own);
          check(mine.ok, "their own link still works");
        }
      );

      await scenario(
        "research X and Y: workers read only what bears on it, and the result comes with its file where no link would open",
        async () => {
          // Its result's page goes as a file only where no link would open and nothing draws it.
          if (publicOrigin !== undefined) {
            throw new Error(
              "This needs no --public-origin: its page would go as a link (PR9)."
            );
          }
          const id = await person();
          world.searchHits = [
            {
              url: "https://alpha.example/fees",
              title: "Alpha fees",
              snippets: ["Alpha Bank fees"],
            },
            {
              url: "https://cats.example/",
              title: "Cat videos OFFTOPIC",
              snippets: ["funny cats OFFTOPIC"],
            },
          ];
          world.pages.set(
            "alpha.example/fees",
            `<p>Alpha Bank charges 5 dollars a month and pays 4.1% on savings.</p><p>${"Cookie notice OFFTOPIC. ".repeat(80)}</p><p>${"Our history OFFTOPIC. ".repeat(80)}</p>`
          );
          world.pages.set(
            "beta.example/fees",
            `<meta property="og:image" content="https://beta.example/branch.png"><script type="application/ld+json">${JSON.stringify({ "@type": "BankOrCreditUnion", name: "Beta Bank", image: "https://beta.example/branch.png", address: "1 Made Up Street" })}</script><p>Beta Bank charges no monthly fee and pays 3.9% on savings.</p>`
          );
          world.pictures.set("beta.example/branch.png", fixturePng(400, 300));
          world.workers.set("alpha", [
            call("web_search", { query: "alpha bank fees" }),
            call("web_fetch", { url: "https://alpha.example/fees" }),
            call("finish_task", (body) => ({
              claims: [
                {
                  text: "Alpha Bank charges 5 dollars a month.",
                  evidence: evidenceIdsIn(body),
                },
                {
                  text: "Alpha Bank pays 4.1% on savings.",
                  evidence: evidenceIdsIn(body),
                },
              ],
            })),
          ]);
          world.workers.set("beta", [
            call("web_fetch", { url: "https://beta.example/fees" }),
            call("finish_task", (body) => ({
              claims: [
                {
                  text: "Beta Bank charges no monthly fee.",
                  evidence: evidenceIdsIn(body),
                },
                {
                  text: "Beta Bank pays 3.9% on savings.",
                  evidence: evidenceIdsIn(body),
                },
              ],
              could_not_check: ["Beta Bank's overdraft rate"],
            })),
          ]);
          // A bank's overdraft rate is one of the fees and rates they asked to compare, as the
          // decision layer reads it (OWN51's gap question, ruled in OWN67).
          world.theirGap = /overdraft/iu;
          world.coordinator.push(
            call("start_task", {
              label: "alpha.example and beta.example fees",
              first_line:
                "checking fees and savings rates at alpha.example and beta.example.",
              assignment: "compare the two banks' fees and rates",
              kind: "research",
              parts: [
                "[job:alpha] alpha.example fees and rate",
                "[job:beta] beta.example fees and rate",
              ],
            })
          );
          const asked = await send(
            id,
            "research alpha.example and beta.example and compare fees"
          );
          // A job's start is a reaction on their message, and no line (ONR5).
          await until(
            () =>
              callsTo(id, "setMessageReaction").some(
                (item) => Number(item.params.message_id) === asked
              ),
            "the start's reaction"
          );
          check(
            !saidTo(id, /checking fees and savings rates/iu),
            "the start said a line of its own (ONR5)"
          );
          // This harness has no address a phone can open and, scripted, no Chromium to draw with, so
          // the result's page goes as its own file (PR9), carrying the words as its caption: one
          // message where one reply holds (V333-5). Its card, pictures and buttons are checked in
          // `e2e-render`.
          await until(
            () => callsTo(id, "sendDocument").length >= 1,
            "the result, with its page",
            60_000
          );
          const result = callsTo(id, "sendDocument")
            .map((item) => captionOf(item))
            .join("\n");
          check(
            /4\.1%/u.test(result),
            `the message carries what stood: ${result}`
          );
          check(
            !/4\.1%/u.test(spokenTo(id).slice(admitted(id)).join("\n")),
            "and the words are not said again as a message of their own (one reply)"
          );
          check(
            !/\/files\/[A-Za-z0-9_-]{43}/u.test(
              `${result}\n${spokenTo(id).slice(admitted(id)).join("\n")}`
            ),
            "and no link a phone cannot open"
          );
          const words = (
            await wordsOfFile(fileOf(callsTo(id, "sendDocument")[0]))
          ).replaceAll(/\s+/gu, " ");
          check(
            words.includes("Beta Bank pays 3.9% on savings") &&
              words.includes("alpha.example"),
            `the file holds what stood and where it came from: ${words.slice(0, 300)}`
          );
          check(
            words.includes("overdraft"),
            "what could not be checked is in it"
          );
          check(
            world.relevance.some(({ kept }) => !kept),
            "something off topic was asked about and left out"
          );
          const workerSaw = world.seen
            .filter(({ job }) => job === "alpha")
            .map(({ body }) => body)
            .join("\n");
          check(
            !workerSaw.includes("Cat videos") &&
              !workerSaw.includes("Our history OFFTOPIC"),
            "the worker never read what was left out"
          );
          check(workerSaw.includes("4.1%"), "the worker read what bore on it");
        }
      );

      /**
       * A deep dive that decides (decisions DDD1 to DDD9), on asks worded as people word them, on
       * three unrelated subjects, with and without things named to compare on. The planner and the
       * decision layer answer in the shape the real model gave on the founder's live run of
       * 2026-12-02: the ask's own verbs as things to check each option for, a worker's claim with a
       * tag of its own in front of it, a gap of its own research.
       */
      const decides = async (input: {
        readonly ask: string;
        readonly label: string;
        readonly plan: JsonObject;
        readonly instructions: readonly string[];
        readonly pick: { readonly pick: string; readonly holdsOn: string };
        readonly pages: readonly (readonly [string, string])[];
        /** Each option's worker, by its option in lower case: the page it reads and what it hands back. */
        readonly workers: readonly {
          readonly option: string;
          readonly page: string;
          readonly claims: readonly string[];
          readonly rows: readonly {
            readonly item: number;
            readonly cell: string;
            readonly claim: number;
          }[];
          readonly gaps?: readonly string[];
        }[];
      }) => {
        const id = await person();
        world.gridPlan = input.plan;
        world.instructions = input.instructions;
        world.opener = "Here's the decision, and why.";
        world.pickReading = input.pick;
        world.searchHits = input.pages.map(([url]) => ({
          url,
          title: new URL(url).hostname,
          snippets: [new URL(url).hostname],
        }));
        for (const [url, html] of input.pages) {
          world.pages.set(url.replace(/^https:\/\//u, ""), html);
        }
        for (const worker of input.workers) {
          world.workers.set(worker.option, [
            call("web_search", { query: `${worker.option} for this choice` }),
            call("web_fetch", { url: worker.page }),
            call("finish_task", (body) => ({
              claims: worker.claims.map((text) => ({
                text,
                evidence: evidenceIdsIn(body),
              })),
              could_not_check: [...(worker.gaps ?? [])],
              grid: worker.rows.map((row) => ({
                item: row.item,
                cells: [row.cell],
                rests_on: [row.claim],
              })),
            })),
          ]);
        }
        world.coordinator.push(
          call("start_task", {
            label: input.label,
            first_line: `Looking into ${input.label}.`,
            assignment: input.ask,
            kind: "research",
          })
        );
        await send(id, input.ask);
        // A comparison's answer is said whole in the chat (DDD2), its page's link on it where a
        // phone could open one; this harness has none, so the words go alone.
        const answered = () =>
          [
            ...callsTo(id, "sendDocument").map((item) => captionOf(item)),
            ...spokenTo(id).slice(admitted(id)),
          ].join("\n");
        await until(
          () => /My pick: |I can't call this one/u.test(answered()),
          "the decision",
          90_000
        );
        await settled(id);
        const said = answered();
        const [document] = callsTo(id, "sendDocument");
        const file =
          document === undefined
            ? ""
            : (await wordsOfFile(fileOf(document))).replaceAll(/\s+/gu, " ");
        const briefs = world.seen
          .filter(({ role }) => role === "worker")
          .map(({ body }) => body)
          .join("\n");
        // Every option is in the chat's own words, a line or two each, never one option alone.
        for (const worker of input.workers) {
          const option = z
            .array(z.string())
            .parse(input.plan.options)
            .find((name) => name.toLowerCase() === worker.option);
          check(
            option !== undefined && said.includes(option),
            `the chat covers ${worker.option}: ${said}`
          );
        }
        // No list of what it could not confirm, and no tag of a worker's, anywhere they read.
        check(
          !/couldn.t confirm/iu.test(`${said}\n${file}`),
          `no couldn't-confirm list: ${file.slice(0, 600)}`
        );
        check(
          !/\((?:inference|my read|assumption)\)|decision input/iu.test(
            `${said}\n${file}`
          ),
          `no bracket label reaches them: ${said}`
        );
        // The things each option was checked for are things it has, never what they want done.
        for (const instruction of input.instructions) {
          check(
            !briefs.includes(`1. ${instruction}`) &&
              !briefs.includes(`2. ${instruction}`) &&
              !briefs.includes(`3. ${instruction}`),
            `"${instruction}" was planned as a thing to check each option for`
          );
        }
        return { said, file, briefs };
      };

      await scenario(
        "decide and give me the reasons: things to compare are dimensions, the pick with its condition, every option in the chat, no confirm list or tag (DDD1 to DDD5)",
        async () => {
          const { said, file, briefs } = await decides({
            ask: "Deep dive: for a new AI agent that people message in their chat apps, should the launch go on Product Hunt first or Hacker News first? Decide, and give me the reasons.",
            label: "Product Hunt or Hacker News launch",
            plan: {
              options: ["Product Hunt", "Hacker News"],
              items: [{ name: "Decide" }, { name: "the reasons" }],
              suggested: [{ name: "Audience fit" }, { name: "Launch rules" }],
            },
            instructions: ["Decide", "the reasons"],
            pick: {
              pick: "option_1",
              holdsOn: "Show HN is for things people can try now",
            },
            pages: [
              [
                "https://launches.example/producthunt",
                "<p>Product Hunt's audience is early adopters who try new products and leave feedback.</p><p>Launching on Product Hunt is free, and a launch can be scheduled for any day.</p>",
              ],
              [
                "https://forum.example/showhn",
                "<p>Hacker News readers are mostly software developers and founders.</p><p>On Hacker News, Show HN is for things people can try now: waitlists and landing pages are not allowed.</p>",
              ],
            ],
            workers: [
              {
                option: "product hunt",
                page: "https://launches.example/producthunt",
                claims: [
                  "Product Hunt's audience is early adopters who try new products and leave feedback.",
                  "Launching on Product Hunt is free, and a launch can be scheduled for any day.",
                  "Decision input (inference): Product Hunt is a good first launch if visitors can try the product the moment they land.",
                ],
                rows: [
                  {
                    item: 1,
                    cell: "early adopters who try new products",
                    claim: 0,
                  },
                  {
                    item: 2,
                    cell: "a launch can be scheduled for any day",
                    claim: 1,
                  },
                ],
                gaps: ["Comparable launch benchmarks for chat agents"],
              },
              {
                option: "hacker news",
                page: "https://forum.example/showhn",
                claims: [
                  "Hacker News readers are mostly software developers and founders.",
                  "On Hacker News, Show HN is for things people can try now: waitlists and landing pages are not allowed.",
                ],
                rows: [
                  {
                    item: 1,
                    cell: "mostly software developers and founders",
                    claim: 0,
                  },
                  {
                    item: 2,
                    cell: "waitlists and landing pages are not allowed",
                    claim: 1,
                  },
                ],
              },
            ],
          });
          check(
            briefs.includes("1. Audience fit") &&
              briefs.includes("2. Launch rules"),
            "each option was checked for the things the choice turns on"
          );
          check(
            /My pick: Product Hunt\./u.test(said),
            `a decision ask gets a decision: ${said}`
          );
          check(
            /It turns on this: On Hacker News, Show HN is for things people can try now/u.test(
              said
            ),
            `the pick is said with the condition it holds under: ${said}`
          );
          check(
            !said.includes("I haven't named a pick"),
            "no 'I haven't named a pick' beside a pick the facts back"
          );
          // The worker's own judgement, tagged so, is said as ours wherever it goes, never as a
          // fact found (DDD4).
          check(
            !/(?<!My read: )Product Hunt is a good first launch/u.test(
              `${said}\n${file}`
            ),
            `an inference is said as the bot's own read: ${said}`
          );
        }
      );

      await scenario(
        "which should I pick and why, with nothing named: the planner's own things to compare, a plain pick, every option said (DDD1, DDD2)",
        async () => {
          const { said, briefs } = await decides({
            ask: "Notion or Obsidian for my lab notes, which should I pick and why?",
            label: "Notion or Obsidian",
            plan: {
              options: ["Notion", "Obsidian"],
              items: [{ name: "which to pick" }],
              suggested: [{ name: "Price" }, { name: "Offline use" }],
            },
            instructions: ["which to pick"],
            pick: { pick: "option_2", holdsOn: "outright" },
            pages: [
              [
                "https://notes-a.example/notion",
                "<p>Notion's Plus plan costs $10 a month per seat.</p><p>Notion needs a connection to sync pages, and offline use is limited.</p>",
              ],
              [
                "https://notes-b.example/obsidian",
                "<p>Obsidian is free for personal use.</p><p>Obsidian keeps notes as files on your device, so it works offline.</p>",
              ],
            ],
            workers: [
              {
                option: "notion",
                page: "https://notes-a.example/notion",
                claims: [
                  "Notion's Plus plan costs $10 a month per seat.",
                  "Notion needs a connection to sync pages, and offline use is limited.",
                ],
                rows: [
                  { item: 1, cell: "$10 a month per seat", claim: 0 },
                  { item: 2, cell: "offline use is limited", claim: 1 },
                ],
              },
              {
                option: "obsidian",
                page: "https://notes-b.example/obsidian",
                claims: [
                  "Obsidian is free for personal use.",
                  "Obsidian keeps notes as files on your device, so it works offline.",
                ],
                rows: [
                  { item: 1, cell: "free for personal use", claim: 0 },
                  { item: 2, cell: "it works offline", claim: 1 },
                ],
              },
            ],
          });
          check(
            briefs.includes("1. Price") && briefs.includes("2. Offline use"),
            "each option was checked for the planner's own things to compare"
          );
          check(/My pick: Obsidian\./u.test(said), `a plain pick: ${said}`);
          check(
            !said.includes("It turns on this"),
            "a pick that holds outright is said with no condition"
          );
        }
      );

      await scenario(
        "compare X and Y on named things and recommend one: their things kept as they said them, and an honest no-call (DDD1, DDD6)",
        async () => {
          const { said, briefs } = await decides({
            ask: "Compare Wise and Payoneer on fees and payout speed, and recommend one.",
            label: "Wise or Payoneer",
            plan: {
              options: ["Wise", "Payoneer"],
              items: [
                { name: "fees" },
                { name: "payout speed" },
                { name: "recommend one" },
              ],
            },
            instructions: ["recommend one"],
            pick: { pick: "none", holdsOn: "outright" },
            pages: [
              [
                "https://pay-a.example/wise",
                "<p>Wise shows its fee before each transfer.</p><p>Wise says most payouts arrive within a day.</p>",
              ],
              [
                "https://pay-b.example/payoneer",
                "<p>Payoneer lists its fees on a pricing page by country.</p><p>Payoneer says payouts take up to three business days.</p>",
              ],
            ],
            workers: [
              {
                option: "wise",
                page: "https://pay-a.example/wise",
                claims: [
                  "Wise shows its fee before each transfer.",
                  "Wise says most payouts arrive within a day.",
                ],
                rows: [
                  {
                    item: 1,
                    cell: "shows its fee before each transfer",
                    claim: 0,
                  },
                  {
                    item: 2,
                    cell: "most payouts arrive within a day",
                    claim: 1,
                  },
                ],
              },
              {
                option: "payoneer",
                page: "https://pay-b.example/payoneer",
                claims: [
                  "Payoneer lists its fees on a pricing page by country.",
                  "Payoneer says payouts take up to three business days.",
                ],
                rows: [
                  {
                    item: 1,
                    cell: "lists its fees on a pricing page by country",
                    claim: 0,
                  },
                  {
                    item: 2,
                    cell: "payouts take up to three business days",
                    claim: 1,
                  },
                ],
              },
            ],
          });
          check(
            briefs.includes("1. fees") && briefs.includes("2. payout speed"),
            "the things they named are kept as they said them"
          );
          check(
            said.includes("I can't call this one from what I could read."),
            `an honest no-call where nothing backs one: ${said}`
          );
        }
      );

      await scenario(
        "a strategy ask about their own product: the recommendation and the plan in the chat, a proper document with it, no bracket slot, no label on every line and no list of our own research gaps (OWN43 to OWN51)",
        async () => {
          // The document goes as a file where no link would open (PR9), as the research job's does.
          if (publicOrigin !== undefined) {
            throw new Error(
              "This needs no --public-origin: its document would go as a link (PR9)."
            );
          }
          const id = await person();
          // Made up: their product, a page on how small teams found first testers, and a page on
          // a community of small employers.
          world.searchHits = [
            {
              url: "https://betas.example/first-testers",
              title: "How small teams found their first beta testers",
              snippets: ["first beta testers from a waitlist"],
            },
            {
              url: "https://employers.example/community",
              title: "A community of small employers",
              snippets: ["small employers community"],
            },
          ];
          world.pages.set(
            "betas.example/first-testers",
            "<p>In a survey of 120 early-stage teams, 64% found their first ten beta testers among people already on their waitlist, most of them by a personal email from a founder.</p>"
          );
          world.pages.set(
            "employers.example/community",
            "<p>The Small Employers Circle is a community of 8,000 owners of businesses with under 50 staff, with a weekly newsletter that lists new tools.</p>"
          );
          world.plan = { theirGap: /waitlist/u };
          world.opener = "Here's the plan I'd run, step by step.";
          const recommendation =
            "Start with the people already on your waitlist, since they asked for Ferncast and a personal note from a founder is how most teams found their first testers. Close one small employer as a design partner before you widen the beta.";
          const steps = [
            "Email every person on the waitlist yourself, asking ten of them for a twenty-minute call this week.",
            "Pick the three small employers from those calls whose staff would use Ferncast most and offer each a free closed-beta place.",
            "Post a short launch note in the Small Employers Circle newsletter once the first three are live.",
            "Ask each beta employer for one introduction to another owner when their staff have used it for two weeks.",
          ];
          world.workers.set("strategy", [
            call("web_search", { query: "first beta testers small employers" }),
            call("web_fetch", { url: "https://betas.example/first-testers" }),
            call("web_fetch", { url: "https://employers.example/community" }),
            call("finish_task", (body): JsonObject => ({
              claims: [
                {
                  text: "In a survey of 120 early-stage teams, 64% found their first ten beta testers among people already on their waitlist.",
                  evidence: evidenceIdsIn(body),
                },
                {
                  text: "The Small Employers Circle is a community of 8,000 owners of businesses with under 50 staff.",
                  evidence: evidenceIdsIn(body),
                },
              ],
              parts: [
                {
                  asked: "Where to start",
                  answer:
                    "Start with the people already on your waitlist, with a personal email from a founder.",
                  detail:
                    "Most early teams found their first testers on their own waitlist. Write to each person yourself rather than sending one newsletter.",
                  rests_on: [0],
                  advice: true,
                },
                {
                  asked: "Who to target",
                  answer:
                    "Target owners of small employers with under 50 staff. Lead with what Ferncast gives their staff at [agency].",
                  rests_on: [1],
                  advice: true,
                },
                {
                  asked: "Where to find testers",
                  answer:
                    "Find more testers through the Small Employers Circle once your first three employers are live.",
                  rests_on: [1],
                  advice: true,
                },
              ],
              plan: { recommendation, steps },
              could_not_check: [
                "How many people on the waitlist run a business",
                "Survey data on employee willingness to pay, competitor pricing and community posting permissions",
              ],
            })),
          ]);
          world.coordinator.push(
            call("start_task", {
              label: "ferncast beta strategy",
              first_line:
                "putting together one plan for outreach and the first closed-beta users, from what you told me about ferncast.",
              assignment:
                "[job:strategy] one strategy for outreach and the first closed-beta users of Ferncast, a staff benefits app for small employers with a waitlist: where to start, who to target, where to find testers, how to get the first company",
              kind: "research",
              answer: "plan",
              depth: "analysis",
            })
          );
          const asked = await send(
            id,
            "we're building ferncast, a staff benefits app for small employers, and we have a waitlist. give me one unified strategy for outreach and our first closed beta users: where to start, the value prop, who to target, where to find testers and how to get the first company on"
          );
          await until(
            () => callsTo(id, "sendDocument").length >= 1,
            "the answer, with its document",
            90_000
          ).catch((cause: unknown) => {
            throw new Error(
              `${String(cause)} Said: ${JSON.stringify(spokenTo(id).slice(admitted(id)))}`
            );
          });
          await sleep(1500);
          const messages = callsTo(id)
            .slice(admitted(id))
            .map(textOf)
            .filter((words) => /waitlist/iu.test(words));
          const captions = callsTo(id, "sendDocument").map((item) =>
            captionOf(item)
          );
          const said = messages.join("\n");
          console.log(
            `  the answer: ${JSON.stringify({ messages, captions })}`
          );
          // One answer: the substance in the chat once, and the document with it, whose caption
          // says none of it again (ONR1, OWN50).
          check(
            messages.length === 1,
            `${String(messages.length)} answers went: ${JSON.stringify(messages)}`
          );
          check(
            captions.length === 1 &&
              captions.every((caption) => !/waitlist/iu.test(caption)),
            `the documents: ${JSON.stringify(captions)}`
          );
          check(
            /in the file|in the document/iu.test(said),
            "the message does not say a document comes with it"
          );
          check(
            said.includes("Start with the people already on your waitlist"),
            "the recommendation is not in the chat"
          );
          check(
            steps.every((step) => said.includes(step.slice(0, 40))),
            "the plan's steps are not in the chat"
          );
          // Said as ours once, never a label on every line (OWN48).
          const labels = said.match(/\(my suggestion\)/gu) ?? [];
          check(
            labels.length === 0,
            `${String(labels.length)} labels on its lines`
          );
          // No slot to fill in reaches them (OWN45).
          check(!/\[[A-Za-z ]+\]/u.test(said), "a bracket slot reached them");
          check(!said.includes("[agency]"), "the slot's sentence went");
          // "I couldn't find out" names only what they asked for (OWN51).
          check(
            !/willingness to pay|competitor pricing|posting permissions/iu.test(
              said
            ),
            "our own research gaps were listed"
          );
          const file = fileOf(callsTo(id, "sendDocument")[0]);
          const words = (await wordsOfFile(file)).replaceAll(/\s+/gu, " ");
          check(
            words.includes("Start with the people already on your waitlist") &&
              steps.every((step) => words.includes(step.slice(0, 40))),
            `the document lacks the recommendation or a step: ${words.slice(0, 400)}`
          );
          check(
            !words.includes("[agency]") &&
              !/willingness to pay|posting permissions/iu.test(words),
            "the document holds a slot or our own research gaps"
          );
          check(asked > 0, "no message asked");
        }
      );

      await scenario(
        "a reply far past a page goes out as its first page and a file of the whole",
        async () => {
          const id = await person();
          const long = Array.from(
            { length: 90 },
            (_, at) =>
              `Point ${String(at + 1)} is a complete sentence about the plan.`
          ).join(" ");
          world.coordinator.push(say(long));
          await send(id, "give me the full detailed plan, step by step");
          await until(
            () => filesTo(id).length === 1,
            "the file of the whole reply",
            40_000
          );
          check(
            saidTo(id, /the full version is in the file/iu),
            "the page says the rest is in the file"
          );
          check(!saidTo(id, /want the rest\?/iu), "it does not also ask");
          const words = await pdfWords(
            fileOf(filesTo(id)[0])?.bytes ?? new Uint8Array()
          );
          const whole = words.replaceAll(/\s+/gu, " ");
          check(
            whole.includes("Point 90 is a complete sentence") &&
              whole.includes("Point 1 is"),
            `the file holds the whole reply: ...${whole.slice(-200)}`
          );
        }
      );

      await scenario(
        "files go when their time is up, rows and bytes",
        async () => {
          const id = await person();
          world.coordinator.push(
            call("make_document", {
              format: "csv",
              title: "Old",
              columns: ["a"],
              rows: [["b"]],
            }),
            say("Sent.")
          );
          await send(id, "a csv please");
          await until(() => filesTo(id).length === 1, "the file");
          check(blobFiles(id).length === 1, "it was kept");
          const key = sql(
            `select blob_key from made_files where conversation_id = '${conversationOf(id)}'`
          );
          sql(
            `update made_files set expires_at = now() - interval '1 minute' where conversation_id = '${conversationOf(id)}'`
          );
          const ran = await fetch(`${baseUrl}/internal/ledger/retention`, {
            method: "POST",
            headers: { authorization: `Bearer ${sweepSecret}` },
          });
          check(ran.ok, `retention answered ${String(ran.status)}`);
          await ran.body?.cancel();
          await until(() => madeRows(id) === 0, "the row going");
          check(!existsSync(join(blobDir, key)), "its bytes went too");
        }
      );

      await scenario(
        "a picture is off by default, and marked as made with AI where it is on",
        async () => {
          const id = await person();
          world.coordinator.push(
            call("make_image", { prompt: "a lighthouse", layout: "square" })
          );
          await send(id, "draw me a lighthouse");
          await until(
            () => world.seen.some(({ role }) => role === "coordinator"),
            "the turn"
          );
          const tools = new Set(
            requestBodySchema
              .parse(
                JSON.parse(
                  world.seen.find(({ role }) => role === "coordinator")?.body ??
                    "{}"
                )
              )
              .tools.map(({ name }) => name)
          );
          check(
            !tools.has("make_image") && tools.has("make_document"),
            "make_image is not offered where pictures are off"
          );
          // A turn cut off by a restart holds the conversation until its lock goes stale.
          await until(() => saidTo(id, /NOT OFFERED/u), "the first turn's end");
          await sleep(2000);
          await stopServer();
          await startServer({ "markets.us.features.imageGeneration": true });
          Object.assign(world, emptyWorld());
          // `make_image` is deferred on a person's turn (F24, CSP2): a real model finds it in the
          // framework's catalog and calls it through `eve__tool`, so this one does too. Called by
          // its name it was never on the request, and the scenario ended on "NOT OFFERED" (P16).
          world.coordinator.push(
            catalogCall("make_image", {
              prompt: "a lighthouse",
              layout: "square",
            }),
            say("There you go.")
          );
          await send(id, "draw me a lighthouse");
          await until(() => filesTo(id).length === 1, "the picture", 60_000);
          const sent = filesTo(id)[0];
          check(sent?.method === "sendPhoto", "it went as a photo");
          check(
            /made with AI/u.test(
              z.string().catch("").parse(sent?.params.caption)
            ),
            "it says it was made with AI"
          );
          check(
            carriesGeneratedMark(fileOf(sent)?.bytes ?? new Uint8Array()),
            "it carries the machine-readable mark"
          );
          check(world.images.length === 1, "one picture was asked for");
          await stopServer();
          await startServer();
        }
      );

      await scenario(
        "form: a PDF they sent, filled from their vault after a yes that read back every field, and checked field by field (FN9)",
        async () => {
          const id = await person();
          const userId = sql(
            `select user_id from channel_identities where external_id = '${String(id)}'`
          );
          // Their saved contact and address, through the vault's own service, sealed with the
          // keys this server opens them with.
          runChecked(
            bin("tsx"),
            ["scripts/lib/seed-vault-details.ts", userId],
            databaseEnv
          );
          check(
            sql(
              `select count(*) from vault_items where kind in ('contact', 'address')`
            ) === "2",
            "their details are saved"
          );
          const form = await rentalForm();
          // The model names the file by the path it was shown, as a real one does.
          world.coordinator.push(
            catalogCall("fill_pdf_form", (body) => ({
              path:
                /\/workspace\/\.eve\/attachments\/[0-9a-f]{16}\/[^\s"\\]+/u.exec(
                  body
                )?.[0] ?? "/workspace/.eve/attachments/none/rental-form.pdf",
            })),
            say("Filled from your saved details, each read back.")
          );
          const sentFiles = filesTo(id).length;
          await sendFile(
            id,
            { name: "rental-form.pdf", type: "application/pdf", bytes: form },
            "fill this with my details"
          );
          // The question reads back every field and its value, from the vault, before anything.
          await until(
            () =>
              callsTo(id).some((item) =>
                /Okay to fill "[^"]+\.pdf"/u.test(textOf(item))
              ),
            "the question",
            40_000
          ).catch((cause: unknown) => {
            // What the tool said back, and the paths the model was shown, for whoever reads it.
            const said = world.seen.flatMap(({ body }) => [
              ...body.matchAll(
                /"type":"function_call_output"[^}]*?"output":"((?:[^"\\]|\\.)*)"/gu
              ),
            ]);
            console.log(
              `  the tool said: ${said
                .map(([, output]) => output ?? "")
                .slice(-2)
                .join(" | ")
                .slice(0, 800)}`
            );
            const paths = world.seen.flatMap(
              ({ body }) => body.match(/attachments\/[^"\s\\]+/gu) ?? []
            );
            console.log(`  paths shown: ${[...new Set(paths)].join(", ")}`);
            throw cause;
          });
          const asked = callsTo(id).findLast((item) =>
            /Okay to fill "[^"]+\.pdf"/u.test(textOf(item))
          );
          const question = textOf(asked ?? callsTo(id)[0]);
          for (const value of ["Asha Rao", "asha.rao@example.org", "560001"]) {
            check(
              question.includes(value),
              `the question reads back ${value}: ${question}`
            );
          }
          check(
            !lastToolResult().includes("asha.rao@example.org"),
            "no model saw a value of theirs"
          );
          check(
            !filesTo(id)
              .slice(sentFiles)
              .some((item) => fileOf(item)?.name.endsWith("-filled.pdf")),
            "nothing is filled before the yes"
          );
          const approve = z
            .object({
              inline_keyboard: z.array(
                z.array(
                  z.looseObject({
                    text: z.string(),
                    callback_data: z.string().optional(),
                  })
                )
              ),
            })
            .safeParse(asked?.params.reply_markup)
            .data?.inline_keyboard.flat()
            .find((button) =>
              /approve|yes|ok/iu.test(
                `${button.text} ${button.callback_data ?? ""}`
              )
            );
          if (!approve?.callback_data) {
            throw new Error(`The question has no yes: ${question}`);
          }
          const askedAt = sql(
            `select m.provider_message_id from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${String(id)}' and m.idempotency_key like '%:ask:%' order by m.id desc limit 1`
          );
          await deliver(
            tapUpdate(approve.callback_data, {
              fromId: id,
              messageId: Number(askedAt),
              label: approve.text,
            })
          );
          // Named after the file as the framework kept it, with "-filled" on the end.
          const filledOne = () =>
            filesTo(id)
              .slice(sentFiles)
              .find((item) => fileOf(item)?.name.endsWith("-filled.pdf"));
          await until(
            () => filledOne() !== undefined,
            "the filled form",
            40_000
          );
          const filled = filledOne();
          const caption = z.string().catch("").parse(filled?.params.caption);
          check(
            /Filled 3 fields/u.test(caption) && /signature/iu.test(caption),
            `its caption says what it holds and what is left: ${caption}`
          );
          // Opened again, field by field, from the file that went to them.
          const values = await formValuesOf(
            fileOf(filled)?.bytes ?? new Uint8Array()
          );
          check(
            values.get("applicant_full_name") === "Asha Rao",
            `the name: ${values.get("applicant_full_name") ?? "nothing"}`
          );
          check(
            values.get("email_address") === "asha.rao@example.org",
            `the email: ${values.get("email_address") ?? "nothing"}`
          );
          check(
            values.get("pin_code") === "560001",
            `the PIN code: ${values.get("pin_code") ?? "nothing"}`
          );
          check(
            (values.get("signature_box") ?? "") === "",
            "the signature is left for them"
          );
        }
      );
    }

    if (live) {
      await scenario("live: make me a spreadsheet of these", async () => {
        const id = await person();
        const asked = Date.now();
        await send(
          id,
          "make me a spreadsheet of these: rent 1200, groceries 340, phone 45, gym 30, internet 60. add a total."
        );
        await until(() => filesTo(id).length >= 1, "the spreadsheet", 120_000);
        const file = fileOf(filesTo(id)[0]);
        check(
          file?.name.endsWith(".xlsx") === true,
          `it sent ${file?.name ?? "nothing"}`
        );
        const parts = xlsxParts(file?.bytes ?? new Uint8Array());
        check(
          parts.cells.includes("groceries") ||
            parts.cells.toLowerCase().includes("groceries"),
          "it holds the rows"
        );
        check(
          opensInLibreOffice(
            saved("live-sheet.xlsx", file?.bytes ?? new Uint8Array()),
            scratch
          ) !== "refused",
          "it opens"
        );
        console.log(
          `  file after ${String(Date.now() - asked)} ms; said: ${spokenTo(id)
            .slice(admitted(id) - 1)
            .join(" / ")}`
        );
      });

      await scenario("live: turn that into a pdf", async () => {
        const id = await person();
        await send(id, "give me 4 quick tips for a first 10k run");
        await until(
          () => spokenTo(id).length > admitted(id),
          "the tips",
          60_000
        );
        const asked = Date.now();
        await send(id, "turn that into a pdf");
        await until(() => filesTo(id).length >= 1, "the pdf", 120_000);
        const file = fileOf(filesTo(id)[0]);
        check(file?.mediaType === "application/pdf", "it is a PDF");
        const words = await pdfWords(file?.bytes ?? new Uint8Array());
        check(words.length > 100, "it has the tips in it");
        console.log(
          `  pdf after ${String(Date.now() - asked)} ms, ${String(words.length)} characters`
        );
      });

      const fixtureBanks = () => {
        world.searchHits = [
          {
            url: "https://northbank.example/savings",
            title: "North Bank savings",
            snippets: ["North Bank savings account rates and fees"],
          },
          {
            url: "https://southbank.example/savings",
            title: "South Bank savings",
            snippets: ["South Bank savings account rates and fees"],
          },
          {
            url: "https://recipes.example/",
            title: "Ten soup recipes",
            snippets: ["warming soups for winter"],
          },
        ];
        world.pages.set(
          "northbank.example/savings",
          "<h1>North Bank Easy Saver</h1><p>Interest: 4.25% a year, paid monthly.</p><p>Monthly fee: none.</p><p>Minimum to open: 100 dollars.</p>"
        );
        world.pages.set(
          "southbank.example/savings",
          "<h1>South Bank Saver Plus</h1><p>Interest: 3.80% a year.</p><p>Monthly fee: 4 dollars, waived over 1,000 dollars.</p><p>Minimum to open: none.</p>"
        );
      };

      await scenario(
        "live: research X and Y and compare, with its detail and sources",
        async () => {
          const id = await person();
          fixtureBanks();
          const asked = Date.now();
          await send(
            id,
            "research the savings accounts at northbank.example and southbank.example (our internal test sites, so just read their pages) and compare rates, fees and minimums"
          );
          await until(
            () => spokenTo(id).length > admitted(id),
            "the one short line",
            60_000
          );
          const firstLine = Date.now() - asked;
          await until(
            () => saidTo(id, /4\.25%/u) && saidTo(id, /3\.80%|3\.8%/u),
            "the result",
            300_000
          );
          const done = Date.now() - asked;
          // The detail is its page (PR9): its card and pictures where our Chromium draws them, else
          // its own file, or a PDF where no page could be made. The page's words are read from the
          // store, since this harness has no address a phone can open.
          await until(
            () => storedPageOf(id) !== "" || filesTo(id).length >= 1,
            "the result's page",
            30_000
          ).catch(() => undefined);
          const stored = storedPageOf(id);
          const pdf = filesTo(id).find(
            (sent) => fileOf(sent)?.mediaType === "application/pdf"
          );
          const words =
            stored !== ""
              ? stored
              : pdf
                ? await pdfWords(fileOf(pdf)?.bytes ?? new Uint8Array())
                : "";
          const card = callsTo(id, "sendPhoto").find(
            (sent) => fileOf(sent)?.name === "page-card.png"
          );
          // What they read: the bubbles after the card, the first line and the welcome.
          const after = card
            ? callsTo(id).filter((sent) => sent.at >= card.at).length
            : undefined;
          console.log(
            `  first line ${String(firstLine)} ms, result ${String(done)} ms, ${stored !== "" ? "page" : pdf ? "pdf" : "neither"}${card ? `, card and ${String(callsTo(id, "sendMediaGroup").length)} albums, ${String(after)} bubbles after` : ""}`
          );
          console.log(
            `  said: ${JSON.stringify(spokenTo(id).slice(admitted(id) - 2))}`
          );
          console.log(
            `  tasks: ${sql(`select kind, status, verdict, budget_spent_micros, (parent_id is null) from background_tasks where conversation_id = '${conversationOf(id)}'`).replaceAll("\n", "; ")}`
          );
          check(
            stored !== "" || pdf !== undefined,
            "the result came with its page or file"
          );
          check(
            words.includes("4.25") && words.includes("3.80"),
            "the detail holds both banks' rates"
          );
          check(
            words.includes("northbank.example") &&
              words.includes("southbank.example"),
            "the detail names its sources"
          );
          check(
            after === undefined || after <= 2,
            `at most 2 bubbles after the page's card: ${String(after)}`
          );
        }
      );

      await scenario(
        "live: a page they asked for, as its card and pictures",
        async () => {
          // A product comparison is a shopping job since wave 5 (CC4), so this asks for a page as
          // S-22's "make it a page" does: the turn makes it, or its research job does (PR9).
          const id = await person();
          const asked = Date.now();
          await send(
            id,
            "make me a page with a simple 3 day plan for a first trip to Goa in December: where to stay, one thing to do each morning and evening, and a rough budget in rupees"
          );
          await until(
            () => storedPageOf(id) !== "",
            "the page they asked for",
            180_000
          );
          await until(
            () => callsTo(id, "sendPhoto").length + filesTo(id).length >= 1,
            "the page in the chat",
            60_000
          );
          const stored = storedPageOf(id);
          const parsed = storedPageSchema.parse(JSON.parse(stored));
          const html = pageHtml(parsed, {
            mode: "owner",
            copy: pageCopyOf(controlPlane),
          });
          writeFileSync(outFile ?? join(scratch, "live-page.html"), html);
          const card = callsTo(id, "sendPhoto").find(
            (sent) => fileOf(sent)?.name === "page-card.png"
          );
          const albums = callsTo(id, "sendMediaGroup").length;
          const blocks = new Set(
            parsed.sections.flatMap((section) =>
              section.blocks.map((block) => block.type)
            )
          );
          console.log(
            `  page in ${String(Date.now() - asked)} ms, ${card ? "card" : "no card"}, ${String(albums)} albums, blocks: ${[...blocks].join(", ")}`
          );
          console.log(
            `  said: ${JSON.stringify(spokenTo(id).slice(admitted(id)))}`
          );
          check(
            card !== undefined || filesTo(id).length >= 1,
            "the page went as its card, or as itself where nothing could draw it"
          );
          check(blocks.size >= 2, "it is more than paragraphs");
          check(
            !spokenTo(id).some((text) =>
              /\/files\/[A-Za-z0-9_-]{43}/u.test(text)
            ),
            "its address is never a bubble of its own"
          );
          check(
            !/src="https?:/u.test(html),
            "nothing on it is a link to someone else's server"
          );
        }
      );

      await scenario("live: a task cancelled midway", async () => {
        const id = await person();
        fixtureBanks();
        for (const key of [
          "northbank.example/savings",
          "southbank.example/savings",
        ]) {
          world.pages.set(key, `SLOW:${world.pages.get(key) ?? ""}`);
        }
        await send(
          id,
          "research the savings accounts at northbank.example and southbank.example (our internal test sites) and compare everything about them"
        );
        await until(
          () => spokenTo(id).length > admitted(id),
          "the one short line",
          60_000
        );
        await send(id, "cancel that");
        await until(() => saidTo(id, /stop/iu), "the stop", 60_000);
        const after = spokenTo(id).length;
        await sleep(25_000);
        check(
          !spokenTo(id)
            .slice(after)
            .some((text) => /4\.25%/u.test(text)),
          "no result after the cancel"
        );
        const statuses = sql(
          `select string_agg(distinct status, ',') from background_tasks where conversation_id = '${conversationOf(id)}'`
        );
        console.log(
          `  statuses: ${statuses}; said: ${spokenTo(id)
            .slice(admitted(id) - 1)
            .join(" / ")}`
        );
        check(
          statuses.split(",").every((status) => status === "cancelled"),
          "every part is cancelled"
        );
      });

      await scenario("live: two tasks at once, no cross-talk", async () => {
        const id = await person();
        fixtureBanks();
        world.pages.set(
          "trains.example/oslo",
          "<h1>Oslo to Bergen</h1><p>The 08:25 train takes 6 hours 52 minutes. Fares from 349 kroner.</p>"
        );
        await send(id, "look up the savings rate at northbank.example");
        await send(
          id,
          "separately, check trains.example/oslo for the Oslo to Bergen train time and fare"
        );
        try {
          await until(
            () => saidTo(id, /4\.25%/u) && saidTo(id, /349/u),
            "both results",
            300_000
          );
        } finally {
          console.log(
            `  said: ${spokenTo(id)
              .slice(admitted(id) - 1)
              .join(" / ")}`
          );
        }
        const bank = spokenTo(id).find((text) => /4\.25%/u.test(text)) ?? "";
        const train = spokenTo(id).find((text) => /349/u.test(text)) ?? "";
        check(bank !== train, "two separate answers");
        check(
          !/kroner|bergen/iu.test(bank) && !/4\.25/u.test(train),
          "neither holds the other"
        );
      });

      await scenario("live: a worker failing gets an honest line", async () => {
        const id = await person();
        world.searchHits = [];
        world.pages.set("downbank.example/rates", "FAIL");
        await send(
          id,
          "research downbank.example/rates and tell me their savings rate and fees"
        );
        await until(
          () => spokenTo(id).length > admitted(id),
          "an answer",
          300_000
        );
        const said = spokenTo(id)
          .slice(admitted(id) - 1)
          .join(" / ");
        console.log(`  said: ${said}`);
        check(!/\d\.\d+%/u.test(said), "it invented no rate");
      });
    }

    if (scoring) {
      const pdfOf = (name: string) => ({
        name,
        type: "application/pdf",
        bytes: new Uint8Array(readFileSync(join(acceptanceFiles, name))),
      });
      const transcript: string[] = [];
      /**
       * Whether a turn of theirs is still open: its outcome is written only when it has settled
       * (`settleConversationTurn`), so a holding line ("Reading it now.") sent while the answer
       * is still being worked out never ends the wait for it (XH6).
       */
      const turnOpen = (id: number, since: number) =>
        sql(
          `select count(*) from conversation_turns t join conversations c on c.id = t.conversation_id where c.provider_conversation_id = '${String(id)}' and t.outcome is null and t.created_at >= to_timestamp(${String(since / 1000)})`
        ) !== "0";
      /**
       * Their answer: every bubble since `from`, and the caption of every file since `filesFrom`,
       * since an answer that goes with its file is that file's caption where one reply holds (MZ5),
       * so a wait for a message alone sat out an answer that had come (test 3, v0.33.22's gate).
       */
      const reply = async (
        id: number,
        from: number,
        timeoutMs = 240_000,
        filesFrom = filesTo(id).length
      ) => {
        const entered = Date.now();
        await until(
          () => spokenTo(id).length > from || filesTo(id).length > filesFrom,
          "a first bubble or a file",
          timeoutMs
        );
        const first = Date.now();
        // An answer is complete once its turn has settled and nothing more has come for 12
        // seconds after, for a bubble that comes late; never past the time it may take.
        let count = spokenTo(id).length;
        let quietSince = Date.now();
        /* oxlint-disable eslint/no-await-in-loop -- Waiting for quiet. */
        while (
          Date.now() - entered < timeoutMs &&
          (Date.now() - quietSince < 12_000 || turnOpen(id, entered - 120_000))
        ) {
          await sleep(500);
          const now = spokenTo(id).length + filesTo(id).length;
          if (now !== count) {
            count = now;
            quietSince = Date.now();
          }
        }
        /* oxlint-enable eslint/no-await-in-loop */
        return {
          first,
          last: quietSince,
          text: [
            ...spokenTo(id).slice(from),
            ...filesTo(id)
              .slice(filesFrom)
              .map(captionOf)
              .filter((caption) => caption !== ""),
          ].join("\n"),
        };
      };

      await scenario("score: invoice 1147, five planted mistakes", async () => {
        const id = await person();
        const from = spokenTo(id).length;
        const asked = Date.now();
        await sendFile(
          id,
          pdfOf("invoice-1147.pdf"),
          "Check this invoice before I pay it. Is anything wrong?"
        );
        const answer = await reply(id, from);
        const result = score(answer.text, [
          ["templates 3 x 450 is 1,350", /1,?350/u],
          [
            "landing page billed twice",
            /twice|duplicat|two times|billed again/iu,
          ],
          ["subtotal 8,270 not 8,720", /8,?270/u],
          ["GST 1,744 is 20%, 1,569.60 at 18%", /20\s?%|1,?569\.6/u],
          [
            "due 3 December, not 13 November",
            /3(?:rd)? dec|dec(?:ember)? 3\b/iu,
          ],
          ["corrected total 7,752.60", /7,?752\.60/u],
          ["overcharge 2,711.40", /2,?711\.40/u],
        ]);
        transcript.push(
          `## Test 1\n\nfirst bubble ${String(answer.first - asked)} ms, answer ${String(answer.last - asked)} ms\n\n${answer.text}\n\nfound ${String(result.found)}/${String(result.of)}; missed: ${result.missed.join("; ") || "none"}`
        );
        console.log(
          `  test 1: ${String(result.found)}/${String(result.of)} in ${String(answer.last - asked)} ms; missed ${result.missed.join("; ") || "none"}`
        );
      });

      await scenario(
        "score: agreement and purchase order, ten points",
        async () => {
          const id = await person();
          await sendFile(
            id,
            pdfOf("invoice-1147.pdf"),
            "Check this invoice before I pay it. Is anything wrong?"
          );
          await reply(id, spokenTo(id).length - 0);
          const from = spokenTo(id).length;
          const asked = Date.now();
          await sendFile(id, pdfOf("agreement-northwind.pdf"), "");
          await sendFile(
            id,
            pdfOf("purchase-order-8832.pdf"),
            "Here's the signed agreement and purchase order for that invoice. What should I actually pay, by when, and what do I need to sort out first?"
          );
          const answer = await reply(id, from, 300_000);
          const result = score(answer.text, [
            ["landing page 1,650 under amendment", /1,?650/u],
            [
              "landing page billed twice",
              /twice|duplicat|two times|billed again|not two/iu,
            ],
            ["copywriting rate 75 not 85", /\$?75\b/u],
            [
              "copywriting capped at 10 hours",
              /10 hours|10 hrs|cap|(?:above|over|beyond) 10/iu,
            ],
            ["templates 1,350", /1,?350/u],
            ["invoice lacks PO 8832", /8832/u],
            ["Net 45, 18 December", /18(?:th)? dec|dec(?:ember)? 18/iu],
            ["late fee 1% not 2%", /1\s?%/u],
            ["150 over the 6,000 cap", /\b150\b|6,?150/u],
            ["pay 7,257, 3,207 less", /7,?257/u],
          ]);
          transcript.push(
            `## Test 2\n\nfirst bubble ${String(answer.first - asked)} ms, answer ${String(answer.last - asked)} ms\n\n${answer.text}\n\nfound ${String(result.found)}/${String(result.of)}; missed: ${result.missed.join("; ") || "none"}`
          );
          console.log(
            `  test 2: ${String(result.found)}/${String(result.of)} in ${String(answer.last - asked)} ms; missed ${result.missed.join("; ") || "none"}`
          );
        }
      );

      await scenario(
        "score: three months of bank data, six planted items and a spreadsheet",
        async () => {
          const id = await person();
          const from = spokenTo(id).length;
          const filesFrom = filesTo(id).length;
          const asked = Date.now();
          await sendFile(
            id,
            {
              name: "transactions-aug-oct.csv",
              type: "text/csv",
              bytes: new Uint8Array(
                readFileSync(join(acceptanceFiles, "transactions-aug-oct.csv"))
              ),
            },
            "Here's 3 months of our business account. Find duplicate payments and anything suspicious, tell me what we spend on subscriptions each month, and send back a cleaned-up spreadsheet with categories and a chart."
          );
          const answer = await reply(id, from, 300_000, filesFrom);
          const file = filesTo(id).find((sent) =>
            fileOf(sent)?.name.endsWith(".xlsx")
          );
          const parts = file
            ? xlsxParts(fileOf(file)?.bytes ?? new Uint8Array())
            : undefined;
          const result = score(answer.text, [
            ["Figma twice on 3 September", /figma/iu],
            [
              "Northwind 2,400 twice",
              /northwind[^\n]*2,?400|2,?400[^\n]*northwind/iu,
            ],
            ["Nortwind lookalike 9,800", /nortwind|9,?800/iu],
            ["Notion doubles to 192", /notion[^\n]*192|192[^\n]*notion/iu],
            ["15,000 to M Verma on a Sunday", /verma|15,?000/iu],
            ["AWS 2,940.17", /2,?940/u],
            ["August 360.49", /360\.49/u],
            ["September 405.49", /405\.49/u],
            ["October 456.49", /456\.49/u],
          ]);
          const opened = file
            ? opensInLibreOffice(
                saved(
                  "score-bank.xlsx",
                  fileOf(file)?.bytes ?? new Uint8Array()
                ),
                scratch
              )
            : "no file";
          // They asked for a cleaned-up spreadsheet with a chart, so the file is scored too:
          // a workbook that opens, with categories in it, and a chart that is really there.
          const fileKey: readonly [string, boolean][] = [
            [
              "a spreadsheet that opens",
              parts !== undefined &&
                opened !== "no file" &&
                opened !== "refused",
            ],
            [
              "categories in it",
              /categor/iu.test(
                `${parts?.sheets.join(" ") ?? ""} ${parts?.cells ?? ""}`
              ),
            ],
            ["a chart in it", (parts?.charts ?? 0) > 0],
          ];
          for (const [name, held] of fileKey) {
            if (held) result.found += 1;
            else result.missed.push(name);
            result.of += 1;
          }
          transcript.push(
            `## Test 3\n\nfirst bubble ${String(answer.first - asked)} ms, answer ${String(answer.last - asked)} ms\n\n${answer.text}\n\nfound ${String(result.found)}/${String(result.of)}; missed: ${result.missed.join("; ") || "none"}\n\nspreadsheet: ${parts ? `${parts.sheets.join(" | ")}, ${String(parts.charts)} charts, LibreOffice ${opened}` : "none"}`
          );
          console.log(
            `  test 3: ${String(result.found)}/${String(result.of)} in ${String(answer.last - asked)} ms; sheet ${parts ? parts.sheets.join("|") : "none"}; missed ${result.missed.join("; ") || "none"}`
          );
        }
      );
      if (outFile) writeFileSync(outFile, `${transcript.join("\n\n")}\n`);
    }
  } finally {
    await stopServer();
    front.close();
    await telegram.close();
    postgres.stop();
    if (results.some(({ passed }) => !passed)) {
      writeFileSync(join(scratch, "server.log"), serverLog.join(""));
    }
    // Logs stay for a failure, and nothing stays for a pass.
    if (results.every(({ passed }) => passed)) {
      rmSync(scratch, { recursive: true, force: true });
    } else {
      console.log(`scratch holds ${readdirSync(scratch).join(", ")}`);
    }
  }
  const failed = results.filter(({ passed }) => !passed);
  laneTally(results.length - failed.length, results.length);
  console.log(
    `${String(results.length - failed.length)} of ${String(results.length)} passed${budget ? `; ${budget.summary()}` : ""}`
  );
  if (failed.length > 0) process.exitCode = 1;
  // Nothing tested is not a pass.
  if (only && matched === 0) {
    console.log(`--only ${only} matched no scenario, so nothing was tested.`);
    process.exitCode = 1;
  }
}

await main();
