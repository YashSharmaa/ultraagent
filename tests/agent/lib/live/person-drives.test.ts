/**
 * Requirement R2 of the wave 3b recheck (decision RC2): while the user drives the shared browser, the assistant takes no browser
 * actions, and what the user types is not stored in the database, logs or model requests.
 *
 * Real Chromium (the repo's pinned build, local fixture site, no real network), the real
 * LiveRelay that carries the phone's messages, the real adapter's scrubber, a real in-memory
 * Postgres (PGlite) with the real migrations for the row the ending writes, and a recording sink
 * for console, stdout and stderr. "Model requests" are everything a tool hands the model after the
 * hand-back: observe, target, the fixed handoff summary and the capture bytes. Made-up canaries only.
 */
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createLocalChromiumPort } from "@adapters/browser/local-chromium/port";
import { handoffSummary } from "@core/browser/handoff";
import { BrowserHeldError } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { user } from "@db/schema/auth";
import {
  claimLiveHandoff,
  mintLiveHandoff,
  settleLiveHandoff,
} from "@db/services/live-handoffs";
import { LiveRelay } from "@agent/lib/live/relay";
import type { LiveEnding } from "@agent/lib/live/offer";
import { chromiumForSuite } from "@tests/helpers/chromium";

// Found on any machine, or skipped loudly; under CI a missing Chromium fails the suite (RC7).
const chromiumPath = chromiumForSuite("requirement 2: the person drives") ?? "";
const haveChromium = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };

const html = (body: string) =>
  `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0">${body}</body></html>`;
const pages = new Map([
  [
    "/",
    html(`<input id="secret" style="position:absolute;top:80px;left:16px;width:300px;height:44px" aria-label="Your words"
      oninput="document.getElementById('echo').textContent = 'You typed ' + this.value + ' just now'; fetch('/typed?v=' + encodeURIComponent(this.value))">
      <p id="echo" style="position:absolute;top:140px;left:16px">Nothing yet</p>
      <button id="pay" style="position:absolute;top:200px;left:16px;width:200px;height:44px">Next</button>`),
  ],
  // No echo in the page text, so any difference between two screenshots can only be the field.
  [
    "/plain",
    html(
      `<input id="secret" style="position:absolute;top:80px;left:16px;width:300px;height:44px" aria-label="Your words">`
    ),
  ],
  // The field's value said again in the page's own text, which no mask covers: a screenshot that
  // ignored text would draw both values the same.
  [
    "/echo",
    html(`<input id="secret" style="position:absolute;top:80px;left:16px;width:300px;height:44px" aria-label="Your words"
      oninput="document.getElementById('echo').textContent = 'Echo ' + this.value">
      <p id="echo" style="position:absolute;top:140px;left:16px">Nothing yet</p>`),
  ],
]);
const typedAtSite: string[] = [];
let site: Server;
let sitePort = 0;

beforeAll(async () => {
  site = createServer((request, response) => {
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    if (path === "/typed") {
      typedAtSite.push(
        decodeURIComponent((request.url ?? "").split("v=")[1] ?? "")
      );
      response.end("ok");
      return;
    }
    const found = pages.get(path);
    response.writeHead(found ? 200 : 404, { "content-type": "text/html" });
    response.end(found ?? "nothing");
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  sitePort = z.object({ port: z.number() }).parse(site.address()).port;
});
afterAll(() => {
  site.close();
});

function newPort() {
  return createLocalChromiumPort({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    routeFor: () => ({ model: "none" }),
    now: Date.now,
    pinnedEgress: {
      resolve: (host) =>
        host === "canary.example"
          ? Promise.resolve([{ address: "93.184.216.34", family: 4 }])
          : Promise.reject(new Error("no such name")),
      fetch: (url, init) =>
        fetch(
          `http://127.0.0.1:${String(sitePort)}${url.pathname}${url.search}`,
          init
        ),
    },
  });
}

/** Records everything written to the console and to the process streams. */
function captureLogs() {
  const lines: string[] = [];
  const keep = (...args: readonly unknown[]) => {
    lines.push(
      args
        .map((a) => {
          const said = z.string().safeParse(a);
          return said.success ? said.data : JSON.stringify(a);
        })
        .join(" ")
    );
  };
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(keep)
  );
  const out = vi
    .spyOn(process.stdout, "write")
    .mockImplementation((chunk: string | Uint8Array) => {
      keep(String(chunk));
      return true;
    });
  const err = vi
    .spyOn(process.stderr, "write")
    .mockImplementation((chunk: string | Uint8Array) => {
      keep(String(chunk));
      return true;
    });
  return {
    lines,
    stop: () => {
      for (const spy of [...spies, out, err]) spy.mockRestore();
    },
  };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs one whole handoff through the real relay: hand over, type, and say done. */
async function handoff(
  port: ReturnType<typeof newPort>,
  sessionId: string,
  texts: readonly string[],
  /** Tap the field before each text (moves the caret), or only before the first. */
  tapEach = false
) {
  await port.control(sessionId, "person", ctl);
  const view = await port.openLiveView(
    sessionId,
    { width: 390, height: 844, dpr: 1, mobile: true, reason: "details" },
    ctl
  );
  if (view.kind !== "stream") throw new Error("no stream");
  const toPhone: string[] = [];
  let ending: LiveEnding | undefined;
  const relay = new LiveRelay(view.stream, {
    send: (data) => {
      const said = z.string().safeParse(data);
      if (said.success) toPhone.push(said.data);
    },
    noticeText: (code) => code,
    active: () => undefined,
    committed: () => undefined,
    end: (_outcome, got) => {
      ending = got;
      return Promise.resolve();
    },
    extend: () => Promise.resolve(false),
  });
  const pumping = relay.pump();
  await wait(600);
  // The agent tries everything while the phone is typing.
  const attempts = async () =>
    Promise.allSettled([
      port.observe(sessionId, ctl),
      port.target(sessionId, { x: 40, y: 100 }, ctl),
      port.act(
        sessionId,
        { type: "navigate", url: "http://canary.example/plain" },
        ctl
      ),
      port.act(sessionId, { type: "click", ref: "e1" }, ctl),
      port.input(sessionId, [{ type: "type", text: "agent text" }], ctl),
      port.capture(sessionId, { kind: "viewport" }, ctl),
    ]);
  const refusals: PromiseSettledResult<unknown>[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- The person types one value after another. */
  for (const [index, text] of texts.entries()) {
    if (tapEach || index === 0)
      await relay.receive({ t: "tap", x: tapEach ? 20 : 100, y: 102 });
    refusals.push(...(await attempts()));
    await wait(150);
    await relay.receive({ t: "text", s: text });
    refusals.push(...(await attempts()));
    await wait(150);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await relay.receive({ t: "done" });
  await pumping.catch(() => undefined);
  await port.control(sessionId, "agent", ctl);
  return { ending, toPhone, refusals };
}

describe.skipIf(!haveChromium)("requirement 2: the person drives", () => {
  it("refuses every agent browser call while they type, and works again after the hand-back", async () => {
    const port = newPort();
    const session = await port.create(
      {
        workspaceId: "w",
        persistProfile: false,
        startUrl: "http://canary.example/",
      },
      ctl
    );
    try {
      const run = await handoff(port, session.id, ["Zq7-alpha-93"]);
      expect(run.refusals.length).toBeGreaterThan(0);
      for (const outcome of run.refusals) {
        expect(outcome.status).toBe("rejected");
        expect(
          outcome.status === "rejected" ? outcome.reason : undefined
        ).toBeInstanceOf(BrowserHeldError);
      }
      // Control: once handed back the agent can read again, so the refusals were the hold and not a broken browser.
      expect((await port.observe(session.id, ctl)).url).toContain(
        "canary.example"
      );
    } finally {
      await port.destroy(session.id, ctl);
    }
  }, 90_000);

  it("keeps what they typed out of the database, the logs and everything the model is given", async () => {
    const canaries = [
      "Zq7-alpha-93xK",
      "नमस्ते-बीटा-5521",
      "mira.canary+77@example.org",
    ];
    const client = new PGlite();
    const database = drizzle(client);
    await migrate(database, { migrationsFolder: "db/migrations" });
    await database
      .insert(user)
      .values({ id: "someone", name: "n", email: "someone@channel.invalid" });
    const logs = captureLogs();
    const port = newPort();
    const session = await port.create(
      {
        workspaceId: "w",
        persistProfile: false,
        startUrl: "http://canary.example/",
      },
      ctl
    );
    const seenByModel: string[] = [];
    let ending: LiveEnding | undefined;
    let toPhone: string[];
    try {
      const run = await handoff(port, session.id, canaries);
      ending = run.ending;
      toPhone = run.toPhone;
      // A count of fields (here one field tapped once per value), never of keys or characters.
      expect(ending?.filled).toBeGreaterThan(0);
      expect(ending?.filled).toBeLessThanOrEqual(canaries.length);
      // The page itself did get the text (positive control: the typing really happened).
      // (The field's value grows as each is typed after the last, so look for each inside what the site saw.)
      for (const canary of canaries)
        expect(typedAtSite.some((seen) => seen.includes(canary))).toBe(true);

      // The row the ending writes.
      const now = Date.now();
      const { id, token } = await mintLiveHandoff(database, {
        userId: "someone",
        workspaceId: "w",
        browserSessionId: session.id,
        taskId: "00000000-0000-4000-8000-000000000001",
        interactionId: "ask-1",
        conversationId: "c1",
        channel: "telegram",
        market: "us",
        reason: "details",
        now,
        linkMs: 600_000,
      });
      await claimLiveHandoff(database, {
        token,
        surface: "web",
        mayMove: false,
        now,
        sessionMs: 900_000,
      });
      await settleLiveHandoff(database, {
        id,
        to: "returned",
        from: "opened",
        now,
        filled: ending?.filled,
        keep: ending?.keep,
      });

      // What the model reads afterwards.
      const snapshot = await port.observe(session.id, ctl);
      const target = await port.target(session.id, { x: 40, y: 150 }, ctl);
      const shot = await port.capture(session.id, { kind: "viewport" }, ctl);
      seenByModel.push(
        JSON.stringify(snapshot),
        JSON.stringify(target),
        Buffer.from(shot).toString("latin1"),
        Buffer.from(shot).toString("base64")
      );
      seenByModel.push(
        JSON.stringify(
          handoffSummary({
            outcome: "handed_back",
            reason: "details",
            pageUrl: snapshot.url,
            heldMs: 60_000,
            page: snapshot,
            filled: ending?.filled,
            pressed: ending?.pressed ?? null,
          })
        )
      );
      expect(snapshot.text).toContain("You typed");

      // Every table, every column, as text.
      const tables = await database.execute<{ table_name: string }>(
        sql`select table_name from information_schema.tables where table_schema = 'public'`
      );
      const dump: string[] = [];
      for (const { table_name: name } of tables.rows) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One table at a time.
        const rows = await database.execute(sql.raw(`select * from "${name}"`));
        dump.push(JSON.stringify(rows.rows));
      }
      const wholeDb = dump.join("\n");
      expect(wholeDb).toContain(id);
      for (const canary of canaries) {
        expect(wholeDb).not.toContain(canary);
        expect(wholeDb).not.toContain(encodeURIComponent(canary));
        for (const text of logs.lines) expect(text).not.toContain(canary);
        for (const text of seenByModel) expect(text).not.toContain(canary);
        for (const text of toPhone) expect(text).not.toContain(canary);
      }
      expect(JSON.stringify(ending)).not.toContain(canaries[0]);
    } finally {
      logs.stop();
      await port.destroy(session.id, ctl);
      await client.close();
    }
    // The echo is hidden in the text the model reads, in every form.
    expect(seenByModel[0]).toContain("[yours]");
  }, 120_000);

  it("keeps a value out of what the model reads even after the caret is moved and more is typed", async () => {
    // A person types an email, taps back into the field near its start and types one more
    // character. The site echoes the field as it now stands. The scrubber must still hide it.
    const email = "asha.rao.canary@example.org";
    const port = newPort();
    const session = await port.create(
      {
        workspaceId: "w",
        persistProfile: false,
        startUrl: "http://canary.example/",
      },
      ctl
    );
    try {
      await handoff(port, session.id, [email, "Q"], true);
      const snapshot = await port.observe(session.id, ctl);
      const read = JSON.stringify(snapshot);
      expect(snapshot.text).toContain("You typed");
      expect(read).not.toContain(email);
      expect(read).not.toContain("asha.rao.canary");
    } finally {
      await port.destroy(session.id, ctl);
    }
  }, 90_000);

  it("keeps it out of a screenshot the model could be given: the typed field is masked", async () => {
    const port = newPort();
    const shots: string[] = [];
    const sessions: string[] = [];
    try {
      for (const canary of ["AAAA-same-length-1", "ZZZZ-same-length-2"]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One handoff after another.
        const session = await port.create(
          {
            workspaceId: "w",
            persistProfile: false,
            startUrl: "http://canary.example/plain",
          },
          ctl
        );
        sessions.push(session.id);
        // oxlint-disable-next-line eslint/no-await-in-loop -- One handoff after another.
        await handoff(port, session.id, [canary]);
        // oxlint-disable-next-line eslint/no-await-in-loop -- One handoff after another.
        const bytes = await port.capture(session.id, { kind: "viewport" }, ctl);
        shots.push(createHash("sha256").update(bytes).digest("hex"));
      }
      expect(shots[0]).toBe(shots[1]);
      // What the AGENT typed is masked too, by decision VS1: every field holding a value is
      // covered, whoever typed the value, so a picture never shows one.
      const agentShot = async (path: string, text: string) => {
        const own = await port.create(
          {
            workspaceId: "w",
            persistProfile: false,
            startUrl: `http://canary.example${path}`,
          },
          ctl
        );
        // One browser at a time: the deployment's cap counts the person's sessions above too.
        try {
          const read = await port.observe(own.id, ctl);
          const field = read.elements.find(
            (element) => element.name === "Your words"
          );
          if (!field) throw new Error("no field");
          await port.act(own.id, { type: "fill", ref: field.ref, text }, ctl);
          const bytes = await port.capture(own.id, { kind: "viewport" }, ctl);
          return createHash("sha256").update(bytes).digest("hex");
        } finally {
          await port.destroy(own.id, ctl).catch(() => undefined);
        }
      };
      const agentShots: string[] = [];
      const echoShots: string[] = [];
      for (const text of ["AAAA-same-length-1", "ZZZZ-same-length-2"]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One after another.
        agentShots.push(await agentShot("/plain", text));
        // oxlint-disable-next-line eslint/no-await-in-loop -- One after another.
        echoShots.push(await agentShot("/echo", text));
      }
      expect(agentShots[0]).toBe(agentShots[1]);
      // Control: the same values said again in the page's own text give different pictures. So
      // the identical pictures above are the mask, not a screenshot that ignores text.
      expect(echoShots[0]).not.toBe(echoShots[1]);
    } finally {
      for (const id of sessions) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Closing one at a time.
        await port.destroy(id, ctl).catch(() => undefined);
      }
    }
  }, 120_000);
});
