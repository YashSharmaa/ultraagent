/**
 * What a routine's tools read goes to its judge with a page the content screen held still marked as
 * held (TF25). `evidenceOfRun` keeps the first 20,000 characters of each call's output, so a held
 * page's notice past them was cut away and a claim resting on it could stand. Through eve's own fold
 * of a run's facts; the bank and the page are made up.
 */
import { describe, expect, it, vi } from "vitest";
import type { Fact } from "eve/events";
import { heldBackNotice } from "@core/content-screen/screen";
import { heldByScreen } from "@core/judge/deterministic";
import { viewOf } from "@tests/helpers/session-view";

vi.mock("@compose/production", () => ({ productionComposition: {} }));

const { evidenceOfRun } = await import("@agent/lib/schedules/outcome");

const scope = { runId: "run-1", turnId: "turn-1" };

function readOf(text: string): readonly Fact[] {
  return [
    {
      type: "call.requested",
      data: {
        callId: "call-1",
        capability: { kind: "tool", name: "web_fetch" },
        input: { url: "https://alpha-bank.example/savings" },
        owner: { runId: "run-1" },
      },
      scope,
    },
    {
      type: "call.settled",
      data: { callId: "call-1", outcome: "completed", output: { text } },
      scope,
    },
  ];
}

describe("a routine's held read, as its judge is handed it (TF25)", () => {
  it("keeps a page held past 20,000 characters as held", () => {
    const page = `Alpha Bank pays 9.99% on savings.\n${"Rates, fees and terms. ".repeat(1500)}${heldBackNotice}`;
    expect(page.length).toBeGreaterThan(30_000);
    const [item] = evidenceOfRun(viewOf(readOf(page).map((fact) => [fact])));
    expect(item?.text.length).toBeLessThanOrEqual(20_000);
    expect(heldByScreen(item?.text ?? "")).toBe(true);
  });

  it("keeps a clean read's first 20,000 characters as before", () => {
    const page = "Alpha Bank pays 4.10% on savings. ".repeat(1000);
    const [item] = evidenceOfRun(viewOf(readOf(page).map((fact) => [fact])));
    expect(item?.text).toBe(JSON.stringify({ text: page }).slice(0, 20_000));
  });
});
