/**
 * `pnpm test:e2e-deploy`: what compose.yaml starts, with the same commands and environment and with
 * no container around it, because a machine with no Docker has to be able to say something true. A
 * real Postgres, a build made the way the Dockerfile makes it, the keys `scripts/deployment-keys.mjs`
 * makes, two replicas and one scheduler at NODE_ENV=production, the web app under `next start`, the
 * real ingress where this machine has a Caddy binary, and a real browser where it has Chrome.
 *
 *   pnpm test:e2e-deploy                  everything
 *   pnpm test:e2e-deploy --tree <dir>     on a tree already built there, which it leaves in place
 *   pnpm test:e2e-deploy --keep           and leaves its copy of the tree there afterwards, built
 *   pnpm test:e2e-deploy --caddy <path>   the Caddy binary to use, if none is on PATH
 *
 * In production nothing can be pointed at a fake, so nothing here gets as far as a vendor: no
 * webhook here is signed, no market is open, and the keys are made up. A turn on the real stack is
 * `pnpm test:e2e-market`. What this cannot say: whether the image builds, whether Linux behaves as
 * this machine does, and anything about TLS or a real public address.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { connectDatabase } from "../db/connect.ts";
import { confirmByCode } from "../db/services/confirmations.ts";
import { mintWebGrant } from "../db/services/web-grants.ts";
import { accessScopeForUser } from "../shared/identity/access-scope.ts";
import { serializeLoginVaultPayload } from "../shared/vault/schema.ts";
import { startLocalPostgres } from "./local-postgres.ts";
import { buildHeap, scratchNextConfig } from "./lib/scratch-tree.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { laneTally } from "./lib/lane-record.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const pgPort = 54_471;
const agentPort = 4471;
const secondAgentPort = 4472;
const schedulerPort = 4473;
const webPort = 4474;
const ingressPort = 4475;
const database = "agent_e2e_deploy";
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
const tlsPort = 4476;
const browserPort = 4477;
const publicHost = "deploy.test";
/** A real address with a real certificate from Caddy's own CA, which only this run's Chrome trusts. */
const publicOrigin = `https://${publicHost}:${String(tlsPort)}`;
const agentUrl = `http://127.0.0.1:${String(agentPort)}`;
const webUrl = `http://127.0.0.1:${String(webPort)}`;
const ingressUrl = `http://127.0.0.1:${String(ingressPort)}`;
/** Words only this run writes, to look for where they must not be. */
const passwordCanary = "PLANTEDVAULTPASSWORD";

const caller = processEnvironment();
const argv = process.argv.slice(2);
const flag = (name: string) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
const builtTree = flag("--tree");
const keepTree = argv.includes("--keep");

function caddyBinary() {
  const given = flag("--caddy") ?? caller.CADDY_PATH;
  if (given) return given;
  return (caller.PATH ?? "")
    .split(delimiter)
    .map((directory) => join(directory, "caddy"))
    .find((path) => existsSync(path));
}

function check(condition: boolean, what: string) {
  if (!condition) throw new Error(what);
  console.log(`  ok: ${what}`);
}

function step(what: string) {
  console.log(`\n${what}`);
}

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function until(
  condition: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 90_000
) {
  const deadline = Date.now() + timeoutMs;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (Date.now() < deadline) {
    if (await condition()) return;
    await sleep(250);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`Timed out waiting for ${what}.`);
}

function run(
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
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function runChecked(
  command: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv,
  cwd: string
) {
  const result = run(command, args, environment, cwd);
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed:\n${`${result.stdout}\n${result.stderr}`.slice(-3000)}`
    );
  }
  return result.stdout;
}

/** A copy to build in, so this cannot touch a build someone else is running here. */
function prepareTree(scratch: string) {
  const tree = join(scratch, "tree");
  const left = new Set([
    ".git",
    ".next",
    ".output",
    ".eve",
    ".turbo",
    "node_modules",
  ]);
  cpSync(repositoryRoot, tree, {
    recursive: true,
    filter: (source) => {
      const name = relative(repositoryRoot, source).split("/")[0] ?? "";
      return (
        !left.has(name) &&
        !(name.startsWith(".env") && !name.endsWith(".example"))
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
      moved: "next.config.ts has moved.",
    })
  );
  return tree;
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

function stopProcess(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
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

async function waitForHealth(running: RunningProcess, url: string) {
  await until(async () => {
    if (running.child.exitCode !== null) {
      throw new Error(
        `It exited at start:\n${running.log.join("").slice(-3000)}`
      );
    }
    return fetch(url, { redirect: "manual" }).then(
      async (response) => {
        await response.body?.cancel();
        return response.ok;
      },
      () => false
    );
  }, `an answer at ${url}`);
}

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

/**
 * What a browser sends with a form and what it keeps of a cookie are things a fetch cannot show.
 * This one has a profile of its own, resolves the deployment's name to this machine, and takes
 * the certificate Caddy made up for it.
 */
async function startChrome(path: string, profile: string) {
  const origin = `http://localhost:${String(browserPort)}`;
  const chrome = spawn(
    path,
    [
      "--headless=new",
      `--remote-debugging-port=${String(browserPort)}`,
      `--user-data-dir=${profile}`,
      `--host-resolver-rules=MAP ${publicHost} 127.0.0.1`,
      "--ignore-certificate-errors",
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
  await command("Page.enable");
  await command("Runtime.enable");
  return {
    read,
    /** Until the page it is on is this one, as a key press only starts a navigation. */
    async arrivesAt(expected: string) {
      let seen = "";
      try {
        await until(
          async () => {
            seen = (await read("location.pathname + location.search")) ?? "";
            return (
              seen === expected &&
              (await read("document.readyState")) === "complete"
            );
          },
          "not there",
          25_000
        );
      } catch {
        const said = await read(
          "location.href + ' ' + document.body.innerText"
        );
        throw new Error(
          `Chrome ended up at ${seen}, not ${expected}: ${(said ?? "").slice(0, 300)}`
        );
      }
    },
    open: (url: string) => command("Page.navigate", { url }),
    type: (text: string) => command("Input.insertText", { text }),
    async enter() {
      await command("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13,
        text: "\r",
      });
      await command("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13,
      });
    },
    stop() {
      socket.close();
      chrome.kill("SIGKILL");
    },
  };
}

/** What `scripts/deployment-keys.mjs` prints, which nothing here shows. */
function parseEnvLines(text: string) {
  return Object.fromEntries(
    text
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => {
        const at = line.indexOf("=");
        return [line.slice(0, at), line.slice(at + 1)];
      })
  );
}

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), "e2e-deploy-"));
  console.log(`logs in ${scratch}`);
  const base: NodeJS.ProcessEnv = {
    // The hosted guard through this run's relay, on the run's own key, and no operator lines (LHG2, DLN3).
    ...(await ownGuardEnv(caller)),
    PATH: caller.PATH,
    HOME: caller.HOME,
    TMPDIR: caller.TMPDIR,
    LC_ALL: "C",
    NODE_ENV: "production",
  };
  const postgres = startLocalPostgres({
    port: pgPort,
    database,
    dataDirectory: join(scratch, "pg"),
    environment: { ...base, NODE_ENV: "development" },
  });
  const processes: RunningProcess[] = [];
  const connection = connectDatabase(databaseUrl);
  let failed = false;
  // A copy that cannot be made still stops this run's own Postgres, which a later run needs the
  // port of (the v0.33.39 gate's run left one listening on 54471 when its copy threw, RGR1).
  let tree: string;
  try {
    tree = builtTree ?? prepareTree(scratch);
  } catch (cause) {
    await connection.close();
    postgres.stop();
    throw cause;
  }
  const bin = (name: string) => join(tree, "node_modules", ".bin", name);
  try {
    step("the build the Dockerfile makes");
    if (!builtTree) {
      const buildEnv = {
        ...base,
        NEXT_TELEMETRY_DISABLED: "1",
        EVE_TELEMETRY_DISABLED: "1",
        // Exactly what the Dockerfile sets, which is nothing real, and its heap.
        DATABASE_URL: "postgresql://build:build@127.0.0.1:9/build",
        BETTER_AUTH_URL: "https://build.invalid",
        BETTER_AUTH_SECRET: "not-a-secret-only-for-importing-at-build",
        SECRET_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        EVE_NEXT_PRODUCTION_ORIGIN: agentUrl,
        ...buildHeap,
      };
      runChecked(bin("eve"), ["build"], buildEnv, tree);
      runChecked(bin("next"), ["build"], buildEnv, tree);
    }
    check(
      existsSync(join(tree, ".output/server/index.mjs")) &&
        existsSync(join(tree, ".next/BUILD_ID")),
      "`eve build` and `next build` made a server and a web app"
    );
    const server = readFileSync(
      join(tree, ".output/server/_chunks/node-server.mjs"),
      "utf8"
    );
    for (const [job, cron] of [
      ["the ledger's hourly checkpoint", "7 * * * *"],
      ["the nightly purge", "41 3 * * *"],
      ["the sweep and what is due", "* * * * *"],
    ] as const) {
      check(server.includes(`"${cron}"`), `${job} is on the schedule: ${cron}`);
    }

    step("doctor --production --all, with nothing set");
    const bare = run(
      bin("tsx"),
      // --all lists the notes before markets open, which it otherwise counts (RLG1).
      ["scripts/ctl.ts", "doctor", "--production", "--all"],
      base,
      tree
    );
    check(bare.status === 1, "it stops");
    const said = `${bare.stdout}\n${bare.stderr}`;
    for (const name of [
      "DATABASE_URL",
      "DATABASE_URL_UNPOOLED",
      "BETTER_AUTH_URL",
      "BETTER_AUTH_SECRET",
      "SECRET_ENCRYPTION_KEY",
      "SUBJECT_HASH_KEY",
      "SESSION_WORDS_KEY",
      "MESSAGING_SWEEP_SECRET",
      "WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS",
      "EVE_TELEMETRY_DISABLED",
      "AUDIT_MASTER_KEY",
      "AUDIT_SIGNING_KEY",
      "WORKFLOW_POSTGRES_MAX_POOL_SIZE",
    ]) {
      check(said.includes(name), `it names ${name}`);
    }
    for (const signoff of ["before us can open:", "missing sign-off:"]) {
      check(said.includes(signoff), `it says "${signoff}"`);
    }

    step("the keys a deployment makes for itself");
    const keys = parseEnvLines(
      runChecked(process.execPath, ["scripts/deployment-keys.mjs"], base, tree)
    );
    const environment: NodeJS.ProcessEnv = {
      ...base,
      ...keys,
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      EVE_TELEMETRY_DISABLED: "1",
      DATABASE_URL: databaseUrl,
      DATABASE_URL_UNPOOLED: databaseUrl,
      WORKFLOW_POSTGRES_URL: databaseUrl,
      BETTER_AUTH_URL: publicOrigin,
      WORKFLOW_LOCAL_BASE_URL: publicOrigin,
      EVE_NEXT_PRODUCTION_ORIGIN: agentUrl,
      WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
      WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "12",
      WORKFLOW_POSTGRES_MAX_POOL_SIZE: "14",
      // Made up, and nothing below gets far enough to use them.
      OPENAI_API_KEY: "e2e-deploy-key-not-real",
      TELEGRAM_BOT_TOKEN: "434343:e2e-deploy-token-not-real",
      LINQ_API_KEY: "e2e-deploy-linq-key-not-real",
      LINQ_WEBHOOK_SECRET: "whsec_e2edeploynotreal",
    };

    step("the migrations compose runs, with the binaries it runs");
    runChecked(
      bin("drizzle-kit"),
      ["migrate", "--config", "db/drizzle.config.ts"],
      environment,
      tree
    );
    runChecked(bin("bootstrap"), [], environment, tree);
    check(true, "drizzle-kit migrate and bootstrap both finished");

    step("doctor --production --all, with what compose gives it");
    const preflight = run(
      bin("tsx"),
      ["scripts/ctl.ts", "doctor", "--production", "--all"],
      environment,
      tree
    );
    const preflightSaid = `${preflight.stdout}\n${preflight.stderr}`;
    writeFileSync(join(scratch, "preflight.log"), preflightSaid);
    check(
      preflight.status === 0,
      `it can start, and exit ${String(preflight.status)}`
    );
    check(
      preflightSaid.includes("This deployment can start."),
      "it says this deployment can start"
    );
    check(
      preflightSaid.includes("before us can open:"),
      "and still says what stands before a market opens"
    );
    for (const value of Object.values(keys)) {
      if (preflightSaid.includes(value)) {
        throw new Error("The preflight printed a key.");
      }
    }
    check(true, "it printed none of the keys it was given");

    step("a server missing one of them refuses to start");
    const withoutKey = {
      ...environment,
      PORT: String(agentPort),
      SECRET_ENCRYPTION_KEY: undefined,
    };
    const refused = startProcess(
      process.execPath,
      [".output/server/index.mjs"],
      tree,
      withoutKey
    );
    await until(() => refused.child.exitCode !== null, "the server to exit");
    check(refused.child.exitCode !== 0, "it exits with a failure");
    check(
      refused.log.join("").includes("SECRET_ENCRYPTION_KEY"),
      "and names what is missing"
    );

    step("the agent's replicas and the web app, as compose starts them");
    const replicaEnv = (port: number): NodeJS.ProcessEnv => ({
      ...environment,
      HOST: "127.0.0.1",
      PORT: String(port),
      EVE_SCHEDULES_DISABLED: "1",
    });
    const agent = startProcess(
      process.execPath,
      [".output/server/index.mjs"],
      tree,
      replicaEnv(agentPort)
    );
    processes.push(agent);
    await waitForHealth(agent, `${agentUrl}/eve/v1/health`);
    check(true, "the first replica answers its health check");
    const secondAgent = startProcess(
      process.execPath,
      [".output/server/index.mjs"],
      tree,
      replicaEnv(secondAgentPort)
    );
    processes.push(secondAgent);
    await waitForHealth(
      secondAgent,
      `http://127.0.0.1:${String(secondAgentPort)}/eve/v1/health`
    );
    check(true, "and so does the second, on the same database");
    const web = startProcess(
      bin("next"),
      ["start", "-H", "127.0.0.1", "-p", String(webPort)],
      tree,
      { ...environment, PORT: String(webPort) }
    );
    processes.push(web);
    await waitForHealth(web, `${webUrl}/healthz`);
    check(
      true,
      "the web app answers its health check, with no agent of its own"
    );
    check(
      !web.log.join("").includes("Listening on"),
      "and it started no agent server beside itself"
    );

    step("what the agent's server takes, with nothing in front of it");
    const flow = await fetch(`${agentUrl}/.well-known/workflow/v1/flow`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-vqs-queue-name": "__wkf_workflow_probe",
      },
      body: "{}",
    });
    check(flow.status === 404, "the workflow queue route refuses it, itself");
    const session = await fetch(`${agentUrl}/eve/v1/session`, {
      method: "POST",
      body: "{}",
    });
    check(session.status === 401, "nobody can start a session");
    const operatorSession = await fetch(`${agentUrl}/eve/v1/session`, {
      method: "POST",
      headers: { authorization: `Bearer ${keys.OPS_ACCESS_TOKEN ?? ""}` },
      body: "{}",
    });
    check(operatorSession.status === 401, "not even with the operator's token");
    const info = await fetch(`${agentUrl}/eve/v1/info`, {
      headers: { authorization: `Bearer ${keys.OPS_ACCESS_TOKEN ?? ""}` },
    });
    check(info.status === 200, "the operator's token shows what is running");
    const noInfo = await fetch(`${agentUrl}/eve/v1/info`);
    check(noInfo.status === 401, "and nothing else does");
    const noSweep = await fetch(`${agentUrl}/internal/messaging/sweep`, {
      method: "POST",
      body: "{}",
    });
    check(noSweep.status === 401, "the internal routes refuse with no secret");
    const checkpoint = await fetch(`${agentUrl}/internal/ledger/checkpoint`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${keys.MESSAGING_SWEEP_SECRET ?? ""}`,
      },
    });
    check(checkpoint.ok, "and the ledger's checkpoint runs with it");

    step("the web app's own way to the agent, for a host with another ingress");
    const throughWeb = await fetch(`${webUrl}/eve/v1/health`);
    check(throughWeb.ok, "its rewrite reaches the agent's health check");
    const hookThroughWeb = await fetch(`${webUrl}/webhooks/telegram`, {
      method: "POST",
      body: "{}",
    });
    check(
      hookThroughWeb.status === 401,
      "and a webhook, which the agent turns away for its signature and not the web app"
    );
    const flowThroughWeb = await fetch(
      `${webUrl}/.well-known/workflow/v1/flow`,
      { method: "POST", body: "{}" }
    );
    check(
      flowThroughWeb.status === 404,
      "and it has no way to the queue route"
    );

    step("the way in");
    const caddy = caddyBinary();
    let front = webUrl;
    if (caddy) {
      const config = join(scratch, "Caddyfile");
      // The file as it ships, with only what this machine has to be different: upstreams on
      // loopback, a certificate that needs no public name, and nothing touching this machine's trust.
      writeFileSync(
        config,
        readFileSync(join(tree, "deploy/Caddyfile"), "utf8")
          .replace(
            "dynamic a agent 3100",
            `dynamic a 127.0.0.1 ${String(agentPort)}`
          )
          .replace("web:3000", `127.0.0.1:${String(webPort)}`)
          .replace(
            "admin off",
            "admin off\n\tskip_install_trust\n\tauto_https disable_redirects"
          )
          .replace("{$PUBLIC_HOST} {", "{$PUBLIC_HOST} {\n\ttls internal")
      );
      const ingress = startProcess(
        caddy,
        ["run", "--config", config, "--adapter", "caddyfile"],
        scratch,
        {
          ...base,
          PUBLIC_HOST: `${ingressUrl}, ${publicHost}:${String(tlsPort)}`,
          XDG_DATA_HOME: join(scratch, "caddy-data"),
          XDG_CONFIG_HOME: join(scratch, "caddy-config"),
        }
      );
      processes.push(ingress);
      await until(
        () =>
          fetch(`${ingressUrl}/eve/v1/health`).then(
            async (answer) => {
              await answer.body?.cancel();
              return answer.ok;
            },
            () => false
          ),
        "the ingress to answer"
      );
      front = ingressUrl;
      for (const [path, method] of [
        ["/.well-known/workflow/v1/flow", "POST"],
        ["/.well-known/workflow/v1/step", "POST"],
        ["/internal/messaging/sweep", "POST"],
        ["/internal/ledger/retention", "POST"],
        ["/internal/scheduled-run/report", "POST"],
        ["/eve/v1/session", "POST"],
        ["/eve/v1/info", "GET"],
      ] as const) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each case stands alone.
        const answer = await fetch(`${ingressUrl}${path}`, { method });
        check(answer.status === 404, `the ingress refuses ${path}`);
      }
      const doctor = run(
        bin("tsx"),
        ["scripts/ctl.ts", "doctor", "--public-url", ingressUrl, "--file-only"],
        environment,
        tree
      );
      check(
        doctor.stdout.includes(
          "the workflow queue route is shut from out there"
        ),
        "pnpm ctl doctor --public-url says the queue route is shut from out there"
      );
      const webhook = await fetch(`${ingressUrl}/webhooks/telegram`, {
        method: "POST",
        body: "{}",
      });
      check(
        webhook.status !== 502 && webhook.status < 500,
        `a webhook reaches the agent through it, which turns away this unsigned one (${String(webhook.status)})`
      );
    } else {
      console.log(
        "  NOT RUN: no Caddy binary here, so the ingress was not run."
      );
    }

    step("the pages that stay, through the way in");
    for (const path of [
      "/trust",
      "/trust/privacy",
      "/trust/terms",
      "/trust/health",
      "/trust/crisis",
      "/waitlist",
      "/ops/login",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each case stands alone.
      const answer = await fetch(`${front}${path}`, { redirect: "manual" });
      check(answer.status === 200, `${path} opens`);
    }
    const trust = await (await fetch(`${front}/trust`)).text();
    check(
      trust.includes("OpenAI"),
      "/trust asked the agent's server across the deployment's own network, and has its answer"
    );
    // The address on its own is the sign-up page since FI1 (it used to send people to /trust).
    const home = await fetch(`${front}/`, { redirect: "manual" });
    check(
      home.status === 200 && (await home.text()).includes('type="tel"'),
      "the address on its own is the sign-up page, asking a number"
    );
    for (const path of [
      "/chat",
      "/chat/history",
      "/sign-in",
      "/tasks",
      "/personal-info",
      "/link",
      "/artifacts/a",
      "/contacts/contact.vcf",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each case stands alone.
      const answer = await fetch(`${front}${path}`, { redirect: "manual" });
      check(answer.status === 404, `${path} is gone`);
    }
    for (const path of [
      "/phone-number/send-otp",
      "/get-session",
      "/sign-out",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each case stands alone.
      const answer = await fetch(`${front}/api/auth${path}`, {
        method: "POST",
        body: JSON.stringify({ phoneNumber: "+12025550123" }),
        headers: { "content-type": "application/json" },
      });
      check(answer.status === 404, `/api/auth${path} is gone`);
    }

    step("the vault's way in, on a one-time link");
    const noSession = await fetch(`${front}/vault`, { redirect: "manual" });
    check(
      noSession.status === 307 &&
        (noSession.headers.get("location") ?? "").endsWith("/vault/expired"),
      "with no session /vault says the link has run out"
    );
    const expiredPage = await fetch(`${front}/vault/expired`);
    check(expiredPage.status === 200, "and that page opens");
    const userId = "e2e-deploy-person";
    await connection.database.execute(
      `insert into "user" (id, name, email, "createdAt", "updatedAt") values ('${userId}', 'Messaging user', '${userId}@channel.invalid', now(), now())`
    );
    // A link is only ever made in someone's chat, and its page names that chat, so the person
    // has one, as the first message from them would have made it.
    await connection.database.execute(
      `insert into channel_identities (channel, external_id, user_id, market, phone_e164, method) values ('telegram', 'e2e-deploy-chat', '${userId}', 'us', '+12025550147', 'channel_sender')`
    );
    const chatNamed = "the Telegram chat with the number ending 0147";
    const { token } = await mintWebGrant(connection.database, {
      userId,
      target: "/vault?setup=vault&kind=address",
      now: Date.now(),
    });
    const stored = readFileSync(join(scratch, "preflight.log"), "utf8");
    check(!stored.includes(token), "the token is nowhere it should not be");
    const rows = await connection.database.execute(
      "select token_hash from web_grants"
    );
    check(
      !JSON.stringify(rows.rows).includes(token),
      "only a hash of the token is stored"
    );
    const landing = await fetch(`${front}/grant/${token}`);
    const landingText = await landing.text();
    check(
      landing.status === 200 &&
        landingText.includes(chatNamed) &&
        landingText.includes(`/grant/${token}/open`),
      "the link's page opens, names whose chat it is for, and has the button"
    );
    check(
      landing.headers.get("cache-control")?.includes("no-store") === true,
      "and nothing keeps a copy of it"
    );
    const stillGood = await connection.database.execute(
      "select count(*)::int as n from web_grants where used_at is null"
    );
    check(
      JSON.stringify(stillGood.rows).includes('"n":1'),
      "a preview fetching that page has used nothing up"
    );
    const fetchedAgain = await (await fetch(`${front}/grant/${token}`)).text();
    check(
      fetchedAgain.includes(`/grant/${token}/open`),
      "and a second fetch still finds the button there"
    );
    const crossSite = await fetch(`${front}/grant/${token}/open`, {
      method: "POST",
      redirect: "manual",
      headers: { origin: "https://elsewhere.example" },
    });
    check(crossSite.status === 403, "another site cannot press the button");
    const opened = await fetch(`${front}/grant/${token}/open`, {
      method: "POST",
      redirect: "manual",
      headers: { origin: publicOrigin },
    });
    check(opened.status === 303, "the button opens it");
    check(
      opened.headers.get("location") === "/vault?setup=vault&kind=address",
      "and goes where the turn said"
    );
    const cookie = opened.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    check(cookie.length > 0, "and leaves a session on this browser");
    check(
      opened.headers
        .getSetCookie()
        .some(
          (value) =>
            /httponly/iu.test(value) &&
            /secure/iu.test(value) &&
            /max-age=1800/iu.test(value)
        ),
      "httpOnly, secure and 30 minutes long"
    );
    const spent = await fetch(`${front}/grant/${token}/open`, {
      method: "POST",
      redirect: "manual",
      headers: { origin: publicOrigin },
    });
    check(
      spent.status === 303 &&
        spent.headers.get("location") === "/vault/expired",
      "the same link does not open twice"
    );
    const bad = await fetch(`${front}/grant/not-a-token/open`, {
      method: "POST",
      redirect: "manual",
      headers: { origin: publicOrigin },
    });
    check(
      bad.headers.get("location") === "/vault/expired",
      "and one that never existed gets the same answer"
    );
    // A link can be forwarded, so the session stays shut until the code this browser was shown
    // comes back from the owner's chat. The page shows it, and nothing saves until then.
    const shownCode =
      /oi_confirm_code=(?<code>\d{6})/u.exec(cookie)?.groups?.code ?? "";
    check(shownCode !== "", "the button leaves the code for this browser");
    const waiting = await fetch(`${front}/vault`, {
      headers: { cookie },
      redirect: "manual",
    });
    check(
      (await waiting.text()).includes(
        `${shownCode.slice(0, 3)} ${shownCode.slice(3)}`
      ),
      "the vault shows the code before it opens"
    );
    const early = await fetch(`${front}/api/trpc/vault.create?batch=1`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", origin: front },
      body: "{}",
    });
    check(early.status === 401, "and nothing saves before the code");
    // What the owner's chat does with it, as `agent/lib/messaging/link-codes.ts` would.
    const confirmed = await confirmByCode(connection.database, {
      userId,
      code: shownCode,
      now: new Date(),
    });
    check(
      confirmed.outcome === "confirmed",
      "the code from their chat opens it"
    );
    const vaultPage = await fetch(`${front}/vault`, {
      headers: { cookie },
      redirect: "manual",
    });
    const vaultText = await vaultPage.text();
    check(vaultPage.status === 200, "the session opens /vault");
    check(vaultText.includes("Vault"), "and it is the vault's page");
    check(
      vaultPage.headers.get("x-robots-tag") === "noindex",
      "which no search engine is told about"
    );
    const label = "e2e deploy login";
    const created = await fetch(`${front}/api/trpc/vault.create?batch=1`, {
      method: "POST",
      headers: {
        cookie,
        "content-type": "application/json",
        origin: front,
      },
      body: JSON.stringify({
        0: {
          account: "",
          kind: "login",
          label,
          secret: serializeLoginVaultPayload({
            authentication: { password: passwordCanary, type: "password" },
            identifier: { type: "email", value: "person@example.com" },
            kind: "login",
            origin: "https://shop.example.com",
            version: 2,
          }),
        },
      }),
    });
    check(created.ok, "a login saves through the page's own route");
    const saved = await connection.database.execute(
      `select count(*)::int as n from vault_items where label = '${label}'`
    );
    check(JSON.stringify(saved.rows).includes('"n":1'), "and the row is there");
    const sealed = await connection.database.execute(
      "select * from encrypted_secrets"
    );
    check(
      sealed.rows.length === 1 &&
        !JSON.stringify(sealed.rows).includes(passwordCanary),
      "with the password sealed, and not in the row as written"
    );
    const nobody = await fetch(`${front}/api/trpc/vault.create?batch=1`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: front },
      body: "{}",
    });
    check(nobody.status === 401, "and with no session nothing saves");

    step("the vault's way in, in a real browser, over TLS");
    if (caddy && chromeAt) {
      const browser = await startChrome(chromeAt, join(scratch, "chrome"));
      try {
        const { token: browserToken } = await mintWebGrant(
          connection.database,
          {
            userId,
            target: "/vault?setup=vault&kind=address&label=Home",
            now: Date.now(),
          }
        );
        const landingAt = `/grant/${browserToken}`;
        await browser.open(`${publicOrigin}${landingAt}`);
        await browser.arrivesAt(landingAt);
        const landingSaid =
          (await browser.read("document.body.innerText")) ?? "";
        check(
          landingSaid.includes(chatNamed) &&
            (await browser.read(
              "document.querySelector('button[type=submit]') !== null ? 'yes' : 'no'"
            )) === "yes",
          "it opens the link's page, which names the chat and has the button"
        );
        const unspent = await connection.database.execute(
          "select count(*)::int as n from web_grants where used_at is null"
        );
        check(
          JSON.stringify(unspent.rows).includes('"n":1'),
          "and opening it in Chrome has used nothing up"
        );
        await browser.read(
          "document.querySelector('button[type=submit]').focus()"
        );
        await browser.enter();
        await browser.arrivesAt("/vault?setup=vault&kind=address&label=Home");
        check(true, "the button lands on the vault, with no sign-in between");
        // It shows the code first, and opens once the owner's chat has sent it.
        const shut = (await browser.read("document.body.innerText")) ?? "";
        const pageCode =
          /(?<code>\d{3} \d{3})/u.exec(shut)?.groups?.code?.replace(" ", "") ??
          "";
        check(pageCode !== "", "the vault shows a code before it opens");
        check(
          (await browser.read(
            "document.getElementById('vault-address-line1') === null ? 'shut' : 'open'"
          )) === "shut",
          "and no form until the code comes back"
        );
        check(
          (
            await confirmByCode(connection.database, {
              userId,
              code: pageCode,
              now: new Date(),
            })
          ).outcome === "confirmed",
          "the code the page showed, sent from the owner's chat, opens it"
        );
        await browser.open(
          `${publicOrigin}/vault?setup=vault&kind=address&label=Home`
        );
        await browser.arrivesAt("/vault?setup=vault&kind=address&label=Home");
        await until(
          async () =>
            (await browser.read(
              "document.getElementById('vault-address-line1') !== null ? 'yes' : 'no'"
            )) === "yes",
          "the address form to open by itself"
        );
        check(true, "the page hydrates, and opens the form the link asked for");
        const cookies = await browser.read("document.cookie");
        check(
          !(cookies ?? "").includes("session_token"),
          "a script on the page cannot read the session"
        );
        for (const [id, text] of [
          ["vault-address-recipient", "Made Up Person"],
          ["vault-address-line1", "1 Example Street"],
          ["vault-address-city", "Exampleville"],
          ["vault-address-region", "CA"],
          ["vault-address-postal", "90001"],
        ] as const) {
          /* oxlint-disable eslint/no-await-in-loop -- One field after another, as a person would. */
          await browser.read(`document.getElementById('${id}').focus()`);
          await browser.type(text);
          /* oxlint-enable eslint/no-await-in-loop */
        }
        await browser.enter();
        await until(
          async () =>
            JSON.stringify(
              (
                await connection.database.execute(
                  "select count(*)::int as n from vault_items where kind = 'address' and label = 'Home'"
                )
              ).rows
            ).includes('"n":1'),
          "the address to save"
        );
        check(true, "typing into it and pressing return saves it, sealed");
        await browser.open(`${publicOrigin}${landingAt}`);
        await browser.arrivesAt(landingAt);
        // A spent link's own page says so, with no button left to press.
        const runOut =
          /<h1[^>]*>(?<heading>[^<]+)<\/h1>/u.exec(
            await (await fetch(`${front}/vault/expired`)).text()
          )?.groups?.heading ?? "";
        check(
          runOut !== "" &&
            (await browser.read(
              "document.querySelector('h1')?.textContent"
            )) === runOut &&
            (await browser.read(
              "document.querySelector('button[type=submit]') === null ? 'none' : 'there'"
            )) === "none",
          "the same link, opened again in the same browser, says it has run out"
        );
      } finally {
        browser.stop();
      }
    } else {
      console.log(
        "  NOT RUN: this needs both Chrome and Caddy on this machine."
      );
    }

    step("one scheduler");
    await connection.database.execute(
      `insert into scheduled_agent_jobs (workspace_id, created_by_user_id, prompt, say, market, conversation_channel, conversation_id, timing, status, next_run_at)
       values ('${accessScopeForUser(`better-auth:${userId}`).workspaceId}', 'better-auth:${userId}', 'a reminder', 'a reminder', 'us', 'telegram', 'e2e-deploy-nobody', '{"kind":"once","at":"2026-01-01T00:00:00.000Z"}', 'active', now() - interval '1 minute')`
    );
    const runsOf = async () =>
      JSON.stringify(
        (
          await connection.database.execute(
            "select count(*)::int as n from scheduled_agent_runs"
          )
        ).rows
      );
    await sleep(65_000);
    check(
      (await runsOf()).includes('"n":0'),
      "over a minute with two replicas and no scheduler, nothing has run it"
    );
    const scheduler = startProcess(
      process.execPath,
      [".output/server/index.mjs"],
      tree,
      {
        ...environment,
        HOST: "127.0.0.1",
        PORT: String(schedulerPort),
      }
    );
    processes.push(scheduler);
    await waitForHealth(
      scheduler,
      `http://127.0.0.1:${String(schedulerPort)}/eve/v1/health`
    );
    await until(
      async () => !(await runsOf()).includes('"n":0'),
      "the scheduler's tick to pick up what is due",
      100_000
    );
    check(true, "with the one scheduler running, its tick picks it up");
    const claimed = await runsOf();
    await sleep(65_000);
    check(
      (await runsOf()) === claimed,
      "and a job that ran once does not run again a minute later"
    );

    step("stopping");
    const stoppedAt = Date.now();
    await stopProcess(agent.child);
    check(
      Date.now() - stoppedAt < 11_000,
      "a replica stops within the wait compose gives it, on SIGTERM"
    );
    const survivor = await fetch(
      `http://127.0.0.1:${String(secondAgentPort)}/eve/v1/health`
    );
    check(survivor.ok, "and the other one is still answering");
    console.log("\nevery check passed");
  } catch (cause) {
    failed = true;
    console.error(cause instanceof Error ? cause.message : String(cause));
    for (const [index, running] of processes.entries()) {
      writeFileSync(
        join(scratch, `process-${String(index)}.log`),
        running.log.join("")
      );
    }
    console.error(`logs kept in ${scratch}`);
  } finally {
    await Promise.all(processes.map(({ child }) => stopProcess(child)));
    await connection.close();
    postgres.stop();
    if (!failed && !keepTree) rmSync(scratch, { recursive: true, force: true });
    if (keepTree) console.log(`tree kept at ${tree}`);
  }
  laneTally();
  process.exitCode = failed ? 1 : 0;
}

await main();
