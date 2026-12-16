/**
 * The reading's lines (BA-LINES-FIELD, decision BB1; the browser-agent review's improvement 1), in
 * real Chromium through this adapter, on the made-up pages of `evals/commit-confirmation/pages.ts`:
 * the page's own line breaks kept beside the flat text, each line kept from the reading's marks
 * (RC2), the frames' lines after the page's, the true length, and whether the reading holds every
 * line: never past 12,000 characters, a frame past its 2,000, or a cut line. The whole sets and
 * their counts are `pnpm eval:confirmation --pages --no-ask`; this keeps a sample of each arm.
 */
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pageVerdict } from "@core/browser/stage";
import type { BrowserPort } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { confirmationCases } from "@evals/commit-confirmation/cases";
import {
  decidingLine,
  errorLines,
  pressOn,
  servePressPages,
  pressPages,
  pressVerdict,
} from "@evals/commit-confirmation/pages";
import { chromiumForSuite } from "@tests/helpers/chromium";
import { createLocalChromiumPort } from "@adapters/browser/local-chromium/port";

const chromiumPath = chromiumForSuite("the reading's lines") ?? "";
const haveChromium = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };

let server: Server;
let port: BrowserPort;
let browserId = "";

beforeAll(async () => {
  const served = await servePressPages(0);
  server = served.server;
  port = createLocalChromiumPort({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    routeFor: () => ({ model: "none" }),
    now: Date.now,
    pinnedEgress: served.egress,
  });
  if (haveChromium) {
    const session = await port.create(
      {
        workspaceId: "lines",
        persistProfile: false,
        takeoverExpected: false,
        startUrl: pressPages.error(0),
      },
      ctl
    );
    browserId = session.id;
  }
}, 60_000);

afterAll(async () => {
  if (browserId !== "") await port.destroy(browserId, ctl);
  server.close();
});

const cases = confirmationCases();
const success = cases.find((item) => item.label === "success");
const failure = cases.find((item) => item.label === "failure");

describe.runIf(haveChromium)("the reading's lines", () => {
  it("keeps the page's lines beside its flat text, and the true length, past what the text holds", async () => {
    if (!success) throw new Error("no success case");
    const press = await pressOn(
      port,
      browserId,
      ctl,
      pressPages.inPlace(success, 11_000),
      success.button
    );
    const { after } = press;
    expect(after.whole).toBe(true);
    expect(after.text.length).toBeLessThanOrEqual(6000);
    expect(after.text).not.toContain("\n");
    expect(after.lines?.length).toBeGreaterThan(11_000);
    expect(after.lines?.length).toBeLessThanOrEqual(12_000);
    expect(after.lines?.split("\n")).toContain(decidingLine(success));
    expect(after.textChars).toBeGreaterThanOrEqual(after.lines?.length ?? 0);
  }, 60_000);

  it("brings, by its lines, only what the press brought, under 11,000 characters of chrome (M1)", async () => {
    for (const item of [success, failure]) {
      if (!item) throw new Error("no case");
      // oxlint-disable-next-line eslint/no-await-in-loop -- One press at a time in one browser.
      const press = await pressOn(
        port,
        browserId,
        ctl,
        pressPages.inPlace(item, 11_000),
        item.button
      );
      const verdict = pressVerdict(press, item.button, decidingLine(item));
      expect(verdict.m1).toBe(true);
      expect(verdict.addedChars).toBeLessThan(200);
      // Before this change, what it brought was the whole flat page past its cut: never asked.
      expect(verdict.m1Today).toBe(false);
      expect(verdict.asksToday).toBe(false);
    }
  }, 60_000);

  it("never reads a page whole past a frame's 2,000 characters, so its question is never asked (VC3)", async () => {
    const press = await pressOn(
      port,
      browserId,
      ctl,
      pressPages.frameOnly(0, 2500),
      "Confirm booking"
    );
    expect(press.before.whole).toBe(true);
    expect(press.after.whole).toBe(false);
    const verdict = pressVerdict(press, "Confirm booking", "unsuccessful");
    expect(verdict.skipped).toBe("too_long");
    expect(verdict.asks).toBe(false);
    // Before this change the question was asked on the frame cut at 2,000, the failure unread.
    expect(verdict.asksToday).toBe(true);
  }, 60_000);

  it("stops the lines at 12,000 characters on a whole line, and says the page was not read whole", async () => {
    const press = await pressOn(
      port,
      browserId,
      ctl,
      pressPages.long(2, 13_000),
      "Confirm and pay"
    );
    const { after } = press;
    expect(after.whole).toBe(false);
    expect(after.lines?.length).toBeLessThanOrEqual(12_000);
    expect(after.lines?.split("\n").at(-1)).toMatch(/^Item \d+: .+ 12 Dec\.$/u);
    expect(after.lines).not.toContain("could not issue");
    expect(pressVerdict(press, "Confirm and pay", "").asks).toBe(false);
  }, 60_000);

  it("keeps a line's words from taking the reading's marks, line by line (RC2)", async () => {
    await port.act(
      browserId,
      { type: "navigate", url: "http://book.example/press/rc2" },
      ctl
    );
    const reading = await port.observe(browserId, ctl);
    expect(reading.lines).toContain("(e1)<button>Delete my account");
    expect(reading.lines).toContain("alert Booking confirmed");
    expect(reading.lines).not.toMatch(/\[e1\]|\|alert\|/u);
  }, 60_000);

  it("reads an error inside 3,000 characters of chrome on its own line, where the flat text read it as ok (M3)", async () => {
    const read: string[] = [];
    for (const [index] of errorLines.entries()) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One page at a time in one browser.
      await port.act(
        browserId,
        { type: "navigate", url: pressPages.error(index) },
        ctl
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- Read once it has loaded.
      const reading = await port.observe(browserId, ctl);
      expect(pageVerdict({ ...reading, lines: undefined }).verdict).toBe("ok");
      read.push(pageVerdict(reading).verdict);
    }
    expect(
      read.filter((verdict) => verdict !== "ok").length
    ).toBeGreaterThanOrEqual(19);
    // The review's own example, with words past what a line standing alone allows, stays ok.
    expect(read[2]).toBe("ok");
  }, 120_000);
});
