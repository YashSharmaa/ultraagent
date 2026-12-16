/**
 * The canary: whatever a person types through the live view, of four characters or more, never
 * appears in anything the agent reads afterwards, even when the page echoes it back in its own
 * text. A thousand random values on real Chromium, in Latin, Devanagari, digits, symbols and
 * spaces, each typed, handed back and read through `observe` and `target`.
 */
import { createServer } from "node:http";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { Ctl } from "@core/ports/common";
import { createLocalChromiumPort } from "../port";
import { PersonTrail } from "../scrub";
import { chromiumForSuite } from "@tests/helpers/chromium";

// Found on any machine, or skipped loudly; under CI a missing Chromium fails the suite (RC7).
const chromiumPath = chromiumForSuite("the canary on real Chromium") ?? "";
const haveChromium = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };

const page = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0">
<input id="secret" style="position:absolute;top:80px;left:16px;width:300px;height:44px" aria-label="Your words"
  oninput="document.getElementById('echo').textContent = 'You typed ' + this.value + ' just now'">
<p id="echo" style="position:absolute;top:140px;left:16px">Nothing yet</p>
<p style="position:absolute;top:200px;left:16px">Signed in as <span id="who"></span></p>
<script>document.getElementById('secret').addEventListener('change', (e) => { document.getElementById('who').textContent = e.target.value })</script>
</body></html>`;

/** A seeded generator, so a failure can be run again exactly. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 0x1_00_00_00_00;
  };
}

const alphabets = [
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
  "0123456789",
  "@._-+!#",
  "कखगघचछजझटठडढतथदधनपफबभमयरलवशसह",
  "ािीुूेैोौं",
];

function value(next: () => number) {
  const length = 4 + Math.floor(next() * 21);
  let out = "";
  while (Array.from(out).length < length) {
    const roll = next();
    if (roll < 0.1 && out.length > 0 && !out.endsWith(" ")) {
      out += " ";
      continue;
    }
    const alphabet =
      alphabets[Math.floor(next() * alphabets.length)] ?? alphabets[0] ?? "";
    const characters = Array.from(alphabet);
    out += characters[Math.floor(next() * characters.length)] ?? "x";
  }
  return out.trim().length >= 4 ? out.trim() : `${out.trim()}abcd`;
}

/** Whether any form of what they typed shows: as typed, with its spacing collapsed, or lowercased. */
function leaks(typed: string, read: string) {
  const collapsed = typed.replace(/\s+/gu, " ");
  const lower = read.toLowerCase();
  return (
    read.includes(typed) ||
    read.includes(collapsed) ||
    lower.includes(collapsed.toLowerCase())
  );
}

describe("the echo scrubber", () => {
  it("hides a run, its words, and their echo in other words, and keeps the rest", () => {
    const trail = new PersonTrail();
    trail.typed(1, "Asha Rao");
    trail.typed(2, "asha.rao@example.org");
    trail.typed(3, "ab");
    trail.seal();
    expect(trail.scrub("Signed in as asha.rao@example.org.")).toBe(
      "Signed in as [yours]."
    );
    expect(trail.scrub("Hello Asha Rao, welcome")).toBe(
      "Hello [yours] welcome"
    );
    expect(trail.scrub("ASHA is here")).toBe("[yours] is here");
    // A run under four characters is not sealed, so ordinary words stay.
    expect(trail.scrub("ab is short")).toBe("ab is short");
    expect(trail.scrub("Nothing of theirs")).toBe("Nothing of theirs");
    expect(trail.filled).toBe(3);
  });

  it("keeps nothing of the typing once sealed but hashes, and forgets an erased key", () => {
    const trail = new PersonTrail();
    trail.typed(1, "secretx");
    trail.erased(1);
    trail.seal();
    expect(trail.scrub("the secret word")).toBe("the [yours] word");
    // The erased x is not sealed, so it stays; what they kept is found inside the longer word
    // (requirement R2 of the wave 3b recheck), which before RC2 read "the secretx word".
    expect(trail.scrub("the secretx word")).toBe("the [yours]x word");
  });

  it("finds a value inside a longer word, each insertion on its own, and parts between its marks", () => {
    const trail = new PersonTrail();
    trail.typed(1, "asha.rao.canary@example.org");
    trail.typed(1, "Q");
    trail.typed(2, "first-value");
    trail.typed(2, "second9876");
    trail.seal();
    // The caret moved to the start and Q was typed: the page echoes one longer word.
    expect(trail.scrub("You typed Qasha.rao.canary@example.org just now")).toBe(
      "You typed Q[yours] just now"
    );
    // Two values spliced into one field, in either order, each found.
    expect(trail.scrub("got second9876first-value.")).not.toMatch(
      /second9876|first-value/u
    );
    // A character typed into the middle of a value still hides its parts.
    expect(trail.scrub("asha.raXo.canary@example.org")).not.toMatch(
      /asha|canary|example/u
    );
    expect(trail.scrub("Nothing of theirs here")).toBe(
      "Nothing of theirs here"
    );
    expect(JSON.stringify(trail)).not.toContain("secret");
  });

  // Ten thousand trails sealed and scrubbed, all CPU: 0.8 s under a load of 17, against the 5 s
  // default (decision DTS6).
  it("leaks nothing over ten thousand random values, with no browser", () => {
    const next = random(7);
    let leaked = 0;
    for (let index = 0; index < 10_000; index += 1) {
      const trail = new PersonTrail();
      const typed = value(next);
      trail.typed(1, typed);
      trail.seal();
      const read = trail.scrub(
        `You typed ${typed} just now. Signed in as ${typed}.`
      );
      if (leaks(typed, read)) leaked += 1;
    }
    console.log(`canary: scrubber alone, ${String(leaked)} leaks of 10000`);
    expect(leaked).toBe(0);
  }, 20_000);
});

let server: Server | undefined;
let sitePort = 0;

beforeAll(async () => {
  const site = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(page);
  });
  await new Promise<void>((resolve) => {
    site.listen(0, "127.0.0.1", resolve);
  });
  server = site;
  sitePort = z.object({ port: z.number() }).parse(site.address()).port;
});

afterAll(() => {
  server?.close();
});

describe.skipIf(!haveChromium)("the canary on real Chromium", () => {
  it("never shows a value typed through the live view, over a thousand random ones", async () => {
    const port = createLocalChromiumPort({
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
          fetch(`http://127.0.0.1:${String(sitePort)}${url.pathname}`, init),
      },
    });
    const session = await port.create(
      {
        workspaceId: "w",
        persistProfile: false,
        startUrl: "http://canary.example/",
      },
      ctl
    );
    const next = random(2026);
    let leaked = 0;
    const runs = 1000;
    const failures: string[] = [];
    try {
      /* oxlint-disable eslint/no-await-in-loop -- One value at a time, each through a whole handoff. */
      for (let index = 0; index < runs; index += 1) {
        const typed = value(next);
        await port.act(
          session.id,
          { type: "navigate", url: "http://canary.example/" },
          ctl
        );
        await port.control(session.id, "person", ctl);
        const view = await port.openLiveView(
          session.id,
          { width: 390, height: 844, dpr: 1, mobile: true, reason: "details" },
          ctl
        );
        if (view.kind !== "stream") throw new Error("no stream");
        await view.stream.tap(100, 102);
        await view.stream.insertText(typed);
        await view.stream.key("Tab");
        await port.control(session.id, "agent", ctl);
        const snapshot = await port.observe(session.id, ctl);
        const target = await port.target(session.id, { x: 40, y: 150 }, ctl);
        const read = `${JSON.stringify(snapshot)}\n${JSON.stringify(target)}`;
        const echoed = snapshot.text.includes("You typed");
        if (leaks(typed, read) || !echoed) {
          leaked += 1;
          if (failures.length < 5) {
            const where = Object.entries({ ...snapshot, target })
              .filter(([, field]) => leaks(typed, JSON.stringify({ field })))
              .map(([key]) => key);
            failures.push(
              `${JSON.stringify(typed)} ${echoed ? "in" : "not echoed"} ${where.join(",")}`
            );
          }
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
    } finally {
      await port.destroy(session.id, ctl);
    }
    console.log(
      `canary: real Chromium, ${String(leaked)} leaks of ${String(runs)}${failures.length > 0 ? `, e.g. ${failures.join(", ")}` : ""}`
    );
    expect(leaked).toBe(0);
  }, 600_000);
});
