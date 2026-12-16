/**
 * What a mail to their agent passed on, where the guard did not answer (TKC13; TKC12's open row).
 * Before, the filed line of a forward was read through the screen once, and one the guard did not
 * answer was dropped: the turn heard only their own words, and nobody was told the forward came.
 * Now it is read once more inside its own time; still unread, the turn hears, as something
 * forwarded, that it came and cannot be read here, and none of its words. One the guard held stays
 * held, as before. A stand-in guard unanswered or holding on cue, a stand-in way in, a made-up mail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenOutcome } from "@core/content-screen/screen";
import type { InboundMessage } from "@core/ports/channel";
import { screenUnavailable } from "@core/ports/content-screen";
import type { InboundMail } from "@core/ports/agent-mail";
import { inboundBody } from "@core/turn/inbound-body";
import type { ScreenLike } from "@agent/lib/messaging/screen";

interface World {
  unanswered: number;
  held: boolean;
  readonly asked: string[];
  readonly accepted: InboundMessage[];
}
const world = vi.hoisted((): World => ({
  unanswered: 0,
  held: false,
  asked: [],
  accepted: [],
}));

function outcomeOf(
  status: ScreenOutcome["status"],
  unreadBecause: readonly string[] = []
): ScreenOutcome {
  return {
    status,
    windows: [],
    canonicalWindows: [],
    ms: 1,
    model: "guard-stand-in",
    unreadBecause,
  };
}

const guard: ScreenLike = {
  screen: (input) => {
    world.asked.push(input.text);
    if (world.held) return Promise.resolve(outcomeOf("injected"));
    if (world.unanswered > 0) {
      world.unanswered -= 1;
      return Promise.resolve(outcomeOf("unscreened", [screenUnavailable]));
    }
    return Promise.resolve(outcomeOf("clean"));
  },
};

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () =>
        Promise.resolve({
          plane: {
            markets: {
              au: { status: "internal", features: { screenQueue: true } },
            },
          },
        }),
    },
    stackFor: () => ({ contentScreen: guard }),
  },
}));
vi.mock("@compose/door", () => ({
  openDoor: () => Promise.resolve({ entry: { consentFirst: true } }),
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/onboarding", () => ({
  findOnboarding: () => Promise.resolve({ stage: "admitted" }),
}));
vi.mock("@db/services/agent-mail", () => ({
  keepMailMessage: () => Promise.resolve(true),
}));
vi.mock("@agent/lib/messaging/inbound", () => ({
  acceptInboundMessage: (input: { readonly message: InboundMessage }) => {
    world.accepted.push(input.message);
    return Promise.resolve(undefined);
  },
}));
vi.mock("@agent/lib/messaging/text-first", () => ({
  textFirstConsentStands: () => Promise.resolve(true),
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  reachPerson: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: () => undefined,
  logFailure: () => undefined,
  traceMetric: () => undefined,
}));

const { takeAsMessage } = await import("@agent/lib/agent-mail/message");

const forwarded =
  "From: Kestrel Supplies\nInvoice 2231: 3 boxes of paper, $41, due 12 December.";

const mail: InboundMail = {
  id: "mail-1",
  from: "maya@example.test",
  to: ["agent@example.test"],
  subject: "Fwd: Invoice 2231",
  text: "Can you pay this one when it's due?",
  receivedAt: "2026-12-08T01:00:00.000Z",
  senderAuth: "pass",
  autoSubmitted: false,
  attachments: [],
};

async function taken() {
  const pending = takeAsMessage({
    userId: "u1",
    subject: "subject-1",
    chat: {
      conversationId: "c1",
      channel: "telegram",
      market: "au",
      externalId: "4242",
      providerConversationId: "4242",
      deliveryHint: null,
    },
    mail,
    mailId: "mail-1",
    words: mail.text,
    filed: forwarded,
    turns: {
      senderFor: () => () => ({
        send: () => Promise.resolve(),
        restart: () => Promise.resolve(),
      }),
      waitUntil: () => undefined,
    },
  });
  await vi.advanceTimersByTimeAsync(1000);
  return pending;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  world.unanswered = 0;
  world.held = false;
  world.asked.length = 0;
  world.accepted.length = 0;
});

describe("a forward in a mail to their agent, the guard unanswered (TKC13)", () => {
  it("reads the forward once more and hands it on as forwarded (was dropped)", async () => {
    world.unanswered = 1;
    expect(await taken()).toBe("message");
    expect(world.asked).toEqual([forwarded, forwarded]);
    expect(world.accepted.map((message) => message.text)).toEqual([
      mail.text,
      forwarded,
    ]);
    expect(world.accepted[1]?.forwarded).toBe(true);
  });

  it("still unread, tells the turn a forward came that cannot be read here, with none of its words (was dropped in silence)", async () => {
    world.unanswered = 5;
    expect(await taken()).toBe("message");
    expect(world.asked).toHaveLength(2);
    expect(world.accepted).toHaveLength(2);
    const unread = world.accepted[1];
    expect(unread?.forwarded).toBe(true);
    expect(unread?.shared).toEqual({ kind: "unreadable" });
    expect(unread?.text).toBe("");
    const body = unread === undefined ? "" : inboundBody(unread);
    expect(body).toContain("[sent something that cannot be read here]");
    expect(body).not.toContain("Kestrel");
  });

  it("held by the guard, the forward is read once and stays held, and the turn hears it came, with none of its words (SBD6; was dropped in silence)", async () => {
    world.held = true;
    expect(await taken()).toBe("message");
    expect(world.asked).toHaveLength(1);
    expect(world.accepted.map((message) => message.text)).toEqual([
      mail.text,
      "",
    ]);
    const held = world.accepted[1];
    expect(held?.forwarded).toBe(true);
    expect(held?.shared).toEqual({ kind: "held" });
    const body = held === undefined ? "" : inboundBody(held);
    expect(body).toContain("held back");
    expect(body).not.toContain("Kestrel");
  });
});
