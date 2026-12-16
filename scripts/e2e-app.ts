/**
 * `pnpm test:e2e-app`: the Mini App and its connect screen (wave 9, 9D; decisions AP1 to AP12), on
 * the real stack. A real built server and real Postgres, Telegram and the model vendor answered by
 * HTTP fakes over the server's own way out, our own Chromium drawing the app at a phone's size. The
 * model is scripted: what is under test is what the system does around it.
 *
 * The server believes it is at a public address (`--public-origin`, made up), so every link it mints
 * is one a phone could open, and Chromium opens each there with the address answered from this
 * server's own port. Running it on a phone needs a deployed host. Checked:
 * - AP-01: each private chat's menu button opens the app at the public address, a group's never,
 *   and a market that turns the app off puts every button back and closes every session;
 * - AP-02: `/app` hands over a button that opens it inside Telegram, with no model asked;
 * - AP-03: it opens only for its own person: the menu button's signed opening, a link's opening by
 *   the account it was sent to, and a link opened anywhere else only once its code comes back from
 *   the owner's chat; a forged, stale or someone else's opening, another site and a spent link get
 *   nothing, and a stranger who opens a forwarded link spends nothing of it (CX39 3 to 5);
 * - AP-04: the page at a phone's width in light and dark, with nothing sideways, and its policy:
 *   nonces, no third party, framed by Telegram alone, `no-store`;
 * - AP-05: approvals with their full terms, answered from the app exactly as the chat's button
 *   answers them, and refused once what they showed has changed;
 * - AP-06: the board's detail, with pause and resume as `errand_control` does them;
 * - AP-07: a page read in the app in a frame that runs nothing, its words edited and undone, the
 *   page's own link showing the change, and a field that is not words refused;
 * - AP-08: memory changed and forgotten, and health words held for a yes in chat;
 * - AP-09: the connect screen: accounts with their status and what they allow, a connect link for
 *   the phone's browser, delete what was kept, disconnect and delete, each with its timeline;
 *   channels; invites;
 * - AP-10: data and privacy: the promises from what runs, what is held, keeping less (voice notes
 *   and incognito, by the door's own code, F41), the export to the chat, and deleting everything
 *   only once its words are typed;
 * - AP-11: what I did and what I can do.
 *
 *   pnpm test:e2e-app                       everything, on a fresh build
 *   pnpm test:e2e-app --no-build            on the build already there
 *   pnpm test:e2e-app --only board,pages    the scenarios with any of those words in their names
 *   pnpm test:e2e-app --port 60400 --pg-port 60401   where it runs (the front takes port + 2)
 *   pnpm test:e2e-app --push-schema         a builder's run, before the wave's migration exists
 *
 * It needs Homebrew Postgres and a Chromium (`CHROMIUM_PATH`, or the one the tests use), and uses a
 * throwaway cluster of its own.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { z } from "zod";
import type { JsonObject } from "../core/control-plane/types.ts";
import { startFakeTelegram } from "../tests/helpers/fake-telegram.ts";
import { findChromium } from "../tests/helpers/chromium.ts";
import { findPostgresBin, startLocalPostgres } from "./local-postgres.ts";
import { buildHeap } from "./lib/scratch-tree.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { ownGuardEnv } from "./lib/own-guard.ts";
import { laneTally } from "./lib/lane-record.ts";
import { appFront, call, say, world } from "./lib/scenarios/app/front.ts";
import {
  appBotToken,
  appEnv,
  appScenarios,
  appSweepSecret,
  appTelegramIds,
  appTelegramSecret,
  appWorld,
  markupOf,
  signedOpening,
} from "./lib/scenarios/app/scenarios.ts";
import type {
  AppBase,
  AppScenarioWorld,
} from "./lib/scenarios/app/scenarios.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const argv = process.argv.slice(2);
const valueOf = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};
const serverPort = Number(valueOf("port") ?? 60_400);
const pgPort = Number(valueOf("pg-port") ?? 60_401);
const frontPort = serverPort + 2;
const publicOrigin = valueOf("public-origin") ?? "https://app.e2e-app.example";
if (!/^https:\/\/[a-z0-9.-]+$/u.test(publicOrigin)) {
  throw new Error("--public-origin takes an https origin.");
}
const only = valueOf("only");
const skipBuild = argv.includes("--no-build");
/** The tree's schema as it stands, for a builder's run before the wave's migration (WX1). */
const pushSchema = argv.includes("--push-schema");
const database = "agent_e2e_app";
const baseUrl = `http://127.0.0.1:${String(serverPort)}`;
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${String(pgPort)}/${database}`;
const telegramToken = appBotToken;
const telegramSecret = appTelegramSecret;
const sweepSecret = appSweepSecret;

const caller = processEnvironment();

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
    await sleep(100);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error(`Timed out waiting for ${what}.`);
}

const pageAsk: JsonObject = {
  kind: "comparison",
  title: "Three standing desks for a small room",
  made_for: "Asha",
  summary: "The Loft 120 is the one to get: steady, quiet and it fits.",
  sections: [
    {
      heading: "At a glance",
      blocks: [
        { type: "text", text: "Steady at full height, and quiet." },
        { type: "list", items: ["Fits 120 cm", "Two memory buttons"] },
      ],
    },
  ],
  sources: [{ title: "Loft 120", url: "https://loft.example/120" }],
};

interface Outcome {
  readonly name: string;
  readonly passed: boolean;
}

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), "e2e-app-"));
  console.log(`logs in ${scratch}`);
  const chromiumPath = findChromium(caller);
  if (!chromiumPath) {
    throw new Error("This test needs a Chromium: set CHROMIUM_PATH.");
  }
  const base: NodeJS.ProcessEnv = {
    // The hosted guard through this run's relay, on the run's own key, and no operator lines (LHG2, DLN3).
    ...(await ownGuardEnv(caller)),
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

  const front = createServer(appFront(telegram));
  await new Promise<void>((resolve) => {
    front.listen(frontPort, "127.0.0.1", resolve);
  });

  const telegramIds = appTelegramIds;
  const databaseEnv = {
    ...base,
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
    WORKFLOW_POSTGRES_URL: databaseUrl,
  };
  const serverEnv = (): NodeJS.ProcessEnv => ({
    ...databaseEnv,
    ...appEnv({
      blobDir,
      stateDir: join(scratch, "state"),
      frontUrl: `http://127.0.0.1:${String(frontPort)}`,
      publicOrigin,
    }),
    CHROMIUM_PATH: chromiumPath,
    HOST: "127.0.0.1",
    PORT: String(serverPort),
    WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
    WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "8",
    WORKFLOW_POSTGRES_MAX_POOL_SIZE: "10",
    EVE_SCHEDULES_DISABLED: "1",
  });

  let server: ChildProcess | undefined;
  const serverLog: string[] = [];
  const startServer = async () => {
    const started = spawn(process.execPath, [".output/server/index.mjs"], {
      cwd: repositoryRoot,
      env: serverEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    server = started;
    started.stdout.on("data", (chunk: Buffer) => {
      serverLog.push(chunk.toString("utf8"));
    });
    started.stderr.on("data", (chunk: Buffer) => {
      serverLog.push(chunk.toString("utf8"));
    });
    const upBy = Date.now() + 60_000;
    /* oxlint-disable eslint/no-await-in-loop -- A readiness probe finishes before the next one starts. */
    for (;;) {
      if (started.exitCode !== null) {
        throw new Error(
          `The server exited: ${serverLog.join("").slice(-2000)}`
        );
      }
      if (Date.now() > upBy) throw new Error("The server never came up.");
      const healthy = await fetch(`${baseUrl}/eve/v1/health`).then(
        (answer) => answer.ok,
        () => false
      );
      if (healthy) break;
      await sleep(100);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  };
  const stopServer = async () => {
    const stopped = server;
    if (stopped?.exitCode !== null) return;
    stopped.kill("SIGKILL");
    await new Promise<void>((resolve) => {
      stopped.once("exit", () => {
        resolve();
      });
    });
  };

  const results: Outcome[] = [];
  const browser = await chromium.launch({ executablePath: chromiumPath });
  try {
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
    if (!skipBuild)
      runChecked(bin("eve"), ["build"], { ...databaseEnv, ...buildHeap });
    await startServer();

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
    const operator = (args: readonly string[]) => {
      const done = spawnSync(bin("tsx"), ["scripts/ctl.ts", ...args], {
        cwd: repositoryRoot,
        env: {
          ...databaseEnv,
          CTL_ACTOR: "e2e",
          CONTROL_PLANE_OVERRIDES: serverEnv().CONTROL_PLANE_OVERRIDES,
        },
        encoding: "utf8",
      });
      check(
        done.status === 0,
        `ctl ${args.join(" ")}: ${done.stdout} ${done.stderr}`
      );
    };

    const scenario = async (name: string, run: () => Promise<void>) => {
      if (only && !only.split(",").some((word) => name.includes(word))) return;
      const started = Date.now();
      world.coordinator = [];
      try {
        await run();
        results.push({ name, passed: true });
        console.log(`PASS ${name} (${String(Date.now() - started)} ms)`);
      } catch (error) {
        results.push({ name, passed: false });
        const message = error instanceof Error ? error.message : "unexpected";
        console.log(`FAIL ${name}: ${message}`);
        writeFileSync(
          join(scratch, `failed-${String(results.length)}.json`),
          JSON.stringify(
            telegram.calls
              .slice(-30)
              .map(({ method, params }) => ({ method, params })),
            null,
            2
          )
        );
      }
    };

    const appBase: AppBase = {
      fetchApp: (path, init) => fetch(`${baseUrl}${path}`, init),
      telegram,
      telegramIds,
      publicOrigin,
      telegramSecret,
      sweepSecret,
      sql: async (query) => sql(query),
      until,
      settle: async () => {
        await sleep(1500);
      },
    };
    const helpers = appWorld(appBase);
    const {
      callsTo,
      spokenTo,
      person,
      send,
      post,
      openFromMenu,
      read,
      act,
      settled,
      sweep,
    } = helpers;

    const asha = await person();
    const ben = await person();
    const scenarioWorld: AppScenarioWorld = {
      ...helpers,
      ...appBase,
      asha,
      ben,
    };

    await scenario(
      "each private chat's menu button opens the app, and a group's never (AP-01)",
      () => appScenarios.menuButtons(scenarioWorld)
    );

    await scenario(
      "/app hands over a button that opens it inside Telegram, with no model asked (AP-02)",
      () => appScenarios.appCommand(scenarioWorld)
    );

    await scenario("it opens only for its own person (AP-03, CX39)", () =>
      appScenarios.ownPerson(scenarioWorld)
    );

    await scenario(
      "the page on a phone, in light and dark, with its own policy (AP-04, CX4)",
      async () => {
        const page = await fetch(`${baseUrl}/app`);
        const html = await page.text();
        const policy = page.headers.get("content-security-policy") ?? "";
        check(
          page.headers.get("cache-control") === "no-store, no-transform",
          "it is never cached"
        );
        check(
          /script-src 'nonce-[^']+'/u.test(policy) &&
            !policy.includes("unsafe") &&
            policy.includes("frame-ancestors https://web.telegram.org") &&
            policy.includes("connect-src 'self'"),
          `nonces only, and framed only by Telegram: ${policy}`
        );
        check(
          !/<script[^>]+src=/u.test(html) && !html.includes("telegram.org/js"),
          "no script from anywhere else"
        );
        const head = await fetch(`${baseUrl}/app/o/${"Z".repeat(43)}`, {
          method: "HEAD",
        });
        check(head.ok, "a HEAD on a link spends nothing");
        check(
          (await fetch(`${baseUrl}/app/o/not-a-token`)).ok,
          "and a made-up token is the same page"
        );
        for (const scheme of ["light", "dark"] as const) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
          const context = await browser.newContext({
            viewport: { width: 390, height: 844 },
            deviceScaleFactor: 2,
            isMobile: true,
            hasTouch: true,
            colorScheme: scheme,
          });
          try {
            // The public address, answered by this server's own port.
            // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
            await context.route(`${publicOrigin}/**`, async (route) => {
              const request = route.request();
              const response = await route.fetch({
                url: request.url().replace(publicOrigin, baseUrl),
                headers: { ...request.headers(), origin: publicOrigin },
              });
              await route.fulfill({ response });
            });
            // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
            const phone = await context.newPage();
            const theme = encodeURIComponent(
              JSON.stringify(
                scheme === "dark"
                  ? { bg_color: "#17212b", text_color: "#f5f5f5" }
                  : { bg_color: "#ffffff", text_color: "#000000" }
              )
            );
            // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
            await phone.goto(
              `${publicOrigin}/app#tgWebAppData=${encodeURIComponent(signedOpening(asha))}&tgWebAppThemeParams=${theme}`
            );
            // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
            await phone.getByText("Your board").waitFor({ timeout: 15_000 });
            // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
            const state = await phone.evaluate(() => ({
              wide: document.documentElement.scrollWidth,
              address: location.href,
            }));
            check(state.wide <= 390, `it scrolls sideways in ${scheme}`);
            check(
              !state.address.includes("tgWebAppData"),
              "Telegram's opening is taken out of the address at once"
            );
            // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
            await phone.screenshot({
              path: join(scratch, `home-${scheme}.png`),
              fullPage: true,
            });
            // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
            await phone.getByText("Connections").click();
            // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
            await phone
              .getByText("Ways to reach me")
              .waitFor({ timeout: 15_000 });
            // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
            await phone.screenshot({
              path: join(scratch, `connect-${scheme}.png`),
              fullPage: true,
            });
            // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
            const sideways = await phone.evaluate(
              () => document.documentElement.scrollWidth
            );
            check(
              sideways <= 390,
              `the connect screen scrolls sideways in ${scheme}`
            );
          } finally {
            // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
            await context.close();
          }
        }
      }
    );

    let pageId = "";
    await scenario(
      "a page read in a frame that runs nothing, edited, and undone (AP-07)",
      async () => {
        world.coordinator.push(
          call("make_page", pageAsk),
          say("Here's the comparison.")
        );
        const before = callsTo(asha, "sendPhoto").length;
        const since = Date.now();
        await send(asha, "compare three standing desks for a small room");
        await until(
          () => callsTo(asha, "sendPhoto").length > before,
          "the page's card",
          60_000
        );
        const session = await openFromMenu(asha);
        const pages = z
          .object({
            items: z.array(
              z.object({
                id: z.string(),
                title: z.string(),
                editable: z.boolean(),
              })
            ),
          })
          .parse(await read(session, "pages"));
        const made = pages.items.find((item) =>
          item.title.includes("standing desks")
        );
        check(made?.editable === true, "the page is listed, to edit");
        pageId = made?.id ?? "";
        const detail = z
          .object({
            html: z.string(),
            version: z.string(),
            fields: z.array(z.object({ path: z.string(), value: z.string() })),
          })
          .parse(await read(session, "page", pageId));
        check(
          detail.html.includes("standing desks") &&
            !/<script/iu.test(detail.html),
          "it reads as the page, with no script in it"
        );
        check(
          detail.fields.some((field) => field.path === "title") &&
            !detail.fields.some((field) => field.path.includes("sources")),
          "its words are offered, and its sources are not"
        );
        const refused = await act(session, {
          action: "page",
          id: pageId,
          version: detail.version,
          edits: [{ path: "sources.0.url", value: "https://evil.example" }],
        });
        check(refused.ok === false, "a field that is not words is refused");
        const edited = z
          .object({
            ok: z.literal(true),
            version: z.string(),
            before: z.array(z.object({ path: z.string(), value: z.string() })),
          })
          .parse(
            await act(session, {
              action: "page",
              id: pageId,
              version: detail.version,
              edits: [{ path: "title", value: "Two standing desks that fit" }],
            })
          );
        check(
          sql(`select title from made_files where id = '${pageId}'`) ===
            "Two standing desks that fit",
          "its title changed where every list reads it"
        );
        const stale = await act(session, {
          action: "page",
          id: pageId,
          version: detail.version,
          edits: [{ path: "title", value: "Again" }],
        });
        check(
          stale.ok === false && stale.reason === "busy",
          "an edit made on an old copy is refused"
        );
        const after = z
          .object({ html: z.string(), version: z.string() })
          .parse(await read(session, "page", pageId));
        check(
          after.html.includes("Two standing desks that fit"),
          "the page itself says it now"
        );
        await act(session, {
          action: "page",
          id: pageId,
          version: after.version,
          edits: edited.before,
        });
        check(
          sql(`select title from made_files where id = '${pageId}'`) ===
            "Three standing desks for a small room",
          "and the undo puts it back"
        );
        // On a phone: the page drawn in the app's own frame, styled, with nothing on it running.
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
        });
        try {
          await context.route(`${publicOrigin}/**`, async (route) => {
            const request = route.request();
            const response = await route.fetch({
              url: request.url().replace(publicOrigin, baseUrl),
              headers: { ...request.headers(), origin: publicOrigin },
            });
            await route.fulfill({ response });
          });
          const phone = await context.newPage();
          const blocked: string[] = [];
          phone.on("console", (message) => {
            if (/Content Security Policy/iu.test(message.text())) {
              blocked.push(message.text());
            }
          });
          await phone.goto(
            `${publicOrigin}/app#tgWebAppData=${encodeURIComponent(signedOpening(asha))}`
          );
          await phone.getByText("Pages").first().click();
          await phone
            .getByText("Three standing desks for a small room")
            .first()
            .click();
          const frame = phone.frameLocator("iframe.page");
          await frame
            .getByRole("heading", {
              name: "Three standing desks for a small room",
            })
            .waitFor({ timeout: 15_000 });
          const styled = await frame
            .locator("body")
            .evaluate((body) => getComputedStyle(body).marginTop);
          check(styled === "0px", `the page's own style applies: ${styled}`);
          check(
            (await phone.locator("iframe.page").getAttribute("sandbox")) ===
              "allow-popups allow-popups-to-escape-sandbox",
            "in a frame that runs no script"
          );
          check(
            blocked.length === 0,
            `nothing blocked: ${blocked.join(" | ")}`
          );
          await phone.screenshot({
            path: join(scratch, "page-viewer.png"),
            fullPage: false,
          });
        } finally {
          await context.close();
        }
        // The page's turn goes on past its card, drawing the page's pictures before its last step,
        // which must be this scenario's and not the next one's (SXR3I-84).
        await settled(asha, since);
      }
    );

    await scenario(
      "approvals with their full terms, answered as the chat's button answers (AP-05)",
      async () => {
        check(pageId !== "", "a page to share, from the page scenario");
        world.coordinator.push(
          call("share_page", {
            title: "Three standing desks for a small room",
          }),
          say("Shared.")
        );
        const before = callsTo(asha).length;
        const since = Date.now();
        await send(asha, "share the standing desks page");
        await until(
          () =>
            callsTo(asha)
              .slice(before)
              .some((item) => markupOf(item).length >= 2),
          "the chat's own question"
        );
        const session = await openFromMenu(asha);
        const items = z
          .object({
            items: z.array(
              z.object({
                ref: z.string(),
                prompt: z.string(),
                tool: z.string().optional(),
                terms: z.array(
                  z.object({ label: z.string(), value: z.string() })
                ),
                options: z.array(
                  z.object({ id: z.string(), label: z.string() })
                ),
                digest: z.string(),
              })
            ),
          })
          .parse(await read(session, "approvals")).items;
        const asked = items.find((item) => item.tool === "Share page");
        check(
          asked !== undefined,
          `the approval is listed: ${JSON.stringify(items)}`
        );
        if (!asked) return;
        check(
          asked.terms.some(
            (term) =>
              term.label === "Title" &&
              term.value === "Three standing desks for a small room"
          ),
          "with every term the call carries"
        );
        const yes = asked.options[0]?.id ?? "";
        const changed = await act(session, {
          action: "answer",
          ref: asked.ref,
          option: yes,
          digest: `${asked.digest.slice(0, -2)}xx`,
        });
        check(
          changed.outcome === "changed",
          `a yes to what it no longer shows does nothing: ${JSON.stringify(changed)}`
        );
        check(
          sql(
            `select count(*) from made_files where id = '${pageId}' and share_token_hash is not null`
          ) === "0",
          "and nothing was shared"
        );
        const approved = await act(session, {
          action: "answer",
          ref: asked.ref,
          option: yes,
          digest: asked.digest,
        });
        check(approved.outcome === "approved", "their yes goes through");
        await until(
          () =>
            sql(
              `select count(*) from made_files where id = '${pageId}' and share_token_hash is not null`
            ) === "1",
          "the share link, made on that yes",
          30_000
        );
        const again = await act(session, {
          action: "answer",
          ref: asked.ref,
          option: yes,
          digest: asked.digest,
        });
        check(again.outcome === "closed", "once");
        await until(
          () =>
            sql(
              `select count(*) from audit_events where type = 'approval.granted'`
            ) !== "0",
          "the ledger's yes, as it would be from the chat"
        );
        // Its turn's last step, after the yes, is this scenario's too (SXR3I-84).
        await settled(asha, since);
      }
    );

    await scenario(
      "the board's detail, paused and resumed as the chat does it (AP-06)",
      async () => {
        world.coordinator.push(
          call("schedules-create", {
            prompt: "call the bank",
            say: "Time to call the bank.",
            theyNamedTheTime: true,
            timing: {
              kind: "calendar",
              frequency: "daily",
              localTime: "09:00",
              timezone: "America/New_York",
            },
          }),
          say("Set, every day at 9.")
        );
        await send(ben, "every day at 9 remind me to call the bank");
        const session = await openFromMenu(ben);
        const boardSchema = z.object({
          items: z.array(
            z.object({
              id: z.string(),
              handle: z.number(),
              label: z.string(),
              state: z.string(),
              actions: z.array(z.string()),
            })
          ),
        });
        await until(
          async () =>
            boardSchema.parse(await read(session, "board")).items.length > 0,
          "the reminder on the board"
        );
        const [errand] = boardSchema.parse(await read(session, "board")).items;
        check(
          errand?.actions.includes("pause") === true,
          `it can be paused: ${JSON.stringify(errand)}`
        );
        const paused = await act(session, {
          action: "errand",
          id: errand?.id ?? "",
          errand: "pause",
        });
        check(paused.ok === true, `paused: ${JSON.stringify(paused)}`);
        const now = boardSchema
          .parse(await read(session, "board"))
          .items.find((item) => item.id === errand?.id);
        check(now?.state === "paused", "the board says so");
        check(
          sql(
            `select status from scheduled_agent_jobs where conversation_id in (select id::text from conversations where provider_conversation_id = '${String(ben)}')`
          ).includes("paused"),
          "and so does the schedule itself"
        );
        const resumed = await act(session, {
          action: "errand",
          id: errand?.id ?? "",
          errand: "resume",
        });
        check(resumed.ok === true, "resumed");
      }
    );

    await scenario(
      "memory changed and forgotten, and health words held for a yes (AP-08)",
      () => appScenarios.memory(scenarioWorld)
    );

    await scenario(
      "the connect screen: accounts, a connect link, delete what was kept, disconnect (AP-09)",
      async () => {
        const session = await openFromMenu(asha);
        const connectSchema = z.object({
          connectors: z.array(
            z.object({
              provider: z.string(),
              status: z.string(),
              accounts: z.array(z.object({ allows: z.string() })),
            })
          ),
          channels: z.array(
            z.object({ channel: z.string(), state: z.string() })
          ),
        });
        const first = connectSchema.parse(await read(session, "connect"));
        const google = first.connectors.find(
          (card) => card.provider === "google"
        );
        check(
          google?.status === "notHere",
          `with no Google client here, Google shows no button: ${JSON.stringify(google)}`
        );
        check(
          first.channels.find((line) => line.channel === "telegram")?.state ===
            "here",
          "the chat it opened from is here"
        );
        // One this market can connect: a link of ours, opened in the phone's own browser.
        const open = first.connectors.find((card) => card.status === "none");
        check(open !== undefined, "something can be connected here");
        const link = await act(session, {
          action: "connect",
          provider: open?.provider ?? "",
        });
        check(
          link.ok === true &&
            new RegExp(
              `^${publicOrigin}/connect/link/[A-Za-z0-9_-]{43}$`,
              "u"
            ).test(String(link.url)),
          `a connect link of ours for the phone's browser: ${JSON.stringify(link)}`
        );
        const refused = await act(session, {
          action: "connect",
          provider: "google",
        });
        check(
          refused.ok === false && refused.reason === "not_here",
          "and none where the market cannot connect it"
        );
        const userId = sql(
          `select user_id from channel_identities where external_id = '${String(asha)}'`
        );
        // An account as connecting leaves it, with a grant this run cannot open.
        sql(
          `insert into connector_accounts (user_id, provider, subject_hash, market, abilities, sealed_key, sealed_access, access_expires_at) values ('${userId}', 'google', 'e2e', 'us', '{mail.read,calendar.read}', 'x', 'x', now() + interval '1 hour')`
        );
        const second = connectSchema.parse(await read(session, "connect"));
        const connected = second.connectors.find(
          (card) => card.provider === "google"
        );
        check(
          connected?.status === "connected" &&
            connected.accounts.length === 1 &&
            /mail/iu.test(connected.accounts[0]?.allows ?? ""),
          `connected, with what it allows: ${JSON.stringify(connected)}`
        );
        const kept = await act(session, {
          action: "imported",
          provider: "google",
        });
        check(kept.ok === true, "what was kept of it is deleted");
        check(
          sql(
            `select count(*) from connector_accounts where user_id = '${userId}'`
          ) === "1",
          "and it stays connected"
        );
        const gone = await act(session, {
          action: "disconnect",
          provider: "google",
        });
        check(gone.ok === true, "disconnected");
        check(
          sql(
            `select count(*) from connector_accounts where user_id = '${userId}'`
          ) === "0",
          "and its grant is gone"
        );
        const privacy = z
          .object({
            deletions: z.array(
              z.object({
                scope: z.string(),
                steps: z.array(
                  z.object({ step: z.string(), state: z.string() })
                ),
              })
            ),
          })
          .parse(await read(session, "privacy"));
        const imported = privacy.deletions.find(
          (row) => row.scope === "imported"
        );
        const disconnect = privacy.deletions.find(
          (row) => row.scope === "disconnect"
        );
        check(
          imported?.steps.map((step) => step.step).join(",") ===
            "requested,deletedHere,backups",
          `delete what was kept, with its timeline: ${JSON.stringify(imported)}`
        );
        check(
          disconnect?.steps.some(
            (step) => step.step === "revokeFailed" && step.state === "failed"
          ) === true,
          `a grant nobody could take back at Google is said to be theirs to check: ${JSON.stringify(disconnect)}`
        );
        await until(
          () =>
            sql(
              `select count(*) from audit_events where type = 'connector.data_deleted'`
            ) === "1",
          "the deletion on the ledger"
        );
      }
    );

    await scenario(
      "data and privacy: promises, what is held, the export, and deleting everything (AP-10)",
      async () => {
        const session = await openFromMenu(asha);
        const privacy = z
          .object({ promises: z.array(z.string()), held: z.string() })
          .parse(await read(session, "privacy"));
        check(privacy.promises.length > 1, "the promises, from what runs");
        check(privacy.held.length > 0, "and what is held");
        // Keeping less from the screen (F41): the door's own asks, told in their chat.
        const keeping = z
          .object({
            keeping: z.object({
              voice: z.enum(["keep", "drop"]),
              incognito: z.boolean(),
            }),
          })
          .parse(await read(session, "privacy")).keeping;
        check(
          keeping.voice === "keep" && !keeping.incognito,
          `the screen shows what is kept: ${JSON.stringify(keeping)}`
        );
        const ashaUser = `(select user_id from channel_identities where external_id = '${String(asha)}')`;
        const toldBefore = callsTo(asha).length;
        const dropped = await act(session, {
          action: "keepLess",
          kind: "voice_drop",
        });
        check(dropped.ok === true, `voice notes: ${JSON.stringify(dropped)}`);
        check(
          sql(
            `select voice_audio from privacy_choices where user_id = ${ashaUser}`
          ) === "drop",
          "the voice choice is the chat's own"
        );
        await until(
          () => callsTo(asha).length > toldBefore,
          "the voice choice said in their chat"
        );
        const onIncognito = await act(session, {
          action: "keepLess",
          kind: "incognito_on",
        });
        check(onIncognito.ok === true, "incognito from the screen");
        check(
          sql(
            `select count(*) from incognito_windows where user_id = ${ashaUser} and ended_at is null`
          ) === "1",
          "incognito is on in their chat, as the door turns it on"
        );
        const shown = z
          .object({
            keeping: z.object({
              voice: z.enum(["keep", "drop"]),
              incognito: z.boolean(),
            }),
          })
          .parse(await read(session, "privacy")).keeping;
        check(
          shown.voice === "drop" && shown.incognito,
          `and the screen says so: ${JSON.stringify(shown)}`
        );
        const offIncognito = await act(session, {
          action: "keepLess",
          kind: "incognito_off",
        });
        check(offIncognito.ok === true, "incognito ended from the screen");
        check(
          sql(
            `select count(*) from incognito_windows where user_id = ${ashaUser} and ended_at is null`
          ) === "0",
          "and it is over"
        );
        await act(session, { action: "keepLess", kind: "voice_keep" });
        const before =
          callsTo(asha).length + callsTo(asha, "sendDocument").length;
        const exported = await act(session, { action: "export" });
        check(exported.ok === true, `the export: ${JSON.stringify(exported)}`);
        await until(
          () =>
            callsTo(asha).length + callsTo(asha, "sendDocument").length >
            before,
          "the export in their chat"
        );
        const carl = await person();
        const theirs = await openFromMenu(carl);
        const wrong = await act(theirs, {
          action: "deleteEverything",
          typed: "yes please",
        });
        check(wrong.ok === false, "nothing goes on other words");
        const right = await act(theirs, {
          action: "deleteEverything",
          typed: "Delete everything",
        });
        check(right.ok === true, "it goes on its own words");
        check(
          sql(
            `select status from rights_requests where kind = 'erase' and user_id = (select user_id from channel_identities where external_id = '${String(carl)}')`
          ) !== "",
          "as the chat's own deletion"
        );
        check(
          (await post("/app/api/read", { view: "home" }, { session: theirs }))
            .status === 401,
          "and the app closes with it"
        );
      }
    );

    await scenario("what I did and what I can do (AP-11)", async () => {
      const session = await openFromMenu(asha);
      const activity = z
        .object({ items: z.array(z.object({ line: z.string() })) })
        .parse(await read(session, "activity"));
      check(
        activity.items.some((item) =>
          /kept from one of your accounts/u.test(item.line)
        ),
        "the ledger's own words"
      );
      const help = z
        .object({ groups: z.array(z.object({ items: z.array(z.string()) })) })
        .parse(await read(session, "help"));
      check(help.groups.length > 0, "and the guide");
      const live = z
        .object({ on: z.boolean(), items: z.array(z.unknown()) })
        .parse(await read(session, "live"));
      check(live.items.length === 0, "nothing to watch with nothing running");
    });

    await scenario(
      "turning the app off puts every menu button back and closes it (AP-01)",
      async () => {
        const session = await openFromMenu(asha);
        operator([
          "set",
          "markets.us.features.miniApp",
          "false",
          "--reason",
          "e2e: the app off",
        ]);
        await until(
          async () =>
            (await post("/app/api/read", { view: "home" }, { session }))
              .status === 401,
          "the app off, as the server reads it",
          30_000
        );
        const swept = await sweep();
        check(swept.reset >= 2, `the sweep put ${String(swept.reset)} back`);
        check(
          telegram.menuButtons.get(String(asha))?.type === "default",
          "Telegram's own button is back"
        );
        check(
          (await post("/app/api/read", { view: "home" }, { session }))
            .status === 401,
          "an open app closes"
        );
        const before = callsTo(asha).length;
        await send(asha, "/app");
        await until(() => callsTo(asha).length > before, "the answer");
        check(
          /works here in chat/iu.test(spokenTo(asha).at(-1) ?? ""),
          "and /app says everything works in chat"
        );
        operator([
          "unset",
          "markets.us.features.miniApp",
          "--reason",
          "e2e: back on",
        ]);
        await until(
          async () =>
            (await post("/app/session", { initData: signedOpening(asha) })).ok,
          "the app back on",
          30_000
        );
        await sweep();
        check(
          telegram.menuButtons.get(String(asha))?.type === "web_app",
          "back on, the button comes back"
        );
      }
    );
  } finally {
    await browser.close().catch(() => undefined);
    await stopServer().catch(() => undefined);
    await telegram.close().catch(() => undefined);
    front.close();
    postgres.stop();
    writeFileSync(join(scratch, "server.log"), serverLog.join(""));
  }
  const failed = results.filter((result) => !result.passed);
  laneTally(results.length - failed.length, results.length);
  console.log(
    `${String(results.length - failed.length)} of ${String(results.length)} passed`
  );
  if (failed.length > 0) process.exitCode = 1;
}

await main();
