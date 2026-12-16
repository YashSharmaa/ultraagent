/**
 * A circle's buttons where circles are switched off (cold audit 34; `config/circles.ts`): only
 * seeing, stopping, leaving and declining stay without `features.circles`. A tap that would make
 * or carry something (an agree, a confirm, a time put in two calendars, a scope added, a spend
 * approved, a reminder moved) does nothing there, and an ending or a decline still runs. The door's
 * step is read with its own steps stood in for, so what reaches each one is what the door let
 * through. Made-up people only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import type { ChannelEvent, InboundMessage } from "@core/ports/channel";
import { circleKey } from "@core/circles/keys";
import type { CircleTap } from "@core/circles/keys";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

const state = vi.hoisted(() => {
  const reached: string[] = [];
  const said: string[] = [];
  return { circles: true, reached, said };
});

function planeWith(circles: boolean) {
  const market = controlPlane.markets.in;
  if (!market) throw new Error("No market in.");
  return {
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      in: { ...market, features: { ...market.features, circles } },
    },
  };
}

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: async () => ({ plane: planeWith(state.circles) }),
    },
  },
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/onboarding", () => ({
  claimDoorEvent: async () => true,
}));
vi.mock("@db/services/circles", () => ({
  holdInvite: async () => undefined,
  inviteHeldBy: async () => undefined,
}));
vi.mock("@agent/lib/messaging/board", () => ({
  provenOwnerOf: async () => ({
    conversationId: "conversation-1",
    market: "in",
    userId: "user-1",
    subjectHash: "s".repeat(64),
  }),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
}));
function reaches(step: string) {
  return async (input: { readonly tap: CircleTap }) => {
    state.reached.push(`${step}:${input.tap.kind}`);
  };
}
vi.mock("@agent/lib/circles/invites", () => ({
  presentHeldInvite: async () => {
    state.reached.push("present:held");
  },
  presentInviteCode: async () => {
    state.reached.push("present:code");
  },
  tapInvite: reaches("invite"),
  tapConfirm: reaches("confirm"),
}));
vi.mock("@agent/lib/circles/approvals", () => ({
  goAheadWords: async (input: { readonly tap: CircleTap }) => {
    state.reached.push(`go:${input.tap.kind}`);
    return "Go ahead";
  },
  tapSpend: reaches("spend"),
}));
vi.mock("@agent/lib/circles/care", () => ({ tapCare: reaches("care") }));
vi.mock("@agent/lib/circles/time", () => ({ tapTime: reaches("time") }));
vi.mock("@agent/lib/circles/scopes", () => ({
  circleView: async () => ({ text: "" }),
  tapScope: reaches("scope"),
}));
vi.mock("@agent/lib/circles/people", () => ({
  peopleOn: () => true,
  peopleView: async () => ({ text: "" }),
  setAtName: async () => ({ text: "" }),
  tapBlockChoice: reaches("block"),
  tapList: reaches("list"),
  tapRequest: reaches("request"),
}));
vi.mock("@agent/lib/circles/parent", () => ({
  setSimpleMode: async () => {
    state.reached.push("parent");
  },
}));
vi.mock("@agent/lib/circles/reach", async () => {
  const { parentCopyIn } = await import("@core/circles/copy");
  return {
    chatOf: async () => ({
      conversationId: "conversation-1",
      userId: "user-1",
    }),
    circleWords: async () => ({ copy: controlPlane.copy.circles }),
    inTheirLanguage: parentCopyIn,
    languageOf: async () => "en",
    sayIn: async (
      _chat: { readonly conversationId: string },
      _key: string,
      text: string
    ) => {
      state.said.push(text);
    },
  };
});

const { passCircleTap, passCircleWords } =
  await import("@agent/lib/circles/door");

const id = "0123456789ab0000-0000-0000-000000000000";
let count = 0;

async function tap(value: CircleTap) {
  count += 1;
  const event: ChoiceEvent = {
    type: "choice.in",
    eventId: `off-tap-${String(count)}`,
    occurredAt: new Date().toISOString(),
    conversation: { channel: "telegram", conversationId: "70001" },
    message: {
      conversation: { channel: "telegram", conversationId: "70001" },
      messageId: `off-card-${String(count)}`,
    },
    senderId: "70001",
    transport: "telegram",
    optionId: circleKey(value),
  };
  // SAFETY: the door reads only `adapter` from it, through `provenOwnerOf`, stood in for above.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A door nothing here reads.
  return passCircleTap({ door: {} as never, event });
}

const carrying: readonly CircleTap[] = [
  { kind: "invite_yes", id },
  { kind: "invite_toggle", id, line: 0 },
  { kind: "confirm_yes", id },
  { kind: "time_yes", id },
  { kind: "time_other", id },
  { kind: "scope_yes", id },
  { kind: "spend_yes", id },
  { kind: "spend_go", id },
  { kind: "care_snooze", id, occurrence: 1_700_000_040_000 },
];
const ending: readonly CircleTap[] = [
  { kind: "invite_no", id },
  { kind: "confirm_no", id },
  { kind: "time_no", id },
  { kind: "scope_no", id },
  { kind: "spend_no", id },
  { kind: "care_done", id, occurrence: 1_700_000_040_000 },
];

beforeEach(() => {
  state.reached = [];
  state.said = [];
});

describe("a circle's button where circles are off (cold audit 34)", () => {
  it("makes and carries nothing: no agree, no confirm, no time in two calendars, no spend", async () => {
    state.circles = false;
    /* oxlint-disable eslint/no-await-in-loop -- One tap after another, as a person makes them. */
    for (const each of carrying) {
      expect(await tap(each)).toEqual({ outcome: "handled" });
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(state.reached).toEqual([]);
    // Each tap is told, in fixed words, that it did nothing.
    expect(state.said).toEqual(
      carrying.map(() => "Circles are off here just now, so that did nothing.")
    );
  });

  it("still takes a decline or an ending, and a person's own simple mode", async () => {
    state.circles = false;
    /* oxlint-disable eslint/no-await-in-loop -- One tap after another, as a person makes them. */
    for (const each of ending) await tap(each);
    await tap({ kind: "parent_mode", language: "off" });
    /* oxlint-enable eslint/no-await-in-loop */
    expect(state.reached).toEqual([
      "invite:invite_no",
      "confirm:confirm_no",
      "time:time_no",
      "scope:scope_no",
      "spend:spend_no",
      "care:care_done",
      "parent",
    ]);
  });

  it("runs every tap as before where circles are on", async () => {
    state.circles = true;
    /* oxlint-disable eslint/no-await-in-loop -- One tap after another, as a person makes them. */
    for (const each of carrying) await tap(each);
    /* oxlint-enable eslint/no-await-in-loop */
    expect(state.said).toEqual([]);
    expect(state.reached).toEqual([
      "invite:invite_yes",
      "invite:invite_toggle",
      "confirm:confirm_yes",
      "time:time_yes",
      "time:time_other",
      "scope:scope_yes",
      "spend:spend_yes",
      "go:spend_go",
      "care:care_snooze",
    ]);
  });
});

describe("a typed circle code where circles are off (cold audit 34's sibling, B2V10)", () => {
  async function typed(text: string) {
    count += 1;
    const message: InboundMessage = {
      type: "message.in",
      eventId: `off-code-${String(count)}`,
      occurredAt: new Date().toISOString(),
      conversation: { channel: "telegram", conversationId: "70001" },
      senderId: "70001",
      transport: "telegram",
      message: {
        conversation: { channel: "telegram", conversationId: "70001" },
        messageId: `off-code-message-${String(count)}`,
      },
      text,
      attachments: [],
    };
    const run = await passCircleWords({
      // SAFETY: the step reads no door here: its claim is stood in for above.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A door nothing here reads.
      door: {} as never,
      message,
      identity: { userId: "user-1" },
      market: "in",
      subject: "s".repeat(64),
      conversationId: "conversation-1",
    });
    await run?.();
  }

  it("shows no invite whose yes would do nothing, and says circles are off", async () => {
    state.circles = false;
    await typed("CIRCLE 1234 5678");
    expect(
      state.reached,
      "a typed code showed an invite card whose buttons do nothing where circles are off"
    ).toEqual([]);
    expect(state.said).toEqual([controlPlane.copy.circles.circlesOff]);
  });

  it("shows the invite as before where circles are on", async () => {
    state.circles = true;
    await typed("CIRCLE 1234 5678");
    expect(state.reached).toEqual(["present:code"]);
  });
});
