/**
 * Decision LK6 for the live view: with no address of ours a phone can open (a development run's
 * `http://localhost:3000`), no live link is made or sent. `hand_to_person` refuses before its
 * question opens, with the site's own link for the worker to report, and holds nothing; the
 * server's offer, the second stop, makes no token and sends nothing; and a new link asked for says
 * in fixed words that the step needs them on the site itself. With a public address each goes as
 * before. The database's services and the chat are the boundary here; every line is config copy.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Interaction } from "eve/events";
import controlPlane from "@config/control-plane";
import type * as Handoff from "@core/browser/handoff";
import type * as LiveHandoffs from "@db/services/live-handoffs";
import type * as Proactive from "@db/services/proactive";
import type { LiveHandoffRow } from "@db/services/live-handoffs";
import type { TaskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { toolContextFor } from "@tests/helpers/tool-context";

const seen = vi.hoisted(() => {
  const sent: { body: string; url?: string | undefined }[] = [];
  const held: string[] = [];
  return { sent, held, minted: 0, relinked: 0, moved: 0 };
});

vi.mock("@db", async () => ({
  ...(await vi.importActual<object>("@db/schema")),
  db: {},
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: () => Promise.resolve({ plane }) },
      stackFor: () => ({}),
    },
  };
});
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: (input: {
    readonly body: string;
    readonly handoff?: { readonly url: string } | undefined;
  }) => {
    seen.sent.push({ body: input.body, url: input.handoff?.url });
    return Promise.resolve("landed");
  },
}));
vi.mock("@db/services/tasks", () => ({
  readTask: () =>
    Promise.resolve({
      id: "task-1",
      status: "running",
      userId: "user-1",
      market: "us",
      conversationId: "conversation-1",
      subjectHash: "subject-1",
      question: { prompt: "shop.example" },
    }),
  moveTask: () => {
    seen.moved += 1;
    return Promise.resolve({ id: "task-1" });
  },
}));
// The real module, with only the conversation read in hand: `hand_to_person` reads the page's
// title through the screen since BW43 (`viewOf` in `lib/reading.ts`), whose imports reach this
// module's other exports (`proactiveKeyPrefix`).
vi.mock("@db/services/proactive", async (original) => ({
  ...(await original<typeof Proactive>()),
  readConversationForProactive: () =>
    Promise.resolve({
      channel: "telegram",
      providerConversationId: "chat-1",
      deliveryHint: null,
    }),
}));
vi.mock("@db/services/live-handoffs", async (original) => ({
  ...(await original<typeof LiveHandoffs>()),
  openLiveHandoffOfTask: () => Promise.resolve(undefined),
  // The browser is the task's person's, as the worker's scope makes it.
  browserOwnerOf: async () => {
    const { accessScopeForUser } =
      await import("@shared/identity/access-scope");
    return {
      workspaceId: accessScopeForUser("better-auth:user-1").workspaceId,
    };
  },
  mintLiveHandoff: () => {
    seen.minted += 1;
    return Promise.resolve({ id: "handoff-1", token: "t".repeat(43) });
  },
  relinkLiveHandoff: () => {
    seen.relinked += 1;
    return Promise.resolve({ token: "n".repeat(43) });
  },
}));
// The browser the worker holds, and who the database says has it.
vi.mock("@agent/subagents/browser-agent/lib/session", () => ({
  handedBrowser: () =>
    Promise.resolve({
      port: {
        observe: () =>
          Promise.resolve({
            url: "https://shop.example/checkout?step=verify",
            title: "Checkout",
            text: "Prove you are human",
            elements: [],
            fingerprint: "0",
            signals: {
              captcha: true,
              twoFactor: false,
              login: false,
              blocked: false,
              legalNotice: false,
              canvas: false,
            },
          }),
        hold: () => {
          seen.held.push("hold");
          return Promise.resolve();
        },
        control: () => {
          seen.held.push("control");
          return Promise.resolve();
        },
      },
      ctl: { market: "us", signal: new AbortController().signal },
      scope: { userId: "user-1", workspaceId: "workspace-1" },
    }),
  browserWork: <T>(work: () => Promise<T>) => work(),
  resumeAfterAsking: () => undefined,
  updateRun: () => undefined,
}));
vi.mock("@db/services/browsers", () => ({
  browserHeldByPerson: () => Promise.resolve(false),
  setBrowserHolder: () => {
    seen.held.push("holder");
    return Promise.resolve();
  },
}));
// This market hands a check over; what is under test is only where its link could open.
vi.mock("@core/browser/handoff", async (original) => ({
  ...(await original<typeof Handoff>()),
  handoffAllowed: () => ({
    kind: "live",
    agentContinues: true,
    keepSignedIn: false,
  }),
}));

/** The modules as a server started on this address would load them. */
async function on(address: string) {
  vi.resetModules();
  vi.stubEnv("BETTER_AUTH_URL", address);
  vi.stubEnv("LIVE_TUNNEL", "");
  const offer = await import("@agent/lib/live/offer");
  const { default: handToPerson } =
    await import("@agent/subagents/browser-agent/tools/hand_to_person");
  return { offer, handToPerson };
}

async function askToHand(
  handToPerson: Awaited<ReturnType<typeof on>>["handToPerson"]
) {
  const approval = handToPerson.approval;
  if (!approval || !("request" in approval)) throw new Error("no gate");
  return approval.request({
    ...toolContextFor(),
    abortSignal: new AbortController().signal,
    toolName: "hand_to_person",
    toolInput: { session_id: "b1", site: "shop.example", reason: "captcha" },
  });
}

const opened: Interaction = {
  interactionId: "interaction-1",
  turnId: "turn-1",
  stepIndex: 0,
  status: "open",
  call: {
    callId: "call-1",
    name: "hand_to_person",
    input: { session_id: "b1", site: "shop.example", reason: "captcha" },
  },
  request: { kind: "approval", prompt: "shop.example" },
};

const worker: TaskWorkerIdentity = {
  taskId: "task-1",
  rootId: "root-1",
  attempt: 1,
  market: "us",
  channel: "telegram",
  subjectHash: "subject-1",
  traceId: "0".repeat(32),
  grantedTools: ["hand_to_person"],
};

// SAFETY: `relinkLive` reads the row's id, task, conversation and market, and hands the row only
// to the services mocked above.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The rest of a database row says nothing here.
const row = {
  id: "handoff-1",
  taskId: "task-1",
  conversationId: "conversation-1",
  market: "us",
} as LiveHandoffRow;

const thisMachine = /localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]/u;

beforeEach(() => {
  seen.sent.length = 0;
  seen.held.length = 0;
  seen.minted = 0;
  seen.relinked = 0;
  seen.moved = 0;
});

describe("the live view on a development run's address (LK6)", () => {
  it("hand_to_person refuses with the site's own link, and holds nothing for them", async () => {
    const { handToPerson } = await on("http://localhost:3000");
    const said = await askToHand(handToPerson);
    expect(said).toMatchObject({ type: "denied" });
    expect(said).toHaveProperty(
      "reason",
      expect.stringMatching(
        /^outcome: not_offered\..*at https:\/\/shop\.example, and stop\.$/u
      )
    );
    expect(JSON.stringify(said)).not.toMatch(thisMachine);
    expect(seen.held).toEqual([]);
  });

  it("the server's offer makes no token, moves nothing and sends nothing", async () => {
    const { offer } = await on("http://localhost:3000");
    // It is this question's to answer, so no words with options go out either.
    expect(await offer.offerLiveHandoff(worker, opened)).toBe(true);
    expect(seen).toMatchObject({ minted: 0, moved: 0, sent: [] });
  });

  it("a new link asked for keeps the old one, and says the step needs them on the site", async () => {
    const { offer } = await on("http://localhost:3000");
    expect(await offer.relinkLive(row)).toBe(false);
    expect(seen.relinked).toBe(0);
    expect(seen.sent).toEqual([
      {
        body: controlPlane.copy.liveView.noLink.replaceAll(
          "{{site}}",
          "shop.example"
        ),
        url: undefined,
      },
    ]);
    expect(JSON.stringify(seen.sent)).not.toMatch(thisMachine);
  });
});

describe("the live view with an address a phone can open (the control)", () => {
  it("is handed over, offered and relinked on that address", async () => {
    const { offer, handToPerson } = await on("https://assistant.example");
    expect(await askToHand(handToPerson)).toBe("user-approval");
    expect(seen.held).toEqual(["hold", "control", "holder"]);
    // A CAPTCHA asks how they want it done first (F34): no link until they pick the live view.
    expect(await offer.offerLiveHandoff(worker, opened)).toBe(true);
    expect(seen).toMatchObject({ minted: 0 });
    expect(seen.sent.map(({ url }) => url)).toEqual([undefined]);
    // SAFETY: `chooseLiveHandoff` reads the task's status, question and keys, all set here.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The rest of a task row says nothing here.
    const waiting = {
      id: "task-1",
      status: "waiting_approval",
      userId: "user-1",
      market: "us",
      conversationId: "conversation-1",
      subjectHash: "subject-1",
      traceId: "0".repeat(32),
      question: {
        interactionId: "interaction-1",
        kind: "takeover",
        prompt: "shop.example",
        options: [{ id: "live~captcha~b1", label: "Open it" }],
      },
    } as never;
    expect(
      await offer.chooseLiveHandoff(vi.fn(), waiting, "live~captcha~b1", "k")
    ).toBe(true);
    expect(await offer.relinkLive(row)).toBe(true);
    expect(seen).toMatchObject({ minted: 1, relinked: 1 });
    expect(seen.sent.map(({ url }) => url)).toEqual([
      undefined,
      `https://assistant.example/live/${"t".repeat(43)}`,
      `https://assistant.example/live/${"n".repeat(43)}`,
    ]);
  });
});
