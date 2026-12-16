/**
 * A hosted page on a phone, on real Chromium (wave 4, A). The made-up page with one of every block
 * is served the way `agent/channels/files.ts` serves one, under the same policy and script hash,
 * to an iPhone-sized touch screen in light and dark. Checked: nothing scrolls the page sideways,
 * every picture decodes, nothing is fetched but the page and its own share calls, the policy blocks
 * nothing of ours, and the share box asks first, makes a link, shows it and stops it. Screenshots
 * of both themes are left in the system's temporary folder for a person to look at.
 */
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import type { Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pageHtml } from "@core/pages/render";
import { pageContentPolicy, pageScript } from "@core/pages/script";
import { pageCopy, samplePage } from "@tests/fixtures/pages/sample";
import { chromiumForSuite } from "@tests/helpers/chromium";

const chromiumPath = chromiumForSuite("a hosted page on a phone") ?? "";
const haveChromium = chromiumPath !== "";
const ownerToken = "o".repeat(43);
const shareToken = "s".repeat(44);
const hash = createHash("sha256").update(pageScript).digest("base64");

let server: Server;
let origin = "";
let browser: Browser | undefined;
const calls: string[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = request.url ?? "";
    calls.push(`${request.method ?? ""} ${path}`);
    if (request.method === "POST" && path.endsWith("/share")) {
      const ok = request.headers["x-page-action"] === "1";
      response.writeHead(ok ? 200 : 403, {
        "content-type": "application/json",
      });
      response.end(
        ok ? JSON.stringify({ url: `${origin}/files/${shareToken}` }) : ""
      );
      return;
    }
    if (request.method === "POST" && path.endsWith("/unshare")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ stopped: true }));
      return;
    }
    const shared = path === `/files/${shareToken}`;
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": pageContentPolicy(hash, !shared),
    });
    response.end(
      pageHtml(samplePage(), {
        mode: shared ? "shared" : "owner",
        copy: pageCopy,
      })
    );
  });
  // The fixtures' own port range for this workstream, so it never takes another run's.
  await new Promise<void>((resolve) => {
    server.listen(48_104, "127.0.0.1", resolve);
  });
  origin = "http://127.0.0.1:48104";
  if (haveChromium) {
    browser = await chromium.launch({ executablePath: chromiumPath });
  }
});

afterAll(async () => {
  await browser?.close();
  await new Promise((resolve) => {
    server.close(resolve);
  });
});

async function phone(colorScheme: "light" | "dark") {
  if (!browser) throw new Error("no browser");
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    colorScheme,
  });
  const page = await context.newPage();
  const requests: string[] = [];
  const violations: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  page.on("console", (message) => {
    if (/content security policy/iu.test(message.text())) {
      violations.push(message.text());
    }
  });
  return { context, page, requests, violations };
}

describe.skipIf(!haveChromium)("a hosted page on a phone", () => {
  it("fits a phone's width in light and dark, loads nothing from anywhere, and decodes every picture", async () => {
    for (const scheme of ["light", "dark"] as const) {
      /* oxlint-disable-next-line eslint/no-await-in-loop -- One theme at a time, on one browser. */
      const { context, page, requests, violations } = await phone(scheme);
      /* oxlint-disable eslint/no-await-in-loop -- The same steps, per theme. */
      await page.goto(`${origin}/files/${ownerToken}`);
      // Pictures load lazily, so each is scrolled to, as on a phone, and decoded before it is
      // measured. One that cannot decode keeps a width of 0 and fails below.
      await page.evaluate(async () => {
        for (const image of document.images) {
          image.scrollIntoView();
          // oxlint-disable-next-line eslint/no-await-in-loop -- One picture in view at a time.
          await image.decode().catch(() => undefined);
        }
        window.scrollTo(0, 0);
      });
      const layout = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        width: window.innerWidth,
        images: [...document.images].map((image) => image.naturalWidth),
        background: getComputedStyle(document.body).backgroundColor,
        heading: getComputedStyle(document.querySelector("h1") ?? document.body)
          .fontSize,
      }));
      await page.screenshot({
        path: join(tmpdir(), `hosted-page-${scheme}.png`),
        fullPage: true,
      });
      /* oxlint-enable eslint/no-await-in-loop */
      expect(layout.scroll).toBeLessThanOrEqual(layout.width);
      expect(layout.images.length).toBeGreaterThan(0);
      expect(layout.images.every((width) => width > 0)).toBe(true);
      expect(Number.parseFloat(layout.heading)).toBeGreaterThanOrEqual(28);
      // The neutral grounds that replaced cream (DLT10): #fafafa light, #121212 dark.
      expect(layout.background).toBe(
        scheme === "dark" ? "rgb(18, 18, 18)" : "rgb(250, 250, 250)"
      );
      expect(requests.filter((url) => !url.startsWith("data:"))).toEqual([
        `${origin}/files/${ownerToken}`,
      ]);
      expect(violations).toEqual([]);
      /* oxlint-disable-next-line eslint/no-await-in-loop -- Closed before the next theme. */
      await context.close();
    }
  });

  it("asks before sharing, makes a link and shows it, and stops it", async () => {
    const { context, page, violations } = await phone("light");
    await page.goto(`${origin}/files/${ownerToken}`);
    expect(await page.isVisible("#shareask")).toBe(false);
    await page.tap("#share");
    expect(await page.isVisible("#shareask")).toBe(true);
    expect(calls.some((call) => call.endsWith("/share"))).toBe(false);
    await page.tap("#sharemake");
    await page.waitForSelector("#sharedone", { state: "visible" });
    expect(await page.inputValue("#sharelink")).toBe(
      `${origin}/files/${shareToken}`
    );
    expect(await page.isVisible("#stopshare")).toBe(true);
    await page.tap("#stopshare");
    await page.waitForSelector("#sharedone", { state: "hidden" });
    expect(await page.textContent("#sharenote")).toBe("Sharing stopped.");
    expect(calls).toEqual(
      expect.arrayContaining([
        `POST /files/${ownerToken}/share`,
        `POST /files/${ownerToken}/unshare`,
      ])
    );
    expect(violations).toEqual([]);
    await context.close();
  });

  it("a shared copy has no name on it and nothing to share it on with", async () => {
    const { context, page, violations } = await phone("light");
    await page.goto(`${origin}/files/${shareToken}`);
    const text = await page.textContent("body");
    expect(text).not.toContain("Asha");
    expect(await page.isVisible("#copylink")).toBe(true);
    expect(await page.$("#sharemake")).toBeNull();
    await page.screenshot({
      path: join(tmpdir(), "hosted-page-shared.png"),
      fullPage: false,
    });
    expect(violations).toEqual([]);
    await context.close();
  });
});
