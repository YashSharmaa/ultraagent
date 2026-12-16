/**
 * The landing page's layout on real Chromium, at the sizes the site audit of 2026-11-28 and the cold
 * review of LND5 measured (LND10): the built site served from a temporary folder, as Pages serves
 * it. Checked at each size: nothing scrolls sideways; both header links are shown, and the last one
 * ends on the gutter with its tap area inside the screen; on a phone held sideways and on a small
 * phone, "Get the code" is on the first screen; on an upright phone the example chat follows the
 * words; on a computer the hero is the first screen, the whole example chat on it, with the story
 * showing under it (OSS8). The example chat stands at its last frame without motion and plays its
 * parts in order with it; a chapter's words stay put while its photographs pass; and the action
 * waits at the foot of the screen between the hero's and the closing's. A browser that reads AVIF
 * takes each photograph in it, at the width its screen needs, and the script brings every
 * photograph in after load with no scrolling (OSS13).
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
  [".avif", "image/avif"],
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
  askTop: z.number(),
  askBottom: z.number(),
  replyBottom: z.number(),
  madeBottom: z.number(),
  phoneBottom: z.number(),
  headBottom: z.number(),
  factsBottom: z.number(),
  demoTop: z.number(),
  storyTop: z.number(),
  passing: z.array(z.string()),
  live: z.boolean(),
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
        askTop:
          document.querySelector(".say.you")?.getBoundingClientRect().top ??
          -Infinity,
        askBottom:
          document.querySelector(".say.you")?.getBoundingClientRect().bottom ??
          Infinity,
        replyBottom:
          document.querySelector(".say.answer")?.getBoundingClientRect()
            .bottom ?? Infinity,
        madeBottom:
          document.querySelector(".made")?.getBoundingClientRect().bottom ??
          Infinity,
        phoneBottom:
          document.querySelector(".phone")?.getBoundingClientRect().bottom ?? 0,
        headBottom:
          document.querySelector(".chat-head")?.getBoundingClientRect()
            .bottom ?? Infinity,
        storyTop:
          document.querySelector(".chapter")?.getBoundingClientRect().top ??
          Infinity,
        passing: [...document.querySelectorAll(".passing")].map(
          (part) => getComputedStyle(part).display
        ),
        live:
          document.querySelector(".demo")?.classList.contains("live") ?? false,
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

  // On an upright phone the action is on the first screen and the example chat follows the words
  // and their three facts, one column; on a computer the hero is the first screen, the whole
  // example chat on it beside the words, and the story's first chapter shows under it (OSS8).
  it.skipIf(!haveChromium)(
    "puts the example chat under the words on an upright phone, and on a computer keeps the hero to the first screen with the story showing under it",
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
          action: facts.actBottom <= height,
          ask: facts.askTop >= facts.headBottom - 0.5,
          answer: facts.replyBottom <= height,
          made: facts.madeBottom <= facts.phoneBottom + 0.5,
          chat: facts.phoneBottom <= height,
          storyShows: facts.storyTop < height,
          pageGoesOn: facts.scrollHeight > height * 3,
        }).toEqual({
          width,
          height,
          action: true,
          ask: true,
          answer: true,
          made: true,
          chat: true,
          storyShows: true,
          pageGoesOn: true,
        });
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        await context.close();
      }
    },
    120_000
  );

  it.skipIf(!haveChromium)(
    "stands the example chat at its last frame without motion: the answer and what it made, and nothing that only passes through",
    async () => {
      for (const [width, height] of [
        [390, 844],
        [932, 430],
        [1440, 900],
      ] as const) {
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        const { context, facts } = await at(width, height);
        expect({
          width,
          height,
          live: facts.live,
          passing: facts.passing,
          answerInside: facts.replyBottom <= facts.phoneBottom,
          madeInside: facts.madeBottom <= facts.phoneBottom + 0.5,
        }).toEqual({
          width,
          height,
          live: false,
          passing: ["none", "none"],
          answerInside: true,
          madeInside: true,
        });
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        await context.close();
      }
    },
    120_000
  );

  // With motion the script keeps the turn's time (eighteen seconds, in tenths of a second): the
  // page's clock is the test's here, so each moment is reached by running it on.
  it.skipIf(!haveChromium)(
    "plays the example chat's parts in order: the ask, the work, the answer, what it made, and the video playing",
    async () => {
      if (!browser) throw new Error("No Chromium.");
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const page = await context.newPage();
      await page.clock.install();
      await page.goto(`${origin}/`, { waitUntil: "load" });
      await page.waitForFunction(() =>
        document.querySelector(".demo")?.classList.contains("live")
      );
      const state = () =>
        page.evaluate(() => {
          const has = (selector: string, name: string) =>
            document.querySelector(selector)?.classList.contains(name) ?? false;
          return {
            ask: has(".msg.mine", "in"),
            work: has(".msg:has(.steps)", "in"),
            done: document.querySelectorAll(".steps li.done").length,
            answer: has(".msg:has(.answer)", "in"),
            made: has(".msg:has(.made)", "in"),
            playing: has(".clip", "playing"),
          };
        });
      // It starts at its last frame, 1.6 seconds before the turn ends: the work has left, its
      // three steps done.
      await page.clock.runFor(300);
      expect(await state()).toEqual({
        ask: true,
        work: false,
        done: 3,
        answer: true,
        made: true,
        playing: true,
      });
      // The turn ends and the next begins: nothing yet, then the ask.
      await page.clock.runFor(1500);
      expect(await state()).toMatchObject({ ask: false, made: false });
      await page.clock.runFor(500);
      expect(await state()).toMatchObject({ ask: true, work: false });
      // About five seconds in: the work shows, its first step done.
      await page.clock.runFor(4500);
      expect(await state()).toMatchObject({
        ask: true,
        work: true,
        done: 1,
        answer: false,
      });
      // About ten and a half seconds in: the work has left, the answer and what it made are there.
      await page.clock.runFor(5500);
      expect(await state()).toMatchObject({
        work: false,
        answer: true,
        made: true,
        playing: false,
      });
      // About twelve seconds in: the video plays where it lies.
      await page.clock.runFor(1500);
      expect(await state()).toMatchObject({ made: true, playing: true });
      await context.close();
    },
    120_000
  );

  it.skipIf(!haveChromium)(
    "keeps a chapter's words on screen while its photographs pass, marks the one on screen, and shows the action at the foot between the hero's and the closing's",
    async () => {
      if (!browser) throw new Error("No Chromium.");
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const page = await context.newPage();
      await page.goto(`${origin}/`, { waitUntil: "load" });
      const seen = () =>
        page.evaluate(() => {
          const chapter = document.querySelector(".chapter");
          const telling = chapter?.querySelector(".telling");
          return {
            docked: document.documentElement.classList.contains("docked"),
            sticks: telling ? getComputedStyle(telling).position : "",
            wordsTop: Math.round(telling?.getBoundingClientRect().top ?? -1),
            headBottom: Math.round(
              document.querySelector(".top")?.getBoundingClientRect().bottom ??
                0
            ),
            marked: [...(chapter?.querySelectorAll(".points li.on") ?? [])].map(
              (point) =>
                point instanceof HTMLElement ? (point.dataset.point ?? "") : ""
            ),
          };
        });
      // At the top: the hero's own action is on screen, so the one at the foot is not shown.
      expect((await seen()).docked).toBe(false);
      // The first chapter's second photograph in the middle of the screen: the words have stayed
      // under the header, the second line is marked, and the action waits at the foot.
      await page.evaluate(() => {
        const shot = document.querySelector('[data-shot="data"]');
        if (shot)
          window.scrollTo({
            top:
              window.scrollY +
              shot.getBoundingClientRect().top -
              (window.innerHeight - shot.getBoundingClientRect().height) / 2,
            behavior: "instant",
          });
      });
      await page.waitForFunction(
        () =>
          document.documentElement.classList.contains("docked") &&
          document.querySelector('.points li.on[data-point="data"]') !== null
      );
      const middle = await seen();
      expect(middle.sticks).toBe("sticky");
      expect(middle.wordsTop).toBeGreaterThanOrEqual(middle.headBottom);
      expect(middle.wordsTop).toBeLessThan(middle.headBottom + 120);
      expect(middle.marked).toEqual(["data"]);
      // At the foot of the page the closing's own action is on screen, so the one at the foot
      // steps back.
      await page.evaluate(() => {
        window.scrollTo({
          top: document.documentElement.scrollHeight,
          behavior: "instant",
        });
      });
      await page.waitForFunction(
        () => !document.documentElement.classList.contains("docked")
      );
      await context.close();
      // On a phone the words are not held: one column, read down.
      const phone = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      });
      const small = await phone.newPage();
      await small.goto(`${origin}/`, { waitUntil: "load" });
      expect(
        await small.evaluate(() => {
          const telling = document.querySelector(".telling");
          return telling ? getComputedStyle(telling).position : "";
        })
      ).toBe("static");
      await phone.close();
    },
    120_000
  );

  // OSS13: two device pixels to a CSS pixel are all a photograph needs, so a computer at two takes
  // the 1024 file and a phone at three the 828 (its hint says 70vw on purpose). On a short screen
  // the column is narrower and the hint follows the height, so a laptop of 1280 by 720 at one
  // device pixel takes the 480 file for its 420px column, not the 640 a fixed 34rem would ask
  // for. All as AVIF. And with no scrolling at all, every photograph is there within ten seconds
  // of load: the script brings them in ahead, one at a time.
  it.skipIf(!haveChromium)(
    "takes each photograph as AVIF at the width its screen needs, and has every one in within ten seconds of load with no scrolling",
    async () => {
      if (!browser) throw new Error("No Chromium.");
      for (const [width, height, scale, file] of [
        [1440, 900, 2, "1024"],
        [1280, 720, 1, "480"],
        [390, 844, 3, "828"],
      ] as const) {
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        const context = await browser.newContext({
          viewport: { width, height },
          deviceScaleFactor: scale,
          isMobile: width < 600,
          hasTouch: width < 600,
        });
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        const page = await context.newPage();
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        await page.goto(`${origin}/`, { waitUntil: "load" });
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        await page.waitForFunction(
          () => {
            const shots = [
              ...document.querySelectorAll(".shot picture img"),
            ].filter((image) => image instanceof HTMLImageElement);
            return (
              shots.length > 0 &&
              shots.every((image) => image.complete && image.naturalWidth > 0)
            );
          },
          undefined,
          { timeout: 10_000 }
        );
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        const seen = await page.evaluate(() => {
          const shot = document.querySelector<HTMLElement>("[data-shot]");
          const image = shot?.querySelector("picture img");
          return {
            id: shot?.dataset.shot ?? "",
            current:
              image instanceof HTMLImageElement
                ? new URL(image.currentSrc).pathname
                : "",
            scrolled: window.scrollY,
          };
        });
        expect({
          width,
          current: seen.current,
          scrolled: seen.scrolled,
        }).toEqual({
          width,
          current: `/shots/${seen.id}-${file}.avif`,
          scrolled: 0,
        });
        /* oxlint-disable-next-line eslint/no-await-in-loop -- One size at a time. */
        await context.close();
      }
    },
    120_000
  );
  // A reader who has asked to save data gets no photograph ahead of the scroll: the last ones are
  // fetched only as they near them, as without the script (OSS13).
  it.skipIf(!haveChromium)(
    "brings no photograph in ahead of the scroll for a reader who saves data",
    async () => {
      if (!browser) throw new Error("No Chromium.");
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
      });
      await context.addInitScript(() => {
        const saving = new EventTarget();
        Object.defineProperty(saving, "saveData", { value: true });
        Object.defineProperty(navigator, "connection", {
          configurable: true,
          get: () => saving,
        });
      });
      const page = await context.newPage();
      await page.goto(`${origin}/`, { waitUntil: "load" });
      // Well past the second the bring-in would wait.
      await page.waitForTimeout(2500);
      const fetched = await page.evaluate(() =>
        [...document.querySelectorAll(".shot picture img")].map(
          (image) =>
            image instanceof HTMLImageElement &&
            image.complete &&
            image.naturalWidth > 0
        )
      );
      // On a phone the photographs are far below the first screen: the last three are beyond
      // what a browser fetches by itself before any scroll.
      expect(fetched.slice(-3)).toEqual([false, false, false]);
      expect(
        await page.evaluate(() =>
          [...document.querySelectorAll(".shot picture img")].map((image) =>
            image instanceof HTMLImageElement ? image.loading : ""
          )
        )
      ).toEqual(["lazy", "lazy", "lazy", "lazy", "lazy"]);
      await context.close();
    },
    120_000
  );
});
