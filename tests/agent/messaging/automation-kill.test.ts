/**
 * A kill of automations reaches the next tap (finding 203; decision AT1): with the switch off,
 * [Add it] on a run's next step writes nothing to their calendar, and they hear it is not running.
 * The owner check, the door's claim, the run's row and the step itself are the boundaries faked.
 */
import { describe, expect, it, vi } from "vitest";
import { commitStepKey } from "@core/automations/keys";
import type { ChannelDoor } from "@compose/door";
import type * as Automations from "@db/services/automations";

interface Seen {
  readonly steps: boolean[];
  readonly said: string[];
  automationsOn: boolean;
}
const seen = vi.hoisted((): Seen => ({
  steps: [],
  said: [],
  automationsOn: true,
}));

vi.mock("@compose/production", async () => {
  const { default: file } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: {
        effective: async () => ({
          plane: {
            ...file,
            markets: {
              ...file.markets,
              us: {
                ...file.markets.us,
                features: {
                  ...file.markets.us?.features,
                  automations: seen.automationsOn,
                },
              },
            },
          },
        }),
      },
    },
  };
});
vi.mock("@agent/lib/messaging/board", () => ({
  provenOwnerOf: async () => ({
    conversationId: "conversation-1",
    market: "us",
    subjectHash: "subject-1",
    userId: "user-1",
  }),
  boardSoon: () => undefined,
}));
vi.mock("@db/services/onboarding", () => ({
  claimDoorEvent: async () => true,
}));
vi.mock("@db/services/automations", async (importOriginal) => ({
  ...(await importOriginal<typeof Automations>()),
  runByShortId: async () => ({ id: "0a1b2c3d-0000-4000-8000-000000000001" }),
}));
vi.mock("@agent/lib/automations/commit", () => ({
  answerRunStep: async (input: { readonly yes: boolean }) => {
    seen.steps.push(input.yes);
    return "Added to your calendar.";
  },
}));
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: { readonly body: string }) => {
    seen.said.push(input.body);
    return "landed";
  },
}));

const { passAutomationTap } = await import("@agent/lib/automations/taps");

function addIt() {
  return passAutomationTap({
    // SAFETY: the door is handed to the owner check alone, which is faked above.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only handed on.
    door: {} as ChannelDoor,
    event: {
      type: "choice.in",
      eventId: `tap-${String(seen.said.length)}`,
      occurredAt: new Date().toISOString(),
      conversation: { channel: "telegram", conversationId: "chat-1" },
      message: {
        conversation: { channel: "telegram", conversationId: "chat-1" },
        messageId: "card-1",
      },
      senderId: "1",
      transport: "telegram",
      optionId: commitStepKey("0a1b2c3d-0000-4000-8000-000000000001", "y"),
    },
  });
}

describe("[Add it] on a run's next step (finding 203)", () => {
  it("writes the step while automations are on", async () => {
    seen.automationsOn = true;
    seen.steps.length = 0;
    expect(await addIt()).toBe("handled");
    expect(seen.steps).toEqual([true]);
  });

  it("writes nothing once automations are switched off", async () => {
    seen.automationsOn = false;
    seen.steps.length = 0;
    seen.said.length = 0;
    expect(await addIt()).toBe("handled");
    expect(seen.steps).toEqual([]);
    expect(seen.said).toEqual(["That one's not running any more."]);
  });
});
