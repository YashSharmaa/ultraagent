/**
 * With no record to read, the notice still goes on what is said, because being told once a day
 * does not depend on the database. It goes in the words of the market the caller names, where it
 * can name one, because a market can have words of its own for this.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { fillName, noticeText } from "@core/turn/entry";
import type { ControlPlane } from "@core/control-plane/types";

const ownWords = "This is {{name}}, an AI agent, as this market words it.";

interface HoistedWiring {
  plane?: ControlPlane;
  conversationId?: string;
  said?: string;
}
const state = vi.hoisted((): HoistedWiring => ({}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: { effective: () => Promise.resolve({ plane: state.plane }) },
    telemetry: { metric: () => undefined, span: () => undefined },
    ledger: { record: () => Promise.resolve(true) },
  },
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/messaging", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  findConversationId: () => Promise.resolve(state.conversationId),
}));

const { sayAtTheDoor, withNoticeIfDue } =
  await import("@agent/lib/messaging/delivery");

const conversation = { channel: "telegram", conversationId: "chat" } as const;

function withOwnWords() {
  const result = validateControlPlane(
    setAtPath(
      controlPlaneTree(controlPlane),
      "markets.kr.notices.daily",
      ownWords
    )
  );
  if (!result.ok) throw new Error(result.issues.join("\n"));
  return result.plane;
}

beforeEach(() => {
  state.plane = withOwnWords();
  state.conversationId = undefined;
  state.said = undefined;
});

describe("a thread with no record", () => {
  it("is told in the market's own words, when the caller knows the market", async () => {
    const { text } = await withNoticeIfDue(
      conversation,
      "Something to say.",
      "say_so",
      "kr"
    );
    // At the end, as an aside, never ahead of what is said (decision DN2).
    expect(text).toBe(`Something to say. ${fillName(controlPlane, ownWords)}`);
  });

  it("is told in the usual words when it does not", async () => {
    const { text } = await withNoticeIfDue(
      conversation,
      "Something to say.",
      "say_so"
    );
    expect(text).toBe(`Something to say. ${noticeText(controlPlane, "daily")}`);
  });

  it("from someone we never met, is said as it is unless the caller says otherwise", async () => {
    const { text } = await withNoticeIfDue(conversation, "Something to say.");
    expect(text).toBe("Something to say.");
  });

  it("at the door, goes by the market on the call", async () => {
    await sayAtTheDoor({
      door: {
        decline: () => Promise.resolve([]),
        tell: (_conversation, text) => {
          state.said = text;
          return Promise.resolve([{ mode: "native", id: "1" }]);
        },
      },
      conversation,
      text: "Something to say.",
      key: "key",
      ctl: { market: "kr", signal: new AbortController().signal },
      stranger: "say_so",
    });
    expect(state.said).toBe(
      `Something to say. ${fillName(controlPlane, ownWords)}`
    );
  });
});
