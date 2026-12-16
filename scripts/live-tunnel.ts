/**
 * `pnpm dev:telegram:tunnel`: `pnpm dev:telegram`, with every link the bot sends reachable from a
 * phone (decisions CB4, LK5, RH1 and RH2). It starts the development ingress
 * (`scripts/lib/live-gate.ts`), which passes the route table in `scripts/lib/ingress/routes.ts`
 * and nothing else, points the way in at the ingress and never at the server, and runs
 * `pnpm dev:telegram` with that https address as the public origin and the web app beside the
 * agent. Off unless you turn it on, one of four ways:
 *
 *   --via cloudflared                        a quick tunnel, no account. Its name is new on every
 *                                            start, so links sent before a restart stop opening,
 *                                            and no sign-in can return to it
 *   --via cloudflared --hostname t.<domain>  a named tunnel (`cloudflared tunnel create <name>`
 *                                            and `cloudflared tunnel route dns <name> t.<domain>`
 *                                            once): one name, so links last and Google's and
 *                                            Microsoft's returns can be registered for it
 *   --via tailscale                          Tailscale Funnel, on this machine's own *.ts.net name
 *   --via edge --hostname t.<domain> --listen 10.88.0.2
 *                                            the droplet edge (`deploy/edge/`): our own Caddy holds
 *                                            TLS and reaches this ingress over WireGuard, so the
 *                                            vault opens too
 *
 *   LIVE_TUNNEL=cloudflared and LIVE_TUNNEL_HOSTNAME=t.<domain> in .env.local do the same as the
 *   flags. ngrok works as a quick tunnel (--via ngrok).
 *
 * Behind a vendor's edge (cloudflared, ngrok, Funnel until someone checks it) that vendor can read
 * what passes, so it is for the operator's own accounts and made-up data, and the vault stays
 * closed there. It never runs on a server (it refuses NODE_ENV=production). Ctrl-C stops the bot,
 * the way in and the ingress, in that order.
 *
 *   [--port 4310] [--gate-port 4319] [--tunnel <name>] [--rebuild] [--no-web]
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { publicOriginsOf } from "../core/net/origin.ts";
import { startIngress } from "./lib/live-gate";
import {
  edgeOf,
  fixedOriginOf,
  funnelOriginIn,
  linksDieOnRestart,
  publicOriginIn,
  tunnelChoice,
  tunnelCommand,
  tunnelModeOf,
} from "./lib/ingress/tunnel";
import type { TunnelMode } from "./lib/ingress/tunnel";
import { missingWebAppSecrets } from "./lib/web-app";
import { reachLines } from "./ctl/reach";
import { onStopSignals } from "./lib/stop-signals";
import { processEnvironment } from "../shared/environment/process.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

const { values } = parseArgs({
  options: {
    via: { type: "string" },
    hostname: { type: "string" },
    tunnel: { type: "string" },
    listen: { type: "string" },
    port: { type: "string", default: "4310" },
    "gate-port": { type: "string", default: "4319" },
    rebuild: { type: "boolean", default: false },
    "no-web": { type: "boolean", default: false },
  },
});

const caller = processEnvironment();

function say(line = "") {
  process.stdout.write(`${line}\n`);
}

/** The binary for a way in. A path in LIVE_TUNNEL_BIN wins, for one that is not on PATH. */
function binaryOf(mode: TunnelMode) {
  return caller.LIVE_TUNNEL_BIN ?? mode.vendor;
}

/** A quick tunnel's address, from what it prints. Its log is never printed. */
function addressPrinted(child: ChildProcess, vendor: "cloudflared" | "ngrok") {
  return new Promise<string>((resolve, reject) => {
    let heard = "";
    const listen = (chunk: Buffer) => {
      heard = `${heard}${chunk.toString("utf8")}`.slice(-16_384);
      const found = publicOriginIn(vendor, heard);
      if (found) resolve(found);
    };
    child.stdout?.on("data", listen);
    child.stderr?.on("data", listen);
    child.once("exit", (code) => {
      reject(
        new Error(
          `${vendor} stopped before it gave an address (exit ${String(code)}).`
        )
      );
    });
    setTimeout(() => {
      reject(new Error(`${vendor} gave no address within 30 s.`));
    }, 30_000).unref();
  });
}

/** This machine's Funnel name, from Tailscale itself. */
function funnelAddress(binary: string) {
  const status = spawnSync(binary, ["status", "--json"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const origin =
    status.status === 0 ? funnelOriginIn(status.stdout) : undefined;
  if (origin === undefined) {
    throw new Error(
      "Tailscale gave no *.ts.net name for this machine. Log in with `tailscale up`, and turn Funnel on for this tailnet."
    );
  }
  return origin;
}

async function main() {
  const vendor = tunnelChoice(values.via ?? caller.LIVE_TUNNEL);
  if (vendor === "off") {
    say("No way in is turned on, and nothing was opened.");
    say(
      "Turn one on with --via cloudflared (or ngrok, tailscale or edge), or LIVE_TUNNEL in .env.local."
    );
    process.exitCode = 1;
    return;
  }
  if (caller.NODE_ENV === "production") {
    say("The tunnel is for local testing, and never runs in production.");
    process.exitCode = 1;
    return;
  }
  const mode = tunnelModeOf({
    via: vendor,
    hostname: values.hostname ?? caller.LIVE_TUNNEL_HOSTNAME,
    tunnel: values.tunnel ?? caller.LIVE_TUNNEL_NAME,
    listen: values.listen ?? caller.LIVE_TUNNEL_LISTEN,
  });
  if ("refused" in mode) {
    say(mode.refused);
    process.exitCode = 1;
    return;
  }
  const port = Number(values.port);
  const gatePort = Number(values["gate-port"]);
  const webPort = port + 1;
  const missing = missingWebAppSecrets(caller);
  const withWeb = !values["no-web"] && missing.length === 0;
  if (!values["no-web"] && missing.length > 0) {
    say(
      `  the web app (memory page, vault, /trust) stays off: set ${missing.join(" and ")} explicitly first (docs/deployment.md)`
    );
  }

  const ingress = await startIngress({
    port: gatePort,
    listen: mode.kind === "edge" ? mode.listen : undefined,
    agent: { host: "127.0.0.1", port },
    web: withWeb ? { host: "127.0.0.1", port: webPort } : undefined,
    edge: edgeOf(mode),
  });
  say(
    `  ingress on ${ingress.host}:${String(ingress.port)}, passing the route table and nothing else${withWeb ? ", the web app's pages included" : ""}`
  );

  /** What this started, to stop in order. */
  interface Started {
    tunnel?: ChildProcess;
    bot?: ChildProcess;
  }
  const children: Started = {};
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    children.bot?.kill("SIGINT");
    children.tunnel?.kill("SIGTERM");
    await ingress.close();
  };
  onStopSignals(["SIGINT", "SIGTERM", "SIGHUP"], {
    first: () => {
      void stop();
    },
    again: () => {
      children.bot?.kill("SIGKILL");
      children.tunnel?.kill("SIGKILL");
      process.exit(130);
    },
  });

  const origin = await (async () => {
    const args = tunnelCommand(mode, ingress.port);
    if (args !== undefined) {
      const binary = binaryOf(mode);
      const started = spawn(binary, args, {
        cwd: repositoryRoot,
        stdio: ["ignore", "pipe", "pipe"],
      });
      children.tunnel = started;
      started.once("error", () => {
        say(
          `Could not start ${binary}. Install it (brew install ${mode.vendor}) or set LIVE_TUNNEL_BIN.`
        );
        void stop().then(() => process.exit(1));
      });
      // The vendor's log is never printed: it can hold the address and nothing more of use.
      started.stdout.resume();
      started.stderr.resume();
      if (mode.kind === "quick") return addressPrinted(started, mode.vendor);
      if (mode.kind === "funnel") return funnelAddress(binaryOf(mode));
    }
    const fixed = fixedOriginOf(mode);
    if (fixed === undefined) throw new Error("This way in gives no address.");
    return fixed;
  })().catch(async (cause: unknown) => {
    await stop();
    throw cause;
  });

  const edge = edgeOf(mode);
  say(`  way in: ${mode.kind}, at ${origin}`);
  if (edge === "vendor") {
    say(
      "  the way in's vendor can read what passes: the operator's own accounts and made-up data only, and the vault stays closed"
    );
  }
  const origins = publicOriginsOf({
    application: origin,
    files: caller.PUBLIC_FILES_ORIGIN,
    production: false,
    behindIngress: true,
    webServed: withWeb,
    ownTls: edge === "own",
  });
  for (const line of reachLines({
    ...origins,
    linksDieOnRestart: linksDieOnRestart(mode),
  })) {
    say(`  ${line}`);
  }

  const bot = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--import",
      "./shared/environment/load-env.ts",
      "scripts/dev-telegram.ts",
      "--port",
      String(port),
      ...(values.rebuild ? ["--rebuild"] : []),
      ...(withWeb ? ["--web"] : ["--no-web"]),
    ],
    {
      cwd: repositoryRoot,
      env: {
        ...caller,
        BETTER_AUTH_URL: origin,
        // The server's calls to itself stay on this machine; the ingress would refuse them.
        EVE_NEXT_PRODUCTION_ORIGIN: `http://127.0.0.1:${String(port)}`,
        // Behind the ingress, which passes the web app's pages only when it runs beside the
        // agent, and the vault only behind our own TLS (RH3).
        LIVE_TUNNEL: mode.vendor,
        INGRESS_EDGE: edge,
      },
      stdio: "inherit",
    }
  );
  children.bot = bot;
  await new Promise<void>((resolve) => {
    bot.once("exit", () => {
      resolve();
    });
  });
  await stop();
}

await main().catch((cause: unknown) => {
  say(cause instanceof Error ? cause.message : "The tunnel did not start.");
  process.exitCode = 1;
});
