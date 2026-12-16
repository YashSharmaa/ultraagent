/**
 * The weekly "what I did for you" card (decision AT12, A-15): counted from ledger rows alone, with
 * undo buttons only for what our own rows say can still be undone, and one line for a quiet week.
 */
import { describe, expect, it } from "vitest";
import { automationCopySchema } from "../../automations/copy";
import { readRecapUndoKey, recapCard, recapCounts } from "../recap";
import type { RecapRow } from "../recap";

const copy = automationCopySchema.parse({});

const week: readonly RecapRow[] = [
  { type: "send.third_party", reasonCode: "chaser" },
  { type: "send.third_party" },
  { type: "connector.write" },
  { type: "purchase.submitted" },
  { type: "page.shared" },
  { type: "send.proactive", reasonCode: "reminder" },
  { type: "send.proactive", reasonCode: "report" },
  { type: "send.proactive", reasonCode: "result" },
  { type: "task.ended", decision: "done", traceId: "a" },
  { type: "task.ended", decision: "done", traceId: "a" },
  { type: "task.ended", decision: "failed", traceId: "b" },
  { type: "send.blocked" },
  { type: "web.read" },
];

describe("the weekly recap", () => {
  it("counts by the ledger's own types, a job once whatever its parts", () => {
    expect(recapCounts(week)).toEqual({
      sent: 2,
      wrote: 1,
      placed: 1,
      handed: 0,
      shared: 1,
      told: 2,
      jobs: 1,
      stopped: 1,
    });
  });

  it("says each, what still runs, and offers to undo what can be", () => {
    const card = recapCard({
      rows: week,
      undos: [
        {
          kind: "page",
          id: "0f1e2d3c-4b5a-4968-8776-655443322110",
          label: "Goa plan",
        },
        {
          kind: "watch",
          id: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
          label: "Sony XM5 under ₹22,000",
        },
      ],
      standing: { watches: 2, automations: 1, routines: 0, reminders: 3 },
      copy,
    });
    expect(card.empty).toBe(false);
    expect(card.text).toContain("What I did for you this week:");
    expect(card.text).toContain("• sent 2 messages you approved");
    expect(card.text).toContain("• placed 1 order you approved");
    expect(card.text).toContain("• sent 2 alerts and reminders you set up");
    expect(card.text).toContain("• finished 1 job");
    expect(card.text).toContain(
      "Still running for you: 2 watches, 1 automation, 3 reminders."
    );
    const values = card.buttons?.flat().map((button) => button.value) ?? [];
    expect(values).toEqual(["n:qs:0f1e2d3c", "n:qw:9a8b7c6d"]);
    expect(readRecapUndoKey("n:qs:0f1e2d3c")).toEqual({
      kind: "page",
      id: "0f1e2d3c",
    });
    for (const button of card.buttons?.flat() ?? []) {
      expect(button.label.length).toBeLessThanOrEqual(64);
    }
  });

  it("says a quiet week in one line", () => {
    expect(
      recapCard({
        rows: [{ type: "web.read" }],
        undos: [],
        standing: { watches: 0, automations: 0, routines: 0, reminders: 0 },
        copy,
      })
    ).toEqual({ text: copy.recapNone, empty: true });
  });
});
