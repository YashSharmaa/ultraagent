/**
 * Before the live link, the person picks how a wall gets done (F34, plan 3.13; WANTED-012 and
 * WANTED-013): a CAPTCHA or a code offers "Open it", "Skip this site" and "Send me the site
 * instead"; a login "I'll type them myself", "Use my saved login" where the vault holds one, and
 * "Send me the site instead". Nothing is minted until they pick the live view; any other pick gives
 * the browser back to the agent and refuses the hand-over with a fixed note. The database's
 * services and the chat are the boundary here, as in `no-public-address.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Interaction } from "eve/events";
import type { ScheduleToFn } from "eve/schedules";
import type * as Handoff from "@core/browser/handoff";
import type * as LiveHandoffs from "@db/services/live-handoffs";
import type { TaskWorkerIdentity } from "@agent/lib/orchestration/identity";
import type { AnswerWords } from "@agent/lib/registry/eve-words";
import { readChoiceId } from "@core/browser/handoff-choices";

const seen = vi.hoisted(() => {
  const sent: { body: string; url?: string | undefined }[] = [];
  const held: string[] = [];
  const options: { id: string; label: string }[][] = [];
  const answers: { optionId: string; text?: string | undefined }[] = [];
  const vault: { kind: string; label: string; account: string }[] = [];
  return {
    sent,
    held,
    minted: 0,
    relinked: 0,
    moved: 0,
    options,
    answers,
    vault,
  };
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
      // The browser the gate gave them, taken back for the agent on a choice that is not the view.
      stackFor: () => ({
        browser: {
          control: (_id: string, holder: string) => {
            seen.held.push(`control:${holder}`);
            return Promise.resolve();
          },
        },
      }),
    },
  };
});
vi.mock("@db/services/vault", () => ({
  listVaultItems: () => Promise.resolve(seen.vault),
}));
// The real registry on its deployed seeds, as a server with no rows reads it: the worker's note is
// worded as production words it, from its seed (registry batch 7b, PRG235). Read as each call is
// made, since every case loads the offer afresh (`vi.resetModules`), so its words are registered
// text of the registry the offer's own modules hold.
vi.mock("@agent/lib/registry/turn", () => ({
  turnPrompts: async (turn: {
    readonly turnKey?: string | undefined;
    readonly taskId?: string | undefined;
    readonly market: string;
    readonly population?: string | undefined;
  }) => {
    const { seedRegistry } = await import("@tests/helpers/prompts");
    return seedRegistry.forTurn(
      turn.turnKey ??
        (turn.taskId === undefined ? undefined : `task:${turn.taskId}`),
      { market: turn.market, population: turn.population }
    );
  },
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  // The words the worker reads, as the door made them for its channel's target (PRG235).
  answerWorker: (
    ...[, , answer]: readonly [
      ScheduleToFn,
      { readonly id: string },
      {
        readonly optionId: string;
        readonly words?: AnswerWords | undefined;
      },
    ]
  ) => {
    seen.answers.push({ optionId: answer.optionId, text: answer.words?.text });
    return Promise.resolve();
  },
  sendToWorker: () => Promise.resolve(),
  sendHandoffToWorker: () => Promise.resolve(),
}));
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: (input: {
    readonly body: string;
    readonly handoff?: { readonly url: string } | undefined;
    readonly options?: readonly { id: string; label: string }[] | undefined;
  }) => {
    seen.sent.push({ body: input.body, url: input.handoff?.url });
    if (input.options) seen.options.push([...input.options]);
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
  moveTask: (
    ...[, input]: readonly [
      object,
      {
        readonly question?:
          | { readonly options?: readonly object[] | undefined }
          | null
          | undefined;
      },
    ]
  ) => {
    seen.moved += 1;
    return Promise.resolve({
      id: "task-1",
      market: "us",
      conversationId: "conversation-1",
      subjectHash: "subject-1",
      question: input.question ?? null,
    });
  },
}));
vi.mock("@db/services/proactive", () => ({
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

async function offerOn() {
  vi.resetModules();
  vi.stubEnv("BETTER_AUTH_URL", "https://assistant.example");
  vi.stubEnv("LIVE_TUNNEL", "");
  return import("@agent/lib/live/offer");
}

function opened(reason: string): Interaction {
  return {
    interactionId: `interaction-${reason}`,
    turnId: "turn-1",
    stepIndex: 0,
    status: "open",
    call: {
      callId: "call-1",
      name: "hand_to_person",
      input: { session_id: "b1", site: "shop.example", reason },
    },
    request: { kind: "approval", prompt: "shop.example" },
  };
}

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

const to = vi.fn<ScheduleToFn>();

/** The task as it waits on the choice, with the options the offer kept on its question. */
function waiting(reason: string, options: { id: string; label: string }[]) {
  // SAFETY: `chooseLiveHandoff` reads the task's status, question and keys, all set here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The rest of a task row says nothing here.
  return {
    id: "task-1",
    status: "waiting_approval",
    userId: "user-1",
    market: "us",
    channel: "telegram",
    conversationId: "conversation-1",
    subjectHash: "subject-1",
    traceId: "0".repeat(32),
    question: {
      interactionId: `interaction-${reason}`,
      kind: "takeover",
      prompt: "shop.example",
      tool: "hand_to_person",
      options,
    },
  } as never;
}

beforeEach(() => {
  seen.sent.length = 0;
  seen.held.length = 0;
  seen.options.length = 0;
  seen.answers.length = 0;
  seen.minted = 0;
  seen.vault.length = 0;
});

/** The options the offer keeps on the question for a wall, as `handoffChoicesFor` orders them. */
function choices(reason: string, hasLogin = false) {
  const ids =
    reason === "login"
      ? ["live", ...(hasLogin ? ["saved"] : []), "site"]
      : ["live", "skip", "site"];
  return ids.map((choice) => ({
    id: `${choice}~${reason}~b1`,
    label: choice,
  }));
}

describe("the choices before the live link (F34)", () => {
  it("asks a CAPTCHA's three choices with buttons, and mints nothing until the live view", async () => {
    const offer = await offerOn();
    expect(await offer.offerLiveHandoff(worker, opened("captcha"))).toBe(true);
    expect(seen.minted).toBe(0);
    expect(seen.sent[0]?.url).toBeUndefined();
    expect(seen.sent[0]?.body.split("\n")).toEqual([
      "This needs you on shop.example. How do you want to do it?",
      "Open it",
      "Skip this site",
      "Send me the site instead",
    ]);
    expect(seen.options[0]?.map(({ label }) => label)).toEqual([
      "Open it",
      "Skip this site",
      "Send me the site instead",
    ]);
    expect(seen.options[0]?.[0]?.id).toMatch(/^t:task-1:[a-z0-9]+:0$/u);
  });

  it("offers the saved login only where the vault holds one for the site", async () => {
    const offer = await offerOn();
    await offer.offerLiveHandoff(worker, opened("login"));
    expect(seen.options[0]?.map(({ label }) => label)).toEqual([
      "I'll type them myself",
      "Send me the site instead",
    ]);
    seen.vault.push({ kind: "login", label: "shop.example", account: "me" });
    await offer.offerLiveHandoff(worker, opened("login"));
    expect(seen.options[1]?.map(({ label }) => label)).toEqual([
      "I'll type them myself",
      "Use my saved login",
      "Send me the site instead",
    ]);
  });

  it("the live view: mints and sends the link, and nothing else answers the worker", async () => {
    const offer = await offerOn();
    const options = choices("login");
    expect(
      await offer.chooseLiveHandoff(
        to,
        waiting("login", options),
        options[0]?.id ?? "",
        "k1"
      )
    ).toBe(true);
    expect(seen.minted).toBe(1);
    expect(seen.sent.map(({ url }) => url)).toEqual([
      `https://assistant.example/live/${"t".repeat(43)}`,
    ]);
    expect(seen.answers).toEqual([]);
    expect(readChoiceId(options[0]?.id ?? "")).toEqual({
      choice: "live",
      reason: "login",
      sessionId: "b1",
    });
  });

  it("send me the site: the browser is the agent's again, the link goes, and the worker stops", async () => {
    const offer = await offerOn();
    const options = choices("captcha");
    await offer.chooseLiveHandoff(
      to,
      waiting("captcha", options),
      options[2]?.id ?? "",
      "k2"
    );
    expect(seen.minted).toBe(0);
    expect(seen.held).toEqual(["control:agent", "holder"]);
    expect(seen.sent.map(({ body }) => body)).toEqual([
      "Here's shop.example to do it there yourself: https://shop.example/",
    ]);
    expect(seen.answers.map(({ optionId }) => optionId)).toEqual(["deny"]);
    expect(seen.answers[0]?.text).toMatch(/^outcome: sent_site\..*and stop\./u);
  });

  it("use my saved login and skip this site: refused with the note that says what next", async () => {
    const offer = await offerOn();
    const login = choices("login", true);
    await offer.chooseLiveHandoff(
      to,
      waiting("login", login),
      login[1]?.id ?? "",
      "k3"
    );
    const captcha = choices("captcha");
    await offer.chooseLiveHandoff(
      to,
      waiting("captcha", captcha),
      captcha[1]?.id ?? "",
      "k4"
    );
    expect(seen.minted).toBe(0);
    expect(seen.answers.map(({ text }) => text?.split(".")[0])).toEqual([
      "outcome: use_saved_login",
      "outcome: skipped_site",
    ]);
    expect(seen.answers[0]?.text).toContain("fill_from_vault");
    // A pick that is not one of the question's own is no answer.
    expect(
      await offer.chooseLiveHandoff(
        to,
        waiting("captcha", captcha),
        "live~login~other",
        "k5"
      )
    ).toBe(false);
  });
});

describe("a choice's id keeps the browser session's own id whole (F34, the e2e-live run)", () => {
  it("reads back a session id that holds the mark itself, as local-chromium's do", () => {
    const sessionId = "local-chromium~802ef4ac-8ea3-474f-8fd8-7e2ef7745742";
    expect(readChoiceId(`live~captcha~${sessionId}`)).toEqual({
      choice: "live",
      reason: "captcha",
      sessionId,
    });
    expect(readChoiceId("live~captcha~")).toBeUndefined();
    expect(readChoiceId("pay~captcha~b1")).toBeUndefined();
    expect(readChoiceId("live~nothing~b1")).toBeUndefined();
  });
});
