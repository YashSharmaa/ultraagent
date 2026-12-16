/**
 * `pnpm test:e2e-portal`: the sign-up page on the real stack (onboarding design 6.8 and P5;
 * decisions FI1 to FI6 and XD15). A real built server and real Postgres, the real web app under
 * `next start` asking that server through its real rewrite, and Playwright's iPhone, Pixel and
 * desktop profiles in a real Chromium. Telegram and Linq are real HTTP fakes over the server's own
 * way out, and the model answers nothing: no model call may come before their yes.
 *
 * Each path goes from the landing page's first paint, through the sign-up form every device fills
 * (the mobile number alone, then Continue; SMS1), to our first bubble, counting the taps on the page
 * (what it sends with Continue) and the fixed ones after, against the design's targets (1.7) plus
 * the form's own taps (OBW3): iPhone 6 taps and 30 s, Android 10 and 40 s, desktop 9 and 60 s. No
 * device shows a chat link, QR code or deep link before the form is whole, and with no pass, as in a
 * private window, a market not open to them ends on the waitlist (OBW2). The United States has no
 * code by text here (`smsSignUp` off for it), so those paths are the page with no code sender, the
 * chat's own share-number button proving the number (SMS4); Australia has the fake code sender
 * (`adapters/sms-code/fake-sms`), and its path goes number, the six digits read back from the fake's
 * outbox, the chat link, and the first message binding that chat to the proved number, once (SMS1).
 * The page stays
 * under 100 kB compressed with no third-party script, and a throttled Pixel paints it in under 2 s
 * (P5). It fits an iPhone, a Pixel and a small Android in light and in dark, and on a computer both
 * QR codes, as Chromium draws them, read back through our own reader as the links the visit
 * was given (B6; decisions TV1, TV2). Every gate state a market can be in shows its own line, an
 * expired visit binds nothing, and the beta's fallback (critic 8.7: "Use Telegram") still lands. The
 * web account (FCO1 to FCO12) runs from the page's "Sign in" to a code from the fake chat, Google
 * connected through a fake Google, shown, disconnected and signed out; `--shots <dir>` photographs
 * each of its screens at 1440 and 390, in daylight and at dusk. The web app answers on a made-up
 * fixed https address (`webUrl`), as a deployment's does, so the account's connect has the fixed
 * address it needs (decisions UIW1, UIV11): our own TLS, on a certificate made for this run, in
 * front of the web app's port, and that name mapped to loopback in the browser's resolver alone
 * (as `pnpm test:e2e-live` does). A route rewrite cannot carry it: Playwright does not route a
 * redirect, and every form here answers with one. The
 * code fallback and the human check are deferred to the public launch, so nothing here asks for them.
 *
 *   pnpm test:e2e-portal                    everything, on a fresh build of a copy of this tree
 *   pnpm test:e2e-portal --tree <dir>       on a tree already built there
 *   pnpm test:e2e-portal --keep             and leave the copy, built, for the next run
 *   pnpm test:e2e-portal --only iphone      the scenarios with that word in their names
 *   pnpm test:e2e-portal --port-base 58400  the server, Postgres, the fakes, the web app, the
 *                                           way in and the web's TLS, on n to n + 5
 *
 * It needs Homebrew Postgres and a Chromium (`CHROMIUM_PATH`, Chrome for Testing or Chrome), uses
 * a throwaway cluster of its own, reads no real key but the guard's and sends nothing anywhere but
 * the guard's question (LHG2). The numbers are made up. A real phone's AutoFill, Telegram's own app and iMessage are the founders' check (6.8).
 */
import { spawn, spawnSync } from "node:child_process";
import { createHmac, generateKeyPairSync, randomBytes } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { connect as connectNet } from "node:net";
import { createServer as createTlsServer } from "node:tls";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";
import type { Browser, BrowserContext, Page } from "playwright-core";
import sharp from "sharp";
import { z } from "zod";
import controlPlane from "../config/control-plane.ts";
import { readQrCode } from "../core/commerce/qr/decode.ts";
import { portalCopySchema } from "../core/portal/copy.ts";
import { fillName } from "../core/turn/entry.ts";
import { consentOptionId } from "../core/turn/onboarding.ts";
import { maskedNumber } from "../core/portal/number.ts";
import { findChromium } from "../tests/helpers/chromium.ts";
import {
  fakeLine,
  fakeWebhookSecret,
  messageReceived,
  signedWebhook,
  startFakeLinq,
} from "../tests/helpers/fake-linq.ts";
import type { FakeEnvelope, FakeLinq } from "../tests/helpers/fake-linq.ts";
import {
  contactUpdate,
  startFakeTelegram,
  tapUpdate,
  textOf,
  textUpdate,
} from "../tests/helpers/fake-telegram.ts";
import type { FakeTelegram } from "../tests/helpers/fake-telegram.ts";
import { startFakeOpenai } from "../tests/helpers/fake-openai.ts";
import { googleHosts, startFakeGoogle } from "../tests/helpers/fake-google.ts";
import { worldColours } from "../core/brand/page.ts";
import { accountCopy, placesCopy } from "../config/copy.ts";
import { publicPages } from "../config/public-pages.ts";
import { webPlaces } from "../config/settings.ts";
import type { FakeOpenai } from "../tests/helpers/fake-openai.ts";
import type { JsonObject } from "../core/control-plane/types.ts";
import {
  buildAgent,
  buildHeap,
  migrate,
  prepareTree,
} from "./lib/scratch-tree.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

/** The trust page's sentences that every state of the plane shows, with the product's name. */
const trustAlwaysShown = (() => {
  const { trust } = publicPages;
  const { sections } = trust;
  return [
    ...trust.intro,
    sections.vendors.intro,
    sections.own.intro,
    sections.locations.intro,
    sections.keeps.intro,
    sections.exceptions.intro,
    sections.retention.intro,
    sections.disclosure.intro,
    sections.injections.body,
    sections.subprocessors.intro,
    sections.policies.intro,
    sections.google.statement,
    ...[0, 1, 2, 4, 5, 6].map((at) => sections.google.practices[at] ?? ""),
  ].map((text) => fillName(controlPlane, text));
})();

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const caller = processEnvironment();
const argv = process.argv.slice(2);
const flag = (name: string) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
const portBase = Number(flag("--port-base") ?? "58400");
const serverPort = portBase;
const pgPort = portBase + 1;
const vendorFrontPort = portBase + 2;
const webPort = portBase + 3;
const agentFrontPort = portBase + 4;
const webTlsPort = portBase + 5;
const database = "agent_e2e_portal";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
/** The web app's own port, for this process, which resolves no made-up name. */
const webLoopback = `http://127.0.0.1:${String(webPort)}`;
/** A made-up name for the web app, mapped to loopback in the browser's own resolver only. */
const webHost = "app.e2e-portal.example";
/**
 * The web app's public address, fixed and https, as a deployment's is: what the browser opens and
 * what `BETTER_AUTH_URL` says, so the account's connect has a fixed address to send its link to
 * (UIW1; the session's option A of UIV11) and its cookies are the Secure ones a deployment sets.
 */
const webUrl = `https://${webHost}:${String(webTlsPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
const builtTree = flag("--tree");
const keepTree = argv.includes("--keep");
const only = flag("--only");

/** Where the web account's screens are photographed, when a run is asked to (FCO12). */
const shotsDir = flag("--shots");

/** Invites' count, the places left as one line in our own words (WD14). */
const placesLeft = (left: number) =>
  placesCopy.invites.count
    .replace("{{left}}", String(left))
    .replace("{{each}}", String(webPlaces.invitesEach));
/** The fake Google's own client, made up for this run (the web account's connect, FCO7). */
const googleClient = {
  clientId: "e2e-portal-client.apps.googleusercontent.com",
  clientSecret: "e2e-portal-google-secret-not-real",
};
const fakeGoogle = startFakeGoogle(googleClient);
const telegramToken = "454545:e2e-portal-token-not-real";
const telegramSecret = "e2e-portal-telegram-secret";
const linqKey = "e2e-portal-linq-key-not-real";
const sweepSecret = "e2e-portal-sweep-secret";
/**
 * The listed people, at `internal` the only people let in: the made-up Telegram accounts and
 * numbers each path signs up with, as a deployment at `internal` lists its own (design 6.8).
 */
const founderTelegrams = Array.from({ length: 20 }, (_, at) => 9_601 + at);
const founderNumbers = Array.from(
  { length: 20 },
  (_, at) => `+1202555${String(1141 + at)}`
);

/**
 * The design's targets, path by path (1.7 and 6.7), as the sign-up form of 2026-11-25 set them
 * (OBW1, OBW3), when every device tapped into the number, the name and the email and tapped
 * Continue. Since 2026-11-26 the form is the number alone (SMS1), so each path
 * now spends fewer taps than these, and they are kept as the ceiling, never raised.
 */
const targets = {
  iphone: { taps: 6, firstBubbleMs: 30_000 },
  android: { taps: 10, firstBubbleMs: 40_000 },
  desktop: { taps: 9, firstBubbleMs: 60_000 },
  pageBytes: 100 * 1024,
  /** S-29: landing to the first useful answer, on every path (ON-1). */
  firstUsefulMs: 60_000,
  throttledFirstPaintMs: 2000,
} as const;

/** The page's own words, read as the page reads them, so a check reads what the page says. */
const words = portalCopySchema.parse(
  JSON.parse(fillName(controlPlane, JSON.stringify(controlPlane.copy.portal)))
);

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

class CheckFailed extends Error {}

function check(condition: boolean, what: string) {
  if (!condition) throw new CheckFailed(what);
}

async function until(
  condition: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 30_000
) {
  const deadline = Date.now() + timeoutMs;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (Date.now() < deadline) {
    if (await condition()) return;
    await sleep(100);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new CheckFailed(`Timed out waiting for ${what}.`);
}

function runChecked(
  command: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv,
  cwd: string
) {
  const result = spawnSync(command, [...args], {
    cwd,
    env: environment,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed:\n${`${result.stdout}\n${result.stderr}`.slice(-3000)}`
    );
  }
  return result.stdout;
}

const hopHeaders = new Set(["host", "connection", "content-length"]);
const strays: string[] = [];
/** When a model was asked, and where: none may come before their yes. */
const modelCalls: { readonly at: number; readonly path: string }[] = [];
/**
 * S-29's model (ON-1, decision KB10): a fake that answers the scripted first task, switched on only
 * while those scenarios run. Otherwise every model call fails, as nothing before a yes may ask one.
 */
let answeringModel: FakeOpenai | undefined;

/** The server's way out: each vendor host lands on its fake, and anything else is refused. */
async function forwardToVendor(
  fakes: { readonly linq: FakeLinq; readonly telegram: FakeTelegram },
  request: IncomingMessage,
  response: ServerResponse
) {
  try {
    const url = request.url ?? "/";
    const slash = url.indexOf("/", 1);
    const host = url.slice(1, slash);
    const path = url.slice(slash);
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(z.instanceof(Buffer).parse(chunk));
    }
    const body = Buffer.concat(chunks);
    if (host === "api.openai.com") {
      modelCalls.push({ at: Date.now(), path });
      if (answeringModel !== undefined) {
        const answered = await answeringModel.fetch(`https://${host}${path}`, {
          method: request.method ?? "POST",
          headers: { "content-type": "application/json" },
          body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
        });
        response.writeHead(answered.status, {
          "content-type":
            answered.headers.get("content-type") ?? "application/json",
        });
        if (answered.body) {
          for await (const chunk of answered.body) response.write(chunk);
        }
        response.end();
        return;
      }
      // Nothing before their yes asks a model (design 6.7): any call here is counted and fails.
      response.writeHead(503);
      response.end();
      return;
    }
    const headers = new Headers();
    for (const [name, values] of Object.entries(request.headersDistinct)) {
      if (values && !hopHeaders.has(name)) headers.set(name, values.join(", "));
    }
    const init = {
      method: request.method ?? "POST",
      headers,
      body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
    };
    if (googleHosts.has(host)) {
      fakeGoogle.answer(
        request.method ?? "GET",
        host,
        path,
        body.toString("utf8"),
        request.headers.authorization?.replace(/^Bearer /u, ""),
        response
      );
      return;
    }
    const upstream = host.endsWith("linqapp.com")
      ? await fakes.linq.fetch(`https://${host}${path}`, init)
      : host === "api.telegram.org"
        ? await fakes.telegram.fetch(`https://${host}${path}`, init)
        : undefined;
    if (upstream === undefined) {
      strays.push(host);
      response.writeHead(502);
      response.end();
      return;
    }
    response.writeHead(upstream.status, {
      "content-type":
        upstream.headers.get("content-type") ?? "application/octet-stream",
    });
    if (upstream.body) {
      for await (const chunk of upstream.body) response.write(chunk);
    }
    response.end();
  } catch {
    response.destroy();
  }
}

function listen(server: Server, port: number) {
  return new Promise<Server>((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      resolve(server);
    });
  });
}

/** The agent's address under a private path, as the framework's docs ask for self-hosting. */
const servicePrefix = "/_eve_internal/eve";

function startAgentFront() {
  return listen(
    createServer((request, response) => {
      const path = (request.url ?? "/").replace(servicePrefix, "");
      const upstream = httpRequest(
        `${baseUrl}${path}`,
        { method: request.method, headers: request.headers },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(response);
        }
      );
      upstream.on("error", () => {
        response.writeHead(502);
        response.end();
      });
      request.pipe(upstream);
    }),
    agentFrontPort
  );
}

interface RunningProcess {
  readonly child: ChildProcess;
  readonly log: string[];
}

function startProcess(
  command: string,
  args: readonly string[],
  cwd: string,
  environment: NodeJS.ProcessEnv
): RunningProcess {
  const child = spawn(command, args, {
    cwd,
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const log: string[] = [];
  child.stdout.on("data", (chunk: Buffer) => log.push(chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => log.push(chunk.toString("utf8")));
  return { child, log };
}

async function waitForAnswer(running: RunningProcess, url: string) {
  await untilAnswered(running, url).catch((cause: unknown) => {
    throw new Error(
      `${cause instanceof Error ? cause.message : "No answer."}\n${running.log.join("").slice(-3000)}`,
      { cause }
    );
  });
}

async function untilAnswered(running: RunningProcess, url: string) {
  await until(
    async () => {
      if (running.child.exitCode !== null) {
        throw new Error(
          `It exited at start:\n${running.log.join("").slice(-3000)}`
        );
      }
      return fetch(url, { redirect: "manual" }).then(
        async (response) => {
          await response.body?.cancel();
          return response.status < 500;
        },
        () => false
      );
    },
    `an answer at ${url}`,
    120_000
  );
}

function stopProcess(child: ChildProcess) {
  if (child.exitCode !== null) return Promise.resolve();
  child.kill("SIGTERM");
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 12_000);
    child.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

const results: { readonly name: string; readonly passed: boolean }[] = [];

/** The six digits a sign-in message carries, shown as two groups of three (FCO1). */
function codeOf(text: string) {
  return (/(\d{3}) (\d{3})/u.exec(text) ?? []).slice(1, 3).join("");
}

/** Type into a field as a person does: one tap on it, then the keys. */
async function type(page: Page, label: string, text: string) {
  const field = page.getByLabel(label, { exact: true }).last();
  await field.click();
  await field.pressSequentially(text, { delay: 5 });
}

/**
 * The sign-up form as a person fills it on any device (SMS1): the mobile number, one tap and its
 * keys, then Continue. No way into the chat exists on the page before this.
 */
async function signUp(page: Page, number: string) {
  await type(page, words.numberLabel, number);
  await page.getByRole("button", { name: words.continue }).click();
}

/** Every way into a chat the page carries now, shown or not: links, deep links and QR codes. */
async function waysIn(page: Page) {
  const hrefs = await page
    .locator("a[href]")
    .evaluateAll((anchors) =>
      anchors
        .map((anchor) => anchor.getAttribute("href") ?? "")
        .filter((href) => /^(?:https:\/\/t\.me\/|tg:|sms:)/u.test(href))
    );
  return hrefs.length + (await page.locator("#qr-codes svg").count());
}

/** The page's words with their values in, as it fills them. */
function fill(text: string, values: Readonly<Record<string, string>>) {
  return Object.entries(values).reduce(
    (done, [key, value]) => done.replaceAll(`{{${key}}}`, value),
    text
  );
}

/** Every entrance on the page that ends has ended. */
async function settled(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.effect?.getComputedTiming().iterations !== Infinity
        )
        .map((animation) => animation.finished.catch(() => null))
    )
  );
}

/** A `#rrggbb` colour as `getComputedStyle` writes it. */
function rgbOf(hex: string) {
  const [red, green, blue] = [1, 3, 5].map((at) =>
    Number.parseInt(hex.slice(at, at + 2), 16)
  );
  return `rgb(${String(red)}, ${String(green)}, ${String(blue)})`;
}

/** How much a page cost to load, compressed, and when it first painted, as the browser says. */
async function loadOf(page: Page) {
  return page.evaluate(() => {
    const navigation = performance.getEntriesByType("navigation");
    const resources = performance.getEntriesByType("resource");
    const transferred = [...navigation, ...resources].reduce(
      (sum, entry) =>
        sum + ("transferSize" in entry ? Number(entry.transferSize) : 0),
      0
    );
    const paint = performance
      .getEntriesByType("paint")
      .find((entry) => entry.name === "first-contentful-paint");
    const foreign = resources
      .map((entry) => new URL(entry.name).origin)
      .filter((origin) => origin !== window.location.origin);
    const heaviest = [...navigation, ...resources]
      .map((entry) => ({
        name: new URL(entry.name).pathname,
        bytes: "transferSize" in entry ? Number(entry.transferSize) : 0,
      }))
      .toSorted((one, other) => other.bytes - one.bytes)
      .slice(0, 6);
    const fonts = resources
      .map((entry) => new URL(entry.name).pathname)
      .filter((name) => /\.(?:woff2?|ttf|otf)$/u.test(name));
    return {
      transferred,
      firstPaintMs: paint === undefined ? undefined : paint.startTime,
      foreign,
      heaviest,
      fonts,
    };
  });
}

async function main() {
  const chromiumPath = findChromium(caller);
  if (chromiumPath === undefined) {
    throw new Error("This run needs a Chromium: set CHROMIUM_PATH.");
  }
  // The default temporary folder: a long one breaks tsx's socket path.
  const scratch = mkdtempSync(join(tmpdir(), "e2e-portal-"));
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
    NEXT_TELEMETRY_DISABLED: "1",
  };
  const postgres = startLocalPostgres({
    port: pgPort,
    database,
    dataDirectory: join(scratch, "pg"),
    environment: base,
  });
  const linq = await startFakeLinq({ apiKey: linqKey });
  const telegram = await startFakeTelegram(telegramToken);
  const vendorFront = await listen(
    createServer((request, response) => {
      void forwardToVendor({ linq, telegram }, request, response);
    }),
    vendorFrontPort
  );
  const agentFront = await startAgentFront();
  const databaseEnv = {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    WORKFLOW_POSTGRES_URL: databaseUrl,
  };
  // A copy that cannot be made still stops this run's own Postgres, which would hold its port for
  // the next run (the v0.33.39 gate's copies left theirs listening when they threw, RGR1).
  let tree: string;
  try {
    tree = builtTree ?? prepareTree(repositoryRoot, scratch);
  } catch (cause) {
    postgres.stop();
    throw cause;
  }
  const bin = (name: string) => join(tree, "node_modules", ".bin", name);
  // The ledger's keys, made for this run: a production web app serves nothing without them.
  const auditKeys = generateKeyPairSync("ed25519");
  /** Where the fake code sender writes each code, one JSON line each (SMS2). */
  const smsOutbox = join(scratch, "sms-outbox");
  const ledgerKeys = {
    AUDIT_MASTER_KEY: randomBytes(32).toString("base64"),
    // The ledger at the model's door's own key, which production refuses to start without (H7).
    SESSION_WORDS_KEY: randomBytes(32).toString("hex"),
    AUDIT_SIGNING_KEY: auditKeys.privateKey
      .export({ type: "pkcs8", format: "der" })
      .subarray(-32)
      .toString("base64"),
    AUDIT_VERIFY_KEY: auditKeys.publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64"),
    AUDIT_ANCHOR_DIR: join(scratch, "anchor"),
  };
  const serverEnv: NodeJS.ProcessEnv = {
    ...databaseEnv,
    ...ledgerKeys,
    OPENAI_API_KEY: "e2e-portal-key-not-real",
    BRAVE_SEARCH_API_KEY: "e2e-portal-brave-key-not-real",
    LINQ_API_KEY: linqKey,
    LINQ_WEBHOOK_SECRET: fakeWebhookSecret,
    // The line the page's iMessage button texts, as the deployment names it.
    LINQ_PHONE_NUMBER: fakeLine,
    TELEGRAM_BOT_TOKEN: telegramToken,
    TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
    // The fake Google's client, for the web account's connect (FCO7). Never a real one.
    GOOGLE_OAUTH_CLIENT_ID: googleClient.clientId,
    GOOGLE_OAUTH_CLIENT_SECRET: googleClient.clientSecret,
    INTERNAL_SUBJECTS: [
      ...founderTelegrams.map((id) => `telegram:${String(id)}`),
      ...founderNumbers.map((number) => `imessage:${number}`),
    ].join(","),
    BETTER_AUTH_URL: webUrl,
    // Who ends TLS in front: this run's own TLS server (`webTls`), as compose.yaml's own Caddy
    // does, so the deployment states `own` as compose.yaml does and the vault is served and the
    // dock draws it (core/net/origin.ts, LND5).
    INGRESS_EDGE: "own",
    BETTER_AUTH_SECRET: "e2e-portal-auth-secret-not-real-0123456789",
    SECRET_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
    EGRESS_TRACE_PROXY: `http://127.0.0.1:${String(vendorFrontPort)}`,
    // The sign-up page at `internal`, as the founders' own deployment has it (design 6.8). The
    // United States keeps no code by text (SMS4: the page with no code sender, the chat's own
    // share-number button proving the number), and Australia has the fake one (SMS1).
    CONTROL_PLANE_OVERRIDES: JSON.stringify({
      ...laneAttestations(),
      "markets.us.status": "internal",
      "markets.in.status": "internal",
      "markets.au.status": "internal",
      "markets.us.features.smsSignUp": false,
      // The closed beta's market of places alone, at internal as the host's derive states it
      // (CBA5), for its seat's scenario (CBA4, CBA13).
      "markets.closed-beta.status": "internal",
    }),
    // The fake code sender's outbox: each code it is handed, read back here as a phone would.
    SMS_CODE_FAKE_OUTBOX: smsOutbox,
    HOST: "127.0.0.1",
    PORT: String(serverPort),
    SUBJECT_HASH_KEY: "e2e-portal-subject-key",
    MESSAGING_SWEEP_SECRET: sweepSecret,
    WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
    WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "12",
    WORKFLOW_POSTGRES_MAX_POOL_SIZE: "14",
    EVE_SCHEDULES_DISABLED: "1",
  };
  /** Rewrites are decided at build, so the web app is built knowing where the agent is. */
  const webEnv: NodeJS.ProcessEnv = {
    ...serverEnv,
    NODE_ENV: "production",
    INTERNAL_SUBJECTS: undefined,
    EVE_NEXT_PRODUCTION_ORIGIN: `http://127.0.0.1:${String(agentFrontPort)}${servicePrefix}`,
    PORT: String(webPort),
  };

  const processes: RunningProcess[] = [];
  let browser: Browser | undefined;
  let webTls: ReturnType<typeof createTlsServer> | undefined;
  try {
    migrate(tree, databaseEnv);
    if (!builtTree) {
      console.log(
        "building the server and the web app, in a copy of this tree"
      );
      buildAgent(tree, serverEnv);
      runChecked(bin("next"), ["build"], { ...webEnv, ...buildHeap }, tree);
    }
    const server = startProcess(
      process.execPath,
      [".output/server/index.mjs"],
      tree,
      serverEnv
    );
    processes.push(server);
    await waitForAnswer(server, `${baseUrl}/eve/v1/health`);
    const web = startProcess(
      bin("next"),
      ["start", "-p", String(webPort), "-H", "127.0.0.1"],
      tree,
      webEnv
    );
    processes.push(web);
    await waitForAnswer(web, `${webLoopback}/waitlist`);
    // Our own TLS in front of the web app, on a certificate made for this run, for the name only
    // the browser resolves (`webUrl`).
    runChecked(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        `/CN=${webHost}`,
        "-addext",
        `subjectAltName=DNS:${webHost}`,
        "-keyout",
        join(scratch, "web-tls-key.pem"),
        "-out",
        join(scratch, "web-tls-cert.pem"),
      ],
      base,
      scratch
    );
    webTls = createTlsServer(
      {
        key: readFileSync(join(scratch, "web-tls-key.pem")),
        cert: readFileSync(join(scratch, "web-tls-cert.pem")),
      },
      (browserSide) => {
        const upstream = connectNet(webPort, "127.0.0.1");
        browserSide.on("error", () => undefined);
        upstream.on("error", () => undefined);
        browserSide.pipe(upstream);
        upstream.pipe(browserSide);
        browserSide.on("close", () => upstream.destroy());
        upstream.on("close", () => browserSide.destroy());
      }
    );
    const listening = webTls;
    await new Promise<void>((resolve) => {
      listening.listen(webTlsPort, "127.0.0.1", resolve);
    });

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
      check(
        response.status === 202,
        `the Telegram route answered ${String(response.status)}`
      );
    };
    const deliverLinq = async (payload: FakeEnvelope) => {
      const signed = signedWebhook(payload, { at: Date.now() });
      const response = await fetch(`${baseUrl}/webhooks/imessage`, {
        method: "POST",
        headers: { ...signed.headers, "content-type": "application/json" },
        body: signed.body,
      });
      await response.body?.cancel();
      check(
        response.status === 202,
        `the iMessage route answered ${String(response.status)}`
      );
    };
    const telegramSaid = (chat: number) =>
      telegram.calls
        .filter(
          (call) =>
            call.method === "sendMessage" &&
            call.params.chat_id === String(chat)
        )
        .map((call) => ({ at: call.at, text: textOf(call) }));
    /** Whether the door asked their yes apart from their number (FI4), read off its buttons. */
    const consentOffered = (chat: number) =>
      telegram.calls.some(
        (call) =>
          call.method === "sendMessage" &&
          call.params.chat_id === String(chat) &&
          JSON.stringify(call.params.reply_markup ?? "").includes(
            `c:${consentOptionId}`
          )
      );
    const linqSaid = (chatId: string) =>
      linq.delivered
        .filter((message) => message.chatId === chatId)
        .map((message) => ({
          at: message.at,
          text: message.parts.map((part) => part.value ?? "").join("\n"),
        }));

    // The founders' team pass, asked for in their own chat as they ask for it (FI6). Without a
    // public address there is no link to send, so the pass is made the same way the chat makes it.
    const pass =
      runChecked(bin("tsx"), ["scripts/lib/portal-pass.ts"], serverEnv, tree)
        .trim()
        .split("\n")
        .at(-1)
        ?.trim() ?? "";
    check(pass.length > 10, "a team pass was made");

    browser = await chromium.launch({
      executablePath: chromiumPath,
      args: [`--host-resolver-rules=MAP ${webHost} 127.0.0.1`],
    });
    const opened: BrowserContext[] = [];
    const contextFor = async (
      profile: keyof typeof devices,
      colorScheme: "light" | "dark" = "light"
    ) => {
      if (!browser) throw new Error("No browser.");
      // Their zone and language, as a phone in New York says them: the page preselects from them.
      const context = await browser.newContext({
        ...devices[profile],
        colorScheme,
        timezoneId: "America/New_York",
        locale: "en-US",
        // The run's own certificate, for the made-up name only this browser resolves.
        ignoreHTTPSErrors: true,
      });
      opened.push(context);
      // A chat app's link leaves the page: it is followed by the harness, never by the browser.
      await context.route(/^https:\/\/t\.me\//u, (route) =>
        route.abort("aborted")
      );
      return context;
    };

    const scenario = async (name: string, run: () => Promise<void>) => {
      if (only && !only.split("|").some((word) => name.includes(word))) return;
      const started = Date.now();
      try {
        await run();
        results.push({ name, passed: true });
        console.log(`PASS ${name} (${String(Date.now() - started)} ms)`);
      } catch (error) {
        results.push({ name, passed: false });
        console.log(
          `FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    };

    const visitOf = (column: string) =>
      sql(
        `select coalesce(${column}::text, '-') from portal_sessions order by created_at desc limit 1`
      );

    let nextTelegram = 9_600;
    let nextNumber = 140;

    // iPhone to iMessage -------------------------------------------------------------------------

    await scenario(
      "iphone: landing to our first bubble on iMessage in 6 taps and under 30 s, greeting them by the name they typed, with no model call",
      async () => {
        const context = await contextFor("iPhone 13");
        const page = await context.newPage();
        const shown = Date.now();
        await page.goto(`${webUrl}/?pass=${encodeURIComponent(pass)}`);
        const open = page.getByRole("link", { name: words.openImessage });
        nextNumber += 1;
        const number = `+1202555${String(1000 + nextNumber)}`;
        await signUp(page, number);
        await open.waitFor();
        const href = (await open.getAttribute("href")) ?? "";
        check(href.startsWith("sms:"), `the button texts the line: ${href}`);
        const calls = modelCalls.length;
        // Continue kept no yes; the button's own tap keeps its line (OBW6).
        check(
          visitOf("consent_wording") === "-",
          `Continue kept the iMessage line's yes before its tap: ${visitOf("consent_wording")}`
        );
        await open.click();
        await until(
          () => visitOf("consent_wording") !== "-",
          "the iMessage tap's yes on the visit"
        );
        // The person presses Send in Messages: the body the link wrote, from the number they typed.
        const body = decodeURIComponent(/body=([^&]*)/u.exec(href)?.[1] ?? "");
        check(body !== "", `the link carries its words: ${href}`);
        const chatId = `chat-portal-iphone-${String(nextNumber)}`;
        await deliverLinq(
          messageReceived({ chatId, from: number, text: body, at: Date.now() })
        );
        await until(() => linqSaid(chatId).length > 0, "our first bubble");
        const first = linqSaid(chatId)[0];
        const tookMs = (first?.at ?? Date.now()) - shown;
        // The page asks no name now (SMS1), so the greeting names nobody: the chat asks (SMS7).
        check(
          first !== undefined &&
            first.text.includes("I'm") &&
            !first.text.startsWith("Hi Yash"),
          `it greets them with no name the page never asked: ${String(first?.text)}`
        );
        // The visit keeps the taps up to Continue; then the button and Send in Messages.
        const pageTaps = Number(visitOf("taps"));
        const taps = pageTaps + 2;
        console.log(
          `  iPhone: ${String(taps)} taps (${String(pageTaps)} on the form, the button and Send), ${String(tookMs)} ms to the first bubble`
        );
        check(
          taps <= targets.iphone.taps,
          `${String(taps)} taps, past ${String(targets.iphone.taps)}`
        );
        check(
          tookMs <= targets.iphone.firstBubbleMs,
          `${String(tookMs)} ms to the first bubble`
        );
        // Their tap on the page was their yes, kept once their message proves the number they typed
        // (L3): no model is asked before that yes is on their record.
        const consentAt = Number(
          sql(
            "select coalesce(round(extract(epoch from max(at)) * 1000), 0) from consent_records where source = 'portal_tap'"
          )
        );
        const asked = modelCalls.slice(calls);
        console.log(
          `  iPhone: ${String(asked.length)} model calls after the tap (${asked.map(({ path }) => path).join(", ")}), the yes kept ${consentAt > 0 ? "from the page" : "nowhere"}`
        );
        check(consentAt > 0, "the page's yes was not kept as their consent");
        check(
          !asked.some(({ at }) => at < consentAt),
          "a model was asked before their yes was on the record"
        );
        await until(
          () => visitOf("outcome") === "bound",
          "the visit bound to their chat"
        );
        // The page hears they are in, from its own watch, and says so: its done line shown and
        // focused, and said by its one polite announcer (OBW8; it was an alert before).
        await until(
          async () =>
            (await page.locator("#done-text").isVisible()) &&
            (await page.getByRole("status").innerText()).trim() !== "" &&
            (await page.evaluate(
              () => document.activeElement?.id === "done-text"
            )),
          "the page saying they are in",
          20_000
        );
      }
    );

    // Android to Telegram ----------------------------------------------------------------------

    await scenario(
      "budget (P5): a throttled Pixel paints the page in under 2 s, in under 100 kB with no web font and no third-party script",
      async () => {
        const context = await contextFor("Pixel 7");
        const page = await context.newPage();
        // A low-end Android phone on 4G (P5): a slower processor and a thin connection.
        const cdp = await context.newCDPSession(page);
        await cdp.send("Network.enable");
        await cdp.send("Network.emulateNetworkConditions", {
          offline: false,
          latency: 150,
          downloadThroughput: (1.6 * 1024 * 1024) / 8,
          uploadThroughput: (750 * 1024) / 8,
        });
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
        await page.goto(`${webUrl}/?pass=${encodeURIComponent(pass)}`, {
          waitUntil: "load",
        });
        const load = await loadOf(page);
        console.log(
          `  Pixel, throttled: first paint ${String(Math.round(load.firstPaintMs ?? -1))} ms, ${String(Math.round(load.transferred / 1024))} kB; heaviest: ${load.heaviest.map(({ name, bytes }) => `${name} ${String(Math.round(bytes / 1024))} kB`).join(", ")}`
        );
        check(
          load.firstPaintMs !== undefined &&
            load.firstPaintMs <= targets.throttledFirstPaintMs,
          `first paint at ${String(load.firstPaintMs)} ms`
        );
        check(
          load.transferred <= targets.pageBytes,
          `${String(load.transferred)} bytes on the wire`
        );
        check(
          load.foreign.length === 0,
          `a third party's script or asset: ${load.foreign.join(", ")}`
        );
        check(load.fonts.length === 0, `a web font: ${load.fonts.join(", ")}`);
      }
    );

    await scenario(
      "android: the form, then Telegram's Start to our first bubble in 10 taps and under 40 s, and the visit bound to their chat",
      async () => {
        const context = await contextFor("Pixel 7");
        const page = await context.newPage();
        const shown = Date.now();
        await page.goto(`${webUrl}/?pass=${encodeURIComponent(pass)}`);
        const open = page.getByRole("link", { name: words.openTelegram });
        nextNumber += 1;
        const number = `+1202555${String(1000 + nextNumber)}`;
        check(
          (await waysIn(page)) === 0,
          "a way into the chat before the form"
        );
        await signUp(page, number);
        await open.waitFor();
        // Telegram is the main way in, so the page says it is needed, and what happens to what they
        // write, as the chat's "Same as on the site" then says (OB-3, OB-9).
        check(
          await page.locator("#need-telegram").isVisible(),
          "the line that Telegram is needed is hidden where Telegram is the way in"
        );
        check(
          (await page.locator("#telegram").innerText()).includes(
            words.processing
          ),
          "the Telegram way in does not say what happens to what they write"
        );
        const href = (await open.getAttribute("href")) ?? "";
        const start = new URL(href).searchParams.get("start") ?? "";
        check(start !== "", `the button is Telegram's own start link: ${href}`);
        const calls = modelCalls.length;
        await open.click();
        nextTelegram += 1;
        const id = nextTelegram;
        // Start (1 in the chat app), then their yes and their number, each one tap.
        await deliver(textUpdate(`/start ${start}`, { fromId: id }));
        await until(() => telegramSaid(id).length > 0, "our first bubble");
        const tookMs = (telegramSaid(id)[0]?.at ?? Date.now()) - shown;
        // A page visitor is asked to confirm the number they gave, never for it again (OB-3), where
        // the door asks the yes and the number at once.
        check(
          consentOffered(id) ||
            telegramSaid(id)[0]?.text.includes(
              fillName(
                controlPlane,
                controlPlane.copy.onboarding.agreeAndShareSame
              ).trim()
            ) === true,
          `the first bubble asks again for the number they typed: ${telegramSaid(id)[0]?.text ?? ""}`
        );
        // The disclosure and the consent question are one message (OBM1).
        await until(() => telegramSaid(id).length >= 1, "the consent question");
        check(
          modelCalls.length === calls,
          "a model was asked before their yes"
        );
        // Their yes and their number: two taps, or one where the door asks both at once (FI4, PO1).
        const twoStep = consentOffered(id);
        if (twoStep) {
          await deliver(tapUpdate(`c:${consentOptionId}`, { fromId: id }));
          await until(
            () => telegramSaid(id).length >= 2,
            "the ask for a number"
          );
        }
        // The number they typed, now shared from Telegram, which proves it.
        await deliver(contactUpdate(number, { fromId: id, userId: id }));
        const pageTaps = Number(visitOf("taps"));
        const taps = pageTaps + 1 + (twoStep ? 3 : 2);
        console.log(
          `  Android: ${String(taps)} taps (${String(pageTaps)} on the form, the button, Start, ${twoStep ? "agree, share" : "agree and share"}), ${String(tookMs)} ms to the first bubble`
        );
        check(
          taps <= targets.android.taps,
          `${String(taps)} taps, past ${String(targets.android.taps)}`
        );
        check(
          tookMs <= targets.android.firstBubbleMs,
          `${String(tookMs)} ms to the first bubble`
        );
        await until(
          () => visitOf("outcome") === "bound",
          "the visit bound to their chat"
        );
      }
    );

    // Desktop to Telegram Desktop ----------------------------------------------------------------

    await scenario(
      "desktop: the form, then the QR page's Telegram Desktop button to our first bubble in 9 taps and under 60 s",
      async () => {
        const context = await contextFor("Desktop Chrome");
        const page = await context.newPage();
        const shown = Date.now();
        await page.goto(`${webUrl}/?pass=${encodeURIComponent(pass)}`);
        const open = page.getByRole("link", {
          name: words.openTelegramDesktop,
        });
        nextNumber += 1;
        check(
          (await waysIn(page)) === 0,
          "a way into the chat before the form"
        );
        await signUp(page, `+1202555${String(1000 + nextNumber)}`);
        await open.waitFor();
        // Shown, not only present: both lines are in the page, and only the one naming what this
        // visit can open is visible. This lane's deployment has a Linq line and a bot, so both.
        check(
          (await page
            .getByText(words.noSmartphone)
            .filter({ visible: true })
            .count()) > 0 &&
            (await page
              .getByText(words.noSmartphoneTelegram)
              .filter({ visible: true })
              .count()) === 0,
          "the QR route says what it is for, naming the apps this visit can open"
        );
        const start =
          new URL((await open.getAttribute("href")) ?? "").searchParams.get(
            "start"
          ) ?? "";
        await open.click();
        nextTelegram += 1;
        const id = nextTelegram;
        await deliver(textUpdate(`/start ${start}`, { fromId: id }));
        await until(() => telegramSaid(id).length > 0, "our first bubble");
        const tookMs = (telegramSaid(id)[0]?.at ?? Date.now()) - shown;
        // The form's taps, then the button, Start, their yes and their number.
        const pageTaps = Number(visitOf("taps"));
        const taps = pageTaps + 4;
        console.log(
          `  desktop: ${String(taps)} taps, ${String(tookMs)} ms to the first bubble`
        );
        check(taps <= targets.desktop.taps, `${String(taps)} taps`);
        check(
          tookMs <= targets.desktop.firstBubbleMs,
          `${String(tookMs)} ms to the first bubble`
        );
      }
    );

    // S-29: landing to the first useful answer ----------------------------------------------------

    // One scripted first task that needs nothing connected, answered by a fake model (ON-1, KB10):
    // the time from the page's first paint to the bubble that answers it, on each path.
    const firstTask =
      "help me reply politely to this: can we move our call to friday?";
    const usefulAnswer =
      "Here's a reply: Happy to move it to Friday. What time suits you?";
    const withAnsweringModel = async (run: () => Promise<void>) => {
      const model = await startFakeOpenai();
      model.script({
        kind: "by_endpoint",
        decisions: {
          kind: "json",
          body: {
            answers: [
              { type: "choice", name: "route", choice: "chat", confidence: 1 },
              {
                type: "choice",
                name: "reaction",
                choice: "none",
                confidence: 1,
              },
            ],
          },
        },
        otherwise: { kind: "text", text: usefulAnswer },
      });
      answeringModel = model;
      try {
        await run();
      } finally {
        answeringModel = undefined;
        await model.close();
      }
    };
    const reportUseful = (path: string, tookMs: number) => {
      console.log(
        `  S-29 ${path}: ${String(tookMs)} ms to the first useful answer`
      );
      check(
        tookMs <= targets.firstUsefulMs,
        `${String(tookMs)} ms to the first useful answer on ${path}, past ${String(targets.firstUsefulMs)}`
      );
    };
    /** Telegram from a page's button through their yes and number, then the first task. */
    const usefulOnTelegram = async (
      profile: keyof typeof devices,
      linkName: string,
      path: string
    ) => {
      const context = await contextFor(profile);
      const page = await context.newPage();
      const shown = Date.now();
      await page.goto(`${webUrl}/?pass=${encodeURIComponent(pass)}`);
      const open = page.getByRole("link", { name: linkName });
      nextNumber += 1;
      const number = `+1202555${String(1000 + nextNumber)}`;
      await signUp(page, number);
      await open.waitFor();
      const start =
        new URL((await open.getAttribute("href")) ?? "").searchParams.get(
          "start"
        ) ?? "";
      check(start !== "", "the button is Telegram's own start link");
      await open.click();
      nextTelegram += 1;
      const id = nextTelegram;
      await deliver(textUpdate(`/start ${start}`, { fromId: id }));
      await until(() => telegramSaid(id).length >= 1, "the consent question");
      if (consentOffered(id)) {
        await deliver(tapUpdate(`c:${consentOptionId}`, { fromId: id }));
        await until(() => telegramSaid(id).length >= 2, "the ask for a number");
      }
      await deliver(contactUpdate(number, { fromId: id, userId: id }));
      await until(
        () => visitOf("outcome") === "bound",
        "the visit bound to their chat"
      );
      await deliver(textUpdate(firstTask, { fromId: id }));
      await until(
        () => telegramSaid(id).some(({ text }) => text.includes(usefulAnswer)),
        "the first useful answer",
        targets.firstUsefulMs
      );
      const answered = telegramSaid(id).find(({ text }) =>
        text.includes(usefulAnswer)
      );
      reportUseful(path, (answered?.at ?? Date.now()) - shown);
    };

    await scenario(
      "S-29 iphone: landing to the first useful answer on iMessage under 60 s",
      () =>
        withAnsweringModel(async () => {
          const context = await contextFor("iPhone 13");
          const page = await context.newPage();
          const shown = Date.now();
          await page.goto(`${webUrl}/?pass=${encodeURIComponent(pass)}`);
          const open = page.getByRole("link", { name: words.openImessage });
          nextNumber += 1;
          const number = `+1202555${String(1000 + nextNumber)}`;
          await signUp(page, number);
          await open.waitFor();
          const href = (await open.getAttribute("href")) ?? "";
          await open.click();
          const body = decodeURIComponent(
            /body=([^&]*)/u.exec(href)?.[1] ?? ""
          );
          const chatId = `chat-portal-useful-${String(nextNumber)}`;
          await deliverLinq(
            messageReceived({
              chatId,
              from: number,
              text: body,
              at: Date.now(),
            })
          );
          await until(() => linqSaid(chatId).length > 0, "our first bubble");
          await until(
            () => visitOf("outcome") === "bound",
            "the visit bound to their chat"
          );
          await deliverLinq(
            messageReceived({
              chatId,
              from: number,
              text: firstTask,
              at: Date.now(),
            })
          );
          await until(
            () =>
              linqSaid(chatId).some(({ text }) => text.includes(usefulAnswer)),
            "the first useful answer",
            targets.firstUsefulMs
          );
          const answered = linqSaid(chatId).find(({ text }) =>
            text.includes(usefulAnswer)
          );
          reportUseful("iPhone", (answered?.at ?? Date.now()) - shown);
        })
    );

    await scenario(
      "S-29 android: landing to the first useful answer on Telegram under 60 s",
      () =>
        withAnsweringModel(() =>
          usefulOnTelegram("Pixel 7", words.openTelegram, "Android")
        )
    );

    await scenario(
      "S-29 desktop: landing to the first useful answer on Telegram Desktop under 60 s",
      () =>
        withAnsweringModel(() =>
          usefulOnTelegram(
            "Desktop Chrome",
            words.openTelegramDesktop,
            "desktop"
          )
        )
    );

    // The beta's fallback --------------------------------------------------------------------------

    await scenario(
      'fallback: on an iPhone without iMessage, "Use Telegram" still lands, and the visit binds once',
      async () => {
        const context = await contextFor("iPhone 13");
        const page = await context.newPage();
        await page.goto(`${webUrl}/?pass=${encodeURIComponent(pass)}`);
        nextNumber += 1;
        await signUp(page, `+1202555${String(1000 + nextNumber)}`);
        const instead = page.getByRole("link", { name: words.useTelegram });
        await instead.waitFor();
        const start =
          new URL((await instead.getAttribute("href")) ?? "").searchParams.get(
            "start"
          ) ?? "";
        await instead.click();
        nextTelegram += 1;
        const id = nextTelegram;
        await deliver(textUpdate(`/start ${start}`, { fromId: id }));
        await until(() => telegramSaid(id).length >= 1, "the consent question");
        if (consentOffered(id)) {
          await deliver(tapUpdate(`c:${consentOptionId}`, { fromId: id }));
          await until(
            () => telegramSaid(id).length >= 2,
            "the ask for a number"
          );
        }
        await deliver(
          contactUpdate(`+1202555${String(1000 + nextNumber)}`, {
            fromId: id,
            userId: id,
          })
        );
        await until(
          () => visitOf("outcome") === "bound",
          "the visit bound to their chat"
        );
        check(
          sql(
            `select count(*) from portal_sessions where outcome = 'bound' and start_hash in (select start_hash from portal_sessions order by created_at desc limit 1)`
          ) === "1",
          "the visit bound more than once"
        );
        // The iMessage button's line was never their yes: they tapped Telegram (OBW6).
        check(
          visitOf("consent_wording") === "-" &&
            visitOf("terms_version") === "-" &&
            visitOf("age_attested") === "false",
          `the visit kept the iMessage line's yes for a Telegram tap: ${visitOf("consent_wording")} ${visitOf("age_attested")}`
        );
      }
    );

    // The code by text (SMS1 to SMS5, SMS10, SMS11), through the fake code sender ----------------

    await scenario(
      "code by text: the number alone, a second page's code letting the first go, a wrong try counted, the six digits from the outbox, then the chat link, whose first chat is let in on the number only by its yes under the number's mask, keeping none of it, once",
      async () => {
        const context = await contextFor("Pixel 7");
        const page = await context.newPage();
        await page.goto(`${webUrl}/?pass=${encodeURIComponent(pass)}`);
        nextNumber += 1;
        // An Australian mobile, made up: Australia has the fake code sender here.
        const number = `+6141234${String(5000 + nextNumber)}`;
        await type(page, words.numberLabel, number);
        const notice = page.locator("#code-notice");
        await notice.waitFor({ state: "visible", timeout: 10_000 });
        check(
          (await notice.innerText()).trim() === words.codeNotice,
          "the page does not say a text will be sent before it is"
        );
        const visitsBefore = sql("select count(*) from portal_sessions");
        await page.getByRole("button", { name: words.continue }).click();
        const codeField = page.getByLabel(words.codeLabel, { exact: true });
        await codeField.waitFor({ timeout: 10_000 });
        check(
          (await waysIn(page)) === 0,
          "a way into the chat before the code"
        );
        check(
          sql("select count(*) from portal_sessions") === visitsBefore,
          "a visit was kept before the number was proved"
        );
        const sentTo = () => {
          try {
            return readFileSync(join(smsOutbox, "sent.jsonl"), "utf8")
              .trim()
              .split("\n")
              .map((line) =>
                z
                  .object({
                    to: z.string(),
                    code: z.string(),
                    reference: z.string(),
                    replaces: z.string().optional(),
                  })
                  .parse(JSON.parse(line))
              )
              .filter((entry) => entry.to === number);
          } catch {
            return [];
          }
        };
        await until(() => sentTo().length === 1, "the code in the outbox");
        const code = sentTo()[0]?.code ?? "";
        // A second page for the same number, as a reload or a second tab: its code names the first
        // one's reference for the sender to let go, as a verification service needs (SMS11).
        const second = await context.newPage();
        await second.goto(`${webUrl}/?pass=${encodeURIComponent(pass)}`);
        await type(second, words.numberLabel, number);
        await second.locator("#code-notice").waitFor({ timeout: 10_000 });
        await second.getByRole("button", { name: words.continue }).click();
        await until(() => sentTo().length === 2, "the second page's code");
        check(
          sentTo()[1]?.replaces === sentTo()[0]?.reference,
          `the second code did not name the first to let go: ${JSON.stringify(sentTo())}`
        );
        await second.close();
        check(/^\d{6}$/u.test(code), `the code is six digits: ${code}`);
        // Kept only as a hash: neither the code nor the number is in the row (SMS3).
        const kept = sql(
          "select coalesce(string_agg(value, ' '), '') from verification where identifier like 'sign-up-code:%'"
        );
        check(
          kept !== "" && !kept.includes(code) && !kept.includes(number),
          "the code or the number was kept as it is"
        );
        const wrong = `${code.slice(0, 5)}${String((Number(code.at(5)) + 1) % 10)}`;
        await codeField.click();
        await codeField.pressSequentially(wrong, { delay: 5 });
        await page
          .locator("#code-line")
          .filter({ hasText: fill(words.wrongCode, { left: "4" }) })
          .waitFor({ timeout: 10_000 });
        check(
          (await waysIn(page)) === 0,
          "a way into the chat after a wrong code"
        );
        await codeField.fill("");
        await codeField.pressSequentially(code, { delay: 5 });
        const open = page.getByRole("link", { name: words.openTelegram });
        await open.waitFor({ timeout: 10_000 });
        const start =
          new URL((await open.getAttribute("href")) ?? "").searchParams.get(
            "start"
          ) ?? "";
        check(start !== "", "the right code shows Telegram's start link");
        check(
          sql(
            "select count(*) from verification where identifier like 'sign-up-code:%'"
          ) === "0",
          "the right code was not spent"
        );
        check(
          sql(
            "select count(*) from verification where identifier like 'sign-up-proof:%'"
          ) === "1",
          "the proved number does not wait beside the link"
        );
        await open.click();
        nextTelegram += 1;
        const id = nextTelegram;
        const calls = modelCalls.length;
        await deliver(textUpdate(`/start ${start}`, { fromId: id }));
        await until(() => telegramSaid(id).length >= 1, "the consent question");
        // Only their yes, under words that name the number, masked, so whoever opened the link
        // sees whose it is; its button carries the proof's tag (SMS10).
        const provedYes = (chat: number) =>
          /"callback_data":"(?<data>c:consent\.proved:[0-9a-f]{16})"/u.exec(
            JSON.stringify(
              telegram.calls
                .filter(
                  (call) =>
                    call.method === "sendMessage" &&
                    call.params.chat_id === String(chat)
                )
                .map((call) => call.params.reply_markup ?? "")
            )
          )?.groups?.data;
        const asked = provedYes(id);
        check(
          asked !== undefined && !consentOffered(id),
          "a proved number was not asked its yes alone, under its own button"
        );
        check(
          telegramSaid(id).some((said) =>
            said.text.includes(
              `You confirmed ${maskedNumber(number)} with the code.`
            )
          ),
          `the yes's words did not name the number, masked: ${JSON.stringify(telegramSaid(id))}`
        );
        check(
          !telegramSaid(id).some((said) => said.text.includes(number)),
          "the number was said in the clear"
        );
        check(
          modelCalls.length === calls,
          "a model was asked before their yes"
        );
        await deliver(tapUpdate(asked ?? "", { fromId: id }));
        // In on the number, which is not kept as the chat's own: its method says how it came.
        const identityOf = (chat: number) =>
          sql(
            `select coalesce(max(method), '-') || ':' || coalesce(max(phone_e164), '-') || ':' || coalesce(max(market), '-') from channel_identities where channel = 'telegram' and external_id = '${String(chat)}'`
          );
        await until(
          () => identityOf(id) === "page_code:-:au",
          "their chat in, on the number the page proved, keeping none of it"
        );
        // The name Telegram shows, kept from the consent tap that admitted them, as the page's
        // "Telegram will show your name" says (FI3), and the chat's asks set for someone new (SMS7).
        const profileOf = (chat: number) =>
          sql(
            `select coalesce(max(call_name), '-') || ':' || coalesce(max(call_name_source), '-') || ':' || count(get_to_know_from)::text from channel_profiles where channel = 'telegram' and external_id = '${String(chat)}'`
          );
        await until(
          () => profileOf(id) === "Test:channel:1",
          "the name their channel shows, and the chat's asks set for them"
        );
        check(
          !telegram.calls.some(
            (call) =>
              call.params.chat_id === String(id) &&
              JSON.stringify(call.params.reply_markup ?? "").includes(
                "request_contact"
              )
          ),
          "a proved number was asked for again by the share-number button"
        );
        await until(
          () => visitOf("outcome") === "bound",
          "the visit bound to their chat"
        );
        check(
          sql(
            "select count(*) from verification where identifier like 'sign-up-proof:%'"
          ) === "0",
          "the proof was not taken once"
        );
        // The same link from another chat: the proof is gone, so nothing binds it to that number.
        nextTelegram += 1;
        const other = nextTelegram;
        await deliver(textUpdate(`/start ${start}`, { fromId: other }));
        await until(
          () => telegramSaid(other).length >= 1,
          "the second chat's first bubble"
        );
        check(
          provedYes(other) === undefined,
          "a second chat was asked about the first chat's proved number"
        );
        if (consentOffered(other)) {
          await deliver(tapUpdate(`c:${consentOptionId}`, { fromId: other }));
        }
        await sleep(2000);
        check(
          identityOf(other) === "-:-:-",
          `a second chat took the proved number: ${identityOf(other)}`
        );
      }
    );

    // The landing page at a phone's width, and its QR codes (B6; decisions TV1, TV2) ------------

    await scenario(
      "phone width: the landing fits an iPhone, a Pixel and a small Android in light and in dark, each with its own way in",
      async () => {
        for (const profile of ["iPhone 13", "Pixel 7", "Galaxy S8"] as const) {
          for (const colorScheme of ["light", "dark"] as const) {
            /* oxlint-disable eslint/no-await-in-loop -- One device and theme at a time. */
            const page = await (
              await contextFor(profile, colorScheme)
            ).newPage();
            await page.goto(`${webUrl}/?pass=${encodeURIComponent(pass)}`);
            // The form as it first paints, and then the way in it gives (OBW1).
            const form = await page.evaluate(() => ({
              scroll: document.documentElement.scrollWidth,
              width: window.innerWidth,
            }));
            check(
              form.scroll <= form.width,
              `${profile} in ${colorScheme}'s form scrolls sideways: ${String(form.scroll)} past ${String(form.width)}`
            );
            await signUp(page, "+12025551177");
            await page
              .getByRole("link", {
                name:
                  profile === "iPhone 13"
                    ? words.openImessage
                    : words.openTelegram,
                exact: true,
              })
              .waitFor();
            const layout = await page.evaluate(() => ({
              scroll: document.documentElement.scrollWidth,
              width: window.innerWidth,
              background: getComputedStyle(document.body).backgroundColor,
            }));
            await page.screenshot({
              path: join(
                scratch,
                `landing-${profile.replaceAll(" ", "-")}-${colorScheme}.png`
              ),
              fullPage: true,
            });
            /* oxlint-enable eslint/no-await-in-loop */
            console.log(
              `  ${profile}, ${colorScheme}: ${String(layout.scroll)} of ${String(layout.width)} px wide, background ${layout.background}`
            );
            check(
              layout.scroll <= layout.width,
              `${profile} in ${colorScheme} scrolls sideways: ${String(layout.scroll)} past ${String(layout.width)}`
            );
            check(
              // The world's ground in each theme (FCS20, `worldColours`), as the browser says it.
              layout.background === rgbOf(worldColours[colorScheme].ground),
              `${profile} in ${colorScheme} is not in its theme: ${layout.background}`
            );
          }
        }
      }
    );

    await scenario(
      "qr: a computer shows both QR codes once the form is whole, each read back by our own reader as the link the visit was given",
      async () => {
        const page = await (await contextFor("Desktop Chrome")).newPage();
        await page.goto(`${webUrl}/?pass=${encodeURIComponent(pass)}`);
        const desktop = page.getByRole("link", {
          name: words.openTelegramDesktop,
        });
        await page
          .getByLabel(words.numberLabel, { exact: true })
          .last()
          .waitFor();
        check((await waysIn(page)) === 0, "a QR code before the form");
        await signUp(page, "+12025551178");
        await desktop.waitFor();
        await page.locator("#qr-codes svg").nth(1).waitFor();
        // Read once the codes have arrived: a picture taken mid-fade is too pale to read (FCV14).
        await settled(page);
        /** A code as Chromium drew it, through our own reader (`core/commerce/qr`). */
        const readDrawn = async (app: "imessage" | "telegram") => {
          const png = await page
            .locator(`#qr-codes svg[data-app="${app}"]`)
            .screenshot();
          const { data, info } = await sharp(png)
            .greyscale()
            .raw()
            .toBuffer({ resolveWithObject: true });
          return readQrCode({
            width: info.width,
            height: info.height,
            dark: (x, y) =>
              x >= 0 &&
              y >= 0 &&
              x < info.width &&
              y < info.height &&
              (data[y * info.width + x] ?? 255) < 128,
          });
        };
        const href = (await desktop.getAttribute("href")) ?? "";
        const textLine = await page.locator("#qr-text").innerText();
        const ref =
          textLine.split(" ").find((word) => /^[A-Z0-9]{6}$/u.test(word)) ?? "";
        const telegramRead = await readDrawn("telegram");
        const imessageRead = await readDrawn("imessage");
        console.log(
          `  qr: Android ${String(telegramRead)}; iPhone ${String(imessageRead)}`
        );
        check(
          telegramRead === href && href.startsWith("https://t.me/"),
          `the Android code reads ${String(telegramRead)}, the button opens ${href}`
        );
        check(
          imessageRead ===
            `SMSTO:${fakeLine}:${fill(words.firstMessage, { ref })}`,
          `the iPhone code reads ${String(imessageRead)}, with ref ${ref}`
        );
      }
    );

    // Every gate state ---------------------------------------------------------------------------

    await scenario(
      "gates: an open market, one at internal without the team's pass, a country nobody serves, and a number that is not one each show their own line, and only the open one a button",
      async () => {
        // Every device asks the number since OBW1; an iPhone's page reads the gates, a new phone each
        // time, since a pass the page was opened with is remembered for the tab (design 1.6).
        let iphone = await (await contextFor("iPhone 13")).newPage();
        const lineOf = async (address: string, typed: string) => {
          iphone = await (await contextFor("iPhone 13")).newPage();
          await iphone.goto(address);
          const field = iphone
            .getByLabel(words.numberLabel, { exact: true })
            .last();
          await field.waitFor();
          await field.click();
          await field.pressSequentially(typed, { delay: 5 });
          await sleep(1500);
          return (
            await iphone.locator("[aria-live=polite]").first().innerText()
          ).trim();
        };
        const withPass = `${webUrl}/?pass=${encodeURIComponent(pass)}`;
        const open = await lineOf(withPass, "+12025551199");
        check(
          (await waysIn(iphone)) === 0,
          `an open market showed its button before the form: ${open}`
        );
        await iphone.getByRole("button", { name: words.continue }).click();
        await iphone
          .getByRole("link", { name: words.openImessage })
          .waitFor({ timeout: 10_000 })
          .catch(() => undefined);
        check(
          (await iphone
            .getByRole("link", { name: words.openImessage })
            .count()) > 0,
          `an open market has its button once the form is whole: ${open}`
        );
        const closed = await lineOf(`${webUrl}/`, "+12025551198");
        check(
          [
            fill(words.waitlist, { country: "United States" }),
            words.held,
            words.denied,
          ].some((line) =>
            closed.includes(line.split("{{")[0]?.trim() ?? line)
          ),
          `a market at internal shows the public its closed line: ${closed}`
        );
        check(
          (await iphone
            .getByRole("link", { name: words.openImessage })
            .count()) === 0,
          "a closed market offered the way in"
        );
        const nobody = await lineOf(withPass, "+442079460958");
        check(
          [
            words.held,
            words.denied,
            fill(words.waitlist, { country: "United Kingdom" }),
          ].some((line) =>
            nobody.includes(line.split("{{")[0]?.trim() ?? line)
          ),
          `a country nobody serves is held: ${nobody}`
        );
        const wrong = await lineOf(withPass, "+1555");
        check(
          wrong.includes(words.invalid),
          `a number that is not one says so: ${wrong}`
        );
      }
    );

    // The founders' private-window check (OBW1, OBW2) ----------------------------------------------

    await scenario(
      "incognito: with no pass, every device asks the number alone before any chat link, QR code or deep link, and a market not open to them ends on the waitlist, with the email they add beside the box",
      async () => {
        for (const profile of [
          "iPhone 13",
          "Pixel 7",
          "Desktop Chrome",
        ] as const) {
          /* oxlint-disable eslint/no-await-in-loop -- One device at a time, each a fresh context. */
          const page = await (await contextFor(profile)).newPage();
          await page.goto(`${webUrl}/`);
          const numberField = page
            .getByLabel(words.numberLabel, { exact: true })
            .last();
          await numberField.waitFor();
          // The number alone (SMS1): no name field at all, and the optional email only with the box.
          check(
            (await numberField.isVisible()) &&
              (await page.locator("#portal-name").count()) === 0 &&
              !(await page
                .getByLabel(words.emailOptionalLabel, { exact: true })
                .isVisible()),
            `${profile}: the page asks more than the number`
          );
          check(
            (await waysIn(page)) === 0,
            `${profile}: a way into the chat on load`
          );
          // First paint (OB-1): no waitlist, invite-only or full line from the device's guess
          // before any number is typed; the waitlist is told after details.
          check(
            !(await page.locator("#line").isVisible()),
            `${profile}: a not-yet line on first paint: ${await page.locator("#line").innerText()}`
          );
          await page.getByRole("button", { name: words.continue }).click();
          check(
            (await waysIn(page)) === 0,
            `${profile}: a way into the chat with nothing typed`
          );
          nextNumber += 1;
          const number = `+1202555${String(3000 + nextNumber)}`;
          const visits = sql("select count(*) from portal_sessions");
          const listed = Number(
            sql(
              "select count(*) from waitlist_entries where sealed_email is not null"
            )
          );
          await signUp(page, number);
          await page.getByText(words.needsConsent).waitFor({ timeout: 10_000 });
          check(
            (await waysIn(page)) === 0,
            `${profile}: a way into the chat before the box`
          );
          await page.locator("#portal-consent").check();
          await type(
            page,
            words.emailOptionalLabel,
            `dhruv${String(nextNumber)}@example.com`
          );
          await page.getByRole("button", { name: words.continue }).click();
          await page
            .locator("#done-text")
            .filter({ hasText: words.joinedListEmail })
            .waitFor({ timeout: 10_000 });
          check(
            (await page.locator("#done-text").innerText()) ===
              words.joinedListEmail,
            `${profile}: the page did not say they are on the waitlist`
          );
          check(
            (await waysIn(page)) === 0,
            `${profile}: a way into the chat once on the waitlist`
          );
          check(
            Number(
              sql(
                "select count(*) from waitlist_entries where sealed_email is not null"
              )
            ) ===
              listed + 1,
            `${profile}: the number and its email were not put on the list`
          );
          check(
            sql("select count(*) from portal_sessions") === visits,
            `${profile}: a visit was kept for a market not open to them`
          );
          /* oxlint-enable eslint/no-await-in-loop */
        }
      }
    );

    // Expiry -------------------------------------------------------------------------------------

    await scenario(
      "expiry: a visit past its 30 minutes binds nothing, and their chat starts as anyone's does",
      async () => {
        const context = await contextFor("Pixel 7");
        const page = await context.newPage();
        await page.goto(`${webUrl}/?pass=${encodeURIComponent(pass)}`);
        const open = page.getByRole("link", { name: words.openTelegram });
        const before = Number(sql("select count(*) from portal_sessions"));
        nextNumber += 1;
        await signUp(page, `+1202555${String(1000 + nextNumber)}`);
        await open.waitFor();
        const start =
          new URL((await open.getAttribute("href")) ?? "").searchParams.get(
            "start"
          ) ?? "";
        await until(
          () => Number(sql("select count(*) from portal_sessions")) > before,
          "the form kept"
        );
        await open.click();
        const visit = sql(
          "select id from portal_sessions order by created_at desc limit 1"
        );
        sql(
          `update portal_sessions set created_at = now() - interval '40 minutes', viewed_at = now() - interval '40 minutes', expires_at = now() - interval '10 minutes' where id = '${visit}'`
        );
        const outcomeOf = () =>
          sql(
            `select coalesce(outcome, '-') from portal_sessions where id = '${visit}'`
          );
        nextTelegram += 1;
        const id = nextTelegram;
        await deliver(textUpdate(`/start ${start}`, { fromId: id }));
        await until(() => telegramSaid(id).length > 0, "a first bubble");
        await sleep(1500);
        check(
          outcomeOf() !== "bound",
          `an expired visit was bound: ${outcomeOf()}`
        );
        check(
          !(telegramSaid(id)[0]?.text ?? "").startsWith("Hi Yash"),
          "an expired visit's name still reached the chat"
        );
      }
    );

    // The web account (the face round, FCO1 to FCO12) ------------------------------------------

    await scenario(
      "web account: from the sign-up page to signed in with a code from their chat, Google connected, shown, disconnected and signed out",
      async () => {
        // A person who already chats: Start, their yes and their number, as on Android.
        nextTelegram += 1;
        const id = nextTelegram;
        nextNumber += 1;
        const number = `+1202555${String(1000 + nextNumber)}`;
        await deliver(textUpdate("/start", { fromId: id }));
        await until(() => telegramSaid(id).length >= 1, "the consent question");
        if (consentOffered(id)) {
          await deliver(tapUpdate(`c:${consentOptionId}`, { fromId: id }));
          await until(() => telegramSaid(id).length >= 2, "the number ask");
        }
        await deliver(contactUpdate(number, { fromId: id, userId: id }));
        await until(
          () =>
            sql(
              `select count(*) from channel_onboarding where channel = 'telegram' and stage = 'admitted'`
            ) !== "0" &&
            sql(
              `select count(*) from channel_identities where external_id = '${String(id)}' and phone_e164 = '${number}' and phone_verified_at is not null`
            ) === "1",
          "them admitted, their number proven"
        );
        const user = sql(
          `select user_id from channel_identities where external_id = '${String(id)}'`
        );
        const codesSent = () =>
          telegramSaid(id).filter(({ text }) => text.includes("sign-in code"));

        // Screens, at a computer's width and a phone's, in daylight and at dusk (FCO12).
        const shoot = async (page: Page, name: string) => {
          if (shotsDir === undefined) return;
          for (const [width, height] of [
            [1440, 900],
            [390, 844],
          ] as const) {
            for (const scheme of ["light", "dark"] as const) {
              // oxlint-disable-next-line eslint/no-await-in-loop -- One picture after another.
              await page.setViewportSize({ width, height });
              // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
              await page.emulateMedia({ colorScheme: scheme });
              // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
              await sleep(1200);
              // One left edge (WEB-5): the heading starts where the mark does, at either width.
              // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
              const edges = await page.evaluate(() => ({
                // The short pages' mark, or the React frame's (the vault and memory, WD1).
                mark: document
                  .querySelector("svg.mark, svg.world-mark")
                  ?.getBoundingClientRect().left,
                heading: document
                  .querySelector("main h1")
                  ?.getBoundingClientRect().left,
              }));
              check(
                edges.mark !== undefined &&
                  edges.heading !== undefined &&
                  Math.abs(edges.mark - edges.heading) <= 1,
                `${name} at ${String(width)}: the heading's left edge ${String(edges.heading)} is not the mark's ${String(edges.mark)}`
              );
              // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
              await page.screenshot({
                path: join(shotsDir, `${name}-${String(width)}-${scheme}.png`),
                fullPage: true,
              });
            }
          }
          await page.setViewportSize({ width: 1440, height: 900 });
          await page.emulateMedia({ colorScheme: "light" });
        };
        let declineNext = false;
        const desktop = async () => {
          const context = await contextFor("Desktop Chrome");
          await context.setExtraHTTPHeaders({ "accept-language": "en-US" });
          // Nothing of the browser's ever reaches Google itself.
          await context.route(/^https:\/\/[^/]*google\.com\//u, (route) =>
            route.abort("aborted")
          );
          // Google's own consent screen, as the fake agrees on it. A browser follows our redirect
          // to Google by itself, where a route cannot catch it, so the press of Continue is
          // caught instead: our answer's address is read and the fake's return goes back.
          await context.route(
            /\/connect\/link\/[A-Za-z0-9_-]+$/u,
            async (route) => {
              if (route.request().method() !== "POST") {
                await route.continue();
                return;
              }
              // This process resolves no made-up name: the same request, at the web's own port,
              // with the browser's own headers (its cookie and its origin among them).
              const request = route.request();
              const answer = await route.fetch({
                url: request.url().replace(webUrl, webLoopback),
                headers: await request.allHeaders(),
                maxRedirects: 0,
              });
              const asked = answer.headers().location ?? "";
              const redirect = asked.startsWith("https://accounts.google.com/")
                ? new URL(asked).searchParams.get("redirect_uri")
                : null;
              if (redirect === null || redirect === "") {
                await route.fulfill({ response: answer });
                return;
              }
              const agreed = fakeGoogle.consent(asked, String(id));
              const back = new URL(redirect);
              if (declineNext) {
                declineNext = false;
                back.searchParams.set("error", "access_denied");
              } else {
                back.searchParams.set("code", agreed.code);
              }
              back.searchParams.set("state", agreed.state);
              // The press's own cookie goes to the browser with it, as our answer gave it: the
              // return finishes only in the browser that pressed (OIB6).
              const pressed = answer.headers()["set-cookie"];
              await route.fulfill({
                status: 303,
                headers:
                  pressed === undefined
                    ? { location: back.href }
                    : { location: back.href, "set-cookie": pressed },
              });
            }
          );
          return context;
        };

        // A form from another site is refused, and nothing personal shows before sign-in.
        const crossSite = await fetch(`${webLoopback}/account/signin`, {
          method: "POST",
          redirect: "manual",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            origin: "https://elsewhere.example",
            "sec-fetch-site": "cross-site",
          },
          body: new URLSearchParams({ number }).toString(),
        });
        await crossSite.body?.cancel();
        check(
          crossSite.status === 403,
          `a cross-site form got ${String(crossSite.status)}`
        );
        const anonymous = await fetch(`${webLoopback}/account`, {
          redirect: "manual",
        });
        await anonymous.body?.cancel();
        check(
          anonymous.status === 303 &&
            anonymous.headers.get("location") === "/account/signin",
          "the account page opened with no session"
        );
        const signInPage = await fetch(`${webLoopback}/account/signin`);
        const policy = signInPage.headers.get("content-security-policy") ?? "";
        await signInPage.body?.cancel();
        check(
          policy.includes("frame-ancestors 'none'") &&
            policy.includes("form-action 'self'") &&
            signInPage.headers.get("x-frame-options") === "DENY" &&
            signInPage.headers.get("cache-control") ===
              "no-store, no-transform",
          `the sign-in page's headers: ${policy}`
        );

        // A number with no account is answered exactly as theirs is, and no chat hears of it.
        const ask = async (typed: string) => {
          const response = await fetch(`${webLoopback}/account/signin`, {
            method: "POST",
            redirect: "manual",
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              origin: webUrl,
              "sec-fetch-site": "same-origin",
              "accept-language": "en-US",
            },
            body: new URLSearchParams({ number: typed }).toString(),
          });
          const page = await response.text();
          return {
            status: response.status,
            location: response.headers.get("location"),
            cookie: (response.headers.get("set-cookie") ?? "").replace(
              /sign_in_attempt=[^;]*/u,
              "sign_in_attempt=…"
            ),
            page,
          };
        };
        const sentBefore = telegram.calls.length;
        const stranger = await ask("+12025550188");
        check(
          stranger.status === 303 && stranger.location === "/account/code",
          `a number with no account: ${String(stranger.status)} ${String(stranger.location)}`
        );
        check(
          /HttpOnly/iu.test(stranger.cookie) &&
            /SameSite=Strict/iu.test(stranger.cookie) &&
            /Path=\/account/iu.test(stranger.cookie),
          `the attempt's cookie: ${stranger.cookie}`
        );

        // From the sign-up page's own link, as a person finds it.
        const context = await desktop();
        const page = await context.newPage();
        await page.goto(`${webUrl}/?pass=${encodeURIComponent(pass)}`);
        await page.getByRole("link", { name: accountCopy.signInLink }).click();
        await page.waitForURL(/\/account\/signin$/u);
        await shoot(page, "signin");
        await type(page, accountCopy.numberLabel, "202 55");
        await page.getByRole("button", { name: accountCopy.sendCode }).click();
        await page.getByRole("alert").waitFor();
        await shoot(page, "signin-invalid");
        await page
          .getByLabel(accountCopy.numberLabel, { exact: true })
          .fill("");
        await type(page, accountCopy.numberLabel, number);
        await page.getByRole("button", { name: accountCopy.sendCode }).click();
        await page.waitForURL(/\/account\/code$/u);
        check(
          stranger.location === new URL(page.url()).pathname,
          "theirs and a stranger's number landed on different pages"
        );
        await until(() => codesSent().length === 1, "the code in their chat");
        check(
          !telegram.calls
            .slice(sentBefore)
            .some(
              (call) =>
                call.method === "sendMessage" &&
                call.params.chat_id !== String(id)
            ),
          "a code went to a chat that is not theirs"
        );
        const code = codeOf(codesSent()[0]?.text ?? "");
        check(/^\d{6}$/u.test(code), `the code: ${codesSent()[0]?.text ?? ""}`);
        await shoot(page, "code");
        const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
        await type(page, accountCopy.codeLabel, wrong);
        await page.getByRole("button", { name: accountCopy.signIn }).click();
        await page.getByRole("alert").waitFor();
        await shoot(page, "code-wrong");
        const attempt =
          (await context.cookies()).find(
            (cookie) => cookie.name === "sign_in_attempt"
          )?.value ?? "";
        await type(page, accountCopy.codeLabel, code);
        await page.getByRole("button", { name: accountCopy.signIn }).click();
        await page.waitForURL(/\/account\/welcome$/u);
        await shoot(page, "welcome");
        const cookies = await context.cookies();
        const sessionCookie = cookies.find((cookie) =>
          cookie.name.endsWith("session_token")
        );
        check(
          sessionCookie?.httpOnly === true && sessionCookie.sameSite === "Lax",
          `the session cookie: ${JSON.stringify({ httpOnly: sessionCookie?.httpOnly, sameSite: sessionCookie?.sameSite })}`
        );
        check(
          !cookies.some((cookie) => cookie.name === "sign_in_attempt"),
          "the attempt's cookie outlived the sign-in"
        );
        // The same code again, from the same browser's attempt, has run out.
        const reused = await fetch(`${webLoopback}/account/code`, {
          method: "POST",
          redirect: "manual",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            origin: webUrl,
            cookie: `sign_in_attempt=${attempt}`,
          },
          body: new URLSearchParams({ code }).toString(),
        });
        const reusedPage = await reused.text();
        check(
          reused.status === 410 && reusedPage.includes(accountCopy.goneHeading),
          `a used code answered ${String(reused.status)}`
        );

        // Connect Google from the welcome, by the connect link's own page and Google's screen.
        await page
          .getByRole("button", { name: accountCopy.connectGoogle })
          .click();
        await page.waitForURL(/\/connect\/link\//u);
        await shoot(page, "connect-start");
        await page.getByRole("button", { name: /Continue/u }).click();
        await page.waitForURL(/\/account\?done=connected/u);
        await page.getByRole("status").waitFor();
        await shoot(page, "account-connected");
        check(
          sql(
            `select count(*) from connector_accounts where user_id = '${user}' and provider = 'google'`
          ) === "1",
          "Google was not saved as theirs"
        );
        // What is connected, among the one Connections list's rows (ACW2): what they hold and what
        // they may connect are one list, each row marked by its state.
        const connected = page.locator(
          '.list[aria-labelledby="connections"] li[data-state="connected"]'
        );
        check(
          (await connected.count()) === 1 &&
            (await connected.locator(".name").innerText()).startsWith("Google"),
          "the account page does not list Google as connected"
        );
        // The one page's groups, in order (ACW1 to ACW9), and its number masked, never in full.
        const groups = await page
          .locator("h2.label")
          .evaluateAll((headings) => headings.map((heading) => heading.id));
        check(
          ["details", "connections", "privacy", "manage"].every((group) =>
            groups.includes(group)
          ) && !(await page.content()).includes(number),
          `the account page's groups: ${groups.join(",")}`
        );
        await shoot(page, "account-one-page");

        // Their name, changed on the page, is kept as their own words (ACW3).
        await page.getByRole("link", { name: /Change Name|Add Name/u }).click();
        await page.waitForURL(/\/account\/name$/u);
        // The field holds the name they gave the sign-up page; they replace it.
        await page
          .getByLabel(accountCopy.nameLabel, { exact: true })
          .fill("Ana María");
        await page.getByRole("button", { name: accountCopy.save }).click();
        await page.waitForURL(/\/account\?done=name$/u);
        check(
          sql(
            `select call_name || ':' || call_name_source from channel_profiles where external_id = '${String(id)}'`
          ) === "Ana María:stated",
          "the name changed on the page was not kept as their own words"
        );

        // Deleting the account asks, sends a code for that alone to their chat, and a wrong
        // code deletes nothing (ACW5); the erasure a right code opens is the routes' tests'.
        await page.getByRole("link", { name: /Delete your account/u }).click();
        await page.waitForURL(/\/account\/delete$/u);
        await shoot(page, "delete");
        await page
          .getByRole("button", { name: accountCopy.deleteSendCode })
          .click();
        await page.waitForURL(/\/account\/delete\/code$/u);
        await until(
          () =>
            telegramSaid(id).some(({ text }) =>
              text.includes("code to delete your")
            ),
          "a delete code in their chat"
        );
        await type(page, accountCopy.codeLabel, "000000");
        await page
          .getByRole("button", { name: accountCopy.deleteButton })
          .click();
        await page.getByRole("alert").waitFor();
        check(
          sql(
            `select count(*) from rights_requests where user_id = '${user}' and kind = 'erase'`
          ) === "0",
          "a wrong code opened an erasure"
        );
        await page.getByRole("link", { name: accountCopy.keepAccount }).click();
        await page.waitForURL(/\/account$/u);

        // Disconnect asks, says it deletes, and does.
        await page.getByRole("link", { name: /Disconnect/u }).click();
        await page.waitForURL(/\/account\/disconnect\?/u);
        await shoot(page, "disconnect");
        await page
          .getByRole("button", { name: accountCopy.disconnectButton })
          .click();
        await page.waitForURL(/\/account\?done=disconnected/u);
        await shoot(page, "account-disconnected");
        await until(
          () =>
            sql(
              `select count(*) from connector_accounts where user_id = '${user}'`
            ) === "0",
          "the account deleted"
        );
        check(
          fakeGoogle.world.revoked.length > 0,
          "Google's access was not taken back"
        );

        // Declined at Google: nothing kept, and the account says so.
        declineNext = true;
        await page
          .getByRole("button", { name: accountCopy.connectGoogle })
          .click();
        await page.getByRole("button", { name: /Continue/u }).click();
        await page.waitForURL(/\/account\?done=declined/u);
        await shoot(page, "account-declined");

        // The web's four places (WD1 to WD7): the dock on every signed-in page with its place
        // marked, clear of the last row; People with its link to connect, renewed by its form;
        // Invites saying why there is none for someone who is not a founder; a form from another
        // origin refused; and, below, Log out from the menu ending every session.
        // `place` undefined: a page the menu holds (memory), where no place is marked.
        const dockOn = async (path: string, place: string | undefined) => {
          await page.goto(`${webUrl}${path}`);
          const dock = page.getByRole("navigation", {
            name: placesCopy.dock.label,
          });
          await dock.waitFor();
          const names = await dock
            .getByRole("link")
            .evaluateAll((links) =>
              links.map((link) => link.textContent.trim())
            );
          check(
            names.join(",") === Object.values(placesCopy.dock.places).join(","),
            `the dock on ${path}: ${names.join(",")}`
          );
          if (place === undefined) {
            const anyMarked = await dock.locator("a[aria-current]").count();
            check(anyMarked === 0, `${path} marks ${String(anyMarked)} places`);
          } else {
            const marked = await dock
              .locator('a[aria-current="page"]')
              .innerText();
            check(marked.trim() === place, `${path} marks ${marked}`);
          }
          for (const width of [1440, 390]) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- One width after the other.
            await page.setViewportSize({
              width,
              height: width === 390 ? 844 : 900,
            });
            // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
            const clear = await page.evaluate(() => {
              window.scrollTo(0, document.documentElement.scrollHeight);
              // The short pages' dock and foot, or the React frame's.
              const bar = document
                .querySelector(".dock ul, .world-dock ul")
                ?.getBoundingClientRect();
              const last = document
                .querySelector(".foot, .world-foot")
                ?.getBoundingClientRect();
              return {
                covered:
                  bar === undefined ||
                  last === undefined ||
                  last.bottom > bar.top,
                wide: document.documentElement.scrollWidth > window.innerWidth,
              };
            });
            check(
              !clear.covered,
              `the dock covers the last row of ${path} at ${String(width)}`
            );
            check(!clear.wide, `${path} scrolls sideways at ${String(width)}`);
          }
        };
        await dockOn("/account", placesCopy.dock.places.settings);
        await dockOn("/account/people", placesCopy.dock.places.people);
        await shoot(page, "people");
        const linkField = page.locator("#connect-link");
        if ((await linkField.count()) === 1) {
          const before = await linkField.inputValue();
          check(
            /pc-[a-z0-9]{12}/u.test(before),
            `the link to connect: ${before}`
          );
          check(
            (await linkField.inputValue()) === before,
            "the link to connect changed on its own"
          );
          await page
            .getByRole("button", { name: placesCopy.people.newLink })
            .click();
          await page.waitForURL(/\/account\/people\?done=link$/u);
          await page.getByRole("status").waitFor();
          const after = await page.locator("#connect-link").inputValue();
          check(after !== before, "a new link to connect is the old one");
          check(
            sql(
              `select count(*) from verification where identifier like 'personal-link:connect:%' and value::jsonb ->> 'userId' = '${user}'`
            ) === "1",
            "more than one link to connect is kept for them"
          );
          await shoot(page, "people-new-link");
        } else {
          await page.getByText(placesCopy.people.peopleOff).waitFor();
        }
        const foreign = await fetch(`${webLoopback}/account/people/link`, {
          method: "POST",
          redirect: "manual",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            origin: "https://elsewhere.example",
            cookie: (await context.cookies())
              .map((each) => `${each.name}=${each.value}`)
              .join("; "),
          },
          body: "",
        });
        check(
          foreign.status === 403,
          `a form from another origin answered ${String(foreign.status)}`
        );
        await dockOn("/account/invites", placesCopy.dock.places.invites);
        const inviteField = page.locator("#invite-link");
        if ((await inviteField.count()) === 1) {
          // A founder (this lane lists them): their link and its count. Then friends open it with
          // no team pass: one in the US, which stands at internal here but holds no places (no
          // `beta.inviteCap`), is refused as `beta accept` would refuse them, with no way in and
          // nothing written; two in Australia, at internal with places, find the market open where
          // it would be the waitlist, and the form alone writes nothing for either (a typed number
          // is anyone's). Australia texts a code in this lane (SMS1), so the one whose six digits
          // prove the number they typed, and whose own chat then says yes to it (SMS10), takes one
          // place, spent at once, counted and on the ledger (WD6, WD9, WD18, REL18-4). Then Make a
          // new link.
          const link = await inviteField.inputValue();
          check(
            link.startsWith(`${webUrl}/i/inv-`) &&
              /\/i\/inv-[a-z0-9]{12}$/u.test(link),
            `the invite link: ${link}`
          );
          await page
            .getByText(placesLeft(webPlaces.invitesEach), { exact: true })
            .waitFor();
          await shoot(page, "invites");
          const friendsWritten = () =>
            sql(
              `select count(*) from beta_invites where issued_by like 'friends:%'`
            );
          const refusedContext = await desktop();
          const refused = await refusedContext.newPage();
          await refused.goto(link);
          nextNumber += 1;
          await signUp(refused, `+1202555${String(7000 + nextNumber)}`);
          await refused.getByRole("button", { name: words.continue }).waitFor();
          await sleep(1500);
          check(
            (await waysIn(refused)) === 0,
            "a friend in a market with no places was shown a way in"
          );
          check(
            friendsWritten() === "0",
            "a place was written for a friend in a market with no places"
          );
          await refusedContext.close();
          // A number typed and never proven, as a script would send: the code step, no way in
          // before the six digits (SMS1), and no place.
          const typedContext = await desktop();
          const typed = await typedContext.newPage();
          await typed.goto(link);
          nextNumber += 1;
          await signUp(typed, `+61412${String(300000 + nextNumber)}`);
          await typed
            .getByLabel(words.codeLabel, { exact: true })
            .waitFor({ timeout: 10_000 });
          check(
            (await waysIn(typed)) === 0,
            "a way into the chat for a number typed and never proven"
          );
          await typedContext.close();
          const friendContext = await desktop();
          const friend = await friendContext.newPage();
          await friend.goto(link);
          nextNumber += 1;
          const friendNumber = `+61412${String(300000 + nextNumber)}`;
          await signUp(friend, friendNumber);
          // Their six digits, read back from the fake sender's outbox as their phone would show
          // them, prove the number on the visit that carries the link.
          const friendCodeField = friend.getByLabel(words.codeLabel, {
            exact: true,
          });
          await friendCodeField.waitFor({ timeout: 10_000 });
          const friendCode = () => {
            try {
              return readFileSync(join(smsOutbox, "sent.jsonl"), "utf8")
                .trim()
                .split("\n")
                .map((line) =>
                  z
                    .object({ to: z.string(), code: z.string() })
                    .parse(JSON.parse(line))
                )
                .findLast((entry) => entry.to === friendNumber)?.code;
            } catch {
              return undefined;
            }
          };
          await until(
            () => friendCode() !== undefined,
            "the friend's code in the outbox"
          );
          await friendCodeField.pressSequentially(friendCode() ?? "", {
            delay: 5,
          });
          const open = friend.getByRole("link", {
            name: words.openTelegramDesktop,
          });
          await open.waitFor({ timeout: 10_000 });
          check(
            friendsWritten() === "0",
            "the form wrote a place before any chat proved the number"
          );
          // The friend's own chat: the start link the code opened, and their yes to the number.
          const start =
            new URL((await open.getAttribute("href")) ?? "").searchParams.get(
              "start"
            ) ?? "";
          await friendContext.close();
          // Not one of `founderTelegrams` (9601 to 9620), whom this lane lets in as founders: a
          // friend is someone the market would turn away without the place their link gives.
          const friendChat = 9_800 + nextNumber;
          check(
            !founderTelegrams.includes(friendChat),
            `the friend's chat ${String(friendChat)} is a founder's`
          );
          await deliver(textUpdate(`/start ${start}`, { fromId: friendChat }));
          await until(
            () => telegramSaid(friendChat).length > 0,
            "the friend's first bubble"
          );
          // The code proved the number, so their chat is asked only its yes, under words naming
          // the number masked, on that proof's own button (SMS10); the yes takes the proof, and
          // with it the place the link holds for that number (WD18).
          const provedYes =
            /"callback_data":"(?<data>c:consent\.proved:[0-9a-f]{16})"/u.exec(
              JSON.stringify(
                telegram.calls
                  .filter(
                    (call) =>
                      call.method === "sendMessage" &&
                      call.params.chat_id === String(friendChat)
                  )
                  .map((call) => call.params.reply_markup ?? "")
              )
            )?.groups?.data;
          check(
            provedYes !== undefined,
            "the friend's chat was not asked its yes to the number the code proved"
          );
          await deliver(tapUpdate(provedYes ?? "", { fromId: friendChat }));
          await until(
            () =>
              sql(
                `select count(*) from beta_invites where issued_by like 'friends:%' and accepted_at is not null and revoked_at is null`
              ) === "1",
            "the friend's place, given and spent as their number was proven"
          );
          check(
            friendsWritten() === "1",
            `places written for friends: ${friendsWritten()}, not the one proven`
          );
          check(
            sql(
              `select count(*) from audit_events where type = 'beta.friend_invited'`
            ) === "1",
            "the friend's place is not on the ledger"
          );
          await page.reload();
          await page
            .getByText(placesLeft(webPlaces.invitesEach - 1), { exact: true })
            .waitFor();
          // Make a new link: the old one stops, and the count stays the founder's (WD18).
          await page
            .getByRole("button", { name: placesCopy.invites.newLink })
            .click();
          await page.waitForURL(/\/account\/invites\?done=link$/u);
          await page.getByRole("status").waitFor();
          const renewed = await page.locator("#invite-link").inputValue();
          check(renewed !== link, "a new invite link is the old one");
          await page
            .getByText(placesLeft(webPlaces.invitesEach - 1), { exact: true })
            .waitFor();
          check(
            sql(
              `select count(*) from verification where identifier like 'personal-link:invite:%' and value::jsonb ->> 'userId' = '${user}'`
            ) === "1",
            "more than one invite link is kept for the founder"
          );
          await shoot(page, "invites-new-link");
        } else {
          await page
            .getByText(fillName(controlPlane, placesCopy.invites.closed))
            .waitFor();
          await shoot(page, "invites-closed");
        }
        // The React frame's places, in the same confirmed session (WD1, WD2, WD4): the vault with
        // the Vault marked and its three sections, the empty one saying so in one line, and the
        // memory page, which the menu holds, with no place marked.
        await dockOn("/vault", placesCopy.dock.places.vault);
        for (const section of [
          placesCopy.vault.logins,
          placesCopy.vault.personal,
          placesCopy.vault.agent,
        ]) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One section after another.
          await page
            .getByRole("heading", { name: section, exact: true })
            .waitFor();
        }
        await page.getByText(placesCopy.vault.agentEmpty).waitFor();
        await shoot(page, "vault");
        await page.locator("details.world-menu summary").click();
        await page
          .getByRole("button", { name: placesCopy.dock.logOut })
          .waitFor();
        await shoot(page, "vault-menu");
        await dockOn("/memory", undefined);
        await shoot(page, "memory");
        const signedOutPeople = await fetch(`${webLoopback}/account/people`, {
          redirect: "manual",
        });
        check(
          signedOutPeople.status === 303 &&
            signedOutPeople.headers.get("location") === "/account/signin",
          `People with no session answered ${String(signedOutPeople.status)}`
        );
        await page.goto(`${webUrl}/account`);

        // A second browser signs in too; signing out on the first ends both.
        const other = await desktop();
        const second = await other.newPage();
        await second.goto(`${webUrl}/account/signin`);
        await type(second, accountCopy.numberLabel, number);
        await second
          .getByRole("button", { name: accountCopy.sendCode })
          .click();
        await second.waitForURL(/\/account\/code$/u);
        await until(() => codesSent().length === 2, "a second code");
        await type(
          second,
          accountCopy.codeLabel,
          codeOf(codesSent()[1]?.text ?? "")
        );
        await second.getByRole("button", { name: accountCopy.signIn }).click();
        await second.waitForURL(/\/account(?:\/welcome)?$/u);
        check(
          Number(
            sql(`select count(*) from session where "userId" = '${user}'`)
          ) === 2,
          "two browsers, two sessions"
        );
        // Log out from the menu (WD2): the three dots, then Log out.
        await page.locator("details.menu summary").click();
        await page
          .getByRole("button", { name: placesCopy.dock.logOut })
          .click();
        await page.waitForURL(/\/account\/signin\?out=1$/u);
        await shoot(page, "signed-out");
        check(
          sql(`select count(*) from session where "userId" = '${user}'`) ===
            "0",
          "a session outlived signing out"
        );
        await second.goto(`${webUrl}/account`);
        check(
          new URL(second.url()).pathname === "/account/signin",
          "the other browser stayed signed in"
        );

        // Five wrong codes stop the attempt; the number then meets its hourly limit.
        await type(second, accountCopy.numberLabel, number);
        await second
          .getByRole("button", { name: accountCopy.sendCode })
          .click();
        await second.waitForURL(/\/account\/code$/u);
        await until(() => codesSent().length === 3, "a third code");
        const third = codeOf(codesSent()[2]?.text ?? "");
        const miss = String((Number(third) + 7) % 1_000_000).padStart(6, "0");
        for (let tries = 0; tries < 5; tries += 1) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- Each try after the last.
          await type(second, accountCopy.codeLabel, miss);
          // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
          await Promise.all([
            second.waitForResponse(
              (response) =>
                response.url().endsWith("/account/code") &&
                response.request().method() === "POST"
            ),
            second.getByRole("button", { name: accountCopy.signIn }).click(),
          ]);
          // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
          await second.waitForLoadState();
        }
        await second
          .getByRole("heading", { name: accountCopy.lockedHeading })
          .waitFor();
        await shoot(second, "code-locked");
        await second.goto(`${webUrl}/account/code`);
        await shoot(second, "code-gone");
        const limited: number[] = [];
        for (let tries = 0; tries < 3; tries += 1) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One after another.
          limited.push((await ask(number)).status);
        }
        check(
          limited.join(",") === "303,303,429",
          `five codes an hour for a number: ${limited.join(",")}`
        );
        await second.goto(`${webUrl}/account/signin`);
        await type(second, accountCopy.numberLabel, number);
        await second
          .getByRole("button", { name: accountCopy.sendCode })
          .click();
        await second
          .getByRole("heading", { name: accountCopy.busyHeading })
          .waitFor();
        await shoot(second, "busy");

        // A country that is not open says so, before anything is kept.
        await second.goto(`${webUrl}/account/signin`);
        await type(second, accountCopy.numberLabel, "+447911123456");
        await second
          .getByRole("button", { name: accountCopy.sendCode })
          .click();
        await second
          .getByRole("heading", { name: accountCopy.notOpenHeading })
          .waitFor();
        await shoot(second, "not-open");
        console.log(
          `  web account: ${String(codesSent().length)} codes to their chat, Google connected and disconnected, ${String(fakeGoogle.world.revoked.length)} revoked at Google`
        );
      }
    );

    await scenario(
      "a waitlist lead's own invite link: joined on the landing site's form, invited as a founder from the console, opened from the row as the sweep mails it; the number they prove in their own chat takes its one place and is served, and a second number through the same link takes none (WLA14)",
      async () => {
        const leadEmail = `lead.${String(Date.now())}@corp.example`;
        // The app's own form, as it posts: a name and an email, from the app's own origin.
        const joined = await fetch(`${webLoopback}/waitlist/lead`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            accept: "application/json",
            origin: webUrl,
          },
          body: new URLSearchParams({
            name: "Avery Quill",
            email: leadEmail,
          }).toString(),
        });
        check(
          joined.status === 200,
          `the landing form answered ${String(joined.status)}`
        );
        // A founder's invite from the console, as `inviteWaitlistLead`, with the console name of a
        // founder this lane lists; the link's code opened from the row as the sweep opens it.
        const code =
          runChecked(
            bin("tsx"),
            ["scripts/lib/lead-invite.ts", leadEmail],
            serverEnv,
            tree
          )
            .trim()
            .split("\n")
            .at(-1)
            ?.trim() ?? "";
        check(/^inv-[a-z0-9]{12}$/u.test(code), "the lead's link was made");
        const placesOfLeads = () =>
          sql(
            `select count(*) from beta_invites where issued_by like 'lead:%'`
          );
        check(placesOfLeads() === "0", "an invite made a place before proof");
        const link = `${webUrl}/i/${code}`;
        const visitor = await contextFor("Desktop Chrome");
        const page = await visitor.newPage();
        await page.goto(link);
        nextNumber += 1;
        const leadNumber = `+61412${String(300000 + nextNumber)}`;
        await signUp(page, leadNumber);
        // Australia texts a code in this lane (SMS1): read back from the fake sender's outbox.
        const codeField = page.getByLabel(words.codeLabel, { exact: true });
        await codeField.waitFor({ timeout: 10_000 });
        const sentCode = () => {
          try {
            return readFileSync(join(smsOutbox, "sent.jsonl"), "utf8")
              .trim()
              .split("\n")
              .map((line) =>
                z
                  .object({ to: z.string(), code: z.string() })
                  .parse(JSON.parse(line))
              )
              .findLast((entry) => entry.to === leadNumber)?.code;
          } catch {
            return undefined;
          }
        };
        await until(() => sentCode() !== undefined, "the lead's code");
        await codeField.pressSequentially(sentCode() ?? "", { delay: 5 });
        const open = page.getByRole("link", {
          name: words.openTelegramDesktop,
        });
        await open.waitFor({ timeout: 10_000 });
        check(
          placesOfLeads() === "0",
          "the form wrote a place before any chat proved the number"
        );
        const start =
          new URL((await open.getAttribute("href")) ?? "").searchParams.get(
            "start"
          ) ?? "";
        await visitor.close();
        const chat = 9_900 + nextNumber;
        check(
          !founderTelegrams.includes(chat),
          `the lead's chat ${String(chat)} is a founder's`
        );
        await deliver(textUpdate(`/start ${start}`, { fromId: chat }));
        await until(
          () => telegramSaid(chat).length > 0,
          "the lead's first bubble"
        );
        const provedYes =
          /"callback_data":"(?<data>c:consent\.proved:[0-9a-f]{16})"/u.exec(
            JSON.stringify(
              telegram.calls
                .filter(
                  (call) =>
                    call.method === "sendMessage" &&
                    call.params.chat_id === String(chat)
                )
                .map((call) => call.params.reply_markup ?? "")
            )
          )?.groups?.data;
        check(
          provedYes !== undefined,
          "the lead's chat was not asked its yes to the number the code proved"
        );
        await deliver(tapUpdate(provedYes ?? "", { fromId: chat }));
        await until(
          () =>
            sql(
              `select count(*) from beta_invites where issued_by like 'lead:%' and accepted_at is not null and revoked_at is null`
            ) === "1",
          "the lead's place, given and spent as their number was proven"
        );
        check(
          sql(
            `select count(*) from audit_events where type = 'beta.waitlist_accepted' and reason_code = 'lead_link'`
          ) === "1",
          "the lead's place is not on the ledger as the founders' place for a lead"
        );
        check(
          sql(
            `select count(*) from waitlist_leads where invite_id is not null and invite_link_hash is null`
          ) === "1",
          "the lead was not marked with its place, its link closed"
        );
        // Served: their first task answered in their own chat.
        await withAnsweringModel(async () => {
          await deliver(textUpdate(firstTask, { fromId: chat }));
          await until(
            () =>
              telegramSaid(chat).some(({ text }) =>
                text.includes(usefulAnswer)
              ),
            "the lead's first answer"
          );
        });
        // A second number through the same link: no way in, and no place.
        const otherContext = await contextFor("Desktop Chrome");
        const other = await otherContext.newPage();
        await other.goto(link);
        nextNumber += 1;
        await signUp(other, `+61412${String(300000 + nextNumber)}`);
        await other.getByRole("button", { name: words.continue }).waitFor();
        await sleep(1500);
        check(
          (await waysIn(other)) === 0,
          "a second number through a lead's spent link was shown a way in"
        );
        await otherContext.close();
        check(
          placesOfLeads() === "1",
          `places written for the lead's link: ${placesOfLeads()}, not one`
        );
      }
    );

    await scenario(
      "closed beta: the page opens for a number seated from Ghana and starts its visit in closed-beta, and another Ghanaian number gets Ghana's waitlist (CBA4)",
      async () => {
        const seated = "+233241234567";
        const keyed = (number: string) =>
          createHmac("sha256", serverEnv.SUBJECT_HASH_KEY ?? "")
            .update(`waitlist:${number}`)
            .digest("hex")
            .slice(0, 32);
        sql(
          `insert into beta_invites (market, code_hash, issued_by, issued_at, expires_at, number_hash, seated_from) values ('closed-beta', '${"f".repeat(64)}', 'e2e-founder', now(), now() + interval '30 days', '${keyed(seated)}', 'gh')`
        );
        const view = async (number: string) =>
          z.object({ kind: z.string() }).parse(
            await (
              await fetch(`${baseUrl}/portal/view`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ number }),
              })
            ).json()
          ).kind;
        check(
          (await view(seated)) === "open",
          "the seated number's market reads open"
        );
        check(
          (await view("+233241234568")) === "waitlist",
          "another Ghanaian number reads as Ghana's waitlist"
        );
        const visitsBefore = sql("select count(*) from portal_sessions");
        const prepared = z
          .object({ start: z.string(), watch: z.string() })
          .parse(await (await fetch(`${baseUrl}/portal/prepare`)).json());
        const started = await fetch(`${baseUrl}/portal/start`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            start: prepared.start,
            watch: prepared.watch,
            number: seated,
            device: "android",
          }),
        });
        const answer = await started.text();
        check(
          started.status === 200 && !answer.includes('"waitlist"'),
          `start for the seated number: ${answer.slice(0, 200)}`
        );
        check(
          sql("select count(*) from portal_sessions") !== visitsBefore &&
            sql(
              "select market from portal_sessions order by created_at desc limit 1"
            ) === "closed-beta",
          "its visit starts in closed-beta"
        );
      }
    );

    await scenario(
      "public pages (FCV14): every page a person may open, at 1440 and 390, asks nothing of another origin, logs no error and keeps its policy",
      async () => {
        if (!browser) throw new Error("No browser.");
        const paths = [
          `/?pass=${encodeURIComponent(pass)}`,
          "/trust",
          "/trust/privacy",
          "/trust/terms",
          "/waitlist",
          "/status",
          "/account/signin",
          "/memory",
          "/vault",
        ];
        const own = new URL(webUrl).origin;
        for (const width of [1440, 390]) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One size after the other.
          const context = await browser.newContext({
            viewport: { width, height: width > 500 ? 900 : 844 },
            ignoreHTTPSErrors: true,
          });
          opened.push(context);
          const elsewhere: string[] = [];
          // oxlint-disable-next-line eslint/no-await-in-loop -- Before the first page.
          await context.route(
            (url) => url.origin !== own,
            (route) => {
              elsewhere.push(route.request().url());
              return route.abort("blockedbyclient");
            }
          );
          // oxlint-disable-next-line eslint/no-await-in-loop -- One page per context.
          const page = await context.newPage();
          const errors: string[] = [];
          page.on("console", (message) => {
            if (message.type() === "error")
              errors.push(`${page.url()}: ${message.text()}`);
          });
          page.on("pageerror", (error) => {
            errors.push(`${page.url()}: ${String(error)}`);
          });
          for (const path of paths) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- One page after another.
            const response = await page.goto(`${webUrl}${path}`, {
              waitUntil: "load",
            });
            const headers = response?.headers() ?? {};
            const name = new URL(page.url()).pathname;
            check(
              response !== null && response.status() < 500,
              `${path} answered ${String(response?.status())}`
            );
            // What each page already sent before the face round, still sent: the pages our
            // servers write carry their own policy; the session's pages refuse a frame.
            const policy = headers["content-security-policy"] ?? "";
            if (/^\/(?:\?|account|status$)/u.test(path))
              check(
                /default-src 'none'|default-src 'self'/u.test(policy),
                `${name} lost its content policy`
              );
            if (/^\/(?:vault|memory)/u.test(path))
              check(
                headers["x-frame-options"] === "DENY" &&
                  headers["x-content-type-options"] === "nosniff",
                `${name} lost its private headers`
              );
            // Nothing public carries a retired name: words, title, meta, alt text (the brief, FCV14).
            // oxlint-disable-next-line eslint/no-await-in-loop -- The page just loaded.
            const html = await page.content();
            check(
              !new RegExp(["inst", "inct"].join(""), "iu").test(html),
              `${name} carries a retired name`
            );
            // The trust page as a person is served it, word for word against the copy's sentences
            // every state of the plane shows (GDV5; `tests/trust/statements.test.tsx` holds the
            // same list on a server render).
            if (path === "/trust") {
              // oxlint-disable-next-line eslint/no-await-in-loop -- The page just loaded.
              const said = (await page.locator("body").innerText()).replaceAll(
                /\s+/gu,
                " "
              );
              const absent = trustAlwaysShown.filter(
                (sentence) => !said.includes(sentence)
              );
              check(
                absent.length === 0,
                `/trust as served lacks: ${absent.join(" | ")}`
              );
            }
            // oxlint-disable-next-line eslint/no-await-in-loop -- The page just loaded.
            const sideways = await page.evaluate(
              () => document.documentElement.scrollWidth - window.innerWidth
            );
            check(
              sideways <= 0,
              `${name} scrolls sideways at ${String(width)}`
            );
            if (shotsDir !== undefined) {
              // The picture once the page has arrived: what it asks for answered, and every
              // entrance that ends has ended.
              // oxlint-disable-next-line eslint/no-await-in-loop -- One page at a time.
              await page.waitForLoadState("networkidle");
              // oxlint-disable-next-line eslint/no-await-in-loop -- One page at a time.
              await settled(page);
              // oxlint-disable-next-line eslint/no-await-in-loop -- One picture per page.
              await page.screenshot({
                path: join(
                  shotsDir,
                  `public${name === "/" ? "-signup" : name.replaceAll("/", "-")}-${String(width)}.png`
                ),
              });
            }
          }
          check(
            elsewhere.length === 0,
            `asked another origin: ${elsewhere.join(", ")}`
          );
          check(errors.length === 0, `console errors: ${errors.join(" | ")}`);
        }
        console.log(
          `  public pages: ${String(paths.length)} pages at 1440 and 390, nothing from another origin`
        );
      }
    );

    for (const context of opened) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each closes in turn.
      await context.close().catch(() => undefined);
    }
    check(
      strays.length === 0,
      `the server went somewhere else: ${strays.join(", ")}`
    );
  } finally {
    await browser?.close().catch(() => undefined);
    const tls = webTls;
    if (tls !== undefined) {
      await new Promise<void>((resolve) => {
        tls.close(() => {
          resolve();
        });
      });
    }
    await Promise.all(processes.map((running) => stopProcess(running.child)));
    await new Promise<void>((resolve) => {
      vendorFront.close(() => {
        resolve();
      });
    });
    await new Promise<void>((resolve) => {
      agentFront.close(() => {
        resolve();
      });
    });
    await linq.close().catch(() => undefined);
    await telegram.close().catch(() => undefined);
    postgres.stop();
    // A tree given with --tree lives outside this run's folder, which goes either way.
    if (keepTree) {
      writeFileSync(
        join(scratch, "kept.txt"),
        `the built copy is in ${tree}\n`
      );
      console.log(`the built copy stays in ${tree}`);
    } else {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
}

await main();
const failed = results.filter((result) => !result.passed);
laneTally(results.length - failed.length, results.length);
console.log(
  `\n${String(results.length - failed.length)} of ${String(results.length)} passed`
);
if (failed.length > 0 || results.length === 0) process.exitCode = 1;
