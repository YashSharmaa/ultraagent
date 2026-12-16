import { describe, expect, it } from "vitest";
import {
  compactionAsk,
  inTurnCompactionShare,
  replayedTurnAt,
} from "../compaction";

const window = 1_000_000;
const finished = (fields: {
  readonly inputTokens?: number;
  readonly fixedTokens?: number;
  readonly unsentToolTokens?: number;
}) => ({ type: "finished" as const, at: 0, modelId: "m", ...fields });

describe("when the channel asks for a compaction (IC6, XD5)", () => {
  it("never for a short conversation, however much the agent's tool list costs", () => {
    // A founder's every-feature tool list and system text: about 34,000 tokens on their own.
    expect(
      compactionAsk(
        finished({ inputTokens: 36_000, fixedTokens: 34_000 }),
        window
      )
    ).toBe("none");
    expect(
      compactionAsk(
        finished({ inputTokens: 45_000, fixedTokens: 34_000 }),
        window
      )
    ).toBe("soon");
  });

  it("counts the tool list a route left off the wire, as the framework does", () => {
    // A tools-off call: 9,000 tokens of system text sent, 25,000 of tools left off.
    const chat = { inputTokens: 21_000, fixedTokens: 9000 };
    expect(compactionAsk(finished(chat), window)).toBe("none");
    expect(
      compactionAsk(finished({ ...chat, unsentToolTokens: 25_000 }), window)
    ).toBe("soon");
  });

  it("is as before for a call that says nothing of its fixed part", () => {
    expect(compactionAsk(finished({ inputTokens: 29_000 }), window)).toBe(
      "none"
    );
    expect(compactionAsk(finished({ inputTokens: 31_000 }), window)).toBe(
      "soon"
    );
    expect(compactionAsk(finished({}), window)).toBe("none");
  });
});

describe("how soon (CS4)", () => {
  // The framework's own line on this window, where it would compact while they wait.
  const line = window * inTurnCompactionShare;

  it("waits for a quiet spell while one more full-size tool result still fits under the line", () => {
    // A founder's call: 55,600 fixed, and what was said well past the usual 10,000.
    const fixed = 55_600;
    const roomForOneMore = line - 8000 - fixed;
    expect(
      compactionAsk(
        finished({
          inputTokens: fixed + roomForOneMore - 1,
          fixedTokens: fixed,
        }),
        window
      )
    ).toBe("soon");
  });

  it("goes at once when one more could take the framework's count past its line", () => {
    const fixed = 55_600;
    expect(
      compactionAsk(
        finished({ inputTokens: line - 8000, fixedTokens: fixed }),
        window
      )
    ).toBe("now");
  });

  it("counts the tool list left off the wire toward that line too", () => {
    // A tools-off call that sends little but that the framework counts in full.
    const sent = { inputTokens: 30_000, fixedTokens: 9000 };
    expect(compactionAsk(finished(sent), window)).toBe("soon");
    expect(
      compactionAsk(
        finished({ ...sent, unsentToolTokens: line - 8000 - 30_000 }),
        window
      )
    ).toBe("now");
  });
});

const marker = "Summary of our conversation so far:";
const message = (role: string, text: string, hasDocument = false) => ({
  role,
  text,
  hasDocument,
});

describe("a summary's replay of an earlier turn (H10, XD5)", () => {
  const compacted = [
    message("system", "You are the agent."),
    message("user", marker),
    message("assistant", "They sent an invoice; it came to ₹4,850."),
    message("user", "what's this?", true),
    message("user", "and this lease, can you check it?"),
  ];

  it("is found once a newer message of theirs follows it", () => {
    expect(replayedTurnAt(compacted, marker)).toBe(3);
  });

  it("is the turn being answered when nothing follows it, after a compaction mid-turn", () => {
    expect(replayedTurnAt(compacted.slice(0, 4), marker)).toBeUndefined();
  });

  it("is nothing in a turn of two messages where nothing was summarised", () => {
    const steered = [
      message("system", "You are the agent."),
      message("user", "hi"),
      message("assistant", "Hey!"),
      message("user", "here's my invoice", true),
      message("user", "what's the total?"),
    ];
    expect(replayedTurnAt(steered, marker)).toBeUndefined();
  });

  it("leaves a newer document after the replay alone: that one is the turn's own", () => {
    const newer = [
      ...compacted.slice(0, 3),
      message("user", "earlier words"),
      message("user", "the lease", true),
    ];
    expect(replayedTurnAt(newer, marker)).toBeUndefined();
  });
});
