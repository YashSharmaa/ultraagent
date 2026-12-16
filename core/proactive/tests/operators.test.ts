/**
 * The founders' operator lines, as fixed words filled with codes (decisions KI2 and KI5): AL20's
 * ticket carries the exact commands that lower the follow-ups and put them back, and the
 * [Acknowledge 6h] button's value names one page event and nothing else.
 */
import { describe, expect, it } from "vitest";
import {
  alertAckButtons,
  alertAckKey,
  alertLine,
  digestText,
  readAlertAckKey,
} from "../operators";

const al20 = (scope: string) =>
  alertLine({
    rule: "AL20",
    name: "followups_stopped",
    severity: "ticket",
    kind: "fired",
    scope,
    value: 0.12,
    valueKind: "share",
  });

describe("AL20's ticket (KI5)", () => {
  it("carries the exact command that lowers the follow-ups, and stays a lock screen's length", () => {
    const line = al20("market:in");
    expect(line).toContain(
      "To slow them: pnpm ctl set markets.in.proactive.followUpsPerWeek 2 --reason AL20."
    );
    expect(line.length).toBeLessThanOrEqual(320);
    // Whatever is not a code never reaches the command.
    expect(al20("market:in; rm -rf")).not.toContain("rm -rf");
  });
});

describe("[Acknowledge 6h] (KI2)", () => {
  const id = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";

  it("carries the page event's id in a callback's 62 bytes, and reads back only that", () => {
    const [[button] = []] = alertAckButtons(id);
    expect(button).toEqual({
      kind: "callback",
      label: "Acknowledge 6h",
      value: "a:0f1e2d3c4b5a69788796a5b4c3d2e1f0",
    });
    expect(
      new TextEncoder().encode(alertAckKey(id)).length
    ).toBeLessThanOrEqual(62);
    expect(readAlertAckKey(alertAckKey(id))).toBe(id);
    for (const other of [
      "a:",
      "a:xyz",
      `a:${"0".repeat(31)}`,
      "j:0123abcd:f",
      `b:${"0".repeat(32)}`,
    ]) {
      expect(readAlertAckKey(other)).toBeUndefined();
    }
  });
});

describe("what is kept at the audio vendor, in the digest (SNA5)", () => {
  const counts = {
    failedJobs: 0,
    failedTraces: [],
    brokenTurns: [],
    stopReasons: [],
    judgeRefused: 0,
    replyP90Ms: undefined,
    replies: 0,
    spentMicros: 0,
    accountsOverSpend: 0,
    spendAboveMicros: 0,
    unpricedCalls: 0,
    turns: 0,
    toolCalls: 0,
    topWork: [],
  };
  const limits = { digestAtCount: 50, digestAtDays: 14 };
  const digest = (count: number, oldestDays: number) =>
    digestText({
      day: "2026-11-17",
      counts,
      openIncidents: 0,
      keptAtVendor: { count, oldestDays, limits },
    });

  it("names their count and age past the setting, with the command to say they are cleared", () => {
    expect(digest(60, 15)).toContain(
      "• Kept at the audio vendor: 60 sound effects and songs, oldest 15 days. Clear them on its website, then pnpm ctl vendor-items cleared."
    );
    // Either one is enough.
    expect(digest(50, 1)).toContain("Kept at the audio vendor");
    expect(digest(3, 14)).toContain("Kept at the audio vendor");
  });

  it("says nothing below it, or with nothing kept", () => {
    expect(digest(49, 13)).not.toContain("Kept at the audio vendor");
    expect(digest(0, 0)).not.toContain("Kept at the audio vendor");
    expect(
      digestText({ day: "2026-11-17", counts, openIncidents: 0 })
    ).not.toContain("Kept at the audio vendor");
  });
});

// Cold review D5: the digest took its stop reasons and "something broke" codes from database columns
// without the check a page's line gives them, so only codes leave the cell (RAP6).
describe("the digest's codes", () => {
  it("names a stop reason or a broken turn's code only where it is a code", () => {
    const text = digestText({
      day: "2026-12-08",
      counts: {
        failedJobs: 0,
        failedTraces: [],
        brokenTurns: [
          { code: "outage", count: 12 },
          { code: "call mum at 8", count: 11 },
        ],
        stopReasons: [
          { reason: "deadline", count: 10 },
          { reason: "Bearer x y", count: 10 },
        ],
        judgeRefused: 0,
        replyP90Ms: undefined,
        replies: 0,
        spentMicros: 0,
        accountsOverSpend: 0,
        spendAboveMicros: 0,
        unpricedCalls: 0,
        turns: 0,
        toolCalls: 0,
        topWork: [],
      },
      openIncidents: 0,
    });
    expect(text).toContain('• "Something broke": 23 (outage 12)');
    expect(text).toContain("• Jobs stopped short: deadline 10");
    expect(text).not.toContain("mum");
    expect(text).not.toContain("Bearer");
  });
});
