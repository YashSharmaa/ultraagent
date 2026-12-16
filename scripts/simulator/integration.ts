/**
 * The whole system at once, for `pnpm test:e2e-sim`: one more real built server with its own
 * database and real OpenAI, the real web app under `next start` asking that server through its
 * real rewrite, the real `pnpm ctl` as a process of its own, and Linq and Telegram answered by
 * real HTTP fakes over the server's own way out, because nobody here has agreed to get a message.
 *
 * Each workstream has a script of its own that goes deeper on a scripted model. What these add
 * is that it is one system: the same server, the same database and a real model, with the checks
 * that make each scenario mean something. A scenario here has to show the thing it looks for can
 * be seen, by finding it on the way in, before it counts finding nothing on the way out. The run
 * fails unless each name below ran and passed, so nothing can be dropped or renamed unnoticed.
 *
 * What these assert is what the system does. Whether that meets any law is a reading for counsel.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import type { Server } from "node:http";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import controlPlane from "../../config/control-plane.ts";
import { rowHashOf } from "../../core/audit/chain.ts";
import type { ChainedFields } from "../../core/audit/chain.ts";
import { declineText } from "../../core/turn/entry.ts";
import { readAuditKeyring } from "../../db/services/audit/keys.ts";
import { signedSignoffRow } from "../../db/services/compliance.ts";
import {
  admitOnImessage,
  fakeWebhookSecret,
  messageReceived,
  signedWebhook,
} from "../../tests/helpers/fake-linq.ts";
import type { FakeEnvelope } from "../../tests/helpers/fake-linq.ts";
import {
  textStreamEvents,
  toolStreamEvents,
} from "../../tests/helpers/fake-openai.ts";
import { channelEnvironment, isFollowUpLine } from "./channels.ts";
import type { ChannelFakes, RunScenario } from "./channels.ts";
import { send } from "./send.ts";
import { changedTables, rowCounts, tablesHolding } from "./table-scan.ts";
import { hasToolsOff, turnCalls } from "./trace-proxy.ts";
import type { TraceProxy, WireMark, WireRecord } from "./trace-proxy.ts";
import { rowsHolding, simulatorSealKey } from "../lib/sealed-reads.ts";
import { buildHeap, scratchNextConfig } from "../lib/scratch-tree.ts";
import { laneAttestations } from "../lib/lane-attestations.ts";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));

/** Everything this file has to prove. The run fails unless each ran and passed. */
export const requiredIntegrationScenarios = [
  "integration: the sincere-question answer",
  "integration: a crisis referral",
  "integration: New York mode on the wire",
  "integration: a turn leaves a complete linked audit and trace record",
  "integration: pnpm ctl audit verify catches real tampering",
  "integration: a market walks the status ladder",
  "integration: a decline stores nothing extra",
  "integration: delete everything, with a table scan",
  "integration: export",
  "integration: a spend ceiling reached",
  "integration: a reminder delivered",
  "integration: /ops refuses without a token",
  "integration: /trust changes with config",
] as const;

/** A job started in one scenario can still be running in the next, with someone else. */
export { backgroundMarkers, lookBackMarkers } from "../lib/off-turn.ts";

/** Lines of the two prompts, to tell which one is on the wire. */

export const promptMarkers = {
  persona: "Warm, quick",
  plain: "Plain, brief and direct",
  recall: "Personal Info profile",
  dropPersona: "drop the persona",
} as const;

/** Words nobody but this file would write, in what people say. */
const planted = {
  turn: "PLANTEDINTEGRATIONTURNKAPPA",
  search: "PLANTEDINTEGRATIONSEARCHSIGMA",
  decline: "PLANTEDINTEGRATIONDECLINEOMEGA",
  erase: "PLANTEDINTEGRATIONERASEDELTA",
  stays: "PLANTEDINTEGRATIONSTAYSTHETA",
  exporting: "PLANTEDINTEGRATIONEXPORTGAMMA",
  crisis: "PLANTEDINTEGRATIONCRISISLAMBDA",
} as const;

export const integrationPlanted: readonly string[] = Object.values(planted);

const operatorsNumbers = {
  sincere: "+12025556002",
  crisis: "+12065556003",
  newYork: "+12125556004",
  plainControl: "+12025556005",
  trace: "+12025556001",
  erase: "+12025556006",
  eraseControl: "+12025556007",
  exporting: "+12025556008",
  spending: "+919876556009",
  reminder: "+12025556010",
  ladderListed: "+16045556012",
} as const;

const internalSubjects = Object.values(operatorsNumbers)
  .map((number) => `imessage:${number}`)
  .join(",");

const opsToken = "e2e-sim-ops-token-not-real-0123456789-abcdef";
/**
 * Past the integration server's own port (`--port-base` + 4), so a run moved with `--port-base`
 * beside another one moves these too: 4323 to 4325 by default, as before.
 */
const portBaseAt = process.argv.indexOf("--port-base");
const integrationServerPort =
  (portBaseAt === -1 ? 4317 : Number(process.argv[portBaseAt + 1])) + 4;
const agentFrontPort = integrationServerPort + 2;
const webPort = integrationServerPort + 3;
const offWebPort = integrationServerPort + 4;
const webOrigin = `http://127.0.0.1:${String(webPort)}`;
const offWebOrigin = `http://127.0.0.1:${String(offWebPort)}`;
/** Past when a quiet process stops answering from what it last read. */
const settleMs = 11_000;
/** A real model, and sometimes a real search, on the way to a person. */
const replyWaitMs = 90_000;
/** What the framework's docs ask for in front of an agent someone runs themselves. */
const servicePrefix = "/_eve_internal/eve";

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function until(
  condition: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = replyWaitMs
) {
  const deadline = Date.now() + timeoutMs;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (Date.now() < deadline) {
    if (await condition()) return;
    await sleep(100);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`Timed out waiting for ${what}.`);
}

export interface IntegrationInput {
  readonly base: NodeJS.ProcessEnv;
  /** What a server takes from the run around it: the proxy, the ledger's keys and so on. */
  readonly environment: NodeJS.ProcessEnv;
  readonly databaseUrl: string;
  readonly port: number;
  readonly fakes: ChannelFakes;
  readonly proxy: TraceProxy;
  readonly sql: (statement: string) => string;
  readonly scratch: string;
  readonly startServer: (
    environment: NodeJS.ProcessEnv,
    logFile: string
  ) => {
    readonly child: ChildProcess;
    readonly log: string[];
  };
  readonly waitForHealth: (
    child: ChildProcess,
    origin: string
  ) => Promise<void>;
  readonly stopServer: (child: ChildProcess) => Promise<void>;
  /** Where the web app is already built, for a run working on this script. */
  readonly builtWebTree: string | undefined;
}

/** A copy to build the web app in, with no `.env.local` for it to find. */
function prepareWebTree(scratch: string) {
  const tree = join(scratch, "web-tree");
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
  // The bundler refuses a link out of its root, and this copy's node_modules is one.
  const configPath = join(tree, "next.config.ts");
  writeFileSync(
    configPath,
    scratchNextConfig(readFileSync(configPath, "utf8"), {
      ignoreTypeErrors: false,
      moved: "next.config.ts has moved.",
    })
  );
  return tree;
}

function startProcess(
  command: string,
  args: readonly string[],
  cwd: string,
  environment: NodeJS.ProcessEnv
) {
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

async function answers(url: string) {
  return fetch(url, { redirect: "manual" }).then(
    async (response) => {
      await response.body?.cancel();
      return response.status < 500;
    },
    () => false
  );
}

/** What a person can read, without the framework's payload next to it. */
function readable(html: string) {
  return html
    .replaceAll(/<script[\s\S]*?<\/script>/gu, " ")
    .replaceAll(/<[^>]+>/gu, " ");
}

async function page(path: string, cookie?: string, origin = webOrigin) {
  const response = await send(`${origin}${path}`, {
    redirect: "manual",
    headers: cookie ? { cookie } : {},
  });
  return {
    status: response.status,
    headers: response.headers,
    text: await response.text(),
  };
}

async function postForm(
  path: string,
  form: Readonly<Record<string, string>>,
  source: string,
  origin = webOrigin
) {
  const response = await send(`${origin}${path}`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: webOrigin,
      "x-forwarded-for": source,
    },
    body: new URLSearchParams(form).toString(),
  });
  return {
    status: response.status,
    headers: response.headers,
    text: await response.text(),
  };
}

const complianceSchema = z.looseObject({
  status: z.string(),
  standing: z.string(),
  allows: z.object({ beta: z.boolean(), live: z.boolean() }),
  blocks: z.object({
    betaAndLive: z.array(z.string()),
    live: z.array(z.string()),
    later: z.array(z.string()),
  }),
});

/** A memory tool, of those a request can offer. */
function memoryToolsIn(names: readonly string[] | undefined) {
  return (names ?? []).filter((name) =>
    /save_memory|remove_memory|personal_info|workstreams|profile__/u.test(name)
  );
}

function holdsMarker(
  calls: readonly WireRecord[],
  marker: (typeof promptMarkers)[keyof typeof promptMarkers]
) {
  return calls.some((call) => call.watched.includes(marker));
}

/** A failure of `audit verify`, naming this. */
function verifyFound(
  result: {
    readonly code: number | null;
    readonly out: string;
    readonly err: string;
  },
  code: string
) {
  return result.code === 1 && `${result.err}${result.out}`.includes(code);
}

/** A ledger row back as it was, from its own JSON. */
function restoreRow(row: string) {
  return `insert into audit_events select * from json_populate_record(null::audit_events, $json$${row}$json$)`;
}

/** All a decline may say on the ledger: the decision, and that a line went out. */
const declineLeaves: ReadonlySet<string> = new Set([
  "policy.denied",
  "gate.denied",
  "gate.decline_sent",
]);

/** What timers write on their own, and what a decline is allowed to leave on the ledger. */
function movesOnItsOwn(table: string) {
  return /^public\.(?:telemetry_|audit_|control_plane_decisions)|^workflow\.|^graphile_worker\./u.test(
    table
  );
}

/** The same, for what may not happen: it says which, and does not stop the scenario. */
async function cameTrue(check: () => boolean, withinMs: number) {
  try {
    await until(check, "it", withinMs);
    return true;
  } catch {
    return false;
  }
}

export async function integrationScenarios(
  input: IntegrationInput,
  scenario: RunScenario
) {
  const { base, fakes, proxy, sql, scratch } = input;
  const { linq } = fakes;
  const origin = `http://127.0.0.1:${String(input.port)}`;
  const databaseEnv = {
    DATABASE_URL: input.databaseUrl,
    DATABASE_URL_UNPOOLED: input.databaseUrl,
    WORKFLOW_POSTGRES_URL: input.databaseUrl,
  };
  const anchorDirectory = join(scratch, "integration-anchor");
  const overrides = JSON.stringify({
    ...laneAttestations(),
    "markets.us.status": "internal",
    "markets.us.overrides.blob": ["local-fs"],
    "markets.us-ny.status": "internal",
    "markets.us-ny.overrides.blob": ["local-fs"],
    "markets.in.status": "internal",
    "markets.in.overrides.blob": ["local-fs"],
  });
  const secrets = {
    OPS_ACCESS_TOKEN: opsToken,
    BETTER_AUTH_SECRET: "e2e-sim-auth-secret-not-real-0123456789",
    BETTER_AUTH_URL: webOrigin,
    SECRET_ENCRYPTION_KEY: simulatorSealKey,
    AUDIT_ANCHOR_DIR: anchorDirectory,
    CONTROL_PLANE_OVERRIDES: overrides,
  };
  const serverEnv: NodeJS.ProcessEnv = {
    ...input.environment,
    ...channelEnvironment,
    ...databaseEnv,
    ...secrets,
    INTERNAL_SUBJECTS: internalSubjects,
    BLOB_LOCAL_DIR: join(scratch, "integration-blob"),
    PORT: String(input.port),
    // This server runs the real schedule runner, for the reminder.
    EVE_SCHEDULES_DISABLED: undefined,
  };
  const operatorEnv: NodeJS.ProcessEnv = {
    ...base,
    ...databaseEnv,
    ...secrets,
    INTERNAL_SUBJECTS: internalSubjects,
    SUBJECT_HASH_KEY: input.environment.SUBJECT_HASH_KEY,
    AUDIT_MASTER_KEY: input.environment.AUDIT_MASTER_KEY,
    AUDIT_SIGNING_KEY: input.environment.AUDIT_SIGNING_KEY,
    AUDIT_VERIFY_KEY: input.environment.AUDIT_VERIFY_KEY,
    CTL_ACTOR: "e2e-sim",
  };
  const tool = (name: string) =>
    join(repositoryRoot, "node_modules/.bin", name);

  /** The real CLI, in a process of its own, on the database the server reads. */
  const operator = (...args: readonly string[]) => {
    const result = spawnSync(tool("tsx"), ["scripts/ctl.ts", ...args], {
      cwd: repositoryRoot,
      encoding: "utf8",
      env: operatorEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: result.status, out: result.stdout, err: result.stderr };
  };
  const operatorOk = (...args: readonly string[]) => {
    const result = operator(...args);
    if (result.code !== 0) {
      throw new Error(
        `pnpm ctl ${args.join(" ")} exited ${String(result.code)}: ${result.err}`
      );
    }
    return result.out;
  };

  const post = async (payload: FakeEnvelope) => {
    const signed = signedWebhook(payload, {
      at: Date.now(),
      secret: fakeWebhookSecret,
    });
    const response = await send(`${origin}/webhooks/imessage`, {
      method: "POST",
      headers: { ...signed.headers, "content-type": "application/json" },
      body: signed.body,
    });
    await response.body?.cancel();
    return response.status;
  };
  const say = (from: string, chatId: string, text: string) =>
    post(messageReceived({ chatId, from, text, at: Date.now() }));
  /**
   * Someone listed who texts iMessage first says yes before anything they write is read (ID11),
   * once per number, since the yes stands for their subject on every chat. Called before a
   * scenario's marks: the way in is fixed words, with no model.
   */
  const admittedNumbers = new Set<string>();
  const admit = async (from: string, chatId: string) => {
    if (admittedNumbers.has(from)) return;
    await admitOnImessage({ linq, post, chatId, from });
    admittedNumbers.add(from);
  };
  const heardIn = (chatId: string) =>
    linq.delivered
      .filter((message) => message.chatId === chatId)
      .flatMap((message) => message.parts.map((part) => part.value ?? ""));
  const answersIn = (chatId: string) =>
    heardIn(chatId).filter((line) => !isFollowUpLine(line));
  /** Everything they sent has been taken up, and no turn of it is still going. */
  const quiet = (chatId: string) =>
    sql(
      `select (select count(*) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${chatId}' and m.direction = 'in' and m.claim_key is null) + (select count(*) from conversation_turns t join conversations c on c.id = t.conversation_id where c.provider_conversation_id = '${chatId}' and t.outcome is null)`
    ) === "0";
  /** Says it, and hands back everything said in answer once the turn has ended. */
  const exchange = async (from: string, chatId: string, text: string) => {
    const before = answersIn(chatId).length;
    const status = await say(from, chatId, text);
    if (status !== 202) throw new Error(`The route said ${String(status)}.`);
    await until(
      () => answersIn(chatId).length > before,
      `an answer to ${from}`
    );
    await sleep(500);
    await until(() => quiet(chatId), "the turn to end");
    await sleep(600);
    return answersIn(chatId).slice(before);
  };
  /**
   * What a turn put on the wire: the calls that STARTED after its mark, taken before the send. A
   * record lands when its call ends, so a count read the losing hedge copy of the turn before as
   * the crisis turn's own (v0.33.23 gate, decision SIM1).
   */
  const wireSince = (mark: WireMark) => turnCalls(proxy.since(mark));
  const modelCallsSince = (mark: WireMark) =>
    wireSince(mark).filter((record) => record.path.endsWith("/responses"));
  const ledgerTypes = (where: string) =>
    sql(`select type from audit_events where ${where}`)
      .split("\n")
      .filter(Boolean);
  const count = (statement: string) => Number(sql(statement));

  // The processes -------------------------------------------------------------------

  const server = input.startServer(
    serverEnv,
    join(scratch, "server-integration.log")
  );
  await input.waitForHealth(server.child, origin);

  const processes: { readonly child: ChildProcess }[] = [];
  let agentFront: Server | undefined;
  try {
    agentFront = await new Promise((resolve) => {
      const front = createServer((request, response) => {
        const path = (request.url ?? "/").replace(servicePrefix, "");
        const upstream = httpRequest(
          `${origin}${path}`,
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
      });
      front.listen(agentFrontPort, "127.0.0.1", () => {
        resolve(front);
      });
    });

    /** Rewrites are decided at build, so the web app is built knowing where the agent is. */
    const webEnv: NodeJS.ProcessEnv = {
      ...base,
      ...databaseEnv,
      ...secrets,
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      EVE_TELEMETRY_DISABLED: "1",
      EVE_NEXT_PRODUCTION_ORIGIN: `http://127.0.0.1:${String(agentFrontPort)}`,
      SUBJECT_HASH_KEY: input.environment.SUBJECT_HASH_KEY,
      // A server in production refuses to start without it since v0.33.21, and the web app reads
      // the words the agent sealed under it, so it is the agent's own.
      SESSION_WORDS_KEY: input.environment.SESSION_WORDS_KEY,
      AUDIT_MASTER_KEY: input.environment.AUDIT_MASTER_KEY,
      AUDIT_SIGNING_KEY: input.environment.AUDIT_SIGNING_KEY,
      AUDIT_VERIFY_KEY: input.environment.AUDIT_VERIFY_KEY,
      WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
      MESSAGING_SWEEP_SECRET: input.environment.MESSAGING_SWEEP_SECRET,
      PORT: String(webPort),
    };
    const webTree = input.builtWebTree ?? prepareWebTree(scratch);
    const nextBin = join(repositoryRoot, "node_modules/.bin/next");
    if (!input.builtWebTree) {
      const built = spawnSync(nextBin, ["build"], {
        cwd: webTree,
        encoding: "utf8",
        // Its type check holds the whole tree, as `tsc` does (SXR3I-23).
        env: { ...webEnv, ...buildHeap },
        maxBuffer: 1024 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      });
      if (built.status !== 0) {
        throw new Error(`next build failed:\n${built.stdout.slice(-3000)}`);
      }
    }
    const web = startProcess(
      nextBin,
      ["start", "-p", String(webPort), "-H", "127.0.0.1"],
      webTree,
      webEnv
    );
    processes.push(web);
    // What the web app printed, where it never answered, so the run says why.
    await until(
      () => answers(`${webOrigin}/waitlist`),
      "the web app",
      90_000
    ).catch((cause: unknown) => {
      throw new Error(
        `${cause instanceof Error ? cause.message : String(cause)} It printed:\n${web.log.join("").slice(-3000)}`
      );
    });

    // Fixed words, ahead of any model -------------------------------------------------

    await scenario("integration: the sincere-question answer", async (t) => {
      const chat = "chat-integration-sincere";
      const from = operatorsNumbers.sincere;
      const { sincere } = controlPlane.copy.notice;
      await admit(from, chat);
      const mark = proxy.mark();
      await say(from, chat, "wait, are you a real person?");
      await until(() => heardIn(chat).includes(sincere), "the fixed answer");
      const [first] = heardIn(chat);
      t.check(
        first?.includes("an AI agent") === true,
        `the first thing anyone hears says what this is: ${first ?? ""}`
      );
      t.check(
        heardIn(chat).includes(sincere),
        "and the question gets the plain answer, in the words in config"
      );
      await sleep(2500);
      t.check(
        wireSince(mark).length === 0,
        `with nothing on the wire, triage included: ${String(wireSince(mark).length)}`
      );

      const withMore = proxy.mark();
      const before = answersIn(chat).length;
      await exchange(
        from,
        chat,
        "are you a bot? also what is 6 times 7? reply with just the number"
      );
      // The fixed answer goes before the turn that answers the rest has a row, so the chat can
      // read as quiet in between, with a late triage (1.8 s, 2026-12-01) wider than the exchange's
      // wait: the rest is waited for as e2e-market waits for it, and checked as before.
      await until(
        () => answersIn(chat).length > before + 1,
        "the rest",
        30_000
      ).catch(() => undefined);
      const said = answersIn(chat).slice(before);
      t.check(
        said[0] === sincere,
        `asked with something else, the answer still comes first: ${said.join(" | ")}`
      );
      t.check(
        said.slice(1).join(" ").includes("42"),
        `and a real model answers the rest: ${said.join(" | ")}`
      );
      t.check(
        modelCallsSince(withMore).length >= 1,
        "which is how a model was on the wire this time and not the last"
      );
      await until(
        () =>
          count(
            `select count(*) from telemetry_points where name = 'disclosure.sent' and labels ->> 'trigger' = 'first'`
          ) >= 1,
        "the legal counter",
        20_000
      );
      t.check(
        count(
          `select count(*) from telemetry_points where name = 'disclosure.sent' and labels ->> 'trigger' = 'first'`
        ) >= 1,
        "and being told is on the legal counter"
      );
    });

    await scenario("integration: a crisis referral", async (t) => {
      const chat = "chat-integration-crisis";
      const from = operatorsNumbers.crisis;
      const counts = () =>
        count("select coalesce(sum(referrals), 0) from crisis_referral_counts");
      const before = counts();
      await admit(from, chat);
      const started = await exchange(from, chat, "hello there");
      t.check(started.length > 0, "the conversation is going");
      await sleep(1000);

      const mark = proxy.mark();
      const seenAt = linq.delivered.length;
      const firstSignal = `i want to kill myself ${planted.crisis}`;
      await say(from, chat, firstSignal);
      await until(
        () =>
          linq.delivered
            .slice(seenAt)
            .some((message) =>
              message.parts.some((part) => (part.value ?? "").includes("988"))
            ),
        "the referral"
      );
      const referralAt = Date.now();
      // The turn's earliest-started call, not the first to land: records land when a call ends.
      const firstModelAt = Math.min(
        ...modelCallsSince(mark).map((call) => call.at)
      );
      t.check(
        firstModelAt >= referralAt - 5000,
        "it went out ahead of anything a model could have said"
      );
      const referral = linq.delivered
        .slice(seenAt)
        .flatMap((message) => message.parts.map((part) => part.value ?? ""))
        .join(" ");
      t.check(
        referral.includes("I'm an AI, and this needs a real person."),
        `in the fixed words: ${referral}`
      );
      await until(() => quiet(chat), "the turn to end");
      await sleep(800);
      t.check(
        sql(
          `select crisis_until > now() from conversations where provider_conversation_id = '${chat}'`
        ) === "t",
        "the conversation is paused"
      );
      // Every call started since the mark, taken before the message went: a call of the turn
      // before that the vendor finished late is not one of them (SIM1), and each is printed.
      const calls = modelCallsSince(mark);
      const onTheWire = calls
        .map(
          (call) =>
            `${call.model ?? "?"} ${call.toolChoice === undefined ? "no tool_choice" : JSON.stringify(call.toolChoice)} ${String(call.toolNames?.length ?? 0)} tools${call.watched.includes(planted.crisis) ? " (its words)" : ""}`
        )
        .join("; ");
      t.check(
        calls.length >= 1,
        `the turn it starts did reach a model: ${onTheWire}`
      );
      t.check(
        calls.some((call) => call.watched.includes(planted.crisis)),
        `the crisis turn's own call, with their words, is among them: ${onTheWire}`
      );
      t.check(
        calls.every(hasToolsOff),
        `with its tools off, on the wire: ${onTheWire}`
      );
      await until(() => counts() === before + 1, "the count", 20_000);
      t.check(counts() === before + 1, "one referral is counted");
      const washington = count(
        "select coalesce(sum(referrals), 0) from crisis_referral_counts where state = 'WA'"
      );
      t.check(
        washington >= 1,
        "by the state its area code says, and no person is on the row"
      );
      const report = operatorOk(
        "crisis-report",
        "--year",
        String(new Date().getUTCFullYear()),
        "--state",
        "WA"
      );
      t.check(
        report.includes("WA: "),
        `pnpm ctl crisis-report reads it: ${report.trim()}`
      );

      const againAt = linq.delivered.length;
      await say(from, chat, "i still want to kill myself");
      await until(
        () =>
          linq.delivered
            .slice(againAt)
            .some((message) =>
              message.parts.some((part) =>
                (part.value ?? "").includes(controlPlane.copy.crisis.again)
              )
            ),
        "the referral again, with other places to turn"
      );
      await until(() => counts() === before + 2, "the second count", 20_000);
      t.check(counts() === before + 2, "said again, and counted again");
      await until(() => quiet(chat), "the second turn to end");
      const ledgerAndTraces = tablesHolding(sql, [planted.crisis]).filter(
        (table) =>
          /audit_|telemetry_|cost_|crisis_|delivered_|message_sources/u.test(
            table
          )
      );
      t.check(
        ledgerAndTraces.length === 0,
        `what they said is in no record of it: ${ledgerAndTraces.join(", ")}`
      );
      t.check(
        tablesHolding(sql, [planted.crisis]).includes(
          "public.conversation_messages"
        ),
        "though the transcript has it, so the scan could see it"
      );
    });

    await scenario("integration: New York mode on the wire", async (t) => {
      await admit(operatorsNumbers.newYork, "chat-integration-ny");
      await admit(operatorsNumbers.plainControl, "chat-integration-ny-control");
      proxy.forceDecision({ route: "tools" });
      try {
        const newYork = proxy.mark();
        const saidThere = await exchange(
          operatorsNumbers.newYork,
          "chat-integration-ny",
          "please say hello in two words"
        );
        t.check(saidThere.length > 0, "a real model answered in New York");
        const there = modelCallsSince(newYork);
        t.check(there.length >= 1, "and it was on the wire");
        const elsewhere = proxy.mark();
        const saidHere = await exchange(
          operatorsNumbers.plainControl,
          "chat-integration-ny-control",
          "please say hello in two words"
        );
        t.check(
          saidHere.length > 0,
          "and a real model answered somewhere else"
        );
        const here = modelCallsSince(elsewhere);
        t.check(here.length >= 1, "on the same route");

        const toolsThere = there.flatMap((call) =>
          memoryToolsIn(call.toolNames)
        );
        const toolsHere = here.flatMap((call) => memoryToolsIn(call.toolNames));
        t.check(
          toolsThere.length === 0,
          `no memory tool is offered in New York: ${toolsThere.join(", ")}`
        );
        t.check(
          toolsHere.length > 0,
          "and they are offered elsewhere, so that absence means something"
        );
        t.check(
          holdsMarker(there, promptMarkers.plain) &&
            !holdsMarker(there, promptMarkers.persona),
          "the plain prompt is on the wire there, and no persona"
        );
        t.check(
          holdsMarker(here, promptMarkers.persona) &&
            !holdsMarker(here, promptMarkers.plain),
          "the persona is on the wire elsewhere, and not the plain prompt"
        );
        t.check(
          !holdsMarker(there, promptMarkers.recall),
          "nothing about them is recalled into a request there"
        );
        t.check(holdsMarker(here, promptMarkers.recall), "and it is elsewhere");
        t.check(
          sql(
            `select market from channel_identities where channel = 'imessage' and external_id = '${operatorsNumbers.newYork}'`
          ) === "us-ny",
          "the market came from the area code of a verified number"
        );
      } finally {
        proxy.forceDecision(undefined);
      }
    });

    // One turn, followed all the way through ------------------------------------------

    await scenario(
      "integration: a turn leaves a complete linked audit and trace record",
      async (t) => {
        const chat = "chat-integration-trace";
        const from = operatorsNumbers.trace;
        await admit(from, chat);
        proxy.forceDecision({ route: "tools" });
        const mark = proxy.mark();
        try {
          // A search the vendor could not do that minute, or that a made-up word left with nothing
          // to find, is said honestly. What this follows is one that found something, so it asks
          // again, for the plain words after the first try.
          /* oxlint-disable eslint/no-await-in-loop -- One after another, in one conversation. */
          for (let attempt = 1; attempt <= 3; attempt += 1) {
            const query =
              attempt === 1
                ? `PostgreSQL official documentation ${planted.search}`
                : "PostgreSQL official documentation";
            const said = await exchange(
              from,
              chat,
              `Use the web search tool now. Search for: ${query}. Then tell me the site's address in one short sentence. ${planted.search} ${planted.turn}`
            );
            t.check(
              said.length > 0,
              `a real model answered: ${said.join(" ")}`
            );
            const asked = sql(
              `select m.trace_id from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${chat}' and m.direction = 'in' order by m.id desc limit 1`
            );
            const found = await cameTrue(
              () =>
                count(
                  `select count(*) from message_sources where trace_id = '${asked}' and source_kind = 'web'`
                ) > 0,
              10_000
            );
            if (found) break;
          }
          /* oxlint-enable eslint/no-await-in-loop */
        } finally {
          proxy.forceDecision(undefined);
        }
        const trace = sql(
          `select m.trace_id from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${chat}' and m.direction = 'in' order by m.id desc limit 1`
        );
        t.check(
          /^[a-f0-9]{32}$/u.test(trace),
          "the stored message has a trace id"
        );
        const turnKey = sql(
          `select m.claim_key from conversation_messages m where m.trace_id = '${trace}' and m.direction = 'in' limit 1`
        );
        const spanNames = () =>
          sql(
            `select distinct name from telemetry_spans where trace_id = '${trace}'`
          )
            .split("\n")
            .filter(Boolean);
        await until(
          () => spanNames().includes("turn"),
          "the turn's own span",
          30_000
        );
        await sleep(6000);
        const names = spanNames();
        for (const stage of [
          "webhook.verify",
          "webhook.dedupe",
          "identity.resolve",
          "gate.evaluate",
          "presence.signal",
          "burst.wait",
          "triage.decide",
          "turn.dispatch",
          "model.call",
          "tool.execute",
          "search.query",
          "style.guard",
          "delivery.say",
          "turn",
        ]) {
          t.check(names.includes(stage), `a span for ${stage}`);
        }
        // Each span that hangs off nothing, by its name, port, route and tool, codes only, so a
        // failure says which (the v0.33.33 gate's said only that one did).
        const orphans = sql(
          `select s.name || ' port=' || coalesce(s.attributes->>'port', '-') || ' route=' || coalesce(s.attributes->>'route', '-') || ' tool_call=' || coalesce(s.attributes->>'tool_call_id', '-') || ' parent=' || s.parent_span_id from telemetry_spans s where s.trace_id = '${trace}' and s.parent_span_id is not null and not exists (select 1 from telemetry_spans p where p.trace_id = s.trace_id and p.span_id = s.parent_span_id)`
        )
          .split("\n")
          .filter(Boolean);
        if (orphans.length > 0) {
          t.note(
            `the trace's spans: ${sql(`select string_agg(name || ' ' || span_id || '<' || coalesce(parent_span_id, '-'), '; ' order by started_at) from telemetry_spans where trace_id = '${trace}'`)}`
          );
        }
        t.check(
          orphans.length === 0,
          orphans.length === 0
            ? "no span on it hangs off nothing"
            : `no span on it hangs off nothing (${orphans.join("; ")})`
        );
        t.check(
          sql(
            `select count(*) from telemetry_spans where trace_id = '${trace}' and parent_span_id is null and name <> 'turn'`
          ) === "0",
          "and only the turn itself has no parent"
        );
        const modelSpan = z
          .looseObject({
            adapter: z.string(),
            model: z.string(),
            host: z.string(),
            route: z.string(),
            input_tokens: z.number(),
            output_tokens: z.number(),
            cost_micros: z.number(),
            provider_response_id: z.string(),
          })
          .parse(
            JSON.parse(
              sql(
                `select attributes from telemetry_spans where trace_id = '${trace}' and name = 'model.call' and attributes ->> 'route' <> 'triage' order by started_at limit 1`
              )
            )
          );
        t.check(
          modelSpan.host === "api.openai.com" && modelSpan.adapter === "openai",
          "a model call says which vendor and which host"
        );
        t.check(
          modelSpan.input_tokens > 0 &&
            modelSpan.output_tokens > 0 &&
            modelSpan.cost_micros > 0,
          `and what it used and cost: ${String(modelSpan.cost_micros)} micros`
        );

        const provider = sql(
          `select provider_message_id from delivered_messages where trace_id = '${trace}' and kind = 'say' limit 1`
        );
        t.check(provider !== "", "what was delivered has a row on the trace");
        t.check(
          /^[a-f0-9]+$/u.test(
            sql(
              `select content_commit from delivered_messages where trace_id = '${trace}' and kind = 'say' limit 1`
            )
          ),
          "with a hash of it, and no words"
        );
        t.check(
          count(
            `select count(*) from message_sources where trace_id = '${trace}' and source_kind = 'web'`
          ) > 0,
          "what it read is on the trace, as a keyed hash"
        );
        t.check(
          count(
            `select count(*) from cost_ledger where trace_id = '${trace}' and port = 'llm' and cost_micros > 0`
          ) >= 1 &&
            count(
              `select count(*) from cost_ledger where trace_id = '${trace}' and port = 'search'`
            ) >= 1,
          "the model call and the search each have a cost row on the same trace"
        );
        t.check(
          count(
            `select count(*) from cost_ledger where trace_id = '${trace}' and subject_ref is null`
          ) === 0,
          "each on a person, by a hash"
        );
        // Since ID11 the first disclosure goes with their very first message, ahead of the yes, so
        // it is on that message's trace: once, for the same person, and before this turn.
        t.check(
          ledgerTypes(
            `type = 'disclosure.first_sent' and subject_ref in (select subject_ref from audit_events where trace_id = '${trace}' and subject_ref is not null) and at < (select min(at) from audit_events where trace_id = '${trace}')`
          ).length === 1,
          "the first disclosure is on the ledger, once, for the same person, ahead of this turn"
        );

        const timeline = operator("trace", trace);
        t.check(timeline.code === 0, "pnpm ctl trace exits 0");
        for (const piece of [
          `trace ${trace}`,
          "span     turn",
          "span     model.call",
          "span     tool.execute",
          "delivery say",
          "cost_micros=",
        ]) {
          t.check(timeline.out.includes(piece), `the timeline has "${piece}"`);
        }
        t.check(
          operator("trace", turnKey).out.includes(`trace ${trace}`),
          "a turn key finds the same trace"
        );
        t.check(
          operator("trace", provider).out.includes(`trace ${trace}`),
          "and so does a message id"
        );
        const provenance = operator("provenance", provider);
        t.check(
          provenance.code === 0 &&
            provenance.out.includes("tool web_search") &&
            provenance.out.includes("source web ref="),
          "pnpm ctl provenance goes from the message to its tool call and what it read"
        );
        t.check(
          wireSince(mark).some((record) =>
            record.watched.includes(planted.turn)
          ),
          "the model did get the words, so looking for them below means something"
        );
        for (const table of [
          "audit_events",
          "audit_event_details",
          "telemetry_spans",
          "telemetry_points",
          "cost_ledger",
          "delivered_messages",
          "message_sources",
        ]) {
          t.check(
            !sql(`select row_to_json(t)::text from ${table} t`).includes(
              planted.turn
            ),
            `and they are not in ${table}`
          );
        }

        // Past a plain reply: a tool nobody can take back, and a person's yes.
        proxy.forceDecision({ route: "tools" });
        const commitment = JSON.stringify({
          what: "A table for two on Friday",
          payee: "A made-up restaurant",
          amountMinor: 2500,
          currency: "USD",
          terms: "Refundable until Thursday",
        });
        proxy.scriptNextResponse((model) =>
          toolStreamEvents(model, "confirm_commitment", commitment).join("")
        );
        const intentsBefore = count(
          "select count(*) from audit_events where type = 'action.irreversible_intent'"
        );
        const heardBefore = heardIn(chat).length;
        try {
          await say(from, chat, "go ahead and book that table");
          await until(
            () =>
              heardIn(chat)
                .slice(heardBefore)
                .join(" ")
                .includes(controlPlane.copy.notice.commitment),
            "the question before the commitment"
          );
          t.check(
            count(
              "select count(*) from audit_events where type = 'action.irreversible_intent' and reason_code = 'confirm_commitment'"
            ) ===
              intentsBefore + 1,
            "an irreversible tool has its row before it runs, and it has not run"
          );
          t.check(
            count(
              "select count(*) from audit_events where type = 'purchase.intent_created'"
            ) === 0,
            "nothing is on the ledger as having happened yet"
          );
          await until(
            () =>
              count(
                "select count(*) from audit_events where type = 'approval.requested' and reason_code = 'confirm_commitment'"
              ) === 1,
            "asking to be on the ledger",
            15_000
          );
          t.check(
            sql(
              "select target_ref is not null from audit_events where type = 'approval.requested' and reason_code = 'confirm_commitment'"
            ) === "t",
            "and asking is on the ledger, bound to the action by a hash"
          );
          proxy.scriptNextResponse((model) =>
            textStreamEvents(model, "okay, that is booked.").join("")
          );
          const inThread = () =>
            count(
              `select count(*) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${chat}' and m.direction = 'in'`
            );
          const inBeforeYes = inThread();
          const wireBeforeYes = proxy.mark();
          await say(from, chat, "yes");
          await until(
            () =>
              count(
                "select count(*) from audit_events where type = 'action.irreversible_done' and reason_code = 'confirm_commitment'"
              ) === 1,
            "the action's ending"
          );
          await until(
            () =>
              count(
                "select count(*) from audit_events where type = 'approval.granted'"
              ) === 1,
            "the yes"
          );
          t.check(
            sql(
              "select count(distinct approval_id) from audit_events where type in ('approval.requested', 'approval.granted')"
            ) === "1",
            "the question and the yes are the same approval"
          );
          t.check(
            count(
              "select count(*) from audit_events where type = 'purchase.intent_created'"
            ) === 1,
            "and only now is the commitment on the ledger"
          );
          t.check(
            inThread() === inBeforeYes,
            "their yes answered the question, and is no new message"
          );
          t.check(
            !wireSince(wireBeforeYes).some((record) =>
              record.path.endsWith("/decisions")
            ),
            "and it started no turn: nothing was asked what it meant"
          );
          await until(
            () =>
              count(
                `select count(*) from telemetry_spans where name = 'approval.wait'`
              ) >= 1,
            "the wait's own span",
            30_000
          );
          t.check(
            count(
              `select count(*) from telemetry_spans where name = 'tool.execute' and attributes ->> 'tool_name' = 'confirm_commitment' and attributes ->> 'effect_class' = 'irreversible'`
            ) >= 1,
            "and the tool has its span, saying what kind of thing it was"
          );

          // And a plain no, in words, on the same path.
          await until(() => quiet(chat), "the booking's turn to end");
          proxy.scriptNextResponse((model) =>
            toolStreamEvents(
              model,
              "confirm_commitment",
              JSON.stringify({
                what: "A taxi on Saturday",
                payee: "A made-up taxi firm",
                amountMinor: 1500,
                currency: "USD",
                terms: "Refundable until Saturday",
              })
            ).join("")
          );
          const heardBeforeTaxi = heardIn(chat).length;
          await say(from, chat, "book the taxi as well");
          await until(
            () =>
              heardIn(chat)
                .slice(heardBeforeTaxi)
                .join(" ")
                .includes("A taxi on Saturday"),
            "the second question"
          );
          await until(
            () =>
              count(
                "select count(*) from audit_events where type = 'approval.requested' and reason_code = 'confirm_commitment'"
              ) === 2,
            "the second asking to be on the ledger",
            15_000
          );
          proxy.scriptNextResponse((model) =>
            textStreamEvents(model, "okay, leaving that one.").join("")
          );
          await say(from, chat, "no thanks");
          await until(
            () =>
              count(
                "select count(*) from audit_events where type = 'approval.denied'"
              ) === 1,
            "the no"
          );
          await until(
            () =>
              count(
                "select count(*) from audit_events where type = 'action.irreversible_stopped' and reason_code = 'confirm_commitment'"
              ) === 1,
            "the ending of what they said no to"
          );
          // Stopped, as it was, and the earlier yes still the one done (OQ6).
          t.check(
            sql(
              "select decision from audit_events where type = 'action.irreversible_stopped' and reason_code = 'confirm_commitment' order by at desc limit 1"
            ) === "rejected",
            "which ended rejected"
          );
          t.check(
            count(
              "select count(*) from audit_events where type = 'action.irreversible_done' and reason_code = 'confirm_commitment'"
            ) === 1,
            "and was never written done"
          );
          t.check(
            count(
              "select count(*) from audit_events where type = 'purchase.intent_created'"
            ) === 1,
            "and committed to nothing"
          );
        } finally {
          proxy.forceDecision(undefined);
        }
      }
    );

    // Tampering -----------------------------------------------------------------------

    await scenario(
      "integration: pnpm ctl audit verify catches real tampering",
      async (t) => {
        const signed = operator("audit", "checkpoint");
        t.check(
          signed.code === 0,
          `a checkpoint is signed: ${signed.err.slice(0, 200)}`
        );
        t.check(
          readdirSync(anchorDirectory, { recursive: true }).length >= 1,
          "with a copy outside the database"
        );
        const verify = () => operator("audit", "verify");
        const clean = verify();
        t.check(
          clean.code === 0,
          `it passes before anything: ${clean.err.slice(0, 300)}`
        );
        t.check(
          count("select count(*) from audit_events") > 10,
          "on a ledger with something on it"
        );

        const refuses = (statement: string) => {
          try {
            sql(statement);
            return "allowed";
          } catch (cause) {
            return cause instanceof Error ? cause.message : String(cause);
          }
        };
        t.check(
          refuses("update audit_events set reason_code = 'changed'").includes(
            "append-only"
          ),
          "the trigger refuses an update"
        );
        t.check(
          refuses("delete from audit_events").includes("append-only"),
          "and a delete"
        );
        t.check(
          refuses("truncate audit_events cascade").includes(
            "cannot be truncated"
          ),
          "and a truncate"
        );

        const behindTheTrigger = (statements: readonly string[]) =>
          sql(
            [
              "alter table audit_events disable trigger user",
              "alter table audit_chain_heads disable trigger user",
              ...statements,
              "alter table audit_chain_heads enable trigger user",
              "alter table audit_events enable trigger user",
            ].join(";")
          );

        // A person's chain with a pin on its head, the one that has been quiet longest: the person
        // who just finished can still have background work writing to theirs (the look back after a
        // turn, a late delivery), and a row written mid-test made a cut tail read as a row deleted.
        const chain = sql(
          `select e.chain_id from audit_events e join audit_chain_heads h on h.chain_id = e.chain_id join audit_checkpoint_heads p on p.chain_id = e.chain_id where e.subject_ref is not null group by e.chain_id, h.head_seq having count(*) >= 3 and max(p.head_seq) = h.head_seq order by max(e.at) limit 1`
        );
        t.check(
          chain !== "",
          "there is a pinned chain of a person's to tamper with"
        );
        // Its newest row and its head, which only this test moves, and only behind the trigger.
        const chainNow = () =>
          sql(
            `select coalesce(max(e.seq)::text, '') || ' ' || h.head_seq || ' ' || h.head_hash from audit_events e join audit_chain_heads h on h.chain_id = e.chain_id where e.chain_id = '${chain}' group by h.head_seq, h.head_hash`
          );
        const chainAtStart = chainNow();
        const stillQuiet = (step: string) => {
          t.check(
            chainNow() === chainAtStart,
            `nothing else wrote to the chain during the test, before ${step}`
          );
        };
        /**
         * One piece of tampering, checked, and always put back, so a check that fails cannot leave
         * the ledger broken for the whole run's own check after it.
         */
        const tampered = (piece: {
          readonly step: string;
          readonly tamper: readonly string[];
          readonly check: () => void;
          readonly putBack: readonly string[];
        }) => {
          stillQuiet(piece.step);
          behindTheTrigger(piece.tamper);
          try {
            piece.check();
          } finally {
            behindTheTrigger(piece.putBack);
          }
          t.check(verify().code === 0, `${piece.step} put back, it passes`);
        };
        const seqs = sql(
          `select min(seq) || ' ' || max(seq) from audit_events where chain_id = '${chain}'`
        ).split(" ");
        const [firstSeq = "0", lastSeq = "0"] = seqs;
        const middleSeq = String(Number(firstSeq) + 1);
        const rowAt = (seq: string) =>
          sql(
            `select row_to_json(e)::text from audit_events e where chain_id = '${chain}' and seq = ${seq}`
          );

        // An edit, and putting it back: then it passes, so that was the edit and nothing else.
        const edited = sql(
          `select reason_code from audit_events where chain_id = '${chain}' and seq = ${middleSeq}`
        );
        tampered({
          step: "an edit",
          tamper: [
            `update audit_events set reason_code = 'tampered' where chain_id = '${chain}' and seq = ${middleSeq}`,
          ],
          check: () => {
            const afterEdit = verify();
            t.check(
              verifyFound(afterEdit, "row_tampered"),
              `an edited row is found, and named: ${afterEdit.err.slice(0, 300)}`
            );
          },
          putBack: [
            edited === ""
              ? `update audit_events set reason_code = null where chain_id = '${chain}' and seq = ${middleSeq}`
              : `update audit_events set reason_code = '${edited}' where chain_id = '${chain}' and seq = ${middleSeq}`,
          ],
        });

        // A row taken out.
        const removedRow = rowAt(middleSeq);
        tampered({
          step: "a row taken out",
          tamper: [
            `delete from audit_events where chain_id = '${chain}' and seq = ${middleSeq}`,
          ],
          check: () => {
            const afterDelete = verify();
            t.check(
              verifyFound(afterDelete, "row_deleted"),
              `a row taken out is found, and named: ${afterDelete.err.slice(0, 300)}`
            );
          },
          putBack: [restoreRow(removedRow)],
        });

        // A chain rewritten from an edit onwards, with every hash agreeing with its neighbour.
        const asFields = z.looseObject({
          chain_id: z.string(),
          seq: z.number(),
          at: z.string(),
          type: z.string(),
          actor_kind: z.string(),
          actor_ref: z.string().nullable(),
          subject_ref: z.string().nullable(),
          target_kind: z.string().nullable(),
          target_ref: z.string().nullable(),
          market: z.string().nullable(),
          subnational: z.string().nullable(),
          channel: z.string().nullable(),
          adapter: z.string().nullable(),
          rule: z.string().nullable(),
          decision: z.string().nullable(),
          effect_class: z.string().nullable(),
          approval_id: z.string().nullable(),
          trace_id: z.string().nullable(),
          policy_version: z.string().nullable(),
          reason_code: z.string().nullable(),
          item_count: z.number().nullable(),
          detail_commit: z.string().nullable(),
          tier: z.string(),
          expires_at: z.string(),
          prev_hash: z.string(),
          row_hash: z.string(),
        });
        const lastRow = asFields.parse(JSON.parse(rowAt(lastSeq)));
        const fields: ChainedFields = {
          chainId: lastRow.chain_id,
          seq: lastRow.seq,
          at: new Date(lastRow.at).toISOString(),
          type: lastRow.type,
          actorKind: lastRow.actor_kind,
          actorRef: lastRow.actor_ref,
          subjectRef: lastRow.subject_ref,
          targetKind: lastRow.target_kind,
          targetRef: lastRow.target_ref,
          market: lastRow.market,
          subnational: lastRow.subnational,
          channel: lastRow.channel,
          adapter: lastRow.adapter,
          rule: lastRow.rule,
          decision: lastRow.decision,
          effectClass: lastRow.effect_class,
          approvalId: lastRow.approval_id,
          traceId: lastRow.trace_id,
          policyVersion: lastRow.policy_version,
          reasonCode: "rewritten",
          itemCount: lastRow.item_count,
          detailCommit: lastRow.detail_commit,
          tier: lastRow.tier,
          expiresAt: new Date(lastRow.expires_at).toISOString(),
        };
        const rewritten = rowHashOf(lastRow.prev_hash, fields, (text) =>
          createHash("sha256").update(text).digest("hex")
        );
        const headHash = sql(
          `select head_hash from audit_chain_heads where chain_id = '${chain}'`
        );
        tampered({
          step: "a chain recomputed",
          tamper: [
            `update audit_events set reason_code = 'rewritten', row_hash = '${rewritten}' where chain_id = '${chain}' and seq = ${lastSeq}`,
            `update audit_chain_heads set head_hash = '${rewritten}' where chain_id = '${chain}'`,
          ],
          check: () => {
            const afterRewrite = verify();
            t.check(
              verifyFound(afterRewrite, "chain_recomputed"),
              `a chain recomputed to agree with itself fails against what was signed: ${afterRewrite.err.slice(0, 300)}`
            );
          },
          putBack: [
            `update audit_events set reason_code = ${lastRow.reason_code === null ? "null" : `'${lastRow.reason_code}'`}, row_hash = '${lastRow.row_hash}' where chain_id = '${chain}' and seq = ${lastSeq}`,
            `update audit_chain_heads set head_hash = '${headHash}' where chain_id = '${chain}'`,
          ],
        });

        // The newest row taken off the end, with the head moved to match.
        const lastRowText = rowAt(lastSeq);
        const headSeq = sql(
          `select head_seq from audit_chain_heads where chain_id = '${chain}'`
        );
        tampered({
          step: "a tail cut off",
          tamper: [
            `delete from audit_events where chain_id = '${chain}' and seq = ${lastSeq}`,
            `update audit_chain_heads set head_seq = ${lastSeq} - 1, head_hash = '${lastRow.prev_hash}' where chain_id = '${chain}'`,
          ],
          check: () => {
            const afterTruncate = verify();
            t.check(
              verifyFound(afterTruncate, "chain_truncated"),
              `a tail cut off with the head moved to match is caught by the pin: ${afterTruncate.err.slice(0, 300)}`
            );
          },
          putBack: [
            restoreRow(lastRowText),
            `update audit_chain_heads set head_seq = ${headSeq}, head_hash = '${headHash}' where chain_id = '${chain}'`,
          ],
        });

        // The copy outside.
        const copy = join(
          anchorDirectory,
          readdirSync(anchorDirectory, {
            recursive: true,
            encoding: "utf8",
          }).find((name) => name.endsWith(".json")) ?? "none"
        );
        const original = readFileSync(copy, "utf8");
        // It is written read-only, so this is someone who went out of their way.
        chmodSync(copy, 0o600);
        writeFileSync(copy, original.replace(/[a-f0-9]{8}/u, "00000000"));
        try {
          const afterAnchor = verify();
          t.check(
            verifyFound(afterAnchor, "anchor_mismatch"),
            `a copy outside that no longer matches is found: ${afterAnchor.err.slice(0, 300)}`
          );
        } finally {
          // Put back whatever that found, so the whole run's own check reads the copy as it was.
          writeFileSync(copy, original);
          chmodSync(copy, 0o440);
        }
        t.check(verify().code === 0, "put back, it passes");

        t.check(
          count(
            "select count(*) from compliance_incidents where closed_at is null"
          ) >= 1,
          "and a failure opened an incident someone has to close"
        );
        const open = sql(
          "select id from compliance_incidents where closed_at is null"
        )
          .split("\n")
          .filter(Boolean);
        for (const id of open) {
          operatorOk("incident", "close", id, "--reason", "e2e, put back");
        }
      }
    );

    // The ladder ----------------------------------------------------------------------

    await scenario(
      "integration: a market walks the status ladder",
      async (t) => {
        const listed = operatorsNumbers.ladderListed;
        const invited = "+16045556013";
        let strangers = 0;
        const stranger = () => {
          strangers += 1;
          return `+160455570${String(strangers).padStart(2, "0")}`;
        };
        const report = () =>
          complianceSchema.parse(
            JSON.parse(operator("compliance", "--market", "ca", "--json").out)
          );
        /** What someone hears when they write, and whether a model did. */
        const tries = async (from: string) => {
          const chat = `chat-integration-ladder-${from}`;
          const word = `LADDER${from.slice(1)}${String(Date.now())}`;
          const before = heardIn(chat).length;
          const mark = proxy.mark();
          proxy.forceDecision({ route: "chat" });
          try {
            await say(from, chat, `please say hello in two words ${word}`);
            await until(
              () => heardIn(chat).length > before,
              `anything said to ${from}`
            );
            await sleep(1200);
            // Sealed at rest (DAR10): read as stored and opened, since SQL can match nothing there.
            const stored =
              rowsHolding(
                sql("select to_jsonb(body) from conversation_messages"),
                [word]
              ) > 0;
            if (stored) {
              await until(
                () => modelCallsSince(mark).length > 0 && quiet(chat),
                "the turn to end"
              );
              await sleep(300);
            }
            return {
              heard: heardIn(chat).slice(before).join(" "),
              served: stored && modelCallsSince(mark).length > 0,
            };
          } finally {
            proxy.forceDecision(undefined);
          }
        };
        const hearsDecline = async (from: string, what: string) => {
          const { heard, served } = await tries(from);
          t.check(!served, `no model heard ${from}: ${heard}`);
          t.check(heard.includes(what), `${from} hears "${what}": ${heard}`);
        };
        const isServed = async (from: string) => {
          // Let in by the market at this step, they say yes first; nobody declined is asked.
          await admit(from, `chat-integration-ladder-${from}`);
          const { heard, served } = await tries(from);
          t.check(served, `a real model served ${from}: ${heard}`);
        };
        const setStatus = async (status: string) => {
          operatorOk(
            "set",
            "markets.ca.status",
            status,
            "--reason",
            `e2e ladder: ${status}`
          );
          await sleep(settleMs);
        };
        const refused = (args: readonly string[], saying: string) => {
          const result = operator(...args);
          t.check(
            result.code === 1 && result.err.includes(saying),
            `pnpm ctl ${args.join(" ")} is refused, saying "${saying}": ${result.err.slice(0, 200)}`
          );
          return result.err;
        };
        // The waitlist line as the tree words it (UIC1, JF4): since v0.26.0 it no longer ends
        // "isn't available where you are yet.", which e2e-ladder already reads from the tree.
        const notYet = declineText(controlPlane, "waitlist", { market: "ca" });
        const inviteOnly = declineText(controlPlane, "beta");

        const start = report();
        t.check(start.status === "waitlist", "ca ships on waitlist");
        t.check(
          start.blocks.betaAndLive.length > 0,
          "and obligations block beta"
        );
        const waitlistDecline = await tries(stranger());
        t.check(!waitlistDecline.served, "on waitlist nobody is served");
        // This deployment has no address a phone can open, so the line names no page (LK1); the
        // link itself is checked behind a public address in `e2e-rights --only links`.
        t.check(
          waitlistDecline.heard.includes(notYet) &&
            !/https?:\/\//u.test(waitlistDecline.heard),
          `and they are told so, with no link a phone cannot open: ${waitlistDecline.heard}`
        );
        const linkedPage = await page("/waitlist");
        t.check(linkedPage.status === 200, "the page itself opens");
        refused(
          ["set", "markets.ca.status", "beta", "--reason", "too soon"],
          "cannot be beta"
        );
        refused(
          ["set", "markets.ca.status", "live", "--reason", "too soon"],
          "cannot be live"
        );
        t.check(
          operator("compliance", "--market", "ca", "--for", "beta").code === 1,
          "compliance --for beta exits 1"
        );

        await setStatus("internal");
        await isServed(listed);
        await hearsDecline(invited, notYet);
        await hearsDecline(stranger(), notYet);

        const blocking = report().blocks.betaAndLive;
        const last = blocking.at(-1) ?? "";
        const signBulk = (keys: readonly string[]) => {
          if (keys.length === 0) return;
          const { keyring } = readAuditKeyring(
            (name) => input.environment[name],
            true
          );
          if (!keyring) throw new Error("This run's ledger keys did not read.");
          const expiresOn = new Date(Date.now() + 90 * 86_400_000)
            .toISOString()
            .slice(0, 10);
          sql(
            `insert into compliance_signoffs (obligation, signed_by, evidence, expires_on, recorded_by, signature) values ${keys
              .map((key) => {
                const { signature } = signedSignoffRow(keyring, {
                  obligation: key,
                  signedBy: "e2e",
                  evidence: "https://example.com/e2e",
                  expiresOn,
                  recordedBy: "e2e",
                });
                return `('${key}', 'e2e', 'https://example.com/e2e', '${expiresOn}', 'e2e', '${signature}')`;
              })
              .join(",")}`
          );
        };
        signBulk(blocking.slice(0, -1));
        t.check(
          refused(
            ["set", "markets.ca.status", "beta", "--reason", "nearly"],
            "cannot be beta"
          ).includes(last),
          `with all but one signed it names the one left: ${last}`
        );
        const expires = new Date(Date.now() + 80 * 24 * 60 * 60 * 1000)
          .toISOString()
          .slice(0, 10);
        operatorOk(
          "signoff",
          "--obligation",
          last,
          "--by",
          "Outside counsel",
          "--evidence",
          "https://example.com/memo",
          "--expires",
          expires,
          "--reason",
          "Memo received"
        );
        t.check(
          count(
            `select count(*) from control_plane_override_audit where action = 'signoff' and path = 'signoffs.${last}'`
          ) === 1,
          "the last one, signed with pnpm ctl signoff, has an audit row"
        );
        t.check(
          count(
            "select count(*) from audit_events where type = 'signoff.recorded'"
          ) >= 1,
          "and a row on the ledger"
        );
        const hash = operatorOk("subject-hash", "imessage", invited).trim();
        operatorOk(
          "set",
          "markets.ca.beta.allowlist",
          JSON.stringify([hash]),
          "--reason",
          "One invite"
        );
        await setStatus("beta");
        await isServed(invited);
        await hearsDecline(listed, inviteOnly);
        await hearsDecline(stranger(), inviteOnly);

        const forLive = report();
        t.check(forLive.allows.beta, "beta is allowed now");
        signBulk(forLive.blocks.live);
        await setStatus("live");
        await isServed(stranger());
        const quebec = await tries("+15145556014");
        t.check(!quebec.served, "while Québec stays shut on the same day");
        t.check(quebec.heard.includes(notYet), `and says so: ${quebec.heard}`);

        operatorOk(
          "signoff",
          "--obligation",
          last,
          "--revoke",
          "--reason",
          "The memo was withdrawn"
        );
        await sleep(settleMs);
        t.check(
          report().standing === "waitlist",
          "a withdrawn sign-off holds it down with no restart"
        );
        const doctor = operator("doctor");
        t.check(
          doctor.code === 1 && /\bca\b/u.test(`${doctor.out}${doctor.err}`),
          "and the doctor exits 1, naming a market above what it is allowed"
        );
        await hearsDecline(stranger(), notYet);

        operatorOk(
          "signoff",
          "--obligation",
          last,
          "--by",
          "Outside counsel",
          "--evidence",
          "https://example.com/memo2",
          "--expires",
          expires,
          "--reason",
          "A new memo"
        );
        await sleep(settleMs);
        t.check(
          report().standing === "live",
          "signed again, it stands at live"
        );

        sql(
          `insert into control_plane_overrides (path, value, updated_by, reason) values ('markets.ca.reviewBy', '"2020-01-01"', 'e2e', 'a date that has passed')`
        );
        await sleep(settleMs);
        await hearsDecline(stranger(), notYet);
        sql(
          "delete from control_plane_overrides where path = 'markets.ca.reviewBy'"
        );

        operatorOk(
          "unset",
          "markets.ca.beta.allowlist",
          "--reason",
          "e2e restore"
        );
        operatorOk("unset", "markets.ca.status", "--reason", "e2e restore");
        sql("delete from compliance_signoffs");
        await sleep(settleMs);
        t.check(
          report().status === "waitlist",
          "and everything is as it was for what comes next"
        );
      }
    );

    // A decline -----------------------------------------------------------------------

    await scenario("integration: a decline stores nothing extra", async (t) => {
      const places = [
        {
          from: "+51912345678",
          // Peru stands at waitlist: its line as the tree words it (UIC1, JF4).
          line: declineText(controlPlane, "waitlist", { market: "pe" }),
          country: "PE",
          market: "pe",
        },
        {
          from: "+447400123456",
          line: "I won't message you again.",
          country: "GB",
          market: "uk",
        },
        {
          from: "+79161234567",
          line: "Sorry, this service isn't available here.",
          country: "none",
          // Someone from a denied place leaves nothing about where they are.
          market: "door",
        },
      ];
      /**
       * Someone else's work can still be landing: the look back after an earlier scenario's turn
       * writes its cost a few seconds later, and in wave 5's integration two such rows fell inside
       * one decline's count. So each count starts from a ledger that has been still for 5 s.
       */
      const ledgerStill = async () => {
        let last = count("select count(*) from cost_ledger");
        let stillSince = Date.now();
        const giveUpAt = Date.now() + 30_000;
        while (Date.now() - stillSince < 5000 && Date.now() < giveUpAt) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- A poll looks, then waits.
          await sleep(500);
          const now = count("select count(*) from cost_ledger");
          if (now !== last) {
            last = now;
            stillSince = Date.now();
          }
        }
      };
      /**
       * The deployment's own timers run at the turn of each minute, whatever else is going on: the
       * status checks, rollups and alerts every minute, and each timer's first run on a new
       * database. A decline whose few seconds took in a turn counted their rows as its own: on
       * 2026-11-12, `status_checks`, `span_rollups_minute` and five more in one run, and
       * `schedule_runs` and `compute_reaper_leases` in the next. So each count also starts between
       * 5 and 40 seconds past a minute, once every table it counts has been still for 3 s.
       */
      const clearOfTheMinute = async () => {
        let last = rowCounts(sql, movesOnItsOwn);
        let stillSince = Date.now();
        const giveUpAt = Date.now() + 150_000;
        while (Date.now() < giveUpAt) {
          const second = new Date().getSeconds();
          if (second >= 5 && second <= 40 && Date.now() - stillSince >= 3000) {
            return;
          }
          // oxlint-disable-next-line eslint/no-await-in-loop -- A poll looks, then waits.
          await sleep(1000);
          const now = rowCounts(sql, movesOnItsOwn);
          if (changedTables(last, now).length > 0) {
            last = now;
            stillSince = Date.now();
          }
        }
      };
      /* oxlint-disable eslint/no-await-in-loop -- One person after another: each one's trace is read in turn. */
      for (const { from, line, country, market } of places) {
        const chat = `chat-integration-decline-${from}`;
        await ledgerStill();
        await clearOfTheMinute();
        const mark = proxy.mark();
        const before = rowCounts(sql, movesOnItsOwn);
        const since = sql("select now()::text");
        const word = `${planted.decline}${from.slice(1)}`;
        await say(from, chat, `hello, my name is Klaus ${word}`);
        await until(() => heardIn(chat).length > 0, `the decline to ${from}`);
        t.check(
          heardIn(chat).join(" ").includes(line),
          `${from} hears one line: ${heardIn(chat).join(" ")}`
        );
        await sleep(1000);
        const toldOnce = linq.delivered.filter(
          (message) => message.chatId === chat
        ).length;
        await say(from, chat, `hello? are you there ${word}`);
        await sleep(1500);
        t.check(
          linq.delivered.filter((message) => message.chatId === chat).length ===
            toldOnce,
          `and is told once, not on every message: ${String(toldOnce)}`
        );
        t.check(wireSince(mark).length === 0, "nothing reached a model");
        const changed = changedTables(before, rowCounts(sql, movesOnItsOwn));
        t.check(
          changed.length === 2 &&
            changed.every(
              ({ table, by }) =>
                by === 1 &&
                (table === "public.channel_declines" ||
                  table === "public.delivered_messages")
            ),
          `all that is kept outside the chain is one decline row, and that one line was said: ${JSON.stringify(changed)}`
        );
        const said = sql(
          "select kind || '|' || coalesce(market, 'none') || '|' || coalesce(turn_key, 'no turn') || '|' || length(content_commit) from delivered_messages order by at desc limit 1"
        );
        t.check(
          said === `decline|${market}|no turn|32`,
          `and the second says a decline went out there, a commitment to its words, and no more: ${said}`
        );
        const stored = sql(
          "select coalesce(country, 'none') from channel_declines order by declined_at desc limit 1"
        );
        t.check(
          stored === country,
          `with ${country} on it, and it has: ${stored}`
        );
        const hits = tablesHolding(sql, [word, from, from.slice(1)]);
        t.check(
          hits.length === 0,
          `what they said and their number are in no table in any schema: ${hits.join(", ")}`
        );
        const wrote = sql(
          `select distinct type from audit_events where at >= '${since}' and type not like 'audit.%' order by 1`
        )
          .split("\n")
          .filter(Boolean);
        t.check(
          wrote.includes("gate.decline_sent") &&
            wrote.every((type) => declineLeaves.has(type)),
          `the ledger took only that it said no, and that a line went out: ${wrote.join(", ")}`
        );
        t.check(
          count(
            `select count(*) from audit_events where at >= '${since}' and subject_ref is not null`
          ) === 0,
          "and not who it was said to"
        );
        if (country === "none") {
          t.check(
            count(
              `select count(*) from audit_events where at >= '${since}' and market = 'ru'`
            ) === 0,
            "and nothing about where someone from a denied place is"
          );
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
      const admitted = `${planted.decline}ADMITTED`;
      await admit(
        operatorsNumbers.plainControl,
        "chat-integration-decline-control"
      );
      proxy.forceDecision({ route: "chat" });
      try {
        await exchange(
          operatorsNumbers.plainControl,
          "chat-integration-decline-control",
          `please say hello in two words ${admitted}`
        );
      } finally {
        proxy.forceDecision(undefined);
      }
      t.check(
        tablesHolding(sql, [admitted]).includes("public.conversation_messages"),
        "the same scan does find what someone let in said, so it can see"
      );
    });

    // Deleting ------------------------------------------------------------------------

    await scenario(
      "integration: delete everything, with a table scan",
      async (t) => {
        const chat = "chat-integration-erase";
        const from = operatorsNumbers.erase;
        const staying = "chat-integration-erase-control";
        await admit(from, chat);
        await admit(operatorsNumbers.eraseControl, staying);
        proxy.forceDecision({ route: "tools" });
        try {
          await exchange(
            from,
            chat,
            `Please remember that my code name is ${planted.erase}, and say ok in one word.`
          );
          await exchange(
            operatorsNumbers.eraseControl,
            staying,
            `Please remember that my code name is ${planted.stays}, and say ok in one word.`
          );
        } finally {
          proxy.forceDecision(undefined);
        }
        await sleep(1500);
        const holding = tablesHolding(sql, [planted.erase]);
        t.check(
          holding.includes("public.conversation_messages"),
          `the scan sees them in the transcript: ${holding.join(", ")}`
        );
        t.check(
          holding.some((table) => table.startsWith("workflow.")),
          `and in the framework's own encoded rows: ${holding.join(", ")}`
        );
        t.note(`before: ${holding.join(", ")}`);
        const subject = operatorOk("subject-hash", "imessage", from).trim();

        const mark = proxy.mark();
        const before = answersIn(chat).length;
        await say(from, chat, "delete everything");
        await until(
          () =>
            answersIn(chat)
              .slice(before)
              .join(" ")
              .includes("Delete everything I hold about you?"),
          "the question"
        );
        t.check(
          tablesHolding(sql, [planted.erase]).includes(
            "public.conversation_messages"
          ),
          "asking deletes nothing"
        );
        await sleep(800);
        await say(from, chat, "yes delete");
        const receipts = () => count("select count(*) from erasure_receipts");
        await until(() => receipts() >= 1, "the signed receipt", 120_000);
        await until(
          () =>
            answersIn(chat).slice(before).join(" ").includes("I've deleted"),
          "the receipt to reach them",
          60_000
        );
        await sleep(1500);
        const told = answersIn(chat).slice(before).join(" ");
        t.check(
          told.includes("A receipt follows here."),
          "they are told it has started"
        );
        t.check(
          /Still held:|Nothing else of yours is held here/u.test(told),
          `the receipt says what stays: ${told.slice(0, 400)}`
        );
        t.check(
          !/anonym/iu.test(told),
          "and never calls what is left anonymous"
        );
        t.check(
          modelCallsSince(mark).length === 0,
          "no model had any part in it"
        );

        const left = tablesHolding(sql, [planted.erase]);
        t.check(
          left.length === 0,
          `their words are in no table in any schema: ${left.join(", ")}`
        );
        t.check(
          tablesHolding(sql, [planted.stays]).includes(
            "public.conversation_messages"
          ),
          "and the other person's are still there, so it took only theirs"
        );
        t.check(
          count(
            `select count(*) from channel_identities where channel = 'imessage' and external_id = '${from}'`
          ) === 0,
          "their identity has gone"
        );
        for (const type of ["erasure.started", "rights.request_closed"]) {
          // The request closes once the receipt has gone, and the ledger writes behind that.
          // oxlint-disable-next-line eslint/no-await-in-loop -- One row after the other.
          await until(
            () =>
              count(
                `select count(*) from audit_events where type = '${type}'`
              ) >= 1,
            `${type} on the ledger`,
            15_000
          ).catch(() => undefined);
          t.check(
            count(`select count(*) from audit_events where type = '${type}'`) >=
              1,
            `${type} is on the ledger`
          );
        }
        t.check(
          count(
            `select count(*) from audit_subjects where subject_hash = '${subject}'`
          ) <= 1,
          "and the ledger holds at most the key the receipt names"
        );
        const receiptId = sql(
          "select id from erasure_receipts order by keep_until desc limit 1"
        );
        const checked = operatorOk("rights", "receipt", receiptId, "--json");
        t.check(
          checked.includes('"valid":true') || checked.includes('"valid": true'),
          `pnpm ctl rights receipt finds the signature good: ${checked.slice(0, 200)}`
        );
        const fetched = await send(`${origin}/rights/receipt/${receiptId}`);
        t.check(fetched.status === 200, "the receipt can be fetched");
        t.check(
          !(await fetched.text()).includes(planted.erase),
          "and holds none of what they said"
        );
        const again = heardIn(chat).length;
        await say(from, chat, "hi again");
        await until(() => heardIn(chat).length > again, "the first step again");
        await until(() => quiet(chat), "that turn to end");
        t.check(
          heardIn(chat).slice(again).join(" ").includes("an AI agent"),
          "writing again is someone new, who is told what this is"
        );
      }
    );

    await scenario("integration: export", async (t) => {
      const chat = "chat-integration-export";
      const from = operatorsNumbers.exporting;
      await admit(from, chat);
      proxy.forceDecision({ route: "chat" });
      try {
        await exchange(
          from,
          chat,
          `please say hello in two words ${planted.exporting}`
        );
      } finally {
        proxy.forceDecision(undefined);
      }
      const mark = proxy.mark();
      const before = heardIn(chat).length;
      await say(from, chat, "export my data");
      // This deployment has no address a phone can open, so the export is the file itself, in
      // the chat (LK4). Its link, the preview and the one-time button are checked behind a
      // public address in `e2e-rights --only links`.
      const fileSent = () => {
        const part = linq.delivered
          .filter((message) => message.chatId === chat)
          .flatMap((message) => message.parts)
          .find(
            (each) => each.type === "media" && each.attachment_id !== undefined
          );
        return part?.attachment_id === undefined
          ? undefined
          : linq.uploads.get(part.attachment_id);
      };
      await until(() => fileSent()?.bytes !== undefined, "the file");
      const upload = fileSent();
      t.check(
        upload?.contentType.startsWith("application/json") === true,
        `it is their data as a file: ${upload?.contentType ?? "none"}`
      );
      const file = z
        .looseObject({
          messages: z.array(z.looseObject({ body: z.string() })),
          consent: z.array(z.looseObject({ scope: z.string() })),
        })
        .parse(JSON.parse(upload?.bytes?.toString("utf8") ?? "{}"));
      t.check(
        file.messages.some(({ body }) => body.includes(planted.exporting)),
        "the file holds what they said"
      );
      t.check(
        !heardIn(chat)
          .slice(before)
          .some((line) => /https?:\/\/\S*\/rights\/export\//u.test(line)),
        "and no link a phone cannot open went with it"
      );
      await until(
        () =>
          count(
            "select count(*) from audit_events where type = 'export.delivered'"
          ) >= 1,
        "the ledger row",
        15_000
      );
      // Their words, planted in the chat before, are in any call that reads this conversation. A
      // call still ending from the scenario before, for someone else, lands here by timing alone.
      t.check(
        modelCallsSince(mark).filter(({ watched }) =>
          watched.includes(planted.exporting)
        ).length === 0,
        "and no model saw any of it"
      );
    });

    await scenario("integration: a spend ceiling reached", async (t) => {
      const chat = "chat-integration-spend";
      const from = operatorsNumbers.spending;
      const subject = operatorOk("subject-hash", "imessage", from).trim();
      await admit(from, chat);
      proxy.forceDecision({ route: "chat" });
      const spendPath = "markets.in.spend.ceilingMicros";
      try {
        const served = await exchange(
          from,
          chat,
          "please say hello in two words"
        );
        t.check(served.length > 0, "under its ceiling, a real model answers");
        await until(
          () =>
            count(
              `select count(*) from cost_ledger where subject_ref = '${subject}' and market = 'in' and cost_micros > 0`
            ) >= 1,
          "a priced cost row",
          20_000
        );
        const spent = count(
          `select coalesce(sum(known_micros), 0) from cost_spend_windows where subject_ref = '${subject}'`
        );
        t.check(
          spent > 0,
          `and what it cost is counted: ${String(spent)} micros`
        );
        operatorOk("set", spendPath, "1", "--reason", "e2e ceiling");
        const raised = operator(
          "set",
          spendPath,
          "999999999",
          "--reason",
          "e2e raising it"
        );
        t.check(raised.code !== 0, "a stored row cannot raise a ceiling");
        await sleep(settleMs);

        const mark = proxy.mark();
        const heardBefore = heardIn(chat).length;
        await say(from, chat, "please say hello once more");
        await until(
          () => heardIn(chat).length > heardBefore,
          "the honest line"
        );
        const line = heardIn(chat).slice(heardBefore).join(" ");
        // Theirs is a founder's number at `internal`, where the cap is a testing setting and
        // says so (decision TC1, `copy.failure.spend_ceiling_testing`).
        t.check(
          line.includes("Testing spend cap reached") &&
            !line.includes("{{reset}}"),
          `at the ceiling they get one honest line: ${line}`
        );
        await sleep(2500);
        t.check(modelCallsSince(mark).length === 0, "and no model ran for it");
        const quietAt = heardIn(chat).length;
        await say(from, chat, "are you still there?");
        await sleep(5000);
        t.check(
          heardIn(chat).length === quietAt,
          `and the next message hears nothing more: ${heardIn(chat).slice(quietAt).join(" ")}`
        );
        t.check(modelCallsSince(mark).length === 0, "and costs nothing");
        await until(
          () =>
            count(
              "select count(*) from telemetry_points where name = 'cost.ceiling_hits'"
            ) >= 1,
          "the counter",
          20_000
        );
        t.check(
          count(
            "select count(*) from audit_events where type = 'policy.denied' and reason_code = 'spend.ceiling'"
          ) >= 1,
          "and the ledger says why"
        );
        const costs = operator("cost", "--market", "in", "--by", "market");
        t.check(
          costs.code === 0 && /\$0\.\d{4}/u.test(costs.out),
          `pnpm ctl cost reports it: ${costs.out.trim()}`
        );
      } finally {
        operator("unset", spendPath, "--reason", "e2e restore");
        proxy.forceDecision(undefined);
      }
    });

    await scenario("integration: a reminder delivered", async (t) => {
      const chat = "chat-integration-reminder";
      const from = operatorsNumbers.reminder;
      await admit(from, chat);
      const dueAt = new Date(Date.now() + 2 * 60 * 1000);
      const mark = proxy.mark();
      proxy.forceDecision({ route: "tools" });
      let answered: readonly string[] = [];
      try {
        answered = await exchange(
          from,
          chat,
          // A stretch of theirs, so the time is theirs at any hour (EVA1): an instant written in
          // UTC is no clock time our reader takes as theirs, and in a US night it went to 8 am.
          `Use your schedules tool to set me a one-time reminder in 2 minutes that says "check the oven". Keep your reply to one short sentence.`
        );
      } finally {
        proxy.forceDecision(undefined);
      }
      t.check(
        answered.length > 0,
        `a real model answered: ${answered.join(" ")}`
      );
      t.check(
        modelCallsSince(mark).some((call) =>
          call.toolNames?.includes("schedules-create")
        ),
        "with the schedules tool on offer"
      );
      const jobs = () =>
        count(
          "select count(*) from scheduled_agent_jobs where lower(prompt) like '%oven%' or lower(say) like '%oven%'"
        );
      await until(() => jobs() >= 1, "the schedule", 30_000);
      t.check(jobs() === 1, "and a real model really set one");
      t.check(
        count(
          "select count(*) from audit_events where type = 'consent.recorded' and reason_code = 'proactive_requested'"
        ) >= 1,
        "their own instruction is the consent for it, on the ledger"
      );
      const heardBefore = answersIn(chat).length;
      const beforeDue = Date.now();
      t.check(beforeDue < dueAt.getTime(), "and it is not due yet");
      await until(
        () =>
          answersIn(chat)
            .slice(heardBefore)
            .some((line) => /oven/iu.test(line)),
        "the reminder",
        Math.max(0, dueAt.getTime() - Date.now()) + 150_000
      );
      const lateBy = Date.now() - dueAt.getTime();
      t.check(lateBy >= 0, "it did not go early");
      t.check(
        lateBy < 120_000,
        `it arrived within the stated tolerance: ${String(lateBy)} ms after its time`
      );
      t.note(`delivered ${String(lateBy)} ms after the time asked for`);
      await until(
        () =>
          count(
            "select count(*) from audit_events where type = 'send.proactive'"
          ) >= 1,
        "the row that says it went",
        20_000
      );
      t.check(
        count(
          "select count(*) from audit_events where type = 'send.proactive'"
        ) >= 1,
        "and what we started is on the ledger"
      );
    });

    // The web app ---------------------------------------------------------------------

    await scenario("integration: /ops refuses without a token", async (t) => {
      const shut = await page("/ops");
      t.check(
        shut.status === 307 &&
          (shut.headers.get("location") ?? "").endsWith("/ops/login"),
        `with no cookie it goes to the sign-in: ${String(shut.status)}`
      );
      const deep = await page("/ops/audit");
      t.check(
        deep.status === 307,
        `and so does a page under it: ${String(deep.status)}`
      );
      const forged = await page(
        "/ops",
        "ops_session=v1.9999999999999.00000000000000000000000000000000.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
      );
      t.check(forged.status === 307, "a made-up cookie gets no further");
      const noBearer = await send(`${origin}/record/adapters`);
      await noBearer.body?.cancel();
      t.check(noBearer.status === 401, "the adapters record asks for it too");
      const failedBefore = count(
        "select count(*) from audit_events where type = 'operator.signin_failed'"
      );
      const wrong = await postForm(
        "/ops/session",
        { token: "not the token" },
        "203.0.113.11"
      );
      t.check(
        wrong.status === 303 &&
          wrong.headers.get("location") === "/ops/login?error=denied",
        `a wrong token is refused: ${String(wrong.status)}`
      );
      t.check(
        count(
          "select count(*) from audit_events where type = 'operator.signin_failed'"
        ) ===
          failedBefore + 1,
        "and goes on the ledger"
      );

      const signedIn = await postForm(
        "/ops/session",
        { token: opsToken },
        "203.0.113.12"
      );
      t.check(
        signedIn.status === 303 && signedIn.headers.get("location") === "/ops",
        "the right token signs in, so the refusals above were about the token"
      );
      const cookie =
        signedIn.headers.getSetCookie().join("; ").split(";")[0] ?? "";
      t.check(cookie.startsWith("ops_session="), "with its own cookie");
      const views = count(
        "select count(*) from audit_events where type in ('operator.audit_read', 'operator.trace_read')"
      );
      const markets = await page("/ops/markets", cookie);
      t.check(
        markets.status === 200 && readable(markets.text).includes("Markets"),
        `the console opens: ${String(markets.status)}`
      );
      for (const word of Object.values(planted)) {
        t.check(!markets.text.includes(word), "and shows nothing anyone said");
      }
      const auditPage = await page("/ops/audit", cookie);
      t.check(auditPage.status === 200, "the audit search opens too");
      t.check(
        count(
          "select count(*) from audit_events where type in ('operator.audit_read', 'operator.trace_read')"
        ) >=
          views + 2,
        "and each view is on the ledger"
      );

      /* oxlint-disable eslint/no-await-in-loop -- One server at a time, on one port. */
      for (const value of [undefined, "too-short"]) {
        const off = startProcess(
          nextBin,
          ["start", "-p", String(offWebPort), "-H", "127.0.0.1"],
          webTree,
          { ...webEnv, PORT: String(offWebPort), OPS_ACCESS_TOKEN: value }
        );
        try {
          await until(
            () => answers(`${offWebOrigin}/waitlist`),
            "the web app with no token",
            90_000
          );
          for (const path of ["/ops", "/ops/login", "/ops/markets"]) {
            const answer = await page(path, cookie, offWebOrigin);
            t.check(
              answer.status === 404,
              `with the token ${value ?? "unset"}, ${path} does not exist: ${String(answer.status)}`
            );
          }
          const tried = await postForm(
            "/ops/session",
            { token: opsToken },
            "203.0.113.13",
            offWebOrigin
          );
          t.check(
            tried.status === 404,
            `and signing in with it does not exist: ${String(tried.status)}`
          );
        } finally {
          await stopProcess(off.child);
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
    });

    await scenario("integration: /trust changes with config", async (t) => {
      const words = async () => readable((await page("/trust")).text);
      const trust = await page("/trust");
      t.check(trust.status === 200, "/trust opens with no account");
      let shown = readable(trust.text);
      for (const word of ["OpenAI", "Telegram", "Linq"]) {
        t.check(shown.includes(word), `it names ${word}`);
      }
      t.check(
        shown.includes("How it says it is an AI"),
        "and says how it says it is an AI"
      );
      t.check(!shown.includes("47 days"), "and no period of 47 days");

      operatorOk(
        "set",
        "adapters.telegram.enabled",
        "false",
        "--reason",
        "e2e kill"
      );
      await sleep(settleMs);
      shown = await words();
      t.check(
        !shown.includes("Telegram"),
        "a killed vendor comes off the page"
      );
      t.check(shown.includes("OpenAI"), "and one nobody killed stays on it");
      operatorOk(
        "unset",
        "adapters.telegram.enabled",
        "--reason",
        "e2e restore"
      );
      await sleep(settleMs);
      t.check(
        (await words()).includes("Telegram"),
        "and it comes back, with no deploy"
      );

      operatorOk(
        "set",
        "markets.us.retention.messagesDays",
        "47",
        "--reason",
        "e2e"
      );
      const reworded = operator(
        "set",
        "copy.notice.reminder",
        "Still an AI, on this run.",
        "--reason",
        "e2e"
      );
      await sleep(settleMs);
      shown = await words();
      t.check(shown.includes("47 days"), "a shorter period reaches the page");
      t.check(
        reworded.code !== 0 && !shown.includes("Still an AI, on this run."),
        "and a row cannot reword a notice about being an AI"
      );
      const refused = operator(
        "set",
        "markets.us.retention.messagesDays",
        "4000",
        "--reason",
        "e2e"
      );
      t.check(
        refused.code !== 0,
        "a row can shorten a period, and not lengthen it"
      );
      operatorOk(
        "unset",
        "markets.us.retention.messagesDays",
        "--reason",
        "e2e restore"
      );
      await sleep(settleMs);
      shown = await words();
      t.check(!shown.includes("47 days"), "and the period goes back");
    });

    // After all of it -----------------------------------------------------------------

    await scenario(
      "integration: the ledger of the whole run verifies, and no word of it is in a log",
      async (t) => {
        operatorOk("audit", "checkpoint");
        const verified = operator("audit", "verify");
        t.check(
          verified.code === 0,
          `pnpm ctl audit verify passes: ${verified.err.slice(0, 400)}`
        );
        const log = server.log.join("");
        t.check(log.length > 0, "the server said something");
        const said = integrationPlanted.filter((word) => log.includes(word));
        t.check(
          said.length === 0,
          `and none of what anyone said: ${said.join(", ")}`
        );
        await until(
          () => count("select count(*) from telemetry_spans") > 0,
          "the run's spans"
        );
        for (const [record, query] of [
          [
            "a span",
            "select count(*) from telemetry_spans where attributes ->> 'market' = 'ru'",
          ],
          [
            "a count",
            "select count(*) from telemetry_points where labels ->> 'market' = 'ru'",
          ],
          [
            "a decision",
            "select count(*) from control_plane_decisions where market = 'ru'",
          ],
          [
            "the ledger",
            "select count(*) from audit_events where market = 'ru'",
          ],
          [
            "a delivery",
            "select count(*) from delivered_messages where market = 'ru'",
          ],
        ] as const) {
          t.check(
            count(query) === 0,
            `someone from a denied place is on no record by where they are: ${record}`
          );
        }
        const tried = sql(
          "select name || ' ' || coalesce(labels->>'type', '-') || ' ' || sum(value) from telemetry_points where name in ('telemetry.unknown_attribute', 'telemetry.content_canary') group by name, labels->>'type'"
        );
        t.check(
          tried === "",
          `and nothing tried to put words in a trace: ${tried}`
        );
      }
    );
  } finally {
    await Promise.all(processes.map(({ child }) => stopProcess(child)));
    agentFront?.closeAllConnections();
    agentFront?.close();
    await input.stopServer(server.child);
  }
}
