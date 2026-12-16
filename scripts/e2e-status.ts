/**
 * `pnpm test:e2e-status`: the memory page and our own status page on the real stack (wave 4, F).
 * A throwaway Postgres of its own, the real migrations, the real web app under `next dev` with its
 * real proxy, the real one-time link and its code, and the real status job against that database
 * with a fake clock and an email port in the port's own shape, which sends nothing anywhere.
 *
 *   pnpm test:e2e-status
 *
 * It reads no key from `.env.local`, gives the app only made-up secrets, keeps the agent server
 * and its schedules off, and every run gets its own LOCAL_STATE_DIR. Ports 48600 to 48609.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { scratchNextConfig } from "./lib/scratch-tree.ts";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { startLocalPostgres } from "./local-postgres.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { laneTally } from "./lib/lane-record.ts";

/* oxlint-disable eslint/no-await-in-loop -- A fake clock moves a minute at a time, and a server is polled until it answers. */
const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const webPort = 48_600;
const pgPort = 48_601;
const nowhere = "http://127.0.0.1:48609";
const webUrl = `http://127.0.0.1:${String(webPort)}`;
const databaseName = "agent_e2e_status";
const minute = 60_000;

const caller = processEnvironment();
const stateDir = mkdtempSync(join(tmpdir(), "e2e-status-"));
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${databaseName}`;
const secrets = {
  BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
  SECRET_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  SUBJECT_HASH_KEY: "e2e-status-subject-key",
};
const environment: NodeJS.ProcessEnv = {
  // The hosted guard through this run's relay, on the run's own key, and no operator lines (LHG2, DLN3).
  ...(await ownGuardEnv(caller)),
  PATH: caller.PATH,
  HOME: caller.HOME,
  NODE_ENV: "development",
  LOCAL_STATE_DIR: stateDir,
  DATABASE_URL: databaseUrl,
  DATABASE_URL_UNPOOLED: databaseUrl,
  BETTER_AUTH_URL: webUrl,
  ...secrets,
  // The agent server stays off: these pages read the database, and nothing here may message anyone.
  EVE_NEXT_PRODUCTION_ORIGIN: nowhere,
  EVE_SCHEDULES_DISABLED: "1",
  EVE_TELEMETRY_DISABLED: "1",
  NEXT_TELEMETRY_DISABLED: "1",
};

const results: { readonly what: string; readonly ms: number }[] = [];

/**
 * A copy of the tree to run the web app in, with no `.env` file of any kind, so nothing this
 * machine keeps for real reaches the app, and nothing here touches a build someone else runs.
 */
function prepareTree() {
  const tree = join(stateDir, "tree");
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
      moved: "The web app's config has moved.",
    })
  );
  return tree;
}

function check(condition: boolean, what: string) {
  if (!condition) throw new Error(what);
}

async function timed<T>(what: string, work: () => Promise<T>) {
  const started = performance.now();
  const value = await work();
  results.push({ what, ms: Math.round(performance.now() - started) });
  console.log(`ok  ${what}`);
  return value;
}

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** What a browser keeps between requests: cookies, by name. */
class Jar {
  readonly #cookies = new Map<string, string>();
  take(response: Response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const at = pair.indexOf("=");
      if (at > 0) this.#cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
  }
  get header() {
    return [...this.#cookies]
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }
  get(name: string) {
    return this.#cookies.get(name);
  }
}

async function web(
  path: string,
  init: {
    readonly jar?: Jar;
    readonly form?: Readonly<Record<string, string>>;
  } = {}
) {
  const headers = new Headers();
  if (init.jar) headers.set("cookie", init.jar.header);
  if (init.form) {
    headers.set("content-type", "application/x-www-form-urlencoded");
    headers.set("origin", webUrl);
  }
  const response = await fetch(`${webUrl}${path}`, {
    method: init.form ? "POST" : "GET",
    redirect: "manual",
    headers,
    body: init.form ? new URLSearchParams(init.form).toString() : undefined,
  });
  init.jar?.take(response);
  return response;
}

async function waitForWeb(child: ChildProcess) {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error("next dev exited.");
    try {
      const response = await fetch(`${webUrl}/healthz`);
      if (response.status === 204) return;
    } catch {
      // Not listening yet.
    }
    await sleep(500);
  }
  throw new Error("next dev did not answer in 3 minutes.");
}

async function main() {
  const postgres = startLocalPostgres({
    dataDirectory: join(stateDir, "pg"),
    port: pgPort,
    database: databaseName,
    environment: { ...caller, ...environment },
  });
  let next: ChildProcess | undefined;
  try {
    await timed("migrations on a throwaway Postgres", () => {
      const migrated = spawnSync("pnpm", ["db:migrate"], {
        cwd: repositoryRoot,
        env: environment,
        encoding: "utf8",
      });
      check(
        migrated.status === 0,
        `migrate failed: ${migrated.stderr.slice(-800)}`
      );
      return Promise.resolve();
    });

    // This process talks to the same database the app does.
    Object.assign(caller, environment);
    const { connectDatabase } = await import("@db/connect");
    const { database, close } = connectDatabase(databaseUrl);
    const messaging = await import("@db/services/messaging");
    const { mintWebGrant } = await import("@db/services/web-grants");
    const { confirmByCode } = await import("@db/services/confirmations");
    const { memoryDocuments } = await import("@db/schema/messaging");
    const { telemetrySpans } = await import("@db/schema/audit");
    const { statusQueries } = await import("@db/services/status");
    const { accessScopeForUser } =
      await import("@shared/identity/access-scope");
    const { createStatusJobs } = await import("@compose/status");
    const { createComposition } = await import("@compose/stack");
    const { adapterRegistry } = await import("@compose/registry");
    const { default: controlPlane } = await import("@config/control-plane");
    const { readEverySignoff } = await import("@tests/helpers/compliance");

    const tree = prepareTree();
    const bootstrapped = spawnSync(
      join(tree, "node_modules/.bin/bootstrap"),
      [],
      {
        cwd: tree,
        env: environment,
        encoding: "utf8",
      }
    );
    check(
      bootstrapped.status === 0,
      `bootstrap failed: ${bootstrapped.stderr.slice(-800)}`
    );
    const app = spawn(
      join(tree, "node_modules/.bin/next"),
      ["dev", "--port", String(webPort), "--hostname", "127.0.0.1"],
      { cwd: tree, env: environment, stdio: ["ignore", "pipe", "pipe"] }
    );
    next = app;
    const nextLog: string[] = [];
    app.stdout.on("data", (chunk: Buffer) => nextLog.push(chunk.toString()));
    app.stderr.on("data", (chunk: Buffer) => nextLog.push(chunk.toString()));
    await timed("the web app answers", () => waitForWeb(app)).catch(
      (cause: unknown) => {
        console.error(nextLog.join("").slice(-3000));
        throw cause;
      }
    );

    // The memory page ---------------------------------------------------------------------
    const externalId = `e2e-${randomBytes(4).toString("hex")}`;
    const { identity } = await messaging.provisionChannelIdentity(database, {
      channel: "simulator",
      externalId,
      market: "dev",
      method: "channel_sender",
      syntheticEmail: `${externalId}@channel.invalid`,
    });
    const scope = accessScopeForUser(`better-auth:${identity.userId}`);
    await database.insert(memoryDocuments).values({
      key: `doc-${externalId}`,
      workspaceId: scope.workspaceId,
      content:
        "<!-- eve-memory-file-v1 lastAllocatedIndex=1 -->\n0: has a dog called Biscuit\n1: [rule] invoices over $5,000 go to my accountant first\n",
    });
    const { token } = await mintWebGrant(database, {
      userId: identity.userId,
      target: "/memory",
      now: Date.now(),
    });
    const jar = new Jar();
    await timed(
      "a one-time link lands, names the memory page and spends nothing",
      async () => {
        const landing = await web(`/grant/${token}`);
        const text = await landing.text();
        check(landing.status === 200, `grant page ${String(landing.status)}`);
        check(
          text.includes("remembers"),
          "the grant page does not name the memory page"
        );
      }
    );
    await timed("its button opens a session held for the code", async () => {
      const opened = await web(`/grant/${token}/open`, { jar, form: {} });
      check(opened.status === 303, `open ${String(opened.status)}`);
      check(
        opened.headers.get("location") === "/memory",
        "it does not land on /memory"
      );
      const held = await web("/memory", { jar });
      const text = await held.text();
      check(text.includes("LINK "), "no code is shown before it is confirmed");
      check(
        !text.includes("Biscuit"),
        "memory shows before the code is confirmed"
      );
      const again = await web(`/grant/${token}/open`, { form: {} });
      check(
        again.headers.get("location") === "/vault/expired",
        "a spent link opened again"
      );
    });
    await timed("the code from the owner's chat opens it", async () => {
      const code = jar.get("oi_confirm_code") ?? "";
      const confirmed = await confirmByCode(database, {
        userId: identity.userId,
        code,
        now: new Date(),
      });
      check(confirmed.outcome === "confirmed", "the code did not confirm");
      const page = await (await web("/memory", { jar })).text();
      check(
        page.includes("has a dog called Biscuit"),
        "the page does not show memory"
      );
      check(page.includes("A rule you set"), "a rule is not marked as one");
    });
    await timed(
      "an edit saves with its history, and a delete takes one entry",
      async () => {
        const saved = await web("/memory/entries", {
          jar,
          form: {
            intent: "save",
            document: `doc-${externalId}`,
            index: "0",
            text: "has two dogs, Biscuit and Pip",
          },
        });
        check(
          saved.headers.get("location") === "/memory?done=saved#memory",
          `save went to ${String(saved.headers.get("location"))}`
        );
        await web("/memory/entries", {
          jar,
          form: { intent: "delete", document: `doc-${externalId}`, index: "1" },
        });
        const page = await (await web("/memory?done=deleted", { jar })).text();
        check(
          page.includes("has two dogs, Biscuit and Pip"),
          "the edit did not show"
        );
        check(
          page.includes("Used to say: has a dog called Biscuit"),
          "no history"
        );
        check(!page.includes("invoices over"), "the deleted rule still shows");
        const forged = await fetch(`${webUrl}/memory/entries`, {
          method: "POST",
          redirect: "manual",
          headers: {
            cookie: jar.header,
            "content-type": "application/x-www-form-urlencoded",
            origin: "https://elsewhere.example",
          },
          body: "intent=delete&document=x&index=0",
        });
        check(forged.status === 403, "a form from another site was taken");
      }
    );
    await timed("a copy downloads, with no document key in it", async () => {
      const copy = await web("/memory/export", { jar });
      const text = await copy.text();
      check(
        (copy.headers.get("content-disposition") ?? "").startsWith(
          "attachment;"
        ),
        "the copy is not a file"
      );
      check(
        text.includes("Biscuit and Pip") && !text.includes(`doc-${externalId}`),
        "bad copy"
      );
      const nobody = await web("/memory/export");
      check(
        nobody.status >= 300 && nobody.status < 400,
        "a copy went to no session"
      );
    });

    // The status page ---------------------------------------------------------------------
    const sent: { to: string; subject: string; text: string }[] = [];
    let clock = Math.ceil(Date.now() / minute) * minute;
    const composition = createComposition({
      file: controlPlane,
      registry: adapterRegistry,
      production: false,
      now: () => clock,
      readSignoffs: readEverySignoff,
      readEnv: (name) =>
        ({ OPENAI_API_KEY: "e2e-fake", SIMULATOR_WEBHOOK_SECRET: "e2e-fake" })[
          name
        ],
      fetch: () => Promise.resolve(new Response(null, { status: 204 })),
    });
    const jobs = createStatusJobs({
      queries: statusQueries(database),
      file: controlPlane,
      world: () => composition.world(),
      mail: () =>
        Promise.resolve({
          adapter: "fake",
          port: {
            domain: () => "mail.example",
            send: (mail) => {
              sent.push({
                to: mail.to[0] ?? "",
                subject: mail.subject,
                text: mail.text,
              });
              return Promise.resolve({ id: String(sent.length) });
            },
          },
        }),
      origin: () => webUrl,
      secretKey: () => Promise.resolve(secrets.SECRET_ENCRYPTION_KEY),
      now: () => clock,
      log: (line) => {
        console.error(line);
      },
    });
    await timed(
      "a subscription goes in through the public form, and confirms by its link",
      async () => {
        // A caller that is no browser on our page says no origin, and is refused (RAP5).
        const originless = await fetch(`${webUrl}/status/subscribe`, {
          method: "POST",
          redirect: "manual",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            email: "stranger@example.org",
            consent: "yes",
          }).toString(),
        });
        check(originless.status === 403, "a post with no origin was taken");
        const asked = await web("/status/subscribe", {
          form: { email: "reader@example.com", consent: "yes" },
        });
        check(
          asked.headers.get("location") === "/status?result=sent",
          "subscribe failed"
        );
        await jobs.notify();
        const link = /\/status\/confirm\/([\w-]{43})/u.exec(
          sent[0]?.text ?? ""
        )?.[1];
        check(link !== undefined, "no confirmation link was mailed");
        const landing = await (
          await web(`/status/confirm/${link ?? ""}`)
        ).text();
        check(landing.includes("Confirm"), "the confirm page has no button");
        const pressed = await web(`/status/confirm/${link ?? ""}/open`, {
          form: {},
        });
        check(
          pressed.headers.get("location") === "/status?result=confirmed",
          "confirm failed"
        );
        sent.length = 0;
      }
    );
    const spans = async (ok: number, failed: number) => {
      const rows = [
        ...Array.from({ length: ok }, () => "ok"),
        ...Array.from({ length: failed }, () => "failed"),
      ].map((outcome, at) => ({
        traceId: randomBytes(16).toString("hex"),
        spanId: randomBytes(8).toString("hex"),
        name: "model.call",
        startedAt: new Date(clock - at),
        durationMs: 800,
        outcome,
        attributes: { port: "llm", adapter: "openai", market: "dev" },
      }));
      if (rows.length > 0) await database.insert(telemetrySpans).values(rows);
    };
    const tick = async (ok: number, failed: number) => {
      clock += minute;
      await spans(ok, failed);
      return jobs.tick();
    };
    const openIncidents = async () => {
      const feed = z
        .object({
          incidents: z.array(
            z.object({
              status: z.string(),
              components: z.array(z.string()),
              updates: z.array(
                z.object({ status: z.string(), body: z.string() })
              ),
            })
          ),
          components: z.array(
            z.object({ id: z.string(), days: z.array(z.unknown()) })
          ),
        })
        .parse(await (await web("/status/v1")).json());
      return feed;
    };
    await timed(
      "five minutes of failing model calls open an incident, and the feed shows it",
      async () => {
        await tick(5, 0);
        for (let at = 0; at < 5; at += 1) {
          await tick(0, 4);
          check(
            (await openIncidents()).incidents.length === 0,
            "opened too soon"
          );
        }
        await tick(0, 4);
        const feed = await openIncidents();
        check(
          feed.incidents[0]?.status === "investigating",
          "no incident opened"
        );
        check(feed.incidents[0]?.components[0] === "models", "wrong component");
        check(
          feed.components.find((one) => one.id === "models")?.days.length ===
            90,
          "no 90-day bars"
        );
        check(
          sent.some((mail) =>
            mail.text.includes("Investigating: We're looking into problems")
          ),
          "the confirmed subscriber heard nothing"
        );
      }
    );
    await timed(
      "the calls passing move it to monitoring, and 30 minutes healthy close it",
      async () => {
        let status = "investigating";
        for (let at = 0; at < 10 && status === "investigating"; at += 1) {
          await tick(6, 0);
          status = (await openIncidents()).incidents[0]?.status ?? "";
        }
        check(status === "monitoring", `still ${status}`);
        for (let at = 0; at < 30; at += 1) await tick(6, 0);
        const feed = await openIncidents();
        check(
          feed.incidents[0]?.status === "resolved",
          "it did not close itself"
        );
        check(
          JSON.stringify(
            feed.incidents[0]?.updates.map((update) => update.status)
          ) === JSON.stringify(["resolved", "monitoring", "investigating"]),
          "the timeline is wrong"
        );
      }
    );
    await timed("one press of the leave link takes them off", async () => {
      const leave = /\/status\/leave\/([^\s]+)/u.exec(
        sent.at(-1)?.text ?? ""
      )?.[1];
      check(leave !== undefined, "no leave link");
      const left = await web(`/status/leave/${leave ?? ""}/open`, { form: {} });
      check(
        left.headers.get("location") === "/status?result=left",
        "leave failed"
      );
    });
    await close();
  } finally {
    next?.kill("SIGTERM");
    postgres.stop();
  }
  laneTally(results.length, results.length);
  console.log(`\n${String(results.length)} steps passed`);
  for (const { what, ms } of results)
    console.log(`  ${String(ms).padStart(6)} ms  ${what}`);
  rmSync(stateDir, { recursive: true, force: true });
}

await main().catch((cause: unknown) => {
  console.error(cause);
  process.exitCode = 1;
});
