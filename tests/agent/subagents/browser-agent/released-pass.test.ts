/**
 * A pass of theirs after the screen's second reading let a page's words through (SRH25, L3): the
 * real `passCoversPress`, on a fake run and the session's real note, at $0. Their yes to our offer,
 * or their own direct ask, covers a press toward the cart or checkout on a session the screen
 * found nothing in; once a reading was released, the session is escalated (SRH20) and no pass
 * covers any press: it is asked. Made-up sites.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as EveContext from "eve/context";
import type { ElementTarget } from "@core/ports/browser";
import { toolContextFor } from "@tests/helpers/tool-context";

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

interface World {
  metrics: { name: string; outcome: string | undefined }[];
}
const world = vi.hoisted((): World => ({ metrics: [] }));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: (
    name: string,
    _value: number,
    labels: Readonly<Record<string, string | undefined>>
  ) => {
    world.metrics.push({ name, outcome: labels.outcome });
  },
  traceSpan: <T>(_name: string, run: () => Promise<T>) => run(),
}));
vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () => ({
    taskId: "task-1",
    market: "us",
    subjectHash: "subject-1",
    traceId: "trace-1",
    attempt: 1,
  }),
}));
vi.mock("@db/services/messaging", async (original) => ({
  ...(await original<object>()),
  originTurnOfWork: () => Promise.resolve(undefined),
  turnTagsForWork: () => Promise.resolve([]),
}));
vi.mock("@db/services/tasks", () => ({
  readTask: () =>
    Promise.resolve({ request: "Take the trail shoes to checkout." }),
  evidenceOfTask: () => Promise.resolve([]),
  saveEvidence: () => Promise.resolve(true),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: () => Promise.resolve("ev-1"),
}));

const { passCoversPress } =
  await import("@agent/subagents/browser-agent/lib/offer-pass");
const { startRun, updateRun } =
  await import("@agent/subagents/browser-agent/lib/session");
const { forgetScreenNote, noteScreen } =
  await import("@agent/lib/messaging/screen");

const context = toolContextFor({ parentSessionId: "root-1", callId: "c-1" });
const auth = context.session.auth;

const cart: ElementTarget = {
  role: "button",
  name: "Add to cart",
  origin: "https://shop.example",
  enabled: true,
  pageText: "Trail shoes\n$89.00\nAdd to cart",
};

beforeEach(() => {
  world.metrics = [];
  forgetScreenNote(auth);
});

describe("no pass covers a press once a reading was released (SRH25, L3)", () => {
  it.each(["offer", "direct"] as const)(
    "their %s yes covers nothing on the released session, asked as on any held one",
    async (kind) => {
      const id = `pass-${kind}`;
      startRun(id, "shop.example");
      updateRun(id, (run) =>
        kind === "offer"
          ? {
              ...run,
              offerPass: {
                kind: "checkout",
                number: 1,
                title: "Trail shoes",
                site: "shop.example",
              },
            }
          : { ...run, offerPass: null, directAsk: true }
      );
      // On a clean session, whatever the pass says, it is not the screen's hold that decides.
      await passCoversPress(context, id, cart, "Add to cart");
      expect(
        world.metrics.some(({ outcome }) => outcome === "screen_hold")
      ).toBe(false);
      // The page was released: noted as `screenedRead` notes it (agreed, so `injected`).
      await noteScreen(auth, "injected", true);
      expect(await passCoversPress(context, id, cart, "Add to cart")).toBe(
        false
      );
      expect(world.metrics.at(-1)).toEqual({
        name: "offer.pass",
        outcome: "screen_hold",
      });
    }
  );
});
