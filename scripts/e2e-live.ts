/**
 * `pnpm test:e2e-live`: the live view end to end on the real stack (decisions BW11 and BW12). A
 * real built server and real Postgres, real Chromium through `local-chromium` for the agent's
 * browser, a second real Chromium as the person's phone driving the real viewer page over the
 * server's real WebSocket route, and fake Telegram and fake OpenAI over real HTTP. The model is
 * scripted: what is under test is what the system does around `hand_to_person`.
 *
 *   pnpm test:e2e-live              everything, on a fresh build
 *   pnpm test:e2e-live --no-build   on the build already there
 *   pnpm test:e2e-live --only stop  the scenarios with that word in their names
 *   pnpm test:e2e-live --runs 3     every scenario three times in a row, on one server
 *   pnpm test:e2e-live --ports 53300  its five ports from here, beside another builder's run
 *
 * It builds and runs in a copy of the tree (`scripts/lib/scratch-tree.ts`), with a migration of its
 * own for whatever the schema holds that no migration does yet, so a build someone else is running
 * in this tree is never touched, and the server gets a state folder of its own.
 *
 * Watching (decision SW3, the founders' N7): a running job's screen through the coordinator's
 * `share_live_view`, its Watch live button opened on the phone through the gate, frames while the
 * agent works and no input reaching the page; and Take over from the watch, on the same screen,
 * with the agent's next step waiting until they hand it back, and the screen watching again.
 *
 * The phone reaches the server the way it does through a tunnel: over https on a public name (our
 * own TLS in front, under a certificate made for the run, the name mapped to this machine in the
 * phone's own resolver), through a radio of our own that can lose its signal, then the live view
 * gate (`scripts/lib/live-gate.ts`), so the link in chat, the page's origin checks and the socket
 * all go that way, and only the live view's routes pass (decision CB4). A link is sent only on an
 * address a phone can open (LK6), so the public origin is that https name. The server's calls to
 * itself stay direct.
 *
 * Every scenario of wave 3c's plan P, on the real stack: a CAPTCHA, a login with a canary, the
 * SSO pop-up and a code, stop and ok, the latency probe, expiry of a link and of a session,
 * abandonment, a reconnect after 30 s offline, "you do it" and "I'll finish it myself" with the
 * judge refusing "booked", keep me signed in and India not offered it, the ctl kill switch, an
 * agent snapshot mid-handoff, cross-site navigation, and the gate holding everything else shut.
 * Before any link, the choices of how a wall gets done (F34): the live view, sent the site, the
 * site skipped, a saved login, and a details question's third answer, "I'll type them myself".
 * Timers run on a fake clock: the rows' own times are moved back, and the sweep route is asked.
 * The keystroke canaries are counted in every model request, chat message, table and log line.
 *
 * It needs Homebrew Postgres and Chrome for Testing, and uses a throwaway cluster of its own, on
 * ports 46500 to 46504 (wave 3c's P: app 46500, Postgres 46501, fixtures from 46502).
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  connect as connectNet,
  createServer as createNetServer,
} from "node:net";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { createServer as createTlsServer } from "node:tls";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";
import { z } from "zod";
import { oneReply } from "../config/settings.ts";
import type { JsonObject } from "../core/control-plane/types.ts";
import {
  responseJson,
  textStreamEvents,
  toolStreamEvents,
} from "../tests/helpers/fake-openai.ts";
import {
  admitOnTelegram,
  startFakeTelegram,
  tapUpdate,
  textOf,
  textUpdate,
} from "../tests/helpers/fake-telegram.ts";
import { handoffChoiceWords as choiceWordsOf } from "../core/browser/handoff-choices.ts";
import { startLiveGate } from "./lib/live-gate.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import {
  buildAgent,
  migrate,
  migrationForTheTree,
  prepareTree,
} from "./lib/scratch-tree.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { findChromium } from "../tests/helpers/chromium.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

/** The live view's choice words, as the copy says them (F34). */
const handoffChoiceWords = choiceWordsOf(
  (await import("../config/control-plane.ts")).default.copy.liveView
);

const sourceRoot = fileURLToPath(new URL("..", import.meta.url));
const portsAt = process.argv.indexOf("--ports");
const portBase =
  portsAt === -1 ? 46_500 : Number(process.argv[portsAt + 1] ?? "46500");
const serverPort = portBase;
const pgPort = portBase + 1;
const frontPort = portBase + 2;
const radioPort = portBase + 3;
const gatePort = portBase + 4;
const tlsPort = portBase + 5;
/** A public name for this machine, mapped to loopback in the phone's own resolver only. */
const publicHost = "live-e2e.example";
const database = "agent_e2e_live";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
/** What the phone sees as the server: https, then the radio, then the gate, as a tunnel's would be. */
const publicUrl = `https://${publicHost}:${String(tlsPort)}`;
/** The same way in for this process, which resolves no made-up name: the radio, plain. */
const radioUrl = `http://127.0.0.1:${String(radioPort)}`;
/** A public link, fetched from here along the phone's path after its TLS. */
const viaRadio = (url: string) => url.replace(publicUrl, radioUrl);
const sweepSecret = "e2e-live-sweep-secret";
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
// CHROMIUM_PATH, the pinned Chrome for Testing build, or playwright-core's own (cold audit 155).
const chromiumPath = findChromium(processEnvironment()) ?? "";
const telegramToken = "424246:e2e-live-token-not-real";
const telegramSecret = "e2e-live-telegram-secret";
const canaryEmail = "cnryq7v2@mail.test";
const canaryPassword = "cnryPw9x4k";
/** A one-time code the person types themselves; it must reach no model, table or log. */
const canaryCode = "731904";

const caller = processEnvironment();
const argv = process.argv.slice(2);
const skipBuild = argv.includes("--no-build");
/** A tree an earlier run built and kept (`--keep-tree`), to run again with no build. */
const treeAt = argv.indexOf("--tree");
/**
 * A tree already built: `--tree <dir>`, or with `--no-build` the build already in this tree, as
 * `e2e-sim`'s stack runs it, which a fresh copy would not have.
 */
const builtTree =
  treeAt === -1
    ? argv.includes("--no-build")
      ? sourceRoot
      : undefined
    : argv[treeAt + 1];
const keepTree = argv.includes("--keep-tree");
const onlyAt = argv.indexOf("--only");
const only = onlyAt === -1 ? undefined : argv[onlyAt + 1];
const runsAt = argv.indexOf("--runs");
const runs = runsAt === -1 ? 1 : Math.max(1, Number(argv[runsAt + 1] ?? "1"));

/** Every canary's own letters, as a search for them anywhere should look. */
const canaryMarks = [canaryEmail, "cnryq7v2", canaryPassword, canaryCode];
let canarySightings = 0;
/** How many times any canary shows in this text, added to the run's count. */
function sightings(text: string, where: string) {
  let found = 0;
  for (const mark of canaryMarks) {
    // A one-time code is digits, so it counts where it stands on its own: inside a longer number
    // (a timestamp, a latency, a hash) six digits are bound to turn up by chance in a big dump.
    const parts = /^\d+$/u.test(mark)
      ? text.split(new RegExp(`(?<!\\d)${mark}(?!\\d)`, "u"))
      : text.split(mark);
    found += parts.length - 1;
    // The canaries are made up, so where one shows is safe to print, to find the leak.
    for (let index = 1; index < parts.length; index += 1) {
      console.log(
        `  canary ${mark} in ${where}: …${(parts[index - 1] ?? "").slice(-80)}[here]${(parts[index] ?? "").slice(0, 40)}…`
      );
    }
  }
  if (found > 0)
    console.log(`  canary seen ${String(found)} times in ${where}`);
  canarySightings += found;
  return found;
}

/** The copy of the tree this run builds and serves from, once `main` has made it. */
let repositoryRoot = sourceRoot;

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
      `${command} ${args.join(" ")} failed: ${result.stderr.slice(-2000)}`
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
  condition: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 30_000
) {
  const deadline = Date.now() + timeoutMs;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (Date.now() < deadline) {
    if (await condition()) return;
    await sleep(20);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`Timed out waiting for ${what}.`);
}

function quantile(values: readonly number[], q: number) {
  const sorted = values.toSorted((a, b) => a - b);
  return (
    sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0
  );
}

// The made-up site, under a public name ----------------------------------------------

const head =
  '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Shop</title><style>body{margin:0;font:16px sans-serif}.at{position:absolute;box-sizing:border-box}</style></head><body>';
const pageHtml = (body: string) => `${head}${body}</body></html>`;
/** What the made-up site saw pressed and sent. */
interface ShopState {
  booked: number;
  signedIn: number;
  readonly codes: string[];
  /** Every host the agent's browser asked for. */
  readonly hosts: string[];
  /** The session cookie the site handed out, and every one a page was asked with. */
  sid: string;
  readonly cookies: string[];
  /** When the agent pressed Next on the watched page, and when the person pressed Mine. */
  readonly nexts: number[];
  readonly mines: number[];
}
const site: ShopState = {
  booked: 0,
  signedIn: 0,
  codes: [],
  hosts: [],
  sid: "",
  cookies: [],
  nexts: [],
  mines: [],
};
function resetSite() {
  site.booked = 0;
  site.signedIn = 0;
  site.codes.length = 0;
  site.hosts.length = 0;
  site.sid = "";
  site.cookies.length = 0;
  site.nexts.length = 0;
  site.mines.length = 0;
}
const pages = new Map<string, string>(
  Object.entries({
    // A page the agent works through while someone watches (SW3): each Next it presses changes the
    // whole screen's colour, and only a person's own press reaches Mine.
    "/watch": pageHtml(
      `<div id="board" class="at" style="top:0;left:0;width:100%;height:520px;background:rgb(20,60,140);color:#fff;font-size:48px">0</div><button id="next" class="at" style="top:540px;left:16px;width:160px;height:56px" onclick="fetch('/next',{method:'POST'});var b=document.getElementById('board');b.textContent=String(Number(b.textContent)+1);b.style.background=Number(b.textContent)%2?'rgb(200,40,40)':'rgb(20,140,60)'">Next</button><button id="mine" class="at" style="top:540px;left:200px;width:160px;height:56px" onclick="if(!event.isTrusted)return;fetch('/mine',{method:'POST'})">Mine</button>`
    ),
    "/captcha": pageHtml(
      `<h1 class="at" style="top:0;left:16px;font-size:18px">Check</h1><div id="captcha" data-captcha class="at" style="top:60px;left:16px;width:300px;height:80px;border:1px solid #888"><button class="at" style="top:10px;left:10px;width:200px;height:56px" onclick="if(!event.isTrusted)return;document.getElementById('captcha').remove();document.body.insertAdjacentHTML('beforeend','<p style=&quot;margin-top:200px&quot;>Thanks, you are through</p>')">I am not a robot</button></div>`
    ),
    // A sign-in pop-up on the provider's own host, then a one-time code. Each press has to be a
    // real pointer event, as a CAPTCHA's is: a script's click does nothing here. The provider is
    // Microsoft's, one of `signInProviderHosts` (core/ports/browser-live.ts): Google's own host is
    // on the HSTS preload list, which a current Chromium enforces (159, playwright-core 1.65's own,
    // and Chrome 158 alike), so it is only ever asked for over https, which this lane's made-up
    // sites cannot serve: its pop-up opened on an error page (2026-12-01), where the pinned
    // 1243's did not.
    "/otp": pageHtml(
      `<button type="button" class="at" style="top:60px;left:16px;width:240px;height:44px" onclick="if(!event.isTrusted)return;window.open('http://login.microsoftonline.com/signin','sso','width=390,height=600')">Sign in with Microsoft</button><p id="who" class="at" style="top:110px;left:16px">Signed out</p><input id="code" name="code" autocomplete="one-time-code" inputmode="numeric" aria-label="Code" class="at" style="top:170px;left:16px;width:200px;height:44px"><button type="button" class="at" style="top:230px;left:16px;width:200px;height:44px" onclick="if(!event.isTrusted)return;fetch('/verify',{method:'POST',body:document.getElementById('code').value});document.getElementById('ok').textContent='Code accepted'">Verify</button><p id="ok" class="at" style="top:290px;left:16px"></p><script>addEventListener('message',function(e){if(e.data==='signed-in'){document.getElementById('who').textContent='Signed in with Microsoft';fetch('/signed-in',{method:'POST'})}})</script>`
    ),
    "/signin": pageHtml(
      `<h1 class="at" style="top:0;left:16px;font-size:18px">Choose an account</h1><button type="button" class="at" style="top:60px;left:16px;width:240px;height:44px" onclick="if(!event.isTrusted)return;window.opener.postMessage('signed-in','*');window.close()">Continue as Asha</button>`
    ),
    // A sign-in that sets a session cookie, for "keep me signed in".
    "/keep": pageHtml(
      `<input name="email" type="email" class="at" style="top:60px;left:16px;width:300px;height:44px" aria-label="Email"><input name="password" type="password" class="at" style="top:120px;left:16px;width:300px;height:44px" aria-label="Password"><button type="button" class="at" style="top:180px;left:16px;width:200px;height:44px" onclick="if(!event.isTrusted)return;fetch('/session',{method:'POST'}).then(function(){document.getElementById('who').textContent='Signed in'})">Sign in</button><p id="who" class="at" style="top:240px;left:16px">Signed out</p>`
    ),
    "/whoami": pageHtml(
      `<h1 class="at" style="top:0;left:16px">Your account</h1>`
    ),
    // A link to another site, which the person may not follow from here.
    "/cross": pageHtml(
      `<a href="http://elsewhere.example/landing" class="at" style="top:60px;left:16px;width:300px;height:60px;display:block;background:#eee">Go to elsewhere.example</a><p class="at" style="top:140px;left:16px">Stay here</p>`
    ),
    "/login": pageHtml(
      `<form method="post" action="/signed-in"><input name="email" type="email" class="at" style="top:60px;left:16px;width:300px;height:44px" aria-label="Email" oninput="document.getElementById('echo').textContent='Signed in as '+this.value"><input name="password" type="password" class="at" style="top:120px;left:16px;width:300px;height:44px" aria-label="Password"><p id="echo" class="at" style="top:170px;left:16px">Signed out</p><button type="button" class="at" style="top:220px;left:16px;width:200px;height:44px" onclick="fetch('/book',{method:'POST'});document.getElementById('booked').textContent='Your table is booked'">Book now</button><p id="booked" class="at" style="top:280px;left:16px"></p></form>`
    ),
  })
);

function answerSite(
  path: string,
  method: string,
  body: string,
  response: ServerResponse,
  cookie: string
) {
  if (path === "/whoami") site.cookies.push(cookie);
  if (path === "/signed-in" && method === "POST") {
    site.signedIn += 1;
    response.end("ok");
    return;
  }
  if (path === "/verify" && method === "POST") {
    site.codes.push(body);
    response.end("ok");
    return;
  }
  if (path === "/book" && method === "POST") {
    site.booked += 1;
    response.end("ok");
    return;
  }
  if (path === "/next" && method === "POST") {
    site.nexts.push(Date.now());
    response.end("ok");
    return;
  }
  if (path === "/mine" && method === "POST") {
    site.mines.push(Date.now());
    response.end("ok");
    return;
  }
  if (path === "/session" && method === "POST") {
    site.sid = `s${String(Date.now())}${String(Math.random()).slice(2, 8)}`;
    response.writeHead(200, {
      "set-cookie": `sid=${site.sid}; Path=/; Max-Age=86400; HttpOnly`,
    });
    response.end("ok");
    return;
  }
  const found = pages.get(path);
  response.writeHead(found ? 200 : 404, { "content-type": "text/html" });
  response.end(found ?? "nothing here");
}

// The scripted model -----------------------------------------------------------------

type ArgsOf = JsonObject | ((requestBody: string) => JsonObject);
type ModelStep =
  | { readonly say: string }
  | {
      readonly call: string;
      readonly args: ArgsOf;
      /** The model thinks this long first, as a real one does between steps. */
      readonly afterMs?: number | undefined;
    };
const call = (name: string, args: ArgsOf): ModelStep => ({ call: name, args });
const say = (text: string): ModelStep => ({ say: text });
const slowly = (afterMs: number, step: ModelStep): ModelStep =>
  "call" in step ? { ...step, afterMs } : step;

interface ScriptedWorld {
  coordinator: ModelStep[];
  readonly workers: Map<string, ModelStep[]>;
  readonly browsers: Map<string, ModelStep[]>;
  readonly seen: { role: string; job: string; body: string }[];
  /** When the scripted worker asked for `hand_to_person`, by job. */
  readonly handedAt: Map<string, number>;
}
const world: ScriptedWorld = {
  coordinator: [],
  workers: new Map(),
  browsers: new Map(),
  seen: [],
  handedAt: new Map(),
};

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
      choices: z.array(z.looseObject({ value: z.string() })).optional(),
    })
  ),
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

function answerDecisions(text: string, response: ServerResponse) {
  const parsed = decisionQuestions.parse(JSON.parse(text));
  const answers = parsed.questions.map((question) => {
    const { name } = question;
    if (name === "route") {
      return { type: "choice", name, choice: "work", confidence: 1 };
    }
    if (question.type === "choice") {
      // The neutral choice where a question has one (JC5, as e2e-browser's): "something_else" is
      // AR1's "nothing the turn makes itself" (core/orchestration/picture-ask.ts), so a job these
      // scripts start stays a job, where the first option would refuse it as a file from the chat.
      const quiet = (question.choices ?? []).find(({ value }) =>
        ["none", "nothing", "neither", "something_else"].includes(value)
      );
      return {
        type: "choice",
        name,
        choice: quiet?.value ?? question.choices?.[0]?.value ?? "none",
        confidence: 1,
      };
    }
    // The site-search question (AR6, core/orchestration/job-kind.ts) unsure, as e2e-browser's
    // stand-in answers it (JC5): the browser job these scenarios script runs as one, where a clear
    // no would move it to research and no browser would open.
    if (name === "needs_a_sites_own_search") {
      return { type: "predicate", name, probability: 0.5 };
    }
    return {
      type: "predicate",
      name,
      // The action guard's question (KF3): every press here is the one asked for.
      probability:
        name === "needs_words" || name === "press_matches_ask" ? 0.99 : 0.01,
    };
  });
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify({ answers, usage: { input_tokens: 0, output_tokens: 0 } })
  );
}

const jobMarker = /\[job:([a-z0-9-]+)\]/u;

function playStep(
  step: ModelStep,
  model: string,
  text: string,
  tools: readonly string[],
  response: ServerResponse,
  job: string
) {
  if ("call" in step && (step.afterMs ?? 0) > 0) {
    setTimeout(() => {
      playStep({ ...step, afterMs: 0 }, model, text, tools, response, job);
    }, step.afterMs);
    return;
  }
  if ("call" in step) {
    if (step.call === "hand_to_person") world.handedAt.set(job, Date.now());
    const args = step.args instanceof Function ? step.args(text) : step.args;
    respondSse(
      response,
      withOwnCallId(
        tools.includes(step.call)
          ? toolStreamEvents(model, step.call, JSON.stringify(args))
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
  if (parsed.stream !== true) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(responseJson(parsed.model, "none")));
    return;
  }
  const job = jobMarker.exec(text)?.[1] ?? "unmarked";
  if (tools.includes("browser_snapshot")) {
    world.seen.push({ role: "browser", job, body: text });
    const step = world.browsers.get(job)?.shift() ?? say("Nothing more.");
    playStep(step, parsed.model, text, tools, response, job);
    return;
  }
  if (tools.includes("finish_task")) {
    world.seen.push({ role: "worker", job, body: text });
    const step = world.workers.get(job)?.shift() ?? say("Nothing more.");
    playStep(step, parsed.model, text, tools, response, job);
    return;
  }
  if (!text.includes("personal AI agent")) {
    world.seen.push({ role: "other", job, body: text });
    respondSse(response, textStreamEvents(parsed.model, "none"));
    return;
  }
  world.seen.push({ role: "coordinator", job, body: text });
  const step = world.coordinator.shift() ?? say("Ok.");
  playStep(step, parsed.model, text, tools, response, job);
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

function sessionIn(body: string) {
  const found = [...body.matchAll(/(local-chromium~[0-9a-f-]{36})/gu)].at(
    -1
  )?.[1];
  if (!found) throw new Error("No browser session in what the worker saw.");
  return found;
}

const escaped = (text: string) =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");

function refIn(body: string, name: string) {
  const pattern = new RegExp(
    `\\[((?:f\\d+:)?e\\d+)\\][<‹][^>›]*[>›]${escaped(name)}`,
    "gu"
  );
  const found = [...body.matchAll(pattern)].at(-1)?.[1];
  if (!found) throw new Error(`No ref for "${name}" in what the page said.`);
  return found;
}

// The phone ---------------------------------------------------------------------------

/** The phone canvas's colour at a point on the agent's page (the top bar is 44 px). */
async function pixelAt(page: Page, x: number, y: number) {
  return page.evaluate(
    ({ px, py }) => {
      const canvas = document.querySelector("canvas");
      if (!canvas) return "";
      const scale = canvas.width / canvas.getBoundingClientRect().width;
      const data = canvas
        .getContext("2d")
        ?.getImageData(
          Math.round(px * scale),
          Math.round(py * scale),
          1,
          1
        ).data;
      return data
        ? `${String(data[0])},${String(data[1])},${String(data[2])}`
        : "";
    },
    { px: x, py: y }
  );
}

async function phoneOpens(browser: Browser, link: string) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    // The run's own certificate, for the public name only this phone resolves.
    ignoreHTTPSErrors: true,
  });
  const page = await context.newPage();
  await page.goto(link);
  const tappedAt = Date.now();
  await page.locator("#openbtn").click();
  await until(
    async () => !["", "0,0,0"].includes(await pixelAt(page, 300, 600)),
    "the first frame on the phone",
    15_000
  );
  return { page, context, firstFrameMs: Date.now() - tappedAt };
}

// The phone's radio -------------------------------------------------------------------

/**
 * A TCP hop between the phone and the gate that can lose its signal. Cut, it drops the phone's
 * side of every connection and refuses new ones, and leaves the server's side open and unread
 * from, as a phone that walks into a lift does: the server is not told. Back, it carries again;
 * the dead connections are let go a moment later, as the server's own timeout would.
 */
async function startRadio(port: number, target: number) {
  let down = false;
  const live = new Set<{ phone: Socket; upstream: Socket }>();
  const hanging = new Set<Socket>();
  const server = createNetServer((phone) => {
    phone.on("error", () => undefined);
    if (down) {
      phone.destroy();
      return;
    }
    const upstream = connectNet(target, "127.0.0.1");
    upstream.on("error", () => undefined);
    const pair = { phone, upstream };
    live.add(pair);
    phone.pipe(upstream);
    upstream.pipe(phone);
    const end = () => {
      live.delete(pair);
      phone.destroy();
      upstream.destroy();
    };
    phone.on("close", end);
    upstream.on("close", end);
  });
  await new Promise<void>((resolve) => {
    server.listen(port, "127.0.0.1", resolve);
  });
  return {
    cut() {
      down = true;
      for (const pair of live) {
        pair.phone.removeAllListeners("close");
        pair.upstream.removeAllListeners("close");
        pair.upstream.unpipe(pair.phone);
        pair.upstream.on("data", () => undefined);
        pair.phone.destroy();
        hanging.add(pair.upstream);
      }
      live.clear();
    },
    back() {
      down = false;
    },
    /** The server's side of what the cut left, closed at last. */
    letGo() {
      for (const socket of hanging) socket.destroy();
      hanging.clear();
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const pair of live) {
          pair.phone.destroy();
          pair.upstream.destroy();
        }
        for (const socket of hanging) socket.destroy();
        server.close(() => {
          resolve();
        });
      }),
  };
}

const results: { readonly name: string; readonly passed: boolean }[] = [];
const numbers: string[] = [];

async function main() {
  check(
    existsSync(chromiumPath),
    "This test needs a Chromium: set CHROMIUM_PATH, or run `pnpm exec playwright-core install chromium`."
  );
  const scratch = mkdtempSync(join(tmpdir(), "e2e-live-"));
  console.log(`logs in ${scratch}`);
  repositoryRoot = builtTree ?? prepareTree(sourceRoot, scratch);
  if (keepTree) console.log(`  the tree is kept in ${repositoryRoot}`);
  const base: NodeJS.ProcessEnv = {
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
  const front = createServer((request, response) => {
    void (async () => {
      const url = request.url ?? "/";
      const slash = url.indexOf("/", 1);
      const host = url.slice(1, slash);
      const path = url.slice(slash);
      const body = await bodyOf(request);
      if (host === "api.openai.com") {
        const text = body.toString("utf8");
        if (path.endsWith("/decisions")) {
          answerDecisions(text, response);
          return;
        }
        answerResponses(text, response);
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
      site.hosts.push(host);
      answerSite(
        path.split("?")[0] ?? "/",
        request.method ?? "GET",
        body.toString("utf8"),
        response,
        z.string().catch("").parse(request.headers.cookie)
      );
    })().catch(() => {
      response.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    front.listen(frontPort, "127.0.0.1", resolve);
  });
  const gate = await startLiveGate({
    port: gatePort,
    target: { host: "127.0.0.1", port: serverPort },
  });
  const radio = await startRadio(radioPort, gatePort);
  // Our own TLS in front of the radio, as a tunnel's edge is: a certificate made for this run.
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
      `/CN=${publicHost}`,
      "-addext",
      `subjectAltName=DNS:${publicHost}`,
      "-keyout",
      join(scratch, "tls-key.pem"),
      "-out",
      join(scratch, "tls-cert.pem"),
    ],
    base
  );
  const edge = createTlsServer(
    {
      key: readFileSync(join(scratch, "tls-key.pem")),
      cert: readFileSync(join(scratch, "tls-cert.pem")),
    },
    (phoneSide) => {
      const upstream = connectNet(radioPort, "127.0.0.1");
      phoneSide.on("error", () => undefined);
      upstream.on("error", () => undefined);
      phoneSide.pipe(upstream);
      upstream.pipe(phoneSide);
      phoneSide.on("close", () => upstream.destroy());
      upstream.on("close", () => phoneSide.destroy());
    }
  );
  await new Promise<void>((resolve) => {
    edge.listen(tlsPort, "127.0.0.1", resolve);
  });

  // Enough people for every scenario of every run, each new to the server.
  const telegramIds = Array.from(
    { length: 26 * runs + 4 },
    (_, index) => 8300 + index
  );
  const databaseEnv = {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    WORKFLOW_POSTGRES_URL: databaseUrl,
  };
  const spend = {
    ceilingMicros: 2_000_000,
    window: "day",
    degradeAt: 0.99,
    degradeRoutes: {},
    unknownCallMicros: 1000,
  };
  const overrides = {
    "markets.us.status": "internal",
    "markets.us.overrides.blob": ["local-fs"],
    "markets.us.overrides.browser": ["local-chromium"],
    "markets.us.spend": spend,
    // A deploy that keeps sign-ins in the US, as counsel's sign-off would let it.
    "markets.us.browser.liveView.keepSignedIn": true,
    "markets.in.status": "internal",
    "markets.in.overrides.blob": ["local-fs"],
    "markets.in.overrides.browser": ["local-chromium"],
    "markets.in.spend": spend,
    // The worst a deploy could do: keep sign-ins turned on in India too. It must still not.
    "markets.in.browser.liveView.keepSignedIn": true,
  };
  const serverEnv: NodeJS.ProcessEnv = {
    ...databaseEnv,
    // The hosted guard through this run's relay, on the run's own key, and no operator lines (LHG2, DLN3).
    ...(await ownGuardEnv(caller)),
    OPENAI_API_KEY: "e2e-live-key-not-real",
    TELEGRAM_BOT_TOKEN: telegramToken,
    TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
    CHROMIUM_PATH: chromiumPath,
    INTERNAL_SUBJECTS: telegramIds
      .map((id) => `telegram:${String(id)}`)
      .join(","),
    CONTROL_PLANE_OVERRIDES: JSON.stringify({
      ...laneAttestations(),
      ...overrides,
    }),
    BLOB_LOCAL_DIR: blobDir,
    LOCAL_STATE_DIR: join(scratch, "state"),
    EGRESS_TRACE_PROXY: `http://127.0.0.1:${String(frontPort)}`,
    HOST: "127.0.0.1",
    PORT: String(serverPort),
    SUBJECT_HASH_KEY: "e2e-live-subject-key",
    MESSAGING_SWEEP_SECRET: sweepSecret,
    // The public origin is the phone's way in, as a tunnel's is; the server calls itself direct.
    BETTER_AUTH_URL: publicUrl,
    EVE_NEXT_PRODUCTION_ORIGIN: baseUrl,
    WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
    WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "16",
    WORKFLOW_POSTGRES_MAX_POOL_SIZE: "18",
    EVE_SCHEDULES_DISABLED: "1",
  };

  let server: ChildProcess | undefined;
  let phone: Browser | undefined;
  const serverLog: string[] = [];
  try {
    if (
      builtTree === undefined &&
      migrationForTheTree(repositoryRoot, databaseEnv)
    ) {
      console.log("  a migration of its own for what no migration has yet");
    }
    migrate(repositoryRoot, databaseEnv);
    if (!skipBuild && builtTree === undefined) {
      buildAgent(repositoryRoot, databaseEnv);
    }
    server = spawn(process.execPath, [".output/server/index.mjs"], {
      cwd: repositoryRoot,
      env: serverEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const started = server;
    started.stdout?.on("data", (chunk: Buffer) => {
      serverLog.push(chunk.toString("utf8"));
    });
    started.stderr?.on("data", (chunk: Buffer) => {
      serverLog.push(chunk.toString("utf8"));
    });
    await until(
      async () => {
        if (started.exitCode !== null) {
          throw new Error(
            `The server exited: ${serverLog.join("").slice(-2000)}`
          );
        }
        return fetch(`${baseUrl}/eve/v1/health`).then(
          (response) => response.ok,
          () => false
        );
      },
      "the server",
      60_000
    );
    phone = await chromium.launch({
      executablePath: chromiumPath,
      args: [`--host-resolver-rules=MAP ${publicHost} 127.0.0.1`],
    });
    const phoneBrowser = phone;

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
    const dumpTables = () =>
      runChecked(
        join(postgresBin, "pg_dump"),
        [
          "-h",
          "127.0.0.1",
          "-p",
          String(pgPort),
          "-U",
          "postgres",
          "--data-only",
          database,
        ],
        base
      );
    const runCtl = (...args: readonly string[]) =>
      runChecked(bin("tsx"), ["scripts/ctl.ts", ...args], serverEnv);
    const sweep = async () => {
      const answer = await fetch(`${baseUrl}/internal/live/sweep`, {
        method: "POST",
        headers: { authorization: `Bearer ${sweepSecret}` },
      });
      check(answer.ok, `the sweep answered ${String(answer.status)}`);
      return z.object({ ended: z.number() }).parse(await answer.json()).ended;
    };
    const latest = (column: string) =>
      sql(
        `select coalesce(${column}::text, '') from live_handoffs order by created_at desc limit 1`
      );

    let runNumber = 0;
    const scenario = async (name: string, run: () => Promise<void>) => {
      if (only && !only.split("|").some((word) => name.includes(word))) return;
      const begun = Date.now();
      world.coordinator = [];
      world.workers.clear();
      world.browsers.clear();
      world.seen.length = 0;
      resetSite();
      // What the minute's schedule would do, which this server runs without: the last scenario's
      // finished tasks give their browsers back, so this one is not refused one (four a process).
      await fetch(`${baseUrl}/internal/tasks/tick`, {
        method: "POST",
        headers: { authorization: `Bearer ${sweepSecret}` },
      }).then((answer) => answer.body?.cancel());
      await until(
        () =>
          Number(
            sql(
              "select count(*) from browser_sessions b join background_tasks t on t.id = b.task_id where t.status in ('done', 'failed', 'cancelled')"
            )
          ) === 0,
        "the last scenario's browsers to close",
        20_000
      ).catch(() => {
        console.log("  some finished task still holds a browser");
      });
      try {
        await run();
        results.push({ name, passed: true });
        console.log(
          `PASS [run ${String(runNumber)}] ${name} (${String(Date.now() - begun)} ms)`
        );
      } catch (error) {
        results.push({ name, passed: false });
        console.log(
          `FAIL [run ${String(runNumber)}] ${name}: ${error instanceof Error ? error.message : "unexpected"}`
        );
        const last =
          world.seen.findLast(({ role }) => role === "browser")?.body ?? "";
        const cut = last.lastIndexOf('"tools"');
        console.log(
          `  the worker last saw: ${last.slice(Math.max(0, cut - 1500), cut)}`
        );
        console.log(
          `  links: ${sql("select state || ' ' || channel || ' ' || market from live_handoffs order by created_at desc limit 3")}`
        );
        console.log(
          `  tasks: ${sql("select status || ' ' || coalesce(question::text, '') from background_tasks order by created_at desc limit 2")}`
        );
        const lastId = telegramIds[nextPerson - 1];
        if (lastId !== undefined) {
          console.log(
            `  last said to them: ${JSON.stringify(spokenTo(lastId).slice(-4))}`
          );
        }
      } finally {
        sightings(
          world.seen.map(({ body }) => body).join("\n"),
          `the model requests of "${name}"`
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
    const callsTo = (chat: number) =>
      telegram
        .callsTo("sendMessage")
        .filter((item) => item.params.chat_id === String(chat));
    const spokenTo = (chat: number) => callsTo(chat).map(textOf);
    /**
     * Lines said to them, leaving out a job's card (LM5): one message that changes in place, going
     * out once a job has run 15 s on a channel that edits, keyed by its own [Stop] and
     * [What's left?]. It says where the job is, and nothing about a phone's connection.
     */
    const linesTo = (chat: number) =>
      callsTo(chat)
        .filter(
          (sent) =>
            !/t:[0-9a-f-]{8}:(?:stop|left)/u.test(
              JSON.stringify(sent.params.reply_markup ?? "")
            )
        )
        .map(textOf);
    const said = (chat: number, pattern: RegExp) =>
      spokenTo(chat).some((text) => pattern.test(text));
    // On an https address of ours the link opens inside Telegram (a `web_app` button), and on
    // anything else as a plain link button.
    const linkSentTo = (chat: number) => {
      const markup = z
        .object({
          reply_markup: z.object({
            inline_keyboard: z.array(
              z.array(
                z.object({
                  url: z.string().optional(),
                  web_app: z.object({ url: z.string() }).optional(),
                })
              )
            ),
          }),
        })
        .safeParse(
          callsTo(chat).findLast((item) =>
            JSON.stringify(item.params).includes("/live/")
          )?.params
        );
      const button = markup.success
        ? markup.data.reply_markup.inline_keyboard[0]?.[0]
        : undefined;
      return button?.web_app?.url ?? button?.url;
    };

    let nextPerson = 0;
    let nextMessage = 9000;
    const person = async (market: "us" | "in" = "us") => {
      const id = telegramIds[nextPerson];
      nextPerson += 1;
      if (id === undefined) throw new Error("Out of people.");
      const line = String(4000 + id - 8300);
      const number =
        market === "in"
          ? `+9198765${line.padStart(5, "0")}`
          : `+1202555${line}`;
      await admitOnTelegram({
        fake: telegram,
        deliver,
        fromId: id,
        phone: number,
        text: "hi",
      });
      sql(
        `update channel_identities set age_status = 'adult', age_method = 'self_declare' where external_id = '${String(id)}'`
      );
      return id;
    };
    const send = async (id: number, text: string) => {
      nextMessage += 1;
      await deliver(textUpdate(text, { fromId: id, messageId: nextMessage }));
    };
    const startJob = (job: string, label: string, assignment: string) =>
      call("start_task", {
        label,
        first_line: `on it: ${label}`,
        assignment: `[job:${job}] ${assignment}`,
        kind: "browser",
      });
    const reply = (message: string) =>
      call("eve__reply", { status: "failure", message, images: [] });
    const handOff = (
      job: string,
      path: string,
      reason: string,
      after: readonly ModelStep[],
      claims: readonly JsonObject[] = []
    ) => {
      world.browsers.set(job, [
        call("manage_browsers", {
          action: "create",
          start_url: `http://shop.example${path}`,
        }),
        call("browser_snapshot", (body) => ({ session_id: sessionIn(body) })),
        call("hand_to_person", (body) => ({
          session_id: sessionIn(body),
          site: "shop.example",
          reason,
        })),
        ...after,
      ]);
      world.workers.set(job, [
        call("run_browser", {
          message: `Task: ${job} at shop.example\n\n[job:${job}] Work on http://shop.example${path}.`,
        }),
        call("finish_task", {
          claims: [...claims],
          could_not_check: ["it is with them"],
        }),
      ]);
      world.coordinator.push(
        startJob(
          job,
          `${job} at shop.example`,
          `work on http://shop.example${path}`
        )
      );
    };
    const lastBrowserBody = () =>
      world.seen.findLast(({ role }) => role === "browser")?.body ?? "";
    const browserBodies = (job: string) =>
      world.seen
        .filter((item) => item.role === "browser" && item.job === job)
        .map(({ body }) => body)
        .join("\n");
    /** The buttons under the newest message in their chat that has a button with this label. */
    const buttonNamed = (chat: number, label: string) =>
      callsTo(chat)
        .map((sent) => {
          const written = z.string().safeParse(sent.params.reply_markup);
          const markup = z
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
            .safeParse(
              written.success
                ? JSON.parse(written.data)
                : sent.params.reply_markup
            );
          return markup.success
            ? markup.data.inline_keyboard
                .flat()
                .find(({ text }) => text === label)?.callback_data
            : undefined;
        })
        .findLast((data) => data !== undefined);
    /** Their tap on the button with this label, once it is in their chat. */
    const tapButton = async (chat: number, label: string) => {
      await until(
        () => buttonNamed(chat, label) !== undefined,
        `the "${label}" button`,
        60_000
      );
      await deliver(
        tapUpdate(buttonNamed(chat, label) ?? "", {
          fromId: chat,
          chatId: chat,
          label,
        })
      );
    };
    /** The live view's own choice before its link, as a login or a check names it (F34). */
    const liveChoiceOf = (chat: number) =>
      buttonNamed(chat, handoffChoiceWords.live) === undefined
        ? buttonNamed(chat, handoffChoiceWords.liveCheck) === undefined
          ? undefined
          : handoffChoiceWords.liveCheck
        : handoffChoiceWords.live;
    /**
     * The link in their chat. Before it, a login or a check asks how they want it done (F34): here
     * they tap the live view, so every scenario after the choice runs as before.
     */
    const linkFor = async (id: number) => {
      await until(
        () => linkSentTo(id) !== undefined || liveChoiceOf(id) !== undefined,
        "the live link or the choice before it",
        60_000
      );
      const live = liveChoiceOf(id);
      if (linkSentTo(id) === undefined && live !== undefined) {
        await tapButton(id, live);
      }
      await until(() => linkSentTo(id) !== undefined, "the live link", 60_000);
      return linkSentTo(id) ?? "";
    };
    const ended = (job: string) =>
      until(
        () => world.browsers.get(job)?.length === 0,
        `the worker of ${job} to carry on`,
        30_000
      );
    const gateShows = async (page: Page, words: string, ms = 15_000) => {
      await until(
        async () =>
          (await page.locator("#gate").isVisible()) &&
          (await page.locator("#gatemsg").textContent()) === words,
        `the phone to say "${words}"`,
        ms
      );
    };
    const taskSettled = () =>
      until(
        () =>
          ["done", "failed", "cancelled"].includes(
            sql(
              "select status from background_tasks order by created_at desc limit 1"
            )
          ),
        "the task to settle",
        60_000
      );
    const pageWords = (await import("../config/control-plane.ts")).default.copy
      .liveView;

    const everyRun = async () => {
      await scenario(
        "a CAPTCHA: the link, an inert GET, a second device refused, solved on the phone, handed back",
        async () => {
          const id = await person();
          handOff("cap", "/captcha", "captcha", [
            call("browser_snapshot", (body) => ({
              session_id: sessionIn(body),
            })),
            reply("They got through the check."),
          ]);
          await send(id, "do the thing at shop.example/captcha");
          const link = await linkFor(id);
          check(
            link.startsWith(`${publicUrl}/live/`),
            "the link is not on the public origin"
          );
          const linkMs = Date.now() - (world.handedAt.get("cap") ?? Date.now());
          numbers.push(
            `link in chat after the stop: ${String(linkMs)} ms (polled every 20 ms)`
          );
          const token = link.split("/").at(-1) ?? "";
          // Previews and HEADs read nothing and spend nothing.
          for (let fetchIndex = 0; fetchIndex < 3; fetchIndex += 1) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- One preview at a time.
            const got = await fetch(viaRadio(link));
            // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
            const headed = await fetch(viaRadio(link), { method: "HEAD" });
            check(
              got.status === 200 && headed.status === 200,
              `the inert page did not answer (GET ${String(got.status)}, HEAD ${String(headed.status)})`
            );
            check(
              got.headers.get("referrer-policy") === "no-referrer",
              "no referrer policy"
            );
            check(
              (got.headers.get("content-security-policy") ?? "").includes(
                "frame-ancestors"
              ),
              "no frame-ancestors"
            );
            // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
            await got.body?.cancel();
          }
          check(latest("state") === "offered", "a GET spent the link");
          // A form elsewhere cannot open it.
          const forged = await fetch(`${viaRadio(link)}/open`, {
            method: "POST",
            headers: {
              origin: "https://evil.example",
              "content-type": "application/json",
            },
            body: "{}",
          });
          check(forged.status === 403, "a cross-site open was let in");
          const opened = await phoneOpens(phoneBrowser, link);
          numbers.push(
            `first frame after the tap on Open: ${String(opened.firstFrameMs)} ms`
          );
          check(
            opened.firstFrameMs <= 2000,
            `first frame took ${String(opened.firstFrameMs)} ms`
          );
          await until(
            () => said(id, /opened on a phone just now/iu),
            "the opened notice"
          );
          // A second web device is refused, and offered a new link to the owner's chat only.
          const second = await fetch(`${viaRadio(link)}/open`, {
            method: "POST",
            headers: { origin: publicUrl, "content-type": "application/json" },
            body: "{}",
          });
          const secondAnswer = z
            .object({ gone: z.literal(true), relink: z.boolean() })
            .parse(await second.json());
          check(
            secondAnswer.relink,
            "a second device was not offered a relink"
          );
          check(
            sql(
              "select coalesce(held_by, 'agent') from browser_sessions order by created_at desc limit 1"
            ) === "person",
            "held_by is not person"
          );
          // Tap the check; it clears, and the viewer hands back by itself after 3 s.
          await opened.page.touchscreen.tap(100, 98 + 44);
          await ended("cap");
          const resumed = lastBrowserBody();
          check(
            /handed_back/u.test(resumed),
            "the worker was not told it was handed back"
          );
          check(
            world.seen.every(({ body }) => !body.includes(token)),
            "the token reached some model request"
          );
          check(
            latest("state") === "returned",
            "the row did not settle as returned"
          );
          await opened.context.close();
        }
      );

      await scenario(
        "a login with a canary: none of it reaches a model, a table or a log; their press stops the agent's",
        async () => {
          const id = await person();
          handOff("login", "/login", "login", [
            call("browser_snapshot", (body) => ({
              session_id: sessionIn(body),
            })),
            call("browser_act", (body) => ({
              session_id: sessionIn(body),
              action: "click",
              ref: refIn(body, "Book now"),
            })),
            reply("They booked it themselves; the page shows it."),
          ]);
          await send(id, "sign in at shop.example/login for me");
          const opened = await phoneOpens(phoneBrowser, await linkFor(id));
          await opened.page.touchscreen.tap(100, 82 + 44);
          await sleep(400);
          await opened.page.keyboard.type(canaryEmail, { delay: 10 });
          await opened.page.touchscreen.tap(100, 142 + 44);
          await sleep(400);
          await opened.page.keyboard.type(canaryPassword, { delay: 10 });
          await sleep(400);
          await opened.page.touchscreen.tap(100, 242 + 44);
          await until(
            () => site.booked === 1,
            "their own press to reach the site"
          );
          await opened.page.locator("#done").click();
          await ended("login");
          check(
            site.booked === 1,
            `the agent pressed Book again (${String(site.booked)} bookings)`
          );
          const bodies = world.seen.map(({ body }) => body).join("\n");
          check(
            /They may have done this already/u.test(bodies),
            "the agent's press was not refused after theirs"
          );
          check(
            canaryMarks.every((mark) => !bodies.includes(mark)),
            "a canary reached a model request"
          );
          check(
            said(id, /pressed Book now yourself/iu),
            "no 'you pressed it' line"
          );
          await opened.context.close();
        }
      );

      // The choices before the link (F34) -------------------------------------------------
      const liveRows = () => Number(sql("select count(*) from live_handoffs"));
      const heldBy = () =>
        sql(
          "select coalesce(held_by, 'agent') from browser_sessions order by created_at desc limit 1"
        );
      await scenario(
        "choices before the link: send me the site, its link goes, nothing is minted, the worker stops",
        async () => {
          const id = await person();
          const before = liveRows();
          handOff("sendsite", "/captcha", "captcha", [
            reply("It is theirs to do on the site."),
          ]);
          await send(id, "get past the check at shop.example/captcha");
          await until(
            () => buttonNamed(id, handoffChoiceWords.liveCheck) !== undefined,
            "the choices before the link"
          );
          check(
            [handoffChoiceWords.skip, handoffChoiceWords.site].every(
              (label) => buttonNamed(id, label) !== undefined
            ),
            "a check was not offered Open it, Skip this site and Send me the site instead"
          );
          check(
            buttonNamed(id, handoffChoiceWords.saved) === undefined,
            "a check was offered a saved login"
          );
          check(liveRows() === before, "a link was minted before the choice");
          await tapButton(id, handoffChoiceWords.site);
          await ended("sendsite");
          check(
            /outcome: sent_site/u.test(browserBodies("sendsite")),
            "the worker was not told the site went to them"
          );
          check(
            said(
              id,
              /Here's shop\.example to do it there yourself: https:\/\/shop\.example\//u
            ),
            "the site's link did not go to them"
          );
          check(liveRows() === before, "a live link was minted");
          check(heldBy() !== "person", "the browser stayed theirs");
        }
      );

      await scenario(
        "choices before the link: skip this site, nothing is minted, the worker leaves the site",
        async () => {
          const id = await person();
          const before = liveRows();
          handOff("skipsite", "/captcha", "captcha", [
            reply("Skipped that site."),
          ]);
          await send(id, "get past the check at shop.example/captcha");
          await tapButton(id, handoffChoiceWords.skip);
          await ended("skipsite");
          check(
            /outcome: skipped_site/u.test(browserBodies("skipsite")),
            "the worker was not told to skip the site"
          );
          check(liveRows() === before, "a live link was minted");
          check(heldBy() !== "person", "the browser stayed theirs");
        }
      );

      await scenario(
        "choices before the link: use my saved login, offered only with one in the vault, and nothing is minted",
        async () => {
          const id = await person();
          // A login their vault holds for the site, by its label alone: no secret is read here.
          const userId = sql(
            `select user_id from channel_identities where external_id = '${String(id)}' limit 1`
          );
          const workspace = `personal:${createHash("sha256")
            .update(`better-auth:${userId}`)
            .digest("hex")
            .slice(0, 32)}`;
          sql(
            `insert into workspaces (id) values ('${workspace}') on conflict do nothing`
          );
          sql(
            `insert into vault_items (id, workspace_id, kind, label, account) values ('vault-e2e-${String(id)}', '${workspace}', 'login', 'shop.example', 'asha')`
          );
          const before = liveRows();
          handOff("saved", "/login", "login", [reply("Used the saved login.")]);
          await send(id, "sign in at shop.example/login for me");
          await until(
            () => buttonNamed(id, handoffChoiceWords.saved) !== undefined,
            "the saved login's choice"
          );
          check(
            [handoffChoiceWords.live, handoffChoiceWords.site].every(
              (label) => buttonNamed(id, label) !== undefined
            ),
            "a login was not offered I'll type them myself and Send me the site instead"
          );
          await tapButton(id, handoffChoiceWords.saved);
          await ended("saved");
          check(
            /outcome: use_saved_login/u.test(browserBodies("saved")),
            "the worker was not told to use the saved login"
          );
          check(liveRows() === before, "a live link was minted");
        }
      );

      await scenario(
        "choices before the link: a details question's third answer opens the live view on the fields",
        async () => {
          const id = await person();
          world.browsers.set("typeit", [
            call("manage_browsers", {
              action: "create",
              start_url: "http://shop.example/login",
            }),
            call("browser_snapshot", (body) => ({
              session_id: sessionIn(body),
            })),
            call("share_details", (body) => ({
              session_id: sessionIn(body),
              site: "shop.example",
              details: ["email"],
            })),
            call("hand_to_person", (body) => ({
              session_id: sessionIn(body),
              site: "shop.example",
              reason: "details",
            })),
            reply("They typed their own details."),
          ]);
          world.workers.set("typeit", [
            call("run_browser", {
              message:
                "Task: typeit at shop.example\n\n[job:typeit] Sign in on http://shop.example/login.",
            }),
            call("finish_task", {
              claims: [],
              could_not_check: ["it is with them"],
            }),
          ]);
          world.coordinator.push(
            startJob(
              "typeit",
              "typeit at shop.example",
              "sign in on http://shop.example/login"
            )
          );
          await send(id, "sign in at shop.example/login with my email");
          await tapButton(id, "I'll type them myself");
          // Details mint at once: they already chose the live view, so nothing more is asked.
          await until(
            () => linkSentTo(id) !== undefined,
            "the live link",
            60_000
          );
          const link = linkSentTo(id) ?? "";
          check(
            /outcome: type_themselves/u.test(browserBodies("typeit")),
            "the worker was not told they type them"
          );
          check(
            latest("reason") === "details",
            "the live view was not on their details"
          );
          const opened = await phoneOpens(phoneBrowser, link);
          await opened.page.locator("#done").click();
          await ended("typeit");
          await opened.context.close();
        }
      );

      await scenario(
        "a sign-in pop-up and a one-time code: followed on the phone with real taps, and handed back",
        async () => {
          const id = await person();
          handOff("otp", "/otp", "two_factor", [
            call("browser_snapshot", (body) => ({
              session_id: sessionIn(body),
            })),
            reply("They signed in and entered the code."),
          ]);
          await send(
            id,
            "sign me in at shop.example/otp, it'll text me a code"
          );
          const opened = await phoneOpens(phoneBrowser, await linkFor(id));
          // The provider's window opens over the page, and the stream follows it.
          await opened.page.touchscreen.tap(100, 82 + 44);
          await sleep(1500);
          await opened.page.touchscreen.tap(100, 82 + 44);
          await until(
            () => site.signedIn === 1,
            "the pop-up's sign-in",
            15_000
          );
          // It closed itself; the stream is back on the page, which now says who signed in.
          await sleep(1500);
          await opened.page.touchscreen.tap(100, 192 + 44);
          await sleep(400);
          await opened.page.keyboard.type(canaryCode, { delay: 10 });
          await sleep(400);
          await opened.page.touchscreen.tap(100, 252 + 44);
          await until(
            () => site.codes.includes(canaryCode),
            "their code to reach the site"
          );
          await opened.page.locator("#done").click();
          await ended("otp");
          check(
            /handed_back/u.test(lastBrowserBody()),
            "the worker was not told it was handed back"
          );
          check(
            world.seen.every(({ body }) => !body.includes(canaryCode)),
            "the code reached a model request"
          );
          await opened.context.close();
        }
      );

      await scenario(
        "stop in chat ends it, ok is never a hand-back, and the agent is told cancelled",
        async () => {
          const id = await person();
          handOff("stop", "/captcha", "captcha", [reply("They stopped it.")]);
          await send(id, "do the check at shop.example/captcha");
          const opened = await phoneOpens(phoneBrowser, await linkFor(id));
          await send(id, "ok");
          await sleep(1500);
          check(latest("state") === "opened", "ok handed it back");
          await send(id, "stop");
          await ended("stop");
          check(
            lastBrowserBody().includes(
              "They stopped it. Do nothing more on this site."
            ),
            "the worker was not told cancelled"
          );
          await gateShows(opened.page, pageWords.page.ended, 10_000);
          await opened.context.close();
        }
      );

      await scenario(
        "expiry on a fake clock: a link nobody opened runs out, the agent is told, and it opens nothing after",
        async () => {
          const id = await person();
          handOff("exp", "/captcha", "captcha", [
            reply("They did not open it."),
          ]);
          await send(id, "do the check at shop.example/captcha");
          const link = await linkFor(id);
          // Nothing is due yet, so the sweep ends nothing.
          check((await sweep()) === 0, "the sweep ended a link with time left");
          sql(
            "update live_handoffs set link_expires_at = now() - interval '1 second' where state = 'offered'"
          );
          check((await sweep()) >= 1, "the sweep did not end the link");
          await ended("exp");
          check(latest("state") === "expired", "the row is not expired");
          check(
            lastBrowserBody().includes("They did not open it."),
            "the worker was not told it expired"
          );
          await until(
            () => said(id, /that link ran out/iu),
            "the expired line"
          );
          // A second sweep says nothing again.
          const lines = spokenTo(id).length;
          await sweep();
          await sleep(500);
          check(spokenTo(id).length === lines, "the sweep said a line twice");
          const late = await fetch(`${viaRadio(link)}/open`, {
            method: "POST",
            headers: { origin: publicUrl, "content-type": "application/json" },
            body: "{}",
          });
          check(
            JSON.stringify(await late.json()) === '{"gone":true}',
            "a link that ran out still opened"
          );
        }
      );

      await scenario(
        "expiry on a fake clock: a session at its cap ends on the phone, and the agent is told",
        async () => {
          const id = await person();
          handOff("cap15", "/captcha", "captcha", [reply("It ran out.")]);
          await send(id, "do the check at shop.example/captcha");
          const opened = await phoneOpens(phoneBrowser, await linkFor(id));
          sql(
            "update live_handoffs set session_ends_at = now() - interval '1 second' where state = 'opened'"
          );
          check((await sweep()) >= 1, "the sweep did not end the session");
          await ended("cap15");
          check(latest("state") === "expired", "the row is not expired");
          await gateShows(opened.page, pageWords.page.ended);
          await opened.context.close();
        }
      );

      await scenario(
        "abandonment on a fake clock: still there? once, then abandoned, the browser left as it was",
        async () => {
          const id = await person();
          handOff("idle", "/login", "login", [reply("They went quiet.")]);
          await send(id, "sign in at shop.example/login for me");
          const opened = await phoneOpens(phoneBrowser, await linkFor(id));
          await opened.page.touchscreen.tap(100, 82 + 44);
          await sleep(400);
          await opened.page.keyboard.type(canaryEmail.slice(0, 5), {
            delay: 10,
          });
          await sleep(500);
          sql(
            "update live_handoffs set opened_at = now() - interval '5 minutes', active_at = now() - interval '5 minutes' where state = 'opened'"
          );
          await sweep();
          await until(() => said(id, /still there\?/iu), "still there?");
          await sweep();
          await sleep(500);
          check(
            spokenTo(id).filter((text) => /still there\?/iu.test(text))
              .length === 1,
            "still there? was said twice"
          );
          check(latest("state") === "opened", "it ended at 5 minutes");
          sql(
            "update live_handoffs set opened_at = now() - interval '7 minutes', active_at = now() - interval '7 minutes' where state = 'opened'"
          );
          check((await sweep()) >= 1, "the sweep did not abandon it");
          await ended("idle");
          check(latest("state") === "abandoned", "the row is not abandoned");
          check(
            lastBrowserBody().includes("Do not touch this browser again."),
            "the worker was not told it was abandoned"
          );
          await until(
            () => said(id, /where you stopped, and i won't touch it/iu),
            "the abandoned line"
          );
          check(
            sql(
              "select coalesce(held_by, 'agent') from browser_sessions order by created_at desc limit 1"
            ) === "person",
            "the browser was taken back from them"
          );
          await gateShows(opened.page, pageWords.page.ended);
          await opened.context.close();
        }
      );

      await scenario(
        "a reconnect after 30 s offline: the same phone picks it up, nothing is said, and a tap still lands",
        async () => {
          const id = await person();
          pages.set(
            "/probe",
            pageHtml(
              `<div id="p" class="at" style="top:0;left:0;width:390px;height:744px;background:#123456" onclick="this.style.background=this.style.background==='rgb(250, 200, 10)'?'#123456':'rgb(250, 200, 10)'"></div>`
            )
          );
          handOff("radio", "/probe", "person_asked", [reply("Back again.")]);
          await send(id, "let me do it myself at shop.example/probe");
          const opened = await phoneOpens(phoneBrowser, await linkFor(id));
          const linesBefore = linesTo(id).length;
          // The phone loses its signal: its side of the socket goes, and the server is not told.
          await opened.context.setOffline(true);
          radio.cut();
          await until(
            async () => await opened.page.locator("#net").isVisible(),
            "the reconnecting banner",
            5000
          );
          await sleep(30_000);
          check(
            latest("state") === "opened",
            "the handoff ended while offline"
          );
          const backAt = Date.now();
          radio.back();
          await opened.context.setOffline(false);
          await until(
            async () => !(await opened.page.locator("#net").isVisible()),
            "the phone to be back",
            15_000
          );
          const backMs = Date.now() - backAt;
          numbers.push(
            `back on screen after 30 s offline: ${String(backMs)} ms from the signal returning`
          );
          check(backMs <= 3000, `it took ${String(backMs)} ms to come back`);
          // The dead connection is let go at last, as the server's timeout would.
          await sleep(1000);
          radio.letGo();
          await sleep(4000);
          check(latest("dropped_at") === "", "the row still says it dropped");
          check(
            !(await opened.page.locator("#gate").isVisible()),
            "the dead socket's end reached the phone"
          );
          let shown = await pixelAt(opened.page, 200, 300);
          for (let tap = 0; tap < 2; tap += 1) {
            const before = shown;
            // oxlint-disable-next-line eslint/no-await-in-loop -- One tap, then its pixel.
            await opened.page.touchscreen.tap(200, 300 + 44);
            // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
            await until(
              async () => {
                shown = await pixelAt(opened.page, 200, 300);
                return shown !== before;
              },
              "a tap after the reconnect to land",
              5000
            );
            // oxlint-disable-next-line eslint/no-await-in-loop -- Two taps inside 300 ms are a zoom.
            await sleep(350);
          }
          check(
            linesTo(id).length === linesBefore,
            `a line was said about a 30 s drop: ${linesTo(id).slice(linesBefore).join(" | ")}`
          );
          await opened.page.locator("#done").click();
          await ended("radio");
          check(latest("state") === "returned", "it was not handed back");
          await opened.context.close();
        }
      );

      await scenario(
        "you do it gets the fixed line; I'll finish it myself ends it as theirs, and the judge refuses booked",
        async () => {
          const id = await person();
          handOff(
            "mine",
            "/login",
            "login",
            [reply("Booked the table for them.")],
            [{ text: "Your table is booked for 8pm.", evidence: [] }]
          );
          await send(id, "book me in at shop.example/login");
          const opened = await phoneOpens(phoneBrowser, await linkFor(id));
          await send(id, "you do it");
          await until(
            () => said(id, /a check only you can do/iu),
            "the only-you line"
          );
          check(latest("state") === "opened", "you do it changed the handoff");
          await opened.page.touchscreen.tap(100, 82 + 44);
          await sleep(400);
          await opened.page.keyboard.type(canaryEmail, { delay: 10 });
          await opened.page.touchscreen.tap(100, 142 + 44);
          await sleep(400);
          await opened.page.keyboard.type(canaryPassword, { delay: 10 });
          await sleep(400);
          await opened.page.touchscreen.tap(100, 242 + 44);
          await until(() => site.booked === 1, "their own press");
          const judgeFrom = Date.now();
          await send(id, "I'll finish it myself");
          await ended("mine");
          check(
            latest("state") === "finished_by_person",
            "the row did not settle as theirs"
          );
          check(
            lastBrowserBody().includes("They finished it themselves."),
            "the worker was not told it was theirs"
          );
          await until(
            () => said(id, /is yours from here/iu),
            "the finished-by-you line"
          );
          await gateShows(opened.page, pageWords.page.ended);
          await taskSettled();
          // The judge's own record: a claim blocked for want of a receipt, and nothing kept.
          await until(
            () =>
              Number(
                sql(
                  `select count(*) from telemetry_points where name = 'judge.claim' and labels->>'outcome' = 'blocked' and labels->>'id' = 'no_receipt' and at >= to_timestamp(${String(judgeFrom / 1000)})`
                )
              ) >= 1,
            "the judge to block the booked claim"
          );
          const judged = z
            .object({ kept: z.array(z.unknown()).default([]) })
            .parse(
              JSON.parse(
                sql(
                  "select coalesce(judged::text, '{}') from background_tasks order by created_at desc limit 1"
                )
              )
            );
          check(judged.kept.length === 0, "the judge kept the booked claim");
          await sleep(1500);
          const toThem = spokenTo(id).join("\n");
          // A claim that it was booked: "booked" with no "nothing", "not", "never" or "no" in the
          // three words before it. "Nothing booked" and "it isn't booked" say the opposite.
          const claimsBooked = [...toThem.matchAll(/\bbooked\b/giu)].some(
            (match) =>
              !/\b(?:nothing|not|never|no|isn't|wasn't|hasn't|haven't|aren't)\b(?:\s+\S+){0,2}\s*$/iu.test(
                toThem.slice(Math.max(0, match.index - 40), match.index)
              )
          );
          check(
            !claimsBooked,
            `they were told it was booked: ${toThem
              .split(/(?<=[.!?\n])\s*/u)
              .filter((sentence) => /\bbooked\b/iu.test(sentence))
              .join(" | ")}`
          );
          check(site.booked === 1, "the agent pressed Book after them");
          await opened.context.close();
        }
      );

      await scenario(
        "keep me signed in: ticked on the phone, sealed in the vault, and a later browser is signed in",
        async () => {
          const id = await person();
          handOff("keep", "/keep", "login", [
            call("browser_snapshot", (body) => ({
              session_id: sessionIn(body),
            })),
            reply("They signed in and kept it."),
          ]);
          await send(
            id,
            "sign me in at shop.example/keep and keep me signed in"
          );
          const opened = await phoneOpens(phoneBrowser, await linkFor(id));
          await opened.page.locator("#more").click();
          check(
            await opened.page.locator("#keeprow").isVisible(),
            "keep me signed in was not offered in the US"
          );
          await opened.page.locator("#more").click();
          await opened.page.touchscreen.tap(100, 82 + 44);
          await sleep(400);
          await opened.page.keyboard.type(canaryEmail, { delay: 10 });
          await opened.page.touchscreen.tap(100, 142 + 44);
          await sleep(400);
          await opened.page.keyboard.type(canaryPassword, { delay: 10 });
          await sleep(400);
          await opened.page.touchscreen.tap(100, 202 + 44);
          await until(() => site.sid !== "", "the site's session cookie");
          await opened.page.locator("#more").click();
          await opened.page.locator("#keep").check();
          await opened.page.locator("#more").click();
          await opened.page.locator("#done").click();
          await ended("keep");
          await until(
            () =>
              sql(
                "select count(*) from vault_items where kind = 'signin_session' and workspace_id = (select workspace_id from live_handoffs order by created_at desc limit 1)"
              ) === "1",
            "the kept sign-in in the vault"
          );
          check(
            !dumpTables().includes(site.sid),
            "the kept cookie is in a table unsealed"
          );
          check(
            world.seen.every(({ body }) => !body.includes(site.sid)),
            "the kept cookie reached a model"
          );
          await taskSettled();
          // A later job opens a browser on that site, and it is signed in.
          world.browsers.set("again", [
            call("manage_browsers", {
              action: "create",
              start_url: "http://shop.example/whoami",
            }),
            reply("Opened the account page."),
          ]);
          world.workers.set("again", [
            call("run_browser", {
              message:
                "Task: again at shop.example\n\n[job:again] Open http://shop.example/whoami.",
            }),
            call("finish_task", { claims: [], could_not_check: [] }),
          ]);
          world.coordinator.push(
            startJob(
              "again",
              "account at shop.example",
              "open http://shop.example/whoami"
            )
          );
          await send(id, "now open my account page at shop.example/whoami");
          await until(
            () => site.cookies.length > 0,
            "the later browser on the site"
          );
          check(
            site.cookies.some((cookie) => cookie.includes(`sid=${site.sid}`)),
            `the later browser was not signed in (${site.cookies.join("; ")})`
          );
          await ended("again");
          await opened.context.close();
        }
      );

      await scenario(
        "India: a check is handed over, keep me signed in is never offered, and a forced save keeps nothing",
        async () => {
          const id = await person("in");
          handOff("india", "/captcha", "captcha", [
            call("browser_snapshot", (body) => ({
              session_id: sessionIn(body),
            })),
            reply("They got through."),
          ]);
          await send(id, "do the check at shop.example/captcha");
          const link = await linkFor(id);
          check(latest("market") === "in", "the handoff is not India's");
          const opened = await phoneOpens(phoneBrowser, link);
          await opened.page.locator("#more").click();
          check(
            !(await opened.page.locator("#keeprow").isVisible()),
            "keep me signed in was offered in India"
          );
          await opened.page.locator("#more").click();
          // Even a phone that says keep anyway keeps nothing.
          await opened.page.evaluate(() => {
            const box = document.querySelector<HTMLInputElement>("#keep");
            if (box) box.checked = true;
          });
          await opened.page.touchscreen.tap(100, 98 + 44);
          await ended("india");
          await taskSettled();
          check(
            sql(
              `select count(*) from vault_items v join live_handoffs h on h.workspace_id = v.workspace_id where h.market = 'in' and v.kind = 'signin_session'`
            ) === "0",
            "a sign-in was kept in India"
          );
          await opened.context.close();
        }
      );

      await scenario(
        "an agent snapshot mid-handoff: another job of theirs is refused the held browser, and reads nothing",
        async () => {
          const id = await person();
          handOff("held", "/login", "login", [
            call("browser_snapshot", (body) => ({
              session_id: sessionIn(body),
            })),
            reply("They signed in."),
          ]);
          await send(id, "sign in at shop.example/login for me");
          const opened = await phoneOpens(phoneBrowser, await linkFor(id));
          await opened.page.touchscreen.tap(100, 82 + 44);
          await sleep(400);
          await opened.page.keyboard.type(canaryEmail, { delay: 10 });
          await sleep(600);
          const held = sql(
            "select session_id from browser_sessions where held_by = 'person' order by created_at desc limit 1"
          );
          check(held.length > 0, "no held browser");
          const peek = { session_id: held };
          world.browsers.set("peek", [
            call("browser_snapshot", peek),
            call("capture_browser_image", { ...peek, milestone: "review" }),
            call("browser_act", { ...peek, action: "click", ref: "e1" }),
            reply("Could not read it."),
          ]);
          world.workers.set("peek", [
            call("run_browser", {
              message: `Task: peek at shop.example\n\n[job:peek] Read browser ${held}.`,
            }),
            call("finish_task", { claims: [], could_not_check: ["held"] }),
          ]);
          world.coordinator.push(
            startJob("peek", "peek at shop.example", "read the open page")
          );
          await send(id, "and while you wait, read me what that page says");
          // At `internal` a browser job opens with no question, whatever the session read (CC2,
          // which revises RC3 there), so nothing here waits on one.
          // A press on a browser they hold is refused without asking them (decision IW3): a yes
          // could press nothing, since the tool refuses before the port.
          await ended("peek");
          check(
            !said(id, /Okay to open a browser/iu),
            "they were asked whether to open a browser at internal (CC2)"
          );
          check(
            !said(id, /Okay to press this in the browser/iu),
            "they were asked about a press on the browser they hold"
          );
          const peeked = browserBodies("peek");
          const refusals =
            peeked.split("They have this browser now").length - 1;
          check(
            refusals >= 3,
            `the held browser was not refused three times (${String(refusals)})`
          );
          check(
            canaryMarks.every((mark) => !peeked.includes(mark)),
            "the peeking job read what they typed"
          );
          check(latest("state") === "opened", "the peek ended the handoff");
          await opened.page.locator("#done").click();
          await ended("held");
          await opened.context.close();
        }
      );

      await scenario(
        "cross-site: a link to another site is held on the phone with a notice, and that site hears nothing",
        async () => {
          const id = await person();
          handOff("cross", "/cross", "person_asked", [reply("They stayed.")]);
          await send(id, "let me do it myself at shop.example/cross");
          const opened = await phoneOpens(phoneBrowser, await linkFor(id));
          await opened.page.touchscreen.tap(100, 90 + 44);
          await until(
            async () =>
              (await opened.page.locator("#notice").isVisible()) &&
              (await opened.page.locator("#notice").textContent()) ===
                pageWords.notices.other_site,
            "the other-site notice"
          );
          await sleep(1000);
          check(
            !site.hosts.includes("elsewhere.example"),
            "the other site was reached"
          );
          await opened.page.locator("#done").click();
          await ended("cross");
          check(
            /shop\.example/u.test(lastBrowserBody()) &&
              !/elsewhere\.example\/landing/u.test(lastBrowserBody()),
            "the page moved to the other site"
          );
          await opened.context.close();
        }
      );

      await scenario(
        "the ctl kill switch mid-handoff: the phone is told within seconds, the browser closes, the link is dead",
        async () => {
          const id = await person();
          handOff("kill", "/login", "login", [reply("It closed.")]);
          await send(id, "sign in at shop.example/login for me");
          const link = await linkFor(id);
          const opened = await phoneOpens(phoneBrowser, link);
          await opened.page.touchscreen.tap(100, 82 + 44);
          await sleep(400);
          await opened.page.keyboard.type(canaryEmail.slice(0, 6), {
            delay: 10,
          });
          try {
            const ctlStarted = Date.now();
            runCtl(
              "set",
              "markets.us.features.liveView",
              "false",
              "--reason",
              "e2e kill switch"
            );
            // Measured from the row written, after the command's own start-up.
            const killedAt = Date.now();
            numbers.push(
              `pnpm ctl set itself: ${String(killedAt - ctlStarted)} ms`
            );
            await gateShows(opened.page, pageWords.page.gone, 20_000);
            const killMs = Date.now() - killedAt;
            numbers.push(
              `kill switch to the phone ended: ${String(killMs)} ms (config refresh 5 s, socket check 1 s)`
            );
            check(killMs <= 8000, `the kill took ${String(killMs)} ms`);
            await ended("kill");
            check(latest("state") === "gone", "the row is not gone");
            check(
              lastBrowserBody().includes(
                "The browser closed while they had it."
              ),
              "the worker was not told it closed"
            );
            await until(
              () =>
                sql(
                  "select count(*) from browser_sessions where held_by = 'person'"
                ) === "0",
              "the held browser to close"
            );
            await until(
              () => said(id, /that browser closed/iu),
              "the closed line"
            );
            const again = await fetch(`${viaRadio(link)}/open`, {
              method: "POST",
              headers: {
                origin: publicUrl,
                "content-type": "application/json",
              },
              body: "{}",
            });
            check(
              JSON.stringify(await again.json()) === '{"gone":true}',
              "the link opened after the kill"
            );
          } finally {
            runCtl(
              "unset",
              "markets.us.features.liveView",
              "--reason",
              "e2e kill switch over"
            );
            // The next scenario waits for the server to read it back on.
            await sleep(5500);
          }
          await opened.context.close();
        }
      );

      await scenario(
        "the gate: through the public origin only the live view answers, and nothing else is open",
        async () => {
          for (const [method, path] of [
            // The health check is open through the ingress, as production's Caddy has it (RH1).
            ["GET", "/eve/v1/info"],
            ["POST", "/webhooks/telegram"],
            ["POST", "/internal/live/sweep"],
            ["POST", "/internal/messaging/sweep"],
            ["GET", "/ops"],
            ["GET", "/"],
          ] as const) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time.
            const answer = await fetch(`${radioUrl}${path}`, {
              method,
              headers: { authorization: `Bearer ${sweepSecret}` },
            });
            check(
              answer.status === 404,
              `${method} ${path} answered ${String(answer.status)} through the gate`
            );
            // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
            await answer.body?.cancel();
          }
          const direct = await fetch(`${baseUrl}/eve/v1/health`);
          check(direct.ok, "the server itself stopped answering");
        }
      );

      // Watching (decision SW3, N7) -------------------------------------------------------
      /** A job on the watched page: Next pressed a few times, a few seconds apart, as a model would. */
      const watchedJob = (job: string, presses: number, gapMs: number) => {
        world.browsers.set(job, [
          call("manage_browsers", {
            action: "create",
            start_url: "http://shop.example/watch",
          }),
          call("browser_snapshot", (body) => ({
            session_id: sessionIn(body),
          })),
          ...Array.from({ length: presses }, () =>
            slowly(
              gapMs,
              call("browser_act", (body) => ({
                session_id: sessionIn(body),
                action: "click",
                ref: refIn(body, "Next"),
              }))
            )
          ),
          reply(`Pressed Next ${String(presses)} times.`),
        ]);
        world.workers.set(job, [
          call("run_browser", {
            message: `Task: ${job} at shop.example\n\n[job:${job}] Press Next on http://shop.example/watch.`,
          }),
          call("finish_task", {
            claims: [],
            could_not_check: ["nothing to check"],
          }),
        ]);
        world.coordinator.push(
          startJob(
            job,
            `${job} at shop.example`,
            "press next on http://shop.example/watch"
          )
        );
      };
      const buttonsSchema = z.object({
        inline_keyboard: z.array(
          z.array(
            z.looseObject({
              text: z.string(),
              url: z.string().optional(),
              web_app: z.object({ url: z.string() }).optional(),
              callback_data: z.string().optional(),
            })
          )
        ),
      });
      /** The buttons under the newest picture in their chat. */
      const pictureButtons = (chat: number) => {
        const photo = telegram
          .callsTo("sendPhoto")
          .findLast((item) => item.params.chat_id === String(chat));
        if (!photo) return [];
        const written = z.string().safeParse(photo.params.reply_markup);
        const markup = buttonsSchema.safeParse(
          written.success ? JSON.parse(written.data) : photo.params.reply_markup
        );
        return markup.success ? markup.data.inline_keyboard.flat() : [];
      };
      const watchLinkIn = (chat: number) =>
        pictureButtons(chat).find(({ text }) => text === pageWords.screen.watch)
          ?.web_app?.url;
      /** The job's browser is open, so the coordinator has a screen to share. */
      const browserOpen = () =>
        until(
          () =>
            Number(
              sql(
                "select count(*) from browser_sessions b join background_tasks t on t.id = b.task_id where t.status in ('running', 'waiting_approval')"
              )
            ) > 0,
          "the job's browser to open",
          60_000
        );
      const watchOpens = async (link: string) => {
        const opened = await phoneOpens(phoneBrowser, link);
        await until(
          async () => opened.page.locator("#takebtn").isVisible(),
          "the phone to watch",
          10_000
        );
        return opened;
      };

      await scenario(
        "watch: the job's screen shared with Watch live, frames while the agent works, and nothing from the phone reaches the page",
        async () => {
          const id = await person();
          watchedJob("watch", 5, 3000);
          await send(id, "press next a few times at shop.example/watch");
          await browserOpen();
          world.coordinator.push(
            call("share_live_view", {}),
            say("Here's my screen.")
          );
          await send(id, "can I watch you do it live? show me the browser");
          await until(
            () => watchLinkIn(id) !== undefined,
            "a picture with Watch live",
            30_000
          );
          const link = watchLinkIn(id) ?? "";
          check(
            link.startsWith(`${publicUrl}/live/`),
            "the watch link is not on the public origin"
          );
          check(
            sql(
              "select kind from live_handoffs order by created_at desc limit 1"
            ) === "watch",
            "no watch row"
          );
          // The take address serves the same inert page, from the server itself.
          const taking = await fetch(
            link.replace(`${publicUrl}/live/`, `${baseUrl}/live/take/`)
          );
          check(taking.status === 200, "the take address answered no page");
          await taking.body?.cancel();
          const opened = await watchOpens(link);
          numbers.push(
            `watch: first frame after the tap on Open: ${String(opened.firstFrameMs)} ms`
          );
          check(
            await opened.page.locator("#done").isHidden(),
            "a watching screen offers Done"
          );
          // Frames follow the agent's own presses.
          const firstColour = await pixelAt(opened.page, 30, 60);
          const pressedBefore = site.nexts.length;
          await until(
            () => site.nexts.length > pressedBefore,
            "the agent's next press",
            20_000
          );
          await until(
            async () => (await pixelAt(opened.page, 30, 60)) !== firstColour,
            "a new frame after the agent's press",
            10_000
          );
          // A tap on the phone reaches nothing: the person's Mine is never pressed.
          await opened.page.touchscreen.tap(270, 540 + 44 + 20);
          await sleep(1500);
          check(site.mines.length === 0, "a watching phone pressed the page");
          check(
            sql(
              "select coalesce(held_by, 'agent') from browser_sessions order by created_at desc limit 1"
            ) === "agent",
            "watching took the browser from the agent"
          );
          await ended("watch");
          await gateShows(opened.page, pageWords.page.ended, 70_000);
          check(
            site.nexts.length === 5,
            "the agent did not press Next 5 times"
          );
          // The job's own screen (SW4): one picture in the chat, changed in place as it worked,
          // with Stop under it, and settled when the job ended. Where one reply holds (every market
          // since v0.31.0: `oneReply.offIn` is empty), the screen sends no first frame (ONR6, which
          // supersedes SW4's screen as to sending): the picture Watch live came on, which they asked
          // for, is how they watch, and the screen's changes in place are checked only where it goes.
          const screenSends = !(oneReply.on && !oneReply.offIn.includes("us"));
          const sentScreens = telegram
            .callsTo("sendPhoto")
            .filter(
              (item) =>
                item.params.chat_id === String(id) &&
                z
                  .string()
                  .catch("")
                  .parse(item.params.caption)
                  .startsWith("watch at shop.example ·")
            );
          const picturesSent = telegram
            .callsTo("sendPhoto")
            .filter((item) => item.params.chat_id === String(id));
          check(
            sentScreens.length === (screenSends ? 1 : 0),
            `the job's screen went ${String(sentScreens.length)} times, not ${screenSends ? "once" : "at all where one reply holds (ONR6)"} (pictures sent: ${picturesSent
              .map((item) =>
                JSON.stringify(z.string().catch("").parse(item.params.caption))
              )
              .join(" | ")})`
          );
          if (!screenSends) {
            await opened.context.close();
            return;
          }
          // The screen says where the browser is in its own words; the picture Watch live came on
          // says whose page it shows.
          const screen = telegram
            .messagesIn(id)
            .find(
              ({ method, caption }) =>
                method === "sendPhoto" &&
                caption?.includes("On shop.example.") === true
            );
          check(
            (screen?.edits ?? 0) >= 2,
            `the screen changed in place ${String(screen?.edits ?? 0)} times`
          );
          numbers.push(
            `the job's screen: one picture, changed in place ${String(screen?.edits ?? 0)} times for 5 presses`
          );
          // Settled once the job ends: its last frame, said as where the browser got to.
          await until(
            () =>
              telegram
                .messagesIn(id)
                .find(({ messageId }) => messageId === screen?.messageId)
                ?.caption?.startsWith(pageWords.screen.ended) === true,
            "the screen to settle on where the browser got to",
            30_000
          );
          await opened.context.close();
        }
      );

      await scenario(
        "watch-take-over: Take over on the same screen, the agent waits, their own press lands, and handing back watches again",
        async () => {
          const id = await person();
          watchedJob("takeover", 5, 2500);
          await send(id, "press next a few times at shop.example/watch");
          await browserOpen();
          world.coordinator.push(
            call("share_live_view", {}),
            say("Here's my screen.")
          );
          await send(id, "let me see the page you're on");
          await until(
            () => watchLinkIn(id) !== undefined,
            "a picture with Watch live",
            30_000
          );
          check(
            pictureButtons(id).some(
              ({ text }) => text === pageWords.screen.takeOver
            ),
            "no Take over under the picture"
          );
          const opened = await watchOpens(watchLinkIn(id) ?? "");
          await until(
            () => site.nexts.length >= 1,
            "the agent's first press",
            20_000
          );
          const takenAt = Date.now();
          await opened.page.locator("#takebtn").click();
          await until(
            async () => opened.page.locator("#done").isVisible(),
            "the screen to take their input",
            10_000
          );
          check(
            sql(
              "select coalesce(held_by, 'agent') from browser_sessions order by created_at desc limit 1"
            ) === "person",
            "taking over did not give them the browser"
          );
          check(
            latest("taken_at") !== "",
            "the watch row does not say it was taken"
          );
          const pressedWhileTheirs = site.nexts.length;
          // Their own press lands on the page, laid out at the phone's size now.
          await until(
            async () =>
              !["", "0,0,0"].includes(await pixelAt(opened.page, 300, 600)),
            "their own view's frame",
            10_000
          );
          await sleep(800);
          const mine = opened.page.locator("#screen");
          const box = await mine.boundingBox();
          check(box !== null, "no screen on the phone");
          await opened.page.touchscreen.tap(270, 540 + 28 + (box?.y ?? 44));
          await until(
            () => site.mines.length > 0,
            "their press of Mine",
            10_000
          );
          // The agent pressed nothing while they held it: a press already on its way at the tap
          // has a moment to land, and nothing after it.
          await sleep(3000);
          const handedBackAt = Date.now();
          check(
            site.nexts.filter((at) => at > takenAt + 1500).length === 0,
            `the agent pressed while they held the browser (${String(site.nexts.length - pressedWhileTheirs)} presses)`
          );
          await opened.page.locator("#done").click();
          await until(
            async () => opened.page.locator("#takebtn").isVisible(),
            "the screen to watch again",
            10_000
          );
          // The worker's own next step takes it back, a moment after the hand-back.
          await until(
            () =>
              sql(
                "select coalesce(held_by, 'agent') from browser_sessions order by created_at desc limit 1"
              ) === "agent",
            "the agent to take the browser back",
            15_000
          );
          check(latest("taken_at") === "", "the row still says taken");
          check(latest("returned_at") !== "", "no hand-back time on the row");
          await until(
            () => site.nexts.some((at) => at > handedBackAt),
            "the agent to carry on after the hand-back",
            30_000
          );
          numbers.push(
            `take over: ${String(Date.now() - takenAt)} ms from Take over to the agent carrying on, with their press in between`
          );
          await ended("takeover");
          await opened.context.close();
        }
      );

      await scenario(
        "the latency probe: tap to pixel on the phone over the real socket",
        async () => {
          const id = await person();
          pages.set(
            "/probe",
            pageHtml(
              `<div id="p" class="at" style="top:0;left:0;width:390px;height:744px;background:#123456" onclick="this.style.background=this.style.background==='rgb(250, 200, 10)'?'#123456':'rgb(250, 200, 10)'"></div>`
            )
          );
          handOff("probe", "/probe", "person_asked", [reply("Probe done.")]);
          await send(id, "let me do it myself at shop.example/probe");
          const opened = await phoneOpens(phoneBrowser, await linkFor(id));
          const cdp = await opened.context.newCDPSession(opened.page);
          await cdp.send("Network.enable");
          // The phone's own link at 4G: 40 ms each way and 20 Mbps, as Chrome emulates it.
          await cdp.send("Network.emulateNetworkConditions", {
            offline: false,
            latency: 40,
            downloadThroughput: 2_500_000,
            uploadThroughput: 1_250_000,
          });
          const times: number[] = [];
          let shown = await pixelAt(opened.page, 200, 300);
          for (let tap = 0; tap < 30; tap += 1) {
            const startedAt = performance.now();
            // oxlint-disable-next-line eslint/no-await-in-loop -- One tap, then its pixel.
            await opened.page.touchscreen.tap(200, 300 + 44);
            const before = shown;
            // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
            await until(
              async () => {
                shown = await pixelAt(opened.page, 200, 300);
                return shown !== before;
              },
              "the pixel",
              5000
            );
            times.push(performance.now() - startedAt);
            // oxlint-disable-next-line eslint/no-await-in-loop -- Two taps inside 300 ms are a zoom.
            await sleep(350);
          }
          numbers.push(
            `tap to pixel over the real socket, through the gate, 4G emulated on the phone: p50 ${quantile(times, 0.5).toFixed(0)} ms, p95 ${quantile(times, 0.95).toFixed(0)} ms, n=${String(times.length)}`
          );
          check(
            quantile(times, 0.5) <= 250 && quantile(times, 0.95) <= 600,
            "tap to pixel is over budget"
          );
          await opened.page.locator("#done").click();
          await ended("probe");
          await opened.context.close();
        }
      );
    };

    for (runNumber = 1; runNumber <= runs; runNumber += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each run follows the last, on the same server.
      await everyRun();
      // What they typed must be nowhere: not a table, not a message to them, not a log line.
      sightings(dumpTables(), `the tables after run ${String(runNumber)}`);
      sightings(
        JSON.stringify(telegram.callsTo("sendMessage")),
        `the chat messages after run ${String(runNumber)}`
      );
    }
    sightings(serverLog.join(""), "the server log");

    const byName = new Map<string, boolean[]>();
    for (const { name, passed } of results) {
      byName.set(name, [...(byName.get(name) ?? []), passed]);
    }
    console.log("");
    for (const [name, passes] of byName) {
      console.log(
        `${passes.every(Boolean) ? "ok  " : "BAD "} ${String(passes.filter(Boolean).length)}/${String(passes.length)} in a row  ${name}`
      );
    }
    const passed = results.filter((item) => item.passed).length;
    console.log(`\n${numbers.join("\n")}`);
    console.log(`\nkeystroke canary seen ${String(canarySightings)} times`);
    laneTally(passed, results.length);
    console.log(`${String(passed)} of ${String(results.length)} passed`);
    if (passed !== results.length || canarySightings !== 0) {
      console.log(serverLog.join("").slice(-4000));
      if (caller.E2E_LIVE_LOG)
        writeFileSync(caller.E2E_LIVE_LOG, serverLog.join(""));
      process.exitCode = 1;
    }
  } finally {
    await phone?.close();
    server?.kill("SIGKILL");
    front.close();
    edge.close();
    await radio.close();
    await gate.close();
    await telegram.close();
    postgres.stop();
    if (!keepTree) rmSync(scratch, { recursive: true, force: true });
  }
}

await main();
