/**
 * A brief's [Draft n] (F63, decision CWK9): one button per reply owed it named, a key that reads
 * back as that place, the brief's state that keeps each one's thread and mailbox (ids only), and
 * the words the tap goes on as, naming that very thread.
 */
import { describe, expect, it } from "vitest";
import {
  draftButtons,
  errandButton,
  escalationSendButton,
  escalationStepButton,
  monitorKey,
  owedDraftWords,
  prepButtons,
  readMonitorKey,
} from "../keys";
import { monitorCopySchema, monitorStateSchema } from "../model";

const copy = monitorCopySchema.parse({});
const id = "3f2a9c1b-0000-4000-8000-000000000000";

describe("a brief's [Draft n] (F63)", () => {
  it("reads d1 to d6 back as the reply owed in that place, and nothing past six", () => {
    for (const owed of [1, 2, 3, 4, 5, 6]) {
      const key = monitorKey(id, { kind: "draft", owed });
      expect(key).toBe(`m:3f2a9c1b:d${String(owed)}`);
      expect(readMonitorKey(key)).toEqual({
        monitor: "3f2a9c1b",
        action: { kind: "draft", owed },
      });
    }
    expect(readMonitorKey("m:3f2a9c1b:d7")).toBeUndefined();
    expect(readMonitorKey("m:3f2a9c1b:d0")).toBeUndefined();
    // Prep keys are unchanged beside them.
    expect(readMonitorKey("m:3f2a9c1b:p2")).toEqual({
      monitor: "3f2a9c1b",
      action: { kind: "prep", meeting: 2 },
    });
  });

  it("makes one [Draft n] per reply owed it named, in its order, on a row of their own", () => {
    expect(draftButtons({ monitorId: id, owed: 0, copy })).toBeUndefined();
    const rows = draftButtons({ monitorId: id, owed: 3, copy });
    expect(rows).toEqual([
      [1, 2, 3].map((n) => ({
        kind: "callback",
        label: `Draft ${String(n)}`,
        value: `m:3f2a9c1b:d${String(n)}`,
      })),
    ]);
    expect(draftButtons({ monitorId: id, owed: 9, copy })?.[0]).toHaveLength(6);
    // Each key fits a Telegram callback's 64 bytes.
    for (const button of [
      ...(rows?.[0] ?? []),
      ...(prepButtons({ monitorId: id, meetings: 6, copy })?.[0] ?? []),
    ]) {
      expect(new TextEncoder().encode(button.value).length).toBeLessThanOrEqual(
        64
      );
    }
  });

  it("keeps each shown reply's thread and mailbox in the brief's state, ids only", () => {
    const state = monitorStateSchema.parse({
      brief: {
        lastDay: "2026-11-16",
        owed: [
          { threadId: "t-1", mailbox: "google" },
          { threadId: "AAMkAD=", mailbox: "microsoft" },
        ],
      },
    });
    expect(state.brief?.owed).toHaveLength(2);
    // Words of anyone's are not a field it holds.
    expect(() =>
      monitorStateSchema.parse({
        brief: {
          lastDay: "2026-11-16",
          owed: [{ threadId: "t-1", mailbox: "google", subject: "Q4" }],
        },
      })
    ).toThrow(/Unrecognized key/u);
  });

  it("goes on as words naming the very thread and mailbox, and nothing for a place it did not name", () => {
    const owed = [
      { threadId: "t-q4", mailbox: "google" as const },
      { threadId: "AAMkAD=", mailbox: "microsoft" as const },
    ];
    expect(owedDraftWords(owed, 1)).toBe(
      "Draft my reply to the email I owe from my brief ([Draft 1]): thread t-q4 in my Gmail (provider google). Answer what it asks, in my voice, and show me before anything is sent."
    );
    expect(owedDraftWords(owed, 2)).toContain(
      "thread AAMkAD= in my Outlook (provider microsoft)"
    );
    expect(owedDraftWords(owed, 3)).toBeUndefined();
    // A brief sent before F63 kept no threads.
    expect(owedDraftWords(undefined, 1)).toBeUndefined();
  });
});

// Replaced (esc, EX5): this asserted a [Send it] naming its draft by `draftedAt`, which bound the
// tap to a time and never to the bytes. It now names the digest of the mail its card showed.
describe("an escalation's [Send it] (esc, EX5)", () => {
  it("carries the digest of the mail it was shown under, and reads back as that mail", () => {
    const digest = "0f1e2d3c4b5a6978";
    const button = escalationSendButton(id, copy, digest);
    expect(button.value).toBe(`m:3f2a9c1b:y${digest}`);
    expect(button.label).toBe(copy.buttonSendIt);
    expect(new TextEncoder().encode(button.value).length).toBeLessThanOrEqual(
      62
    );
    expect(readMonitorKey(button.value)).toEqual({
      monitor: "3f2a9c1b",
      action: { kind: "send_escalation", digest },
    });
    // A bare `y`, or an earlier build's `y<drafted time>`, names no mail: it reads back with none,
    // and so sends nothing.
    for (const named of [
      "y",
      `y${String(Date.parse("2026-11-25T08:00:00Z"))}`,
    ]) {
      expect(readMonitorKey(`m:3f2a9c1b:${named}`)).toEqual({
        monitor: "3f2a9c1b",
        action: { kind: "send_escalation" },
      });
    }
    // Anything else is no key of ours: a digest in capitals, too short, or too long.
    for (const named of [
      "yx",
      "y0F1E2D3C4B5A6978",
      "y0f1e2d3c4b5a697",
      "y0f1e2d3c4b5a69780",
    ]) {
      expect(readMonitorKey(`m:3f2a9c1b:${named}`)).toBeUndefined();
    }
  });
});

describe("a close-out's [Send it] (er-ship, EI2)", () => {
  it("carries the time its text was shown, and reads back as that text", () => {
    const shown = Date.parse("2026-11-25T09:00:00Z");
    const button = errandButton(id, "send_close_out", copy, shown);
    expect(button.value).toBe(`m:3f2a9c1b:q${String(shown)}`);
    expect(new TextEncoder().encode(button.value).length).toBeLessThanOrEqual(
      62
    );
    expect(readMonitorKey(button.value)).toEqual({
      monitor: "3f2a9c1b",
      action: { kind: "send_close_out", at: shown },
    });
    // A bare `q`, an earlier build's, names no text: it reads back with none, and so sends nothing.
    expect(readMonitorKey("m:3f2a9c1b:q")).toEqual({
      monitor: "3f2a9c1b",
      action: { kind: "send_close_out" },
    });
    expect(readMonitorKey("m:3f2a9c1b:qx")).toBeUndefined();
  });
});

describe("an escalation's [I've lodged it] and [Take it further] (esc-windows, ESW6, ESW7)", () => {
  it("each names the step's place on the ladder, and reads back as that place and no other", () => {
    const lodged = escalationStepButton(id, copy, "lodged", 1);
    expect(lodged).toEqual({
      kind: "callback",
      label: "I've lodged it",
      value: "m:3f2a9c1b:f1",
    });
    expect(readMonitorKey(lodged.value)).toEqual({
      monitor: "3f2a9c1b",
      action: { kind: "lodged", step: 1 },
    });
    const further = escalationStepButton(id, copy, "further", 2);
    expect(further.label).toBe("Take it further");
    expect(readMonitorKey(further.value)).toEqual({
      monitor: "3f2a9c1b",
      action: { kind: "further", step: 2 },
    });
    // A place past a ladder's eight steps, or none, names nothing.
    for (const named of ["f", "f8", "f10", "n", "n9", "fx"]) {
      expect(readMonitorKey(`m:3f2a9c1b:${named}`)).toBeUndefined();
    }
  });
});
