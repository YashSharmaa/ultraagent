/**
 * The landing page's layout on real Chromium, at the sizes the site audit of 2026-11-28 and the cold
 * review of LND5 measured (LND10): the built site served from a temporary folder, as Pages serves
 * it. Checked at each size: nothing scrolls sideways; both header links are shown, and the last one
 * ends on the gutter with its tap area inside the screen; on a phone held sideways and on a small
 * phone, "Get the code" is on the first screen; on an upright phone the example chat follows the
 * words (OSS7); on a computer the hero is the one screen; and on a phone held sideways, each beat
 * of the example chat (the ask, the answer with its link, the page it made) is seen inside the
 * chat's box at its own moment.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { chromium } from "playwright-core";
import type { Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { chromiumForSuite } from "@tests/helpers/chromium";

const chromiumPath = chromiumForSuite("the landing page's layout") ?? "";
const haveChromium = chromiumPath !== "";
const out = join(tmpdir(), `site-layout-${randomUUID()}`);
const types = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css"],
  [".js", "text/javascript"],
  [".webp", "image/webp"],
  [".woff2", "font/woff2"],
  [".svg", "image/svg+xml"],
]);

let server: Server;
let origin = "";
let browser: Browser | undefined;

beforeAll(async () => {
  execFileSync(
    join("node_modules", ".bin", "tsx"),
    ["scripts/build-site.ts", "--out", out],
    { stdio: ["ignore", "ignore", "pipe"] }
  );
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://site.invalid").pathname;
    const file = normalize(join(out, path === "/" ? "index.html" : path));
    if (!file.startsWith(out) || !existsSync(file)) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, {
      "content-type": types.get(extname(file)) ?? "application/octet-stream",
    });
    response.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  origin = `http://127.0.0.1:${String(port)}`;
  if (haveChromium) {
    browser = await chromium.launch({ executablePath: chromiumPath });
  }
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await new Promise((resolve) => {
    server.close(resolve);
  });
  rmSync(out, { recursive: true, force: true });
});

const measured = z.object({
  scrollWidth: z.number(),
  scrollHeight: z.number(),
  shown: z.array(z.string()),
  gutter: z.number(),
  lastText: z.number(),
  lastBox: z.number(),
  actBottom: z.number(),
  askBottom: z.number(),
  replyBottom: z.number(),
  factsBottom: z.number(),
  demoTop: z.number(),
});

/** The page at one size, settled, with its header and its action measured. */
async function at(width: number, height: number) {
  if (!browser) throw new Error("No Chromium.");
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: width < 600 || height < 500,
    hasTouch: width < 600 || height < 500,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await page.goto(`${origin}/`, { waitUntil: "load" });
  const facts = measured.parse(
    await page.evaluate(() => {
      const shown = [...document.querySelectorAll(".top .links a")].filter(
        (link) => link instanceof HTMLElement && link.offsetParent !== null
      );
      const last = shown.at(-1);
      const range = document.createRange();
      if (last) range.selectNodeContents(last);
      const top = document.querySelector(".top");
      return {
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        shown: shown.map((link) =>
          link instanceof HTMLElement ? link.innerText.trim() : ""
        ),
        gutter: top ? top.getBoundingClientRect().right : 0,
        lastText: range.getBoundingClientRect().right,
        lastBox: last?.getBoundingClientRect().right ?? Infinity,
        actBottom:
          document.querySelector(".act")?.getBoundingClientRect().bottom ??
          Infinity,
        askBottom:
          document.querySelector(".say.you")?.getBoundingClientRect().bottom ??
          Infinity,
        replyBottom:
          document
            .querySelector(".thread > .say.agent:not(.card)")
            ?.getBoundingClientRect().bottom ?? Infinity,
        factsBottom:
          document.querySelector(".facts")?.getBoundingClientRect().bottom ??
          Infinity,
        demoTop:
          document.querySelector(".demo")?.getBoundingClientRect().top ?? 0,
      };
    })
  );
  return { context, page, facts };
}

describe("the landing page's layout", () => {
  it.skipIf(!haveChromium)(
    "shows both header links inside the gutter and scrolls nothing sideways, from 320 wide",
    async () => {
      for (const [width, height] of [
        [320, 568],
        [360, 740],
        [375, 667],
        [390, 844],
        [667, 331],
        [932, 430],
        [1280, 720],
        [1440, 900],
      ] as const) {
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        const { context, facts } = await at(width, height);
        expect({ width, scroll: facts.scrollWidth }).toEqual({
          width,
          scroll: width,
        });
        // Exactly the two links, both shown: GitHub, and enterprise in its long form or, on a
        // phone, its short one (OSS7).
        expect({ width, shown: facts.shown }).toEqual({
          width,
          shown: [
            "GitHub",
            width < 576 ? "Enterprise" : "Contact us for enterprise",
          ],
        });
        // The last link's words end on the content's edge, and its tap area inside the screen.
        expect({
          width,
          onGutter: facts.lastText - facts.gutter <= 0.5,
        }).toEqual({ width, onGutter: true });
        expect({ width, inside: facts.lastBox <= width }).toEqual({
          width,
          inside: true,
        });
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        await context.close();
      }
    },
    120_000
  );

  it.skipIf(!haveChromium)(
    "puts Get the code on the first screen of a small phone and of every phone held sideways",
    async () => {
      for (const [width, height] of [
        [360, 740],
        [667, 331],
        [915, 412],
        [932, 430],
        [1000, 450],
      ] as const) {
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        const { context, facts } = await at(width, height);
        expect({ width, height, onScreen: facts.actBottom <= height }).toEqual({
          width,
          height,
          onScreen: true,
        });
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        await context.close();
      }
    },
    120_000
  );

  // The hero alone (OSS7): on an upright phone the action is on the first screen and the example
  // chat follows the words and their three facts, one column; on a computer the whole page is the
  // one screen, the chat's ask and answer on it beside the words.
  it.skipIf(!haveChromium)(
    "puts the example chat under the words on an upright phone, and keeps a computer's page to one screen",
    async () => {
      for (const [width, height] of [
        [320, 568],
        [360, 740],
        [375, 667],
        [390, 844],
      ] as const) {
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        const { context, facts } = await at(width, height);
        expect({
          width,
          height,
          action: facts.actBottom <= height,
          chatUnderWords: facts.demoTop >= facts.factsBottom,
        }).toEqual({
          width,
          height,
          action: true,
          chatUnderWords: true,
        });
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        await context.close();
      }
      for (const [width, height] of [
        [1280, 720],
        [1440, 900],
      ] as const) {
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        const { context, facts } = await at(width, height);
        expect({
          width,
          height,
          oneScreen: facts.scrollHeight <= height,
          ask: facts.askBottom <= height,
          answer: facts.replyBottom <= height,
        }).toEqual({
          width,
          height,
          oneScreen: true,
          ask: true,
          answer: true,
        });
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        await context.close();
      }
    },
    120_000
  );

  it.skipIf(!haveChromium)(
    "shows each beat of the example chat inside its box on a phone held sideways",
    async () => {
      for (const [width, height] of [
        [667, 331],
        [915, 412],
        [932, 430],
        [1000, 450],
      ] as const) {
        if (!browser) throw new Error("No Chromium.");
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        const context = await browser.newContext({
          viewport: { width, height },
          isMobile: true,
          hasTouch: true,
        });
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        const page = await context.newPage();
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        await page.goto(`${origin}/`, { waitUntil: "load" });
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        await page.waitForFunction(() =>
          document.querySelector(".demo")?.classList.contains("playing")
        );
        // A moment of the turn (seconds from its start), each beat's opacity and whether it sits
        // inside the chat under its header. The loop starts 7.8 s in, so a moment T is 4.2 s on.
        for (const [moment, beats] of [
          [1.2, [".say.you"]],
          [5.6, [".say.you", ".thread > .say.agent:not(.card)", ".card"]],
          [9, [".made"]],
        ] as const) {
          /* oxlint-disable-next-line eslint/no-await-in-loop -- One moment at a time. */
          const seen = await page.evaluate(
            ({ moment: when, beats: wanted }) => {
              for (const animation of document.getAnimations()) {
                const name =
                  animation instanceof CSSAnimation
                    ? animation.animationName
                    : "";
                if (!name.startsWith("demo-") || name === "demo-dot") continue;
                animation.pause();
                animation.currentTime = ((when + 4.2) % 12) * 1000;
              }
              const box = document.querySelector(".phone");
              const head = document.querySelector(".chat-head");
              if (!box || !head) return [];
              const inside = box.getBoundingClientRect();
              const below = head.getBoundingClientRect().bottom;
              return wanted.map((beat) => {
                const element = document.querySelector(beat);
                if (!element) return { beat, shown: false };
                const place = element.getBoundingClientRect();
                return {
                  beat,
                  shown:
                    Number(getComputedStyle(element).opacity) > 0.9 &&
                    place.top >= below - 0.5 &&
                    place.bottom <= inside.bottom + 0.5,
                };
              });
            },
            { moment, beats }
          );
          expect({ width, height, moment, seen }).toEqual({
            width,
            height,
            moment,
            seen: beats.map((beat) => ({ beat, shown: true })),
          });
        }
        // As the turn fades (11.2 to 11.8 s), the page fades alone: the ask and the answer under it
        // stepped out once it opened, so no words show through it (LND15).
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        const fading = await page.evaluate(() => {
          for (const animation of document.getAnimations()) {
            const name =
              animation instanceof CSSAnimation ? animation.animationName : "";
            if (!name.startsWith("demo-") || name === "demo-dot") continue;
            animation.pause();
            animation.currentTime = ((11.5 + 4.2) % 12) * 1000;
          }
          const [made, ask, answer] = [
            ".made",
            ".say.you",
            ".thread > .say.agent:not(.card)",
          ].map(
            (selector) =>
              Math.round(
                Number(
                  getComputedStyle(
                    document.querySelector(selector) ?? document.body
                  ).opacity
                ) * 100
              ) / 100
          );
          return {
            page: (made ?? 0) > 0.05,
            ask: ask ?? 1,
            answer: answer ?? 1,
          };
        });
        expect({ width, height, fading }).toEqual({
          width,
          height,
          fading: { page: true, ask: 0, answer: 0 },
        });
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        await context.close();
      }
    },
    120_000
  );
});
