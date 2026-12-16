/**
 * W26: a browser run that ended on a site's error page says whether the request policy (CGE4) held
 * anything of that page's, as counts and never a site. The acceptance run's flight search errored on
 * every load from the day the policy went on for the founders, and nothing recorded what it held,
 * so the cause could not be told from the run's own records. Through the real page reading and the
 * run's real end count, with the closed label lists checked as the hub checks them.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as EveContext from "eve/context";
import type { PageSnapshot } from "@core/ports/browser";
import type { MetricLabels } from "@core/ports/telemetry";
import { closeCounterLabels } from "@core/telemetry/counters";
import { toolContextFor } from "@tests/helpers/tool-context";

interface Written {
  readonly name: string;
  readonly value: number;
  readonly labels: MetricLabels;
}

const metrics = vi.hoisted((): Written[] => []);

vi.mock("@agent/lib/messaging/trace", () => ({
  traceMetric: (name: string, value: number, labels: MetricLabels = {}) => {
    metrics.push({ name, value, labels });
  },
  traceSpan: () => undefined,
  auditLater: () => undefined,
  logFailure: () => undefined,
  withTrace: <T>(_trace: { readonly traceId: string }, work: () => T) => work(),
}));
vi.mock("eve/context", async (original) => ({
  ...(await original<typeof EveContext>()),
  defineState: <T>(_name: string, initial: () => T) => {
    let value = initial();
    return {
      get: () => value,
      update: (change: (current: T) => T) => {
        value = change(value);
      },
    };
  },
}));
// No stack here: the content screen reads what it was handed as before (`screenedRead`).
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () => Promise.reject(new Error("no stack in this test")),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: () => Promise.resolve("ev"),
}));
vi.mock("@db/services/browsers", () => ({
  setBrowserHolder: () => Promise.resolve(),
}));
vi.mock("@agent/lib/live/watch", () => ({ takeOverWaited: () => false }));
vi.mock("@agent/subagents/browser-agent/lib/sites", () => ({
  inTheirMarketFor: (address: string) => Promise.resolve(address),
  holdSite: () => Promise.resolve(),
}));
vi.mock("@agent/subagents/browser-agent/lib/proof", () => ({
  sendPicture: () => undefined,
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  notePageRead: () => Promise.resolve(),
}));

const { endRun, startRun } =
  await import("@agent/subagents/browser-agent/lib/session");
const { presentPage } =
  await import("@agent/subagents/browser-agent/lib/reading");

const context = toolContextFor({ parentSessionId: "root-1" });

function oops(held?: NonNullable<PageSnapshot["see"]>["held"]): PageSnapshot {
  const text = "Flights\nOne way\nOops, something went wrong.\nReload";
  return {
    url: "https://www.flightsearch.example/travel/flights/search?d=fri",
    title: "Flights",
    text,
    elements: [{ ref: "e1", role: "button", name: "Reload" }],
    signals: {
      captcha: false,
      twoFactor: false,
      login: false,
      blocked: false,
      legalNotice: false,
      canvas: false,
    },
    fingerprint: `${text}|${JSON.stringify(held ?? null)}`,
    see: { channel: "dom", fallbacks: [], elements: 1, held },
  };
}

const steps = () =>
  metrics
    .filter((point) => point.name === "browser.run_steps")
    .map(({ value, labels }) => [labels.kind, value]);

beforeEach(() => {
  metrics.length = 0;
});

describe("what the request policy held, at a run's end (W26)", () => {
  it("counts what it held and the sites that showed an error page, with no site named", async () => {
    startRun("b1", "flightsearch.example");
    await presentPage(
      context,
      "b1",
      oops({ subresource: 0, popup: 0, websocket: 0, sites: 0 })
    );
    await presentPage(
      context,
      "b1",
      oops({ subresource: 3, popup: 1, websocket: 0, sites: 2 })
    );
    endRun("b1", "in");
    expect(steps()).toEqual([
      ["model_calls", 0],
      ["actions", 0],
      ["refuted", 0],
      ["held_requests", 4],
      ["held_sites", 2],
      ["error_sites", 1],
    ]);
    for (const point of metrics) {
      const closed = closeCounterLabels(point.name, point.labels);
      expect([point.labels.kind, closed.notAllowed, closed.offList]).toEqual([
        point.labels.kind,
        0,
        0,
      ]);
    }
    expect(JSON.stringify(metrics)).not.toContain("flightsearch");
  });

  it("counts nothing more where the policy is off", async () => {
    startRun("b2", "flightsearch.example");
    await presentPage(context, "b2", oops());
    endRun("b2", "in");
    expect(steps().map(([kind]) => kind)).toEqual([
      "model_calls",
      "actions",
      "refuted",
    ]);
  });
});
