/**
 * `pnpm test:e2e-ladder`: one market walked up and down the status ladder on the real stack,
 * printing what each kind of person gets at each step. A real built server from a copy of this
 * tree, the real web app for the page a decline links, real Postgres and the real operator CLI
 * as a process of its own on that database, with Linq, Telegram and the model answered by real
 * HTTP fakes over the server's own way out. The model is a fake because whether it heard
 * someone is the point here, and a fake can be asked.
 *
 *   pnpm test:e2e-ladder               everything
 *   pnpm test:e2e-ladder --tree <dir>  on a tree already built there, which it leaves in place
 *   pnpm test:e2e-ladder --port-base <n>  the server on n, the front on n + 1, the web app on
 *                                      n + 2 and Postgres on n + 3, beside another run
 *
 * Its copy of the tree has one date changed: one US obligation starts 10 days from now, because
 * the clock cannot be moved here and most days nothing is that close. It needs Homebrew
 * Postgres, uses a throwaway cluster of its own, reads no real key but the guard's and sends
 * nothing anywhere but the guard's question (LHG2).
 * What a step shows is a reading for counsel to check, not legal advice.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import {
  cpSync,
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
import controlPlane from "../config/control-plane.ts";
import { declineText } from "../core/turn/entry.ts";
import { liveNoticeDays } from "../core/compliance/ladder.ts";
import { phoneReachableOrigin } from "../core/net/origin.ts";
import {
  fakeWebhookSecret,
  messageReceived,
  signedWebhook,
  startFakeLinq,
  admitOnImessage,
} from "../tests/helpers/fake-linq.ts";
import type { FakeLinq } from "../tests/helpers/fake-linq.ts";
import { textStreamEvents } from "../tests/helpers/fake-openai.ts";
import { startFakeTelegram } from "../tests/helpers/fake-telegram.ts";
import type { FakeTelegram } from "../tests/helpers/fake-telegram.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import { send } from "./simulator/send.ts";
import { buildHeap, scratchNextConfig } from "./lib/scratch-tree.ts";
import { readAuditKeyring } from "../db/services/audit/keys.ts";
import { signedSignoffRow } from "../db/services/compliance.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
// `--port-base <n>`: the server on n, the front on n + 1, the web app on n + 2 and Postgres on
// n + 3, so a gate can run it beside another lane, as `e2e-reactions` takes it (P16).
const portBaseAt = process.argv.indexOf("--port-base");
const portBase =
  portBaseAt === -1 ? undefined : Number(process.argv[portBaseAt + 1]);
if (
  portBase !== undefined &&
  (!Number.isInteger(portBase) || portBase < 1024 || portBase > 65_532)
) {
  throw new Error("--port-base takes a port number.");
}
const pgPort = portBase === undefined ? 54_371 : portBase + 3;
const serverPort = portBase ?? 4371;
const frontPort = portBase === undefined ? 4372 : portBase + 1;
const webPort = portBase === undefined ? 4373 : portBase + 2;
const database = "agent_e2e_ladder";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const webUrl = `http://127.0.0.1:${String(webPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;

const linqKey = "e2e-ladder-linq-key-not-real";
const telegramToken = "434343:e2e-ladder-token-not-real";
const sweepSecret = "e2e-ladder-sweep-secret";
/**
 * Past when a quiet server stops answering from what it last read, which is a 5 second window
 * and then 5 more. Under that, one answer can still come from the old plane while it reads.
 */
const refreshMs = 11_000;
const modelLine = "this is the model talking.";

const operator = "+12025550101";
const invited = "+12025550102";
const stranger = "+12025550103";
/** Testers let in by a beta invite, and the ones a spent or revoked code turns away. */
const newcomer = "+12025550105";
const borrower = "+12025550106";
const lateComer = "+12025550107";
/** A New York number, on `us-ny` and not on `us`. */
const newYorker = "+12125550104";
/** Russia, reaching a +1 line over iMessage. */
const denied = "+79161234567";
/** The UK, which is held. */
const held = "+447400123456";
/** Peru, whose law nobody has reviewed. */
const unreviewed = "+51912345678";

/** The obligation this run brings to within 30 days, in its own copy of the tree. */
const dueSoonFile = "config/regimes/us-co-hb1263.json";
const dueSoonId = "disclosure-daily-3-hours";
const dueSoonKey = `us-co-hb1263/${dueSoonId}`;

const caller = processEnvironment();
const argv = process.argv.slice(2);
const treeAt = argv.indexOf("--tree");
const builtTree = treeAt === -1 ? undefined : argv[treeAt + 1];

function runChecked(
  command: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv,
  cwd: string
) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 1024 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed:\n${`${result.stdout}\n${result.stderr}`.slice(0, 2000)}`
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
  timeoutMs = 45_000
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

// The far side of the server's way out -----------------------------------------------

interface FarSide {
  linq: FakeLinq;
  readonly telegram: FakeTelegram;
  /** Every request a model vendor got, whole, so a person's words can be looked for in it. */
  readonly modelRequests: string[];
  /** Where the server tried to go that is none of these. */
  readonly strayHosts: string[];
}

const hopHeaders = new Set(["host", "connection", "content-length"]);

const modelBody = z.looseObject({ model: z.string().catch("unknown") });

function answerModel(
  far: FarSide,
  path: string,
  body: Buffer,
  response: ServerResponse
) {
  const text = body.toString("utf8");
  far.modelRequests.push(text);
  if (path.endsWith("/decisions")) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        answers: [
          { type: "choice", name: "route", choice: "chat", confidence: 1 },
          { type: "choice", name: "reaction", choice: "none", confidence: 1 },
        ],
        usage: { input_tokens: 0, output_tokens: 0 },
      })
    );
    return;
  }
  response.writeHead(200, { "content-type": "text/event-stream" });
  const { model } = modelBody.parse(JSON.parse(text));
  for (const event of textStreamEvents(model, modelLine)) response.write(event);
  response.end();
}

async function forward(
  far: FarSide,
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
      answerModel(far, path, body, response);
      return;
    }
    const vendor = host.endsWith("linqapp.com")
      ? far.linq
      : host === "api.telegram.org"
        ? far.telegram
        : undefined;
    if (!vendor) {
      far.strayHosts.push(host);
      response.writeHead(502);
      response.end();
      return;
    }
    const headers = new Headers();
    for (const [name, values] of Object.entries(request.headersDistinct)) {
      if (values && !hopHeaders.has(name)) headers.set(name, values.join(", "));
    }
    const upstream = await vendor.fetch(`https://${host}${path}`, {
      method: request.method ?? "POST",
      headers,
      body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
    });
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

function startFront(far: FarSide) {
  const server = createServer((request, response) => {
    void forward(far, request, response);
  });
  return new Promise<Server>((resolve) => {
    server.listen(frontPort, "127.0.0.1", () => {
      resolve(server);
    });
  });
}

// The tree --------------------------------------------------------------------------

const dueSoonDate = () =>
  new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

const regimeFile = z.looseObject({
  obligations: z.array(
    z.looseObject({ id: z.string(), inForceFrom: z.string().nullable() })
  ),
});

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
  // The bundler refuses a link out of its root, and this copy's node_modules is one.
  const configPath = join(tree, "next.config.ts");
  // Type errors are `tsc`'s to find. Other work in this tree should not stop this run.
  writeFileSync(
    configPath,
    scratchNextConfig(readFileSync(configPath, "utf8"), {
      ignoreTypeErrors: true,
      moved: "The web app's config has moved.",
    })
  );
  return tree;
}

/** Done on every run, on a tree already built too: the CLI reads this file as it starts. */
function bringOneDateClose(tree: string) {
  const path = join(tree, dueSoonFile);
  const regime = regimeFile.parse(JSON.parse(readFileSync(path, "utf8")));
  const obligations = regime.obligations.map((obligation) =>
    obligation.id === dueSoonId
      ? { ...obligation, inForceFrom: dueSoonDate() }
      : obligation
  );
  check(
    obligations.some((obligation) => obligation.id === dueSoonId),
    "The obligation this run moves has gone."
  );
  writeFileSync(path, JSON.stringify({ ...regime, obligations }, null, 2));
}

// Processes -------------------------------------------------------------------------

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
  const deadline = Date.now() + 90_000;
  /* oxlint-disable eslint/no-await-in-loop -- A readiness probe finishes before the next one starts. */
  while (Date.now() < deadline) {
    if (running.child.exitCode !== null) {
      throw new Error(
        `It exited at start:\n${running.log.join("").slice(-3000)}`
      );
    }
    const answered = await fetch(url).then(
      async (response) => {
        await response.body?.cancel();
        return response.ok;
      },
      () => false
    );
    if (answered) return;
    await sleep(200);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`Nothing answered at ${url}.`);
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

// What this run reads out of `pnpm ctl compliance --json` ----------------------------

const reportSchema = z.looseObject({
  status: z.string(),
  standing: z.string(),
  allows: z.object({ beta: z.boolean(), live: z.boolean() }),
  blocks: z.object({
    betaAndLive: z.array(z.string()),
    live: z.array(z.string()),
    later: z.array(z.string()),
  }),
});

const incidentSchema = z.looseObject({
  id: z.string(),
  clocks: z.array(z.looseObject({ to: z.string() })),
  whoMustBeTold: z.array(z.string()),
});

/** A line a person hears, cut to fit a line of this output. */
function shown(text: string) {
  const line = text.replaceAll("\n", " / ");
  return line.length > 110 ? `${line.slice(0, 107)}...` : line;
}

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), "e2e-ladder-"));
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
  const far: FarSide = {
    linq: await startFakeLinq({ apiKey: linqKey }),
    telegram: await startFakeTelegram(telegramToken),
    modelRequests: [],
    strayHosts: [],
  };
  const front = await startFront(far);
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
    tree = builtTree ?? prepareTree(scratch);
  } catch (cause) {
    postgres.stop();
    throw cause;
  }
  const bin = (name: string) => join(tree, "node_modules", ".bin", name);
  // One set of ledger keys, as a deployment has, because a sign-off counts only under its own.
  const auditKeys = generateKeyPairSync("ed25519");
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
  };
  const serverEnv: NodeJS.ProcessEnv = {
    ...ledgerKeys,
    ...databaseEnv,
    OPENAI_API_KEY: "e2e-ladder-key-not-real",
    LINQ_API_KEY: linqKey,
    LINQ_WEBHOOK_SECRET: fakeWebhookSecret,
    TELEGRAM_BOT_TOKEN: telegramToken,
    TELEGRAM_WEBHOOK_SECRET_TOKEN: "e2e-ladder-telegram-secret",
    INTERNAL_SUBJECTS: `imessage:${operator}`,
    BETTER_AUTH_URL: webUrl,
    BETTER_AUTH_SECRET: "e2e-ladder-auth-secret-not-real-0123456789",
    SECRET_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    EGRESS_TRACE_PROXY: `http://127.0.0.1:${String(frontPort)}`,
    HOST: "127.0.0.1",
    PORT: String(serverPort),
    SUBJECT_HASH_KEY: "e2e-ladder-subject-key",
    MESSAGING_SWEEP_SECRET: sweepSecret,
    WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
    WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "12",
    WORKFLOW_POSTGRES_MAX_POOL_SIZE: "14",
    EVE_SCHEDULES_DISABLED: "1",
    // The US names no invite cap, so nobody could be invited there. The file, not a row, sets one
    // here, as a market block would: a row may only lower a cap (decision LB2).
    CONTROL_PLANE_OVERRIDES: JSON.stringify({
      ...laneAttestations(),
      "markets.us.beta.inviteCap": 3,
    }),
  };

  const processes: RunningProcess[] = [];
  let failed = false;
  try {
    runChecked(
      bin("drizzle-kit"),
      ["migrate", "--config", "db/drizzle.config.ts"],
      databaseEnv,
      tree
    );
    runChecked(bin("bootstrap"), [], databaseEnv, tree);
    bringOneDateClose(tree);
    if (!builtTree) {
      console.log(
        "building the server and the web app, in a copy of this tree"
      );
      runChecked(bin("eve"), ["build"], { ...serverEnv, ...buildHeap }, tree);
      runChecked(
        bin("next"),
        ["build"],
        { ...serverEnv, NODE_ENV: "production", ...buildHeap },
        tree
      );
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
      {
        ...serverEnv,
        PORT: String(webPort),
        // `next start` is a production process, with a production process's checks at boot, so
        // this has what they ask for and no list of people, which would need acknowledging.
        NODE_ENV: "production",
        INTERNAL_SUBJECTS: undefined,
        AUDIT_ANCHOR_DIR: join(scratch, "anchor"),
        // The server above, rather than one of its own, which would refuse this run's env.
        EVE_NEXT_PRODUCTION_ORIGIN: baseUrl,
      }
    );
    processes.push(web);
    await waitForAnswer(web, `${webUrl}/waitlist`);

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

    /** The real CLI, in a process of its own, on the database the server reads. */
    const pnpmCtl = (args: readonly string[]) => {
      const result = spawnSync(bin("tsx"), ["scripts/ctl.ts", ...args], {
        cwd: tree,
        encoding: "utf8",
        env: { ...serverEnv, CTL_ACTOR: "e2e-ladder" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      return {
        code: result.status,
        out: result.stdout,
        err: result.stderr,
      };
    };
    const pnpmCtlOk = (args: readonly string[]) => {
      const result = pnpmCtl(args);
      if (result.code !== 0) {
        throw new Error(
          `pnpm ctl ${args.join(" ")} exited ${String(result.code)}:\n${result.err}`
        );
      }
      return result.out;
    };
    const refused = (args: readonly string[], saying: string) => {
      const result = pnpmCtl(args);
      check(
        result.code === 1,
        `pnpm ctl ${args.join(" ")} should have been refused, and exited ${String(result.code)}`
      );
      check(
        result.err.includes(saying),
        `pnpm ctl ${args.join(" ")} did not say "${saying}":\n${result.err}`
      );
      console.log(`  pnpm ctl ${args.join(" ")}: refused`);
      return result.err;
    };
    const settle = () => sleep(refreshMs);
    const setStatus = async (status: string) => {
      pnpmCtlOk([
        "set",
        "markets.us.status",
        status,
        "--reason",
        `Ladder: ${status}`,
      ]);
      console.log(`  pnpm ctl set markets.us.status ${status}: done`);
      await settle();
    };
    // It exits 1 for a market set above what it is allowed, and says all the same.
    const report = () =>
      reportSchema.parse(
        JSON.parse(pnpmCtl(["compliance", "--market", "us", "--json"]).out)
      );

    /** Someone signs what the report says blocks this, all at once, as counsel's note might. */
    const signInBulk = (keys: readonly string[]) => {
      if (keys.length === 0) return;
      const { keyring } = readAuditKeyring(
        (name) => new Map(Object.entries(ledgerKeys)).get(name),
        true
      );
      if (!keyring) throw new Error("This run's ledger keys did not read.");
      const expiresOn = new Date(Date.now() + 90 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      sql(
        `insert into compliance_signoffs (obligation, signed_by, evidence, expires_on, recorded_by, signature) values ${keys
          .map((key) => {
            const row = signedSignoffRow(keyring, {
              obligation: key,
              signedBy: "Outside counsel",
              evidence: "https://example.com/memo",
              expiresOn,
              recordedBy: "e2e-ladder",
            });
            return `('${key}', 'Outside counsel', 'https://example.com/memo', '${expiresOn}', 'e2e-ladder', '${row.signature}')`;
          })
          .join(",")}`
      );
    };

    /**
     * What one person hears when they write now, and whether a model saw what they wrote. One
     * handle hears one line in 30 days and the provider holds the key that keeps it to one, so
     * for this to be a new try, the record of the last goes, and it is a new provider.
     */
    /** Who has said yes once already: their consent stands, so they are never asked again. */
    const admitted = new Set<string>();
    const tries = async (from: string, adding = "", admitFirst = false) => {
      sql("delete from channel_declines");
      await far.linq.close();
      far.linq = await startFakeLinq({ apiKey: linqKey });
      const chatId = `chat-${from}`;
      // Someone the market serves who texts iMessage first says yes before anything is read
      // (ID11), so what is tried here is their first real message.
      // Once only: someone who said yes on an earlier step is served with no question, so
      // waiting for one again timed out (step 10, the gate's fix stage).
      if (admitFirst && !admitted.has(from)) {
        admitted.add(from);
        await admitOnImessage({
          linq: far.linq,
          post: async (payload) => {
            const signedFirst = signedWebhook(payload, { at: Date.now() });
            const sent = await send(`${baseUrl}/webhooks/imessage`, {
              method: "POST",
              headers: {
                ...signedFirst.headers,
                "content-type": "application/json",
              },
              body: signedFirst.body,
            });
            await sent.body?.cancel();
          },
          chatId,
          from,
          // A beta invite is spent on the first message, so its code rides that one: a bare "hi"
          // first is declined at beta and the consent question never comes (the gate's lane).
          first: adding === "" ? undefined : `hi${adding}`,
        });
      }
      const word = `ladder-${randomUUID()}`;
      const already = far.linq.delivered.length;
      const payload = messageReceived({
        chatId,
        from,
        text: `hello ${word}${adding}`,
        at: Date.now(),
      });
      const signed = signedWebhook(payload, { at: Date.now() });
      const answered = await send(`${baseUrl}/webhooks/imessage`, {
        method: "POST",
        headers: { ...signed.headers, "content-type": "application/json" },
        body: signed.body,
      });
      check(
        answered.status === 202,
        `the route answered ${String(answered.status)}`
      );
      await answered.body?.cancel();
      const heard = () =>
        far.linq.delivered
          .slice(already)
          .filter((message) => message.chatId === chatId)
          .flatMap((message) => message.parts.map((part) => part.value ?? ""));
      const modelHeard = () =>
        far.modelRequests.some((request) => request.includes(word));
      await until(
        () => heard().length > 0 || modelHeard(),
        `anything said to ${from}`
      );
      // A decline is one line and the end of it, so give anything else the time to turn up.
      await sleep(1500);
      if (modelHeard()) {
        await until(
          // The style guard starts a reply with a capital (core/turn/style-guard.ts).
          () => heard().join(" ").toLowerCase().includes(modelLine),
          `the reply to ${from}`
        );
      }
      return { heard: heard().join(" "), served: modelHeard() };
    };

    /** Prints what happened, and fails unless it is what this person should get. */
    const expectThat = async (
      label: string,
      from: string,
      expected: "served" | { readonly hears: string },
      adding = ""
    ) => {
      const { heard, served } = await tries(
        from,
        adding,
        expected === "served"
      );
      console.log(
        `  ${label.padEnd(24)} ${served ? "SERVED by the model" : "no model"}: ${shown(heard)}`
      );
      if (expected === "served") {
        check(served, `${label} should have been served, and heard: ${heard}`);
        return;
      }
      check(!served, `A model heard ${label}, and it should not have.`);
      check(
        heard.includes(expected.hears),
        `${label} should have heard "${expected.hears}", and heard: ${heard}`
      );
    };

    // Each decline as the tree words it (the UI round's words, UIC1): the waitlist line is "...
    // Access is opening gradually, one place at a time, and it isn't open where you are yet.", and
    // the bot adds the page after it, so the whole line must be in what they heard.
    const notYet = declineText(controlPlane, "waitlist");
    const inviteOnly = declineText(controlPlane, "beta");
    const offLine = declineText(controlPlane, "off");

    let stepNumber = 0;
    const step = (what: string) => {
      stepNumber += 1;
      console.log(`\nstep ${String(stepNumber)}: ${what}`);
    };

    // -----------------------------------------------------------------------------

    step("as the file ships: us on waitlist, and nobody is served");
    const start = report();
    console.log(
      `  us: set to ${start.status}, standing at ${start.standing}. ${String(start.blocks.betaAndLive.length)} obligations block beta and live, ${String(start.blocks.live.length)} block live, ${String(start.blocks.later.length)} start later.`
    );
    check(start.status === "waitlist", "us should ship on waitlist.");
    check(start.blocks.betaAndLive.length > 0, "Nothing blocks beta.");
    check(
      start.blocks.live.includes(dueSoonKey),
      `${dueSoonKey} should block live, this close to its date.`
    );
    check(
      !start.blocks.betaAndLive.includes(dueSoonKey),
      `${dueSoonKey} should not block beta, before its date.`
    );
    await expectThat("someone listed", operator, { hears: notYet });
    await expectThat("someone on no list", stranger, { hears: notYet });
    check(
      sql("select count(*) from channel_identities") === "0",
      "A declined person left an identity behind."
    );
    check(
      sql("select count(*) from conversation_messages") === "0",
      "A declined person left a message behind."
    );

    step(
      "the waitlist page opens with no account, and is where consent is asked; the decline links it only where a phone can open it"
    );
    const { heard: linked } = await tries(stranger);
    // The decline links the page only where a phone can open it (RN10, `publicOriginsOf`): an
    // https address on the open internet. This run's web app is on loopback, so the decline must
    // carry no link at all, and the page itself must still answer (P16). That a phone-reachable
    // origin is linked is held by tests/agent/messaging/channel.test.ts ("declines a number from
    // somewhere that is not open yet, with a page"), not here: this lane never has one (KX23).
    check(
      phoneReachableOrigin(webUrl) === undefined,
      `This lane's web app is reachable from a phone (${webUrl}): the link check below would prove nothing.`
    );
    check(
      !/https?:\/\//iu.test(linked),
      `The decline links a page no phone can open: ${linked}`
    );
    const page = await send(`${webUrl}/waitlist`, { redirect: "manual" });
    const pageText = await page.text();
    console.log(`  GET /waitlist: ${String(page.status)}`);
    check(page.status === 200, `The page answered ${String(page.status)}.`);
    // The page's own heading since the UI round (R1, R6: `copy.waitlistPage.heading`), not the
    // chat decline's "where you are yet", which the page never says.
    check(
      pageText.includes("is opening gradually"),
      "The page does not say it."
    );
    check(pageText.includes("/waitlist/join"), "The page has nowhere to join.");

    step(
      "places that stay shut whatever happens to us, through the same +1 line"
    );
    const denyLine = declineText(controlPlane, "deny");
    await expectThat("someone in Russia", denied, { hears: denyLine });
    const denyRow = sql(
      "select coalesce(country, 'none') || ' ' || channel from channel_declines"
    );
    console.log(`  what is kept for them: a hash, and ${denyRow}`);
    check(denyRow === "none imessage", `A denied place kept: ${denyRow}`);
    await expectThat("someone in the UK", held, {
      hears: declineText(controlPlane, "hold"),
    });
    const heldRow = sql("select country from channel_declines");
    console.log(`  what is kept for them: a hash and ${heldRow}`);
    check(heldRow === "GB", `A held place kept: ${heldRow}`);
    await expectThat("someone in Peru", unreviewed, { hears: notYet });

    step("beta and live are refused while obligations in force are unmet");
    refused(
      ["set", "markets.us.status", "beta", "--reason", "Too soon"],
      "cannot be beta"
    );
    refused(
      ["set", "markets.us.status", "live", "--reason", "Too soon"],
      "cannot be live"
    );
    check(
      pnpmCtl(["compliance", "--market", "us", "--for", "beta"]).code === 1,
      "compliance --for beta should exit 1 here."
    );
    console.log("  pnpm ctl compliance --market us --for beta: exit 1");
    refused(
      ["set", "markets.pe.status", "beta", "--reason", "Too soon"],
      "nobody has reviewed its local law"
    );
    refused(
      [
        "signoff",
        "--obligation",
        "local-law-unreviewed/local-counsel-review",
        "--by",
        "Someone",
        "--evidence",
        "https://example.com/memo",
        "--expires",
        dueSoonDate(),
      ],
      "cannot be signed off"
    );
    refused(
      ["set", "markets.ru.status", "internal", "--reason", "Testing"],
      "nothing but `deny` applies"
    );
    refused(
      ["set", "markets.us.status", "beta", "--reason", "Too soon"],
      "cannot be beta"
    );

    step(
      "internal needs nothing signed, and serves the people listed, and nobody else"
    );
    await setStatus("internal");
    await expectThat("someone listed", operator, "served");
    await expectThat("someone invited", invited, { hears: notYet });
    await expectThat("someone on no list", stranger, { hears: notYet });

    step(
      "a sign-off written straight into the table opens nothing, and verify says so"
    );
    {
      const [forged] = report().blocks.betaAndLive;
      sql(
        `insert into compliance_signoffs (obligation, signed_by, evidence, expires_on, recorded_by) values ('${forged ?? ""}', 'Nobody', 'https://example.com/forged', '${dueSoonDate()}', 'an admin')`
      );
      check(
        report().blocks.betaAndLive.includes(forged ?? ""),
        "A sign-off with no signature took something off the list."
      );
      refused(
        ["set", "markets.us.status", "beta", "--reason", "Forged"],
        "cannot be beta"
      );
      const verified = pnpmCtl(["audit", "verify", "--json"]);
      check(
        verified.code === 1 && verified.out.includes("signoff_unsigned"),
        `audit verify should exit 1 and name it, and said ${String(verified.code)}:\n${verified.out.slice(0, 400)}`
      );
      console.log("  a row with no signature: nothing opens, verify exits 1");
      sql(`delete from compliance_signoffs where signed_by = 'Nobody'`);
    }

    step(
      "all but one obligation signed: still refused, and it names the one left"
    );
    const before = report().blocks.betaAndLive;
    const last = before.at(-1) ?? "";
    signInBulk(before.slice(0, -1));
    const naming = refused(
      ["set", "markets.us.status", "beta", "--reason", "Nearly"],
      "cannot be beta"
    );
    check(naming.includes(last), `It did not name ${last}:\n${naming}`);
    console.log(`  the one it names: ${last}`);
    const audited = () =>
      sql(
        "select count(*) from control_plane_override_audit where action = 'signoff'"
      );
    check(audited() === "0", "A sign-off by hand left an audit row.");

    step(
      "the last one signed with pnpm ctl signoff, with an audit row, opens beta"
    );
    pnpmCtlOk([
      "signoff",
      "--obligation",
      last,
      "--by",
      "Outside counsel",
      "--evidence",
      "https://example.com/memo",
      "--expires",
      dueSoonDate(),
      "--reason",
      "Memo received",
    ]);
    console.log(`  pnpm ctl signoff --obligation ${last}: done`);
    const row = sql(
      `select actor || ' ' || path from control_plane_override_audit where action = 'signoff'`
    );
    console.log(`  audit row: ${row}`);
    check(row === `e2e-ladder signoffs.${last}`, `The audit row says: ${row}`);
    const hash = pnpmCtlOk(["subject-hash", "imessage", invited]).trim();
    pnpmCtlOk([
      "set",
      "markets.us.beta.allowlist",
      JSON.stringify([hash]),
      "--reason",
      "One invite",
    ]);
    await setStatus("beta");
    await expectThat("someone invited", invited, "served");
    // Neither list opens the other's status.
    await expectThat("someone listed", operator, { hears: inviteOnly });
    await expectThat("someone on no list", stranger, { hears: inviteOnly });
    const beta = report();
    check(beta.allows.beta, "beta should be allowed now.");

    step(
      "a beta invite: minted by the CLI, spent once on the tester's first message, and revoked"
    );
    {
      const inviteSchema = z.array(
        z.looseObject({ id: z.string(), state: z.string() })
      );
      const mint = () => {
        const out = pnpmCtlOk(["beta", "invite", "--market", "us"]);
        const id = /^invite (\S+) for us/mu.exec(out)?.[1];
        const code = /^code: (inv-[a-z0-9]+)$/mu.exec(out)?.[1];
        if (!id || !code) throw new Error(`The invite said:\n${out}`);
        return { id, code };
      };
      const first = mint();
      console.log(
        `  pnpm ctl beta invite --market us: ${first.id}, its code shown once`
      );
      check(
        !sql(
          "select string_agg(row_to_json(b)::text, ' ') from beta_invites b"
        ).includes(first.code),
        "The code itself is stored."
      );
      await expectThat(
        "someone with an invite",
        newcomer,
        "served",
        ` ${first.code}`
      );
      // A code that cannot be spent gets its own line, not the market's plain one, which to
      // someone holding an invite reads as a mistake (decision TV6, since v0.15.0).
      await expectThat(
        "someone with a spent one",
        borrower,
        { hears: controlPlane.copy.beta.inviteUsed },
        ` ${first.code}`
      );
      const second = mint();
      pnpmCtlOk([
        "beta",
        "revoke",
        second.id,
        "--reason",
        "Sent to the wrong person",
      ]);
      console.log(`  pnpm ctl beta revoke ${second.id}: done`);
      await expectThat(
        "someone with a revoked one",
        lateComer,
        { hears: controlPlane.copy.beta.inviteRevoked },
        ` ${second.code}`
      );
      const states = inviteSchema
        .parse(
          JSON.parse(pnpmCtlOk(["beta", "list", "--market", "us", "--json"]))
        )
        .map(
          (invite) =>
            `${invite.id === first.id ? "first" : "second"} ${invite.state}`
        )
        .toSorted();
      console.log(`  pnpm ctl beta list: ${states.join(", ")}`);
      check(
        states.join(",") === "first accepted,second revoked",
        `The invites stand as ${states.join(", ")}`
      );
      pnpmCtlOk(["beta", "revoke", first.id, "--reason", "Tester finished"]);
      await settle();
      await expectThat("the tester, revoked", newcomer, { hears: inviteOnly });
      const kinds = sql(
        "select string_agg(distinct type, ',' order by type) from audit_events where type like 'beta.%'"
      );
      console.log(`  on the ledger: ${kinds}`);
      check(
        kinds === "beta.invite_accepted,beta.invite_issued,beta.invite_revoked",
        `The ledger holds: ${kinds}`
      );
    }
    check(!beta.allows.live, "live should not be, with a date this close.");

    step("live is refused while a date is within 30 days, though beta stands");
    const liveNaming = refused(
      ["set", "markets.us.status", "live", "--reason", "Going"],
      "cannot be live"
    );
    // What starts within the notice is read from the report, as the step before beta does: the
    // real regimes' own dates come inside it as the calendar moves (us-ca-sb1119's 2027-01-01
    // did on 2 December), and the refusal names the first in the report's order (JN10).
    const dueLive = report().blocks.live;
    check(
      dueLive.includes(dueSoonKey),
      `${dueSoonKey} is not among what blocks live: ${dueLive.join(", ")}`
    );
    const named =
      /(?:^|[ ;,])(\d+) starting within (\d+) days, starting with ([^\s;]+?)(?:;|\.(?:\s|$))/u.exec(
        liveNaming
      );
    check(
      named !== null,
      `It did not say what starts within ${String(liveNoticeDays)} days:\n${liveNaming}`
    );
    check(
      named?.[1] === String(dueLive.length) &&
        named[2] === String(liveNoticeDays),
      `It said ${named?.[1] ?? "none"} within ${named?.[2] ?? "no"} days, and the report lists ${String(dueLive.length)} within ${String(liveNoticeDays)}: ${dueLive.join(", ")}\n${liveNaming}`
    );
    check(
      named?.[3] === dueLive[0],
      `It started with ${named?.[3] ?? "nothing"}, and the report starts with ${dueLive[0] ?? "nothing"}:\n${liveNaming}`
    );
    console.log(
      `  ${String(dueLive.length)} starting within ${String(liveNoticeDays)} days, first ${dueLive[0] ?? ""}, and ${dueSoonKey} among them`
    );
    await expectThat("someone invited", invited, "served");

    step("once that is signed too it goes live, and everyone is served");
    signInBulk(report().blocks.live);
    await setStatus("live");
    await expectThat("someone on no list", stranger, "served");
    await expectThat("someone invited", invited, "served");
    await expectThat("someone listed", operator, "served");
    await expectThat("someone in New York", newYorker, { hears: notYet });
    await expectThat("someone in Russia", denied, { hears: denyLine });
    check(
      pnpmCtl(["doctor"]).code === 0,
      "The doctor should pass a market here."
    );
    console.log("  pnpm ctl doctor: ok");

    step(
      "one sign-off withdrawn holds it down at once, with no deploy or restart"
    );
    pnpmCtlOk([
      "signoff",
      "--obligation",
      last,
      "--revoke",
      "--reason",
      "Withdrawn in error",
    ]);
    console.log(
      `  pnpm ctl signoff --obligation ${last} --revoke: done, and the server is left alone`
    );
    await settle();
    await expectThat("someone on no list", stranger, { hears: notYet });
    await expectThat("someone invited", invited, { hears: notYet });
    const doctor = pnpmCtl(["doctor"]);
    check(doctor.code === 1, "The doctor should fail a market here.");
    check(
      doctor.err.includes("compliance.unmet_in_force"),
      `The doctor said:\n${doctor.err}`
    );
    console.log("  pnpm ctl doctor: exit 1, compliance.unmet_in_force");
    const holding = report();
    console.log(
      `  us: set to ${holding.status}, standing at ${holding.standing}, as the rollout also says`
    );
    check(
      holding.status === "live" && holding.standing === "waitlist",
      "It should be held at waitlist."
    );
    check(
      pnpmCtlOk(["rollout"]).includes("us: live, held at waitlist because"),
      "The rollout should say it is held, and why."
    );

    step("signed again, it comes back with nothing else done");
    signInBulk([last]);
    await settle();
    await expectThat("someone on no list", stranger, "served");

    step("past the market's own review date it falls back, whatever is signed");
    // `set` refuses a date already past. This is the row as it stands once one has gone by.
    sql(
      `insert into control_plane_overrides (path, value, updated_by, reason) values ('markets.us.reviewBy', '"2026-01-01"', 'e2e-ladder', 'A date that has since passed')`
    );
    await settle();
    await expectThat("someone on no list", stranger, { hears: notYet });
    const lapsed = pnpmCtl(["doctor"]);
    check(
      lapsed.err.includes("compliance.review_lapsed"),
      `The doctor said:\n${lapsed.err}`
    );
    console.log("  pnpm ctl doctor: compliance.review_lapsed");
    pnpmCtlOk(["unset", "markets.us.reviewBy", "--reason", "Reviewed"]);
    await settle();
    await expectThat("someone on no list", stranger, "served");

    step("an incident computes who must be told, and sends nothing");
    const sendsBefore = far.linq.requests.length + far.telegram.calls.length;
    const modelBefore = far.modelRequests.length;
    const incident = incidentSchema.parse(
      JSON.parse(
        pnpmCtlOk([
          "incident",
          "open",
          "--markets",
          "us",
          "--summary",
          "A made-up test incident",
          "--json",
        ])
      )
    );
    console.log(
      `  ${String(incident.clocks.length)} clocks, ${String(incident.whoMustBeTold.length)} to tell, starting with ${incident.whoMustBeTold.slice(0, 3).join(", ")}`
    );
    check(incident.clocks.length > 0, "An incident in the US has no clocks.");
    await sleep(1000);
    check(
      far.linq.requests.length + far.telegram.calls.length === sendsBefore &&
        far.modelRequests.length === modelBefore,
      "Something went out when an incident opened."
    );
    check(
      pnpmCtlOk(["incident", "list"]).includes(incident.id),
      "The list does not have it."
    );
    pnpmCtlOk([
      "incident",
      "close",
      incident.id,
      "--reason",
      "It never happened",
    ]);
    console.log("  pnpm ctl incident close: done");

    step("off is always allowed, and needs nothing signed");
    await setStatus("off");
    await expectThat("someone on no list", stranger, { hears: offLine });
    await expectThat("someone in New York", newYorker, { hears: offLine });

    step(
      "the purge takes a held place's record at 30 days, and a waitlist's at a year"
    );
    sql("delete from channel_declines");
    sql(
      `insert into channel_declines (channel, handle_hash, country, declined_at) values
        ('imessage', 'held-old', 'GB', now() - interval '31 days'),
        ('imessage', 'held-new', 'GB', now() - interval '29 days'),
        ('imessage', 'wait-old', 'JP', now() - interval '366 days'),
        ('imessage', 'wait-new', 'JP', now() - interval '364 days'),
        ('imessage', 'deny-old', null, now() - interval '366 days'),
        ('imessage', 'deny-new', null, now() - interval '364 days')`
    );
    const swept = await fetch(`${baseUrl}/internal/messaging/sweep`, {
      method: "POST",
      headers: { authorization: `Bearer ${sweepSecret}` },
    });
    check(swept.ok, `The sweep answered ${String(swept.status)}.`);
    await swept.body?.cancel();
    const kept = sql(
      "select string_agg(handle_hash, ' ' order by handle_hash) from channel_declines"
    );
    console.log(`  what is left: ${kept}`);
    check(kept === "deny-new held-new wait-new", `The purge left: ${kept}`);

    step(
      "through all of it the ledger took every row, and nothing else was called"
    );
    const refusedRows = server.log
      .join("")
      .split("\n")
      .filter((line) => line.includes("[audit] could not record"));
    console.log(`  rows the ledger refused: ${String(refusedRows.length)}`);
    check(refusedRows.length === 0, `It refused: ${refusedRows[0] ?? ""}`);
    const routeRows = sql(
      "select count(*) from audit_events where type = 'ai.model_route_changed' and market <> 'dev'"
    );
    console.log(
      `  rows about models in markets nobody could use at boot: ${routeRows}`
    );
    check(
      routeRows === "0",
      "Boot recorded models for markets that serve nobody."
    );
    console.log(
      `  hosts other than the vendors: ${far.strayHosts.join(", ") || "none"}`
    );
    check(far.strayHosts.length === 0, "The server went somewhere else.");
  } catch (error) {
    failed = true;
    console.log(
      `\nFAIL: ${error instanceof Error ? error.message : "unexpected"}`
    );
    for (const running of processes) {
      writeFileSync(
        join(scratch, `process-${String(processes.indexOf(running))}.log`),
        running.log.join("")
      );
    }
  } finally {
    await Promise.all(processes.map((running) => stopProcess(running.child)));
    front.close();
    await far.linq.close();
    await far.telegram.close();
    postgres.stop();
    if (!failed) rmSync(scratch, { recursive: true, force: true });
  }
  laneTally();
  if (failed) {
    console.log(`left in ${scratch}, for a look`);
    process.exitCode = 1;
    return;
  }
  console.log("\nPASS: every step did what the ladder says.");
}

await main();
