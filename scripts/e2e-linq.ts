/**
 * `pnpm test:e2e-linq`: iMessage on the real stack. Two real built servers, real Postgres
 * and Eve's real runtime, with Linq and the model answered by real HTTP fakes over the
 * servers' own way out, because no Linq key exists yet and nobody here has agreed to get
 * a message. It posts what Linq would post, signed the way Linq signs, and reads what
 * the servers send back.
 *
 * It builds from a copy of this tree with what this run needs and the agent does not have:
 * a tool that takes over a minute, a tool that needs approval, and a folder for files in
 * the US market. The real agent only asks after it has read something, which is a lot to
 * set up here, and an approval answered by a tapback has to meet the real runtime before
 * anyone can rely on it.
 *
 * It needs Homebrew Postgres, uses a throwaway cluster of its own, and reads no real key but the guard's (LHG2).
 */
import { spawn, spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import {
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
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  admitOnImessage,
  fakeLine,
  fakeWebhookSecret,
  messageFailed,
  messageReceived,
  reaction,
  signedWebhook,
  startFakeLinq,
} from "../tests/helpers/fake-linq.ts";
import type { FakeEnvelope, FakeLinq } from "../tests/helpers/fake-linq.ts";
import { startFakeOpenai } from "../tests/helpers/fake-openai.ts";
import type { FakeOpenai, FakeReply } from "../tests/helpers/fake-openai.ts";
import {
  admitOnTelegram,
  startFakeTelegram,
  tapUpdate,
  textUpdate,
} from "../tests/helpers/fake-telegram.ts";
import type { FakeTelegram } from "../tests/helpers/fake-telegram.ts";
import { jsonObjectSchema } from "../core/control-plane/types.ts";
import type { ControlPlane, JsonObject } from "../core/control-plane/types.ts";
import { startIngress } from "./lib/live-gate.ts";
import { answerLookBack } from "./lib/off-turn.ts";
import { buildHeap } from "./lib/scratch-tree.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { rowsHolding } from "./lib/sealed-reads.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const argv = process.argv.slice(2);

function argument(name: string) {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
}

/**
 * `--port-base <n>`: the first server on n, Postgres on n+1, the second server on n+2, the front on
 * n+3 and the ingress on n+4, so two runs on one machine never meet. `--only <words>`: the scenarios
 * with any of those words in their names. `--push-schema`: the tree's schema applied after the
 * migrations, for a builder's run before the wave's one migration is generated (WX1). Never on a
 * database anyone keeps.
 */
const portBase = Number(argument("--port-base") ?? Number.NaN);
const based = Number.isSafeInteger(portBase) && portBase !== 5432;
const pgPort = based ? portBase + 1 : 54347;
const replicaPorts = based
  ? ([portBase, portBase + 2] as const)
  : ([4347, 4348] as const);
const frontPort = based ? portBase + 3 : 4349;
const gatePort = based ? portBase + 4 : 4350;
const only = (argument("--only") ?? "")
  .split(",")
  .map((word) => word.trim().toLowerCase())
  .filter((word) => word !== "");
const pushSchema = argv.includes("--push-schema");
const database = "agent_e2e_linq";
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
const origins = replicaPorts.map((port) => `http://127.0.0.1:${String(port)}`);

const apiKey = "e2e-linq-key-not-real";
const telegramToken = "515151:e2e-linq-telegram-token-not-real";
const telegramSecret = "e2e-linq-telegram-secret-not-real";
const sweepSecret = "e2e-linq-sweep-secret-not-real";
const subjectKey = "e2e-linq-subject-key";
/** Our own iMessage line, which the pairing line names: the fake's, so its events are ours. */
const ourLine = fakeLine;
/** One person across channels (8F): their Telegram id and their iPhone's number. */
const linkedTelegram = 7171;
const linkedNumber = "+12025550171";
/** Someone on Telegram whose sign-up came from an iPhone, offered iMessage once (IMO1). */
const offeredTelegram = 7272;
const offeredNumber = "+12025550172";
/** Another, who says goodbye first, asks about the offer, and taps [Yes] after its hour (IMO12). */
const askedTelegram = 7273;
const askedNumber = "+12025550173";
const person = "+12025550123";
const second = "+12025550124";
const stranger = "+12025550999";
const appleId = "someone@icloud.example";
/** Long enough to cross the 60 second keepalive once, with room on either side. */
const slowToolMs = 70_000;

const caller = processEnvironment();

function bin(name: string) {
  return join(repositoryRoot, "node_modules", ".bin", name);
}

function runChecked(
  command: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv,
  cwd: string = repositoryRoot
) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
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

const results: { readonly name: string; readonly passed: boolean }[] = [];

async function scenario(name: string, run: () => Promise<void>) {
  if (
    only.length > 0 &&
    !only.some((word) => name.toLowerCase().includes(word))
  ) {
    return;
  }
  const started = Date.now();
  try {
    await run();
    results.push({ name, passed: true });
    console.log(`PASS ${name} (${String(Date.now() - started)} ms)`);
  } catch (error) {
    results.push({ name, passed: false });
    const message = error instanceof Error ? error.message : "unexpected";
    console.log(`FAIL ${name}: ${message}`);
  }
}

function check(condition: boolean, what: string) {
  if (!condition) throw new Error(what);
}

async function until(
  condition: () => boolean,
  what: string,
  timeoutMs = 30_000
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

interface Vendors {
  readonly linq: FakeLinq;
  readonly model: FakeOpenai;
  /** For one person across channels (8F): their Telegram, beside their iMessage. */
  readonly telegram: FakeTelegram;
  /** How long the next model calls wait before they are answered. */
  holdModelMs: number;
  /** Where the servers tried to go that is neither vendor. */
  readonly strayHosts: string[];
  /**
   * The scenario's triage, which answers every Decisions call at the front while it is set.
   * Triage goes as two requests at once (decision SP8) and open work asks one more after a turn,
   * so a triage first in the turn's own script was taken by whichever of them came first, and the
   * turn's own calls after it went to the wrong request.
   */
  readonly decisions: { triage: FakeReply | undefined };
}

const triageBody = z.looseObject({
  answers: z.array(z.looseObject({ name: z.string().optional() })),
});

/** A Decisions answer that names the route: what a turn's triage is scripted as. */
function isTriage(reply: FakeReply | undefined) {
  return (
    reply?.kind === "json" &&
    (triageBody
      .safeParse(reply.body)
      .data?.answers.some(({ name }) => name === "route") ??
      false)
  );
}

const hopHeaders = new Set(["host", "connection", "content-length"]);

/** Goes where the servers' egress goes, and every vendor host lands on a fake. */
function startFront(vendors: Vendors) {
  const server = createServer((request, response) => {
    void forward(vendors, request, response);
  });
  return new Promise<Server>((resolve) => {
    server.listen(frontPort, "127.0.0.1", () => {
      resolve(server);
    });
  });
}

async function forward(
  vendors: Vendors,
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
    const headers = new Headers();
    for (const [name, values] of Object.entries(request.headersDistinct)) {
      if (values && !hopHeaders.has(name)) headers.set(name, values.join(", "));
    }
    const init = {
      method: request.method ?? "POST",
      headers,
      body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
    };
    let upstream: Response;
    if (
      host === "api.linqapp.com" ||
      host === "cdn.linqapp.com" ||
      // Where the fake hands out upload addresses, as the simulator routes it (VR1): the guide's
      // four pictures go there (KB7's scenario, KX7).
      host === "uploads.linq.test"
    ) {
      upstream = await vendors.linq.fetch(`https://${host}${path}`, init);
    } else if (host === "api.telegram.org") {
      upstream = await vendors.telegram.fetch(`https://${host}${path}`, init);
    } else if (host === "api.openai.com") {
      // The look back after a turn lands whenever that turn has ended, often in the next scenario,
      // and must take no step of its script, as in every other scripted harness.
      if (answerLookBack(path, body.toString("utf8"), response)) return;
      const { triage } = vendors.decisions;
      if (path.endsWith("/decisions") && triage?.kind === "json") {
        // Counted with the model's requests, so "no model heard it" still counts these.
        vendors.model.requests.push({
          path,
          body: jsonObjectSchema
            .catch({})
            .parse(JSON.parse(body.toString("utf8") || "{}")),
          headers: request.headers,
        });
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(triage.body));
        return;
      }
      if (path.endsWith("/responses") && vendors.holdModelMs > 0) {
        await sleep(vendors.holdModelMs);
      }
      upstream = await vendors.model.fetch(`https://${host}${path}`, init);
    } else {
      vendors.strayHosts.push(host);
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

interface Replica {
  readonly child: ChildProcess;
  readonly log: string[];
}

function startReplica(
  tree: string,
  port: number,
  environment: NodeJS.ProcessEnv,
  logFile: string
): Replica {
  const child = spawn(process.execPath, [".output/server/index.mjs"], {
    cwd: tree,
    env: { ...environment, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const log: string[] = [];
  child.stdout.on("data", (chunk: Buffer) => log.push(chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => log.push(chunk.toString("utf8")));
  child.on("close", () => {
    writeFileSync(logFile, log.join(""));
  });
  return { child, log };
}

async function waitForHealth(replica: Replica, origin: string) {
  const deadline = Date.now() + 60_000;
  /* oxlint-disable eslint/no-await-in-loop -- A readiness probe finishes before the next one starts. */
  while (Date.now() < deadline) {
    if (replica.child.exitCode !== null) {
      throw new Error(`The server exited at start:\n${replica.log.join("")}`);
    }
    try {
      const response = await fetch(`${origin}/eve/v1/health`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await sleep(200);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error("The server did not become healthy.");
}

function stopReplica(child: ChildProcess) {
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

/** Signed by us, as Linq would, and sent to one of the two servers. */
async function post(
  payload: FakeEnvelope,
  options: {
    readonly replica?: 0 | 1;
    readonly secret?: string;
    readonly at?: number;
  } = {}
) {
  const delivery = signedWebhook(payload, {
    at: options.at ?? Date.now(),
    secret: options.secret,
  });
  const response = await fetch(
    `${origins[options.replica ?? 0] ?? ""}/webhooks/imessage`,
    { method: "POST", headers: delivery.headers, body: delivery.body }
  );
  await response.body?.cancel();
  return response.status;
}

const triageFor = (route: "chat" | "tools"): FakeReply => ({
  kind: "json",
  body: {
    answers: [
      { type: "choice", name: "route", choice: route, confidence: 1 },
      { type: "choice", name: "reaction", choice: "none", confidence: 1 },
    ],
  },
});
const chatTriage = triageFor("chat");
const toolsTriage = triageFor("tools");

const slowTool = `
import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description: "Takes a while.",
  inputSchema: z.object({}),
  async execute() {
    await new Promise((resolve) => setTimeout(resolve, ${String(slowToolMs)}));
    return { finished: true };
  },
});
`;

const guardedTool = `
import { appendFileSync } from "node:fs";
import { defineTool } from "eve/tools";
import { always } from "eve/tools/approval";
import { z } from "zod";

export default defineTool({
  description: "Needs a person to say yes.",
  inputSchema: z.object({}),
  approval: always(),
  async execute() {
    appendFileSync(process.env.E2E_TOOL_LOG ?? "", "ran\\n");
    return { ran: "guarded-tool-output" };
  },
});
`;

/**
 * The two tools' rows in the tools table (WX2), typed as the plane's own, so a row the plane would
 * refuse fails the type check here and not the servers' boot: each says what its result can carry,
 * here only words this file wrote (SCV1), and the step says its slots, none (WX2).
 */
const laneToolRows = {
  e2e_slow: { effectClass: "read", reads: "own" },
  e2e_guarded: { effectClass: "reversible", reads: "own", slots: {} },
} as const satisfies Readonly<Record<string, ControlPlane["tools"][string]>>;

/** A copy to build in, so this cannot touch a build someone else is running here. */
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
  writeFileSync(join(tree, "agent/tools/e2e_slow.ts"), slowTool);
  writeFileSync(join(tree, "agent/tools/e2e_guarded.ts"), guardedTool);
  // The tools table lives beside the control plane since WX2, as `tools` in `config/tools.ts`. Its
  // own opening is the anchor, not a row's text: SCV1 rewrote every row, the one this used to find
  // included, and the lane stopped here from v0.33.11 (REL18-8).
  const tablePath = join(tree, "config/tools.ts");
  const table = readFileSync(tablePath, "utf8");
  const anchor = "export const tools = {";
  if (table.split(anchor).length !== 2) {
    throw new Error("The tools table has moved.");
  }
  const rows = Object.entries(laneToolRows).map(
    ([name, row]) => `\n  ${name}: ${JSON.stringify(row)},`
  );
  writeFileSync(tablePath, table.replace(anchor, `${anchor}${rows.join("")}`));
  return tree;
}

const onePixelPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
  "base64"
);

const inbound = (input: Partial<Parameters<typeof messageReceived>[0]>) =>
  messageReceived({ text: "hello there", at: Date.now(), ...input });

const tap = (messageId: string, type: "like" | "dislike" | "love") =>
  reaction("reaction.added", {
    chatId: "chat-main",
    messageId,
    type,
    at: Date.now(),
  });

async function scenarios(
  vendors: Vendors,
  sql: (query: string) => string,
  toolLog: string
) {
  const { linq, model } = vendors;
  const toolRuns = () =>
    existsSync(toolLog)
      ? readFileSync(toolLog, "utf8")
          .split("\n")
          .filter((line) => line !== "")
      : [];
  /** Read without regard to case below, because a style guard lowers a reply's first letter. */
  const spoken = (chatId: string) =>
    linq.delivered
      .filter((message) => message.chatId === chatId)
      .flatMap((message) => message.parts.map((part) => part.value ?? ""));
  const count = (table: string) => Number(sql(`select count(*) from ${table}`));

  await scenario(
    "a forged or stale webhook is refused and leaves nothing",
    async () => {
      const payload = inbound({ chatId: "chat-forged" });
      const minutes = 60 * 1000;
      const statuses = await Promise.all([
        post(payload, {
          secret: `whsec_${Buffer.from("a guess").toString("base64")}`,
        }),
        post(payload, {
          replica: 1,
          secret: `whsec_${Buffer.from("a guess").toString("base64")}`,
        }),
        post(payload, { at: Date.now() - 6 * minutes }),
        post(payload, { replica: 1, at: Date.now() + 6 * minutes }),
      ]);
      check(
        statuses.every((status) => status === 401),
        `answers were ${statuses.join(",")}`
      );
      const unsigned = await fetch(`${origins[0] ?? ""}/webhooks/imessage`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      check(
        unsigned.status === 401,
        `no signature got ${String(unsigned.status)}`
      );
      await sleep(1000);
      check(linq.requests.length === 0, "and nothing went to Linq");
      check(model.requests.length === 0, "and nothing went to a model");
      check(count("conversation_messages") === 0, "and nothing was stored");
    }
  );

  await scenario("SMS never gets in, and no model hears it", async () => {
    const status = await post(inbound({ chatId: "chat-sms", service: "SMS" }));
    check(status === 202, `the route answered ${String(status)}`);
    await post(inbound({ chatId: "chat-sms", service: "SMS" }), { replica: 1 });
    await sleep(1500);
    // A reply reaches whoever owns the number, and that need not be who wrote this.
    check(spoken("chat-sms").length === 0, "and it hears nothing back");
    check(model.requests.length === 0, "no model heard it");
    check(count("channel_identities") === 0, "nobody was provisioned");
    check(count("conversation_messages") === 0, "nothing was stored");
  });

  await scenario(
    "RCS is off by default, and an Apple ID has no number to prove",
    async () => {
      await post(
        inbound({ chatId: "chat-rcs", from: "+12025550125", service: "RCS" })
      );
      await post(inbound({ chatId: "chat-email", from: appleId }));
      await until(() => spoken("chat-email").length === 1, "the line on email");
      check(
        spoken("chat-rcs").length === 0,
        "RCS is not proof, and hears nothing"
      );
      check(model.requests.length === 0, "no model heard either");
      check(count("channel_identities") === 0, "nobody was provisioned");
      check(count("conversation_messages") === 0, "nothing was stored");
    }
  );

  await scenario("a denied country is refused before any AI call", async () => {
    await post(inbound({ chatId: "chat-iran", from: "+982112345678" }));
    await sleep(1500);
    check(model.requests.length === 0, "no model heard it");
    check(count("channel_identities") === 0, "nobody was provisioned");
    check(count("conversation_messages") === 0, "nothing was stored");
  });

  await scenario(
    "someone not on the list gets a line, and no model hears it",
    async () => {
      await post(inbound({ chatId: "chat-stranger", from: stranger }));
      await until(() => spoken("chat-stranger").length === 1, "the line");
      check(model.requests.length === 0, "no model heard it");
      check(count("channel_identities") === 0, "nobody was provisioned");
    }
  );

  let firstReplyId = "";
  await scenario(
    "someone on the list gets an answer through the real runtime",
    async () => {
      // Texting iMessage first, they say yes before anything they write is read (ID11), and no
      // model hears any of it.
      const asked = model.requests.length;
      await admitOnImessage({
        linq,
        post: (payload) => post(payload),
        chatId: "chat-main",
        from: person,
      });
      check(model.requests.length === asked, "no model heard the way in");
      check(
        count("conversation_messages where direction = 'in'") === 0,
        "and nothing they wrote before the yes was kept"
      );
      const settledBefore = Number(
        sql("select count(*) from conversation_turns where outcome is not null")
      );
      model.script(chatTriage, {
        kind: "text",
        text: "A first answer from the fake model.",
      });
      await post(
        inbound({ chatId: "chat-main", text: "@linq what can you do?" })
      );
      await until(
        () =>
          spoken("chat-main").some((text) =>
            text.toLowerCase().includes("a first answer")
          ),
        "the answer"
      );
      const answer = linq.delivered.find((message) =>
        message.parts.some((part) =>
          part.value?.toLowerCase().includes("a first answer")
        )
      );
      firstReplyId = answer?.id ?? "";
      check(answer?.idempotencyKey !== undefined, "the send carries a key");
      check(
        sql(
          `select market || ' ' || phone_e164 from channel_identities where external_id = '${person}'`
        ) === `us ${person}`,
        "the market came from the number"
      );
      await until(
        () =>
          Number(
            sql(
              "select count(*) from conversation_turns where outcome is not null"
            )
          ) ===
          settledBefore + 1,
        "the turn to settle"
      );
      const tools = z
        .array(z.looseObject({ name: z.string().optional() }))
        .parse(model.requests.at(-1)?.body.tools ?? []);
      console.log(
        `  offered: ${tools.map((tool) => tool.name ?? "?").join(" ")}`
      );
    }
  );

  await scenario(
    "what can you do: the guide, what a chat can't reach, then yes runs the demos (CV-4, KB7)",
    async () => {
      const said = spoken("chat-main").length;
      const asked = model.requests.length;
      await post(inbound({ chatId: "chat-main", text: "what can you do?" }));
      // The guide answers with no model, then the four lines on what a chat can't reach, then the
      // offer, each its own message.
      await until(
        () =>
          spoken("chat-main")
            .slice(said)
            .some((text) => text.includes("Just say yes")),
        "the guide's offer"
      );
      const guide = spoken("chat-main").slice(said);
      const limits = guide.find((text) => text.startsWith("Good to know:"));
      for (const line of [
        "I can't reach your phone or computer",
        "I can't read your other chats or apps",
        "Connecting an account lets me read it, and I still ask before",
        "Signing in to a website is separate from connecting an account",
      ]) {
        check(limits?.includes(line) === true, `the limits say "${line}"`);
      }
      check(
        guide.indexOf(limits ?? "") <
          guide.findIndex((text) => text.includes("Just say yes")),
        "the limits come before the offer, so a yes answers the offer"
      );
      check(model.requests.length === asked, "no model answered the guide");
      // Their yes runs the three things, as one turn told what to do.
      model.script(chatTriage, {
        kind: "text",
        text: "Here they come, one by one.",
      });
      await post(inbound({ chatId: "chat-main", text: "yes" }));
      await until(
        () =>
          spoken("chat-main").some((text) =>
            text.includes("Here they come, one by one.")
          ),
        "the demos' answer"
      );
      const told = model.requests
        .slice(asked)
        .some((request) =>
          JSON.stringify(request.body).includes(
            "They want to see what you can do"
          )
        );
      check(told, "the yes reached the turn as the three things to do");
    }
  );

  await scenario(
    "the same webhook at both servers at once is one turn",
    async () => {
      model.script(chatTriage, { kind: "text", text: "Only one of these." });
      const turns = count("conversation_turns");
      const rows = count("conversation_messages where direction = 'in'");
      const payload = inbound({
        chatId: "chat-main",
        text: "asked once, delivered twice",
      });
      const statuses = await Promise.all([
        post(payload),
        post(payload, { replica: 1 }),
      ]);
      check(
        statuses.every((status) => status === 202),
        `answers were ${statuses.join(",")}`
      );
      await until(
        () =>
          spoken("chat-main").some((text) =>
            text.toLowerCase().includes("only one of these")
          ),
        "the answer"
      );
      await sleep(2500);
      const answers = spoken("chat-main").filter((text) =>
        text.toLowerCase().includes("only one of these")
      );
      check(
        answers.length === 1,
        `it was said ${String(answers.length)} times`
      );
      check(count("conversation_turns") === turns + 1, "one turn");
      check(
        count("conversation_messages where direction = 'in'") === rows + 1,
        "one row for what they wrote"
      );
    }
  );

  await scenario(
    "a read receipt comes later, and typing shows and then clears",
    async () => {
      model.script(chatTriage, { kind: "text", text: "Typing came first." });
      const reads = linq.requestsTo(
        "POST",
        /\/chats\/chat-main\/read$/u
      ).length;
      const typing = linq.requestsTo(
        "POST",
        /\/chats\/chat-main\/typing$/u
      ).length;
      const clears = linq.requestsTo(
        "DELETE",
        /\/chats\/chat-main\/typing$/u
      ).length;
      const sentAt = Date.now();
      await post(inbound({ chatId: "chat-main", text: "are you there" }));
      await until(
        () =>
          spoken("chat-main").some((text) =>
            text.toLowerCase().includes("typing came first")
          ),
        "the answer"
      );
      await until(
        () =>
          linq.requestsTo("POST", /\/chats\/chat-main\/read$/u).length > reads,
        "the read receipt"
      );
      const read = linq.requestsTo("POST", /\/chats\/chat-main\/read$/u).at(-1);
      check((read?.at ?? 0) - sentAt >= 500, "the receipt waited");
      check(
        linq.requestsTo("POST", /\/chats\/chat-main\/typing$/u).length ===
          typing + 1,
        "typing went up once"
      );
      await until(
        () =>
          linq.requestsTo("DELETE", /\/chats\/chat-main\/typing$/u).length >
          clears,
        "typing to clear"
      );
    }
  );

  await scenario("a tapback on our message starts no turn", async () => {
    const calls = model.requests.length;
    const turns = count("conversation_turns");
    const said = linq.delivered.length;
    const status = await post(
      reaction("reaction.added", {
        chatId: "chat-main",
        messageId: firstReplyId,
        type: "love",
        at: Date.now(),
      }),
      { replica: 1 }
    );
    check(status === 202, `the route answered ${String(status)}`);
    await sleep(2000);
    check(model.requests.length === calls, "no model heard it");
    check(count("conversation_turns") === turns, "no turn");
    check(linq.delivered.length === said, "and nothing was said");
  });

  await scenario("a group gets one note and then silence", async () => {
    const calls = model.requests.length;
    const people = count("channel_identities");
    await post(
      inbound({
        chatId: "chat-group",
        isGroup: true,
        from: second,
        text: "@linq hello",
      })
    );
    await until(() => spoken("chat-group").length === 1, "the note");
    await post(
      inbound({
        chatId: "chat-group",
        isGroup: true,
        from: second,
        text: "@linq again",
      }),
      {
        replica: 1,
      }
    );
    await sleep(1500);
    check(spoken("chat-group").length === 1, "and silence");
    check(model.requests.length === calls, "no model heard it");
    check(count("channel_identities") === people, "nobody was provisioned");
  });

  await scenario(
    "a photo on a zero-retention line is read once and reaches the model",
    async () => {
      model.script(chatTriage, {
        // A look at the picture and the reply can come in either order.
        kind: "by_endpoint",
        decisions: chatTriage,
        otherwise: { kind: "text", text: "Nice photo." },
      });
      const calls = model.requests.length;
      const url = linq.hostFile("/attachments/e2e-photo", onePixelPng, {
        readOnce: true,
      });
      await post(
        inbound({
          chatId: "chat-main",
          text: "what is this",
          zeroRetention: true,
          media: [
            {
              id: "e2e-photo",
              url,
              filename: "photo.png",
              mimeType: "image/png",
              size: onePixelPng.length,
            },
          ],
        })
      );
      await until(
        () =>
          spoken("chat-main").some((text) =>
            text.toLowerCase().includes("nice photo")
          ),
        "the answer"
      );
      check(
        linq.reads("/attachments/e2e-photo") === 1,
        `read ${String(linq.reads("/attachments/e2e-photo"))} times`
      );
      const sentToModel = JSON.stringify(
        model.requests
          .slice(calls)
          .filter((request) => request.path.endsWith("/responses"))
          .map((request) => request.body)
      );
      check(
        sentToModel.includes("input_image"),
        `the model was sent ${sentToModel.slice(-400)}`
      );
    }
  );

  await scenario("a send Linq reports failed is owned up to once", async () => {
    const before = spoken("chat-main").length;
    const failed = messageFailed({
      chatId: "chat-main",
      messageId: firstReplyId,
      code: 3007,
      at: Date.now(),
    });
    check((await post(failed)) === 202, "the route took it");
    await until(
      () => spoken("chat-main").length === before + 1,
      "the one line"
    );
    await post(failed, { replica: 1 });
    await sleep(1500);
    check(spoken("chat-main").length === before + 1, "and only once");
  });

  // Decision SG3: a card is a fetch the provider makes with nobody clicking, so an address a model
  // wrote, which no search they asked for listed this turn, stays inside its words with no card.
  await scenario(
    "an address a reply wrote stays in its words, with no card",
    async () => {
      model.script(chatTriage, {
        kind: "text",
        text: "Here it is https://example.com/page",
      });
      const before = linq.delivered.length;
      await post(inbound({ chatId: "chat-main", text: "send me the page" }));
      await until(
        () =>
          linq.delivered
            .slice(before)
            .some((message) =>
              message.parts.some((part) =>
                (part.value ?? "").includes("https://example.com/page")
              )
            ),
        "the address"
      );
      const sent = linq.delivered.slice(before);
      check(
        sent.every((message) =>
          message.parts.every((part) => part.type !== "link")
        ),
        "no part is a card"
      );
      check(
        sent.some((message) =>
          message.parts.some(
            (part) =>
              part.type === "text" &&
              (part.value ?? "").includes("Here it is https://example.com/page")
          )
        ),
        "and the address is in the words that led to it"
      );
    }
  );

  await scenario(
    "a reaction triage asks for lands as a native tapback on their message",
    async () => {
      model.script(
        {
          kind: "json",
          body: {
            answers: [
              { type: "choice", name: "route", choice: "chat", confidence: 1 },
              {
                type: "choice",
                name: "reaction",
                choice: "love",
                confidence: 1,
              },
              // A heart goes only once a danger read is in and is none (`reactionAfterRead` in
              // `core/turn/triage.ts`); with no read it is held as `grave_no_read`.
              { type: "choice", name: "danger", choice: "none", confidence: 1 },
            ],
          },
        },
        { kind: "text", text: "Glad to hear it." }
      );
      const theirs = "their-good-news";
      await post(
        inbound({
          chatId: "chat-main",
          messageId: theirs,
          text: "I got the job",
        })
      );
      await until(
        () =>
          spoken("chat-main").some((text) =>
            text.toLowerCase().includes("glad to hear it")
          ),
        "the answer"
      );
      const reactions = linq.requestsTo(
        "POST",
        /\/messages\/their-good-news\/reactions$/u
      );
      check(
        reactions.length === 1,
        `it reacted ${String(reactions.length)} times`
      );
      check(
        JSON.stringify(reactions[0]?.body).includes("love"),
        "with the tone asked for"
      );
    }
  );

  await scenario(
    "STOP reaches no model and holds, START brings them back, and a chat Linq closed by itself fails quietly",
    async () => {
      const calls = model.requests.length;
      const before = linq.delivered.length;
      await post(inbound({ chatId: "chat-stop", from: second, text: "STOP" }));
      await sleep(1500);
      check(model.requests.length === calls, "no model heard it");
      check(linq.delivered.length === before, "and we did not answer it");

      await post(
        inbound({ chatId: "chat-stop", from: second, text: "one more thing" })
      );
      await sleep(1500);
      check(model.requests.length === calls, "and no model hears what follows");
      check(linq.delivered.length === before, "and nothing answers it");
      // Sealed at rest (DAR10): read as stored and opened, since SQL can match nothing there.
      check(
        rowsHolding(sql("select to_jsonb(body) from conversation_messages"), [
          "one more thing",
        ]) === 0,
        "and it is not kept"
      );

      // Nobody here knows them yet, so coming back only lets them ask.
      model.script(chatTriage, { kind: "text", text: "Back again." });
      await post(inbound({ chatId: "chat-stop", from: second, text: "START" }));
      await until(
        () =>
          spoken("chat-stop").some((text) =>
            text.toLowerCase().includes("back again")
          ),
        "them to be heard again"
      );

      // Linq can close a chat for reasons of its own, with nothing said to us.
      const said = linq.delivered.length;
      linq.optOut("chat-stop");
      model.script(chatTriage, { kind: "text", text: "This cannot arrive." });
      await post(
        inbound({ chatId: "chat-stop", from: second, text: "and now?" })
      );
      await until(
        () =>
          sql(
            "select count(*) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = 'chat-stop' and m.direction = 'out' and m.status = 'failed'"
          ) !== "0",
        "the refused send to be on record"
      );
      await sleep(1000);
      check(linq.delivered.length === said, "nothing reached them");
    }
  );

  const opensApproval = (reply: string) => {
    model.script(
      toolsTriage,
      { kind: "tool", name: "e2e_guarded", args: "{}" },
      { kind: "text", text: reply }
    );
  };
  /** The newest message, once it is on record. A person cannot tap sooner than that. */
  const askedAfter = async (before: number) => {
    await until(() => linq.delivered.length > before, "the question");
    const asked = linq.delivered.at(-1)?.id ?? "";
    await until(
      () =>
        sql(
          `select count(*) from conversation_messages where provider_message_id = '${asked}'`
        ) === "1",
      "the question to be on record"
    );
    return asked;
  };

  await scenario(
    "a thumbs-up answers an open approval, once, and starts no turn",
    async () => {
      const before = linq.delivered.length;
      const turns = count("conversation_turns");
      opensApproval("The guarded thing ran.");
      await post(
        inbound({ chatId: "chat-main", text: "do the guarded thing" })
      );
      const asked = await askedAfter(before);
      check(toolRuns().length === 0, "nothing ran before anyone said yes");

      await post(tap(asked, "love"));
      await sleep(1500);
      check(toolRuns().length === 0, "a heart is not a yes");

      const yes = tap(asked, "like");
      const statuses = await Promise.all([
        post(yes),
        post(yes, { replica: 1 }),
      ]);
      check(
        statuses.every((status) => status === 202),
        `answers were ${statuses.join(",")}`
      );
      await until(
        () =>
          spoken("chat-main").some((text) =>
            text.toLowerCase().includes("the guarded thing ran")
          ),
        "the answer"
      );
      check(
        toolRuns().length === 1,
        `the tool ran ${String(toolRuns().length)} times`
      );
      check(
        count("conversation_turns") === turns + 1,
        "and it was one turn all along"
      );
      check(
        JSON.stringify(model.requests.at(-1)?.body).includes(
          "guarded-tool-output"
        ),
        "and the model heard how it went"
      );

      // Their first finished task brings the speak-up question once, when nothing else is going on
      // (decision FI7), a moment after the answer: it has gone before what the taps say is counted.
      await until(
        () =>
          spoken("chat-main").some((text) =>
            text.includes("Want me to speak up when I notice")
          ),
        "the speak-up question after their first task",
        10_000
      ).catch(() => undefined);
      const said = linq.delivered.length;
      await post(tap(asked, "dislike"));
      await post(tap(asked, "like"), { replica: 1 });
      await sleep(2000);
      check(
        toolRuns().length === 1,
        "a tap after it is settled does not run it again"
      );
      check(linq.delivered.length === said, "and says nothing");
      check(count("conversation_turns") === turns + 1, "and starts nothing");
    }
  );

  await scenario("a thumbs-down refuses it, and it does not run", async () => {
    const before = linq.delivered.length;
    const runs = toolRuns().length;
    opensApproval("Understood, I will leave it.");
    await post(
      inbound({ chatId: "chat-main", text: "do the guarded thing again" })
    );
    await post(tap(await askedAfter(before), "dislike"), { replica: 1 });
    await until(
      () =>
        spoken("chat-main").some((text) =>
          text.toLowerCase().includes("understood, i will leave it")
        ),
      "the answer"
    );
    check(toolRuns().length === runs, "it did not run");
  });

  await scenario(
    "a thumbs-up on a question does not choose for them",
    async () => {
      const before = linq.delivered.length;
      model.script(
        toolsTriage,
        {
          kind: "tool",
          name: "ask_question",
          args: JSON.stringify({
            question: "Which colour?",
            options: [
              { label: "Red", description: "The red one." },
              { label: "Blue", description: "The blue one." },
            ],
          }),
        },
        chatTriage,
        { kind: "text", text: "Blue it is." }
      );
      await post(inbound({ chatId: "chat-main", text: "pick me a colour" }));
      const asked = await askedAfter(before);
      const said = linq.delivered.length;
      await post(tap(asked, "like"));
      await sleep(2500);
      check(
        linq.delivered.length === said,
        `after the thumbs-up it said ${JSON.stringify(spoken("chat-main").at(-1))}, and the model was told ${JSON.stringify(model.requests.at(-1)?.body.input).slice(-300)}`
      );
      await post(inbound({ chatId: "chat-main", text: "Blue" }));
      await until(
        () =>
          spoken("chat-main").some((text) =>
            text.toLowerCase().includes("blue it is")
          ),
        "their answer to reach it"
      );
    }
  );

  // Two of this run's four minutes, for when something else is being worked on.
  if (caller.E2E_LINQ_SKIP_SLOW === "1") return;
  await scenario(
    "a slow turn keeps typing up past a minute, and it ends with the turn",
    async () => {
      const typing = () =>
        linq.requestsTo("POST", /\/chats\/chat-main\/typing$/u);
      const clears = () =>
        linq.requestsTo("DELETE", /\/chats\/chat-main\/typing$/u);
      const started = typing().length;
      const cleared = clears().length;
      model.script(
        toolsTriage,
        { kind: "tool", name: "e2e_slow", args: "{}" },
        { kind: "text", text: "That took a while." }
      );
      await post(inbound({ chatId: "chat-main", text: "do the slow thing" }));
      await until(
        () =>
          spoken("chat-main").some((text) =>
            text.toLowerCase().includes("that took a while")
          ),
        "the answer",
        120_000
      );
      const raised = typing().slice(started);
      const [first, next] = raised;
      check(
        first !== undefined && next !== undefined,
        `typing went up ${String(raised.length)} times`
      );
      const gap = (next?.at ?? 0) - (first?.at ?? 0);
      check(
        gap > 55_000 && gap < 65_000,
        `it was refreshed after ${String(gap)} ms`
      );
      await until(() => clears().length > cleared, "typing to clear");
      const atEnd = typing().length;
      await sleep(62_000);
      check(
        typing().length === atEnd,
        "and nothing raised it again after the turn"
      );
    }
  );
}

/** A pairing code as it is shown in a line of ours. */
function codeIn(text: string | undefined) {
  return /PAIR \d{3} \d{3}/u.exec(text ?? "")?.[0];
}

/** A Telegram update, posted as Telegram would, to one of the two servers. */
async function toTelegram(update: JsonObject, replica: 0 | 1 = 0) {
  const response = await fetch(`${origins[replica] ?? ""}/webhooks/telegram`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": telegramSecret,
    },
    body: JSON.stringify(update),
  });
  await response.body?.cancel();
  return response.status;
}

/**
 * One person across channels (wave 8, 8F; decisions ID1 to ID8): Linq through gate v2, a Telegram
 * account linked to their iMessage by a code and a yes, one board across both ("status" on
 * iMessage sees the Telegram job, C-06), a job handed from one to the other, an urgent message
 * nobody saw climbing once to the other chat, and their own messages searched across both (C-05).
 * Self-contained: its own people, so `--only 8F` runs it alone.
 */
async function channelScenarios(
  vendors: Vendors,
  sql: (query: string) => string
) {
  const { linq, model, telegram } = vendors;
  const chat = "chat-linked";
  const imessageSaid = () =>
    linq.delivered
      .filter((message) => message.chatId === chat)
      .map((message) =>
        message.parts.map((part) => part.value ?? "").join("\n")
      );
  const telegramCalls = () =>
    telegram
      .callsTo("sendMessage")
      .filter(
        (call) =>
          z
            .union([z.string(), z.number()])
            .catch("")
            .parse(call.params.chat_id)
            .toString() === String(linkedTelegram)
      );
  const telegramSaid = () =>
    telegramCalls().map((call) => z.string().catch("").parse(call.params.text));
  const markupOf = (index: number) =>
    JSON.stringify(telegramCalls().at(index)?.params.reply_markup ?? "");
  const identityUser = (externalId: string) =>
    sql(
      `select user_id from channel_identities where external_id = '${externalId}'`
    );
  const conversationOf = (provider: string) =>
    sql(
      `select id from conversations where provider_conversation_id = '${provider}'`
    );

  await scenario(
    "8F gate v2: a signed iMessage through the ingress reaches the server, and a forged one is refused",
    async () => {
      const calls = model.requests.length;
      const through = `http://127.0.0.1:${String(gatePort)}/webhooks/imessage?version=2026-02-03`;
      const delivery = signedWebhook(
        inbound({
          chatId: chat,
          from: linkedNumber,
          text: "hello from my iPhone",
        }),
        { at: Date.now() }
      );
      const answered = await fetch(through, {
        method: "POST",
        headers: delivery.headers,
        body: delivery.body,
      });
      await answered.body?.cancel();
      check(
        answered.status === 202,
        `the ingress passed it: ${String(answered.status)}`
      );
      // Someone who texts first is asked before anything they write is read (ID11).
      await until(
        () => imessageSaid().some((text) => /reply yes/iu.test(text)),
        "the consent question, through the gate"
      );
      check(
        !JSON.stringify(
          model.requests.slice(calls).map((request) => request.body)
        ).includes("hello from my iPhone"),
        "and no model heard what they wrote"
      );
      const forged = signedWebhook(
        inbound({ chatId: chat, from: linkedNumber, text: "forged" }),
        {
          at: Date.now(),
          secret: `whsec_${Buffer.from("a guess").toString("base64")}`,
        }
      );
      const refused = await fetch(through, {
        method: "POST",
        headers: forged.headers,
        body: forged.body,
      });
      await refused.body?.cancel();
      check(
        refused.status === 401,
        `the forged one got ${String(refused.status)}`
      );
      // A path the table has no row for never reaches the server at all.
      const elsewhere = await fetch(
        `http://127.0.0.1:${String(gatePort)}/internal/messaging/sweep`,
        { method: "POST", body: "{}" }
      );
      await elsewhere.body?.cancel();
      check(
        elsewhere.status === 404,
        `an internal route got ${String(elsewhere.status)}`
      );
      await sleep(1000);
      check(
        countRows(
          sql,
          `conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${chat}' and m.direction = 'in'`
        ) === 0,
        "and nothing they wrote was kept before a yes"
      );
    }
  );

  await scenario(
    "8F text-first: a yes and a name let them in, with no model (ID11, design 1.8.5)",
    async () => {
      const calls = model.requests.length;
      // What crosses the question on the wire is not a refusal, and is neither kept nor answered.
      const before = imessageSaid().length;
      await post(
        inbound({ chatId: chat, from: linkedNumber, text: "what is this" })
      );
      await sleep(1500);
      check(
        imessageSaid().length === before,
        "a message that crossed the question gets nothing"
      );
      const told = imessageSaid().length;
      await post(
        inbound({ chatId: chat, from: linkedNumber, text: "yes, Sam" })
      );
      await until(
        () =>
          imessageSaid()
            .slice(told)
            .some((text) => text.startsWith("Thanks, Sam, you're in!")),
        "the thanks, by name"
      );
      await sleep(800);
      // The welcome's question: a year where the market asks one, then the get-to-know one skipped.
      if (/year were you born/iu.test(imessageSaid().at(-1) ?? "")) {
        const at = imessageSaid().length;
        await post(inbound({ chatId: chat, from: linkedNumber, text: "1990" }));
        await until(() => imessageSaid().length > at, "the year's thanks");
        await sleep(800);
      }
      if (
        /what do you spend most of your time on/iu.test(
          imessageSaid().at(-1) ?? ""
        )
      ) {
        const at = imessageSaid().length;
        await post(inbound({ chatId: chat, from: linkedNumber, text: "skip" }));
        await until(() => imessageSaid().length > at, "the question skipped");
      }
      check(
        !JSON.stringify(
          model.requests.slice(calls).map((request) => request.body)
        ).includes("yes, Sam"),
        "no model heard any of it"
      );
      check(
        sql(
          `select call_name || ' ' || call_name_source from channel_profiles where external_id = '${linkedNumber}'`
        ) === "Sam stated",
        "the name they gave is kept as theirs"
      );
      check(
        countRows(
          sql,
          `consent_records where source = 'text_yes' and action = 'given' and subject_hash = '${keyedSubject("imessage", linkedNumber)}'`
        ) === 1,
        "and their yes is on the consent record"
      );
    }
  );

  await scenario("8F: someone new on Telegram is let in", async () => {
    // Whichever way the door asks for consent (FI4): the shared helper taps only what it offers.
    await admitOnTelegram({
      fake: telegram,
      deliver: (update) => toTelegram(update),
      fromId: linkedTelegram,
      phone: linkedNumber,
    });
    check(identityUser(String(linkedTelegram)) !== "", "them let in");
    // The way in's two steps are a message each (OBM1): the ask, then the welcome with its question.
    await until(() => telegramSaid().length >= 2, "the welcome");
    // The welcome's one question, answered, so what follows is real work.
    await toTelegram(
      textUpdate("1990", { fromId: linkedTelegram, messageId: 7100 })
    );
    await sleep(2500);
  });

  let pairingId = "";
  await scenario(
    "8F link: a code made on Telegram, sent from iMessage, and a yes on Telegram make one person (ID1 to ID3)",
    async () => {
      const before = telegramSaid().length;
      await toTelegram(
        textUpdate("link my iMessage", {
          fromId: linkedTelegram,
          messageId: 7101,
        })
      );
      await until(() => telegramSaid().length > before, "the code");
      const start = telegramSaid().at(-1);
      const code = codeIn(start);
      check(code !== undefined, `the line was ${JSON.stringify(start)}`);
      check(start?.includes(ourLine) === true, "it names our iMessage line");
      check(
        markupOf(-1).includes("copy_text"),
        "with a button that copies the code"
      );
      check(
        identityUser(linkedNumber) !== identityUser(String(linkedTelegram)),
        "two people until the code and the yes"
      );

      const asked = telegramSaid().length;
      const wrong = imessageSaid().length;
      await post(
        inbound({ chatId: chat, from: linkedNumber, text: "PAIR 000 000" })
      );
      await until(() => imessageSaid().length > wrong, "the wrong code's line");
      check(
        imessageSaid().at(-1)?.includes("doesn't match") === true,
        `a wrong code got ${JSON.stringify(imessageSaid().at(-1))}`
      );
      const told = imessageSaid().length;
      await post(
        inbound({ chatId: chat, from: linkedNumber, text: code ?? "" }),
        {
          replica: 1,
        }
      );
      await until(() => imessageSaid().length > told, "the joiner's line");
      check(
        imessageSaid().at(-1)?.includes("say yes in your Telegram chat") ===
          true,
        `iMessage heard ${JSON.stringify(imessageSaid().at(-1))}`
      );
      await until(() => telegramSaid().length > asked, "the question at home");
      const question = telegramSaid().at(-1) ?? "";
      check(
        question.includes("Link iMessage (+1 •••• 0171)"),
        `Telegram was asked ${JSON.stringify(question)}`
      );
      const yes = /c:p:([0-9a-f-]{36}):y/u.exec(markupOf(-1));
      pairingId = yes?.[1] ?? "";
      check(pairingId !== "", "with a yes button");

      const done = telegramSaid().length;
      const yesTap = tapUpdate(`c:p:${pairingId}:y`, {
        fromId: linkedTelegram,
        label: "Link them",
      });
      // The same tap at both servers is one link.
      await Promise.all([toTelegram(yesTap), toTelegram(yesTap, 1)]);
      await until(() => telegramSaid().length > done, "the linked line");
      check(
        telegramSaid().at(-1)?.startsWith("Linked.") === true,
        `Telegram heard ${JSON.stringify(telegramSaid().at(-1))}`
      );
      await until(
        () =>
          imessageSaid().some((text) =>
            text.includes("Linked to your Telegram")
          ),
        "the joiner told"
      );
      check(
        identityUser(linkedNumber) === identityUser(String(linkedTelegram)),
        "one person now"
      );
      check(
        sql(
          `select count(distinct user_id) from conversations where provider_conversation_id in ('${chat}', '${String(linkedTelegram)}')`
        ) === "1",
        "and both chats are theirs"
      );
      check(
        sql(`select state from channel_pairings where id = '${pairingId}'`) ===
          "linked",
        "the pairing is linked"
      );
      await sleep(1000);
      check(
        telegramSaid().filter((text) => text.startsWith("Linked.")).length ===
          1,
        "and said once"
      );
    }
  );

  const taskId = "8f000000-0000-4000-8000-0000000000c6";
  await scenario(
    "8F C-06: a job started on Telegram shows in status on iMessage",
    async () => {
      const telegramConversation = conversationOf(String(linkedTelegram));
      const userId = identityUser(String(linkedTelegram));
      sql(
        `insert into background_tasks (id, root_id, conversation_id, user_id, market, channel, subject_hash, kind, status, label, request, assignment, granted_tools, read_only, tainted, step_limit, deadline_at, budget_micros, trace_id, created_at, started_at) values ('${taskId}', '${taskId}', '${telegramConversation}', '${userId}', 'us', 'telegram', 'e2e-subject', 'research', 'running', 'the Tokyo trip', 'plan a Tokyo trip', 'Plan it.', '[]', true, false, 16, now() + interval '20 minutes', 1, '${"0".repeat(32)}', now() - interval '90 seconds', now() - interval '90 seconds')`
      );
      sql(
        `insert into errands (conversation_id, user_id, market, channel, subject_hash, handle, kind, source_id, label) values ('${telegramConversation}', '${userId}', 'us', 'telegram', 'e2e-subject', (select coalesce(max(handle), 0) + 1 from errands where user_id = '${userId}'), 'job', '${taskId}', 'the Tokyo trip')`
      );
      const calls = model.requests.length;
      const before = imessageSaid().length;
      await post(inbound({ chatId: chat, from: linkedNumber, text: "status" }));
      await until(() => imessageSaid().length > before, "the status");
      const status = imessageSaid().at(-1) ?? "";
      check(
        status.includes("the Tokyo trip"),
        `iMessage's status said ${JSON.stringify(status)}`
      );
      check(model.requests.length === calls, "with no model");
    }
  );

  await scenario(
    "8F hand-over: move #1 to iMessage takes the running job there, and both chats hear it",
    async () => {
      const handle = sql(
        `select handle from errands where source_id = '${taskId}'`
      );
      const before = imessageSaid().length;
      const said = telegramSaid().length;
      await toTelegram(
        textUpdate(`move #${handle} to iMessage`, {
          fromId: linkedTelegram,
          messageId: 7102,
        })
      );
      await until(() => telegramSaid().length > said, "Telegram told");
      check(
        telegramSaid().at(-1)?.startsWith(`#${handle} moved to iMessage`) ===
          true,
        `Telegram heard ${JSON.stringify(telegramSaid().at(-1))}`
      );
      await until(() => imessageSaid().length > before, "iMessage told");
      check(
        imessageSaid().at(-1)?.includes("carries on here, from Telegram") ===
          true,
        `iMessage heard ${JSON.stringify(imessageSaid().at(-1))}`
      );
      const imessageConversation = conversationOf(chat);
      check(
        sql(
          `select conversation_id || ' ' || channel from errands where source_id = '${taskId}'`
        ) === `${imessageConversation} imessage`,
        "the errand is iMessage's now"
      );
      check(
        sql(
          `select conversation_id from background_tasks where id = '${taskId}'`
        ) === imessageConversation,
        "and so is the work it runs on"
      );
      // Out of the way of the sweep below, which would otherwise have this job to look after.
      sql(
        `update background_tasks set status = 'cancelled', finished_at = now() where id = '${taskId}'`
      );
      sql(
        `update errands set ended_at = now(), outcome = 'cancelled' where source_id = '${taskId}'`
      );
    }
  );

  await scenario(
    "8F ladder: an urgent message nobody saw climbs once to their other chat (ID7)",
    async () => {
      const userId = identityUser(linkedNumber);
      const imessageConversation = conversationOf(chat);
      // Nothing from them since it went: what they said here is moved back an hour.
      sql(
        `update conversation_messages set created_at = created_at - interval '1 hour' where direction = 'in' and conversation_id in (select id from conversations where user_id = '${userId}')`
      );
      sql(
        `insert into conversation_messages (conversation_id, channel, direction, body, idempotency_key, status, created_at) values ('${imessageConversation}', 'imessage', 'out', 'Your fare to Tokyo dropped to $612.', 'proactive:e2e-urgent-fare', 'sent', now() - interval '12 minutes')`
      );
      sql(
        `insert into urgent_climbs (user_id, conversation_id, message_key, channel, market, kind, sent_at) values ('${userId}', '${imessageConversation}', 'proactive:e2e-urgent-fare', 'imessage', 'us', 'report', now() - interval '12 minutes')`
      );
      const said = telegramSaid().length;
      const swept = await fetch(
        `${origins[0] ?? ""}/internal/messaging/sweep`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${sweepSecret}`,
            "content-type": "application/json",
          },
          body: "{}",
        }
      );
      await swept.body?.cancel();
      check(swept.ok, `the sweep answered ${String(swept.status)}`);
      await until(() => telegramSaid().length > said, "the climb");
      const climbed = telegramSaid().at(-1) ?? "";
      check(
        climbed.startsWith(
          "Sent to your iMessage 12 min ago, in case you missed it:"
        ) && climbed.includes("Your fare to Tokyo dropped to $612."),
        `Telegram heard ${JSON.stringify(climbed)}`
      );
      check(
        sql(
          `select state from urgent_climbs where message_key = 'proactive:e2e-urgent-fare'`
        ) === "climbed",
        "it climbed, once"
      );
      const again = await fetch(
        `${origins[1] ?? ""}/internal/messaging/sweep`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${sweepSecret}`,
            "content-type": "application/json",
          },
          body: "{}",
        }
      );
      await again.body?.cancel();
      await sleep(1500);
      check(
        telegramSaid().filter((text) => text.includes("$612")).length === 1,
        "and never again"
      );
    }
  );

  await scenario(
    "8F search: the restaurant from last week, asked on iMessage, found in the Telegram chat (C-05)",
    async () => {
      const telegramConversation = conversationOf(String(linkedTelegram));
      sql(
        `insert into conversation_messages (conversation_id, channel, direction, body, status, created_at) values ('${telegramConversation}', 'telegram', 'in', 'find me a good restaurant in Indiranagar for saturday', 'received', now() - interval '5 days')`
      );
      sql(
        `insert into conversation_messages (conversation_id, channel, direction, body, idempotency_key, status, created_at) values ('${telegramConversation}', 'telegram', 'out', 'Tavo on Quillon Lane takes bookings for Saturday.', 'e2e-search-reply', 'sent', now() - interval '5 days' + interval '1 minute')`
      );
      // Triage can ask in more than one call, so each request is answered by what it is: the
      // decisions get the tools route, the first turn call searches, and the next one answers.
      let turnCalls = 0;
      model.script({
        kind: "from_request",
        reply: (request) => {
          if (request.path.endsWith("/decisions")) return toolsTriage;
          turnCalls += 1;
          return turnCalls === 1
            ? {
                kind: "tool",
                name: "search_messages",
                args: JSON.stringify({ words: "restaurant" }),
              }
            : { kind: "text", text: "It was Tavo, on Quillon Lane." };
        },
      });
      const calls = model.requests.length;
      await post(
        inbound({
          chatId: chat,
          from: linkedNumber,
          text: "what was that restaurant we talked about last week?",
        })
      );
      await until(
        () => imessageSaid().some((text) => text.includes("It was Tavo")),
        "the answer"
      );
      const turn = model.requests
        .slice(calls)
        .filter((request) => request.path.endsWith("/responses"));
      const offered = z
        .array(z.looseObject({ name: z.string().optional() }))
        .catch([])
        .parse(turn[0]?.body.tools ?? []);
      check(
        offered.some((tool) => tool.name === "search_messages"),
        `the turn offered ${offered.map((tool) => tool.name ?? "?").join(" ")}`
      );
      const heard = JSON.stringify(turn.map((request) => request.body));
      check(
        heard.includes("Tavo on Quillon Lane takes bookings"),
        "the model was handed the Telegram chat's reply"
      );
      check(
        heard.includes("find me a good restaurant in Indiranagar"),
        "and what they asked then"
      );
    }
  );

  await imessageOfferScenario(vendors, sql);
  await imessageOfferAnswersScenario(vendors, sql);
}

/**
 * A light reply's answers from the decision layer: chat, no reaction, no danger, nothing grave, no
 * bad news, nothing about us and no health fact, so the turn is proved light (`provenLight`). With
 * a goodbye's need read sure, the same answers make a goodbye (`farewell`, IMO3).
 */
function lightTriageWith(need: "just_the_task" | "goodbye"): FakeReply {
  return {
    kind: "json",
    body: {
      answers: [
        { type: "choice", name: "route", choice: "chat", confidence: 1 },
        { type: "choice", name: "reaction", choice: "none", confidence: 1 },
        { type: "choice", name: "danger", choice: "none", confidence: 1 },
        need === "goodbye"
          ? {
              type: "choice",
              name: "reply_needs",
              choice: "goodbye",
              confidence: 0.95,
            }
          : { type: "choice", name: "reply_needs", choice: "just_the_task" },
        ...[
          "is_grave",
          "is_bad_news",
          "asks_about_assistant",
          "asks_something",
          "answers_feeling",
          "is_funny",
          "own_good_news",
          "risky_win",
          "flirts",
          "sounds_final",
          "leans_on_assistant",
          "health_fact",
          "lasting_fact",
          "plain_search",
        ].map((name) => ({ type: "predicate", name, probability: 0.02 })),
        { type: "predicate", name: "needs_words", probability: 0.97 },
      ],
    },
  };
}

const lightTriage = lightTriageWith("just_the_task");
const farewellTriage = lightTriageWith("goodbye");

/**
 * The one offer of iMessage on Telegram (decisions IMO1 to IMO9), on the real stack: someone on
 * Telegram whose sign-up came from an iPhone hears it once, as the last line of a light reply's one
 * message with [Yes] and [No] under it; their tap on [Yes] is the code of ID1 in fixed words, with no
 * model, and nothing at all goes to iMessage; a later light reply says nothing of it. Its own
 * person, so `--only IMO1` runs it alone. The code's own way on, from iMessage to the yes at home,
 * is the 8F link scenario's.
 */
async function imessageOfferScenario(
  vendors: Vendors,
  sql: (query: string) => string
) {
  const { linq, model, telegram } = vendors;
  const calls = () =>
    telegram
      .callsTo("sendMessage")
      .filter(
        (call) =>
          z
            .union([z.string(), z.number()])
            .catch("")
            .parse(call.params.chat_id)
            .toString() === String(offeredTelegram)
      );
  const said = () =>
    calls().map((call) => z.string().catch("").parse(call.params.text));
  const markupOf = (index: number) =>
    JSON.stringify(calls().at(index)?.params.reply_markup ?? "");
  const offerLine =
    "By the way, I'm on iMessage too. Want to link it? You'd send me a code from Messages, and both chats would share your memory and your list.";

  await scenario(
    "IMO1: someone on Telegram who signed up on an iPhone is offered iMessage once, inside a light reply, and a yes is the code, with nothing sent to iMessage",
    async () => {
      await admitOnTelegram({
        fake: telegram,
        deliver: (update) => toTelegram(update),
        fromId: offeredTelegram,
        phone: offeredNumber,
      });
      await until(() => said().length >= 2, "the welcome");
      // The welcome's question: a year where the market asks one, then the get-to-know one skipped.
      if (/year were you born/iu.test(said().at(-1) ?? "")) {
        const at = said().length;
        await toTelegram(
          textUpdate("1990", { fromId: offeredTelegram, messageId: 7300 })
        );
        await until(() => said().length > at, "the year's thanks");
        await sleep(1500);
      }
      if (
        /what do you spend most of your time on/iu.test(said().at(-1) ?? "")
      ) {
        const at = said().length;
        await toTelegram(
          textUpdate("skip", { fromId: offeredTelegram, messageId: 7299 })
        );
        await until(() => said().length > at, "the question skipped");
        await sleep(1000);
      }
      // Their sign-up came from an iPhone, as the page's visit would have carried it (IMO2).
      sql(
        `insert into channel_profiles (channel, external_id, signup, device) values ('telegram', '${String(offeredTelegram)}', 'portal', 'ios') on conflict (channel, external_id) do update set device = excluded.device, signup = excluded.signup`
      );
      const linqBefore = linq.delivered.length;

      model.script(lightTriage, {
        kind: "text",
        text: "Sunny all week, 24 to 27.",
      });
      const before = said().length;
      await toTelegram(
        textUpdate("weather this week?", {
          fromId: offeredTelegram,
          messageId: 7301,
        })
      );
      await until(() => said().length > before, "the light reply");
      await sleep(1500);
      const replies = said().slice(before);
      check(replies.length === 1, `one message, not ${String(replies.length)}`);
      check(
        replies[0]?.endsWith(offerLine) === true,
        `the reply was ${JSON.stringify(replies[0])}`
      );
      const yes = /c:(f:[0-9a-f]{8}:y)/u.exec(markupOf(-1))?.[1];
      check(yes !== undefined, `with a yes under it: ${markupOf(-1)}`);
      check(
        sql(
          `select count(*) from offers where action = 'link' and state = 'open' and channel = 'telegram'`
        ) === "1",
        "kept as the turn's one offer"
      );

      // Their tap on [Yes] is the code, in fixed words, with no model.
      const asked = model.requests.length;
      const tapped = said().length;
      await toTelegram(
        tapUpdate(`c:${yes ?? ""}`, { fromId: offeredTelegram, label: "Yes" })
      );
      await until(() => said().length > tapped, "the code");
      const start = said().at(-1) ?? "";
      check(
        start.startsWith(
          "To link iMessage, send this from your iPhone's Messages to"
        ) &&
          start.includes(ourLine) &&
          /PAIR \d{3} \d{3}/u.test(start),
        `the yes got ${JSON.stringify(start)}`
      );
      check(
        markupOf(-1).includes("copy_text"),
        "with a button that copies the code"
      );
      check(
        model.requests
          .slice(asked)
          .every((request) => !request.path.endsWith("/responses")),
        "no model wrote it"
      );
      check(
        sql(
          `select state from channel_pairings where home_conversation_id = (select id from conversations where provider_conversation_id = '${String(offeredTelegram)}') and for_channel = 'imessage'`
        ) === "waiting",
        "a code waits for iMessage, which they send themselves"
      );

      // Never again, however light the next reply is.
      model.script(lightTriage, {
        kind: "text",
        text: "Clear tomorrow too.",
      });
      const later = said().length;
      await toTelegram(
        textUpdate("and tomorrow?", {
          fromId: offeredTelegram,
          messageId: 7302,
        })
      );
      await until(() => said().length > later, "the next reply");
      await sleep(1000);
      check(
        said()
          .slice(later)
          .every((text) => !text.includes("iMessage")),
        `the next reply was ${JSON.stringify(said().slice(later))}`
      );
      vendors.decisions.triage = undefined;
      check(
        linq.delivered.length === linqBefore,
        "and nothing at all went to iMessage"
      );
    }
  );
}

/**
 * What the cold check of IMO1 to IMO9 found, on the real stack (IMO3, IMO12): a goodbye carries no
 * offer; a question about the offer reaches the model with the registry's note on the one way there
 * ("link iMessage"), so no code or step is made up; and a [Yes] tapped after the offer's hour still
 * gets the code in fixed words, with no model. Its own person, so `--only IMO12` runs it alone.
 */
async function imessageOfferAnswersScenario(
  vendors: Vendors,
  sql: (query: string) => string
) {
  const { linq, model, telegram } = vendors;
  const calls = () =>
    telegram
      .callsTo("sendMessage")
      .filter(
        (call) =>
          z
            .union([z.string(), z.number()])
            .catch("")
            .parse(call.params.chat_id)
            .toString() === String(askedTelegram)
      );
  const said = () =>
    calls().map((call) => z.string().catch("").parse(call.params.text));
  const markupOf = (index: number) =>
    JSON.stringify(calls().at(index)?.params.reply_markup ?? "");
  const offerLine =
    "By the way, I'm on iMessage too. Want to link it? You'd send me a code from Messages, and both chats would share your memory and your list.";
  const conversation = `(select id from conversations where provider_conversation_id = '${String(askedTelegram)}')`;

  await scenario(
    "IMO12: a goodbye carries no offer, a question about it is told the one way there, and a [Yes] tapped after its hour still gets the code",
    async () => {
      await admitOnTelegram({
        fake: telegram,
        deliver: (update) => toTelegram(update),
        fromId: askedTelegram,
        phone: askedNumber,
      });
      await until(() => said().length >= 2, "the welcome");
      if (/year were you born/iu.test(said().at(-1) ?? "")) {
        const at = said().length;
        await toTelegram(
          textUpdate("1990", { fromId: askedTelegram, messageId: 7400 })
        );
        await until(() => said().length > at, "the year's thanks");
        await sleep(1500);
      }
      if (
        /what do you spend most of your time on/iu.test(said().at(-1) ?? "")
      ) {
        const at = said().length;
        await toTelegram(
          textUpdate("skip", { fromId: askedTelegram, messageId: 7401 })
        );
        await until(() => said().length > at, "the question skipped");
        await sleep(1000);
      }
      sql(
        `insert into channel_profiles (channel, external_id, signup, device) values ('telegram', '${String(askedTelegram)}', 'portal', 'ios') on conflict (channel, external_id) do update set device = excluded.device, signup = excluded.signup`
      );
      const linqBefore = linq.delivered.length;

      // A goodbye is light, and theirs: no hook rides it.
      model.script(farewellTriage, {
        kind: "text",
        text: "Night, sleep well!",
      });
      const goodbyeAsked = model.requests.length;
      const night = said().length;
      await toTelegram(
        textUpdate("night!", { fromId: askedTelegram, messageId: 7402 })
      );
      await until(() => said().length > night, "the goodbye");
      await sleep(1500);
      const goodbye = said().slice(night);
      // Read as a goodbye, which is proved light (`provenLight`): its own line was on the wire, so
      // no offer on it is the goodbye's refusal, not a turn that was never light.
      check(
        model.requests
          .slice(goodbyeAsked)
          .filter((request) => request.path.endsWith("/responses"))
          .some((request) =>
            JSON.stringify(request.body).includes(
              "No hook, and nothing to keep them here."
            )
          ),
        "the goodbye's own line was on the wire"
      );
      check(
        goodbye.every((text) => !text.includes("iMessage")),
        `the goodbye was ${JSON.stringify(goodbye)}`
      );
      check(
        sql(
          `select count(*) from offers where action = 'link' and conversation_id = ${conversation}`
        ) === "0",
        "and kept no offer"
      );

      // The next light reply carries it.
      model.script(lightTriage, {
        kind: "text",
        text: "Sunny all week, 24 to 27.",
      });
      const before = said().length;
      await toTelegram(
        textUpdate("weather this week?", {
          fromId: askedTelegram,
          messageId: 7403,
        })
      );
      await until(() => said().length > before, "the light reply");
      await sleep(1500);
      check(
        said().at(-1)?.endsWith(offerLine) === true,
        `the reply was ${JSON.stringify(said().at(-1))}`
      );
      const yes = /c:(f:[0-9a-f]{8}:y)/u.exec(markupOf(-1))?.[1];
      check(yes !== undefined, `with a yes under it: ${markupOf(-1)}`);

      // A question about it is read as no take-up, and the model is told the one way there.
      model.script(lightTriage, {
        kind: "text",
        text: 'Just send "link iMessage" here and I\'ll give you a code to send from Messages.',
      });
      const asked = model.requests.length;
      const question = said().length;
      await toTelegram(
        textUpdate("how would that work?", {
          fromId: askedTelegram,
          messageId: 7404,
        })
      );
      await until(() => said().length > question, "the answer about it");
      await sleep(1000);
      const toModel = model.requests
        .slice(asked)
        .filter((request) => request.path.endsWith("/responses"))
        .map((request) => JSON.stringify(request.body));
      check(
        toModel.some((body) =>
          body.includes(
            "No tool of yours links chats, so never call one for it, and never make up a code, a number or a step."
          )
        ),
        "the model was told no tool links chats and nothing is made up"
      );
      check(
        said()
          .slice(question)
          .every((text) => !text.includes(offerLine)),
        "and it was not offered again"
      );

      // Its hour has passed, and nothing closed it: a [Yes] tap still gets the code, with no model.
      sql(
        `update offers set expires_at = now() - interval '1 minute' where action = 'link' and conversation_id = ${conversation}`
      );
      const tapAsked = model.requests.length;
      const tapped = said().length;
      await toTelegram(
        tapUpdate(`c:${yes ?? ""}`, { fromId: askedTelegram, label: "Yes" })
      );
      await until(() => said().length > tapped, "the code");
      const start = said().at(-1) ?? "";
      check(
        start.startsWith(
          "To link iMessage, send this from your iPhone's Messages to"
        ) && /PAIR \d{3} \d{3}/u.test(start),
        `the late yes got ${JSON.stringify(start)}`
      );
      check(
        model.requests
          .slice(tapAsked)
          .every((request) => !request.path.endsWith("/responses")),
        "no model wrote it"
      );
      check(
        sql(
          `select state from offers where action = 'link' and conversation_id = ${conversation}`
        ) === "taken",
        "the offer was taken"
      );
      vendors.decisions.triage = undefined;
      check(
        linq.delivered.length === linqBefore,
        "and nothing at all went to iMessage"
      );
    }
  );
}

/** The keyed hash the servers keep a person under, with this run's own key. */
function keyedSubject(channel: string, externalId: string) {
  return createHmac("sha256", subjectKey)
    .update(`${channel}:${externalId}`)
    .digest("hex")
    .slice(0, 32);
}

function countRows(sql: (query: string) => string, table: string) {
  return Number(sql(`select count(*) from ${table}`));
}

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), "e2e-linq-"));
  console.log(`logs in ${scratch}`);
  const netLog = join(scratch, "net.log");
  writeFileSync(netLog, "");
  const base: NodeJS.ProcessEnv = {
    // The hosted guard through this run's relay, on the run's own key, and no operator lines (LHG2, DLN3).
    ...(await ownGuardEnv(caller)),
    PATH: caller.PATH,
    HOME: caller.HOME,
    TMPDIR: caller.TMPDIR,
    // Postgres refuses to start on some machines with no locale of its own to hold on to.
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
  const linq = await startFakeLinq({ apiKey });
  const fakeModel = await startFakeOpenai();
  const decisions: Vendors["decisions"] = { triage: undefined };
  // A script that starts with a triage gives it to the front, for every Decisions call, and keeps
  // the rest for the turn's own calls. Any other script, such as one that answers by endpoint
  // itself, is the fake's as before.
  const model: FakeOpenai = {
    ...fakeModel,
    script(...replies) {
      const [first, ...rest] = replies;
      const triage = isTriage(first) && rest.length > 0;
      decisions.triage = triage ? first : undefined;
      fakeModel.script(...(triage ? rest : replies));
    },
  };
  const telegram = await startFakeTelegram(telegramToken);
  const vendors: Vendors = {
    linq,
    model,
    telegram,
    holdModelMs: 0,
    strayHosts: [],
    decisions,
  };
  const front = await startFront(vendors);
  const replicas: Replica[] = [];
  let ingress: Awaited<ReturnType<typeof startIngress>> | undefined;
  try {
    const databaseEnv = {
      ...base,
      DATABASE_URL: databaseUrl,
      DATABASE_URL_UNPOOLED: databaseUrl,
      WORKFLOW_POSTGRES_URL: databaseUrl,
    };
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
    const tree = prepareTree(scratch);
    runChecked(
      bin("eve"),
      ["build"],
      {
        ...databaseEnv,
        OPENAI_API_KEY: "e2e-model-key-not-real",
        ...buildHeap,
      },
      tree
    );
    const toolLog = join(scratch, "tool-runs.log");
    const blobRoot = join(scratch, "blob");
    mkdirSync(blobRoot);

    const environment: NodeJS.ProcessEnv = {
      ...databaseEnv,
      BLOB_LOCAL_DIR: blobRoot,
      E2E_TOOL_LOG: toolLog,
      OPENAI_API_KEY: "e2e-model-key-not-real",
      LINQ_API_KEY: apiKey,
      LINQ_WEBHOOK_SECRET: fakeWebhookSecret,
      LINQ_PHONE_NUMBER: ourLine,
      TELEGRAM_BOT_TOKEN: telegramToken,
      TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
      MESSAGING_SWEEP_SECRET: sweepSecret,
      INTERNAL_SUBJECTS: [
        `imessage:${person}`,
        `imessage:${second}`,
        `imessage:${linkedNumber}`,
        `telegram:${String(linkedTelegram)}`,
        `telegram:${String(offeredTelegram)}`,
        `telegram:${String(askedTelegram)}`,
      ].join(","),
      // A market that lets in only the list above, which is how we test on ourselves.
      CONTROL_PLANE_OVERRIDES: JSON.stringify({
        ...laneAttestations(),
        "markets.us.status": "internal",
        // A folder for attachments, because this run has no bucket. The rest is the real market.
        "markets.us.overrides.blob": ["local-fs"],
      }),
      EGRESS_TRACE_PROXY: `http://127.0.0.1:${String(frontPort)}`,
      HOST: "127.0.0.1",
      NET_LOG: netLog,
      NODE_OPTIONS: `--import ${join(repositoryRoot, "scripts/simulator/net-log.mjs")}`,
      SUBJECT_HASH_KEY: subjectKey,
      WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
      WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "12",
      WORKFLOW_POSTGRES_MAX_POOL_SIZE: "14",
      EVE_SCHEDULES_DISABLED: "1",
    };
    for (const [index, port] of replicaPorts.entries()) {
      replicas.push(
        startReplica(
          tree,
          port,
          environment,
          join(scratch, `server-${String(index)}.log`)
        )
      );
    }
    await Promise.all(
      replicas.map((replica, index) =>
        waitForHealth(replica, origins[index] ?? "")
      )
    );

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

    // Gate v2 in front of the first server, as the tunnel or the droplet edge points at it (RH1).
    ingress = await startIngress({
      port: gatePort,
      agent: { host: "127.0.0.1", port: replicaPorts[0] },
      edge: "vendor",
    });
    await scenarios(vendors, sql, toolLog);
    await channelScenarios(vendors, sql);

    await scenario(
      "no key, secret, number or words are in a log, and nothing left by another way",
      async () => {
        await Promise.all(
          replicas.map((replica) => stopReplica(replica.child))
        );
        const logs = replicas.flatMap((replica) => replica.log).join("");
        const failures =
          logs.match(/\[messaging\] [^\n]* failed[^\n]*/gu) ?? [];
        check(
          failures.length === 0,
          `the servers logged ${failures.join("; ")}`
        );
        for (const forbidden of [
          apiKey,
          fakeWebhookSecret,
          person,
          stranger,
          appleId,
          "what can you do",
          "Nice photo",
        ]) {
          check(
            !logs.includes(forbidden),
            `a log holds "${forbidden.slice(0, 8)}..."`
          );
        }
        check(
          vendors.strayHosts.length === 0,
          `tried ${vendors.strayHosts.join(",")}`
        );
        const opened = new Set(
          readFileSync(netLog, "utf8")
            .split("\n")
            .filter((line) => line !== "")
        );
        const notLocal = [...opened].filter(
          (line) =>
            !line.startsWith("127.0.0.1:") &&
            !line.startsWith("localhost:") &&
            !line.startsWith("::1:")
        );
        check(notLocal.length === 0, `sockets opened to ${notLocal.join(",")}`);
      }
    );
  } finally {
    await Promise.all(replicas.map((replica) => stopReplica(replica.child)));
    await ingress?.close();
    front.closeAllConnections();
    front.close();
    await linq.close();
    await model.close();
    await telegram.close();
    postgres.stop();
  }

  const failed = results.filter((result) => !result.passed);
  laneTally(results.length - failed.length, results.length);
  console.log(
    `${String(results.length - failed.length)} of ${String(results.length)} scenarios passed.`
  );
  if (failed.length === 0) rmSync(scratch, { recursive: true, force: true });
  process.exitCode = failed.length === 0 ? 0 : 1;
}

await main();
