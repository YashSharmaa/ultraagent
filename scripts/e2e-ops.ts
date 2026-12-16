/**
 * `pnpm test:e2e-ops`: the operator console, the public record and the waitlist on the real
 * stack. A real built server and real Postgres, the real web app under `next start` asking that
 * server through its real rewrite, and the real `pnpm ctl` as a process of its own, with Linq and
 * the model answered by real HTTP fakes over the server's own way out. Where this machine has
 * Chrome, the forms are used in it too, with the keyboard alone and a profile of its own.
 *
 *   pnpm test:e2e-ops               everything
 *   pnpm test:e2e-ops --tree <dir>  on a tree already built there, which it leaves in place
 *   pnpm test:e2e-ops --keep        and leaves its copy of the tree there afterwards, built
 *   pnpm test:e2e-ops --port-base 59300   its ports: the server, Postgres, then n + 2 to n + 6
 *   pnpm test:e2e-ops --keep-going  says every failed check and goes on, rather than stopping at the first
 *
 * It needs Homebrew Postgres, uses a throwaway cluster of its own, reads no real key but the
 * guard's and sends nothing anywhere but the guard's question (LHG2). What it asserts is what the pages do. Whether what they say meets any law
 * is a reading for counsel, not something this can test.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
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
import { createServer, request as httpRequest } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { adapterRegistry } from "../compose/registry.ts";
import { publicStatementSchema } from "../core/compliance/public-record.ts";
import { subjectHash } from "../shared/identity/subject-hash.ts";
import {
  fakeWebhookSecret,
  messageReceived,
  signedWebhook,
  startFakeLinq,
  admitOnImessage,
} from "../tests/helpers/fake-linq.ts";
import type { FakeLinq } from "../tests/helpers/fake-linq.ts";
import { textStreamEvents } from "../tests/helpers/fake-openai.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import { scanOperatorApi } from "./lib/ops-api-scan.ts";
import { buildHeap, scratchNextConfig } from "./lib/scratch-tree.ts";
import { rowsHolding } from "./lib/sealed-reads.ts";
import { opsGrants, opsRoles } from "../db/services/observability/grants.ts";
import { send } from "./simulator/send.ts";
import { tablesHolding } from "./simulator/table-scan.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { forbiddenClaims, trustPageFindings } from "./lib/trust-claims.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
// Its own ports, or with `--port-base n` a block of its own: the server n, Postgres n + 1, then the
// vendors' front, the web app, the agent's front, the second web app and Chrome on n + 2 to n + 6.
const portBaseAt = process.argv.indexOf("--port-base");
const portBase =
  portBaseAt === -1 ? undefined : Number(process.argv[portBaseAt + 1]);
if (
  portBase !== undefined &&
  (!Number.isInteger(portBase) || portBase < 1024 || portBase > 65_529)
) {
  throw new Error("--port-base takes a port number.");
}
const pgPort = portBase === undefined ? 54_381 : portBase + 1;
const serverPort = portBase ?? 4381;
const vendorFrontPort = portBase === undefined ? 4382 : portBase + 2;
const webPort = portBase === undefined ? 4383 : portBase + 3;
const agentFrontPort = portBase === undefined ? 4384 : portBase + 4;
const offWebPort = portBase === undefined ? 4385 : portBase + 5;
const browserPort = portBase === undefined ? 4386 : portBase + 6;
const database = "agent_e2e_ops";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const webUrl = `http://127.0.0.1:${String(webPort)}`;
const offWebUrl = `http://127.0.0.1:${String(offWebPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
/** The operator API's two login roles (OV21), which the migration makes, with passwords set here. */
const opsRolePassword = "e2e-ops-role-password-not-real";
const opsRoleUrl = (role: string) =>
  `postgresql://${role}:${opsRolePassword}@127.0.0.1:${String(pgPort)}/${database}`;

const opsToken = "e2e-ops-token-not-real-0123456789-abcdef";
const linqKey = "e2e-ops-linq-key-not-real";
const sweepSecret = "e2e-ops-sweep-secret";
const subjectKey = "e2e-ops-subject-key";
/** Past when a quiet server stops answering from what it last read. */
const refreshMs = 11_000;

const operatorNumber = "+12025550101";
/** Words nobody but this test would write, in what a person and a model really say. */
const personCanary = "PLANTEDPERSONWORDS";
const modelCanary = "PLANTEDMODELWORDS";
/** Put straight into the columns the console does read, as something that got in wrong. */
const columnCanary = "planted sentence nobody should see";
/** One word under a name off the closed list. It reads as a code, so only the list can stop it. */
const wordCanary = "PLANTEDONEWORD";
/** The turn's words, and as a span or an index might fold them. */
const turnWords = [personCanary, modelCanary].flatMap((words) => [
  words,
  words.toLowerCase(),
]);
/**
 * The key this run's server seals fields at rest under (DAR1), and the only key its scans open them
 * with (DAR10): a seal under any other key is one the scan cannot read, and counts as holding.
 */
const sealKey = Buffer.alloc(32, 7).toString("base64");

/** Every table the console's two roles may read, whole or by a column (OV21). */
const consoleTables: ReadonlySet<string> = new Set(
  Object.values(opsGrants).flatMap((grants) => grants.map(({ table }) => table))
);
/** The ledger, telemetry, cost, KPI, alert and control tables, by their names, granted or not. */
const recordTable =
  /^(?:audit_|telemetry_|span_|slo_|cost_|kpi_|load_|ops_|control_plane_)/u;

/** Whether a `schema.table` is one the console reads or telemetry keeps. */
function consoleOrTelemetry(table: string) {
  const [schema, name = ""] = table.split(".");
  return (
    schema === "public" && (consoleTables.has(name) || recordTable.test(name))
  );
}

const caller = processEnvironment();
const argv = process.argv.slice(2);
const treeAt = argv.indexOf("--tree");
const builtTree = treeAt === -1 ? undefined : argv[treeAt + 1];
const keepTree = argv.includes("--keep");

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

/** With `--keep-going`, a failed check is said and counted, and the run goes on to the rest. */
const keepGoing = argv.includes("--keep-going");
const failedChecks: string[] = [];
/** How many checks ran, so a report can give the count and not only the failures (HKB1). */
let checksRun = 0;

function check(condition: boolean, what: string) {
  checksRun += 1;
  if (condition) return;
  if (!keepGoing) throw new Error(what);
  failedChecks.push(what);
  console.log(`  FAIL (going on): ${what}`);
}

function step(what: string) {
  console.log(`\n${what}`);
}

async function until(
  condition: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 45_000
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

// The far side of the server's way out -----------------------------------------------

const modelBody = z.looseObject({ model: z.string().catch("unknown") });

function answerModel(path: string, body: Buffer, response: ServerResponse) {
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
  const { model } = modelBody.parse(JSON.parse(body.toString("utf8")));
  for (const event of textStreamEvents(model, `sure, ${modelCanary}`)) {
    response.write(event);
  }
  response.end();
}

const hopHeaders = new Set(["host", "connection", "content-length"]);

async function forwardToVendor(
  linq: FakeLinq,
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
      answerModel(path, body, response);
      return;
    }
    if (!host.endsWith("linqapp.com")) {
      response.writeHead(502);
      response.end();
      return;
    }
    const headers = new Headers();
    for (const [name, values] of Object.entries(request.headersDistinct)) {
      if (values && !hopHeaders.has(name)) headers.set(name, values.join(", "));
    }
    const upstream = await linq.fetch(`https://${host}${path}`, {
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

function listen(server: Server, port: number) {
  return new Promise<Server>((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      resolve(server);
    });
  });
}

/**
 * What the framework's docs ask for in front of an agent someone runs themselves: its address
 * under a private path. So this is the web app's real way to the agent, and closing it is what
 * the agent being unreachable looks like from the web app.
 */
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

// The tree --------------------------------------------------------------------------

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
    90_000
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

// A real browser ---------------------------------------------------------------------

/**
 * What a browser sends with a form and what it keeps of a cookie are things a fetch from here
 * cannot show. Signing in once passed all of this and failed in every browser, over one header.
 * So where this machine has Chrome, the forms get used in it, with a profile of its own.
 */
const chromeAt = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((path) => existsSync(path));

const browserAnswerSchema = z.object({
  id: z.number().optional(),
  result: z
    .object({ result: z.object({ value: z.string().nullish() }).optional() })
    .optional(),
});

async function startBrowser(path: string, profile: string) {
  // By name, as Chrome listens on the other loopback when something holds this port on one.
  const origin = `http://localhost:${String(browserPort)}`;
  const chrome = spawn(
    path,
    [
      "--headless=new",
      `--remote-debugging-port=${String(browserPort)}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "about:blank",
    ],
    { stdio: "ignore" }
  );
  try {
    await until(
      () =>
        fetch(`${origin}/json/version`).then(
          (answer) => answer.ok,
          () => false
        ),
      "Chrome to start"
    );
  } catch (error) {
    chrome.kill("SIGKILL");
    throw error;
  }
  const opened = await fetch(`${origin}/json/new?about:blank`, {
    method: "PUT",
  });
  const { webSocketDebuggerUrl } = z
    .object({ webSocketDebuggerUrl: z.string() })
    .parse(await opened.json());
  const socket = new WebSocket(webSocketDebuggerUrl);
  await new Promise((resolve) => {
    socket.addEventListener("open", resolve);
  });
  let nextId = 1;
  const waiting = new Map<number, (value?: string | null) => void>();
  socket.addEventListener("message", (event) => {
    const { id, result } = browserAnswerSchema.parse(
      JSON.parse(String(event.data))
    );
    if (id !== undefined) waiting.get(id)?.(result?.result?.value);
  });
  const command = (
    method: string,
    params: Readonly<Record<string, string | number | boolean | undefined>> = {}
  ) =>
    new Promise<string | null | undefined>((resolve) => {
      const id = nextId;
      nextId += 1;
      waiting.set(id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });
  const read = (expression: string) =>
    command("Runtime.evaluate", { expression, returnByValue: true });
  const where = async () =>
    (await read("location.pathname + location.search")) ?? "";
  const press = async (
    key: string,
    windowsVirtualKeyCode: number,
    text?: string
  ) => {
    await command("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code: key === " " ? "Space" : key,
      windowsVirtualKeyCode,
      text,
    });
    await command("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code: key === " " ? "Space" : key,
      windowsVirtualKeyCode,
    });
  };
  /** Until the page it is on is this one, as a key press only starts a navigation. */
  const arrivesAt = async (expected: string) => {
    let seen = "";
    try {
      await until(
        async () => {
          seen = await where();
          return (
            seen === expected &&
            (await read("document.readyState")) === "complete"
          );
        },
        "not there",
        25_000
      );
    } catch {
      throw new Error(`Chrome ended up at ${seen}, not ${expected}.`);
    }
  };
  await command("Page.enable");
  await command("Runtime.enable");
  return {
    read,
    arrivesAt,
    open: (url: string) => command("Page.navigate", { url }),
    type: (text: string) => command("Input.insertText", { text }),
    tab: () => press("Tab", 9),
    space: () => press(" ", 32, " "),
    enter: () => press("Enter", 13, "\r"),
    stop() {
      socket.close();
      chrome.kill("SIGKILL");
    },
  };
}

// Requests --------------------------------------------------------------------------

async function get(path: string, cookie?: string, origin = webUrl) {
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

/** A form post as a browser sends it, from a source this run can choose. */
async function post(
  path: string,
  form: Readonly<Record<string, string>>,
  options: {
    readonly source?: string;
    readonly origin?: string;
    readonly cookie?: string;
  } = {}
) {
  const headers = new Headers({
    "content-type": "application/x-www-form-urlencoded",
    origin: options.origin ?? webUrl,
  });
  if (options.source) headers.set("x-forwarded-for", options.source);
  if (options.cookie) headers.set("cookie", options.cookie);
  const response = await send(`${webUrl}${path}`, {
    method: "POST",
    redirect: "manual",
    headers,
    body: new URLSearchParams(form).toString(),
  });
  return {
    status: response.status,
    headers: response.headers,
    text: await response.text(),
  };
}

/** What a person can read, without the framework's payload next to it. */
function readable(html: string) {
  return html
    .replaceAll(/<script[\s\S]*?<\/script>/gu, " ")
    .replaceAll(/<[^>]+>/gu, " ");
}

/** What a page shows as its own, without the choices its filters offer, which it always has. */
function ownWords(html: string) {
  return readable(html.replaceAll(/<datalist[\s\S]*?<\/datalist>/gu, " "));
}

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), "e2e-ops-"));
  console.log(`logs in ${scratch}`);
  mkdirSync(join(scratch, "blob"));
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
  const vendorFront = await listen(
    createServer((request, response) => {
      void forwardToVendor(linq, request, response);
    }),
    vendorFrontPort
  );
  let agentFront = await startAgentFront();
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
    AUDIT_ANCHOR_DIR: join(scratch, "anchor"),
  };
  const serverEnv: NodeJS.ProcessEnv = {
    ...databaseEnv,
    ...ledgerKeys,
    OPENAI_API_KEY: "e2e-ops-key-not-real",
    BRAVE_SEARCH_API_KEY: "e2e-ops-brave-key-not-real",
    LINQ_API_KEY: linqKey,
    LINQ_WEBHOOK_SECRET: fakeWebhookSecret,
    TELEGRAM_BOT_TOKEN: "434343:e2e-ops-token-not-real",
    TELEGRAM_WEBHOOK_SECRET_TOKEN: "e2e-ops-telegram-secret",
    INTERNAL_SUBJECTS: `imessage:${operatorNumber}`,
    OPS_ACCESS_TOKEN: opsToken,
    BETTER_AUTH_URL: webUrl,
    BETTER_AUTH_SECRET: "e2e-ops-auth-secret-not-real-0123456789",
    SECRET_ENCRYPTION_KEY: sealKey,
    EGRESS_TRACE_PROXY: `http://127.0.0.1:${String(vendorFrontPort)}`,
    // A store a deletion can reach, as a deployment has one (A2G3): with none set up, the listed
    // S3 store is not configured, and an erasure is tried again for an hour before it finishes.
    CONTROL_PLANE_OVERRIDES: JSON.stringify({
      ...laneAttestations(),
      "markets.us.overrides.blob": ["local-fs"],
    }),
    BLOB_LOCAL_DIR: join(scratch, "blob"),
    HOST: "127.0.0.1",
    PORT: String(serverPort),
    SUBJECT_HASH_KEY: subjectKey,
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
    EVE_NEXT_PRODUCTION_ORIGIN: `http://127.0.0.1:${String(agentFrontPort)}`,
    PORT: String(webPort),
    OPS_DATABASE_URL: opsRoleUrl(opsRoles.aggregate),
    OPS_PERSON_DATABASE_URL: opsRoleUrl(opsRoles.person),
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
    // The migration made the operator API's roles with no password, as on a host (docs/deployment.md).
    const rolePostgresBin = findPostgresBin(base);
    if (!rolePostgresBin) throw new Error("This test needs Homebrew Postgres.");
    for (const role of Object.values(opsRoles)) {
      runChecked(
        join(rolePostgresBin, "psql"),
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
          `ALTER ROLE ${role} PASSWORD '${opsRolePassword}'`,
        ],
        base,
        tree
      );
    }
    if (!builtTree) {
      console.log(
        "building the server and the web app, in a copy of this tree"
      );
      runChecked(bin("eve"), ["build"], { ...serverEnv, ...buildHeap }, tree);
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
    /**
     * Every table, in every schema, that holds any of these words in clear or in any form the one
     * scan reads: inside base64, zstd, a bytea or a field seal, opened with this run's key (DAR10).
     * A plain dump sees into none of them, so it finds nothing in the transcript, sealed at rest.
     */
    const holding = (words: readonly string[]) =>
      tablesHolding(sql, words, [sealKey]);
    const count = (query: string) => Number(sql(query));
    /** Every table's row count, apart from what the server's own timers write on their own. */
    const rowCounts = () => {
      const tables = sql(
        "select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' and table_name not like 'telemetry_%' order by 1"
      ).split("\n");
      return sql(
        tables
          .map(
            (table) =>
              `select '${table}' || ' ' || count(*) from public."${table}"`
          )
          .join(" union all ")
      )
        .split("\n")
        .toSorted()
        .join("\n");
    };
    const pnpmCtl = (args: readonly string[]) =>
      runChecked(
        bin("tsx"),
        ["scripts/ctl.ts", ...args],
        {
          ...serverEnv,
          CTL_ACTOR: "e2e-ops",
        },
        tree
      );
    const settle = () => sleep(refreshMs);
    const hashOf = (number: string) => {
      caller.SUBJECT_HASH_KEY = subjectKey;
      return subjectHash("waitlist", number);
    };

    // The public record -------------------------------------------------------------
    step("/trust opens with no account, and says what the declarations say");
    let trust = await get("/trust");
    check(trust.status === 200, `/trust answered ${String(trust.status)}.`);
    let page = readable(trust.text);
    for (const word of [
      "OpenAI",
      "Telegram",
      "Linq",
      "Brave",
      "Named exceptions",
      "How long each kind of record is kept",
      "How it says it is an AI",
      "Sub-processors",
      "Last reviewed",
      "2026-11-04",
      "Terms of use",
      "Limited Use",
      "It is not open to the public anywhere yet.",
    ]) {
      check(page.includes(word), `/trust does not say "${word}".`);
    }
    // Against the statement the page is written from and the code's own declarations (LHG7): a
    // forbidden phrase fails in our own words, passes in a vendor's sentence only as its
    // declaration's words, and says retention is off only where zero retention is held for us.
    const recorded = await get("/record/statement");
    check(
      recorded.status === 200,
      `/record/statement answered ${String(recorded.status)}.`
    );
    const findings = trustPageFindings(
      trust.text,
      publicStatementSchema.parse(JSON.parse(recorded.text)),
      adapterRegistry.map(({ handling }) => handling)
    );
    for (const claim of [...forbiddenClaims, undefined]) {
      const found = findings.filter((finding) => finding.claim === claim);
      check(
        found.length === 0,
        `/trust ${claim === undefined ? "shows words its declarations do not give" : `claims ${String(claim)}`}: ${found.map(({ detail }) => detail).join("; ")}`
      );
    }
    console.log(
      "  every vendor named, and nothing claimed that its declarations do not say"
    );

    step("the same page after a kill, with no deploy");
    pnpmCtl(["set", "adapters.brave.enabled", "false", "--reason", "e2e-ops"]);
    await settle();
    trust = await get("/trust");
    page = readable(trust.text);
    check(!page.includes("Brave"), "A killed vendor is still on the page.");
    check(page.includes("OpenAI"), "The page lost a vendor nobody killed.");
    pnpmCtl(["unset", "adapters.brave.enabled", "--reason", "e2e-ops"]);
    await settle();
    trust = await get("/trust");
    check(
      readable(trust.text).includes("Brave"),
      "A vendor back on did not come back to the page."
    );
    console.log("  Brave went, and came back");

    step("a shorter period reaches the page, and a row cannot reword a notice");
    pnpmCtl([
      "set",
      "markets.us.retention.messagesDays",
      "47",
      "--reason",
      "e2e-ops",
    ]);
    const reworded = spawnSync(
      bin("tsx"),
      [
        "scripts/ctl.ts",
        "set",
        "copy.notice.reminder",
        "Still an AI, on e2e-ops.",
        "--reason",
        "e2e-ops",
      ],
      {
        cwd: tree,
        encoding: "utf8",
        env: { ...serverEnv, CTL_ACTOR: "e2e-ops" },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    check(reworded.status !== 0, "A row reworded a notice about being an AI.");
    await settle();
    trust = await get("/trust");
    page = readable(trust.text);
    check(page.includes("47 days"), "A shorter period did not reach the page.");
    check(
      !page.includes("Still an AI, on e2e-ops."),
      "A refused notice reached the page."
    );
    pnpmCtl([
      "unset",
      "markets.us.retention.messagesDays",
      "--reason",
      "e2e-ops",
    ]);
    console.log(
      "  the period reached it within seconds, and the notice did not"
    );

    // Both founders' word of 2026-11-20 (UIP1): the policies read as finished pages, with no
    // "working draft" notice anywhere someone lands.
    step("the three policies read as finished, wherever someone lands");
    const crisisPage = await get("/trust/crisis");
    check(
      crisisPage.status === 200,
      `/trust/crisis answered ${String(crisisPage.status)}.`
    );
    for (const path of ["/trust/privacy", "/trust/terms", "/trust/health"]) {
      // Sequential: nothing here is worth a race, and one failure should name its page.
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const draft = await get(path);
      check(draft.status === 200, `${path} answered ${String(draft.status)}.`);
      check(
        !/working draft|\(draft\)/iu.test(readable(draft.text)),
        `${path} still says it is a draft.`
      );
      check(
        !/hipaa compliant/iu.test(draft.text),
        `${path} says it is compliant with something.`
      );
    }
    console.log("  all three");

    step("with the agent's server out of reach, the page makes no claim");
    await new Promise((resolve) => {
      agentFront.close(resolve);
      agentFront.closeAllConnections();
    });
    trust = await get("/trust");
    check(trust.status === 500, `It answered ${String(trust.status)}.`);
    check(
      !readable(trust.text).includes("OpenAI"),
      "It named a vendor with nothing to go on."
    );
    agentFront = await startAgentFront();
    console.log(`  /trust: ${String(trust.status)}, naming no vendor`);

    // The waitlist -------------------------------------------------------------------
    step(
      "/waitlist takes consent on the page, and nothing from a place with no list"
    );
    const waitlist = await get("/waitlist");
    check(waitlist.status === 200, "/waitlist does not open.");
    check(
      waitlist.text.includes('action="/waitlist/join"'),
      "No form to join."
    );

    const before = rowCounts();
    const unticked = await post("/waitlist/join", { number: "+51912345678" });
    check(
      unticked.headers.get("location") === "/waitlist?result=needs_consent",
      `With no consent: ${String(unticked.headers.get("location"))}.`
    );
    const held = "+447400123456";
    const heldAnswer = await post("/waitlist/join", {
      number: held,
      consent: "yes",
    });
    check(
      heldAnswer.headers.get("location") === "/waitlist?result=no_capture",
      `A held place: ${String(heldAnswer.headers.get("location"))}.`
    );
    const denied = "+79161234567";
    const deniedAnswer = await post("/waitlist/join", {
      number: denied,
      consent: "yes",
    });
    check(
      deniedAnswer.headers.get("location") === "/waitlist?result=refuse",
      `A denied place: ${String(deniedAnswer.headers.get("location"))}.`
    );
    const nonsense = await post("/waitlist/join", {
      number: "12345",
      consent: "yes",
    });
    check(
      nonsense.headers.get("location") === "/waitlist?result=invalid",
      `Not a number: ${String(nonsense.headers.get("location"))}.`
    );
    const offsite = await post(
      "/waitlist/join",
      { number: "+51912345678", consent: "yes" },
      { origin: "https://elsewhere.example" }
    );
    check(offsite.status === 403, `From elsewhere: ${String(offsite.status)}.`);
    check(rowCounts() === before, "Something was written for one of those.");
    const holdingHeld = holding([
      held,
      held.slice(1),
      denied,
      denied.slice(1),
      hashOf(held),
      hashOf(denied),
    ]);
    check(
      holdingHeld.length === 0,
      `The database holds a held or denied number, or its hash: ${holdingHeld.join(", ")}.`
    );
    console.log(
      "  a held place, a denied place, no consent, a non-number and another site: every table the same, with no number or hash anywhere"
    );

    const joiner = "+51912345678";
    const joined = await post("/waitlist/join", {
      number: joiner,
      consent: "yes",
    });
    check(
      joined.headers.get("location") === "/waitlist?result=joined",
      `Joining: ${String(joined.headers.get("location"))}.`
    );
    await post("/waitlist/join", { number: "+51 912 345 678", consent: "yes" });
    check(
      count(
        `select count(*) from waitlist_entries where number_hash = '${hashOf(joiner)}'`
      ) === 1,
      "Joining twice left other than one row."
    );
    check(
      count(
        `select count(*) from audit_events where type = 'consent.recorded'`
      ) === 2,
      "Consent is not on the ledger for each time it was given."
    );
    check(
      count(
        `select count(*) from audit_events where type = 'gate.waitlist_joined'`
      ) === 2,
      "Joining is not on the ledger."
    );
    // Its own seal is under a key the database does not hold, so only a copy could be read.
    const holdingJoiner = holding([joiner, joiner.slice(1)]);
    check(
      holdingJoiner.length === 0,
      `A number is in the database in clear, or in a form the scan reads: ${holdingJoiner.join(", ")}.`
    );
    check(
      /^[a-f0-9]{16}$/u.test(
        sql("select consent_wording from waitlist_entries limit 1")
      ),
      "What they agreed to is not recorded as a digest."
    );
    console.log(
      "  a place with a list: one row, sealed, consent on the ledger, and no clear number"
    );

    const shown = await get("/waitlist?result=joined");
    check(
      readable(shown.text).includes("on the list"),
      "The page does not say they joined."
    );

    const leaver = "+51987654321";
    await post("/waitlist/join", { number: leaver, consent: "yes" });
    const left = await post("/waitlist/leave", { number: leaver });
    check(
      left.headers.get("location") === "/waitlist?result=left",
      `Leaving: ${String(left.headers.get("location"))}.`
    );
    const neverThere = await post("/waitlist/leave", {
      number: "+51911111111",
    });
    check(
      neverThere.headers.get("location") === left.headers.get("location"),
      "Leaving says whether a number was on the list."
    );
    check(
      count(
        `select count(*) from waitlist_entries where number_hash = '${hashOf(leaver)}'`
      ) === 0,
      "A number that left is still on the list."
    );
    check(
      count(
        `select count(*) from audit_events where type = 'consent.revoked'`
      ) === 1,
      "Leaving is not on the ledger, or a number that was never on the list is."
    );
    console.log(
      "  leaving: gone, on the ledger, and it says the same for a number never there"
    );

    const sweep = () =>
      send(`${baseUrl}/internal/messaging/sweep`, {
        method: "POST",
        headers: { authorization: `Bearer ${sweepSecret}` },
      }).then((response) => {
        check(response.ok, `The sweep answered ${String(response.status)}.`);
        return response.text();
      });
    pnpmCtl(["set", "markets.pe.status", "hold", "--reason", "e2e-ops"]);
    const heldNow = await post("/waitlist/join", {
      number: joiner,
      consent: "yes",
    });
    check(
      heldNow.headers.get("location") === "/waitlist?result=no_capture",
      `A place just held: ${String(heldNow.headers.get("location"))}.`
    );
    await settle();
    await sweep();
    check(
      count("select count(*) from waitlist_entries") === 0,
      "A place on hold still has numbers on its list."
    );
    pnpmCtl(["unset", "markets.pe.status", "--reason", "e2e-ops"]);
    console.log(
      "  a place put on hold keeps no list: the next join keeps nothing and the sweep clears the rest"
    );

    sql(
      `insert into waitlist_entries select 'expired-hash', 'sealed', 'PE', 'pe', '0123456789abcdef', now() - interval '13 months', now() - interval '1 month'`
    );
    await sweep();
    check(
      count(
        "select count(*) from waitlist_entries where number_hash = 'expired-hash'"
      ) === 0,
      "A row past its 12 months is still there."
    );
    console.log("  a row past its 12 months goes with the sweep");

    /* oxlint-disable eslint/no-await-in-loop -- Each try has to be counted before the next. */
    const answers: string[] = [];
    for (let tryNumber = 0; tryNumber < 11; tryNumber += 1) {
      const answer = await post(
        "/waitlist/join",
        { number: `+5198765${String(1000 + tryNumber)}`, consent: "yes" },
        { source: "198.51.100.7" }
      );
      answers.push(answer.headers.get("location") ?? "");
    }
    /* oxlint-enable eslint/no-await-in-loop */
    check(
      answers.at(-1) === "/waitlist?result=busy",
      `The 11th from one source: ${String(answers.at(-1))}.`
    );
    console.log(
      "  more than 10 an hour from one source: the next is turned away, and kept nothing"
    );

    // The console --------------------------------------------------------------------
    step("/ops is shut to anyone without its own cookie");
    const shut = await get("/ops");
    check(
      shut.status === 307 &&
        (shut.headers.get("location") ?? "").endsWith("/ops/login"),
      `/ops with nothing: ${String(shut.status)} to ${String(shut.headers.get("location"))}.`
    );
    const shutDeep = await get("/ops/audit");
    check(
      shutDeep.status === 307,
      `/ops/audit with nothing: ${String(shutDeep.status)}.`
    );
    const loginPage = await get("/ops/login");
    check(loginPage.status === 200, "The sign-in page does not open.");
    // This run says where a form came from by itself. A browser works it out from the policy of
    // the page the form is on, and on `no-referrer` it says `Origin: null`, which is refused.
    check(
      loginPage.headers.get("referrer-policy") === "same-origin",
      `A browser could not sign in, on ${String(loginPage.headers.get("referrer-policy"))}.`
    );
    // The page's policy lets the framework's own scripts run by this answer's nonce (RAP8): every
    // script the built page carries holds it, so a browser runs them and the page hydrates.
    const loginNonce = /'nonce-([^']+)'/u.exec(
      loginPage.headers.get("content-security-policy") ?? ""
    )?.[1];
    const loginScripts = [...loginPage.text.matchAll(/<script\b[^>]*>/gu)].map(
      ([tag]) => tag
    );
    check(
      loginNonce !== undefined &&
        loginScripts.length > 0 &&
        loginScripts.every((tag) => tag.includes(`nonce="${loginNonce}"`)),
      `The sign-in page's scripts do not carry its policy's nonce (${String(loginScripts.length)} scripts).`
    );
    const forged = await get(
      "/ops",
      "ops_session=v1.9999999999999.00000000000000000000000000000000.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    );
    check(forged.status === 307, "A made-up cookie opened the console.");
    const noBearer = await send(`${baseUrl}/record/adapters`);
    check(
      noBearer.status === 401,
      `/record/adapters with nothing: ${String(noBearer.status)}.`
    );
    const statement = await send(`${webUrl}/record/statement`);
    check(
      statement.status === 200,
      "The statement is not public through the web app."
    );
    const noBearerOnWeb = await send(`${webUrl}/record/adapters`);
    check(
      noBearerOnWeb.status === 401,
      `/record/adapters through the web app: ${String(noBearerOnWeb.status)}.`
    );
    console.log("  and a made-up cookie gets no further");

    step("signing in, with a limit on guessing");
    const denied1 = await post(
      "/ops/session",
      { token: "not the token" },
      { source: "203.0.113.1" }
    );
    check(
      denied1.status === 303 &&
        denied1.headers.get("location") === "/ops/login?error=denied",
      `A wrong token: ${String(denied1.status)} to ${String(denied1.headers.get("location"))}.`
    );
    check(
      count(
        "select count(*) from audit_events where type = 'operator.signin_failed'"
      ) === 1,
      "A wrong token is not on the ledger."
    );
    const signedIn = await post(
      "/ops/session",
      { token: opsToken },
      { source: "203.0.113.2" }
    );
    check(
      signedIn.status === 303 && signedIn.headers.get("location") === "/ops",
      `The right token: ${String(signedIn.status)} to ${String(signedIn.headers.get("location"))}.`
    );
    const setCookie = signedIn.headers.getSetCookie().join("; ");
    for (const attribute of [
      "HttpOnly",
      "Secure",
      "SameSite=strict",
      "Path=/ops",
      "Max-Age=1800",
    ]) {
      check(
        setCookie.toLowerCase().includes(attribute.toLowerCase()),
        `The cookie has no ${attribute}: ${setCookie}`
      );
    }
    check(!setCookie.includes(opsToken), "The cookie holds the token.");
    check(
      count(
        "select count(*) from audit_events where type = 'operator.signin'"
      ) === 1,
      "Signing in is not on the ledger."
    );
    const cookie = setCookie.split(";")[0] ?? "";
    console.log(
      "  a wrong token on the ledger, the right one with a short-lived httpOnly secure cookie"
    );

    /* oxlint-disable eslint/no-await-in-loop -- Each try has to be counted before the next. */
    for (let tryNumber = 0; tryNumber < 5; tryNumber += 1) {
      await post("/ops/session", { token: "guess" }, { source: "203.0.113.3" });
    }
    const failedBefore = count(
      "select count(*) from audit_events where type = 'operator.signin_failed'"
    );
    const limited = await post(
      "/ops/session",
      { token: opsToken },
      { source: "203.0.113.3" }
    );
    /* oxlint-enable eslint/no-await-in-loop */
    check(limited.status === 429, `A 6th try: ${String(limited.status)}.`);
    check(
      !limited.headers.getSetCookie().join("").includes("ops_session"),
      "A try past the limit got a cookie."
    );
    check(
      count(
        "select count(*) from audit_events where type = 'operator.signin_failed'"
      ) === failedBefore,
      "A try past the limit wrote a row."
    );
    /* oxlint-disable eslint/no-await-in-loop -- Each try has to be counted before the next. */
    for (let tryNumber = 0; tryNumber < 30; tryNumber += 1) {
      await post(
        "/ops/session",
        { token: "guess" },
        { source: `203.0.113.${String(100 + tryNumber)}` }
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const everyone = await post(
      "/ops/session",
      { token: opsToken },
      { source: "203.0.113.250" }
    );
    check(
      everyone.status === 429,
      `Past the limit for everyone: ${String(everyone.status)}.`
    );
    check(
      (await get("/ops", cookie)).status === 200,
      "The limit closed a session already open."
    );
    console.log(
      "  a 6th try from one source gets 429 even with the right token, and so does anyone past 30 in the window"
    );

    step(
      "guessing at the token where the console asks, with a limit of its own"
    );
    const askWithBearer = (bearer: string, source: string) =>
      send(`${webUrl}/record/adapters`, {
        headers: {
          authorization: `Bearer ${bearer}`,
          "x-forwarded-for": source,
        },
      });
    const wrongBearer = await askWithBearer("guess", "203.0.113.200");
    check(
      wrongBearer.status === 401,
      `A wrong token on the route: ${String(wrongBearer.status)}.`
    );
    check(
      count(
        "select count(*) from audit_events where type = 'operator.signin_failed' and reason_code = 'ops.record_adapters'"
      ) === 1,
      "A wrong token on the route is not on the ledger."
    );
    /* oxlint-disable eslint/no-await-in-loop -- Each try has to be counted before the next. */
    for (let tryNumber = 1; tryNumber < 60; tryNumber += 1) {
      await askWithBearer("guess", "203.0.113.200");
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const pastLimit = await askWithBearer(opsToken, "203.0.113.200");
    check(
      pastLimit.status === 429,
      `The right token past the limit: ${String(pastLimit.status)}.`
    );
    check(
      count(
        "select count(*) from audit_events where type = 'operator.signin_failed' and reason_code = 'ops.record_adapters'"
      ) === 60,
      "A try past the limit on the route wrote a row."
    );
    check(
      (await askWithBearer(opsToken, "203.0.113.201")).status === 200,
      "The limit on one source stopped another."
    );
    check(
      count(
        "select count(*) from request_windows where door = 'record_adapters' and source like '%203.0.113%'"
      ) === 0,
      "An address is held as it was given."
    );
    // The window passing, which nobody wants to wait 15 minutes for.
    sql("delete from request_windows where door = 'record_adapters'");
    console.log(
      "  a 61st try from one source gets 429 even with the right token, and a wrong one is on the ledger"
    );

    step("the same forms in a real browser, with the keyboard alone");
    if (chromeAt) {
      // The window passing, as the steps above have spent it.
      sql(
        "delete from request_windows where door in ('ops_login', 'waitlist')"
      );
      const browser = await startBrowser(chromeAt, join(scratch, "chrome"));
      try {
        const signedInBefore = count(
          "select count(*) from audit_events where type = 'operator.signin'"
        );
        await browser.open(`${webUrl}/ops`);
        await browser.arrivesAt("/ops/login");
        await browser.tab();
        await browser.type(opsToken);
        await browser.enter();
        await browser.arrivesAt("/ops");
        const consolePage = await browser.read("document.body.innerText");
        check(
          consolePage?.includes("Open rights requests") === true,
          "Chrome signed in and did not get the console."
        );
        check(
          count(
            "select count(*) from audit_events where type = 'operator.signin'"
          ) ===
            signedInBefore + 1,
          "Signing in from a browser is not on the ledger."
        );
        check(
          (await browser.read("document.cookie"))?.includes("ops_session") ===
            false,
          "A page's script can read the session."
        );
        await browser.open(`${webUrl}/ops/markets`);
        await browser.arrivesAt("/ops/markets");
        await browser.tab();
        check(
          (await browser.read(
            "document.activeElement.getAttribute('href')"
          )) === "#operator-main",
          "The first key on a console page is not the skip link."
        );
        await browser.tab();
        check(
          (await browser.read("document.activeElement.textContent"))?.includes(
            "Sign out"
          ) === true,
          "The second key on a console page is not signing out."
        );
        await browser.enter();
        await browser.arrivesAt("/ops/login");
        await browser.open(`${webUrl}/ops/markets`);
        await browser.arrivesAt("/ops/login");
        console.log(
          "  Chrome signs in with the token and keeps a cookie its scripts cannot read, then signs out"
        );

        const typed = "+51900000001";
        const focused = async () =>
          (await browser.read(
            "document.activeElement.id || document.activeElement.tagName"
          )) ?? "";
        await browser.open(`${webUrl}/waitlist`);
        await browser.arrivesAt("/waitlist");
        // The face round put the mark first, a link to /trust on a public page (FCS8: "The mark
        // links to `/trust` on public pages only"), so the number is the second key (HKB3).
        await browser.tab();
        check(
          (await browser.read(
            "document.activeElement.getAttribute('href')"
          )) === "/trust",
          "The first key on the waitlist is not the mark's link to the public record."
        );
        await browser.tab();
        check(
          (await focused()) === "waitlist-number",
          "The second key on the waitlist is not the number."
        );
        await browser.type(typed);
        // The optional email (CBT20) sits between the number and the box: past it, to the box.
        await browser.tab();
        await browser.tab();
        await browser.space();
        await browser.tab();
        await browser.enter();
        await browser.arrivesAt("/waitlist?result=joined");
        check(
          count(
            `select count(*) from waitlist_entries where number_hash = '${hashOf(typed)}'`
          ) === 1,
          "Joining from a browser kept nothing."
        );
        // Leaving waits behind its own heading, closed (the face round's waitlist: "Leaving is
        // the second thing this screen does, so it waits behind its own heading"), so it is
        // opened from the keyboard first: the mark, the number, the email, the box, join, then the
        // heading.
        for (let key = 0; key < 6; key += 1) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- Keys, in order.
          await browser.tab();
        }
        check(
          (await focused()) === "SUMMARY",
          "The sixth key on the waitlist is not the heading leaving waits behind."
        );
        await browser.space();
        await browser.tab();
        check(
          (await focused()) === "waitlist-leave-number",
          "Opening the heading from the keyboard does not lead to the number to leave with."
        );
        await browser.type(typed);
        await browser.enter();
        await browser.arrivesAt("/waitlist?result=left");
        check(
          count(
            `select count(*) from waitlist_entries where number_hash = '${hashOf(typed)}'`
          ) === 0,
          "Leaving from a browser left the number there."
        );
        console.log(
          "  and joins the list and leaves it, ticking the box itself"
        );
      } finally {
        browser.stop();
      }
    } else {
      console.log("  no Chrome on this machine, so this did not run");
    }

    step("a real turn, so there is real content for the console not to show");
    pnpmCtl(["set", "markets.us.status", "internal", "--reason", "e2e-ops"]);
    await settle();
    check(
      readable((await get("/trust")).text).includes("In use"),
      "A market opening did not reach the public record."
    );
    const postToLinq = async (payload: Parameters<typeof signedWebhook>[0]) => {
      const signedTurn = signedWebhook(payload, { at: Date.now() });
      const accepted = await send(`${baseUrl}/webhooks/imessage`, {
        method: "POST",
        headers: { ...signedTurn.headers, "content-type": "application/json" },
        body: signedTurn.body,
      });
      await accepted.body?.cancel();
    };
    const fromOperator = async (text: string) => {
      const signedTurn = signedWebhook(
        messageReceived({
          chatId: "chat-ops",
          from: operatorNumber,
          text,
          at: Date.now(),
        }),
        { at: Date.now() }
      );
      const accepted = await send(`${baseUrl}/webhooks/imessage`, {
        method: "POST",
        headers: { ...signedTurn.headers, "content-type": "application/json" },
        body: signedTurn.body,
      });
      check(
        accepted.status === 202,
        `The webhook answered ${String(accepted.status)}.`
      );
      await accepted.body?.cancel();
    };
    // From before they could use it, which a deletion has to find later.
    const joinedFirst = await post(
      "/waitlist/join",
      { number: operatorNumber, consent: "yes" },
      { source: "198.51.100.99" }
    );
    check(
      joinedFirst.headers.get("location") === "/waitlist?result=joined",
      `Joining first: ${String(joinedFirst.headers.get("location"))}.`
    );
    // Texting iMessage first, they say yes before anything is read (ID11).
    await admitOnImessage({
      linq,
      post: postToLinq,
      chatId: "chat-ops",
      from: operatorNumber,
    });
    await fromOperator(`hello ${personCanary}`);
    await until(
      () =>
        linq.delivered.some((message) =>
          message.parts.some((part) => (part.value ?? "").includes(modelCanary))
        ),
      "the model's reply on the wire"
    );
    await until(
      () => count("select count(*) from telemetry_spans") > 0,
      "spans in the database"
    );
    // The turn's words live in the transcript, sealed at rest (DAR2), so a plain dump finds
    // neither. They are read where they live, opened with this run's key as its server would,
    // and must not be there in clear: the scan of every table then finds them only by opening a
    // seal, so its "in no table the console reads" holds for a sealed copy as for a clear one.
    const transcript = sql("select to_jsonb(body) from conversation_messages");
    for (const [words, whose] of [
      [personCanary, "person's"],
      [modelCanary, "model's"],
    ] as const) {
      check(
        rowsHolding(transcript, [words], { keys: [sealKey] }) > 0,
        `The ${whose} words are not in the transcript, opened with this run's key, so this scan would prove nothing.`
      );
      check(
        !transcript.includes(words),
        `The transcript holds the ${whose} words in clear.`
      );
    }
    const holdingTurn = holding(turnWords);
    check(
      holdingTurn.includes("public.conversation_messages"),
      `The scan of every table finds the turn's words in ${holdingTurn.join(", ") || "no table"}, not the transcript, so it would prove nothing.`
    );
    const recordTables = sql(
      "select table_schema || '.' || table_name from information_schema.tables where table_schema not in ('pg_catalog','information_schema') and table_type = 'BASE TABLE'"
    )
      .split("\n")
      .filter(consoleOrTelemetry);
    check(
      [...consoleTables].every((table) =>
        recordTables.includes(`public.${table}`)
      ),
      "A table the console's roles may read is no table here, so the scan would not cover it."
    );
    const turnInRecords = holdingTurn.filter(consoleOrTelemetry);
    check(
      turnInRecords.length === 0,
      `The turn's words are in tables the console reads or telemetry keeps: ${turnInRecords.join(", ")}.`
    );
    const traceId =
      sql(
        "select trace_id from telemetry_spans where trace_id in (select trace_id from delivered_messages) order by started_at desc limit 1"
      ) ||
      sql(
        "select trace_id from telemetry_spans order by started_at desc limit 1"
      );
    check(/^[a-f0-9]{32}$/u.test(traceId), `No trace to read: "${traceId}".`);
    console.log(
      `  both sets of words are in the transcript, sealed, and in none of the ${String(recordTables.length)} tables the console reads or telemetry keeps, on trace ${traceId}`
    );

    step("things planted where the console does read, as if they got in wrong");
    sql(
      `insert into control_plane_decisions (market, port, adapter, rule, policy_version, outcome, reason, trace_id) values ('${columnCanary}', 'llm', '${columnCanary}', '${columnCanary}', '${columnCanary}', 'deny', '${columnCanary}', '${traceId}')`
    );
    // A sentence cannot get into a span's attributes any more: the database refuses one (IN14).
    // So the span carries a key off the closed list, which no page or answer may show.
    const sentenceRefused = (() => {
      try {
        sql(
          `insert into telemetry_spans (trace_id, span_id, name, started_at, duration_ms, outcome, attributes) values ('${traceId}', 'planted0000000000', 'turn', now(), 1, 'ok', '{"market": "${columnCanary}"}')`
        );
        return false;
      } catch (cause) {
        return String(cause).includes("telemetry_spans_attributes_code_check");
      }
    })();
    check(
      sentenceRefused,
      "The database took a sentence in a span's attributes."
    );
    sql(
      `insert into telemetry_spans (trace_id, span_id, name, started_at, duration_ms, outcome, attributes) values ('${traceId}', 'planted0000000001', 'turn', now(), 1, '${columnCanary}', '{"market": "us", "not_on_the_list": "${wordCanary}"}')`
    );
    sql(
      `insert into delivered_messages (trace_id, channel, adapter, provider_message_id, outcome, kind) values ('${traceId}', '${columnCanary}', '${columnCanary}', '${columnCanary}', 'native', 'reply')`
    );
    sql(
      `insert into compliance_incidents (markets, noticed_at, summary, opened_by) values ('["us"]', now(), 'Someone at planted@example.com wrote in', 'e2e-ops')`
    );
    sql(
      `insert into cost_ledger (at, market, port, adapter, kind, cost_micros) values (now(), '${columnCanary}', 'llm', '${columnCanary}', 'model', 1)`
    );
    sql(
      `insert into rights_requests (kind, status, subject_hash, user_id, channel, market, provider_conversation_id, delivery_hint, opened_at, due_at, due_words, due_source, target_at, keep_until) values ('erase', 'asked', '${columnCanary}', '${columnCanary}', 'imessage', 'us', '${columnCanary}', '${columnCanary}', now() - interval '40 days', now() - interval '10 days', '30 calendar days', 'e2e/planted', now() - interval '30 days', now() + interval '1 year')`
    );

    step("every page, with real content and planted content all around it");
    const trail = sql("select id from rights_requests limit 1");
    check(trail !== "", "The planted request is not there.");
    const pages: readonly (readonly [string, string, string])[] = [
      ["/ops", "ops.overview", "Open rights requests"],
      ["/ops/markets", "ops.markets", "What blocks the next status"],
      ["/ops/markets?show=all", "ops.markets", "__default__"],
      ["/ops/markets/us", "ops.market", "us-tcpa"],
      ["/ops/adapters", "ops.adapters", "openai"],
      ["/ops/adapters/openai", "ops.adapter", "OpenAI OpCo"],
      // Each of these says it held something back, so the planted row was read and not missed.
      ["/ops/decisions", "ops.decisions", "not a code"],
      ["/ops/decisions?outcome=deny&since=30d", "ops.decisions", "deny"],
      ["/ops/audit", "ops.audit", "operator.signin"],
      ["/ops/audit?type=consent.recorded", "ops.audit", "consent.recorded"],
      ["/ops/traces", "ops.traces", traceId],
      [`/ops/traces/${traceId}`, "ops.trace", "not a code"],
      ["/ops/slo", "ops.slo", "Tool-free reply"],
      // Its groups come from `cost_daily`, which holds nothing but codes (XE15).
      ["/ops/cost", "ops.cost", "Spend per market"],
      ["/ops/cost?by=user", "ops.cost", "Spend"],
      ["/ops/incidents", "ops.incidents", "Held back"],
      ["/ops/rights", "ops.rights", "30 calendar days"],
      // The landing site's list (WLM33): masked, never a name, its pop-up with no script.
      [
        "/ops/waitlist",
        "ops.waitlist",
        "Who joined the waitlist on the landing site",
      ],
      // The founders' dashboard (BG2-OPS, OP1): every panel from the API's own answers, as its
      // roles. It writes one row a minute, so it is opened here once.
      [
        "/ops/dashboard?theme=dark",
        "ops.dashboard",
        "Company and customer numbers",
      ],
    ];
    const views =
      "select count(*) from audit_events where type in ('operator.audit_read', 'operator.trace_read') and reason_code <> 'ops.record_adapters'";
    const viewsBefore = count(views);
    /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a row can be tied to a page. */
    for (const [path, reason, expected] of pages) {
      const seenBefore = count(
        `select count(*) from audit_events where reason_code = '${reason}'`
      );
      const openedAt = Date.now();
      const opened = await get(path, cookie);
      const openedInMs = Date.now() - openedAt;
      check(
        opened.status === 200,
        `${path} answered ${String(opened.status)}.`
      );
      check(
        ownWords(opened.text).includes(expected),
        `${path} does not say "${expected}".`
      );
      for (const canary of [
        personCanary,
        modelCanary,
        columnCanary,
        wordCanary,
        "planted@example.com",
      ]) {
        check(!opened.text.includes(canary), `${path} shows "${canary}".`);
      }
      check(
        opened.headers.get("cache-control")?.includes("no-store") === true,
        `${path} can be cached.`
      );
      check(
        count(
          `select count(*) from audit_events where reason_code = '${reason}'`
        ) ===
          seenBefore + 1,
        `${path} left no row of its own on the ledger.`
      );
      console.log(
        `  ${path}: ${expected} and nothing planted, one row, ${String(openedInMs)} ms`
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */
    check(
      count(views) === viewsBefore + pages.length,
      "Other than one row per view."
    );
    check(
      count(
        `select count(*) from audit_events where type = 'operator.trace_read' and trace_id = '${traceId}'`
      ) === 1,
      "A trace read does not say which trace."
    );
    check(
      count(
        "select count(*) from audit_events where type = 'operator.audit_read' and reason_code = 'ops.record_adapters'"
      ) === 3,
      "A read of the adapters with the token is not on the ledger."
    );

    step(
      "every operator API answer and a minute of its stream, read as their two roles, with nothing planted in them"
    );
    const scan = await scanOperatorApi({
      baseUrl: webUrl,
      cookie,
      canaries: [
        personCanary,
        modelCanary,
        columnCanary,
        wordCanary,
        "planted@example.com",
      ],
      extraPaths: [`/ops/api/v1/traces/${traceId}`],
    });
    check(
      scan.hits.length === 0,
      `The operator API shows planted words: ${scan.hits.map((hit) => `${hit.where} (${hit.as}: ${hit.canary})`).join(", ")}.`
    );
    check(
      scan.empty.length === 0,
      `Operator API answers came back empty: ${scan.empty.join(", ")}.`
    );
    check(
      scan.answers >= 22,
      `Only ${String(scan.answers)} operator API answers.`
    );
    check(
      scan.frames >= 12,
      `Only ${String(scan.frames)} stream frames in a minute.`
    );
    console.log(
      `  ${String(scan.answers)} answers and ${String(scan.frames)} stream frames, ${String(scan.bytes)} bytes, and nothing planted in them`
    );
    // Every view above wrote its row first, so the ledger is read once more for the turn's words.
    const turnAfterViews = holding(turnWords).filter(consoleOrTelemetry);
    check(
      turnAfterViews.length === 0,
      `After every view, the turn's words are in tables the console reads or telemetry keeps: ${turnAfterViews.join(", ")}.`
    );
    console.log(
      "  and after every view, the turn's words are still in no table the console reads or telemetry keeps"
    );

    step("what each page's filters and addresses do");
    const noRows = "Nothing matches.";
    const inWindow = "Nothing in this window.";
    const addresses: readonly (readonly [string, string, boolean])[] = [
      ["/ops/audit?market=nowhere", noRows, true],
      ["/ops/audit?market=has%20a%20space", "operator.audit_read", true],
      ["/ops/audit?type=not.a.type", "operator.audit_read", true],
      ["/ops/audit?type=consent.recorded&actor=operator", noRows, true],
      ["/ops/audit?actor=user", "operator.audit_read", false],
      ["/ops/audit?actor=operator", "operator.audit_read", true],
      [`/ops/audit?trace=${traceId}`, "operator.trace_read", true],
      ["/ops/audit?trace=0000", noRows, true],
      ["/ops/audit?reason=ops.slo", "operator.audit_read", true],
      ["/ops/audit?reason=ops.nothing", noRows, true],
      ["/ops/audit?since=2099-01-01", noRows, true],
      ["/ops/audit?until=2000-01-01", noRows, true],
      ["/ops/audit?since=not-a-date", "operator.audit_read", true],
      ["/ops/decisions?market=nowhere", inWindow, true],
      ["/ops/decisions?adapter=nowhere", inWindow, true],
      ["/ops/decisions?outcome=require_approval", inWindow, true],
      ["/ops/cost?market=nowhere", inWindow, true],
      ["/ops/cost?by=model", "Spend per model", true],
      ["/ops/cost?since=1d&by=adapter", "Spend per adapter", true],
      ["/ops/slo?market=nowhere", "Market nowhere", true],
      ["/ops/traces?reference=nothing-like-it", "Nothing is on record", true],
      ["/ops/markets", "__default__", false],
      // The development market is live by its file, and nobody can reach it.
      ["/ops", "0 live, 0 beta, 1 internal", true],
    ];
    /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a failure names its page. */
    for (const [path, words, shouldSay] of addresses) {
      const answer = await get(path, cookie);
      check(
        answer.status === 200,
        `${path} answered ${String(answer.status)}.`
      );
      check(
        ownWords(answer.text).includes(words) === shouldSay,
        `${path} ${shouldSay ? "does not say" : "says"} "${words}".`
      );
    }
    for (const path of [
      "/ops/markets/nowhere",
      "/ops/adapters/nowhere",
      "/ops/traces/not-hex",
    ]) {
      const answer = await get(path, cookie);
      check(
        answer.status === 404,
        `${path} answered ${String(answer.status)}.`
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const byReference = await get(`/ops/traces?reference=${traceId}`, cookie);
    check(
      byReference.status === 307 &&
        (byReference.headers.get("location") ?? "").endsWith(
          `/ops/traces/${traceId}`
        ),
      `Finding a trace by its id: ${String(byReference.status)}.`
    );
    const providerMessage = sql(
      `select provider_message_id from delivered_messages where trace_id = '${traceId}' and provider_message_id <> '${columnCanary}' and provider_message_id is not null limit 1`
    );
    check(providerMessage !== "", "The turn delivered nothing with an id.");
    const byMessage = await get(
      `/ops/traces?reference=${encodeURIComponent(providerMessage)}`,
      cookie
    );
    check(
      byMessage.status === 307 &&
        (byMessage.headers.get("location") ?? "").endsWith(
          `/ops/traces/${traceId}`
        ),
      `Finding a trace by a message: ${String(byMessage.status)}.`
    );
    check(
      (await get("/ops/login", cookie)).status === 307,
      "The sign-in page shows to someone signed in."
    );
    console.log(
      `  ${String(addresses.length)} addresses say what they should, a missing thing is a 404, and a message finds its trace`
    );
    const overdue = await get("/ops/rights", cookie);
    check(
      overdue.text.includes("days over"),
      "An overdue request does not say so."
    );

    step("a trail: the ledger hash chain still holds with all of this on it");
    // It exits 1 on anything broken, and that throws here.
    pnpmCtl(["audit", "verify", "--json"]);
    console.log("  pnpm ctl audit verify: exit 0");

    step("read only: nothing here takes a write");
    const countsBeforeWrites = rowCounts();
    /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a failure names its request. */
    for (const [path] of pages) {
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        const answer = await send(`${webUrl}${path}`, {
          method,
          redirect: "manual",
          headers: {
            cookie,
            "content-type": "application/x-www-form-urlencoded",
            origin: webUrl,
          },
          body: "anything=at-all",
        });
        await answer.body?.cancel();
        check(
          answer.status === 405,
          `${method} ${path} answered ${String(answer.status)}.`
        );
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const getSession = await send(`${webUrl}/ops/session`, {
      headers: { cookie },
      redirect: "manual",
    });
    check(
      getSession.status === 405,
      `GET /ops/session answered ${String(getSession.status)}.`
    );
    check(
      rowCounts() === countsBeforeWrites,
      "A refused write changed a table."
    );
    console.log(
      "  every other method on every page: 405, and no table changed"
    );

    step(
      '"delete everything" reaches a number left on the page, and the console shows the request'
    );
    check(
      count(
        `select count(*) from waitlist_entries where number_hash = '${hashOf(operatorNumber)}'`
      ) === 1,
      "The number that joined first is not on the list."
    );
    await fromOperator("delete everything");
    await until(
      () =>
        count(
          "select count(*) from rights_requests where kind = 'erase' and subject_hash is not null"
        ) > 0,
      "the request to delete"
    );
    await sleep(500);
    await fromOperator("yes delete");
    await until(
      () =>
        count(
          `select count(*) from waitlist_entries where number_hash = '${hashOf(operatorNumber)}'`
        ) === 0,
      "the number on the list to go with everything else"
    );
    const afterDeleting = await get("/ops/rights", cookie);
    check(afterDeleting.status === 200, "The rights page does not open.");
    check(
      readable(afterDeleting.text).includes("erase"),
      "The rights page does not show the deletion."
    );
    check(
      !afterDeleting.text.includes(hashOf(operatorNumber)),
      "The rights page says who."
    );
    console.log(
      "  the number is gone, and the request is on the page with nobody on it"
    );

    step("a view that cannot be recorded shows nothing");
    sql("alter table audit_chain_heads rename to audit_chain_heads_away");
    const blind = await get("/ops/markets", cookie);
    sql("alter table audit_chain_heads_away rename to audit_chain_heads");
    check(blind.status === 500, `With no ledger: ${String(blind.status)}.`);
    check(
      !blind.text.includes("What blocks the next status"),
      "A view with no row still showed its data."
    );
    console.log("  with the ledger unwritable: 500, and none of the page");

    step("signing out, and a session that has ended");
    const out = await post("/ops/session", { intent: "sign_out" }, { cookie });
    check(out.status === 303, `Signing out: ${String(out.status)}.`);
    check(
      /Max-Age=0/iu.test(out.headers.getSetCookie().join("; ")),
      "The cookie was not cleared."
    );
    console.log("  the cookie is cleared");

    step("with no token, or one too short, the console does not exist");
    /* oxlint-disable eslint/no-await-in-loop -- One server at a time, on one port. */
    for (const value of [undefined, "too-short"]) {
      const off = startProcess(
        bin("next"),
        ["start", "-p", String(offWebPort), "-H", "127.0.0.1"],
        tree,
        { ...webEnv, PORT: String(offWebPort), OPS_ACCESS_TOKEN: value }
      );
      processes.push(off);
      await waitForAnswer(off, `${offWebUrl}/waitlist`);
      for (const path of ["/ops", "/ops/login", "/ops/markets"]) {
        const answer = await get(path, cookie, offWebUrl);
        check(
          answer.status === 404,
          `${path} answered ${String(answer.status)} with the token ${value ?? "unset"}.`
        );
      }
      const sessionPost = await send(`${offWebUrl}/ops/session`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: webUrl,
        },
        body: new URLSearchParams({ token: opsToken }).toString(),
      });
      check(
        sessionPost.status === 404,
        `Signing in with it ${value ?? "unset"}: ${String(sessionPost.status)}.`
      );
      await stopProcess(off.child);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    console.log("  404 for all of it, with a session cookie from before");
  } catch (error) {
    failed = true;
    console.log(
      `\nFAIL: ${error instanceof Error ? error.message : "unexpected"}${error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : ""}`
    );
    for (const running of processes) {
      writeFileSync(
        join(scratch, `process-${String(processes.indexOf(running))}.log`),
        running.log.join("")
      );
    }
  } finally {
    // A failed check the run went on past keeps the folder for a look, as a stop would.
    if (failedChecks.length > 0) failed = true;
    await Promise.all(processes.map((running) => stopProcess(running.child)));
    vendorFront.close();
    agentFront.close();
    await linq.close();
    postgres.stop();
    if (!failed && !keepTree) rmSync(scratch, { recursive: true, force: true });
    if (!failed && keepTree) {
      rmSync(join(scratch, "pg"), { recursive: true, force: true });
      console.log(`the built tree is in ${join(scratch, "tree")}`);
    }
  }
  laneTally(checksRun - failedChecks.length, checksRun);
  if (failedChecks.length > 0) {
    console.log(
      `\nFAIL: ${String(failedChecks.length)} of ${String(checksRun)} check(s) failed and the run went on:\n${failedChecks.map((what) => `- ${what}`).join("\n")}`
    );
  }
  if (failed) {
    console.log(`left in ${scratch}, for a look`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `\nPASS: ${String(checksRun)} checks: the console, the public record and the waitlist did what they say.`
  );
}

await main();
