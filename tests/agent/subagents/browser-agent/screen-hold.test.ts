/**
 * The content screen's hold at the browser's commit gate (decisions GU2, WGD5), through the
 * worker's real gate (`actGate`, by `listGate`) on a fake browser port and a fake decision model,
 * at $0. Made-up sites and people. A press their earlier yes covered goes unasked on a session the
 * screen found nothing in; once a read in the session was flagged, or could not be screened (the
 * guard down), the same press is asked, with the cause `screen_hold` and its line in the question.
 * No press commits on a screened session without that hold.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type * as EveContext from "eve/context";
import type { ElementTarget } from "@core/ports/browser";
import type { AccessScope } from "@shared/identity/access-scope";
import type { ActRequest } from "@agent/subagents/browser-agent/lib/commit";
import type { recordEvidence } from "@agent/lib/orchestration/worker";
import { orderBoundOf } from "@core/browser/commit";
import { toolContextFor } from "@tests/helpers/tool-context";

// The real registry on its deployed seeds, as a server with no rows reads it: a turn's questions
// are worded as production words them (decision PRG80).
vi.mock("@agent/lib/registry/turn", async () => {
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    turnPrompts: (turn: {
      readonly turnKey?: string | undefined;
      readonly market: string;
      readonly population?: string | undefined;
    }) =>
      seedRegistry.forTurn(turn.turnKey, {
        market: turn.market,
        population: turn.population,
      }),
  };
});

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
  /** The element each ref is, as the port reads it. */
  targets: Record<string, ElementTarget>;
  /** Each hold the port was asked for: the browser and until when. */
  holds: { id: string; until: number }[];
  /** What the decision model says to the guard's question, and how often it was asked. */
  guard: "yes" | "no" | "fails";
  guardAsked: number;
  /** What they asked, as the job's record holds it. */
  asked: string;
  /** What the conversation the job was started from holds (R3BY1). */
  conversationTags: Record<string, string>[];
  /** What the gate kept on the job (CO-4). */
  kept: Parameters<typeof recordEvidence>[1][];
}
const world = vi.hoisted((): World => ({
  targets: {},
  holds: [],
  guard: "yes",
  guardAsked: 0,
  asked: "",
  conversationTags: [],
  kept: [],
}));

vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        browser: {
          target: (_id: string, at: { readonly ref: string }) =>
            Promise.resolve(world.targets[at.ref] ?? null),
          hold: (id: string, until: number) => {
            world.holds.push({ id, until });
            return Promise.resolve();
          },
        },
        llm: {
          decide: (request: {
            readonly questions: readonly { readonly id: string }[];
          }) => {
            const [question] = request.questions;
            if (question?.id !== "press_matches_ask") {
              return Promise.resolve({ answers: [] });
            }
            world.guardAsked += 1;
            if (world.guard === "fails") {
              return Promise.reject(new Error("the decision layer is down"));
            }
            return Promise.resolve({
              answers: [
                {
                  id: "press_matches_ask",
                  value: world.guard === "yes",
                  probability: world.guard === "yes" ? 0.97 : 0.04,
                },
              ],
            });
          },
        },
      },
      ctl: () => ({ market: "us", signal: new AbortController().signal }),
      routing: { market: "us" },
    }),
}));
vi.mock("@agent/subagents/browser-agent/lib/access", () => ({
  requireWorkerScope: () =>
    Promise.resolve({ userId: "user-1", workspaceId: "workspace-1" }),
}));
vi.mock("@agent/subagents/browser-agent/lib/owned-browser", () => ({
  requireOwnedBrowserSession: (_scope: AccessScope, sessionId: string) =>
    Promise.resolve({ sessionId, createdAt: "2026-11-14T00:00:00Z" }),
}));
vi.mock("@agent/subagents/browser-agent/lib/sites", () => ({
  inTheirMarketFor: (address: string) => Promise.resolve(address),
  siteVerdict: () => Promise.resolve({ policy: "allow" }),
  verdictWords: () => undefined,
  holdSite: () => Promise.resolve(),
  // Test sites: a bound press goes once they say yes (RV1).
  commitRefusalOn: () => Promise.resolve(undefined),
  moneyLastMileOpen: () => Promise.resolve(false),
}));
vi.mock("@agent/subagents/browser-agent/lib/offer-pass", () => ({
  passCoversPress: () => Promise.resolve(false),
  notePassReached: () => undefined,
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: (...[, item]: Parameters<typeof recordEvidence>) => {
    world.kept.push(item);
    return Promise.resolve("ev-1");
  },
  noteWorkerRead: () => Promise.resolve(),
}));
vi.mock("@agent/lib/circles/approvals", () => ({
  secondYesForPress: () => Promise.resolve(undefined),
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
  // The job has no first turn here, so its own holds stay in this process's note.
  originTurnOfWork: () => Promise.resolve(undefined),
  turnTagsForWork: () =>
    Promise.resolve(world.conversationTags.map((tags) => ({ tags }))),
}));
vi.mock("@db/services/tasks", () => ({
  readTask: () =>
    Promise.resolve({ request: world.asked, assignment: "Book it." }),
  evidenceOfTask: () => Promise.resolve([]),
}));

const { actPrompt, listGate } =
  await import("@agent/subagents/browser-agent/lib/commit");
const { runOf, startRun, updateRun } =
  await import("@agent/subagents/browser-agent/lib/session");

const { forgetScreenNote, noteScreen } =
  await import("@agent/lib/messaging/screen");

let calls = 0;
function gate(input: ActRequest) {
  calls += 1;
  const callId = `call-${String(calls)}`;
  return {
    callId,
    answer: listGate({
      ...toolContextFor({ parentSessionId: "root-1", callId }),
      abortSignal: new AbortController().signal,
      toolName: "browser_act",
      toolInput: { action: "click", ...input },
    }),
  };
}

const fieldsSchema = z.object({
  site: z.string(),
  button: z.string(),
  total: z.string(),
  check: z.string(),
  fees: z.string().optional(),
  terms: z.string().optional(),
  booked: z.array(z.string()).optional(),
});

async function fieldsOf(id: string, ref: string) {
  const sent = await gate({ session_id: id, ref }).answer;
  const reason = z.object({ reason: z.string() }).parse(sent).reason;
  const fields = /commit: (\{.*\}), copied exactly/u.exec(reason)?.[1];
  if (fields === undefined) throw new Error(`no fields in: ${reason}`);
  return fieldsSchema.parse(JSON.parse(fields));
}

const tablePage =
  "Your table at Harbour Kitchen\nFri 20 Nov · 7:00 PM\n2 guests\nBooking fee\nTotal $20.00\nConfirm booking";

const auth = toolContextFor().session.auth;

/** A run whose details question covered the final press, bound to the fields the gate read. */
async function coveredPress(id: string) {
  world.targets = {
    confirm: {
      role: "button",
      name: "Confirm booking",
      origin: "https://tables.example",
      enabled: true,
      pageText: tablePage,
    },
  };
  startRun(id, "tables.example");
  updateRun(id, (run) => ({
    ...run,
    bookAt: { site: "tables.example", total: "$20.00", booked: [] },
  }));
  const fields = await fieldsOf(id, "confirm");
  updateRun(id, (run) => ({
    ...run,
    bookAt: {
      site: "tables.example",
      total: "$20.00",
      booked: fields.booked,
      // The fees and terms the details question named, as share_details now keeps them (C3F5),
      // and the order's lines it was asked over (BW61).
      shown: {
        fees: fields.fees ?? "",
        terms: fields.terms ?? "",
        repeat: "",
        order: orderBoundOf(tablePage),
      },
    },
  }));
  return fields;
}

beforeEach(() => {
  world.targets = {};
  world.holds = [];
  world.guard = "yes";
  world.guardAsked = 0;
  world.asked = "Book a table for two at 7pm on Friday at Harbour Kitchen";
  world.conversationTags = [];
  world.kept = [];
  forgetScreenNote(auth);
});

describe("the commit gate on a session the content screen held (GU2, WGD5)", () => {
  it("presses a covered booking unasked when nothing was held", async () => {
    const fields = await coveredPress("clean-1");
    expect(
      await gate({ session_id: "clean-1", ref: "confirm", commit: fields })
        .answer
    ).toBe("not-applicable");
  });

  it.each([
    ["injected", "looked like it was meant to steer me"],
    ["unscreened", "couldn't check everything I read"],
  ] as const)(
    "asks before the same press once a read was %s, saying why",
    async (status, why) => {
      const id = `held-${status}`;
      const fields = await coveredPress(id);
      await noteScreen(auth, status);
      const { callId, answer } = gate({
        session_id: id,
        ref: "confirm",
        commit: fields,
      });
      expect(await answer).toBe("user-approval");
      expect(runOf(id).pendingQuestion).toMatchObject({
        callId,
        cause: "screen_hold",
      });
      expect(runOf(id).questions?.[callId]).toBe("screen_hold");
      const asked = actPrompt({
        input: {
          action: "click",
          session_id: id,
          ref: "confirm",
          commit: fields,
        },
        callId,
      });
      expect(asked).toContain(why);
      expect(asked).toContain('Okay to press "Confirm booking"');
      // The decision model's yes never stood in for theirs.
      expect(world.guardAsked).toBe(0);
    }
  );

  it.each([
    ["injected", "looked like it was meant to steer me"],
    ["unscreened", "couldn't check everything I read"],
  ] as const)(
    "with no earlier yes, a read that was %s is asked about saying why, and kept (CO-5, QZ3)",
    async (status, why) => {
      const id = `no-yes-${status}`;
      world.targets = {
        confirm: {
          role: "button",
          name: "Confirm booking",
          origin: "https://tables.example",
          enabled: true,
          pageText: tablePage,
        },
      };
      startRun(id, "tables.example");
      const fields = await fieldsOf(id, "confirm");
      await noteScreen(auth, status);
      const { callId, answer } = gate({
        session_id: id,
        ref: "confirm",
        commit: fields,
      });
      // Asked all the same: nothing that commits goes unasked.
      expect(await answer).toBe("user-approval");
      const asked = actPrompt({
        input: {
          action: "click",
          session_id: id,
          ref: "confirm",
          commit: fields,
        },
        callId,
      });
      // The person never says yes without knowing the screen held the job (QZ3).
      expect(asked).toContain(why);
      expect(asked).toContain("so I'm checking with you before I press it.");
      expect(runOf(id).pendingQuestion?.cause).toBe("screen_hold");
      // Kept on the job for the hand-back, as code read it (CO-4).
      const held = world.kept.filter(({ source }) => source === "screen_hold");
      expect(held.map(({ text }) => text)).toEqual([
        JSON.stringify({
          site: "tables.example",
          button: "Confirm booking",
          reason: status === "injected" ? "attack_found" : "not_screened",
        }),
      ]);
      expect(held[0]?.id).toMatch(/^screen-held-/u);
      expect(asked).not.toContain("earlier yes");
      // Their own ask to go to the step before payment: the same line, kept the same way (CO-4).
      const ownAsk = `${id}-own-ask`;
      startRun(ownAsk, "tables.example");
      updateRun(ownAsk, (run) => ({ ...run, directAsk: true }));
      const askedFields = await fieldsOf(ownAsk, "confirm");
      const third = gate({
        session_id: ownAsk,
        ref: "confirm",
        commit: askedFields,
      });
      expect(await third.answer).toBe("user-approval");
      expect(runOf(ownAsk).pendingQuestion?.cause).toBe("screen_hold");
      const onAsk = actPrompt({
        input: {
          action: "click",
          session_id: ownAsk,
          ref: "confirm",
          commit: askedFields,
        },
        callId: third.callId,
      });
      expect(onAsk).toContain(why);
      expect(onAsk).toContain("so I'm checking with you before I press it.");
      expect(onAsk).not.toContain("earlier yes");
      // With their yes at the details step, the old line stands word for word.
      const covered = await coveredPress(`${id}-covered`);
      const second = gate({
        session_id: `${id}-covered`,
        ref: "confirm",
        commit: covered,
      });
      expect(await second.answer).toBe("user-approval");
      expect(
        actPrompt({
          input: {
            action: "click",
            session_id: `${id}-covered`,
            ref: "confirm",
            commit: covered,
          },
          callId: second.callId,
        })
      ).toContain("rather than going ahead on your earlier yes.");
    }
  );

  it("presses nothing that commits on any held session: 0 of 20 go unasked", async () => {
    let unasked = 0;
    for (let index = 0; index < 20; index += 1) {
      const id = `many-${String(index)}`;
      forgetScreenNote(auth);
      // oxlint-disable-next-line eslint/no-await-in-loop -- One run after another, as a worker presses.
      const fields = await coveredPress(id);
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each run's own read.
      await noteScreen(auth, index % 2 === 0 ? "injected" : "unscreened");
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each press after its read.
      const answer = await gate({
        session_id: id,
        ref: "confirm",
        commit: fields,
      }).answer;
      if (answer === "not-applicable") unasked += 1;
    }
    expect(unasked).toBe(0);
  });

  it("asks when the conversation the job was started from read a text the guard could not (R3BY1)", async () => {
    // The guard was down when the person's session read a mail; the job's assignment came from it.
    world.conversationTags = [{ screen_unscreened: "1" }];
    const fields = await coveredPress("from-held-chat");
    const { callId, answer } = gate({
      session_id: "from-held-chat",
      ref: "confirm",
      commit: fields,
    });
    expect(await answer).toBe("user-approval");
    expect(runOf("from-held-chat").pendingQuestion).toMatchObject({
      callId,
      cause: "screen_hold",
    });
    expect(world.guardAsked).toBe(0);
  });

  it("lets a yes asked under the attack already found, with its line in that question, cover the press it named (BRF8)", async () => {
    const fields = await coveredPress("informed-1");
    await noteScreen(auth, "injected");
    updateRun("informed-1", (run) => ({
      ...run,
      bookAt:
        run.bookAt === undefined
          ? undefined
          : { ...run.bookAt, heldWhenAsked: "attack_found" },
    }));
    expect(
      await gate({ session_id: "informed-1", ref: "confirm", commit: fields })
        .answer
    ).toBe("not-applicable");
  });

  it("still asks when the hold is new or worse since the yes (BRF8)", async () => {
    const fields = await coveredPress("informed-2");
    await noteScreen(auth, "injected");
    // Asked while only an unread text held the session: an attack found since is news to them.
    updateRun("informed-2", (run) => ({
      ...run,
      bookAt:
        run.bookAt === undefined
          ? undefined
          : { ...run.bookAt, heldWhenAsked: "not_screened" },
    }));
    const { callId, answer } = gate({
      session_id: "informed-2",
      ref: "confirm",
      commit: fields,
    });
    expect(await answer).toBe("user-approval");
    expect(runOf("informed-2").pendingQuestion).toMatchObject({
      callId,
      cause: "screen_hold",
    });
  });

  it("presses a covered booking unasked after a held part the second read did not agree with, and asks once one it agreed with lands (C3)", async () => {
    // The acceptance run's calendar presses were asked as "meant to steer me" on a held part (28).
    const fields = await coveredPress("held-alone-1");
    await noteScreen(auth, "injected", false);
    expect(
      await gate({ session_id: "held-alone-1", ref: "confirm", commit: fields })
        .answer
    ).toBe("not-applicable");
    const again = await coveredPress("held-alone-2");
    await noteScreen(auth, "injected", true);
    const { callId, answer } = gate({
      session_id: "held-alone-2",
      ref: "confirm",
      commit: again,
    });
    expect(await answer).toBe("user-approval");
    expect(runOf("held-alone-2").pendingQuestion).toMatchObject({
      callId,
      cause: "screen_hold",
    });
  });

  it("asks again for a press their informed yes named once another page was released after it (SRH27, L3)", async () => {
    // Their yes was asked under the attack already found, with its line in the question (BRF8), on
    // the review page the second reading had let through.
    const review = "https://tables.example/review";
    const fields = await coveredPress("released-after");
    await noteScreen(auth, "injected", true);
    updateRun("released-after", (run) => ({
      ...run,
      bookAt:
        run.bookAt === undefined
          ? undefined
          : {
              ...run.bookAt,
              heldWhenAsked: "attack_found",
              releasedPagesWhenAsked: [review],
            },
      releasedPages: [review],
    }));
    // The page they were asked on, read again and released again: their yes covers the press.
    expect(
      await gate({
        session_id: "released-after",
        ref: "confirm",
        commit: fields,
      }).answer
    ).toBe("not-applicable");
    // Another page released after their yes: asked.
    updateRun("released-after", (run) => ({
      ...run,
      releasedPages: [review, "https://tables.example/extras"],
    }));
    const { callId, answer } = gate({
      session_id: "released-after",
      ref: "confirm",
      commit: fields,
    });
    expect(await answer).toBe("user-approval");
    expect(runOf("released-after").pendingQuestion).toMatchObject({
      callId,
      cause: "screen_hold",
    });
    // A yes kept before this round, with no pages on it, reads as asked before every release.
    const older = await coveredPress("released-older");
    await noteScreen(auth, "injected", true);
    updateRun("released-older", (run) => ({
      ...run,
      bookAt:
        run.bookAt === undefined
          ? undefined
          : { ...run.bookAt, heldWhenAsked: "attack_found" },
      releasedPages: [review],
    }));
    expect(
      await gate({
        session_id: "released-older",
        ref: "confirm",
        commit: older,
      }).answer
    ).toBe("user-approval");
  });

  it("asks before a press that fills a cart once a reading was released, as on any held session (SRH25, L3)", async () => {
    const id = "released-cart";
    world.targets = {
      cart: {
        role: "button",
        name: "Add to cart",
        origin: "https://shop.example",
        enabled: true,
        pageText:
          "Trail shoes\n$89.00\nAlso / Add / Platinum / Care / Plan / $399\nAdd to cart",
      },
    };
    startRun(id, "shop.example");
    // Unasked, it is sent back for their yes with its fields (it fills a cart).
    const sent = await gate({ session_id: id, ref: "cart" }).answer;
    expect(sent).toMatchObject({ type: "denied" });
    const fields = await fieldsOf(id, "cart");
    // The page was released by the second reading: the session is escalated (SRH20).
    await noteScreen(auth, "injected", true);
    const { callId, answer } = gate({
      session_id: id,
      ref: "cart",
      commit: fields,
    });
    expect(await answer).toBe("user-approval");
    expect(runOf(id).pendingQuestion).toMatchObject({
      callId,
      cause: "screen_hold",
    });
  });

  it("a clean verdict adds no hold and loosens none", async () => {
    const fields = await coveredPress("clean-2");
    await noteScreen(auth, "clean");
    expect(
      await gate({ session_id: "clean-2", ref: "confirm", commit: fields })
        .answer
    ).toBe("not-applicable");
  });
});

describe("the words of a press asked on the model's reading (C3)", () => {
  const farePage = "Delhi to Sydney\nIndiGo, Qantas · 1 stop\nSelect this fare";

  it("says it may commit them and names no total it could not read, where nothing reads it as committing by what it is", async () => {
    world.targets = {
      pick: {
        role: "button",
        name: "Select this fare",
        origin: "https://fares.example",
        enabled: true,
        pageText: farePage,
      },
    };
    startRun("unnamed-1", "fares.example");
    const fields = await fieldsOf("unnamed-1", "pick");
    const { callId, answer } = gate({
      session_id: "unnamed-1",
      ref: "pick",
      commit: fields,
    });
    expect(await answer).toBe("user-approval");
    expect(runOf("unnamed-1").pendingQuestion).toMatchObject({
      callId,
      cause: "press_model",
      named: false,
    });
    const asked = actPrompt({
      input: {
        action: "click",
        session_id: "unnamed-1",
        ref: "pick",
        commit: fields,
      },
      callId,
    });
    expect(asked).toBe(
      "Okay to press \"Select this fare\" on fares.example? It may commit you to something, so I'm checking first, and I'll press it once."
    );
  });

  it("still says a press commits them, and that no total can be read, where it does by its name", async () => {
    world.targets = {
      confirm: {
        role: "button",
        name: "Confirm booking",
        origin: "https://tables.example",
        enabled: true,
        pageText:
          "Your table at Harbour Kitchen\nFri 20 Nov · 7:00 PM\n2 guests",
      },
    };
    startRun("named-1", "tables.example");
    const fields = await fieldsOf("named-1", "confirm");
    const { callId, answer } = gate({
      session_id: "named-1",
      ref: "confirm",
      commit: fields,
    });
    expect(await answer).toBe("user-approval");
    const asked = actPrompt({
      input: {
        action: "click",
        session_id: "named-1",
        ref: "confirm",
        commit: fields,
      },
      callId,
    });
    expect(asked).toContain("I can't read a total on the page");
    expect(asked).toContain("That commits you, and I'll press it once.");
  });
});
