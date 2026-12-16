/**
 * `pnpm test:e2e-reach`: every kind of link we send, opened the way a phone opens it, through the
 * development ingress in front of a real agent and the real web app beside it (decisions RH1 to
 * RH4, RH8). A copy of this tree is built (`eve build` and `next build`), so nothing here touches a
 * build anyone else is running, with a real Postgres and the made-up keys a development run has.
 *
 *   pnpm test:e2e-reach                       everything, in a scratch copy of the tree
 *   pnpm test:e2e-reach --keep                and leaves its built copy, for --tree
 *   pnpm test:e2e-reach --tree <dir>          on a copy built before, which it leaves in place
 *   pnpm test:e2e-reach --source <dir>        copy and build that tree rather than this one
 *   pnpm test:e2e-reach --port-base 53100     the agent there, Postgres and the rest after it
 *   pnpm test:e2e-reach --caddy <path>        the droplet edge's own Caddyfile in front too
 *   pnpm test:e2e-reach --quick-tunnel        and from outside, through a Cloudflare quick tunnel
 *                                             (needs cloudflared, or LIVE_TUNNEL_BIN)
 *   pnpm test:e2e-reach --public-url https://t.<domain>   the doctor's check of a hosted name
 *
 * It sends nothing to anyone: no channel is configured, and the quick tunnel carries only this
 * run's made-up requests. What it cannot say: anything about a real host, which needs
 * `--public-url`, or a real phone's browser.
 */
import { spawn } from "node:child_process";
import { Resolver } from "node:dns";
import { request as httpsRequest } from "node:https";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import controlPlane from "../config/control-plane.ts";
import { connectDatabase } from "../db/connect.ts";
import { confirmByCode } from "../db/services/confirmations.ts";
import { mintWebGrant } from "../db/services/web-grants.ts";
import { probeReach } from "./ctl/reach.ts";
import { publicOriginIn, tunnelCommand } from "./lib/ingress/tunnel.ts";
import { startIngress } from "./lib/live-gate.ts";
import type { Ingress } from "./lib/live-gate.ts";
import {
  buildAgent,
  migrate,
  migrationForTheTree,
  prepareTree,
} from "./lib/scratch-tree.ts";
import { buildWebApp, startWebApp, webAppEnvironment } from "./lib/web-app.ts";
import { startLocalPostgres } from "./local-postgres.ts";
import { localOverrides } from "./telegram/local-run.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { laneTally } from "./lib/lane-record.ts";
import { laneAttestations } from "./lib/lane-attestations.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const caller = processEnvironment();
const argv = process.argv.slice(2);
const flag = (name: string) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
const portBase = Number(flag("--port-base") ?? "53100");
const agentPort = portBase;
const pgPort = portBase + 1;
const webPort = portBase + 2;
const vendorIngressPort = portBase + 3;
const ownIngressPort = portBase + 4;
const edgePort = portBase + 5;
const database = "agent_e2e_reach";
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
const agentUrl = `http://127.0.0.1:${String(agentPort)}`;
const webUrl = `http://127.0.0.1:${String(webPort)}`;
/** The public name links are built on, standing in for `t.<domain>`. */
const publicOrigin = "https://reach-e2e.example";
const builtTree = flag("--tree");
const source = flag("--source") ?? repositoryRoot;
const keepTree = argv.includes("--keep");
const caddyPath = flag("--caddy") ?? caller.CADDY_PATH;
const quickTunnel = argv.includes("--quick-tunnel");
const deployedHost = flag("--public-url");

const results: { name: string; passed: boolean; detail?: string }[] = [];

/** A random one-time token's shape: 32 bytes in base64url. */
const token = () => randomBytes(32).toString("base64url");

/** What a failed name lookup says, which a retry reads. */
const lookupErrorSchema = z.looseObject({ code: z.string().optional() });

function check(condition: boolean, what: string) {
  if (!condition) throw new Error(what);
}

async function scenario(name: string, run: () => Promise<void>) {
  const startedAt = Date.now();
  try {
    await run();
    results.push({ name, passed: true });
    console.log(`PASS ${name} (${String(Date.now() - startedAt)} ms)`);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unexpected";
    results.push({ name, passed: false, detail });
    console.log(`FAIL ${name}: ${detail}`);
  }
}

interface Running {
  readonly child: ChildProcess;
  readonly log: string[];
}

function started(child: ChildProcess): Running {
  const log: string[] = [];
  child.stdout?.on("data", (chunk: Buffer) => log.push(chunk.toString("utf8")));
  child.stderr?.on("data", (chunk: Buffer) => log.push(chunk.toString("utf8")));
  return { child, log };
}

async function healthy(url: string, running: Running) {
  const deadline = Date.now() + 90_000;
  /* oxlint-disable eslint/no-await-in-loop -- A readiness probe finishes before the next one starts. */
  while (Date.now() < deadline) {
    if (running.child.exitCode !== null) {
      throw new Error(`It exited: ${running.log.join("").slice(-2000)}`);
    }
    const ok = await fetch(url).then(
      (answer) => answer.ok,
      () => false
    );
    if (ok) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 250);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(
    `${url} never answered: ${running.log.join("").slice(-2000)}`
  );
}

/**
 * A fetch that resolves names through a public resolver, never this machine's cache: a quick
 * tunnel's new name asked for a moment too early is remembered as missing for a long while.
 */
function freshFetch(): (
  input: string,
  init?: RequestInit
) => Promise<Response> {
  const resolver = new Resolver();
  resolver.setServers(["1.1.1.1", "8.8.8.8"]);
  return (input, init = {}) =>
    new Promise<Response>((resolve, reject) => {
      const url = new URL(input);
      const outgoing = httpsRequest(
        url,
        {
          method: init.method ?? "GET",
          // Node asks for every address at once (`all`) where it races IPv4 and IPv6.
          lookup: (hostname, options, done) => {
            resolver.resolve4(hostname, (failed, addresses) => {
              if (failed !== null) {
                done(failed, "", 4);
                return;
              }
              const address = addresses[0] ?? "";
              if (options.all === true) {
                done(null, [{ address, family: 4 }]);
              } else {
                done(null, address, 4);
              }
            });
          },
          signal: init.signal ?? undefined,
        },
        (answer) => {
          const chunks: Buffer[] = [];
          answer.on("data", (chunk: Buffer) => chunks.push(chunk));
          answer.on("end", () => {
            const headers = new Headers();
            for (const [name, value] of Object.entries(answer.headers)) {
              if (value !== undefined) {
                headers.set(
                  name,
                  Array.isArray(value) ? value.join(", ") : value
                );
              }
            }
            const status = answer.statusCode ?? 502;
            resolve(
              new Response(
                status === 204 || status === 304 ? null : Buffer.concat(chunks),
                { status, headers }
              )
            );
          });
        }
      );
      outgoing.on("error", reject);
      outgoing.end();
    });
}

/** An answer, with its body read, so nothing is left open. */
async function asked(url: string, init: RequestInit = {}) {
  const answer = await fetch(url, { redirect: "manual", ...init });
  const body = await answer.text();
  return { status: answer.status, body, headers: answer.headers };
}

const isEmpty404 = (answer: { status: number; body: string }) =>
  answer.status === 404 && answer.body.length === 0;

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), "e2e-reach-"));
  console.log(`logs in ${scratch}`);
  const base: NodeJS.ProcessEnv = {
    // The hosted guard through this run's relay, on the run's own key, and no operator lines (LHG2, DLN3).
    ...(await ownGuardEnv(caller)),
    PATH: caller.PATH,
    HOME: caller.HOME,
    TMPDIR: caller.TMPDIR,
    LC_ALL: "C",
    NODE_ENV: "development",
  };
  const processes: Running[] = [];
  const ingresses: Ingress[] = [];
  const postgres = startLocalPostgres({
    port: pgPort,
    database,
    dataDirectory: join(scratch, "pg"),
    environment: base,
  });
  // A copy that cannot be made still stops this run's own Postgres, which would hold its port for
  // the next run (the v0.33.39 gate's copies left theirs listening when they threw, RGR1).
  let tree: string;
  try {
    tree = builtTree ?? prepareTree(source, scratch, repositoryRoot);
  } catch (cause) {
    postgres.stop();
    throw cause;
  }
  const connection = connectDatabase(databaseUrl);
  try {
    const databaseEnv: NodeJS.ProcessEnv = {
      ...base,
      EVE_TELEMETRY_DISABLED: "1",
      DATABASE_URL: databaseUrl,
      DATABASE_URL_UNPOOLED: databaseUrl,
      WORKFLOW_POSTGRES_URL: databaseUrl,
    };
    if (!builtTree) {
      console.log("building a copy of the tree: the agent, then the web app");
      if (migrationForTheTree(tree, databaseEnv)) {
        console.log(
          "  the schema holds tables no migration makes yet; a migration for this copy only"
        );
      }
      buildAgent(tree, databaseEnv);
      buildWebApp({ root: tree, agentOrigin: agentUrl, environment: base });
    }
    migrate(tree, databaseEnv);

    // The two secrets a development run must set before the web app starts beside it (RH4).
    const secrets = {
      BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
      SECRET_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    };
    const agentEnv: NodeJS.ProcessEnv = {
      ...databaseEnv,
      ...secrets,
      BETTER_AUTH_URL: publicOrigin,
      EVE_NEXT_PRODUCTION_ORIGIN: agentUrl,
      WORKFLOW_LOCAL_BASE_URL: agentUrl,
      LIVE_TUNNEL: "cloudflared",
      INGRESS_EDGE: "vendor",
      HOST: "127.0.0.1",
      PORT: String(agentPort),
      EVE_SCHEDULES_DISABLED: "1",
      MESSAGING_SWEEP_SECRET: "e2e-reach-sweep-secret",
      // The markets `pnpm dev:telegram` opens at internal, and iMessage on one of them with
      // made-up keys, so a forged webhook meets the real signature check (R-15).
      CONTROL_PLANE_OVERRIDES: JSON.stringify({
        ...laneAttestations(),
        ...z
          .record(z.string(), z.unknown())
          .parse(JSON.parse(localOverrides(controlPlane))),
        "markets.us.status": "internal",
        "markets.us.channels.imessage.enabled": true,
      }),
      LINQ_API_KEY: "e2e-reach-linq-key-not-real",
      LINQ_WEBHOOK_SECRET: `whsec_${randomBytes(24).toString("base64")}`,
      WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
      WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "12",
      WORKFLOW_POSTGRES_MAX_POOL_SIZE: "14",
    };

    // The web app first, exactly as `pnpm dev:telegram --web` starts it, and the agent told it is
    // there once it answers.
    const prepared = webAppEnvironment({
      caller: secrets,
      agent: agentEnv,
      agentOrigin: agentUrl,
      port: webPort,
    });
    if ("missing" in prepared) throw new Error("The secrets were not taken.");
    const web = started(
      startWebApp({
        root: tree,
        port: webPort,
        environment: prepared.environment,
        output: "pipe",
      })
    );
    processes.push(web);
    await healthy(`${webUrl}/healthz`, web);
    agentEnv.WEB_APP_ORIGIN = webUrl;
    const agent = started(
      spawn(process.execPath, [".output/server/index.mjs"], {
        cwd: tree,
        env: agentEnv,
        stdio: ["ignore", "pipe", "pipe"],
      })
    );
    processes.push(agent);
    await healthy(`${agentUrl}/eve/v1/health`, agent);

    const upstreams = {
      agent: { host: "127.0.0.1", port: agentPort },
      web: { host: "127.0.0.1", port: webPort },
    };
    const vendor = await startIngress({
      port: vendorIngressPort,
      ...upstreams,
      edge: "vendor",
    });
    const own = await startIngress({
      port: ownIngressPort,
      ...upstreams,
      edge: "own",
    });
    ingresses.push(vendor, own);
    const phone = `http://127.0.0.1:${String(vendor.port)}`;
    const ours = `http://127.0.0.1:${String(own.port)}`;

    await scenario(
      "every kind of link reaches the half of the app that serves it, through the ingress",
      async () => {
        const health = await asked(`${phone}/eve/v1/health`);
        check(health.status === 200, `the agent: ${String(health.status)}`);
        const trust = await asked(`${phone}/trust`);
        check(
          trust.status === 200 && trust.body.includes("<html"),
          `the web app's /trust: ${String(trust.status)}`
        );
        const root = await asked(`${phone}/`);
        check(
          [200, 307, 308].includes(root.status),
          `the root goes to /trust: ${String(root.status)}`
        );
        const asset = /\/_next\/static\/[^"']+\.(?:js|css)/u.exec(
          trust.body
        )?.[0];
        check(asset !== undefined, "the page names its own scripts");
        const loaded = await asked(`${phone}${asset ?? ""}`);
        check(
          loaded.status === 200,
          `its scripts load: ${String(loaded.status)}`
        );
        const font = await asked(`${phone}/fonts/vault-variable.woff2`);
        check(font.status === 200, `its fonts load: ${String(font.status)}`);
        // Our own pages for a link that is no good: answered by the agent, never the ingress's
        // empty 404, so a phone gets a page that says so.
        for (const path of [
          `/files/${token()}`,
          `/connect/link/${token()}`,
          `/rights/export/${token()}`,
          `/live/${token()}`,
        ]) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time, so each is its own.
          const answer = await asked(`${phone}${path}`);
          check(
            !isEmpty404(answer) && answer.status < 500,
            `${path.split("/")[1] ?? ""}: the agent answers ${String(answer.status)}`
          );
        }
        const back = await asked(
          `${phone}/connect/google/callback?state=${token()}&code=x`
        );
        check(
          back.status === 410 && back.body.includes("<html"),
          `Google's return reaches the agent, query and all: ${String(back.status)}`
        );
        const grant = await asked(`${phone}/grant/${token()}`);
        check(
          !isEmpty404(grant) && grant.status < 500,
          `a one-time link reaches the web app: ${String(grant.status)}`
        );
      }
    );

    await scenario(
      "the memory page opens through the ingress, from a one-time link, with the agent's own keys (GAP-02)",
      async () => {
        const userId = `e2e-reach-${randomBytes(4).toString("hex")}`;
        await connection.database.execute(
          `insert into "user" (id, name, email, "createdAt", "updatedAt") values ('${userId}', 'Messaging user', '${userId}@channel.invalid', now(), now())`
        );
        await connection.database.execute(
          `insert into channel_identities (channel, external_id, user_id, market, phone_e164, method) values ('telegram', '${userId}', '${userId}', 'in', '+919876543216', 'channel_sender')`
        );
        const { token: grantToken } = await mintWebGrant(connection.database, {
          userId,
          target: "/memory",
          now: Date.now(),
        });
        const landing = await asked(`${phone}/grant/${grantToken}`);
        check(
          landing.status === 200 &&
            landing.body.includes(`/grant/${grantToken}/open`),
          `the link's page opens with its button: ${String(landing.status)}`
        );
        const opened = await fetch(`${phone}/grant/${grantToken}/open`, {
          method: "POST",
          redirect: "manual",
          headers: { origin: publicOrigin },
        });
        await opened.body?.cancel();
        check(
          opened.status === 303 && opened.headers.get("location") === "/memory",
          `the button opens the memory page: ${String(opened.status)} ${opened.headers.get("location") ?? ""}`
        );
        const cookie = opened.headers
          .getSetCookie()
          .map((value) => value.split(";")[0])
          .join("; ");
        const code =
          /oi_confirm_code=(?<code>\d{6})/u.exec(cookie)?.groups?.code ?? "";
        check(code !== "", "the button leaves this browser its code");
        const confirmed = await confirmByCode(connection.database, {
          userId,
          code,
          now: new Date(),
        });
        check(
          confirmed.outcome === "confirmed",
          "the code from their chat confirms it"
        );
        const memory = await asked(`${phone}/memory`, { headers: { cookie } });
        check(
          memory.status === 200 && memory.body.includes("<html"),
          `the memory page opens: ${String(memory.status)}`
        );
      }
    );

    await scenario(
      "the vault stays closed behind a vendor's edge and opens behind our own TLS",
      async () => {
        for (const path of [
          "/vault",
          "/vault/confirm",
          "/api/trpc/vault.create",
        ]) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time.
          const closed = await asked(`${phone}${path}`);
          check(isEmpty404(closed), `${path} is refused at the ingress`);
        }
        // Where a spent link or an ended session lands, which takes nothing in (AF8).
        const runOut = await asked(`${phone}/vault/expired`);
        check(
          runOut.status === 200,
          `behind a vendor's edge the link-run-out page answers: ${String(runOut.status)}`
        );
        const open = await asked(`${ours}/vault`);
        check(
          !isEmpty404(open) && open.status < 500,
          `behind our own TLS the web app answers /vault: ${String(open.status)}`
        );
        const expired = await asked(`${ours}/vault/expired`);
        check(
          expired.status === 200,
          `and its pages: ${String(expired.status)}`
        );
      }
    );

    await scenario(
      "everything outside the route table is an empty 404, and a body over a route's cap too (R-13)",
      async () => {
        for (const [method, path] of [
          ["GET", "/ops"],
          ["GET", "/ops/login"],
          ["POST", "/ops/session"],
          ["GET", "/api/auth/session"],
          ["GET", "/api/link?attempt=x"],
          ["GET", "/healthz"],
          ["POST", "/internal/messaging/sweep"],
          ["POST", "/internal/live/sweep"],
          ["GET", "/eve/v1/info"],
          ["POST", "/eve/v1/session"],
          ["POST", "/.well-known/workflow/v1/flow"],
          ["GET", "/record/adapters"],
          ["POST", "/webhooks/telegram"],
          ["GET", "/.env"],
          ["GET", "/wp-login.php"],
        ] as const) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time.
          const answer = await asked(`${phone}${path}`, { method });
          check(
            isEmpty404(answer),
            `${method} ${path}: ${String(answer.status)}`
          );
        }
        const big = await asked(`${phone}/files/${token()}/share`, {
          method: "POST",
          body: "x".repeat(2048),
        });
        check(isEmpty404(big), "a share with a 2 KB body is refused");
      }
    );

    await scenario(
      "1,000 random tokens on our link routes give nothing away (R-12)",
      async () => {
        const kinds = ["/files/", "/grant/", "/live/", "/connect/link/"];
        // A made file and a connect link say it is gone. A live view's page and a one-time
        // link's page are inert by design (BW12): the same page for any token, read nothing,
        // spend nothing, so they cannot be asked whether a token is good.
        const inert = new Set(["/grant/", "/live/"]);
        const bodies = new Map<string, Set<string>>();
        const statuses = new Map<number, number>();
        const times: number[] = [];
        for (let batch = 0; batch < 20; batch += 1) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- Fifty at a time, so the run is gentle.
          const answers = await Promise.all(
            Array.from({ length: 50 }, async (_, index) => {
              const kind = kinds[(batch * 50 + index) % kinds.length] ?? "";
              const random = token();
              const at = performance.now();
              const answer = await fetch(`${phone}${kind}${random}`, {
                redirect: "manual",
              });
              // The token and each response's own nonce are all that may differ. Since RAP7 the
              // one-time link's page is drawn under a nonce of its own, which the framework writes
              // into its page data as well as on its script tags, so the nonce its policy names is
              // taken out wherever it stands.
              const nonce = /'nonce-([^']+)'/u.exec(
                answer.headers.get("content-security-policy") ?? ""
              )?.[1];
              const text = await answer.text();
              const body = (
                nonce === undefined ? text : text.replaceAll(nonce, "N")
              )
                .replaceAll(random, "TOKEN")
                .replaceAll(/nonce-[A-Za-z0-9+/=_-]+/gu, "nonce-N")
                .replaceAll(/nonce="[^"]*"/gu, 'nonce="N"');
              times.push(performance.now() - at);
              const seen = bodies.get(kind) ?? new Set<string>();
              seen.add(`${String(answer.status)} ${body}`);
              bodies.set(kind, seen);
              return { kind, status: answer.status };
            })
          );
          for (const { kind, status } of answers) {
            const good = inert.has(kind)
              ? status === 200
              : status === 404 || status === 410;
            if (good) statuses.set(status, (statuses.get(status) ?? 0) + 1);
          }
        }
        const total = [...statuses.values()].reduce((a, b) => a + b, 0);
        times.sort((a, b) => a - b);
        const p50 = times[Math.floor(times.length * 0.5)] ?? 0;
        const p99 = times[Math.floor(times.length * 0.99)] ?? 0;
        console.log(
          `  1,000 tokens: ${JSON.stringify(Object.fromEntries(statuses))}, p50 ${p50.toFixed(1)} ms, p99 ${p99.toFixed(1)} ms`
        );
        check(
          total === 1000,
          "every made file and connect link is 404 or 410, and every inert page is the inert page"
        );
        for (const kind of inert) {
          check(
            bodies.get(kind)?.size === 1,
            `${kind} answers the same page for every token: ${String(bodies.get(kind)?.size)} kinds`
          );
        }
      }
    );

    await scenario(
      "a forged iMessage webhook through the ingress is refused, and nothing is kept (R-15)",
      async () => {
        const before = await connection.database.execute(
          "select count(*)::int as n from conversation_messages"
        );
        const forged = await asked(
          `${phone}/webhooks/imessage?version=2026-02-03`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "webhook-id": "msg_forged",
              "webhook-signature": "v1,Zm9yZ2VkLXNpZ25hdHVyZQ==",
              "webhook-timestamp": String(Math.floor(Date.now() / 1000)),
            },
            body: JSON.stringify({
              event_type: "message.received",
              data: { from: "+15555550100", text: "hello" },
            }),
          }
        );
        check(
          forged.status === 401,
          `the signature check refuses it: ${String(forged.status)}`
        );
        const after = await connection.database.execute(
          "select count(*)::int as n from conversation_messages"
        );
        check(
          JSON.stringify(before.rows) === JSON.stringify(after.rows),
          "no message was kept"
        );
      }
    );

    await scenario(
      "the doctor's check from outside passes through the ingress (RH8)",
      async () => {
        const { lines, failed } = await probeReach(phone, fetch);
        for (const line of lines) console.log(`  ${line}`);
        check(
          !failed,
          "every required route answers, and the rest are refused"
        );
      }
    );

    const caddy =
      caddyPath ??
      ["/opt/homebrew/bin/caddy", "/usr/local/bin/caddy"].find((path) =>
        existsSync(path)
      );
    if (caddy === undefined) {
      console.log(
        "NOT RUN the droplet edge's Caddyfile in front: no Caddy here (--caddy <path>)"
      );
    } else {
      await scenario(
        "the droplet edge's own Caddyfile passes the table's paths to the ingress and refuses the rest",
        async () => {
          const edge = started(
            spawn(
              caddy,
              [
                "run",
                "--config",
                join(tree, "deploy/edge/Caddyfile"),
                "--adapter",
                "caddyfile",
              ],
              {
                cwd: scratch,
                env: {
                  ...base,
                  EDGE_HOST: `http://127.0.0.1:${String(edgePort)}`,
                  MAC_INGRESS: `127.0.0.1:${String(own.port)}`,
                  XDG_DATA_HOME: join(scratch, "caddy-data"),
                  XDG_CONFIG_HOME: join(scratch, "caddy-config"),
                },
                stdio: ["ignore", "pipe", "pipe"],
              }
            )
          );
          processes.push(edge);
          const front = `http://127.0.0.1:${String(edgePort)}`;
          await healthy(`${front}/eve/v1/health`, edge);
          const trust = await asked(`${front}/trust`);
          check(
            trust.status === 200,
            `/trust through the edge: ${String(trust.status)}`
          );
          const vault = await asked(`${front}/vault/expired`);
          check(
            vault.status === 200,
            `the vault behind our own TLS: ${String(vault.status)}`
          );
          const back = await asked(
            `${front}/connect/google/callback?state=${token()}&code=x`
          );
          check(back.status === 410, `Google's return: ${String(back.status)}`);
          for (const path of [
            "/ops",
            "/internal/messaging/sweep",
            "/eve/v1/info",
            "/api/auth/session",
          ]) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time.
            const answer = await asked(`${front}${path}`, {
              method: path.startsWith("/internal") ? "POST" : "GET",
            });
            check(
              answer.status === 404,
              `${path} is refused at the edge: ${String(answer.status)}`
            );
          }
        }
      );
    }

    if (!quickTunnel) {
      console.log(
        "NOT RUN from outside through a quick tunnel: pass --quick-tunnel"
      );
    } else {
      await scenario(
        "from outside, through a real Cloudflare quick tunnel to the ingress",
        async () => {
          const binary = caller.LIVE_TUNNEL_BIN ?? "cloudflared";
          const args =
            tunnelCommand(
              { kind: "quick", vendor: "cloudflared" },
              vendor.port
            ) ?? [];
          const tunnel = started(
            spawn(binary, args, {
              cwd: scratch,
              stdio: ["ignore", "pipe", "pipe"],
            })
          );
          processes.push(tunnel);
          const deadline = Date.now() + 45_000;
          let origin: string | undefined;
          /* oxlint-disable eslint/no-await-in-loop -- Waiting for the address. */
          while (origin === undefined && Date.now() < deadline) {
            if (tunnel.child.exitCode !== null) break;
            origin = publicOriginIn("cloudflared", tunnel.log.join(""));
            if (origin === undefined) {
              await new Promise((resolve) => {
                setTimeout(resolve, 250);
              });
            }
          }
          /* oxlint-enable eslint/no-await-in-loop */
          check(origin !== undefined, "the quick tunnel gave an address");
          const at = origin ?? "";
          // Asked before its connection registers, a new name is remembered as missing.
          const registeredBy = Date.now() + 45_000;
          /* oxlint-disable eslint/no-await-in-loop -- Until it registers. */
          while (
            !tunnel.log.join("").includes("Registered tunnel connection") &&
            Date.now() < registeredBy
          ) {
            await new Promise((resolve) => {
              setTimeout(resolve, 250);
            });
          }
          /* oxlint-enable eslint/no-await-in-loop */
          // A new name can still be missing at a resolver for a few seconds: ask again.
          const fresh = freshFetch();
          const outside = async (input: string, init?: RequestInit) => {
            for (let attempt = 1; ; attempt += 1) {
              try {
                // oxlint-disable-next-line eslint/no-await-in-loop -- One try after another.
                return await fresh(input, init);
              } catch (cause) {
                const { code } = lookupErrorSchema.safeParse(cause).data ?? {};
                if (
                  attempt >= 6 ||
                  (code !== "ENOTFOUND" && code !== "EAI_AGAIN")
                ) {
                  throw cause;
                }
                // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
                await new Promise((resolve) => {
                  setTimeout(resolve, 1000);
                });
              }
            }
          };
          // A new name takes a few seconds to reach the edge's DNS.
          const upBy = Date.now() + 60_000;
          let health = 0;
          /* oxlint-disable eslint/no-await-in-loop -- Until the name resolves. */
          while (health !== 200 && Date.now() < upBy) {
            health = await outside(`${at}/eve/v1/health`).then(
              (answer) => answer.status,
              () => 0
            );
            if (health !== 200) {
              await new Promise((resolve) => {
                setTimeout(resolve, 1000);
              });
            }
          }
          /* oxlint-enable eslint/no-await-in-loop */
          check(
            health === 200,
            `the agent answers through the tunnel: ${String(health)}`
          );
          const trust = await outside(`${at}/trust`);
          await trust.body?.cancel();
          check(
            trust.status === 200,
            `/trust opens from outside: ${String(trust.status)}`
          );
          const { lines, failed } = await probeReach(at, outside);
          for (const line of lines) console.log(`  ${line}`);
          check(!failed, "the doctor's check passes from outside");
        }
      );
    }

    if (deployedHost === undefined) {
      console.log(
        "NOT RUN the deployed host: pass --public-url with its address"
      );
    } else {
      await scenario(`the deployed host at ${deployedHost}`, async () => {
        const { lines, failed } = await probeReach(
          new URL(deployedHost).origin,
          fetch
        );
        for (const line of lines) console.log(`  ${line}`);
        check(!failed, "the doctor's check passes on the deployed host");
      });
    }
  } finally {
    for (const ingress of ingresses) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- A handful, in order.
      await ingress.close();
    }
    for (const running of processes.toReversed()) {
      running.child.kill("SIGTERM");
    }
    await connection.close().catch(() => undefined);
    postgres.stop();
    writeFileSync(
      join(scratch, "processes.log"),
      processes.map((running) => running.log.join("")).join("\n----\n")
    );
    if (!keepTree && !builtTree)
      rmSync(join(scratch, "tree"), { recursive: true, force: true });
    const failed = results.filter(({ passed }) => !passed);
    laneTally(results.length - failed.length, results.length);
    console.log(
      `${String(results.length - failed.length)} of ${String(results.length)} passed`
    );
    if (keepTree && !builtTree) console.log(`the built copy stays at ${tree}`);
    if (failed.length > 0 || results.length === 0) process.exitCode = 1;
  }
}

await main().catch((cause: unknown) => {
  console.log(
    cause instanceof Error ? cause.message : "It stopped unexpectedly."
  );
  process.exitCode = 1;
});
