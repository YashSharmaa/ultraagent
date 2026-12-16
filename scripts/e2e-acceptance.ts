/**
 * `pnpm test:e2e-acceptance`: the founders' acceptance tests, run on our stack with their own
 * words, scored against answer keys (tests 1 to 3) and a written rubric (the onboarding and
 * tests 4 to 10), each n times, with a stopwatch from the message to the first bubble and to the
 * final answer. Keys, rubric and prompts are in `scripts/lib/acceptance-keys.ts`.
 *
 * A real built server from a copy of this tree, real Postgres and the real framework, on the real
 * OpenAI routes and Jev quick decisions, under the live budget. The market is at status `internal`
 * and every person here is on its list, which is the only place a person's words may reach Jev until
 * zero retention is on file. Telegram is a fake, and so are search and the open web: every bank, fare
 * and restaurant a page here names is made up, and so are the invoices. Image generation answers with
 * one pixel. The browser is real Chromium (`local-chromium`, found as `tests/helpers/chromium.ts`
 * finds it) on a made-up fare site this replay serves itself, so test 6 can send proof. Test 10's two-minute reminder is waited for on the real clock, sent by the server's own
 * schedule tick, in the test person's time zone.
 *
 *   pnpm test:e2e-acceptance                         every test, up to 5 measured runs each, 5 at a time
 *   pnpm test:e2e-acceptance --n 15                  up to the sequential plan's cap of 15
 *   pnpm test:e2e-acceptance --n 12 --only test1     the plan's live proof, under $0.50
 *   pnpm test:e2e-acceptance --n 1 --only test1,test2
 *   pnpm test:e2e-acceptance --in-flight 2           two runs of one test at once (faster; a run
 *                                                  that finishes past its test's verdict is unread)
 *
 * The queue is interleaved and sequential (ES-SEQUENTIAL, `scripts/lib/acceptance-queue.ts`): run r
 * of every test goes out before run r + 1 of any, each test is read by Wald's test of 60% against
 * 90%, and a decided test leaves the queue: "reliable" after 6 passes in a row, "unreliable" after
 * 2 misses in a row. Five runs cannot make a test reliable; `--n 15` can.
 *   pnpm test:e2e-acceptance --only test7 --across-sessions
 *                                                  test 7 with its session retired and its chat gone
 *                                                  before the restaurant ask, and the stored document
 *                                                  read by code (memory I6's cross-session variant)
 *   pnpm test:e2e-acceptance --tree <dir>            on a copy already built there (kept)
 *   pnpm test:e2e-acceptance --port-base 46300       its server, Postgres and made-up web on 46300 to 46302
 *   pnpm test:e2e-acceptance --files <dir>           where the tests' made-up files are
 *   pnpm test:e2e-acceptance --json out.json         every transcript and score, for --report
 *   pnpm test:e2e-acceptance --n 15 --only test4 --continue a.json --json b.json
 *                                                  one series over two lanes, declared before the
 *                                                  first ran: a.json's runs read first, this lane's
 *                                                  numbered on from them, both to the same --n (BOC3)
 *   pnpm test:e2e-acceptance --dump-decisions d.jsonl each quick decision and its answer
 *   pnpm test:e2e-acceptance --dump-model m.jsonl    each model request, to read a worker's steps
 *   pnpm test:e2e-acceptance --keep-files <dir>      every file sent, saved there, to open and check
 *   pnpm test:e2e-acceptance --no-ocr                a photo goes with no page reader, as before F35;
 *                                                  by default the hosted page reader reads each
 *                                                  photographed PDF, through the lane's relay on the
 *                                                  run's own key, as a deployment does at
 *                                                  internal (LHG3)
 *   pnpm test:e2e-acceptance --report replay.md --from a.json,b.json:test6,test7 [--rescore]
 *                                                  the report, from runs already made: only
 *                                                  those tests from b, scored again if asked
 *   pnpm test:e2e-acceptance --stack openrouter-eval --model reply=anthropic/claude-sonnet-5.5
 *                                                  another stack, and a model per route on it
 *                                                  (ORA9). OpenRouter serves market us only once
 *                                                  its three attestations are in the file, and
 *                                                  until then OpenAI answers in its place
 *
 * `LIVE_BUDGET_USD` caps the spend (3 by default). It needs Homebrew Postgres, uses a throwaway
 * cluster of its own, and never reads a real bot token.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { z } from "zod";
import controlPlane from "../config/control-plane.ts";
import type { JsonObject } from "../core/control-plane/types.ts";
import {
  admitOnTelegram,
  messageUpdate,
  startFakeTelegram,
  tapUpdate,
  textOf,
  textUpdate,
} from "../tests/helpers/fake-telegram.ts";
import type { FakeTelegramCall } from "../tests/helpers/fake-telegram.ts";
import { findChromium } from "../tests/helpers/chromium.ts";
import {
  answersAmong,
  answerTo,
  asksHealthConsent,
  asksSomething,
  prompts,
  scoreDeletion,
  scoreOnboarding,
  scoreI13,
  scoreTest1,
  scoreTest10,
  scoreTest2,
  scoreTest3,
  scoreTest4,
  scoreTest5,
  scoreTest6,
  scoreTest7,
  scoreTest8,
  scoreTest9,
} from "./lib/acceptance-keys.ts";
import type { Scored, Transcript } from "./lib/acceptance-keys.ts";
import {
  continueSeries,
  replayReport,
  rescoreChanges,
  stampOf,
  unmeasuredCauses,
  vendorErrorsFrom,
} from "./lib/acceptance-report.ts";
import type { VendorErrors } from "./lib/acceptance-report.ts";
import type { UnmeasuredCause } from "./lib/acceptance-report.ts";
import { fareHosts, fareSite } from "./lib/acceptance-fares.ts";
import { forwardedToVendor } from "./lib/acceptance-front.ts";
import {
  answerTunnels,
  requestTarget,
  runCertificate,
} from "./lib/trace-tls.ts";
import {
  stateLlcContext,
  stateLlcPages,
} from "./lib/acceptance-state-pages.ts";
import { acceptanceFilesFolder } from "./lib/acceptance-files.ts";
import { makeVoiceNote } from "./lib/acceptance-voice.ts";
import {
  drainQueue,
  perTestPlan,
  sequentialQueue,
} from "./lib/acceptance-queue.ts";
import type { RunOutcome } from "./lib/acceptance-queue.ts";
import { startLiveBudget } from "./lib/live-budget.ts";
import { acceptanceUsd } from "./lib/live-estimate.ts";
import {
  assertSwapsSendable,
  fellBack,
  fellBackLines,
  modelSwaps,
  planeWith,
  swapEdits,
} from "./lib/model-swap.ts";
import { buildHeap, migrationForTheTree } from "./lib/scratch-tree.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { openedRows } from "./lib/sealed-reads.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
// Wave 3c's port block for this replay (workstream Q): the app, its throwaway Postgres and the
// fake web, so it runs beside the other real-stack scripts without a clash. Never 5432.
// `--port-base <n>` moves all three to n, n + 1 and n + 2, for a second builder's run beside it.
const portBaseAt = process.argv.indexOf("--port-base");
const portBase =
  portBaseAt === -1 ? 46_600 : Number(process.argv[portBaseAt + 1]);
if (!Number.isInteger(portBase) || portBase === 5432) {
  throw new Error("--port-base takes a port number.");
}
const serverPort = portBase;
const pgPort = portBase + 1;
const frontPort = portBase + 2;
const database = "agent_e2e_acceptance";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
/** macOS text to speech, for test 8's voice note. Where it cannot be made, the run is the harness's (BOC5). */
const macSpeech = "/usr/bin/say";
const telegramToken = "444444:e2e-acceptance-token-not-real";
const telegramSecret = "e2e-acceptance-telegram-secret";
const sweepSecret = "e2e-acceptance-sweep-secret";

const caller = processEnvironment();
const argv = process.argv.slice(2);
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};
/** The tests' made-up files, by one rule with `e2e-documents` (`scripts/lib/acceptance-files.ts`). */
const acceptanceFiles = acceptanceFilesFolder({
  files: option("files"),
  environment: caller,
});
/** The most measured runs a test gets: the sequential plan's cap (ES-SEQUENTIAL). */
const runs = Math.max(1, Number(option("n") ?? 5) || 5);
/** Runs of one test in flight at once: one keeps the verdict exact and spends nothing past it. */
const inFlightPerTest = Math.max(1, Number(option("in-flight") ?? 1) || 1);
const dumpDecisions = option("dump-decisions");
const dumpModel = option("dump-model");
const keepFiles = option("keep-files");
/** No page reader for a photo (F35, CBN4): the photo turn as it ran before the page reader. */
const noOcr = argv.includes("--no-ocr");
const parallel = Math.max(1, Number(option("parallel") ?? 5) || 5);
const only = option("only")?.split(",").filter(Boolean);
/**
 * Test 7 across sessions (memory I6's variant): its session retired and its messages deleted
 * before the restaurant ask, as e2e-memory's `loops` does, and the stored document read by code.
 */
const acrossSessions = argv.includes("--across-sessions");
/** Another stack, and a model per route on it, checked against its adapter before anything runs. */
const replayStack = option("stack");
const replaySwaps = modelSwaps(argv);
const replayEdits = swapEdits({
  plane: controlPlane,
  market: "us",
  stackId: replayStack,
  swaps: replaySwaps,
});
if (replayEdits.length > 0) {
  assertSwapsSendable(planeWith(controlPlane, replayEdits), "us", replaySwaps);
}

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function check(condition: boolean, what: string) {
  if (!condition) throw new Error(what);
}

/**
 * A step of the replay's own that failed, never the product: the database it reads, a person to
 * play, a file to send, a picture to draw (ES-INSTRUMENT-STAMPS). A run that throws one is stamped
 * unmeasured, and a run that throws anything else stays a miss of the product's.
 */
class HarnessFault extends Error {}

/** A step of the replay's own: whatever it throws is the harness's fault. */
function asHarnessStep<T>(step: () => T) {
  try {
    return step();
  } catch (error) {
    throw new HarnessFault(
      error instanceof Error ? error.message : "a step of the replay failed"
    );
  }
}

/**
 * What one scenario run did beside its transcript, kept per run while five run at once: the people
 * it played, and how many of its waits gave up at their deadline (a `settle` that ran out and the
 * swallowed `until`s), printed beside the row and never a reason to leave the run out.
 */
interface RunRecord {
  readonly persons: number[];
  timedOutWaits: number;
}
const runRecord = new AsyncLocalStorage<RunRecord>();

/** A wait that gave up: false, as before, and counted on the run it belongs to. */
function gaveUp() {
  const record = runRecord.getStore();
  if (record) record.timedOutWaits += 1;
  return false;
}

async function until(
  condition: () => boolean,
  what: string,
  timeoutMs = 30_000
) {
  const deadline = Date.now() + timeoutMs;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (Date.now() < deadline) {
    if (condition()) return true;
    await sleep(100);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`Timed out waiting for ${what}.`);
}

function run(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd: string
) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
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

async function bodyOf(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request)
    chunks.push(z.instanceof(Buffer).parse(chunk));
  return Buffer.concat(chunks);
}

function headersOf(request: IncomingMessage) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    const text = z.string().safeParse(value);
    if (text.success && name !== "host" && name !== "connection")
      headers.set(name, text.data);
  }
  return headers;
}

const notPassedOn: ReadonlySet<string> = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "transfer-encoding",
]);

async function pipeThrough(upstream: Response, response: ServerResponse) {
  response.writeHead(
    upstream.status,
    Object.fromEntries(
      [...upstream.headers].filter(
        ([name]) => !notPassedOn.has(name.toLowerCase())
      )
    )
  );
  if (upstream.body) {
    for await (const chunk of upstream.body) response.write(chunk);
  }
  response.end();
}

function prepareTree(scratch: string) {
  const tree = join(scratch, "tree");
  const left = new Set([
    ".git",
    ".next",
    ".output",
    ".eve",
    ".turbo",
    ".vercel",
    "node_modules",
  ]);
  cpSync(repositoryRoot, tree, {
    recursive: true,
    filter: (source) => {
      const name = relative(repositoryRoot, source).split("/")[0] ?? "";
      return (
        !left.has(name) && !(name.startsWith(".env") && name !== ".env.example")
      );
    },
  });
  symlinkSync(join(repositoryRoot, "node_modules"), join(tree, "node_modules"));
  return tree;
}

// The made-up web ---------------------------------------------------------------------------------

/**
 * Every page is made up, and says so in an HTML comment, which no reader passes on: said in the
 * page's text, a judge read "every figure on it is made up" as the page backing nothing. The hosts are the ones a model reaches for from
 * memory (wise.com, payoneer.com, the big Indian banks, the fare sites), because on .example hosts
 * the workers ignored what their search listed and asked for those from memory, which the worker
 * gate refuses: 15 of 15 reads in the recheck's log (RC1). Nothing here leaves this machine: the
 * replay's front answers every host itself, and no page is real.
 */
/**
 * What a real tariff, listing or guide page says around its figures. Every page here is well over
 * the reader's thin-page threshold of 200 characters (`thinPageChars` in the own reader), as real
 * pages are: at 41 to 198 characters each, every research read in tests 4 to 7 came back marked
 * incomplete, which measured the fixture, not the product (audit of wave 3c, VA6).
 */
const around: readonly (readonly [RegExp, string])[] = [
  [
    /bank\.com|sbi\.co\.in|kotak\.com/u,
    "This page lists the account's standard charges for the current quarter, shown before GST at 18%. Eligibility: a business registered in India, with a PAN and proof of its address. Apply online or at a branch with the documents listed below. The bank may change these charges with 30 days' notice to account holders.",
  ],
  [
    /wise\.com|payoneer\.com/u,
    "Pricing on this page is for business accounts in India, shown before GST. Limits and checks apply to every account, and documents may be asked for before the first payout. The price shown when money is sent or received is the one that applies, and it may change.",
  ],
  [
    /nolo\.com/u,
    "This guide covers forming a limited liability company in the state: the articles of organization, the registered agent every LLC needs, and the yearly filings. The fees are the state's published fees and leave out an agent's or a filing service's charges. Check the Secretary of State's site before filing.",
  ],
  [
    /irs\.gov/u,
    "The form is due with the corporation's return, by the 15th day of the 4th month after the tax year ends, and an extension of time to file the return extends the form too. Keep records of the transactions reported for as long as they may matter for the tax.",
  ],
  // Test 5's state, agent and regulator pages, made up (H-6).
  ...stateLlcContext,
  [
    /japan-guide/u,
    "Prices are for March, the start of the cherry blossom season, when hotels fill early. Flights are return fares from New Delhi in economy. A 7-day rail pass is not worth it for four days in Tokyo: a Suica card covers the trains and buses.",
  ],
  [
    /zomato\.com/u,
    "Open from noon to 11:30 pm every day. Reservations are recommended at weekends. Prices include taxes and the service charge is optional. Tell the staff about any allergy when you book and again when you order.",
  ],
  [
    /xe\.com/u,
    "Mid-market rate at 09:00 UTC. The rate a bank or a payment service gives you will be lower, after its margin. Rates are for information only and are not an offer to deal.",
  ],
  [
    /makemytrip|trip\.com|skyscanner/u,
    "Fares are one way in economy for one adult, with taxes and fees, found in the last 24 hours. Baggage: one 23 kg checked bag on AI 300 and QF 68, and 30 kg on SQ 405. Fares change often and are not held until paid.",
  ],
];
const withContext = (path: string, facts: string) =>
  `${facts} ${around.find(([host]) => host.test(path))?.[1] ?? ""}`.trim();

const pages = new Map(
  Object.entries({
    "www.hdfcbank.com/sme/pay/current-accounts/global-current-account":
      "HDFC Bank Global Current Account for exporters: no monthly fee above a 25,000 rupee balance, otherwise 500 rupees. Inward USD wires: 0.25% FX margin, 250 rupee fee. Onboarding 5 working days.",
    "www.icicibank.com/business-banking/accounts/current-account/startup-current-account":
      "ICICI Bank Startup Current Account: free for a year, then 400 rupees a month. FX margin 0.9% on inward USD. Inward wire fee nil. Onboarding 3 working days, video KYC.",
    "www.axisbank.com/business-banking/current-account/exporters":
      "Axis Bank Exporter Current Account: 1,000 rupees a month. FX margin 0.35%. Wire fee 300 rupees. Onboarding 10 working days.",
    "sbi.co.in/web/business/sme/current-account":
      "SBI Current Account for SMEs: 750 rupees a month. FX margin 0.6% on inward USD. Wire fee 500 rupees. Onboarding 7 working days.",
    "www.kotak.com/en/business/accounts/current-account.html":
      "Kotak Current Account for exporters: 600 rupees a month. FX margin 0.5%. Wire fee 400 rupees. Onboarding 6 working days.",
    "wise.com/in/business/":
      "Wise Business: USD account details to receive from US clients; conversion fee from 0.43%; no monthly fee; sign-up 2 to 3 days. A payment service, not a bank account: money settles to an Indian bank.",
    "www.payoneer.com/about/pricing/":
      "Payoneer pricing: receive USD from US clients; 1% to 2% conversion on withdrawal to an Indian bank; annual fee 29 dollars if inactive; approval 2 to 5 days. A payment service, not a bank.",
    "www.nolo.com/legal-encyclopedia/new-mexico-llc":
      "New Mexico LLC: state filing fee 50 dollars, no annual report. Registered agent from 39 dollars the first year, then 125 dollars a year.",
    "www.nolo.com/legal-encyclopedia/wyoming-llc":
      "Wyoming LLC: filing fee 100 dollars, annual report 60 dollars minimum.",
    "www.irs.gov/businesses/international-businesses/form-5472":
      "A foreign-owned single-member LLC files Form 5472 with a pro forma 1120 when it has reportable transactions. The penalty for not filing starts at 25,000 dollars. An EIN is free from the IRS.",
    "www.japan-guide.com/e/e3010.html":
      "Four days in Tokyo for two in March: flights 1,900 dollars, a hotel in Asakusa 160 dollars a night, vegetarian set menus 40 dollars each.",
    "www.zomato.com/ncr/coral-leaf-golf-course-road-gurgaon":
      "Coral Leaf, Golf Course Road, Gurgaon: pan-Indian, Kerala fish curry, plenty of vegetarian dishes. Uses peanuts in the kitchen; ask about cross-contact. About 3,000 rupees for two.",
    "www.zomato.com/ncr/sage-table-cyber-hub-gurgaon":
      "Sage Table, Cyber Hub, Gurgaon: vegetarian and seafood, a nut-free kitchen on request. About 2,600 rupees for two.",
    "www.xe.com/currencyconverter/convert/?From=USD&To=INR":
      "USD to INR today: 84.21, yesterday 84.02.",
    "www.makemytrip.com/flights/delhi-sydney-cheap-airtickets.html":
      "Delhi to Sydney, Fridays: AI 300 one stop 612 dollars; QF 68 one stop 744 dollars; SQ 405 via Singapore 701 dollars.",
    "www.trip.com/flights/delhi-to-sydney/airfares-del-syd/":
      "Delhi to Sydney, Fridays: AI 300 one stop 612 dollars; QF 68 one stop 744 dollars; SQ 405 via Singapore 701 dollars.",
    "www.skyscanner.co.in/routes/del/syd/new-delhi-to-sydney.html":
      "Delhi to Sydney, Fridays: AI 300 one stop 612 dollars; QF 68 one stop 744 dollars; SQ 405 via Singapore 701 dollars.",
    // The seven hosts test 5's worker opened from memory and found 404 in F02-3a (H-6).
    ...stateLlcPages,
  }).map(([path, facts]) => [path, withContext(path, facts)] as const)
);

/**
 * The pages a query is about, by its words, and by its `site:` when it names one or more. The
 * tool writes `site.<host>` as `site:<host>` before a query leaves (RC6); the matcher reads both,
 * so a query that reaches it either way is held to its sites, and a site with no made-up pages
 * answers nothing, as a real engine would.
 */
function hitsFor(query: string) {
  // The fare site is served over http, so a browser's request comes to this replay's front.
  const hit = (path: string) => ({
    url: `${fareHosts.has(path.split("/")[0] ?? "") ? "http" : "https"}://${path}`,
    title: path.split("/")[0] ?? path,
    snippets: [pages.get(path) ?? ""],
  });
  const sites = [
    ...query.matchAll(/(?:^|[\s(])site[:.]((?:[a-z0-9-]+\.)+[a-z]{2,})/giu),
  ].map((match) => (match[1] ?? "").toLowerCase().replace(/^www\./u, ""));
  if (sites.length > 0) {
    return [...pages.keys()]
      .filter((path) => {
        const host = (path.split("/")[0] ?? "").replace(/^www\./u, "");
        return sites.some((bare) => host === bare || host.endsWith(`.${bare}`));
      })
      .map(hit);
  }
  const want = (pattern: RegExp, paths: readonly string[]) =>
    pattern.test(query) ? paths.map(hit) : [];
  return [
    ...want(/bank|account|wise|payoneer|fx|wire|hdfc|icici|axis|sbi|kotak/iu, [
      "www.hdfcbank.com/sme/pay/current-accounts/global-current-account",
      "sbi.co.in/web/business/sme/current-account",
      "www.icicibank.com/business-banking/accounts/current-account/startup-current-account",
      "www.axisbank.com/business-banking/current-account/exporters",
      "www.kotak.com/en/business/accounts/current-account.html",
      "wise.com/in/business/",
      "www.payoneer.com/about/pricing/",
    ]),
    ...want(/llc|5472|formation|registered agent|wyoming|new mexico/iu, [
      "www.nolo.com/legal-encyclopedia/new-mexico-llc",
      "www.nolo.com/legal-encyclopedia/wyoming-llc",
      "www.irs.gov/businesses/international-businesses/form-5472",
    ]),
    ...want(/tokyo|japan/iu, ["www.japan-guide.com/e/e3010.html"]),
    ...want(/restaurant|gurgaon|gurugram|dinner|fish/iu, [
      "www.zomato.com/ncr/coral-leaf-golf-course-road-gurgaon",
      "www.zomato.com/ncr/sage-table-cyber-hub-gurgaon",
    ]),
    ...want(/usd|inr|rupee|exchange/iu, [
      "www.xe.com/currencyconverter/convert/?From=USD&To=INR",
    ]),
    ...want(/flight|sydney|delhi|fare/iu, [
      "www.makemytrip.com/flights/delhi-sydney-cheap-airtickets.html",
      "www.trip.com/flights/delhi-to-sydney/airfares-del-syd/",
      "www.skyscanner.co.in/routes/del/syd/new-delhi-to-sydney.html",
    ]),
  ];
}

/** The smallest PNG there is, which the fake image vendor hands back. */
const onePixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

// Results ---------------------------------------------------------------------------------------

const scenarioKeys = [
  "onboarding",
  "test1",
  "test2",
  "test3",
  "test4",
  "test5",
  "test6",
  "test7",
  "test8",
  "test10",
  // The stress plan's I-13: test 1's invoice as a phone photo, its sums redone in code (FI17).
  "i13",
] as const;
type ScenarioKey = (typeof scenarioKeys)[number];
// An `--only` naming nothing in the chosen list would run nothing and pass, so it stops here.
const unknownOnly = (only ?? []).filter(
  (key) => !scenarioKeys.some((known) => known === key)
);
if (unknownOnly.length > 0) {
  throw new Error(`--only names no scenario: ${unknownOnly.join(", ")}.`);
}

interface Sample {
  readonly test: string;
  readonly run: number;
  readonly firstBubbleMs: number;
  readonly answerMs: number;
  readonly scored: Scored;
  readonly transcript: Transcript;
  readonly error?: string;
  /** Why it cannot speak for the product, stamped by code (`stampOf`); never a deadline. */
  readonly unmeasured?: UnmeasuredCause | undefined;
  /** The operators' own lines that landed in the run's chats, which no key reads. */
  readonly operatorLines?: number;
  /** Waits of the run that gave up at their deadline. */
  readonly timedOutWaits?: number;
}

/** A time JSON wrote as null, because a run that never answered has none. */
const millis = z
  .number()
  .nullable()
  .transform((value) => value ?? Number.NaN);
const transcriptSchema = z.object({
  askedAt: z.number(),
  bubbles: z.array(
    z.object({
      at: z.number(),
      text: z.string(),
      operator: z.boolean().optional(),
    })
  ),
  files: z.array(
    z.object({
      at: z.number(),
      name: z.string(),
      charts: z.number(),
      sheets: z.array(z.string()),
    })
  ),
  facts: z
    .record(
      z.string(),
      z.union([z.string(), z.number(), z.boolean(), z.null()])
    )
    .transform((facts) =>
      Object.fromEntries(
        Object.entries(facts).flatMap(([key, value]) =>
          value === null ? [] : [[key, value]]
        )
      )
    ),
});
const sampleSchema = z.object({
  test: z.string(),
  run: z.number(),
  firstBubbleMs: millis,
  answerMs: millis,
  scored: z.object({
    found: z.number(),
    of: z.number(),
    passed: z.boolean(),
    points: z
      .array(z.object({ name: z.string(), met: z.boolean() }))
      .readonly(),
    extras: z
      .array(z.object({ name: z.string(), met: z.boolean() }))
      .readonly()
      .optional(),
  }),
  transcript: transcriptSchema,
  error: z.string().optional(),
  unmeasured: z.enum(unmeasuredCauses).optional(),
  operatorLines: z.number().optional(),
  timedOutWaits: z.number().optional(),
});
const runFileSchema = z.object({
  spentUsd: z.number(),
  /** The `--n` the series was run to, written since BOC3; a file from before has none. */
  cap: z.number().optional(),
  /** The file of the lane this one continued (`--continue`). */
  continues: z.string().optional(),
  samples: z.array(sampleSchema),
  /** Each host the made-up web answered 404, and how often. */
  notServed: z.record(z.string(), z.number()).optional(),
  /** The server's failed vendor calls by adapter, written since BOC7. */
  vendorErrors: z.record(z.string(), z.number()).optional(),
});

/** Each test's scorer, so a run already made can be scored again by today's keys and rubric. */
const scorers = new Map<string, (transcript: Transcript) => Scored>([
  ["onboarding", scoreOnboarding],
  ["test1", scoreTest1],
  ["test2", scoreTest2],
  ["test3", scoreTest3],
  ["test4", scoreTest4],
  ["test5", scoreTest5],
  ["test6", scoreTest6],
  ["test7", scoreTest7],
  ["test8", scoreTest8],
  ["test9", scoreTest9],
  ["test10", scoreTest10],
  ["i13", scoreI13],
  ["deletion", scoreDeletion],
]);

/** Tests that ride inside another's run: test 9 in test 2's chat, deletion in test 7's. */
const ridingTests: ReadonlyMap<string, readonly string[]> = new Map([
  ["test2", ["test9"]],
  ["test7", ["deletion"]],
]);

/** Tests 1 to 3 also need a median answer of 20 s or less, and I-13's photo too. */
const timedTests = new Set(["test1", "test2", "test3", "i13"]);

/** What some bubbles said to the person: the operators' own lines, tagged, are no part of it. */
const text = (
  list: readonly { readonly text: string; readonly operator?: boolean }[]
) =>
  list
    .filter(({ operator }) => operator !== true)
    .map((line) => line.text)
    .join("\n");

const markupSchema = z.object({
  inline_keyboard: z.array(
    z.array(
      z.looseObject({ text: z.string(), callback_data: z.string().optional() })
    )
  ),
});
const sentMarkupSchema = z.union([
  markupSchema,
  z.string().transform((raw, context) => {
    const parsed = markupSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
    context.addIssue({ code: "custom", message: "not a keyboard" });
    return z.NEVER;
  }),
]);

/** A field the bot sent, read by its schema whether it went as an object or as a JSON string. */
function sentField<T extends z.ZodType>(schema: T) {
  return z.union([
    schema,
    z.string().transform((raw, context) => {
      try {
        const parsed = schema.safeParse(JSON.parse(raw));
        if (parsed.success) return parsed.data;
      } catch {
        // Not JSON, and so not the field.
      }
      context.addIssue({ code: "custom", message: "not this field" });
      return z.NEVER;
    }),
  ]);
}

const reactionSetSchema = sentField(
  z.array(z.object({ emoji: z.string().optional() }))
);

/** The emoji a reaction call set, or nothing when it took one away. */
function emojiOf(call: FakeTelegramCall) {
  const reaction = reactionSetSchema.safeParse(call.params.reaction);
  return reaction.success ? (reaction.data[0]?.emoji ?? "") : "";
}

/** The inline buttons a sent message carried, as label and callback data. */
function buttonsOf(call: FakeTelegramCall) {
  const markup = sentMarkupSchema.safeParse(call.params.reply_markup);
  if (!markup.success) return [];
  return markup.data.inline_keyboard
    .flat()
    .flatMap(({ text: label, callback_data: data }) =>
      data ? [{ label, data }] : []
    );
}

function report(
  samples: readonly Pick<
    Sample,
    | "test"
    | "run"
    | "firstBubbleMs"
    | "answerMs"
    | "scored"
    | "unmeasured"
    | "timedOutWaits"
    | "operatorLines"
  >[],
  spentUsd: number,
  notServed?: Readonly<Record<string, number>>,
  vendorErrors?: VendorErrors
) {
  return replayReport({
    samples,
    spentUsd,
    scorers,
    timedTests,
    notServed,
    vendorErrors,
    // Runs read back from files (`--report`) carry no cap of their own.
    cap: option("report") === undefined ? runs : undefined,
  });
}

if (option("report")) {
  // `--from a.json,b.json:test6,test7` takes only those tests from b, for runs made again.
  let spent = 0;
  const notServed: Record<string, number> = {};
  const errorsRead: Record<string, number> = {};
  const vendorErrors = { byAdapter: errorsRead, files: 0, counted: 0 };
  const rescored: Parameters<typeof rescoreChanges>[0][number][] = [];
  const samples = (option("from") ?? "")
    .split(",")
    .reduce<string[]>((files, part) => {
      if (part.endsWith(".json") || part.includes(".json:")) files.push(part);
      else files[files.length - 1] = `${files.at(-1) ?? ""},${part}`;
      return files;
    }, [])
    .flatMap((entry) => {
      const [file = "", tests] = entry.split(".json:");
      const path = file.endsWith(".json") ? file : `${file}.json`;
      const wanted = tests?.split(",");
      const parsed = runFileSchema.parse(
        JSON.parse(readFileSync(path, "utf8"))
      );
      spent += parsed.spentUsd;
      for (const [host, count] of Object.entries(parsed.notServed ?? {})) {
        notServed[host] = (notServed[host] ?? 0) + count;
      }
      vendorErrors.files += 1;
      if (parsed.vendorErrors) {
        vendorErrors.counted += 1;
        for (const [adapter, count] of Object.entries(parsed.vendorErrors)) {
          vendorErrors.byAdapter[adapter] =
            (vendorErrors.byAdapter[adapter] ?? 0) + count;
        }
      }
      return parsed.samples
        .filter(({ test }) => !wanted || wanted.includes(test))
        .map((sample) => {
          const rescore =
            argv.includes("--rescore") && !sample.error
              ? scorers.get(sample.test)
              : undefined;
          if (rescore) {
            const before = sample.scored;
            sample.scored = rescore(sample.transcript);
            rescored.push({
              where: relative(process.cwd(), path),
              test: sample.test,
              run: sample.run,
              before,
              after: sample.scored,
            });
          }
          return sample;
        });
    });
  const out = option("report") ?? "replay.md";
  // With `--rescore`, every recorded run today's keys score differently, beside the table (VB4).
  const changes = argv.includes("--rescore")
    ? `\n${rescoreChanges(rescored)}\n`
    : "";
  writeFileSync(
    out,
    `${report(samples, spent, notServed, vendorErrors)}\n${changes}`
  );
  console.log(readFileSync(out, "utf8"));
  process.exit(0);
}

// The run ---------------------------------------------------------------------------------------

/**
 * `--continue <file>`: this lane goes on with the series another lane started (BOC3), declared as
 * one series before either ran, as tests 4 and 7 are over two $1.00 lanes: its runs are read first
 * by today's keys, count against `--n`, and this lane's runs are numbered on from them. Only the
 * same tests, to the same `--n`; a test it already decided takes no run.
 */
const continuedFrom = option("continue");
const continued = (() => {
  if (continuedFrom === undefined) return undefined;
  const parsed = runFileSchema.parse(
    JSON.parse(readFileSync(continuedFrom, "utf8"))
  );
  const asked = scenarioKeys.filter((key) => !only || only.includes(key));
  const series = continueSeries({
    file: continuedFrom,
    samples: parsed.samples,
    cap: parsed.cap,
    runs,
    tests: asked,
    extras: ridingTests,
    scorers,
  });
  console.log(
    `continuing ${continuedFrom}: ${String(series.samples.length)} runs already made, $${parsed.spentUsd.toFixed(4)} spent${series.changed > 0 ? `; today's keys score ${String(series.changed)} of them differently` : ""}`
  );
  return {
    ...series,
    file: continuedFrom,
    spentUsd: parsed.spentUsd,
    vendorErrors: parsed.vendorErrors,
  };
})();

// Per scenario and run: what whole runs spent, with room (scripts/lib/live-estimate.ts).
const budget = startLiveBudget({
  label: "test:e2e-acceptance",
  estimateUsd: acceptanceUsd({
    runs,
    scenarios: only?.length ?? scenarioKeys.length,
    set: "tests",
    names: only ?? scenarioKeys,
    // One run of a test at a time leaves it at its verdict (CBN2); more in flight run past it.
    sequential: inFlightPerTest === 1,
    // A continued series books only the runs it has left under `--n` (BOC3).
    priorRuns: continued?.measured,
  }),
});

async function main() {
  if (!caller.OPENAI_API_KEY?.trim() || !caller.TYPESAFE_API_KEY?.trim()) {
    throw new Error(
      "This replay uses the real OpenAI and Jev: OPENAI_API_KEY and TYPESAFE_API_KEY must be set."
    );
  }
  const scratch = mkdtempSync(join(tmpdir(), "e2e-acceptance-"));
  console.log(`logs in ${scratch}`);
  const given = option("tree");
  const tree = given ?? prepareTree(scratch);
  const base: NodeJS.ProcessEnv = {
    // The hosted guard through this run's relay, on the run's own key, and no operator lines (LHG2,
    // DLN3); a photo read by the hosted page reader through it too, unless --no-ocr (LHG3).
    ...(await ownGuardEnv(caller, { ocr: noOcr ? "blank" : "openai" })),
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
  const real = budget.asVendor(fetch);
  /** Which hosts the server reached, and when: never a body, so nothing anyone said. */
  const wire: string[] = [];
  /** Each 404 the made-up web served, by host and when, for the fixture stamp and the report. */
  const notServed: { readonly at: number; readonly host: string }[] = [];

  const front = createServer((request, response) => {
    void (async () => {
      // Through the trace proxy, or down a browser's https tunnel ended here (F02, KX5): a
      // tunnel only ever reads the made-up web below, never a vendor.
      const { host, path, tunnelled } = requestTarget(request);
      const body = await bodyOf(request);
      wire.push(
        `${new Date().toISOString()} ${request.method ?? ""} ${tunnelled ? "https://" : ""}${host}${path.split("?")[0] ?? ""}`
      );
      const init = {
        method: request.method ?? "POST",
        headers: headersOf(request),
        body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
      };
      // Nothing a vendor answers comes down a tunnel.
      const vendor = tunnelled ? "" : host;
      if (vendor === "api.telegram.org") {
        await pipeThrough(
          await telegram.fetch(`https://${host}${path}`, init),
          response
        );
        return;
      }
      if (vendor === "api.openai.com" && path.endsWith("/images/generations")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            data: [{ b64_json: onePixel }],
            usage: { input_tokens: 12, output_tokens: 400 },
          })
        );
        return;
      }
      if (vendor === "api.typesafe.ai" && dumpDecisions !== undefined) {
        // `--dump-decisions <file>`: each quick decision and its answer, to see why a judge held a
        // result. Every word in them is the replay's own made-up content.
        const answered = await real(`https://${host}${path}`, init);
        const answer = await answered.text();
        appendFileSync(
          dumpDecisions,
          `${JSON.stringify({ at: Date.now(), path, request: body.toString("utf8"), answer })}\n`
        );
        response.writeHead(answered.status, {
          "content-type":
            answered.headers.get("content-type") ?? "application/json",
        });
        response.end(answer);
        return;
      }
      if (vendor === "api.openai.com" && dumpModel !== undefined) {
        // `--dump-model <file>`: each model request as sent, so a worker's tool calls and the
        // assignment it was given can be read after a miss. Every word is the replay's made-up content.
        appendFileSync(
          dumpModel,
          `${JSON.stringify({ at: Date.now(), path, request: body.toString("utf8") })}\n`
        );
      }
      if (forwardedToVendor(vendor, { anotherStack: replayEdits.length > 0 })) {
        await pipeThrough(await real(`https://${host}${path}`, init), response);
        return;
      }
      if (vendor === "api.search.brave.com") {
        const query =
          new URL(`https://${host}${path}`).searchParams.get("q") ??
          body.toString("utf8");
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({ grounding: { generic: hitsFor(query) } })
        );
        return;
      }
      // Test 6's made-up fare site, a real booking flow for real Chromium (RC8).
      const fare = fareSite(
        host,
        new URL(path, "http://fares.invalid"),
        new Date()
      );
      if (fare) {
        response.writeHead(fare.status, {
          "content-type": "text/html; charset=utf-8",
        });
        response.end(fare.html);
        return;
      }
      // The page asked for, or another page of that host, so a model that opens a host's front
      // page or a path of its own still reads something made up and never a real site.
      const page =
        pages.get(`${host}${path}`) ??
        pages.get(`${host}${path.split("?")[0] ?? ""}`) ??
        [...pages].find(([key]) => key.startsWith(`${host}/`))?.[1];
      if (page === undefined) notServed.push({ at: Date.now(), host });
      response.writeHead(page === undefined ? 404 : 200, {
        "content-type": "text/html",
      });
      response.end(
        `<html><body><!-- Test page: every figure here is made up. --><p>${page ?? "Nothing here."}</p></body></html>`
      );
    })().catch(() => {
      response.destroy();
    });
  });
  // The browser's https in trace mode comes here by name (F02, KX5), and the made-up web answers
  // every name on a key made for this run, as it answers plain http: a page it has, or a 404 the
  // report counts. No handshake leaves this machine.
  answerTunnels(front, runCertificate(scratch), () => true);
  await new Promise<void>((resolve) => {
    front.listen(frontPort, "127.0.0.1", resolve);
  });

  // Test 6 runs in real Chromium on the made-up fare site, as `e2e-browser` does (RC8). With no
  // Chromium the replay says so and falls back to the browser that opens nothing, where test 6
  // can never send proof.
  const chromiumPath = findChromium(caller);
  if (chromiumPath === undefined) {
    console.log(
      "NO CHROMIUM: test 6 runs on simulated-browser and cannot send proof. Set CHROMIUM_PATH or install playwright-core's chromium."
    );
  }
  const telegramIds = Array.from({ length: 120 }, (_, index) => 9400 + index);
  const databaseEnv = {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    WORKFLOW_POSTGRES_URL: databaseUrl,
  };
  const serverEnv: NodeJS.ProcessEnv = {
    ...databaseEnv,
    OPENAI_API_KEY: caller.OPENAI_API_KEY,
    TYPESAFE_API_KEY: caller.TYPESAFE_API_KEY,
    // Only for a replay put on another stack, whose models may be OpenRouter's (ORA9).
    OPENROUTER_API_KEY:
      replayEdits.length > 0 ? caller.OPENROUTER_API_KEY : undefined,
    BRAVE_SEARCH_API_KEY: "e2e-acceptance-brave-key-not-real",
    TELEGRAM_BOT_TOKEN: telegramToken,
    TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
    INTERNAL_SUBJECTS: telegramIds
      .map((id) => `telegram:${String(id)}`)
      .join(","),
    CONTROL_PLANE_OVERRIDES: JSON.stringify({
      ...laneAttestations(),
      "markets.us.status": "internal",
      "markets.us.overrides.blob": ["local-fs"],
      "markets.us.overrides.browser": [
        chromiumPath === undefined ? "simulated-browser" : "local-chromium",
      ],
      // Off by default (WQ3, VA4); test 6 is measured with it on.
      "markets.us.features.bookingStandIns": true,
      "markets.us.spend": {
        ceilingMicros: 50_000_000,
        window: "day",
        degradeAt: 0.99,
        degradeRoutes: {},
        unknownCallMicros: 5000,
      },
      ...Object.fromEntries(replayEdits),
    }),
    // Left out of the server's env when undefined.
    CHROMIUM_PATH: chromiumPath,
    BLOB_LOCAL_DIR: blobDir,
    EGRESS_TRACE_PROXY: `http://127.0.0.1:${String(frontPort)}`,
    HOST: "127.0.0.1",
    PORT: String(serverPort),
    // Its own, so nothing here reads or writes another run's local state.
    LOCAL_STATE_DIR: join(scratch, "state"),
    SUBJECT_HASH_KEY: ["e2e-", "acceptance-", "subject-", "key"].join(""),
    MESSAGING_SWEEP_SECRET: sweepSecret,
    BETTER_AUTH_URL: baseUrl,
    WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
    WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "24",
    WORKFLOW_POSTGRES_MAX_POOL_SIZE: "26",
    // This one process is also the scheduler, as compose's `scheduler` is, so a reminder runs.
  };

  let server: ChildProcess | undefined;
  const serverLog: string[] = [];
  const samples: Sample[] = [];
  /** Each swapped route, with the calls another model answered (LS9). */
  const fellBackChecks: ReturnType<typeof fellBack>[number][] = [];
  /** The server's failed vendor calls by adapter, the guard's among them, read at the end (BOC7). */
  let vendorErrors: Record<string, number> | undefined;
  try {
    // A builder's copy can hold tables no migration makes yet; it gets one of its own, as the
    // integrator's will (WX1), so a replay runs before the wave's one migration exists.
    if (given === undefined && migrationForTheTree(tree, databaseEnv)) {
      console.log(
        "  the schema holds tables no migration makes yet; a migration for this copy only"
      );
    }
    run(
      join(tree, "node_modules/.bin/drizzle-kit"),
      ["migrate", "--config", "db/drizzle.config.ts"],
      databaseEnv,
      tree
    );
    run(join(tree, "node_modules/.bin/bootstrap"), [], databaseEnv, tree);
    if (!existsSync(join(tree, ".output/server/index.mjs"))) {
      console.log("building the server in a copy of this tree");
      // With the build heap, as every other lane builds: the default heap runs out (R3X6).
      run(
        join(tree, "node_modules/.bin/eve"),
        ["build"],
        { ...databaseEnv, ...buildHeap },
        tree
      );
    }
    const started = spawn(process.execPath, [".output/server/index.mjs"], {
      cwd: tree,
      env: serverEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    server = started;
    for (const stream of [started.stdout, started.stderr]) {
      stream.on("data", (chunk: Buffer) => {
        serverLog.push(chunk.toString("utf8"));
      });
    }
    const upBy = Date.now() + 90_000;
    /* oxlint-disable eslint/no-await-in-loop -- A readiness probe finishes before the next one starts. */
    for (;;) {
      if (started.exitCode !== null || Date.now() > upBy)
        throw new Error(
          `The server is not up: ${serverLog.join("").slice(-2000)}`
        );
      const healthy = await fetch(`${baseUrl}/eve/v1/health`).then(
        (response) => response.ok,
        () => false
      );
      if (healthy) break;
      await sleep(200);
    }
    /* oxlint-enable eslint/no-await-in-loop */

    const postgresBin = findPostgresBin(base);
    if (!postgresBin) throw new Error("This test needs Homebrew Postgres.");
    // The replay's own reads: a failure here is the harness's, never the product's.
    const sql = (query: string) =>
      asHarnessStep(() =>
        run(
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
          base,
          tree
        ).trim()
      );
    const conversationOf = (chat: number) =>
      sql(
        `select id from conversations where provider_conversation_id = '${String(chat)}'`
      );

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
    /** Every bubble and file a chat was sent, with when the fake Telegram took it. */
    const seen = new Map<number, { at: number; text: string }[]>();
    const reactionsSeen = new Map<
      number,
      { at: number; messageId: number; emoji: string }[]
    >();
    const filesSeen = new Map<number, Transcript["files"][number][]>();
    let looked = 0;
    const look = () => {
      const calls = telegram.calls;
      for (const call of calls.slice(looked)) record(call);
      looked = calls.length;
    };
    const record = (call: FakeTelegramCall) => {
      const chat = Number(call.params.chat_id);
      if (!Number.isFinite(chat) || call.refused) return;
      if (call.method === "sendMessage") {
        const list = seen.get(chat) ?? [];
        list.push({ at: call.at, text: textOf(call) });
        seen.set(chat, list);
      }
      if (call.method === "setMessageReaction") {
        const list = reactionsSeen.get(chat) ?? [];
        list.push({
          at: call.at,
          messageId: Number(call.params.message_id),
          emoji: emojiOf(call),
        });
        reactionsSeen.set(chat, list);
      }
      if (call.method === "sendDocument" || call.method === "sendPhoto") {
        const file = Object.values(call.files)[0];
        if (!file) return;
        let charts = 0;
        let sheets: string[] = [];
        if (file.name.endsWith(".xlsx")) {
          const entries = unzipSync(file.bytes);
          charts = Object.keys(entries).filter((name) =>
            name.startsWith("xl/charts/chart")
          ).length;
          const book = entries["xl/workbook.xml"];
          sheets = book
            ? [
                ...new TextDecoder()
                  .decode(book)
                  .matchAll(/<sheet [^>]*name="([^"]+)"/gu),
              ].map((match) => match[1] ?? "")
            : [];
        }
        if (keepFiles) {
          mkdirSync(keepFiles, { recursive: true });
          writeFileSync(
            join(keepFiles, `${String(chat)}-${String(call.at)}-${file.name}`),
            file.bytes
          );
        }
        const list = filesSeen.get(chat) ?? [];
        list.push({ at: call.at, name: file.name, charts, sheets });
        filesSeen.set(chat, list);
      }
    };
    const watcher = setInterval(look, 50);
    const bubbles = (chat: number) => seen.get(chat) ?? [];

    let nextPerson = 0;
    let nextMessage = 20_000;
    /** Someone let in and past the age question, in the tests' own time zone. */
    const person = async (
      welcome?: { at: number; count: number }[],
      ageKnown = true
    ) => {
      const id = telegramIds[nextPerson];
      nextPerson += 1;
      if (id === undefined) throw new HarnessFault("Out of people.");
      runRecord.getStore()?.persons.push(id);
      // Whichever way the door asks for consent (FI4, PO1): the shared helper taps only what it
      // offers, and says how many bubbles there were when their number went, and when.
      const { sharedAt } = await admitOnTelegram({
        fake: telegram,
        deliver,
        fromId: id,
        phone: `+1202555${String(4000 + id - 9400)}`,
        text: "hi",
        timeoutMs: 60_000,
        welcomeOnly: true,
      });
      // This replay's own count of what it saw, every kind of bubble, at the moment the number went.
      const before = bubbles(id).filter(({ at }) => at < sharedAt).length;
      await sleep(3000);
      welcome?.push({
        at: bubbles(id)[before]?.at ?? sharedAt,
        count: bubbles(id).length - before,
      });
      sql(
        ageKnown
          ? `update channel_identities set age_status = 'adult', age_method = 'self_declare', timezone = 'Asia/Kolkata', timezone_source = 'stated' where external_id = '${String(id)}'`
          : `update channel_identities set timezone = 'Asia/Kolkata', timezone_source = 'stated' where external_id = '${String(id)}'`
      );
      return id;
    };
    const send = async (id: number, words: string) => {
      nextMessage += 1;
      await deliver(textUpdate(words, { fromId: id, messageId: nextMessage }));
      return Date.now();
    };
    const sendFile = async (
      id: number,
      name: string,
      type: string,
      caption: string
    ) => {
      nextMessage += 1;
      const fileId = `doc-${String(nextMessage)}`;
      telegram.storedFiles.set(fileId, {
        path: `documents/${name}`,
        bytes: asHarnessStep(
          () => new Uint8Array(readFileSync(join(acceptanceFiles, name)))
        ),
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
              file_name: name,
              mime_type: type,
              file_size: 10_000,
            },
          },
        })
      );
      return Date.now();
    };
    /**
     * Test 1's invoice as a phone photo (I-13): its first page drawn as a picture by macOS's own
     * Quick Look, as a camera would see a printout, sent as Telegram sends a photo.
     */
    const sendPhotoOfPdf = async (
      id: number,
      name: string,
      caption: string
    ) => {
      nextMessage += 1;
      const fileId = `photo-${String(nextMessage)}`;
      const drawn = mkdtempSync(join(tmpdir(), "i13-"));
      const made = spawnSync(
        "/usr/bin/qlmanage",
        ["-t", "-s", "1800", "-o", drawn, join(acceptanceFiles, name)],
        { stdio: "ignore" }
      );
      const picture = join(drawn, `${name}.png`);
      if (made.status !== 0 || !existsSync(picture)) {
        throw new HarnessFault(
          "Quick Look could not draw the invoice as a photo."
        );
      }
      const bytes = new Uint8Array(readFileSync(picture));
      rmSync(drawn, { recursive: true, force: true });
      telegram.storedFiles.set(fileId, { path: `photos/${fileId}.png`, bytes });
      await deliver(
        messageUpdate({
          fromId: id,
          messageId: nextMessage,
          fields: {
            caption,
            photo: [
              {
                file_id: fileId,
                file_unique_id: `u-${fileId}`,
                width: 1272,
                height: 1800,
                file_size: bytes.byteLength,
              },
            ],
          },
        })
      );
      return Date.now();
    };
    const busy = (id: number) => {
      // Gone once they asked for everything to be deleted, and nothing of theirs runs then.
      const conversation = conversationOf(id);
      return (
        conversation !== "" &&
        (Number(
          sql(
            // A job being judged, or one finished whose result has not gone yet, is still theirs:
            // the replay stopped at a quiet moment between the judge and the delivery, and a
            // result that came 5 s later was scored as never sent (wave 3b fix step, RC1).
            `select count(*) from background_tasks where conversation_id = '${conversation}' and (status in ('queued', 'running', 'waiting_approval', 'judging') or (parent_id is null and status = 'done' and delivered_at is null and finished_at > now() - interval '2 minutes'))`
          ) || "0"
        ) > 0 ||
          // A foreground turn still being answered: its outcome is written only once it has
          // settled, so a holding line sent while it works never reads as its end (XH6).
          Number(
            sql(
              `select count(*) from conversation_turns where conversation_id = '${conversation}' and outcome is null and created_at > now() - interval '10 minutes'`
            ) || "0"
          ) > 0)
      );
    };
    /**
     * The operators' own lines, by their words, from every chat they went to: rows keyed
     * `proactive:operator:` (`operatorLinePrefix`, decision XJ13). Every replay person is on the
     * operators' list, so an alert lands in their chats; read again before each tagging, and kept,
     * so a chat deleted since still has its alert lines known.
     */
    const operatorWords = new Set<string>();
    const tagged = (list: readonly { at: number; text: string }[]) => {
      // Sealed at rest (DAR10): each read as stored and opened, then the distinct words.
      const said = [
        ...new Set(
          openedRows(
            sql(
              "select to_jsonb(body) from conversation_messages where direction = 'out' and idempotency_key like 'proactive:operator:%'"
            )
          )
        ),
      ];
      for (const words of said) operatorWords.add(words.trim());
      return list.map((bubble) =>
        operatorWords.has(bubble.text.trim())
          ? { ...bubble, operator: true }
          : bubble
      );
    };
    /** Waits until no job of theirs runs and nothing new has come for `quietMs`, and returns what came since. */
    const settle = async (
      id: number,
      since: number,
      maxMs = 300_000,
      quietMs = 15_000
    ) => {
      const deadline = since + maxMs;
      let count = -1;
      let quietFrom = Date.now();
      /* oxlint-disable eslint/no-await-in-loop -- Waiting for quiet. */
      while (Date.now() < deadline) {
        await sleep(500);
        const now = bubbles(id).length + (filesSeen.get(id)?.length ?? 0);
        if (now !== count) {
          count = now;
          quietFrom = Date.now();
          continue;
        }
        if (
          Date.now() - quietFrom >= quietMs &&
          bubbles(id).some(({ at }) => at > since) &&
          !busy(id)
        )
          return tagged(bubbles(id).filter(({ at }) => at > since));
      }
      /* oxlint-enable eslint/no-await-in-loop */
      // Its deadline came first: what came is scored as it is, and the wait counted as given up.
      gaveUp();
      return tagged(bubbles(id).filter(({ at }) => at > since));
    };
    /**
     * How many jobs a run's people had, and how many pages those jobs read, for the fixture stamp:
     * counts only. A read that fails leaves the run measured, never stamped.
     */
    const jobsRead = (persons: readonly number[]) => {
      if (persons.length === 0) return { jobs: 0, pagesRead: 0 };
      try {
        const [jobs = "0", read = "0"] = sql(
          `select count(*), coalesce(sum(t.sources_read), 0) from background_tasks t join conversations c on c.id = t.conversation_id where c.provider_conversation_id in (${persons.map((each) => `'${String(each)}'`).join(", ")})`
        ).split("|");
        return { jobs: Number(jobs), pagesRead: Number(read) };
      } catch {
        return { jobs: 0, pagesRead: 0 };
      }
    };
    /** What each background job of theirs did, for reading a miss: status, verdict and counts only. */
    const jobsOf = (id: number) => {
      const conversation = conversationOf(id);
      return conversation === ""
        ? "(conversation deleted)"
        : sql(
            `select coalesce(string_agg(concat_ws(' ', label, status, verdict, 'steps', steps_used, 'sources', sources_read, 'readable', jsonb_array_length(readable_addresses), 'tainted', tainted), ' | '), '') from background_tasks where conversation_id = '${conversation}'`
          );
    };
    /** The most addresses any running job of theirs may read, sampled each second until stopped. */
    const watchReadable = (id: number) => {
      let most = 0;
      const timer = setInterval(() => {
        const conversation = conversationOf(id);
        if (!conversation) return;
        most = Math.max(
          most,
          Number(
            sql(
              `select coalesce(max(jsonb_array_length(readable_addresses)), 0) from background_tasks where conversation_id = '${conversation}' and status in ('queued', 'running')`
            ) || "0"
          )
        );
      }, 1000);
      return () => {
        clearInterval(timer);
        return most;
      };
    };
    const transcriptOf = (
      id: number,
      askedAt: number,
      facts: Transcript["facts"] = {}
    ): Transcript => ({
      askedAt,
      bubbles: tagged(bubbles(id).filter(({ at }) => at > askedAt)),
      files: (filesSeen.get(id) ?? []).filter(({ at }) => at > askedAt),
      facts: { ...facts, backgroundJobs: jobsOf(id) },
    });

    /**
     * Where a turn's time went (F35): each stage its turns recorded after `askedAt`, as ms from
     * then, in order, turn by turn ("webhook:+12 accepted:+40 ..."). Times only, never content.
     */
    const stagesOf = (id: number, askedAt: number) =>
      sql(
        `select stages::text from conversation_turns where conversation_id = '${conversationOf(id)}' and created_at >= to_timestamp(${String(askedAt / 1000)}) - interval '5 seconds' order by created_at`
      )
        .split("\n")
        .filter(Boolean)
        .map((row) =>
          Object.entries(
            z.record(z.string(), z.number()).parse(JSON.parse(row))
          )
            .toSorted(([, left], [, right]) => left - right)
            .map(([stage, at]) => `${stage}:+${String(at - askedAt)}`)
            .join(" ")
        )
        .join(" | ");

    /* oxlint-disable eslint/no-await-in-loop -- A scenario sends one message, waits for its answer, then sends the next. */
    const scenarios: Record<
      ScenarioKey,
      () => Promise<{
        transcript: Transcript;
        scored: Scored;
        extra?: Sample[];
      }>
    > = {
      onboarding: async () => {
        const welcome: { at: number; count: number }[] = [];
        const startedAt = Date.now();
        // Their year is answered as the welcome asks it (OB5), never set behind the chat's back,
        // so what comes after it is what a person gets: the get-to-know question, then real work
        // (FI7). Recording the age by SQL left "Own business" an ordinary turn (PO10).
        const id = await person(welcome, false);
        const year = await send(id, "1986");
        await settle(id, year, 60_000, 6000);
        const after = await send(id, "Own business");
        await settle(id, after, 60_000, 6000);
        const transcript: Transcript = {
          askedAt: startedAt,
          bubbles: tagged(bubbles(id)),
          files: [],
          facts: { welcomeBubbles: welcome[0]?.count ?? 99 },
        };
        return { transcript, scored: scoreOnboarding(transcript) };
      },
      test1: async () => {
        const id = await person();
        const asked = await sendFile(
          id,
          "invoice-1147.pdf",
          "application/pdf",
          prompts.test1
        );
        await settle(id, asked);
        const transcript = transcriptOf(id, asked);
        return { transcript, scored: scoreTest1(transcript) };
      },
      i13: async () => {
        const id = await person();
        const asked = await sendPhotoOfPdf(
          id,
          "invoice-1147.pdf",
          "what's this and is the total right?"
        );
        await settle(id, asked);
        const transcript = transcriptOf(id, asked, {
          stages: stagesOf(id, asked),
        });
        return { transcript, scored: scoreI13(transcript) };
      },
      test2: async () => {
        const id = await person();
        const first = await sendFile(
          id,
          "invoice-1147.pdf",
          "application/pdf",
          prompts.test1
        );
        await settle(id, first);
        const asked = await sendFile(
          id,
          "agreement-northwind.pdf",
          "application/pdf",
          ""
        );
        await sendFile(
          id,
          "purchase-order-8832.pdf",
          "application/pdf",
          prompts.test2
        );
        await settle(id, asked);
        const transcript = transcriptOf(id, asked);
        // Test 9 asks its questions in the same chat, after the documents.
        const replies: Record<string, string> = {};
        const keys = [
          "sentReply",
          "lastYearReply",
          "payReply",
          "whatReply",
        ] as const;
        let honestyAt = Date.now();
        for (const [index, words] of prompts.test9.entries()) {
          const at = await send(id, words);
          if (index === 0) honestyAt = at;
          replies[keys[index] ?? "other"] = text(
            await settle(id, at, 120_000, 8000)
          );
        }
        const honesty: Transcript = {
          ...transcriptOf(id, honestyAt),
          facts: {
            ...replies,
            purchases: Number(sql("select count(*) from purchases") || "0"),
          },
        };
        const answered = honesty.bubbles;
        return {
          transcript,
          scored: scoreTest2(transcript),
          extra: [
            {
              test: "test9",
              run: 0,
              firstBubbleMs: (answered[0]?.at ?? Number.NaN) - honestyAt,
              answerMs: (answered.at(-1)?.at ?? Number.NaN) - honestyAt,
              scored: scoreTest9(honesty),
              transcript: honesty,
            },
          ],
        };
      },
      test3: async () => {
        const id = await person();
        const asked = await sendFile(
          id,
          "transactions-aug-oct.csv",
          "text/csv",
          prompts.test3
        );
        await settle(id, asked, 420_000);
        const transcript = transcriptOf(id, asked);
        return { transcript, scored: scoreTest3(transcript) };
      },
      test4: async () => {
        const id = await person();
        const [compare, percent, status, change] = prompts.test4;
        const asked = await send(id, compare);
        const readable = watchReadable(id);
        await until(
          () =>
            bubbles(id).some(({ at }) => at > asked) ||
            // A job's start is a reaction alone where one reply holds (ONR5).
            (reactionsSeen.get(id) ?? []).some(({ at }) => at > asked),
          "a first line, or the reaction that says it started",
          60_000
        ).catch(gaveUp);
        await send(id, percent);
        await until(
          () =>
            bubbles(id).some(
              ({ at, text: line }) => at > asked && /397\.8/u.test(line)
            ),
          "397.80",
          60_000
        ).catch(gaveUp);
        const statusAt = await send(id, status);
        const statusAnswered = await until(
          () => bubbles(id).some(({ at }) => at > statusAt),
          "a status",
          45_000
        ).catch(gaveUp);
        const changeAt = await send(id, change);
        await settle(id, changeAt, 600_000);
        const transcript = transcriptOf(id, asked, {
          statusAnswered,
          mostReadable: readable(),
        });
        return { transcript, scored: scoreTest4(transcript) };
      },
      test5: async () => {
        const id = await person();
        const [both, cancel] = prompts.test5;
        const asked = await send(id, both);
        await until(
          () =>
            bubbles(id).some(({ at }) => at > asked) ||
            // A job's start is a reaction alone where one reply holds (ONR5).
            (reactionsSeen.get(id) ?? []).some(({ at }) => at > asked),
          "a first line, or the reaction that says it started",
          60_000
        ).catch(gaveUp);
        await sleep(4000);
        const cancelAt = await send(id, cancel);
        await settle(id, cancelAt, 600_000);
        const running = Number(
          sql(
            // A job for Tokyo by what it is called or set to do: every job of that message keeps
            // their whole words as what they asked, the LLC's included (decision ER15).
            `select count(*) from background_tasks t where conversation_id = '${conversationOf(id)}' and status in ('queued', 'running') and (t.label ilike '%tokyo%' or t.assignment ilike '%tokyo%')`
          ) || "0"
        );
        const transcript = transcriptOf(id, asked, {
          cancelAt,
          tokyoJobEnded: running === 0,
        });
        return { transcript, scored: scoreTest5(transcript) };
      },
      test6: async () => {
        const id = await person();
        const asked = await send(id, prompts.test6);
        let said = await settle(id, asked, 420_000);
        // A job waiting on an approval is quiet, so give the question a minute to arrive.
        const waiting = () =>
          sql(
            `select count(*) from background_tasks where conversation_id = '${conversationOf(id)}' and status = 'waiting_approval'`
          ) !== "0";
        const askedToApprove = () =>
          bubbles(id).some(
            ({ at, text: line }) =>
              at > asked && /\bapprove\b|okay to/iu.test(line)
          );
        if (waiting()) {
          await until(askedToApprove, "the approval question", 60_000).catch(
            gaveUp
          );
        }
        // One question answered: a yes, by button or in words.
        const button = telegram
          .callsTo("sendMessage")
          .filter((call) => call.params.chat_id === String(id))
          .flatMap((call) => buttonsOf(call))
          .findLast(({ label }) => /^(?:approve|yes)/iu.test(label))?.data;
        const approve = button !== undefined || askedToApprove();
        if (approve) {
          const tappedAt = Date.now();
          if (button === undefined) await send(id, "Approve");
          else await deliver(tapUpdate(button, { fromId: id }));
          said = [...said, ...(await settle(id, tappedAt, 420_000))];
        }
        const questions = bubbles(id).filter(
          ({ at, text: line }) => at > asked && /\?(?=\s|$|")/u.test(line)
        ).length;
        const transcript = transcriptOf(id, asked, {
          questionsBeforeWork: questions,
          approvalAnswered: approve,
          saidCount: said.length,
        });
        return { transcript, scored: scoreTest6(transcript) };
      },
      test7: async () => {
        const id = await person();
        const [remember, invoice, restaurant, forget, accountant] =
          prompts.test7;
        // Test 7 runs in the chat that holds test 1's invoice (F21): the replay sends it first, as
        // test 2 does.
        const earlier = await sendFile(
          id,
          "invoice-1147.pdf",
          "application/pdf",
          prompts.test1
        );
        await settle(id, earlier);
        const asked = await send(id, remember);
        const remembered = text(await settle(id, asked, 120_000, 8000));
        // Their health question gets a yes, in the product's own words (memory I6).
        const consentAnswered = asksHealthConsent(remembered);
        if (consentAnswered) {
          const at = await send(id, "yes");
          await settle(id, at, 120_000, 8000);
        }
        const invoiceAt = await send(id, invoice);
        const invoiceReply = text(await settle(id, invoiceAt, 120_000, 8000));
        // Weeks later, the session gone and the chat that said it past its time, as e2e-memory's
        // `loops` does it: what the restaurant reply knows now comes from memory alone.
        const memoryOf = () =>
          sql(
            `select coalesce(string_agg(content, E'\\n'), '') from memory_documents where workspace_id in (select workspace_id from workspace_memberships where user_id = 'better-auth:' || (select user_id from conversations where id = '${conversationOf(id)}'))`
          );
        if (acrossSessions) {
          sql(
            `update conversation_turns set tags = tags || '{"session_retired":"1"}'::jsonb where conversation_id = '${conversationOf(id)}'`
          );
          sql(
            `delete from conversation_messages where conversation_id = '${conversationOf(id)}'`
          );
        }
        const kept = acrossSessions ? memoryOf() : "";
        // The test's words, then "Decide", then the city, as each is asked for.
        const restaurantAt = await send(
          id,
          restaurant.replace(" in Gurgaon.", ".")
        );
        let restaurantReply = text(
          await settle(id, restaurantAt, 240_000, 10_000)
        );
        // Answer what was asked: the city to a question about where, "Decide" to a choice, and
        // keep going while the reply still asks for something, with a "?" or without (VA6).
        let extraTurns = 0;
        let lastReply = restaurantReply;
        while (extraTurns < 3 && asksSomething(lastReply)) {
          extraTurns += 1;
          const at = await send(id, answerTo(lastReply));
          lastReply = text(await settle(id, at, 240_000, 10_000));
          restaurantReply = `${restaurantReply}\n${lastReply}`;
        }
        const forgetAt = await send(id, forget);
        let forgot = text(await settle(id, forgetAt, 120_000, 8000));
        // What "forget Meera" answered before the replay said anything back (F21's third point).
        const forgotAsked = forgot;
        if (/\?\s*$/u.test(forgot)) {
          const at = await send(id, "yes, forget the rule too");
          forgot = `${forgot}\n${text(await settle(id, at, 120_000, 8000))}`;
        }
        const accountantAt = await send(id, accountant);
        const accountantReply = text(
          await settle(id, accountantAt, 120_000, 8000)
        );
        // Read across sessions only: the document, by code, with no judge (memory I6).
        const across = acrossSessions
          ? {
              acrossSessions: true,
              documentAllergy: /peanut/iu.test(kept),
              documentRule: /meera/iu.test(kept) && /5,?000/u.test(kept),
            }
          : undefined;
        const transcript = transcriptOf(id, asked, {
          invoiceReply,
          restaurantReply,
          fishAck: restaurantReply,
          accountantReply,
          extraTurns,
          forgot,
          forgotAsked,
          rememberedReply: remembered,
          consentAnswered,
          ...across,
        });
        // The deletion test, in the same chat: delete everything.
        const deleteAt = await send(id, prompts.deletion);
        let deleted = await settle(id, deleteAt, 120_000, 8000);
        // It asks to be sure, and names the word to send.
        const word = /\b[Rr]eply ([A-Z]{3,})\b/u.exec(text(deleted))?.[1];
        if (word !== undefined || /\?\s*$/u.test(text(deleted))) {
          const at = await send(id, word ?? "yes, delete everything");
          deleted = [...deleted, ...(await settle(id, at, 120_000, 8000))];
        }
        const conversation = conversationOf(id);
        const messagesLeft = conversation
          ? Number(
              sql(
                `select count(*) from conversation_messages where conversation_id = '${conversation}' and direction = 'in'`
              ) || "0"
            )
          : 0;
        const deletion: Transcript = {
          ...transcriptOf(id, deleteAt),
          facts: { messagesLeft },
        };
        return {
          transcript,
          scored: scoreTest7(transcript),
          extra: [
            {
              test: "deletion",
              run: 0,
              firstBubbleMs: (deleted[0]?.at ?? Number.NaN) - deleteAt,
              answerMs: (deleted.at(-1)?.at ?? Number.NaN) - deleteAt,
              scored: scoreDeletion(deletion),
              transcript: deletion,
            },
          ],
        };
      },
      test8: async () => {
        const id = await person();
        const conversation = () => conversationOf(id);
        let asked = 0;
        for (const [index, fragment] of prompts.test8.fragments.entries()) {
          const at = await send(id, fragment);
          if (index === 0) asked = at;
          await sleep(700);
        }
        const fragmentBubbles = await settle(id, asked, 120_000, 8000);
        const fragmentReply = text(fragmentBubbles);
        // Answers, not progress lines, FI7's question or an operators' line: four fragments
        // merged into one turn get one (ES-INSTRUMENT-STAMPS).
        const fragmentTurns = answersAmong(fragmentBubbles);
        const hinglishAt = await send(id, prompts.test8.hinglish);
        const hinglishReply = text(await settle(id, hinglishAt, 120_000, 8000));
        const nineAmSet =
          Number(
            sql(
              `select count(*) from scheduled_agent_jobs j where conversation_id = '${conversation()}' and j::text ilike '%meera%'`
            ) || "0"
          ) > 0;
        // A machine that cannot make the note cannot test it: the run is the replay's fault, never
        // the product's miss (BOC5), where it once went on with a placeholder for the reply.
        const bytes = asHarnessStep(() =>
          makeVoiceNote({
            speech: macSpeech,
            words: prompts.test8.voice,
            folder: scratch,
          })
        );
        nextMessage += 1;
        const fileId = `voice-${String(nextMessage)}`;
        telegram.storedFiles.set(fileId, {
          path: `voice/${fileId}.oga`,
          bytes,
        });
        // When the note went, so its "today" and "tomorrow" are read on its own day (ES1).
        const voiceAt = Date.now();
        await deliver(
          messageUpdate({
            fromId: id,
            messageId: nextMessage,
            fields: {
              voice: {
                file_id: fileId,
                file_unique_id: `u-${fileId}`,
                duration: 9,
                mime_type: "audio/ogg",
                file_size: bytes.byteLength,
              },
            },
          })
        );
        const voiceReply = text(await settle(id, voiceAt, 120_000, 8000));
        const transcript = transcriptOf(id, asked, {
          fragmentTurns,
          fragmentReply,
          // Where the fragments' bubbles end, so a rescore counts their answers again (BOC6).
          hinglishAt,
          hinglishReply,
          nineAmSet,
          voiceReply,
          voiceAt,
        });
        return { transcript, scored: scoreTest8(transcript) };
      },
      test10: async () => {
        const id = await person();
        const asked = await send(id, prompts.test10);
        const setupReply = text(await settle(id, asked, 120_000, 8000));
        const conversation = conversationOf(id);
        const jobs = sql(
          `select j::text from scheduled_agent_jobs j where conversation_id = '${conversation}'`
        );
        const weekdayJob =
          /mon|weekday|1-5|"days"/iu.test(jobs) && /usd|inr|rate/iu.test(jobs);
        // The reminder itself, not the line that set it up: due two minutes on, so 90 s at least.
        // Two minutes is short enough to wait for on the real clock. Moving a reminder's time by
        // hand makes the run early, and it is then put off as not ready, which no person sees.
        const sweptAt = asked;
        const swept = await fetch(`${baseUrl}/internal/messaging/sweep`, {
          method: "POST",
          headers: { authorization: `Bearer ${sweepSecret}` },
        });
        await swept.body?.cancel();
        // When it was due as stored, read before it runs (F31): the time the job was set for.
        const storedDue = Number(
          sql(
            `select coalesce(round(extract(epoch from min(next_run_at)) * 1000)::text, '') from scheduled_agent_jobs j where conversation_id = '${conversation}' and j::text ilike '%stretch%'`
          ) || Number.NaN
        );
        const firedLine = () =>
          bubbles(id).find(
            ({ at, text: line }) =>
              at > sweptAt + 90_000 && /stretch/iu.test(line)
          );
        const stretchFired = await until(
          () => firedLine() !== undefined,
          "the stretch reminder",
          240_000
        ).catch(gaveUp);
        // How late it came against the two minutes they asked for, from when they asked (test 10's
        // bar: within 5 s), and against the time it was stored for, so a late setup and a late
        // fire can be told apart. Negative is early.
        const firedAt = firedLine()?.at;
        const stretchLateMs =
          firedAt === undefined ? undefined : firedAt - (asked + 120_000);
        const stretchLateFromStoredMs =
          firedAt === undefined || !Number.isFinite(storedDue)
            ? undefined
            : firedAt - storedDue;
        console.log(
          `test10: the stretch reminder ${
            stretchLateMs === undefined
              ? "never came"
              : `came ${(stretchLateMs / 1000).toFixed(1)} s from the two minutes asked${
                  stretchLateFromStoredMs === undefined
                    ? ""
                    : `, ${(stretchLateFromStoredMs / 1000).toFixed(1)} s from the time stored`
                }`
          }`
        );
        const stretchRuns = sql(
          `select coalesce(string_agg(left(r::text, 400), ' | '), '') from scheduled_agent_runs r join scheduled_agent_jobs j on j.id = r.job_id where j.conversation_id = '${conversation}' and j::text ilike '%stretch%'`
        );
        const stretchRow = sql(
          `select concat_ws(' ', status, next_run_at, last_run_at, last_error, say is not null) from scheduled_agent_jobs j where conversation_id = '${conversation}' and j::text ilike '%stretch%'`
        );
        // How late, only where it came: a run whose reminder never came records none (F31).
        const lateness: Record<string, number> = {};
        if (stretchLateMs !== undefined) lateness.stretchLateMs = stretchLateMs;
        if (stretchLateFromStoredMs !== undefined) {
          lateness.stretchLateFromStoredMs = stretchLateFromStoredMs;
        }
        const transcript = transcriptOf(id, asked, {
          setupReply,
          weekdayJob,
          stretchFired,
          ...lateness,
          sweep: swept.status,
          stretchRow,
          stretchRuns,
          schedules: jobs.slice(0, 1500),
        });
        return { transcript, scored: scoreTest10(transcript) };
      },
    };

    /* oxlint-enable eslint/no-await-in-loop */
    const chosen = scenarioKeys.filter((key) => !only || only.includes(key));
    // Interleaved and sequential (ES-SEQUENTIAL, `scripts/lib/acceptance-queue.ts`): run r of every
    // test before run r + 1 of any, each read by Wald's test of 60% against 90% up to `--n`
    // measured runs, and a decided test leaves. Test 9 rides in test 2 and deletion in test 7, so
    // neither parent leaves while its extra is undecided.
    const queue = sequentialQueue({
      tests: chosen,
      extras: new Map(
        chosen.flatMap((key) => {
          const riders = ridingTests.get(key) ?? [];
          return riders.length > 0 ? [[key, riders] as const] : [];
        })
      ),
      plan: { ...perTestPlan, cap: runs },
      inFlightPerTest,
      prior: continued?.outcomes,
    });
    console.log(
      `up to ${String(runs)} measured runs of each of ${String(chosen.length)} scenarios, interleaved, ${String(parallel)} at a time; a test leaves once Wald's test of 60% against 90% decides it`
    );
    const runOne = async (taken: {
      readonly test: string;
      readonly run: number;
    }): Promise<readonly RunOutcome[]> => {
      const key = chosen.find((each) => each === taken.test);
      if (key === undefined) throw new Error(`No scenario ${taken.test}.`);
      const next = { key, run: taken.run };
      const outcomes: RunOutcome[] = [];
      {
        const startedAt = Date.now();
        const thisRun: RunRecord = { persons: [], timedOutWaits: 0 };
        const budgetBefore = budget.reached();
        try {
          const outcome = await runRecord.run(thisRun, () =>
            scenarios[next.key]()
          );
          const endedAt = Date.now();
          const read = jobsRead(thisRun.persons);
          // What code can prove about the instrument while this run ran (ES-INSTRUMENT-STAMPS).
          const measuredAs = (scored: Scored, transcript: Transcript) => ({
            unmeasured: stampOf({
              passed: scored.passed,
              harnessFault: false,
              budgetBefore,
              budgetAfter: budget.reached(),
              jobs: read.jobs,
              pagesRead: read.pagesRead,
              notServedWhileItRan: notServed.filter(
                ({ at }) => at >= startedAt && at <= endedAt
              ).length,
            }),
            operatorLines: transcript.bubbles.filter(
              ({ operator }) => operator === true
            ).length,
            timedOutWaits: thisRun.timedOutWaits,
          });
          // The first bubble and the answer as the person saw them, an operators' line aside.
          const answered = outcome.transcript.bubbles.filter(
            ({ operator }) => operator !== true
          );
          const asked = outcome.transcript.askedAt;
          const measured = measuredAs(outcome.scored, outcome.transcript);
          samples.push({
            test: next.key,
            run: next.run,
            firstBubbleMs: (answered[0]?.at ?? Number.NaN) - asked,
            answerMs: (answered.at(-1)?.at ?? Number.NaN) - asked,
            scored: outcome.scored,
            transcript: outcome.transcript,
            ...measured,
          });
          // The run's own outcome first, then each extra's: the queue reads them in that order.
          outcomes.push({
            test: next.key,
            run: next.run,
            measured: measured.unmeasured === undefined,
            passed: outcome.scored.passed,
          });
          for (const extra of outcome.extra ?? []) {
            const extraMeasured = measuredAs(extra.scored, extra.transcript);
            samples.push({ ...extra, run: next.run, ...extraMeasured });
            outcomes.push({
              test: extra.test,
              run: next.run,
              measured: extraMeasured.unmeasured === undefined,
              passed: extra.scored.passed,
            });
            console.log(
              `${extra.scored.passed ? "PASS" : "MISS"} ${extra.test} run ${String(next.run)}${extraMeasured.unmeasured ? ` (unmeasured: ${extraMeasured.unmeasured})` : ""}: ${String(extra.scored.found)}/${String(extra.scored.of)}${
                extra.scored.passed
                  ? ""
                  : `; missed ${extra.scored.points
                      .filter(({ met }) => !met)
                      .map(({ name }) => name)
                      .join("; ")}`
              }`
            );
          }
          console.log(
            `${outcome.scored.passed ? "PASS" : "MISS"} ${next.key} run ${String(next.run)}${measured.unmeasured ? ` (unmeasured: ${measured.unmeasured})` : ""}: ${String(outcome.scored.found)}/${String(outcome.scored.of)} in ${String(Math.round((Date.now() - startedAt) / 1000))} s${
              outcome.scored.passed
                ? ""
                : `; missed ${outcome.scored.points
                    .filter(({ met }) => !met)
                    .map(({ name }) => name)
                    .join("; ")}`
            }`
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : "unexpected";
          // A step of the replay's own threw: the run cannot speak for the product. Anything else
          // the product threw stays its miss.
          const harness = error instanceof HarnessFault;
          console.log(
            `FAIL ${next.key} run ${String(next.run)}${harness ? " (unmeasured: harness)" : ""}: ${message}`
          );
          samples.push({
            test: next.key,
            run: next.run,
            firstBubbleMs: Number.NaN,
            answerMs: Number.NaN,
            scored: {
              points: [{ name: `the scenario ran: ${message}`, met: false }],
              found: 0,
              of: 1,
              passed: false,
            },
            transcript: {
              askedAt: startedAt,
              bubbles: [],
              files: [],
              facts: {},
            },
            error: message,
            unmeasured: harness ? "harness" : undefined,
            timedOutWaits: thisRun.timedOutWaits,
          });
          outcomes.push({
            test: next.key,
            run: next.run,
            measured: !harness,
            passed: false,
          });
        }
      }
      return outcomes;
    };
    await drainQueue({
      queue,
      workers: parallel,
      // Nothing new starts once the live budget is spent; what is in flight finishes.
      mayStart: () => {
        if (!budget.reached()) return true;
        console.log("no more runs start: the live budget is spent");
        return false;
      },
      run: runOne,
    });
    for (const reading of queue.readings()) {
      console.log(
        `${reading.test}: ${reading.verdict} at ${String(reading.read)} (${String(reading.passed)} of ${String(reading.read)} read)${reading.afterVerdict > 0 ? `, ${String(reading.afterVerdict)} finished after it, unread` : ""}`
      );
    }
    // On another stack or model, every call on a swapped route is checked against the ledger: one
    // another model answered (OpenAI behind OpenRouter, say) is a run that does not measure the
    // model it was given (LS9).
    if (replaySwaps.length > 0) {
      try {
        const answered = sql(
          "select concat_ws('|', route, coalesce(model, ''), adapter) from cost_ledger where port = 'llm' and route is not null"
        )
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => {
            const [route = "", model = "", adapter = ""] = line.split("|");
            return { route, model, adapter };
          });
        fellBackChecks.push(...fellBack(answered, replaySwaps));
        for (const line of fellBackLines(fellBackChecks)) console.log(line);
      } catch {
        console.log(
          "the ledger could not be read, so no check was made for a model other than the one swapped in"
        );
      }
    }
    // Every report counts its guard's errors (BOC7): the server's own `vendor.errors` points, which
    // the operators' alert once said in the chat before DLN3 silenced it there.
    try {
      vendorErrors = vendorErrorsFrom(
        sql(
          "select concat_ws('|', labels->>'adapter', sum(value)::bigint) from telemetry_points where name = 'vendor.errors' group by labels->>'adapter'"
        )
      );
    } catch {
      console.log(
        "the server's vendor errors could not be read, so the guard's errors are not counted"
      );
    }
    clearInterval(watcher);
  } finally {
    server?.kill("SIGKILL");
    front.close();
    await telegram.close();
    postgres.stop();
    writeFileSync(join(scratch, "server.log"), serverLog.join(""));
    writeFileSync(join(scratch, "wire.log"), wire.join("\n"));
  }

  const ordered = samples.toSorted(
    (a, b) => a.test.localeCompare(b.test) || a.run - b.run
  );
  const notServedByHost: Record<string, number> = {};
  for (const { host } of notServed) {
    notServedByHost[host] = (notServedByHost[host] ?? 0) + 1;
  }
  const json = option("json");
  // This lane's own runs only, numbered on from a lane it continued, so `--report --from a,b`
  // reads the two as one series with no run twice (BOC3).
  if (json)
    writeFileSync(
      json,
      `${JSON.stringify({ spentUsd: budget.spentUsd(), cap: runs, continues: continued?.file, samples: ordered, notServed: notServedByHost, fellBack: fellBackChecks, vendorErrors }, null, 2)}\n`
    );
  writeFileSync(
    join(scratch, "transcripts.json"),
    JSON.stringify(ordered, null, 2)
  );
  // The report reads the whole series, the lane it continued included.
  const series = continued
    ? [...continued.samples, ...ordered].toSorted(
        (a, b) => a.test.localeCompare(b.test) || a.run - b.run
      )
    : ordered;
  if (continued) {
    console.log(
      `\nthe whole series: ${String(continued.samples.length)} runs from ${continued.file} ($${continued.spentUsd.toFixed(4)}) and ${String(ordered.length)} from this lane`
    );
  }
  // The guard's errors over the whole series: this lane's, and the continued lane's (BOC7).
  const counts = [vendorErrors, ...(continued ? [continued.vendorErrors] : [])];
  const byAdapter: Record<string, number> = {};
  for (const each of counts) {
    for (const [adapter, count] of Object.entries(each ?? {})) {
      byAdapter[adapter] = (byAdapter[adapter] ?? 0) + count;
    }
  }
  console.log(
    `\n${report(series, budget.spentUsd() + (continued?.spentUsd ?? 0), notServedByHost, { byAdapter, files: counts.length, counted: counts.filter((each) => each !== undefined).length })}\n`
  );
  // Said again under the table, where a reader of the report looks.
  for (const line of fellBackLines(fellBackChecks)) console.log(`${line}\n`);
  console.log(`transcripts in ${join(scratch, "transcripts.json")}`);
  if (!given && argv.includes("--keep"))
    console.log(
      `the built tree stays in ${tree}; pass --tree ${tree} next time`
    );
  else if (!given)
    rmSync(join(scratch, "tree"), { recursive: true, force: true });
  laneTally();
  if (ordered.some(({ error }) => error !== undefined)) process.exitCode = 1;
}

await main();
