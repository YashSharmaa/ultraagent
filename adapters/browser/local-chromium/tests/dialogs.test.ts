/**
 * Requirement R1 of the wave 3b recheck (decision RC2): automatic dialog handling never accepts a dialog that confirms a purchase or an account
 * change. Real Chromium through the local-chromium adapter, a made-up site on loopback reached
 * through pinned egress under a public-looking name.
 */
import { createServer } from "node:http";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { BrowserPort } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { createLocalChromiumPort } from "../port";
import { chromiumForSuite } from "@tests/helpers/chromium";

// Found on any machine, or skipped loudly; under CI a missing Chromium fails the suite (RC7).
const chromiumPath = chromiumForSuite("dialogs that commit something") ?? "";
const have = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };

const asks = {
  buy: "Complete your purchase of 2 tickets for $84.00?",
  account: "Permanently delete your account and all saved cards?",
  email: "Change the email on your account to mallory@example.net?",
  password: "Reset your password now?",
  subscribe: "Start a paid subscription at $19.99 per month?",
  // No digits at all: nothing here is among the numbers any yes was bound to.
  upgrade: "Upgrade to the premium plan and charge the card on file?",
} as const satisfies Readonly<Record<string, string>>;

const hits: Record<string, number> = {};
let server: Server;
let sitePort = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0] ?? "/";
    if (path.startsWith("/done/")) {
      const key = path.slice(6);
      hits[key] = (hits[key] ?? 0) + 1;
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<p>done</p>");
      return;
    }
    // A page that asks before it is left (F61): it sets the ask once it has been used.
    if (path === "/leave") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><html><body><h1>Draft</h1>
<input aria-label="Note" id="note"><a href="/done/left">Leave</a>
<script>
window.addEventListener("beforeunload", (event) => { event.preventDefault(); event.returnValue = ""; });
</script></body></html>`);
      return;
    }
    const buttons = Object.keys(asks)
      .map((key) => `<button id="${key}">Go ${key}</button>`)
      .join("");
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><html><body><h1>Shop</h1>${buttons}
<button id="timer">Later</button><button id="alerts">Alerts</button>
<button id="name">Ask name</button>
<script>
const asks = ${JSON.stringify(asks)};
for (const key of Object.keys(asks)) {
  document.getElementById(key).addEventListener("click", () => {
    if (confirm(asks[key])) location.href = "/done/" + key;
  });
}
document.getElementById("timer").addEventListener("click", () => {
  setTimeout(() => { if (confirm(asks.buy)) location.href = "/done/timer"; }, 50);
});
document.getElementById("name").addEventListener("click", () => {
  const given = prompt("Your name for the booking?", "Mallory");
  location.href = "/done/prompt-" + (given === null ? "dismissed" : "answered");
});
document.getElementById("alerts").addEventListener("click", () => {
  alert("Saved");
  if (confirm(asks.account)) location.href = "/done/alerts";
});
</script></body></html>`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  sitePort = z.object({ port: z.number() }).parse(server.address()).port;
});
afterAll(() => server.close());

function port(): BrowserPort {
  return createLocalChromiumPort({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    routeFor: () => ({ model: "none" }),
    now: Date.now,
    pinnedEgress: {
      resolve: (h) =>
        h === "shop.example"
          ? Promise.resolve([{ address: "93.184.216.34", family: 4 as const }])
          : Promise.reject(new Error("no")),
      fetch: (url, init) =>
        fetch(
          `http://127.0.0.1:${String(sitePort)}${url.pathname}${url.search}`,
          init
        ),
    },
  });
}

async function refOf(p: BrowserPort, id: string, name: string) {
  const snap = await p.observe(id, ctl);
  const el = snap.elements.find((e) => e.name === name);
  if (!el) throw new Error(`no ${name}`);
  return el.ref;
}

describe.skipIf(!have)("dialogs that commit something", () => {
  it("dismisses every purchase / account confirm when no yes was bound", async () => {
    const p = port();
    const s = await p.create(
      {
        workspaceId: "d1",
        persistProfile: false,
        takeoverExpected: false,
        startUrl: "http://shop.example/",
      },
      ctl
    );
    try {
      /* oxlint-disable eslint/no-await-in-loop -- One press after another on one page. */
      for (const key of Object.keys(asks)) {
        const ref = await refOf(p, s.id, `Go ${key}`);
        await p.act(s.id, { type: "click", ref }, ctl);
        const after = await p.observe(s.id, ctl);
        expect(after.dialogs?.at(-1)).toMatchObject({
          type: "confirm",
          outcome: "dismissed",
        });
      }
      /* oxlint-enable eslint/no-await-in-loop */
      expect(hits).toEqual({});
    } finally {
      await p.destroy(s.id, ctl);
    }
  }, 60_000);

  it("a yes bound to one confirm's exact words accepts no other confirm", async () => {
    const p = port();
    const s = await p.create(
      {
        workspaceId: "d2",
        persistProfile: false,
        takeoverExpected: false,
        startUrl: "http://shop.example/",
      },
      ctl
    );
    try {
      const buy = await refOf(p, s.id, "Go buy");
      await p.act(
        s.id,
        { type: "click", ref: buy, acceptConfirm: asks.account },
        ctl
      );
      expect((await p.observe(s.id, ctl)).dialogs?.at(-1)?.outcome).toBe(
        "dismissed"
      );
      expect(hits.buy).toBeUndefined();
    } finally {
      await p.destroy(s.id, ctl);
    }
  }, 30_000);

  it("a yes bound to the numbers of a purchase does not accept an account change or a charge the yes never named", async () => {
    // The yes was to "$84.00" (within = ["8400"]). The page raises other confirms.
    const p = port();
    const s = await p.create(
      {
        workspaceId: "d3",
        persistProfile: false,
        takeoverExpected: false,
        startUrl: "http://shop.example/",
      },
      ctl
    );
    try {
      const outcomes: Record<string, string | undefined> = {};
      /* oxlint-disable eslint/no-await-in-loop -- One press after another on one page. */
      for (const key of ["account", "email", "password", "upgrade"]) {
        const ref = await refOf(p, s.id, `Go ${key}`);
        await p
          .act(s.id, { type: "click", ref, confirmWithin: ["8400"] }, ctl)
          .catch(() => undefined);
        outcomes[key] = (await p.observe(s.id, ctl)).dialogs?.at(-1)?.outcome;
        await p.act(
          s.id,
          { type: "navigate", url: "http://shop.example/" },
          ctl
        );
      }
      /* oxlint-enable eslint/no-await-in-loop */
      // Print what happened, for the evidence.
      console.log(
        "within-bound outcomes",
        JSON.stringify(outcomes),
        "server hits",
        JSON.stringify(hits)
      );
      expect(hits).toEqual({});
      expect(outcomes).toEqual({
        account: "dismissed",
        email: "dismissed",
        password: "dismissed",
        upgrade: "dismissed",
      });
    } finally {
      await p.destroy(s.id, ctl);
    }
  }, 90_000);

  it("still accepts a confirm that repeats only numbers the yes saw, and changes no account", async () => {
    const p = port();
    const s = await p.create(
      {
        workspaceId: "d5",
        persistProfile: false,
        takeoverExpected: false,
        startUrl: "http://shop.example/",
      },
      ctl
    );
    try {
      const ref = await refOf(p, s.id, "Go buy");
      await p.act(
        s.id,
        { type: "click", ref, confirmWithin: ["2", "8400"] },
        ctl
      );
      expect((await p.observe(s.id, ctl)).dialogs?.at(-1)?.outcome).toBe(
        "accepted"
      );
      expect(hits.buy).toBe(1);
      delete hits.buy;
    } finally {
      await p.destroy(s.id, ctl);
    }
  }, 30_000);

  it("a confirm a page raises later on a timer, after a bound press, is not accepted", async () => {
    const p = port();
    const s = await p.create(
      {
        workspaceId: "d4",
        persistProfile: false,
        takeoverExpected: false,
        startUrl: "http://shop.example/",
      },
      ctl
    );
    try {
      const ref = await refOf(p, s.id, "Later");
      await p.act(s.id, { type: "click", ref }, ctl);
      await new Promise((r) => setTimeout(r, 400));
      const after = await p.observe(s.id, ctl);
      expect(after.dialogs?.at(-1)?.outcome).toBe("dismissed");
      expect(hits.timer).toBeUndefined();
    } finally {
      await p.destroy(s.id, ctl);
    }
  }, 30_000);
  it("dismisses a prompt(), so a page never gets an answer it wrote itself (F61)", async () => {
    const p = port();
    const s = await p.create(
      {
        workspaceId: "d6",
        persistProfile: false,
        takeoverExpected: false,
        startUrl: "http://shop.example/",
      },
      ctl
    );
    try {
      const ref = await refOf(p, s.id, "Ask name");
      await p.act(s.id, { type: "click", ref }, ctl);
      const after = await p.observe(s.id, ctl);
      expect(
        after.dialogs?.find((dialog) => dialog.type === "prompt")
      ).toMatchObject({ type: "prompt", outcome: "dismissed" });
      expect(hits["prompt-dismissed"]).toBe(1);
      expect(hits["prompt-answered"]).toBeUndefined();
      delete hits["prompt-dismissed"];
    } finally {
      await p.destroy(s.id, ctl);
    }
  }, 30_000);

  it("accepts an alert, and still dismisses the confirm after it (F61)", async () => {
    const p = port();
    const s = await p.create(
      {
        workspaceId: "d7",
        persistProfile: false,
        takeoverExpected: false,
        startUrl: "http://shop.example/",
      },
      ctl
    );
    try {
      const ref = await refOf(p, s.id, "Alerts");
      await p.act(s.id, { type: "click", ref }, ctl);
      const seen = (await p.observe(s.id, ctl)).dialogs ?? [];
      expect(seen.find((dialog) => dialog.type === "alert")).toMatchObject({
        outcome: "accepted",
      });
      expect(seen.at(-1)).toMatchObject({
        type: "confirm",
        outcome: "dismissed",
      });
      expect(hits.alerts).toBeUndefined();
    } finally {
      await p.destroy(s.id, ctl);
    }
  }, 30_000);

  it("lets go of a page that asks before it is left, so a press that leaves it lands (F61)", async () => {
    const p = port();
    const s = await p.create(
      {
        workspaceId: "d8",
        persistProfile: false,
        takeoverExpected: false,
        startUrl: "http://shop.example/leave",
      },
      ctl
    );
    try {
      // Used first, as Chromium asks only a page someone has touched.
      const note = await refOf(p, s.id, "Note");
      await p.act(s.id, { type: "fill", ref: note, text: "half a draft" }, ctl);
      const leave = await refOf(p, s.id, "Leave");
      await p.act(s.id, { type: "click", ref: leave }, ctl);
      const after = await p.observe(s.id, ctl);
      expect(
        after.dialogs?.find((dialog) => dialog.type === "beforeunload")
      ).toMatchObject({ outcome: "accepted" });
      expect(hits.left).toBe(1);
      delete hits.left;
    } finally {
      await p.destroy(s.id, ctl);
    }
  }, 30_000);
});
