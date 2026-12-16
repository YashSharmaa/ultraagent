/**
 * `pnpm dev:telegram`: the real bot, on your phone, in one command and with no public URL.
 * A throwaway database under `../.local` (never a Postgres this machine already runs), its
 * migrations, a built server, and long polling into that server. It prints the bot's link
 * and what to do next, and Ctrl-C or closing the terminal stops all of it. A run that was
 * killed outright gets cleared by the next one, from a record it keeps under `../.local`.
 *
 *   pnpm dev:telegram             build if the code has moved, then run
 *   pnpm dev:telegram --rebuild   build whatever the code says
 *   pnpm dev:telegram --port 4411 listen somewhere else
 *   pnpm dev:telegram --offset-file <path>   keep its place in Telegram's queue elsewhere
 *   pnpm dev:telegram --web       run the web app beside the agent, on the next port
 *
 * The web app (`/grant`, the memory page, the vault, `/trust`) is a production `next start`
 * beside the agent, built when its code moves (decision RH4). `pnpm dev:telegram:tunnel` asks for
 * it, since only behind a public address do its pages open on a phone; with no public address it
 * would serve nobody, so it stays off. It needs BETTER_AUTH_SECRET and SECRET_ENCRYPTION_KEY set
 * explicitly, and without them it stays off and says so. The bot itself refuses to start without
 * SECRET_ENCRYPTION_KEY, since it serves real accounts (cold audit 350).
 *
 * It reads `.env.local`. With no `CONTROL_PLANE_OVERRIDES` there, it opens every market on
 * Telegram whose next step is `beta`, and its sub-national keys, at status `internal`, which
 * serves the people on `INTERNAL_SUBJECTS` and nobody else, and gives them a folder on this
 * machine to keep a photo in on its way to a model.
 * No model hears anyone until they are on that list, and this never prints a secret.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { BotApiError, telegramOperator } from "@compose/telegram-operator";
import controlPlane from "@config/control-plane";
import { parseInternalSubjects } from "@core/control-plane/internal-subjects";
import { isEphemeralOrigin, publicOriginsOf } from "@core/net/origin";
import { findChromium } from "../tests/helpers/chromium.ts";
import { reachLines } from "./ctl/reach";
import { onStopSignals } from "./lib/stop-signals";
import {
  buildWebApp,
  missingWebAppSecrets,
  startWebApp,
  webAppEnvironment,
  webAppIsHealthy,
  webBuildIsCurrent,
} from "./lib/web-app";
import { startLocalPostgres, stopLocalPostgres } from "./local-postgres";
import {
  isOurServer,
  isOurWebApp,
  liveRunOf,
  overridesForRun,
  parseRunRecord,
  postgresDirectoryFor,
  serverEnvironmentFrom,
  unlistedSenderNotice,
  wiringNotices,
} from "./telegram/local-run";
import type { RunRecord } from "./telegram/local-run";
import { pollTelegramUpdates } from "./telegram/poll";
import { webhookOwnerRefusal } from "./telegram/webhook-owner";
import { buildHeap } from "./lib/scratch-tree.ts";
import {
  namesFilledFromFiles,
  processEnvironment,
} from "../shared/environment/process.ts";
import {
  envFileLines,
  envFileReport,
  layerEnv,
  readLayers,
} from "../shared/environment/layers.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const caller = processEnvironment();
// Every checkout beside this one shares `../.local` (outside the clone; LOCAL_STATE_DIR moves it),
// so a test run names a folder of its own: otherwise it reads a developer's running bot's record as
// a run of its own left going, and stops that bot (found in wave 3c's integration).
const localDirectory =
  caller.LOCAL_STATE_DIR ?? join(repositoryRoot, "..", ".local");
const runRecordFile = join(localDirectory, "telegram-run.json");

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "4310" },
    rebuild: { type: "boolean", default: false },
    "offset-file": {
      type: "string",
      default: join(localDirectory, "telegram-poll-offset.json"),
    },
    web: { type: "boolean", default: false },
    "no-web": { type: "boolean", default: false },
  },
});
const port = Number(values.port);
const origin = `http://127.0.0.1:${String(port)}`;
const webPort = port + 1;
const webOrigin = `http://127.0.0.1:${String(webPort)}`;

const postgresDirectory = postgresDirectoryFor(caller, localDirectory);

function say(line = "") {
  process.stdout.write(`${line}\n`);
}

function bin(name: string) {
  return join(repositoryRoot, "node_modules", ".bin", name);
}

function missingSettings() {
  return [
    "TELEGRAM_BOT_TOKEN",
    "TELEGRAM_WEBHOOK_SECRET_TOKEN",
    "OPENAI_API_KEY",
  ].filter((name) => !caller[name]?.trim());
}

function run(
  what: string,
  command: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv
) {
  say(`  ${what}...`);
  const result = spawnSync(command, args, {
    cwd: repositoryRoot,
    encoding: "utf8",
    env: environment,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    throw new Error(`${what} failed:\n${result.stdout}\n${result.stderr}`);
  }
}

const builtFile = join(repositoryRoot, ".output/server/index.mjs");

function newestChange(path: string): number {
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  return Math.max(
    0,
    ...readdirSync(path)
      .filter((name) => name !== "tests" && !name.endsWith(".test.ts"))
      .map((name) => newestChange(join(path, name)))
  );
}

/** A build takes a while, and a second run to pick up a new setting needs none. */
function buildIsCurrent() {
  if (values.rebuild || !existsSync(builtFile)) return false;
  const builtAt = statSync(builtFile).mtimeMs;
  return [
    "adapters",
    "agent",
    "compose",
    "config",
    "core",
    "db",
    "shared",
    "package.json",
    "pnpm-lock.yaml",
  ].every((path) => newestChange(join(repositoryRoot, path)) <= builtAt);
}

function portIsFree() {
  return new Promise<boolean>((resolve) => {
    const probe = createServer();
    probe.once("error", () => {
      resolve(false);
    });
    probe.listen(port, "127.0.0.1", () => {
      probe.close(() => {
        resolve(true);
      });
    });
  });
}

async function serverIsHealthy(child: ChildProcess) {
  const deadline = Date.now() + 60_000;
  /* oxlint-disable eslint/no-await-in-loop -- A readiness probe finishes before the next one starts. */
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return false;
    try {
      const response = await fetch(`${origin}/eve/v1/health`);
      if (response.ok) return true;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 200);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return false;
}

function isRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function commandLineOf(pid: number) {
  const result = spawnSync("ps", ["-o", "command=", "-p", String(pid)], {
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout : undefined;
}

function readRunRecord() {
  try {
    return parseRunRecord(readFileSync(runRecordFile, "utf8"));
  } catch {
    return undefined;
  }
}

function writeRunRecord(record: RunRecord) {
  mkdirSync(localDirectory, { recursive: true });
  writeFileSync(runRecordFile, JSON.stringify(record));
}

async function stoppedAfter(pid: number) {
  process.kill(pid, "SIGTERM");
  const giveUpAt = Date.now() + 12_000;
  /* oxlint-disable eslint/no-await-in-loop -- Checking until it has gone. */
  while (isRunning(pid) && Date.now() < giveUpAt) {
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  if (isRunning(pid)) process.kill(pid, "SIGKILL");
}

/**
 * What a run that was killed outright left running. It has no way to clean up after a
 * SIGKILL, and it left a record so this one can. Nothing else on this machine is touched, and
 * nothing at all while the run that wrote the record is still polling: that is a live run, maybe
 * the founders' own bot, and this start refuses instead (cold audit 154). False when it refused.
 */
async function clearLastRun() {
  const record = readRunRecord();
  if (!record) return true;
  if (liveRunOf(record, isRunning, process.pid) !== undefined) {
    process.stderr.write(
      `A run is live from ${localDirectory}. Set LOCAL_STATE_DIR for a run of your own.\n`
    );
    return false;
  }
  if (
    isRunning(record.serverPid) &&
    isOurServer(commandLineOf(record.serverPid))
  ) {
    say("A previous run was left going. Stopping what it started.");
    await stoppedAfter(record.serverPid);
  }
  if (
    record.webPid !== undefined &&
    isRunning(record.webPid) &&
    isOurWebApp(commandLineOf(record.webPid))
  ) {
    await stoppedAfter(record.webPid);
  }
  if (record.startedPostgres) {
    stopLocalPostgres(postgresDirectory, { ...caller, LC_ALL: "C" });
  }
  rmSync(runRecordFile, { force: true });
  return true;
}

function stopped(child: ChildProcess) {
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const giveUp = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 12_000);
    child.once("exit", () => {
      clearTimeout(giveUp);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

/**
 * What the env files and this shell do to the bot's settings, by line number and name only
 * (decisions GDB1, GDB2): a line no name reads, and a name the shell sets over a file's value, so
 * the bot never runs on a key nobody can see. It warns and stops nothing: the doctor fails on the
 * first. The layers are the ones the preload read, from the folder this was started in.
 */
function sayEnvFiles() {
  const layers = readLayers(process.cwd());
  const { errors, notes } = envFileLines(
    envFileReport(layers, caller, namesFilledFromFiles())
  );
  for (const { code, detail } of [...errors, ...notes]) {
    say(`${code}: ${detail}`);
  }
  // Wiring in the shared file reaches the bot's own worktree alone: say which this run dropped.
  for (const line of wiringNotices(caller, layerEnv(layers).dropped.wiring)) {
    say(line);
  }
}

async function main() {
  sayEnvFiles();
  const missing = missingSettings();
  if (missing.length > 0) {
    process.stderr.write(
      `Set ${missing.join(", ")} in .env.local or your shell first. docs/deployment.md has the steps.\n`
    );
    return 2;
  }
  // Before anything starts: a hosted server may own this bot's webhook (AH23).
  const owned = webhookOwnerRefusal(caller.TELEGRAM_BOT_TOKEN);
  if (owned !== undefined) {
    process.stderr.write(`${owned}\n`);
    return 2;
  }
  // The agent serves real accounts: never with their vault and connector secrets
  // sealed under the default key (cold audit 350).
  if (!caller.SECRET_ENCRYPTION_KEY?.trim()) {
    process.stderr.write(
      "dev:telegram serves real accounts: set SECRET_ENCRYPTION_KEY in your shell (keep it in your secrets store) so their secrets are not sealed under the default key.\n"
    );
    return 2;
  }
  if (!(await clearLastRun())) return 2;
  if (!(await portIsFree())) {
    process.stderr.write(
      `Something is already listening on ${String(port)}. Stop it, or pass --port.\n`
    );
    return 2;
  }

  const operator = telegramOperator({
    readEnv: (name) => caller[name],
    fetch,
  });
  let bot: Awaited<ReturnType<typeof operator.identity>>;
  try {
    bot = await operator.identity();
  } catch (cause) {
    process.stderr.write(
      cause instanceof BotApiError && cause.kind === "unauthorized"
        ? "Telegram refused the bot token. Check TELEGRAM_BOT_TOKEN.\n"
        : "Could not reach Telegram. Check this machine's connection.\n"
    );
    return 1;
  }

  const name = controlPlane.product.name;
  say(`Getting ${name} ready on this machine:`);
  say("  database...");
  // Its own folder and its own port, whatever else this machine runs.
  const postgres = startLocalPostgres({
    dataDirectory: postgresDirectory,
    environment: { ...caller, LC_ALL: "C" },
  });
  const databaseEnvironment: NodeJS.ProcessEnv = {
    ...serverEnvironmentFrom(caller),
    DATABASE_URL: postgres.url,
    DATABASE_URL_UNPOOLED: postgres.url,
    WORKFLOW_POSTGRES_URL: postgres.url,
    EVE_TELEMETRY_DISABLED: "1",
    NODE_ENV: "development",
  };

  let server: ChildProcess | undefined;
  let web: ChildProcess | undefined;
  try {
    run(
      "migrations",
      bin("drizzle-kit"),
      ["migrate", "--config", "db/drizzle.config.ts"],
      databaseEnvironment
    );
    run("sessions", bin("bootstrap"), [], databaseEnvironment);
    if (buildIsCurrent()) {
      say("  the build is current");
    } else {
      run("build", bin("eve"), ["build"], {
        ...databaseEnvironment,
        ...buildHeap,
      });
    }

    const transcoder = caller.FFMPEG_PATH ?? "ffmpeg";
    if (spawnSync(transcoder, ["-version"], { stdio: "ignore" }).status !== 0) {
      say(
        "  no ffmpeg found, so a voice note gets an honest note instead of an answer: brew install ffmpeg"
      );
    }

    const listed = parseInternalSubjects(caller.INTERNAL_SUBJECTS);
    for (const issue of listed.issues) say(`  ${issue}`);
    const listedOnTelegram = new Set(
      listed.subjects
        .filter((subject) => subject.channel === "telegram")
        .map((subject) => subject.externalId)
    );

    // The Chromium this machine has, so the bot can browse, draw its cards and send a page as
    // pictures where no link of ours opens on a phone (decision LK2). Set CHROMIUM_PATH to pick.
    const chromium = findChromium(caller);
    const chromiumSetting: Record<string, string> = {};
    if (chromium === undefined) {
      say(
        "  no Chromium found, so no browsing, cards or page pictures: pnpm exec playwright-core install chromium"
      );
    } else {
      chromiumSetting.CHROMIUM_PATH = chromium;
    }

    const serverEnvironment: NodeJS.ProcessEnv = {
      ...databaseEnvironment,
      BLOB_LOCAL_DIR:
        caller.BLOB_LOCAL_DIR ?? join(localDirectory, "attachments"),
      ...chromiumSetting,
      // The caller's own overrides where it sets them, and this run's place either way (PT3).
      CONTROL_PLANE_OVERRIDES: overridesForRun(
        caller.CONTROL_PLANE_OVERRIDES,
        controlPlane
      ),
      HOST: "127.0.0.1",
      PORT: String(port),
      WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
      WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "12",
      WORKFLOW_POSTGRES_MAX_POOL_SIZE: "14",
    };

    // The web app beside the agent (RH4), started first so the agent is told it is there only
    // once it answers: a link to a page nobody serves is a dead link.
    if (values.web && !values["no-web"]) {
      const prepared = webAppEnvironment({
        caller,
        agent: serverEnvironment,
        agentOrigin: origin,
        port: webPort,
      });
      if ("missing" in prepared) {
        say(
          `  no web app: set ${prepared.missing.join(" and ")} explicitly first, so the memory page, the vault and /trust stay off (docs/deployment.md)`
        );
      } else {
        if (webBuildIsCurrent(repositoryRoot, origin)) {
          say("  the web app's build is current");
        } else {
          say("  web app build (a few minutes the first time)...");
          buildWebApp({
            root: repositoryRoot,
            agentOrigin: origin,
            environment: caller,
          });
        }
        say("  web app...");
        const started = startWebApp({
          root: repositoryRoot,
          port: webPort,
          environment: prepared.environment,
        });
        web = started;
        if (await webAppIsHealthy(started, webOrigin)) {
          serverEnvironment.WEB_APP_ORIGIN = webOrigin;
        } else {
          say(
            "  the web app did not come up (see above), so its pages stay off and the bot runs without them"
          );
          await stopped(started);
          web = undefined;
        }
      }
    } else if (missingWebAppSecrets(caller).length === 0 && !values["no-web"]) {
      say(
        "  no web app: with no public address its pages would open for nobody (pnpm dev:telegram:tunnel runs it)"
      );
    }

    say("  server...");
    const serving = spawn(process.execPath, [".output/server/index.mjs"], {
      cwd: repositoryRoot,
      // In a group of its own, so a Ctrl-C reaches this first and things stop in order.
      detached: true,
      env: serverEnvironment,
      stdio: ["ignore", "inherit", "inherit"],
    });
    server = serving;
    if (serving.pid !== undefined) {
      writeRunRecord({
        serverPid: serving.pid,
        startedPostgres: postgres.started,
        webPid: web?.pid,
        pollerPid: process.pid,
      });
    }
    if (!(await serverIsHealthy(serving))) {
      throw new Error("The server did not come up. See above.");
    }

    const username = bot.username ?? bot.first_name;
    const reach = publicOriginsOf({
      application: caller.BETTER_AUTH_URL,
      files: caller.PUBLIC_FILES_ORIGIN,
      production: false,
      behindIngress: caller.LIVE_TUNNEL !== undefined,
      webServed: serverEnvironment.WEB_APP_ORIGIN !== undefined,
      ownTls: caller.INGRESS_EDGE === "own",
    });
    say();
    say(
      reach.app === undefined
        ? `${name} is running, with no public URL.`
        : `${name} is running, at ${reach.app}.`
    );
    say();
    say(`  Bot      https://t.me/${username}`);
    say(`  Server   ${origin} (healthy)`);
    if (serverEnvironment.WEB_APP_ORIGIN !== undefined) {
      say(`  Web app  ${webOrigin} (healthy)`);
    }
    say("  Polling  on");
    say();
    say("Which links reach a phone:");
    for (const line of reachLines({
      ...reach,
      linksDieOnRestart:
        reach.app !== undefined && isEphemeralOrigin(reach.app),
    })) {
      say(`  ${line}`);
    }
    say();
    say("On your phone:");
    if (listedOnTelegram.size === 0) {
      say("  1. Open the link above and press Start.");
      say(
        "  2. This terminal shows your Telegram id and the line to add. The chat never does. Export it in your shell (.env.local does not set it), then press Ctrl-C and run pnpm dev:telegram again."
      );
      say(
        "  3. Send /start, tap to consent, share your number, and talk to it."
      );
    } else {
      say("  1. Open the link above and send /start.");
      say("  2. Tap to consent, share your number, and talk to it.");
    }
    say(
      "  Send it a photo, a PDF or a voice note. Say stop to withdraw, and /start to come back."
    );
    say();
    say(`Once only, to set the bot's profile: pnpm ctl telegram setup`);
    say("Ctrl-C here, or closing this terminal, stops everything.");
    say();

    const stop = new AbortController();
    // Closing the terminal is a SIGHUP, and everything this started outlives it otherwise.
    // A second press means now, and nothing is left running behind it.
    onStopSignals(["SIGINT", "SIGTERM", "SIGHUP"], {
      first: () => {
        stop.abort();
      },
      again: () => {
        serving.kill("SIGKILL");
        web?.kill("SIGKILL");
        postgres.stop();
        rmSync(runRecordFile, { force: true });
        process.exit(130);
      },
    });
    serving.once("exit", () => {
      if (!stop.signal.aborted) {
        say("The server stopped, so this is stopping too.");
        stop.abort();
      }
    });

    const end = await pollTelegramUpdates({
      operator,
      forwardTo: `${origin}/webhooks/telegram`,
      secret: caller.TELEGRAM_WEBHOOK_SECRET_TOKEN ?? "",
      offsetFile: values["offset-file"],
      signal: stop.signal,
      fetch,
      print: say,
      listedSenders: listedOnTelegram,
      botToken: caller.TELEGRAM_BOT_TOKEN,
      onUnlistedSender: (id) => {
        for (const line of unlistedSenderNotice(id, listedOnTelegram))
          say(line);
      },
    });
    return end === "stopped" && serving.exitCode === null ? 0 : 1;
  } finally {
    if (server) await stopped(server);
    if (web) await stopped(web);
    postgres.stop();
    rmSync(runRecordFile, { force: true });
  }
}

// With the terminal gone, a write has nowhere to go, and that must not stop the clean-up.
for (const output of [process.stdout, process.stderr]) {
  output.on("error", () => undefined);
}

try {
  process.exitCode = await main();
} catch (cause) {
  process.stderr.write(
    `${cause instanceof Error ? cause.message : "It stopped unexpectedly."}\n`
  );
  process.exitCode = 1;
}
