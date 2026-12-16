/**
 * An answer to an approval that has closed never reaches the session (the convergence cold check on
 * batch 7b; decision PRG286). eve turns such an answer into a message of the person's, with the
 * approval's own `prompt` in it for the model to read (`convertStaleResponsesToUserMessage`), and a
 * tap's own check (`answerTarget`, which reads the session's stream first) can come too late: the
 * approval can close between that read and the step that delivers the answer. The messaging
 * channel keeps each session's approvals in its own state (`ApprovalsKept`), written by its
 * `interaction.opened` and `interaction.settled` handlers in the step each runs in, and its
 * `deliver` hook, which eve calls in the very step that would convert the answer, takes such an
 * answer away there. Here the channel's real handlers and hook run on that state.
 */
import { describe, expect, it, vi } from "vitest";
import type * as EveChannels from "eve/channels";
import {
  answerStillOpen,
  approvalOpened,
  approvalSettled,
  approvalsStart,
  type ApprovalsKept,
} from "@agent/lib/messaging/approval-queue";
import { viewOf } from "@tests/helpers/session-view";

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  // The channel value hides its parts. A test needs to call them.
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@db", () => ({ db: undefined }));
vi.mock("@compose/production", () => ({ productionComposition: undefined }));

const { createMessagingChannel } = await import("@agent/lib/messaging/channel");

interface Answer {
  readonly interactionId: string;
  readonly optionId?: string;
  readonly text?: string;
}

interface Context {
  readonly session: {
    readonly id: string;
    readonly auth: { readonly current: null; readonly initiator: null };
  };
  readonly view: ReturnType<typeof viewOf>;
  readonly channel: { readonly state: ApprovalsKept };
}

interface CapturedDefinition {
  readonly state: ApprovalsKept;
  readonly events: Readonly<
    Record<
      string,
      (
        event: { readonly type: string; readonly data: object },
        ctx: Context
      ) => void | Promise<void>
    >
  >;
  deliver(
    payload: {
      readonly message?: string;
      readonly answers?: readonly Answer[];
    },
    channel: Context["channel"] & { readonly session: Context["session"] }
  ):
    | Pick<EveChannels.ChannelDelivery, "answers" | "context" | "outputSchema">
    | undefined;
}

// SAFETY: `defineChannel` is mocked above to return its definition unchanged, and these are the
// parts of that definition a channel hands to the framework.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const channel = createMessagingChannel({
  channel: "simulator",
  path: "/webhooks/simulator",
}) as unknown as CapturedDefinition;

/** A session with no turn of a person's: each handler keeps the state and goes no further. */
function sessionFor(state: ApprovalsKept): Context {
  return {
    session: { id: "session", auth: { current: null, initiator: null } },
    view: viewOf([]),
    channel: { state },
  };
}

async function opened(state: ApprovalsKept, id: string, kind = "approval") {
  const handler = channel.events["interaction.opened"];
  if (handler === undefined) throw new Error("No interaction.opened handler.");
  await handler(
    {
      type: "interaction.opened",
      data: {
        interactionId: id,
        request: { kind, prompt: "Okay to pay ₹1,200 to the shop?" },
      },
    },
    sessionFor(state)
  );
}

async function settled(state: ApprovalsKept, id: string) {
  const handler = channel.events["interaction.settled"];
  if (handler === undefined) throw new Error("No interaction.settled handler.");
  await handler(
    {
      type: "interaction.settled",
      data: { interactionId: id, outcome: "withdrawn" },
    },
    sessionFor(state)
  );
}

function delivered(
  state: ApprovalsKept,
  payload: Parameters<CapturedDefinition["deliver"]>[0]
) {
  return channel.deliver(payload, {
    state,
    session: sessionFor(state).session,
  });
}

describe("what a session's channel keeps of its approvals", () => {
  it("starts with none, opens and settles each, and remembers a bounded number", () => {
    const state = approvalsStart();
    expect(state).toEqual({ approvalIds: [], openApprovals: [] });
    approvalOpened(state, "a1");
    approvalOpened(state, "a1");
    approvalOpened(state, "a2");
    approvalSettled(state, "a1");
    expect(state).toEqual({ approvalIds: ["a1", "a2"], openApprovals: ["a2"] });
    expect(answerStillOpen(state, "a1")).toBe(false);
    expect(answerStillOpen(state, "a2")).toBe(true);
    // An interaction this session never asked as an approval (a question, or one asked before the
    // state was kept) goes on as it did.
    expect(answerStillOpen(state, "q1")).toBe(true);
    for (let index = 0; index < 200; index += 1) {
      approvalOpened(state, `many-${String(index)}`);
    }
    expect(state.approvalIds).toHaveLength(128);
  });
});

describe("the messaging channel's delivery hook", () => {
  it("starts every session's state with no approval", () => {
    expect(channel.state).toEqual({ approvalIds: [], openApprovals: [] });
  });

  it("takes away an answer to an approval its handlers saw close, and hands every other on", async () => {
    const state = approvalsStart();
    await opened(state, "a1");
    await opened(state, "a2");
    await opened(state, "q1", "question");
    await settled(state, "a1");
    expect(state).toEqual({ approvalIds: ["a1", "a2"], openApprovals: ["a2"] });
    // A tap's yes on the approval that closed between its check and this step: gone.
    expect(
      delivered(state, {
        answers: [{ interactionId: "a1", optionId: "approve" }],
      })
    ).toEqual({ answers: [], context: undefined, outputSchema: undefined });
    // On the approval still open, and on a question: as they came.
    expect(
      delivered(state, {
        answers: [{ interactionId: "a2", optionId: "approve" }],
      })
    ).toBeUndefined();
    expect(
      delivered(state, { answers: [{ interactionId: "q1", optionId: "red" }] })
    ).toBeUndefined();
    // Beside one still open, only the closed one goes.
    expect(
      delivered(state, {
        answers: [
          { interactionId: "a1", optionId: "approve" },
          { interactionId: "q1", optionId: "red" },
        ],
      })
    ).toEqual({
      answers: [{ interactionId: "q1", optionId: "red" }],
      context: undefined,
      outputSchema: undefined,
    });
    // A message of theirs goes on as it came: no tap of ours sends one beside answers.
    expect(delivered(state, { message: "yes" })).toBeUndefined();
  });

  it("keeps a worker's session's approvals too, since its handlers run for every session", async () => {
    const state = approvalsStart();
    const handler = channel.events["interaction.opened"];
    if (handler === undefined)
      throw new Error("No interaction.opened handler.");
    await handler(
      {
        type: "interaction.opened",
        data: {
          interactionId: "w1",
          request: { kind: "approval", prompt: "Press Pay?" },
        },
      },
      {
        ...sessionFor(state),
        session: {
          id: "worker",
          auth: { current: null, initiator: null },
        },
      }
    );
    await settled(state, "w1");
    expect(
      delivered(state, {
        answers: [{ interactionId: "w1", optionId: "approve" }],
      })
    ).toEqual({ answers: [], context: undefined, outputSchema: undefined });
  });
});
