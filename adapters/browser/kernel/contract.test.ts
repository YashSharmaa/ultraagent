import { describe, expect, it } from "vitest";
import { z } from "zod";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import {
  BrowserRefusedError,
  BrowserSiteRefusedError,
} from "@core/ports/browser";
import { PortUnsupportedError } from "@core/ports/common";
import type { CallUsage, Ctl } from "@core/ports/common";
import { kernelDefinition } from "./definition";
import { createKernelPort } from "./port";
import { kernelCostMicros } from "./prices";

const browser = {
  session_id: "b-1",
  created_at: "2026-11-06T00:00:00Z",
  cdp_ws_url: "wss://cdp.vendor.test/b-1",
  webdriver_ws_url: "wss://wd.vendor.test/b-1",
};

/** The vendor's own browser says it is headless, as Chromium does without a window. */
const vendorAgent =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/153.0.0.0 Safari/537.36";

function answer(path: string, body: string) {
  if (path.endsWith("/playwright/execute")) {
    const { code } = z.object({ code: z.string() }).parse(JSON.parse(body));
    if (code.includes("navigator.userAgent")) {
      return Response.json({ success: true, result: vendorAgent });
    }
    if (code.includes("refuses.test")) {
      return Response.json({
        success: false,
        error: "page.goto: net::ERR_CONNECTION_RESET at https://refuses.test/",
      });
    }
    if (code.includes("setUserAgentOverride") || code.includes("page.goto(")) {
      return Response.json({ success: true, result: true });
    }
    const result = code.includes("page.evaluate(")
      ? {
          url: "https://shop.test/",
          title: "Shop",
          text: "Total $10.00",
          elements: [],
          captcha: false,
          twoFactor: false,
          login: false,
          canvas: false,
          fingerprint: "f",
          textChars: 13,
          lines: "Total\n$10.00",
          linesCut: false,
          // A page that holds a frame, which this vendor's read never reaches into.
          frames: path.includes("/browsers/framed/") ? 1 : 0,
        }
      : "https://shop.test/";
    return Response.json({ success: true, result });
  }
  if (path === "/browsers/gone") return new Response(null, { status: 404 });
  return Response.json(browser);
}

describeAdapterContract("kernel", {
  definition: kernelDefinition,
  env: { KERNEL_API_KEY: "kernel-key-not-real" },
  expectedHost: "api.onkernel.com",
  market: "us",
  respond: (request) => answer(new URL(request.url).pathname, request.body),
  exercise: async (port, ctl) => {
    const session = await port.create(
      {
        workspaceId: "SENTINEL-USER-ID",
        persistProfile: false,
        takeoverExpected: false,
        startUrl: "https://shop.test/",
      },
      ctl
    );
    await port.observe(session.id, ctl);
    await port.act(session.id, { type: "click", ref: "e1" }, ctl);
    await port.destroy(session.id, ctl);
  },
});

describe("the kernel adapter against a fake", () => {
  const sent: { path: string; body: string }[] = [];
  const port = createKernelPort({
    env: { KERNEL_API_KEY: "kernel-key-not-real" },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      const body = await request.text();
      sent.push({ path, body });
      return answer(path, body);
    },
    routeFor: () => ({ model: "none" }),
    now: Date.now,
  });
  const ctl: Ctl = { market: "us", signal: new AbortController().signal };

  it("asks for no stealth, reads a page with the shared program, and maps a 404 to null", async () => {
    await port.create(
      { workspaceId: "w", persistProfile: false, takeoverExpected: false },
      ctl
    );
    expect(JSON.parse(sent[0]?.body ?? "{}")).toMatchObject({
      stealth: false,
      headless: true,
    });
    const snapshot = await port.observe("b-1", ctl);
    expect(snapshot.text).toBe("Total $10.00");
    expect(sent.at(-1)?.body).toContain("data-oi-ref");
    expect(await port.get("gone", ctl)).toBeNull();
  });

  it("gives the page's lines, its true length, and whole only for a page it read whole (BA-LINES-FIELD)", async () => {
    const snapshot = await port.observe("b-1", ctl);
    expect(snapshot).toMatchObject({
      lines: "Total\n$10.00",
      textChars: 13,
      whole: true,
    });
    // The shared program reads the lines, to the 12,000 characters a press's question reads.
    expect(sent.at(-1)?.body).toContain("maxLines");
    // A frame's words are never read here, so a page with one is never whole.
    expect((await port.observe("framed", ctl)).whole).toBe(false);
  });

  it("opens blank and says what it is before the first page, then goes there (BR1)", async () => {
    const before = sent.length;
    await port.create(
      {
        workspaceId: "w",
        persistProfile: false,
        takeoverExpected: false,
        startUrl: "https://shop.test/",
      },
      ctl
    );
    const calls = sent.slice(before);
    expect(JSON.parse(calls[0]?.body ?? "{}")).not.toHaveProperty("start_url");
    const override = calls.findIndex(({ body }) =>
      body.includes("setUserAgentOverride")
    );
    const goes = calls.findIndex(({ body }) => body.includes("page.goto("));
    expect(override).toBeGreaterThan(0);
    expect(goes).toBeGreaterThan(override);
    const said = calls[override]?.body ?? "";
    expect(said).toContain("Chrome/153.0.0.0 Safari/537.36 AIAgentBrowser/1.0");
    expect(said).not.toContain("HeadlessChrome");
  });

  it("refuses a market's own way out it cannot leave through, and reads a dropped site as a refusal", async () => {
    const before = sent.length;
    await expect(
      port.create(
        {
          workspaceId: "w",
          persistProfile: false,
          egressProxy: "http://in-egress.example:3128",
        },
        ctl
      )
    ).rejects.toBeInstanceOf(PortUnsupportedError);
    expect(sent.length).toBe(before);
    await expect(
      port.act("b-1", { type: "navigate", url: "https://refuses.test/" }, ctl)
    ).rejects.toBeInstanceOf(BrowserSiteRefusedError);
  });

  it("bills each browser it opened by its GB-seconds as it closes, one with a screen as eight (SXSY3-6)", async () => {
    let now = 1_000_000;
    const billed: CallUsage[] = [];
    const timed = createKernelPort({
      env: { KERNEL_API_KEY: "kernel-key-not-real" },
      fetch: async (input, init) => {
        const request = new Request(input, init);
        return answer(new URL(request.url).pathname, await request.text());
      },
      routeFor: () => ({ model: "none" }),
      now: () => now,
    });
    const metered: Ctl = { ...ctl, account: (usage) => billed.push(usage) };
    await timed.create(
      { workspaceId: "w", persistProfile: false, takeoverExpected: true },
      ctl
    );
    now += 30_000;
    await timed.destroy("b-1", metered);
    expect(billed).toEqual([
      {
        kind: "browser",
        calls: 1,
        memoryGbSeconds: 240,
        state: "finished",
      },
    ]);
    // 240 GB-seconds at $0.0000166667: 4,001 millionths of a dollar.
    expect(
      kernelCostMicros(billed[0] ?? { kind: "model", state: "finished" })
    ).toBe(4001);
    // One it did not open here is not said: its opening is not known.
    await timed.destroy("b-1", metered);
    expect(billed).toHaveLength(1);
  });

  it("refuses what is not http, and a ref it did not issue, before sending anything", async () => {
    const before = sent.length;
    await expect(
      port.act("b-1", { type: "navigate", url: "file:///etc/passwd" }, ctl)
    ).rejects.toBeInstanceOf(BrowserRefusedError);
    await expect(
      port.act("b-1", { type: "click", ref: '"]); evil(); ("' }, ctl)
    ).rejects.toBeInstanceOf(BrowserRefusedError);
    expect(sent.slice(before).every(({ body }) => !body.includes("evil"))).toBe(
      true
    );
  });
});
