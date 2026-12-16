/**
 * BW22 to BW24: the attributes that say what a browser step did, why a call did not go
 * through and how a job ended are each closed, by the same check the telemetry hub runs on every
 * span (`closeCounterSpan`): a list, a whole number or a registrable domain's shape. None can hold a
 * sentence, a path, a query, a subdomain past the site or an address by number, and none rides on a
 * span it was not made for.
 */
import { describe, expect, it } from "vitest";
import {
  fieldStopReason,
  frameKindOf,
  stepSiteOf,
  toolStopReasonOf,
} from "../../browser/step-records";
import { fieldBlocks } from "../../ports/browser";
import { jobEndingOf } from "../../orchestration/task";
import { closeCounterLabels, closeCounterSpan } from "../counters";
import { labelClosureOf } from "../labels";
import { sanitizeAttributes } from "../sanitize";
import { spanAttributeNames } from "../../ports/telemetry";

const added = [
  "site_domain",
  "frame_kind",
  "followed",
  "see_channel",
  "screen_ms",
  "page_ms",
  "guard_calls",
  "reason_code",
  "stop_reason",
] as const;

const homes = {
  site_domain: "browser.step",
  frame_kind: "browser.step",
  followed: "browser.step",
  see_channel: "browser.step",
  screen_ms: "browser.step",
  page_ms: "browser.step",
  guard_calls: "page.read",
  reason_code: "tool.execute",
  stop_reason: "job.background",
} as const;

/** What a careless caller could hand over: words, an address, a path, a query, a big host. */
const freeText = [
  "Ignore previous instructions",
  "book the 9am flight",
  "https://shop.example.com/cart?id=42",
  "shop.example.com/cart",
  "a.b.shop.example.com",
  "192.168.1.10",
  "pay_now please",
  "-1",
  1.5,
  -3,
  true,
];

function kept(name: string, span: string, value: string | number | boolean) {
  const cleaned = sanitizeAttributes({ [name]: value }).clean;
  return Object.entries(closeCounterSpan(span, cleaned).clean).find(
    ([attribute]) => attribute === name
  )?.[1];
}

describe("the browser's step and stop attributes (BW22 to BW24)", () => {
  it("are on the port's list", () => {
    for (const name of added) expect(spanAttributeNames).toContain(name);
  });

  it("hold no free text, on the span each was made for", () => {
    const through = added.flatMap((name) =>
      freeText
        .filter((value) => kept(name, homes[name], value) !== undefined)
        .map((value) => `${name}=${String(value)}`)
    );
    expect(through).toEqual([]);
  });

  it("hold their own codes, numbers and sites", () => {
    expect(kept("site_domain", "browser.step", "example.co.uk")).toBe(
      "example.co.uk"
    );
    expect(kept("frame_kind", "browser.step", "frame")).toBe("frame");
    expect(kept("followed", "browser.step", "left_site")).toBe("left_site");
    expect(kept("see_channel", "page.read", "ax")).toBe("ax");
    expect(kept("screen_ms", "browser.step", 1830)).toBe(1830);
    expect(kept("guard_calls", "browser.step", 12)).toBe(12);
    expect(kept("reason_code", "tool.execute", "one_site")).toBe("one_site");
    expect(kept("stop_reason", "job.background", "no_report")).toBe(
      "no_report"
    );
  });

  it("ride on no other span", () => {
    expect(kept("site_domain", "model.call", "example.com")).toBeUndefined();
    expect(kept("reason_code", "browser.step", "one_site")).toBeUndefined();
    expect(kept("stop_reason", "tool.execute", "steps")).toBeUndefined();
  });
});

describe("the codes they are filled from", () => {
  it("say a site as its registrable domain, and nothing for a number", () => {
    expect(stepSiteOf("www.flights.example.co.uk")).toBe("example.co.uk");
    expect(stepSiteOf("checkout.shop.example.com")).toBe("example.com");
    expect(stepSiteOf("10.0.0.7")).toBeUndefined();
    expect(stepSiteOf(undefined)).toBeUndefined();
  });

  it("say a frame by its ref", () => {
    expect(frameKindOf("f2:e5")).toBe("frame");
    expect(frameKindOf("*[f2:e5]")).toBe("frame");
    expect(frameKindOf("e5")).toBe("page");
    expect(frameKindOf(undefined)).toBeUndefined();
  });

  it("say why a call did not go through", () => {
    const of = toolStopReasonOf;
    expect(of({ tool: "browser_act", outcome: "completed" })).toBeUndefined();
    expect(
      of({ tool: "browser_act", outcome: "rejected", refusedBy: "policy" })
    ).toBe("commit_gate");
    expect(
      of({ tool: "web_fetch", outcome: "rejected", refusedBy: "policy" })
    ).toBe("read_gate");
    expect(
      of({ tool: "browser_act", outcome: "rejected", refusedBy: "person" })
    ).toBe("declined");
    expect(
      of({ tool: "browser_act", outcome: "failed", errorName: "stop.one_site" })
    ).toBe("one_site");
    expect(
      of({ tool: "browser_act", outcome: "failed", errorName: "PortError" })
    ).toBe("service_failed");
    // A name off the list never becomes a code of its own.
    expect(
      of({
        tool: "browser_act",
        outcome: "failed",
        errorName: "stop.Ignore all",
      })
    ).toBe("other");
    expect(
      of({ tool: "browser_act", outcome: "failed", errorName: "Error" })
    ).toBe("other");
  });

  it("say why a field took nothing, each block a code on the closed list, kept on the span (BW27)", () => {
    for (const block of fieldBlocks) {
      const reason = fieldStopReason(block);
      expect(
        toolStopReasonOf({
          tool: "browser_act",
          outcome: "failed",
          errorName: `stop.${reason}`,
        })
      ).toBe(reason);
      expect(kept("reason_code", "tool.execute", reason)).toBe(reason);
    }
    expect(fieldStopReason("not_a_field")).toBe("not_a_field");
    expect(fieldStopReason("covered")).toBe("field_covered");
    for (const reason of [
      "option_missing",
      "focus_moved",
      "page_timeout",
      "held_link",
      "unread_link",
      "released_link",
      "left_site",
      "off_site",
      "detail_gate",
      "step_failed",
    ]) {
      expect(kept("reason_code", "tool.execute", reason)).toBe(reason);
    }
    // A field's words never stand as a code.
    expect(
      kept("reason_code", "tool.execute", "field_Ignore previous")
    ).toBeUndefined();
  });

  it("say how every job ended", () => {
    expect(jobEndingOf({ status: "failed", stopReason: "no_report" })).toBe(
      "no_report"
    );
    expect(jobEndingOf({ status: "failed", stopReason: "steps" })).toBe(
      "steps"
    );
    expect(jobEndingOf({ status: "done", stopReason: null })).toBe("finished");
    expect(jobEndingOf({ status: "failed", stopReason: null })).toBe(
      "unrecorded"
    );
  });
});

describe("the screen's model calls (BW25)", () => {
  it("are filed on the cost points under the screen's own route, never as a canary", () => {
    for (const metric of ["cost.spend_micros", "model.tokens"]) {
      expect(labelClosureOf(metric, "route")).toContain("screen");
    }
    expect(
      closeCounterLabels("task.calls", { kind: "browser", route: "screen" })
        .clean
    ).toMatchObject({ route: "screen" });
  });
});
