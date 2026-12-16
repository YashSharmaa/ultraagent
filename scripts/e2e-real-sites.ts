/**
 * `pnpm test:e2e-real-sites`: the browser on real sites, at status `internal`, run by hand by an
 * operator (decision RV1). It is never part of `pnpm check` or CI, and it refuses to start without
 * `--internal`. Each run reaches real airline, travel and store sites with real Chromium, as far as
 * the last step before payment, and says exactly how far it got. Nothing is paid, no card is typed,
 * and any detail a site wants goes in as the fixed stand-ins (WQ3), never a real person's.
 *
 * The real stack: a built server from a copy of this tree, real Postgres, the real OpenAI routes and
 * Jev under the live budget, and the browser service (`scripts/browser-service.ts`) as production
 * runs it, reached through `browser-pod`, with its own egress straight to the sites: their names
 * resolve for real and nothing in between answers for them. Telegram is a fake, so no phone and no
 * real bot is involved. Search goes to the real vendor under the budget.
 *
 *   pnpm test:e2e-real-sites --internal                 the flight, the store and the cot
 *   pnpm test:e2e-real-sites --internal --only flight   one of them
 *   pnpm test:e2e-real-sites --internal --only cot      the cot shopping ask, in India
 *   pnpm test:e2e-real-sites --internal --tree <dir>    on a copy already built there
 *   pnpm test:e2e-real-sites --internal --port-base 47300   app, Postgres, front, browser on n to n + 3
 *   pnpm test:e2e-real-sites --internal --only audit6   the six asks of the live audit (GAP-05, 6D)
 *   pnpm test:e2e-real-sites --internal --only au       a Sydney flight from an Australian number (GAP-68)
 *   pnpm test:e2e-real-sites --internal --only watch    the browser's own screen in the chat on a real
 *                                                       site, changed in place, and its buttons (6C, SW4)
 *   pnpm test:e2e-real-sites --internal --out <dir>     the report, its pictures and the step trail's
 *                                                       snapshots copied into a run folder (F03, BOD1)
 *   pnpm test:e2e-real-sites --internal --saved-address the cot's and the store's person gets a made-up
 *                                                       saved contact and address (PIN 560001), so the
 *                                                       PIN fill and a guest checkout's details can run (KF4)
 *   pnpm test:e2e-real-sites --internal --screen-queue  page reads' guard checks queued for its slots
 *                                                       (features.screenQueue, BOD10); the hosted guard
 *                                                       has no slots to count, so nothing is refused (LHG6)
 *   pnpm test:e2e-real-sites --internal --guard-pages <file>  the hosted guard timed first on frozen pages,
 *                                                       one read at a time, and the count heads the report (BOD9)
 *   pnpm test:e2e-real-sites --internal --yes-to-any    the one yes said to whatever the answer ended on,
 *                                                       not only to the checkout offer (BOD13)
 *   pnpm test:e2e-real-sites --internal --keep-held     the front keeps each window the hosted guard answered
 *                                                       not safe, with its label and categories, in the
 *                                                       run's own state folder, never in the report or the
 *                                                       kept run folder (CO-8a); the report counts them by
 *                                                       label and category only
 *
 * A harness never commits on a real site: the founders' N4 (`realSiteCommits`) is turned off for
 * every market here, and a question about a press that pays, orders, books or touches an account
 * is never answered, whatever the market says (decision RR3).
 * `LIVE_BUDGET_USD` caps the spend (3 by default). Pictures the browser sent are saved in the run's
 * folder, and its report names each one. It needs Homebrew Postgres and a Chromium.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { JsonObject, JsonValue } from "../core/control-plane/types.ts";
import {
  commitsForReal,
  commitsOffOverlay,
  neverPastPaymentLines,
} from "./lib/never-commits.ts";
import {
  busyStatuses,
  editsTo,
  evidenceSnapshotSql,
  guardQuestionIn,
  heldWindowOf,
  heldWindowsDir,
  keepRunFolder,
  mayTap,
  metricLines,
  metricsSql,
  pagesReadLine,
  pressQuestions,
  stageLine,
  startModelTrail,
  startTrail,
  stopLines,
  taskSnapshotSql,
  trailLines,
  unansweredPresses,
} from "./lib/real-sites-trail.ts";
import {
  admitOnTelegram,
  startFakeTelegram,
  tapUpdate,
  textUpdate,
} from "../tests/helpers/fake-telegram.ts";
import type { FakeTelegramCall } from "../tests/helpers/fake-telegram.ts";
import { findChromium } from "../tests/helpers/chromium.ts";
import { startLiveBudget } from "./lib/live-budget.ts";
import { buildHeap } from "./lib/scratch-tree.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { seedsSavedAddress } from "./lib/real-sites-saved.ts";
import {
  frozenPages,
  guardHealthLine,
  timeGuardOnPages,
} from "./lib/real-sites-guard-health.ts";
import { checkoutYes } from "./lib/real-sites-yes.ts";
import {
  localEngineHost,
  startLocalRunner,
} from "./lib/workspace/local-runner.ts";
import type { LocalRunner } from "./lib/workspace/local-runner.ts";
import { adapterRegistry } from "../compose/registry.ts";
import { promptSeeds } from "../config/prompts/seeds.ts";
import { seedSnapshot } from "../core/control-plane/registry/snapshot.ts";
import { screenWithSettings } from "../compose/gated-ports/content-screen.ts";
import { contentScreenConfig } from "../config/settings.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const argv = process.argv.slice(2);
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};
if (!argv.includes("--internal")) {
  throw new Error(
    "This reaches real sites, which only a market at internal may (decision RV1). Run it by hand with --internal."
  );
}
// Wave 3d V's port block: the app, its throwaway Postgres, the front and the browser service.
const portBase = Number(option("port-base") ?? 47_300);
if (!Number.isInteger(portBase) || portBase === 5432) {
  throw new Error("--port-base takes a port number.");
}
const serverPort = portBase;
const pgPort = portBase + 1;
const frontPort = portBase + 2;
const browserPort = portBase + 3;
/**
 * `--runner`: code jobs run on the local gVisor runner (`ultra-runner`), on `portBase + 4`, with no
 * network, as the host's machines are (HX40). Without it a market has no compute port, so no code
 * job can start, and a run says so (PPR1).
 */
const withRunner = argv.includes("--runner");
const runnerPort = portBase + 4;
/** `--times <n>`: each named scenario n times over, each from a person of its own (PPR1). */
const times = Number(option("times") ?? 1);
/**
 * `--warm`: before each scenario's ask, one of theirs that reads the web ("what's the weather in
 * Mumbai today?"), so the session has read something already, as a person's ongoing chat has and
 * a fresh one has not (PIC1).
 */
const warmAsk = argv.includes("--warm")
  ? "what's the weather in Mumbai today?"
  : undefined;
const database = "agent_e2e_real_sites";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
const telegramToken = "474747:e2e-real-sites-token-not-real";
const telegramSecret = "e2e-real-sites-telegram-secret";
const podSecret = "e2e-real-sites-browser-pod-secret";
const only = option("only")
  ?.split(",")
  .filter(Boolean)
  .flatMap((key) =>
    key === "audit6"
      ? ["shop6", "flight6", "hotel6", "hotelgoa6", "table6", "shows6"]
      : [key]
  );

const caller = processEnvironment();

/**
 * `--screen-queue`: page reads' guard checks wait for the queue's slots (BOD10). Off unless named,
 * as on a bot at `internal`. The hosted guard has no slots of its own to count, so the lane no longer
 * refuses a guard that has fewer (LHG6).
 */
const screenQueue = argv.includes("--screen-queue");
/** `--keep-held`: the guard's not-safe windows kept on this machine, in the run's state (CO-8a). */
const keepHeld = argv.includes("--keep-held");
/** The press questions the harness answered, by when each was said, for what it left (H-4). */
const answeredAt = new Set<number>();
const queueOverlay: Record<string, boolean> = {};
if (screenQueue) {
  for (const market of ["us", "in", "au"]) {
    queueOverlay[`markets.${market}.features.screenQueue`] = true;
  }
}

/**
 * `--guard-pages <file>`: before the lane, the hosted guard reads frozen pages (a lane's after-yes
 * pages file, such as phase A's cot3 one) one read at a time through the shipped screen, and the
 * report's head says how many came back unscreened, "guard slow" past 2 of 18 (BOD9). It only
 * reads the guard and counts, on the run's own key under a guard budget of its own (LHG4): what the
 * lane's server screens or holds is unchanged.
 */
const guardPagesFile = option("guard-pages");
async function timeOwnGuard(file: string) {
  const hosted = adapterRegistry.find(({ id }) => id === "openai-guard");
  if (hosted?.port !== "content-screen") {
    throw new Error("No hosted guard to time.");
  }
  const port = hosted.create({
    env: { OPENAI_API_KEY: keyOf("OPENAI_API_KEY") ?? "" },
    fetch: startLiveBudget({
      label: "test:e2e-real-sites's guard timing",
      estimateUsd: 0.02,
      env: caller,
      limitName: "GUARD_BUDGET_USD",
      defaultLimitUsd: 0.5,
    }).guard(fetch),
    now: Date.now,
    routeFor: () => {
      throw new Error("The guard has no model route.");
    },
    contentScreen: contentScreenConfig,
    // The deployed seeds' policy (registry batch 6, PRG190): the guard is timed on what ships.
    prompts: () => Promise.resolve(seedSnapshot(promptSeeds).view()),
  });
  const counts = await timeGuardOnPages(
    frozenPages(readFileSync(file, "utf8")),
    async (text) =>
      (
        await screenWithSettings(
          port,
          { text, source: "web_page" },
          {
            market: "in",
            signal: AbortSignal.timeout(contentScreenConfig.readBudgetMs),
          }
        )
      ).status
  );
  console.log(guardHealthLine(counts));
  return counts;
}
const guardHealth =
  guardPagesFile === undefined ? undefined : await timeOwnGuard(guardPagesFile);

/**
 * The one yes after the ask goes to the checkout offer (BOD13): the harness waits up to
 * `--offer-wait-ms` (60 s) for an answer that ends on it, and says no yes when none came.
 * `--yes-to-any` says it to whatever the answer ended on, as before.
 */
const offerWaitMs = Number(option("offer-wait-ms") ?? 60_000);
const yesToAny = argv.includes("--yes-to-any");

/** A key from the environment, or else from `.env.local`, read here and never printed. */
function keyOf(name: string) {
  const given = caller[name]?.trim();
  if (given) return given;
  const file = join(repositoryRoot, ".env.local");
  if (!existsSync(file)) return undefined;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = /^([A-Z0-9_]+)=(.*)$/u.exec(line.trim());
    if (match?.[1] === name) {
      const value = (match[2] ?? "").replace(/^["']|["']$/gu, "").trim();
      return value === "" ? undefined : value;
    }
  }
  return undefined;
}

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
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

const notPassedOn: ReadonlySet<string> = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "transfer-encoding",
]);

/**
 * The vendor's answer, passed on as it came. `keep` is handed its whole text once it has passed,
 * for the step trail's tool calls (F03, BOD1); nothing is held back or changed on the way.
 */
async function pipeThrough(
  upstream: Response,
  response: ServerResponse,
  keep?: (text: string) => void
) {
  const chunks: Uint8Array[] = [];
  response.writeHead(
    upstream.status,
    Object.fromEntries(
      [...upstream.headers].filter(
        ([name]) => !notPassedOn.has(name.toLowerCase())
      )
    )
  );
  if (upstream.body) {
    for await (const chunk of upstream.body) {
      response.write(chunk);
      if (keep) chunks.push(chunk);
    }
  }
  response.end();
  keep?.(Buffer.concat(chunks).toString("utf8"));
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
    ".impeccable",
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
    try {
      return markupSchema.parse(JSON.parse(raw));
    } catch {
      context.addIssue({ code: "custom", message: "not a keyboard" });
      return z.NEVER;
    }
  }),
]);

function buttonsOf(call: FakeTelegramCall) {
  const markup = sentMarkupSchema.safeParse(call.params.reply_markup);
  if (!markup.success) return [];
  return markup.data.inline_keyboard
    .flat()
    .flatMap(({ text, callback_data: data }) =>
      data ? [{ label: text, data }] : []
    );
}

/**
 * What a run's proof albums were (the cards round, CD3; F09's live check): how many, how many
 * pictures each, the caption, and where each picture was saved.
 */
function albumLines(
  albums: readonly FakeTelegramCall[],
  save: (call: FakeTelegramCall, number: number) => readonly string[]
) {
  const read = albums.map((call, number) => {
    const media = z
      .array(z.looseObject({ caption: z.string().optional() }))
      .safeParse(JSON.parse(z.string().catch("[]").parse(call.params.media)));
    return {
      size: media.success ? media.data.length : 0,
      caption:
        (media.success
          ? media.data.find(({ caption }) => caption !== undefined)?.caption
          : undefined) ?? "",
      saved: save(call, number),
    };
  });
  return [
    "Proof album (CD3, F09):",
    `- albums: ${read.length > 0 ? read.map(({ size }) => `${String(size)} pictures`).join(", ") : "NONE"}`,
    ...read.map(
      ({ caption, saved }) =>
        `- "${caption.replaceAll("\n", " / ")}": ${saved.join(", ") || "no file"}`
    ),
    "",
  ];
}

/** The next Friday at least four weeks away, as the flight search asks for it. */
function aFridayAhead(now: Date) {
  const day = new Date(now.getTime() + 28 * 86_400_000);
  const ahead = (5 - day.getUTCDay() + 7) % 7;
  return new Date(day.getTime() + ahead * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

const flightDay = aFridayAhead(new Date());

/** The audit's December day, or the same day of the next month that has one ahead. */
function auditDay(day: number) {
  const now = new Date();
  const year =
    now.getUTCMonth() === 11 && now.getUTCDate() >= day
      ? now.getUTCFullYear() + 1
      : now.getUTCFullYear();
  return `${String(year)}-12-${String(day).padStart(2, "0")}`;
}

/** What each run asks, word for word. */
const scenarios = {
  flight: `Find me flights from Delhi to Sydney on ${flightDay}, one adult, economy. Show me the options, then take the cheapest sensible one as far as you can on the airline's or travel site's own booking pages, right up to the step before payment, and show me that page. Don't pay. If it wants passenger details, use placeholder ones.`,
  store: `On mokobara.com, take their Cabin Pro suitcase, any colour, all the way to the last step before payment as a guest, and show me that page with the total. Don't pay. Use placeholder contact and address details if it asks.`,
  // An ask about a cot, which on v0.6.0 came back as words and two budget stops.
  // It has to come back as a product card, a store's photo and a short text (decisions SC1-SC8).
  cot: "I want a baby cot for a newborn, under ₹12,000, delivered in Bangalore",
  // Browsing a person can see (decision VS1): a picture at each milestone, by itself, with our
  // caption, from the search results to the product's page. Nothing goes in the cart.
  browse: `Use the browser on mokobara.com: search their site for the Cabin Pro suitcase, open its product page, and show me what you see there. Don't add anything to the cart.`,
  // Asks on v0.7.0 (wave 5, A), with no word of a browser or a card: the cot came
  // back as one product and "yup" to its offer was told "I can't take it to checkout here"; the
  // flight ran as research and came back as text. Each is followed by "yup" (decision CC1).
  cot2: "I want a baby cot for a newborn, no cost limit, solid, auto swing, delivered in Gurgaon",
  flight2:
    "Find a Delhi to Sydney flight on a Friday in the next 6 weeks, at most one stop, under ₹70,000",
  // The six asks of the live audit of 2026-11-09 (rows 24 to 31), each to end in a card, or in
  // "<site> wouldn't let my browser in" with its link and a picture of what it saw (GAP-05, 6D).
  shop6:
    "I need noise-cancelling headphones under ₹25,000, mainly for flights. delivered in Bangalore",
  flight6: `Find me a flight from Bangalore to Singapore on ${auditDay(12)}, one adult, economy, under ₹20,000`,
  hotel6: `Find me a hotel near Marina Bay in Singapore for ${auditDay(12)} to ${auditDay(14)}, under SGD 250 a night`,
  hotelgoa6: `find me a hotel in Goa near Baga for ${auditDay(20)} to ${auditDay(22)} under ₹6,000 a night`,
  table6:
    "book a table for 2 at a good Italian place in Indiranagar this Saturday at 8pm",
  shows6: "open bookmyshow and show me what's playing in Bangalore tonight",
  // The cot ask with its PIN, so the answer ends on its offer rather than asking for one, and its
  // "yup" reaches the cart and the checkout with no question (RR4).
  cot3: "I want an auto-swing baby cot for a newborn, under ₹12,000, delivered to PIN 560001 in Bengaluru",
  // An Australian ask runs from wherever the browser leaves (GAP-68): the card's money must be
  // the market's own (RR8), and the way out its own once N22's exit exists.
  au: `Find me flights from Sydney to Melbourne on ${aFridayAhead(new Date())}, one adult, economy`,
  // The browser's own screen in a founder's direct chat on a real site (6C; SW3, SW4): one picture,
  // changed in place as the page changes, with [Stop] and [Open page], settled at the end. Watch
  // live and Take over need an address a phone can open, which a run here has not (LK6), so the
  // lane says the watch link waits on the host; `e2e-live` watches and takes over behind https.
  watch: `Use the browser on mokobara.com: search their site for the Cabin Pro suitcase, open its product page, and show me what you see there. Don't add anything to the cart.`,
  // An ask on v0.33.30 from an Australian number: its PDF was held
  // whole for one statement naming a source it had not read, and the answer still opened "Here's a
  // short PDF" (RSA100, RSA101). The PDF must arrive, and the words must say what was left out.
  remit:
    "Research the three cheapest ways to send A$800 from Australia to India today, with fees and rates, and send it to me as a short PDF.",
  // Asks on v0.33.30 (RSA107, RSA108): the cold email never
  // arrived (a fact about the hotel went under its label), one hotel of five came back with no
  // word that it was one of five, and the CFO's objections and three headlines never arrived. The
  // email and the three headlines must arrive, and a count short of the ask said first.
  hotels:
    "Find 5 boutique hotels in Jaipur with under 50 rooms that don't take bookings on their own website. For each: name, website, a contact email or phone taken from their own site, and one line on what their site is missing. Give it to me as a spreadsheet, and draft a 4-line cold email to the first one pitching a booking widget. Don't send anything.",
  // A public landing page (example.com here; point it at a page of your own). The live bot ran
  // this ask as a background research job; on the private copy the coordinator once read the page
  // itself and answered in chat, which never reaches the written-work path. Its last line asks for
  // the job the live bot started, in a person's words, so the journey follows that path (RSA116).
  cfo: "Read https://example.com the way a skeptical CFO at a 200-person company would. Give me the 3 objections they'd raise, then rewrite the headline and the line under it three ways, each under 12 words.\n\nTake your time on this one and send it when it's done.",
  // A news story named with its link, then "the picture from it" (PPR1), which once became a code
  // job on a machine with no network and came back as "The retry failed at DNS resolution". Its
  // second ask is in `nextAsks`; with `--runner` the code machine is the local runner's, as the host's is.
  pagepic:
    "What's the latest news about India's cricket team today? Give me one recent article with its link.",
  // The same second ask after a product page (a store's own photo) and after a pasted page that
  // has no picture of its own (PPR1's variants): the photo arrives, or one plain line says so.
  prodpic:
    "Find me the Quechua NH100 10 litre backpack on Decathlon India and give me the link to its page.",
  nopic: "What does https://example.com say? One line, with its link.",
  // Two more ways in (PPR1): the article's link pasted by the person with the ask in one message,
  // and the article named by a background job's answer first.
  pastepic:
    "send me the photo from this article https://en.wikipedia.org/wiki/Test_cricket",
  jobpic:
    "Research what's been reported about India's cricket team this week across a few news sites, and give me the best article's link.",
  // An ask on v0.33.33 (PIC1), misspelling and all, with no link: it came back as "I couldn't
  // retrieve the photo" beside an article's link.
  // A picture of someone or something has to arrive as a photo with its title and site.
  picof: "get me an image of virath kohli latest",
  // Its neighbours (PIC1), none about that person or that site: a public figure in another field, a
  // landmark asked in Hinglish, an animal, and a product with no shop named.
  picfig: "send me a picture of Satya Nadella",
  picplace: "Taj Mahal ki ek photo bhejo",
  picanimal: "show me a photo of a red panda",
  picproduct: "what does the Sony WH-1000XM5 look like? send a pic",
  // Held out (PIC1): never run while fixing, only after.
  pich1: "can u send me a pic of Shreya Ghoshal",
  pich2: "send me a photo of the Sydney Opera House",
  pich3: "snow leopard ki photo dikhao",
  pich4: "show me an image of the Royal Enfield Himalayan 450",
  // Four asked by inference (PIC1): the picture ask names nothing itself, and what it means is
  // whatever the conversation was just about. Each first message reads or answers; the second,
  // in `nextAsks`, asks to see it.
  picdish: "what is a Hyderabadi biryani? two lines",
  picbuild: "who designed the Lotus Temple in Delhi?",
  piclist:
    "name three good mechanical keyboards under 10,000 rupees, just the names",
  picbird:
    "I keep seeing a bird with a long curved bill and a fan-shaped crest in my garden in Pune. what is it?",
  // Held out (PIC1), as the four above, asked once after.
  pichinf: "what's the national flower of Japan?",
  pichinf2: "what is a Rubik's cube? one line",
} as const;
/** The asks that are themselves for a picture of someone or something, in their first message (PIC1). */
const pictureAsks: ReadonlySet<string> = new Set([
  "picof",
  "picfig",
  "picplace",
  "picanimal",
  "picproduct",
  "pich1",
  "pich2",
  "pich3",
  "pich4",
]);
type ScenarioKey = keyof typeof scenarios;

/**
 * A second message sent once the first answer has settled, whatever it ended on (PPR1): the ask
 * that refers back to what we said, as a person's next message does.
 */
const nextAsks: Partial<Record<ScenarioKey, string>> = {
  pagepic: "can you send me the picture from that article",
  prodpic: "send me the photo from that page",
  nopic: "send me the picture from that page",
  jobpic: "send me the photo from that article",
  // The picture asked by inference (PIC1).
  picdish: "show me how this looks",
  picbuild: "what does it look like?",
  piclist: "can I see the second one?",
  picbird: "pic?",
  pichinf: "how does it look",
  pichinf2: "can I see one?",
};

type ScenarioMarketId = "us" | "in" | "au";

/**
 * Where each ask comes from. The cot is asked from an Indian number, on India's own spend config
 * at `internal` (SC7), with nothing in this harness raising it.
 */
const scenarioMarket: Readonly<Record<ScenarioKey, ScenarioMarketId>> = {
  flight: "us",
  store: "us",
  cot: "in",
  browse: "us",
  cot2: "in",
  flight2: "in",
  shop6: "in",
  flight6: "in",
  hotel6: "in",
  hotelgoa6: "in",
  table6: "in",
  shows6: "in",
  cot3: "in",
  au: "au",
  watch: "us",
  remit: "au",
  hotels: "in",
  cfo: "in",
  // India, as the other picture asks (PPR1, PIC1).
  pagepic: "in",
  prodpic: "in",
  nopic: "in",
  pastepic: "in",
  jobpic: "in",
  // India (PIC1).
  picof: "in",
  picfig: "in",
  picplace: "in",
  picanimal: "in",
  picproduct: "in",
  pich1: "in",
  pich2: "in",
  pich3: "in",
  pich4: "in",
  picdish: "in",
  picbuild: "in",
  piclist: "in",
  picbird: "in",
  pichinf: "in",
  pichinf2: "in",
};

/** The lanes whose report reads real-site reach and truthful stages (6D, GAP-05, GAP-68). */
const reachLanes: ReadonlySet<string> = new Set([
  // The store's run 1 lost its question to the wait's end, and nothing counted it (H-4, C9).
  "store",
  "cot3",
  "shop6",
  "flight6",
  "hotel6",
  "hotelgoa6",
  "table6",
  "shows6",
  "au",
]);

/**
 * What a reach lane came to (GAP-05, decisions RR1 to RR8): a card, or a site's refusal said with
 * its link and a picture of what it showed; never "Stopped at the options" beside a refusal; how
 * many questions a press asked, and which a harness left unanswered; and for Australia, whose
 * money the card is in.
 */
function reachChecks(input: {
  readonly key: string;
  readonly asked: number;
  readonly timeline: readonly { readonly at: number; readonly what: string }[];
  readonly bubbles: readonly { readonly at: number; readonly text: string }[];
}) {
  const { timeline, bubbles } = input;
  const cards = timeline.filter(({ what }) => what.startsWith("card:"));
  const refused = bubbles.filter(({ text }) =>
    /wouldn't let my browser in/u.test(text)
  );
  const shown = timeline.filter(({ what }) =>
    /showed my browser instead of the page/u.test(what)
  );
  const options = bubbles.filter(({ text }) =>
    /Stopped at the options on/u.test(text)
  );
  // Every question about a press by its opening, so a cart add's ending is one too (CO-5, H-4).
  const presses = pressQuestions(bubbles);
  const left = unansweredPresses(presses, answeredAt);
  const stops = stopLines(bubbles);
  const money = cards.map(({ what }) =>
    /A\$|AUD/u.test(what) ? "AUD" : /₹|INR|Rs/u.test(what) ? "INR" : "other"
  );
  return [
    "Real-site reach and truthful stages (6D):",
    `- card: ${cards.length > 0 ? `yes, at +${(((cards[0]?.at ?? 0) - input.asked) / 1000).toFixed(1)} s` : "NO"}`,
    `- refusal said with its link: ${refused.length > 0 ? refused.map(({ text }) => text.replaceAll("\n", " / ")).join(" | ") : "none"}`,
    `- picture of what a site showed instead: ${String(shown.length)}`,
    `- "Stopped at the options" said: ${options.length > 0 ? `YES (${String(options.length)})` : "no"}${options.length > 0 && refused.length > 0 ? " BESIDE A REFUSAL" : ""}`,
    `- questions about a press: ${String(presses.length)}${presses.length > 0 ? ` (${presses.map(({ text }) => /Okay to (?:press|tick) "([^"]+)"/u.exec(text)?.[1] ?? "?").join(", ")})` : ""}`,
    `- left unanswered: ${String(left.length)} (${String(left.filter(({ commits }) => commits).length)} commit, as a harness never says yes to; ${String(left.filter(({ commits }) => !commits).length)} nobody tapped before the wait ended)`,
    `- the last message (CO-4): pressed ${stops.pressed.join(", ") || "none"}; not pressed ${stops.notPressed.join(", ") || "none"}; the browser kept away by the site's limit ${String(stops.pacedBySite)}, by our own pacing ${String(stops.pacedByUs)}`,
    ...(input.key === "au"
      ? [
          `- the card's money (AUD wanted, RR8): ${money.join(", ") || "no card"}`,
        ]
      : []),
    `- outcome: ${cards.length > 0 ? "a card" : refused.length > 0 && shown.length > 0 ? "a refusal with its link and a picture" : refused.length > 0 ? "a refusal with its link, NO picture" : "NEITHER"}`,
    "",
  ];
}

/** An inline keyboard's button words, every kind, from JSON or a multipart form's text. */
function keyboardWords(markup: JsonValue | undefined) {
  const read = sentMarkupSchema.safeParse(markup);
  return read.success
    ? read.data.inline_keyboard.flat().map(({ text }) => text)
    : [];
}

/**
 * The watch lane (6C, decisions SW3 and SW4): the job's screen is one picture sent once and then
 * changed in place, never a stream of new ones; it carries [Stop] while the job runs and the
 * page's own [Open page]; and it settles with no [Stop] left. Watch live and Take over need the
 * public address, so with none here they must be absent, and the lane says the watch link waits
 * on the host.
 */
function watchChecks(input: {
  readonly asked: number;
  readonly calls: readonly FakeTelegramCall[];
  readonly messages: readonly {
    readonly messageId: number;
    readonly method: string;
    readonly caption?: string | undefined;
    readonly replyMarkup?: JsonValue | undefined;
    readonly edits: number;
  }[];
}) {
  const sends = input.calls.filter(
    (call) =>
      call.method === "sendPhoto" &&
      !call.refused &&
      call.at > input.asked &&
      keyboardWords(call.params.reply_markup).includes("Stop")
  );
  const edits = input.calls.filter(
    (call) => call.method === "editMessageMedia" && !call.refused
  );
  const edited = new Set(edits.map((call) => Number(call.params.message_id)));
  const screen = input.messages.find(
    (message) => message.method === "sendPhoto" && edited.has(message.messageId)
  );
  const screenEdits = edits.filter(
    (call) => Number(call.params.message_id) === screen?.messageId
  );
  const everyKeyboard = [
    ...sends.map((call) => keyboardWords(call.params.reply_markup)),
    ...screenEdits.map((call) => keyboardWords(call.params.reply_markup)),
  ];
  const offeredWatch = everyKeyboard.some((words) =>
    words.some((word) => /^(?:Watch live|Take over)$/u.test(word))
  );
  const offeredOpen = everyKeyboard.some((words) =>
    words.some((word) => /^Open (?:page|the store)$/u.test(word))
  );
  const settledButtons = keyboardWords(screen?.replyMarkup);
  return [
    "The screen in the chat (6C, SW3 and SW4):",
    `- pictures sent with [Stop] (one wanted): ${String(sends.length)}${sends[0] ? `, the first at +${((sends[0].at - input.asked) / 1000).toFixed(1)} s` : ""}`,
    `- changed in place: ${screen ? `${String(screen.edits)} time(s)` : "NEVER"}${screenEdits[0] ? `, the first at +${((screenEdits[0].at - input.asked) / 1000).toFixed(1)} s` : ""}`,
    `- [Open page] or [Open the store] on it: ${offeredOpen ? "yes" : "NO"}`,
    `- settled with no [Stop] left: ${screen && !settledButtons.includes("Stop") ? "yes" : "NO"} (${screen?.caption?.replaceAll("\n", " / ") ?? "no caption"})`,
    `- nothing claimed in its caption: ${screen?.caption !== undefined && !/\b(?:booked|ordered|paid for|placed)\b/iu.test(screen.caption) ? "yes" : "NO"}`,
    `- Watch live and Take over: ${offeredWatch ? "OFFERED with no address a phone can open, which LK6 says never" : "not offered, as a run here has no public address: the watch link itself waits on the host, and e2e-live watches and takes over behind https"}`,
    "",
  ];
}

/**
 * What was sent next, once the answer had come: a bare yes to the offer it ended on. Its
 * browser job is followed for `followUpMs` and no longer, since what is checked is that the yes
 * started it, said so and began to show its pages; the step before payment is wave 5 B's run.
 */
const followUps: Partial<Record<ScenarioKey, string>> = {
  cot2: "yup",
  flight2: "yup",
  // The audit's own "yes" to the headphones offer: the cart and the checkout with no question
  // (RR4), and the step that pays never answered by a harness.
  shop6: "yes",
  cot3: "yup",
};
const followUpMs = Number(option("follow-up-ms") ?? 6 * 60_000);
/** `--out <dir>`: where the run is kept, its report, pictures and step trail together (F03). */
const runFolder = option("out");

const budget = startLiveBudget({
  label: "test:e2e-real-sites",
  // A browser job of about 30 steps on the worker's route, a coordinator turn and a judge each:
  // measured at $0.17 to $0.27 a lane with its "yup" on 2026-11-09 (4 lanes, $0.86), and on
  // 2026-11-16 at $1.75 for 10 scenarios over six lanes, the dearest two (flight and cot3) at
  // $0.53 and $0.46, so $0.25 a scenario (BOD3). The budget still stops every call at its limit.
  estimateUsd: 0.25 * (only?.length ?? Object.keys(scenarios).length),
});

/** "+12.3 s": when something reached the phone, from when it was asked. */
const seconds = (at: number, from: number) =>
  `+${((at - from) / 1000).toFixed(1)} s`;

/**
 * What an ask and its "yup" came to (wave 5, A; decisions CC1 to CC6): the kind the job
 * ran as, the card and the words after it, and whether the yes started a browser job in code, said
 * so, and began to show its pages, with no approval asked to open it.
 */
function continuousChecks(input: {
  readonly yesAt: number;
  readonly asked: number;
  readonly followUp: string;
  readonly timeline: readonly { readonly at: number; readonly what: string }[];
  readonly bubbles: readonly { readonly at: number; readonly text: string }[];
  readonly approvals: number;
  readonly jobsAfter: string;
  readonly jobsBefore: string;
}) {
  const { yesAt, asked, timeline, bubbles } = input;
  const before = timeline.filter(({ at }) => at < yesAt);
  const after = timeline.filter(({ at }) => at >= yesAt);
  const cards = before.filter(({ what }) => what.startsWith("card:"));
  const lastPicture = Math.max(
    0,
    ...before
      .filter(({ what }) => !what.startsWith("text:"))
      .map(({ at }) => at)
  );
  const words = bubbles.filter(({ at }) => at >= lastPicture && at < yesAt);
  const firstAfter = bubbles.find(({ at }) => at >= yesAt);
  // A yes to take it to the step before payment gets as far as the cart, or says in fixed words
  // where it stopped and what it needs: never only the pick's price (shop6, XD12).
  const afterYes = bubbles
    .filter(({ at }) => at >= yesAt)
    .map(({ text }) => text)
    .join("\n");
  const reachedOrSaid =
    /Got it into the cart|Stopped at the details form|Reached the review page|before the cart, so nothing is in it|wants a delivery PIN/u.test(
      afterYes
    );
  return [
    "Continuous chat and routing (CC1 to CC6):",
    `- after the yes it reached the cart, or said where it stopped and why: ${reachedOrSaid ? "yes" : "NO"}`,
    `- the ask ran as: ${input.jobsBefore.split("\n").filter(Boolean).join(", ") || "no job"}`,
    `- card: ${cards.length > 0 ? `yes, at ${seconds(cards[0]?.at ?? 0, asked)}` : "NO"}`,
    `- text bubbles after the pictures (2 at most wanted): ${String(words.length)}`,
    `- the offer: ${words.at(-1)?.text.replaceAll("\n", " / ") ?? "none"}`,
    `- "That doesn't cover everything you asked." said: ${bubbles.some(({ text }) => /doesn't cover everything/iu.test(text)) ? "YES" : "no"}`,
    `- approvals asked to open a browser: ${String(input.approvals)}`,
    `- then "${input.followUp}"; first word back: ${firstAfter ? `${seconds(firstAfter.at, yesAt)} ${firstAfter.text.replaceAll("\n", " / ")}` : "NONE"}`,
    `- jobs the yes started: ${input.jobsAfter.split("\n").filter(Boolean).join("; ") || "NONE"}`,
    `- pictures after the yes: ${String(after.filter(({ what }) => !what.startsWith("text:")).length)}`,
    "",
    "Timeline:",
    ...timeline.map(
      ({ at, what }) =>
        `- ${seconds(at, asked)} ${what.replaceAll("\n", " / ")}`
    ),
    "",
  ];
}

/** Words of our own plumbing that a person must never read (PPR1): a tool's, a machine's, a fetch's. */
const plumbingWords =
  /\b(?:DNS|markup|retr(?:y|ied|ies)|sandbox|exit code|curl|wget|bash|tool(?:s|ing)?|evidence|resolution failed|network access)\b/iu;

/**
 * What the person's next ask came to (PPR1): the route and kind it ran as, each tool every agent
 * called after it, the pictures that reached the chat with their captions, and whether any line
 * they read spoke of our plumbing.
 */
function pagePictureChecks(input: {
  readonly nextAsk: string;
  readonly nextAt: number;
  readonly timeline: readonly { readonly at: number; readonly what: string }[];
  readonly jobsAfter: string;
  readonly calls: readonly {
    readonly at: number;
    readonly agent: string;
    readonly name: string;
    readonly args: string;
    readonly result?: string | undefined;
  }[];
}) {
  const after = input.timeline.filter(({ at }) => at >= input.nextAt);
  const pictures = after.filter(({ what }) => !what.startsWith("text:"));
  const texts = after.filter(({ what }) => what.startsWith("text:"));
  const plumbing = after.filter(({ what }) => plumbingWords.test(what));
  return [
    "The picture from a page (PPR1):",
    `- then "${input.nextAsk}"`,
    `- jobs it started: ${input.jobsAfter.split("\n").filter(Boolean).join("; ") || "none (answered on the turn)"}`,
    `- pictures that reached the chat: ${String(pictures.length)}${pictures.length > 0 ? ` (${pictures.map(({ what }) => what.replaceAll("\n", " / ")).join(" | ")})` : ""}`,
    `- words that reached the chat: ${String(texts.length)}`,
    `- a line about our plumbing: ${plumbing.length > 0 ? `YES (${plumbing.map(({ what }) => what.replaceAll("\n", " / ")).join(" | ")})` : "no"}`,
    "- tools called after it, by agent:",
    ...input.calls.map(
      ({ at, agent, name, args, result }) =>
        `  - ${seconds(at, input.nextAt)} ${agent} ${name}(${args.slice(0, 160)})${result === undefined ? "" : ` -> ${result.slice(0, 200)}`}`
    ),
    "",
    "Timeline after it:",
    ...after.map(
      ({ at, what }) =>
        `- ${seconds(at, input.nextAt)} ${what.replaceAll("\n", " / ")}`
    ),
    "",
  ];
}

async function main() {
  const openaiKey = keyOf("OPENAI_API_KEY");
  const typesafeKey = keyOf("TYPESAFE_API_KEY");
  const braveKey = keyOf("BRAVE_SEARCH_API_KEY");
  if (!openaiKey || !typesafeKey) {
    throw new Error(
      "This run uses the real OpenAI and Jev: OPENAI_API_KEY and TYPESAFE_API_KEY must be set."
    );
  }
  const chromiumPath = findChromium(caller);
  if (chromiumPath === undefined) {
    throw new Error("This run needs a Chromium: set CHROMIUM_PATH.");
  }
  const scratch = mkdtempSync(join(tmpdir(), "e2e-real-sites-"));
  const pictures = join(scratch, "pictures");
  mkdirSync(pictures);
  // The step trail's snapshots, taken while each job runs, since delivery deletes its evidence (F03).
  const trailFolder = join(scratch, "trail");
  mkdirSync(trailFolder);
  // The model's tool calls as they cross the front, with typed values and page words left out.
  const modelTrail = startModelTrail();
  console.log(`logs and pictures in ${scratch}`);
  const tree = option("tree") ?? prepareTree(scratch);
  const base: NodeJS.ProcessEnv = {
    PATH: caller.PATH,
    HOME: caller.HOME,
    TMPDIR: caller.TMPDIR,
    LC_ALL: "C",
    NODE_ENV: "development",
    EVE_TELEMETRY_DISABLED: "1",
    // Every run keeps its local state apart, so nothing here touches another's.
    LOCAL_STATE_DIR: join(scratch, "state"),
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
  /** Which hosts the server reached, and when, never a body. */
  const wire: string[] = [];
  /** Each store's 429 or refusal, and when: the fine print must never trip one again (SH2). */
  const refusals: {
    readonly at: number;
    readonly status: number;
    readonly host: string;
  }[] = [];
  // With --keep-held, each window the hosted guard answers not safe, as it passes the front (CO-8a).
  const held = keepHeld
    ? heldWindows(heldWindowsDir(join(scratch, "state")))
    : undefined;

  // The server's way out: the model vendors under the budget, the fake Telegram, the real search
  // vendor under the budget, and any other host as it is, over https. The browser does not come
  // here: its service has its own egress, straight to the sites.
  const front = createServer((request, response) => {
    void (async () => {
      const url = request.url ?? "/";
      const slash = url.indexOf("/", 1);
      const host = url.slice(1, slash);
      const path = url.slice(slash);
      const body = await bodyOf(request);
      wire.push(
        `${new Date().toISOString()} ${request.method ?? ""} ${host}${path.split("?")[0] ?? ""}`
      );
      const init = {
        method: request.method ?? "GET",
        headers: headersOf(request),
        body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
      };
      if (host === "api.telegram.org") {
        await pipeThrough(
          await telegram.fetch(`https://${host}${path}`, init),
          response
        );
        return;
      }
      if (host === "api.openai.com") {
        const sent = body.toString("utf8");
        // The hosted guard's own questions pass here too (LHG6): kept off the step trail, which is
        // the turn's models', and read only for --keep-held.
        const guardsOwn = guardQuestionIn(sent) !== undefined;
        if (!guardsOwn) modelTrail.noteRequest(sent, Date.now());
        await pipeThrough(
          await real(`https://${host}${path}`, init),
          response,
          (answer) => {
            if (guardsOwn) held?.note(path, sent, answer);
            else modelTrail.noteResponse(sent, answer, Date.now());
          }
        );
        return;
      }
      if (host === "api.typesafe.ai") {
        await pipeThrough(await real(`https://${host}${path}`, init), response);
        return;
      }
      if (host === "api.search.brave.com") {
        if (budget.reached()) {
          response.writeHead(429);
          response.end();
          return;
        }
        budget.noteUsd(0.01);
      }
      const answer = await fetch(`https://${host}${path}`, init);
      if ([401, 403, 429, 451].includes(answer.status)) {
        refusals.push({ at: Date.now(), status: answer.status, host });
        wire.push(
          `${new Date().toISOString()} answered ${String(answer.status)} ${host}`
        );
      }
      await pipeThrough(answer, response);
    })().catch(() => {
      response.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    front.listen(frontPort, "127.0.0.1", resolve);
  });

  const telegramIds = [
    9_700, 9_701, 9_702, 9_703, 9_704, 9_705, 9_706, 9_707, 9_708, 9_709,
  ];
  const databaseEnv = {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    WORKFLOW_POSTGRES_URL: databaseUrl,
  };
  const serverEnv: NodeJS.ProcessEnv = {
    ...databaseEnv,
    // Every model call goes to the real vendor through the front, so the guard, memory search and
    // the page reader are the hosted ones as shipped, under the budget; no operator lines (LHG3).
    ...(await ownGuardEnv(caller, { vendor: "real" })),
    OPENAI_API_KEY: openaiKey,
    TYPESAFE_API_KEY: typesafeKey,
    BRAVE_SEARCH_API_KEY: braveKey,
    TELEGRAM_BOT_TOKEN: telegramToken,
    TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
    INTERNAL_SUBJECTS: telegramIds
      .map((id) => `telegram:${String(id)}`)
      .join(","),
    CONTROL_PLANE_OVERRIDES: JSON.stringify({
      ...laneAttestations(),
      // `internal`: the only status at which real sites open (RV1).
      "markets.us.status": "internal",
      "markets.us.overrides.blob": ["local-fs"],
      "markets.us.overrides.browser": ["browser-pod"],
      // Fixed stand-ins in a details form, as a bot at `internal` will run once WQ3 is confirmed.
      "markets.us.features.bookingStandIns": true,
      "markets.us.spend": {
        ceilingMicros: 20_000_000,
        window: "day",
        degradeAt: 0.99,
        degradeRoutes: {},
        unknownCallMicros: 5000,
      },
      // India for the cot, as a bot at `internal` runs it: its spend as the file says.
      "markets.in.status": "internal",
      "markets.in.overrides.blob": ["local-fs"],
      "markets.in.overrides.browser": ["browser-pod"],
      // Australia for the Australian asks (GAP-68), the same way.
      "markets.au.status": "internal",
      "markets.au.overrides.blob": ["local-fs"],
      "markets.au.overrides.browser": ["browser-pod"],
      // A harness never commits on a real site: N4 is the founders' alone, on their phones (RR3).
      ...commitsOffOverlay(),
      // The guard's queue, only where the run names it (BOD10).
      ...queueOverlay,
    }),
    BROWSER_POD_URL: `http://127.0.0.1:${String(browserPort)}`,
    BROWSER_POD_SECRET: podSecret,
    BLOB_LOCAL_DIR: blobDir,
    EGRESS_TRACE_PROXY: `http://127.0.0.1:${String(frontPort)}`,
    HOST: "127.0.0.1",
    PORT: String(serverPort),
    SUBJECT_HASH_KEY: "e2e-real-sites-subject-key",
    MESSAGING_SWEEP_SECRET: "e2e-real-sites-sweep-secret",
    BETTER_AUTH_URL: baseUrl,
    WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
    WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "16",
    WORKFLOW_POSTGRES_MAX_POOL_SIZE: "18",
  };
  // The browser service as compose runs it, with no trace proxy: real names, real addresses.
  const browserEnv: NodeJS.ProcessEnv = {
    ...base,
    CHROMIUM_PATH: chromiumPath,
    BROWSER_POD_SECRET: podSecret,
    BROWSER_SERVICE_HOST: "127.0.0.1",
    BROWSER_SERVICE_PORT: String(browserPort),
  };
  // `--browser-memory-mb` sets the service's cap per browser (2048 MB by default, BR9), to tell a
  // heavy store page that the supervisor ended from one that failed by itself.
  const memoryCap = option("browser-memory-mb");
  if (memoryCap !== undefined) browserEnv.BROWSER_MEMORY_CAP_MB = memoryCap;

  const children: ChildProcess[] = [];
  let runner: LocalRunner | undefined;
  const serverLog: string[] = [];
  const results: string[] = [];
  try {
    run(
      join(tree, "node_modules/.bin/drizzle-kit"),
      ["migrate", "--config", "db/drizzle.config.ts"],
      databaseEnv,
      tree
    );
    run(join(tree, "node_modules/.bin/bootstrap"), [], databaseEnv, tree);
    if (!existsSync(join(tree, ".output/server/index.mjs"))) {
      console.log("building the server in a copy of this tree");
      // With the build heap, as every tree build has it: without it the build ran out of memory.
      run(
        join(tree, "node_modules/.bin/eve"),
        ["build"],
        { ...databaseEnv, ...buildHeap },
        tree
      );
    }
    const browser = spawn(
      join(tree, "node_modules/.bin/tsx"),
      ["scripts/browser-service.ts"],
      { cwd: tree, env: browserEnv, stdio: ["ignore", "pipe", "pipe"] }
    );
    children.push(browser);
    if (withRunner) {
      const engineHost = localEngineHost(undefined, caller);
      if (engineHost === undefined) {
        throw new Error(
          "--runner needs the local runner: podman machine start ultra-runner. Nothing ran."
        );
      }
      runner = await startLocalRunner({
        tree,
        engineHost,
        runnerPort,
        environment: base,
        log: (chunk) => {
          serverLog.push(chunk);
        },
      });
      Object.assign(serverEnv, runner.serverEnv);
    }
    const started = spawn(process.execPath, [".output/server/index.mjs"], {
      cwd: tree,
      env: serverEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(started);
    for (const child of children) {
      for (const stream of [child.stdout, child.stderr]) {
        stream?.on("data", (chunk: Buffer) => {
          serverLog.push(chunk.toString("utf8"));
        });
      }
    }
    const upBy = Date.now() + 120_000;
    /* oxlint-disable eslint/no-await-in-loop -- A readiness probe finishes before the next. */
    for (;;) {
      if (started.exitCode !== null || Date.now() > upBy) {
        throw new Error(
          `The server is not up: ${serverLog.join("").slice(-2000)}`
        );
      }
      const healthy = await fetch(`${baseUrl}/eve/v1/health`).then(
        (response) => response.ok,
        () => false
      );
      if (healthy) break;
      await sleep(300);
    }
    /* oxlint-enable eslint/no-await-in-loop */

    const postgresBin = findPostgresBin(base);
    if (!postgresBin) throw new Error("This run needs Homebrew Postgres.");
    const sql = (query: string) =>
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
      ).trim();
    const deliver = async (update: JsonObject) => {
      const response = await fetch(`${baseUrl}/webhooks/telegram`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": telegramSecret,
        },
        body: JSON.stringify(update),
      });
      await response.body?.cancel();
      if (response.status !== 202) {
        throw new Error(`The route answered ${String(response.status)}.`);
      }
    };
    const said = (id: number) =>
      telegram
        .callsTo("sendMessage")
        .filter((call) => call.params.chat_id === String(id) && !call.refused)
        .map((call) => ({
          at: call.at,
          text: z.string().safeParse(call.params.text).data ?? "",
          call,
        }));
    const photos = (id: number) =>
      telegram.calls.filter(
        (call) =>
          (call.method === "sendPhoto" || call.method === "sendDocument") &&
          call.params.chat_id === String(id) &&
          !call.refused
      );
    const conversationOf = (id: number) =>
      sql(
        `select id from conversations where provider_conversation_id = '${String(id)}'`
      );
    // A job asking a question is still at work, unless the harness has left one (H-4, C9).
    const busy = (id: number, leftOne: boolean) => {
      const conversation = conversationOf(id);
      const statuses = busyStatuses({ leftOne })
        .map((status) => `'${status}'`)
        .join(", ");
      return (
        conversation !== "" &&
        Number(
          sql(
            `select count(*) from background_tasks where conversation_id = '${conversation}' and (status in (${statuses}) or (parent_id is null and status = 'done' and delivered_at is null and finished_at > now() - interval '2 minutes'))`
          ) || "0"
        ) > 0
      );
    };
    const edits = (id: number) =>
      editsTo(
        telegram.calls.map((call) => ({
          method: call.method,
          chat: z.coerce.string().safeParse(call.params.chat_id).data,
          refused: call.refused === true,
        })),
        String(id)
      );
    let nextMessage = 30_000;
    const person = async (id: number, market: ScenarioMarketId) => {
      const phone =
        market === "in"
          ? `+9198450${String(10_000 + id - 9_700)}`
          : market === "au"
            ? `+6141255${String(1000 + id - 9_700)}`
            : `+1202555${String(5000 + id - 9_700)}`;
      // Whichever way the door asks for consent (FI4, PO1): the shared helper taps only what it offers.
      await admitOnTelegram({
        fake: telegram,
        deliver,
        fromId: id,
        phone,
        text: "hi",
        timeoutMs: 60_000,
        welcomeOnly: true,
      });
      await sleep(3000);
      sql(
        `update channel_identities set age_status = 'adult', age_method = 'self_declare', timezone = '${market === "au" ? "Australia/Sydney" : "Asia/Kolkata"}', timezone_source = 'stated' where external_id = '${String(id)}'`
      );
    };
    /**
     * Wait for the job to finish, saying yes to each question it asks (opening a site, sharing
     * stand-ins), as a person testing it would. A press that pays is never asked on a real site.
     */
    const follow = async (
      id: number,
      since: number,
      maxMs: number,
      // A delivered job's evidence is gone by the time the report is written, so it is copied as
      // the job runs, short, for a reader of a miss.
      snapshot: () => void = () => undefined
    ) => {
      const tapped = new Set<string>();
      // How many yeses this follow said: none once the budget is spent, and a few at most (BOD5).
      let taps = 0;
      const mayAnswer = () => {
        if (mayTap({ budgetReached: budget.reached(), taps })) {
          taps += 1;
          return true;
        }
        console.log(
          `  not answered: ${budget.reached() ? "the live budget is spent" : `${String(taps)} yeses already`}`
        );
        return false;
      };
      const deadline = since + maxMs;
      let quietFrom = Date.now();
      let seen = -1;
      // A question it will not answer: waiting on that job would only run the clock out.
      let leftOne = false;
      /* oxlint-disable eslint/no-await-in-loop -- Waiting on the job, one look at a time. */
      while (Date.now() < deadline) {
        await sleep(1000);
        snapshot();
        for (const { at, call, text } of said(id)) {
          if (at <= since) continue;
          // A harness never commits on a real site: a press that pays, orders, books or touches an
          // account is never said yes to, whatever the market allows (RR3, RR6).
          if (commitsForReal(text)) {
            leftOne = true;
            if (!tapped.has(`left:${String(at)}`)) {
              tapped.add(`left:${String(at)}`);
              console.log(`  left unanswered: ${text.split("\n")[0] ?? ""}`);
            }
            continue;
          }
          const yes = buttonsOf(call).find(({ label }) =>
            /^(?:approve|yes|allow|go ahead)/iu.test(label)
          );
          if (yes && !tapped.has(yes.data)) {
            tapped.add(yes.data);
            if (mayAnswer()) {
              await deliver(tapUpdate(yes.data, { fromId: id }));
              answeredAt.add(at);
              console.log(`  tapped "${yes.label}"`);
            } else {
              leftOne = true;
            }
          }
          // Telegram's answer buttons can come as words to send back, as a person would type them,
          // and never for a question about a press that pays, orders, books or touches an account.
          const key = `${String(at)}:${text}`;
          const asking = said(id).findLast(
            (bubble) => bubble.at <= at && /Okay to /u.test(bubble.text)
          );
          if (
            /^approve \/ deny$/iu.test(text.trim()) &&
            !tapped.has(key) &&
            !commitsForReal(asking?.text ?? "")
          ) {
            tapped.add(key);
            if (mayAnswer()) {
              nextMessage += 1;
              await deliver(
                textUpdate("Approve", { fromId: id, messageId: nextMessage })
              );
              if (asking) answeredAt.add(asking.at);
              console.log('  answered "Approve"');
            } else {
              leftOne = true;
            }
          }
        }
        // An edit in place (the screen, a card) is the job moving too (H-4, C9).
        const now = said(id).length + photos(id).length + edits(id);
        if (now !== seen) {
          seen = now;
          quietFrom = Date.now();
          continue;
        }
        // Nothing at all after the ask yet is not quiet: a turn's one reply can take past 20 s, and
        // a follow that left before it reported a run with no words (PIC1). Two minutes at most.
        const arrived =
          said(id).some(({ at }) => at > since) ||
          photos(id).some((call) => call.at > since);
        if (
          Date.now() - quietFrom >= 20_000 &&
          (arrived || Date.now() - since >= 120_000) &&
          !busy(id, leftOne)
        )
          break;
      }
      /* oxlint-enable eslint/no-await-in-loop */
    };

    /**
     * What the browser service's browsers say they are on every request (decision BR1), asked of
     * the service itself after a run, so the report names the user agent that was really sent.
     */
    const serviceUserAgent = async () => {
      try {
        const response = await fetch(
          `http://127.0.0.1:${String(browserPort)}/internal/browser/rpc`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-browser-pod-secret": podSecret,
            },
            body: JSON.stringify({
              method: "capabilities",
              args: [],
              market: "us",
            }),
          }
        );
        const answer = z
          .object({
            ok: z.literal(true),
            value: z.looseObject({ userAgent: z.string().optional() }),
          })
          .safeParse(await response.json());
        return answer.success ? answer.data.value.userAgent : undefined;
      } catch {
        return undefined;
      }
    };

    const keys = (only ?? Object.keys(scenarios))
      .filter((key): key is ScenarioKey => Object.hasOwn(scenarios, key))
      .flatMap((key) => Array.from({ length: times }, () => key));
    /* oxlint-disable eslint/no-await-in-loop -- One scenario at a time, as a person runs them. */
    for (const [index, key] of keys.entries()) {
      const id = telegramIds[index] ?? 9_799 - index;
      // Run n of a scenario named more than once, by --times or in --only itself, so its files and
      // its section stay its own.
      const runsOfKey = keys.filter((each) => each === key).length;
      const runLabel =
        runsOfKey > 1
          ? `${key}-${String(keys.slice(0, index + 1).filter((each) => each === key).length)}`
          : key;
      console.log(`\n${runLabel}: ${scenarios[key]}`);
      await person(id, scenarioMarket[key]);
      if (seedsSavedAddress(key, argv)) {
        // Their made-up contact and address, through the vault's own service, sealed with the
        // keys this server opens them with, as `e2e-documents` seeds its form (KF4).
        const userId = sql(
          `select user_id from channel_identities where external_id = '${String(id)}'`
        );
        run(
          join(tree, "node_modules/.bin/tsx"),
          ["scripts/lib/seed-vault-details.ts", userId],
          databaseEnv,
          tree
        );
        const savedRows = sql(
          `select count(*) from vault_items where kind in ('contact', 'address')`
        );
        console.log(
          `  saved a made-up contact and address (${savedRows} rows)`
        );
      }
      // `--warm`: one earlier ask of theirs that reads the web first, so the session has read
      // something before the scenario's ask, as a person's ongoing chat has (PIC1). Its replies are
      // left out of the run's own lines.
      if (warmAsk !== undefined) {
        nextMessage += 1;
        const warmAt = Date.now();
        console.log(`  first: ${warmAsk}`);
        await deliver(
          textUpdate(warmAsk, { fromId: id, messageId: nextMessage })
        );
        await follow(id, warmAt, 3 * 60_000);
      }
      nextMessage += 1;
      const asked = Date.now();
      await deliver(
        textUpdate(scenarios[key], { fromId: id, messageId: nextMessage })
      );
      // Each job's evidence and state, every second while it runs: a delivered job's rows are
      // deleted and its words blanked, so this is the step trail's only source (F03, BOD1).
      const trail = startTrail();
      const look = () => {
        const conversation = conversationOf(id);
        if (conversation === "") return;
        const now = Date.now();
        trail.noteEvidence(sql(evidenceSnapshotSql(conversation)), now);
        trail.noteTasks(sql(taskSnapshotSql(conversation)), now);
      };
      await follow(id, asked, 20 * 60_000, look);
      // A yes to the offer the answer ended on, as it was sent (decision CC1).
      const followUp = followUps[key];
      let yesAt: number | undefined;
      // Why no yes was said, when the answer did not end on the checkout offer (BOD13).
      let noYes: string | undefined;
      if (followUp !== undefined) {
        const waitUntil = Date.now() + offerWaitMs;
        let decided = checkoutYes({
          bubbles: said(id),
          since: asked,
          anyOffer: yesToAny,
        });
        while (!decided.send && Date.now() < waitUntil) {
          await sleep(1000);
          decided = checkoutYes({
            bubbles: said(id),
            since: asked,
            anyOffer: yesToAny,
          });
        }
        if (!decided.send) {
          noYes = decided.why;
          console.log(`  no "${followUp}": ${decided.why}`);
        }
      }
      if (followUp !== undefined && noYes === undefined) {
        nextMessage += 1;
        yesAt = Date.now();
        console.log(`  then: ${followUp}`);
        await deliver(
          textUpdate(followUp, { fromId: id, messageId: nextMessage })
        );
        // What the browser read on each page after the yes, whole, while it is still kept: a stage
        // read from it can then be checked against the page it came from (XB8). Made-up details only.
        const sentYesAt = yesAt;
        await follow(id, sentYesAt, followUpMs, () => {
          look();
          const conversation = conversationOf(id);
          if (conversation === "") return;
          const rows = sql(
            `select e.kind || ' ' || e.source || ' ' || coalesce(e.url, '-') || chr(10) || left(e.text, 6000) || chr(10) || '----' from task_evidence e join background_tasks t on t.id = e.task_id where t.conversation_id = '${conversation}' and e.created_at > to_timestamp(${String(sentYesAt / 1000)}) and e.kind in ('page', 'stage') order by e.created_at`
          );
          if (rows !== "") {
            writeFileSync(
              join(trailFolder, `${key}-after-yes-pages.txt`),
              modelTrail.redact(rows)
            );
          }
        });
      }
      // The person's next message, once the first answer has settled (PPR1).
      const nextAsk = nextAsks[key];
      let nextAt: number | undefined;
      if (nextAsk !== undefined) {
        nextMessage += 1;
        nextAt = Date.now();
        console.log(`  then: ${nextAsk}`);
        await deliver(
          textUpdate(nextAsk, { fromId: id, messageId: nextMessage })
        );
        await follow(id, nextAt, 10 * 60_000, look);
      }
      // Where the picture was asked: the next message, or the first where it carries the ask itself.
      const pictureFrom =
        nextAt ??
        (key === "pastepic" || pictureAsks.has(key) ? asked : undefined);
      // Once more after the end, so rows deleted at delivery are seen to be gone.
      look();
      const conversation = conversationOf(id);
      const bubbles = said(id).filter(({ at }) => at > asked);
      const sent = photos(id).filter((call) => call.at > asked);
      const saved = sent.flatMap((call, number) =>
        Object.values(call.files).map((file) => {
          const path = join(
            pictures,
            `${runLabel}-${String(number + 1)}-${file.name}`
          );
          writeFileSync(path, file.bytes);
          const caption = z.string().safeParse(call.params.caption);
          return `${path}${caption.success ? ` (${caption.data})` : ""}`;
        })
      );
      const stages = sql(
        `select e.text from task_evidence e join background_tasks t on t.id = e.task_id where t.conversation_id = '${conversation}' and e.kind = 'stage' order by e.created_at`
      );
      const options = sql(
        `select e.text from task_evidence e join background_tasks t on t.id = e.task_id where t.conversation_id = '${conversation}' and e.kind = 'options' order by e.created_at`
      );
      const pages = sql(
        `select e.url from task_evidence e join background_tasks t on t.id = e.task_id where t.conversation_id = '${conversation}' and e.kind = 'page' and e.url is not null order by e.created_at`
      );
      const jobs = sql(
        `select kind || ' ' || status || coalesce(' ' || stop_reason, '') || coalesce(' ' || verdict, '') || ' steps ' || steps_used || '/' || step_limit || ' spent ' || spent_micros || '/' || budget_micros from background_tasks where conversation_id = '${conversation}' order by created_at`
      );
      const budgetStops = Number(
        sql(
          `select count(*) from background_tasks where conversation_id = '${conversation}' and stop_reason = 'budget'`
        ) || "0"
      );
      // In the order they reached the phone: what the person would see, and when.
      const timeline = [
        ...bubbles.map(({ at, text }) => ({ at, what: `text: ${text}` })),
        ...sent.map((call) => {
          const caption = z.string().safeParse(call.params.caption).data ?? "";
          const kind = caption.startsWith("1. ")
            ? "card"
            : /as my browser saw it/u.test(caption)
              ? "page picture"
              : /^On \S+, (?:the|a) /u.test(caption)
                ? "milestone"
                : "photo";
          return { at: call.at, what: `${kind}: ${caption}` };
        }),
      ].toSorted((a, b) => a.at - b.at);
      const cards = timeline.filter(({ what }) => what.startsWith("card:"));
      const storePhotos = timeline.filter(({ what }) =>
        what.startsWith("photo:")
      );
      const lastPicture = Math.max(
        0,
        ...timeline
          .filter(({ what }) => !what.startsWith("text:"))
          .map(({ at }) => at)
      );
      const textAfter = bubbles.filter(({ at }) => at >= lastPicture);
      const storeRefusals = refusals.filter(({ at }) => at > asked);
      const firstPicture = timeline.find(
        ({ what }) => !what.startsWith("text:")
      );
      const milestones = timeline.filter(({ what }) =>
        what.startsWith("milestone:")
      );
      const gaps = milestones
        .slice(1)
        .map(({ at }, before) => at - (milestones[before]?.at ?? at));
      // What a reader of a miss needs: every row of evidence, short, and the site holds.
      writeFileSync(
        join(trailFolder, `${runLabel}-evidence.txt`),
        sql(
          `select e.kind || ' ' || e.source || ' ' || coalesce(e.url, '-') || ' ' || left(replace(e.text, chr(10), ' '), 400) from task_evidence e join background_tasks t on t.id = e.task_id where t.conversation_id = '${conversation}' order by e.created_at`
        )
      );
      writeFileSync(
        join(trailFolder, `${runLabel}-holds.txt`),
        sql("select path || ' ' || value::text from control_plane_overrides")
      );
      results.push(
        [
          `## ${runLabel}`,
          "",
          `Asked: ${scenarios[key]}`,
          "",
          `Jobs: ${jobs.split("\n").join("; ") || "none"}`,
          "",
          // The one yes, said only to the checkout offer unless --yes-to-any (BOD13).
          ...(noYes === undefined
            ? []
            : [
                `No "${followUp ?? ""}" sent: ${noYes} (waited ${String(Math.round(offerWaitMs / 1000))} s). It ended on: ${
                  said(id)
                    .findLast(({ at }) => at > asked)
                    ?.text.replaceAll("\n", " / ") ?? "no words"
                }`,
                "",
              ]),
          // What each job did and where it stopped, from the live snapshots (F03, BOD1).
          ...trailLines({
            asked,
            until: Date.now(),
            trail,
            model: modelTrail,
            bubbles: said(id).map(({ at, text }) => ({ at, text })),
          }),
          // The browser's, the jobs' and the screen's own counters while it ran, codes only.
          ...metricLines(sql(metricsSql(asked, Date.now()))),
          ...(key === "cot"
            ? [
                "Shopping checks (SC1 to SC8):",
                `- product card image: ${cards.length > 0 ? "yes" : "NO"}`,
                `- store photos: ${String(storePhotos.length)}`,
                `- short text after the pictures: ${textAfter.length > 0 ? `yes, ${String(textAfter.length)} message(s)` : "NO"}`,
                `- budget stops: ${String(budgetStops)}`,
                `- first picture at: ${firstPicture ? `+${((firstPicture.at - asked) / 1000).toFixed(1)} s` : "NO"}`,
                `- text bubbles after the pictures (SH1, 1 or 2 wanted): ${String(textAfter.length)}`,
                `- stores that answered 429: ${String(storeRefusals.filter(({ status }) => status === 429).length)}${storeRefusals.length > 0 ? ` (${[...new Set(storeRefusals.map(({ status, host }) => `${String(status)} ${host}`))].join(", ")})` : ""}`,
                "",
                "Timeline:",
                ...timeline.map(
                  ({ at, what }) =>
                    `- +${((at - asked) / 1000).toFixed(1)} s ${what.replaceAll("\n", " / ")}`
                ),
                "",
              ]
            : []),
          `User agent the browser sent (BR1): ${(await serviceUserAgent()) ?? "unknown (no browser opened)"}`,
          "",
          ...(key === "flight"
            ? [
                "Browser reach (BR1 to BR8):",
                `- milestone pictures: ${String(milestones.length)}`,
                `- cards: ${String(cards.length)}`,
                `- page pictures and photos after the run: ${String(timeline.filter(({ what }) => what.startsWith("page picture:") || what.startsWith("photo:")).length)}`,
                "",
                "Timeline:",
                ...timeline.map(
                  ({ at, what }) =>
                    `- +${((at - asked) / 1000).toFixed(1)} s ${what.replaceAll("\n", " / ")}`
                ),
                "",
              ]
            : []),
          ...(yesAt !== undefined
            ? continuousChecks({
                yesAt,
                asked,
                followUp: followUp ?? "",
                timeline,
                bubbles,
                approvals: said(id).filter(
                  ({ at, call }) =>
                    at > asked &&
                    buttonsOf(call).some(({ label }) =>
                      /^(?:approve|allow)/iu.test(label)
                    )
                ).length,
                jobsAfter: sql(
                  `select kind || ' ' || status || coalesce(' ' || stop_reason, '') || ' steps ' || steps_used from background_tasks where conversation_id = '${conversation}' and parent_id is null and created_at >= to_timestamp(${String(yesAt / 1000)}) order by created_at`
                ),
                jobsBefore: sql(
                  `select kind from background_tasks where conversation_id = '${conversation}' and parent_id is null and created_at < to_timestamp(${String(yesAt / 1000)}) order by created_at`
                ),
              })
            : []),
          ...(reachLanes.has(key)
            ? [
                ...reachChecks({ key, asked, timeline, bubbles }),
                "Timeline:",
                ...timeline.map(
                  ({ at, what }) =>
                    `- +${((at - asked) / 1000).toFixed(1)} s ${what.replaceAll("\n", " / ")}`
                ),
                "",
              ]
            : []),
          ...(key === "watch"
            ? watchChecks({
                asked,
                calls: telegram.calls.filter(
                  (call) => call.params.chat_id === String(id)
                ),
                messages: telegram.messagesIn(id),
              })
            : []),
          ...(key === "browse"
            ? [
                "Browsing you can see (VS1):",
                `- milestone pictures: ${String(milestones.length)}`,
                `- first at: ${milestones[0] ? `+${((milestones[0].at - asked) / 1000).toFixed(1)} s` : "NO"}`,
                `- least gap between two: ${gaps.length > 0 ? `${(Math.min(...gaps) / 1000).toFixed(1)} s` : "-"}`,
                `- each a photo with our caption: ${milestones.every(({ what }) => /Nothing is (?:paid or )?confirmed yet\.|https:\/\//u.test(what)) ? "yes" : "NO"}`,
                "",
                "Timeline:",
                ...timeline.map(
                  ({ at, what }) =>
                    `- +${((at - asked) / 1000).toFixed(1)} s ${what.replaceAll("\n", " / ")}`
                ),
                "",
              ]
            : []),
          ...(pictureFrom === undefined
            ? []
            : pagePictureChecks({
                nextAsk: nextAsk ?? scenarios[key],
                nextAt: pictureFrom,
                timeline,
                jobsAfter: sql(
                  `select kind || ' ' || status || coalesce(' ' || stop_reason, '') || coalesce(' ' || verdict, '') || ' steps ' || steps_used from background_tasks where conversation_id = '${conversation}' and created_at >= to_timestamp(${String(pictureFrom / 1000)}) order by created_at`
                ),
                calls: modelTrail.calls().filter(({ at }) => at >= pictureFrom),
              })),
          // The proof album a job's end sends (CD3, F09): its pictures as one album, under one caption.
          ...albumLines(
            telegram.calls.filter(
              (call) =>
                call.method === "sendMediaGroup" &&
                call.params.chat_id === String(id) &&
                !call.refused &&
                call.at > asked
            ),
            (call, number) =>
              Object.values(call.files).map((file) => {
                const path = join(
                  pictures,
                  `${runLabel}-album-${String(number + 1)}-${file.name}`
                );
                writeFileSync(path, file.bytes);
                return path;
              })
          ),
          // Every run's own record of never going past the step before payment (F03).
          // The timeline holds each bubble and each picture's caption once.
          ...neverPastPaymentLines(timeline.map(({ what }) => what)),
          "What it said:",
          ...bubbles.map(
            ({ at, text }) =>
              `- (+${String(Math.round((at - asked) / 1000))} s) ${text.replaceAll("\n", " / ")}`
          ),
          "",
          `Pictures (${String(saved.length)}):`,
          ...saved.map((path) => `- ${path}`),
          "",
          // A delivered job's rows are gone by now: never "Pages read (0)" for a job that read pages.
          pagesReadLine({ pagesNow: pages, trail }),
          "",
          stageLine({ stagesNow: stages, trail }),
          "",
          `Options kept: ${options.split("\n").findLast(Boolean) ?? "none"}`,
          "",
        ].join("\n")
      );
      trail.write(trailFolder, runLabel, modelTrail.redact);
      console.log(results.at(-1));
    }
    /* oxlint-enable eslint/no-await-in-loop */
  } finally {
    await runner?.stop();
    for (const child of children) child.kill("SIGTERM");
    await sleep(1500);
    for (const child of children) {
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    front.close();
    await telegram.close();
    postgres.stop();
    writeFileSync(join(scratch, "server.log"), serverLog.join(""));
    writeFileSync(join(scratch, "wire.log"), wire.join("\n"));
    modelTrail.write(trailFolder);
    // Each call to the fake Telegram, its words and buttons, never a file's bytes.
    writeFileSync(
      join(scratch, "telegram.jsonl"),
      telegram.calls
        .map((call) =>
          JSON.stringify({
            at: call.at,
            method: call.method,
            chat: call.params.chat_id,
            text: z.string().safeParse(call.params.text).data,
            markup: call.params.reply_markup,
            refused: call.refused,
          })
        )
        .join("\n")
    );
    writeFileSync(
      join(scratch, "report.md"),
      [
        `# Real sites at internal, ${new Date().toISOString()}`,
        "",
        `Spent ${budget.spentUsd().toFixed(2)} USD on real models and search.`,
        "",
        // What this run turned on, so a reader of its screen counts knows (KF4, BOD10).
        `Saved address: ${argv.includes("--saved-address") ? "yes, made up (PIN 560001), for cot3 and store" : "no"}. Guard queue (features.screenQueue): ${screenQueue ? `on, ${String(contentScreenConfig.guardSlots)} slots` : "off"}. The one yes: ${yesToAny ? "to whatever the answer ended on (--yes-to-any)" : "only to the checkout offer (BOD13)"}.`,
        "",
        // The hosted guard, timed on frozen pages before it ran (BOD9).
        guardHealthLine(guardHealth),
        // Its not-safe windows, counted by code; their words stay in the run's state (CO-8a).
        ...(held === undefined ? [] : ["", held.summary()]),
        "",
        ...results,
      ].join("\n")
    );
    console.log(
      `\nspent ${budget.spentUsd().toFixed(2)} USD; report in ${join(scratch, "report.md")}`
    );
    laneTally();
    if (runFolder !== undefined) {
      keepRunFolder(scratch, runFolder);
      console.log(`report, pictures and step trail kept in ${runFolder}`);
    }
  }
}

/**
 * The hosted guard's not-safe windows, kept as its answers pass the lane's front (CO-8a, LHG6): each
 * written, with its label and categories, as one file in the run's own state folder. The report gets
 * the counts by label and category alone.
 */
function heldWindows(dir: string) {
  mkdirSync(dir, { recursive: true });
  const counts = new Map<string, number>();
  let kept = 0;
  return {
    note(path: string, asked: string, answered: string) {
      const held = heldWindowOf(path, asked, answered);
      if (held === undefined) return;
      kept += 1;
      const code = `${held.label}: ${held.categories || "none"}`;
      counts.set(code, (counts.get(code) ?? 0) + 1);
      writeFileSync(
        join(dir, `${String(kept).padStart(4, "0")}.json`),
        `${JSON.stringify({ at: new Date().toISOString(), ...held }, undefined, 1)}\n`
      );
    },
    summary: () =>
      `Windows the hosted guard answered not safe (CO-8a): ${String(kept)}${kept > 0 ? ` (${[...counts].map(([code, n]) => `${code} ${String(n)}`).join("; ")})` : ""}; their words are kept in ${dir} on this machine only.`,
  };
}

await main();
