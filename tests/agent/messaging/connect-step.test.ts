/**
 * The last step of a connection, said (the founders' test of 2026-11-23; decisions CK1 to CK4 and
 * CK7 to CK12), on real SQL (PGlite with the tree's migrations). With a Google link of theirs open,
 * "i have connected" and a screenshot of our code page each get the one step left, never "don't
 * share it here" and never "type the code" (CK7); the same in Hindi and Spanish; a bank's code in a
 * picture, our page with no link open, and any other message get nothing here, so the model answers
 * as before; a link pressed and still signing in is said to be in progress, for Google and for an
 * app (CK9); a lapsed link says so and how to get a fresh one; someone else who pressed this
 * person's link and signed in as themselves is named, masked, with nothing to tap and nothing to
 * say, since the code runs out by itself (CK20); a refused key and one the vendor could not check
 * are each said as they are (CK21), and an app's key link as used (CK22); and the code itself is
 * still taken only from the chat its link was made for, once. The question layer is a fake that
 * answers as a reader would, by what it is shown. Made-up people and codes only.
 */
import { conversationParts } from "@tests/helpers/registered-text";
import { randomUUID } from "node:crypto";
import type * as EveChannels from "eve/channels";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { eq } from "drizzle-orm";
import controlPlane from "@config/control-plane";
import * as Database from "@db";
import { appConnectAttempts, appConnections } from "@db/schema/app-connections";
import { linkConfirmations } from "@db/schema/confirmations";
import { connectorAccounts, connectorAttempts } from "@db/schema/connectors";
import {
  codeIn,
  confirmByCode,
  holdForConfirmation,
  shownCode,
} from "@db/services/confirmations";
import { createAppAttempt } from "@db/services/app-connections";
import {
  createConnectAttempt,
  finishConnectAttempt,
  holdConnectorGrant,
  openConnectAttempt,
} from "@db/services/connectors";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { PortError } from "@core/ports/common";
import type { DecideRequest } from "@core/ports/llm";
import { connectStep } from "@core/turn/questions";
import { applyTreeSchema } from "../../helpers/living-world";
import { seedRegistry } from "@tests/helpers/prompts";

const asked = vi.hoisted(() => {
  const requests: DecideRequest[] = [];
  return { requests };
});
/** The bot's link, as the door answers it; undefined is a door that does not answer in time. */
const door = vi.hoisted(() => ({
  // One to begin with, typed as one that may not be there.
  bot: ["https://t.me/assistant_test_bot"].at(0),
}));
/**
 * What the key vendors answer: a key provider's refuses every key unless a test makes it fail to
 * answer at all (CK21); an app's key goes to `appKey`, which a test settles when it chooses (CK22).
 */
interface VendorAnswers {
  /** The code a key provider's vendor fails every key with. */
  keyFails: string;
  /** The connection service's answer to an app's key, where a test holds it. */
  appKey: (() => Promise<never>) | undefined;
  /** A catalogue read that names nobody is refused, as the gate at `internal` refuses one (FIXAPPS1). */
  namesSomeone: boolean;
}
const vendor = vi.hoisted(() => {
  const answers: VendorAnswers = {
    keyFails: "connector.unauthorized",
    appKey: undefined,
    namesSomeone: false,
  };
  return answers;
});

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  const { PortError: VendorError } = await import("@core/ports/common");
  return {
    productionComposition: {
      // The real registry on its deployed seeds: the questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane }) },
      // A key provider's vendor, which refuses every key it is given (CK15), or cannot be
      // reached (CK21); and the connection service, which asks one field for an app's key (CK22).
      stackFor: () => ({
        connectorFor: () => ({
          acceptKey: () =>
            Promise.reject(new VendorError(vendor.keyFails, "Not taken.")),
        }),
        apps: {
          listApps: (appsCtl: { readonly correlationHash?: string }) =>
            vendor.namesSomeone && appsCtl.correlationHash === undefined
              ? Promise.reject(
                  new VendorError("apps.policy_refused", "Nobody named.")
                )
              : Promise.resolve([{ app: "airtable", name: "Airtable" }]),
          keyFields: () =>
            Promise.resolve([
              { name: "api_key", label: "Key", secret: true, required: true },
            ]),
          connectWithKey: () =>
            vendor.appKey === undefined
              ? Promise.reject(new VendorError("apps.reconnect", "Refused."))
              : vendor.appKey(),
        },
      }),
    },
  };
});
vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  // The channel value hides its parts. A test needs to call them.
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@compose/door", () => ({
  openDoor: () =>
    Promise.resolve({ reachLink: () => Promise.resolve(door.bot) }),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: () => undefined,
  logFailure: () => undefined,
  newTraceId: () => "trace-connect-step",
  traceMetric: () => undefined,
}));

const client = new PGlite();
const database = drizzle(client);
const { answerConnectStep } = await import("@agent/lib/messaging/connect-step");
const { default: connectChannel } = await import("@agent/channels/connect");

interface CapturedDefinition {
  readonly routes: readonly {
    readonly path: string;
    readonly method: string;
    handler(
      request: Request,
      context: { params: Record<string, string> }
    ): Promise<Response>;
  }[];
}
// SAFETY: `defineChannel` is mocked above to return its definition unchanged, and these are the
// parts of that definition a channel hands to the framework.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const { routes } = connectChannel as unknown as CapturedDefinition;

/** A key typed on a key page and posted, as the page's form posts it (IV3, CMCMPCONN3). */
function postKey(token: string, path = "/connect/key/:token") {
  const route = routes.find(
    (one) => one.path === path && one.method === "POST"
  );
  if (!route) throw new Error("No key route.");
  return route.handler(
    new Request(`https://example.com${path.replace(":token", token)}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        key: "lin_made_up_key_0123456789",
        api_key: "made_up_app_key_0123456789",
      }),
    }),
    { params: { token } }
  );
}

/** A screenshot of our own "One more step" page, and one of a bank's text with its code. */
const ourPage = new Uint8Array([137, 80, 78, 71, 1, 1, 1]);
const bankText = new Uint8Array([137, 80, 78, 71, 2, 2, 2]);

/** What a reader would say each message means: that they finished connecting, or not. */
const finishing = new Set([
  "i have connected",
  "maine connect kar diya",
  "मैंने कनेक्ट कर दिया",
  "ya lo conecté",
]);

const stateSchema = z.object({ message: z.string() });

const sameBytes = (one: Uint8Array, other: Uint8Array) =>
  one.length === other.length && one.every((byte, at) => byte === other[at]);

/**
 * The question layer, answering as a person shown the same state would: our page is our page, a
 * bank's text is not, and only words that say they finished say so. Every request is kept.
 * SAFETY: the connect step reads `llm.decide` alone, and it is here.
 */
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one member this module reads.
const stack = {
  llm: {
    decide: async (request: DecideRequest) => {
      asked.requests.push(request);
      const parts = conversationParts(request.input);
      const image = parts.find((part) => part.type === "image");
      const text = parts.find((part) => part.type === "text");
      const message =
        text?.type === "text"
          ? (stateSchema.safeParse(JSON.parse(text.text)).data?.message ?? "")
          : "";
      return {
        answers: request.questions.map(({ id }) => {
          // Each question as a reader would answer it: "done" says nothing about the link not
          // working (OIB3), which `tests/agent/channels/connect-browser.test.ts` asks.
          const yes =
            id === connectStep.connectPage
              ? image?.type === "image" && sameBytes(image.bytes, ourPage)
              : id === connectStep.saysFinished &&
                finishing.has(message.toLowerCase());
          return { id, value: yes, probability: yes ? 0.94 : 0.04 };
        }),
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      };
    },
  },
} as never;
const ctl = { market: "dev", signal: new AbortController().signal };

let userId = "";

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  asked.requests.length = 0;
  door.bot = "https://t.me/assistant_test_bot";
  vendor.keyFails = "connector.unauthorized";
  vendor.appKey = undefined;
  vendor.namesSomeone = false;
  userId = await person();
});

async function person(channel: "telegram" | "simulator" = "telegram") {
  const id = `person-${randomUUID()}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel,
    externalId: id,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${id}@channel.invalid`,
  });
  await ensureConversation(database, {
    channel,
    providerConversationId: id,
    userId: identity.userId,
    market: "dev",
  });
  return identity.userId;
}

/** Signed in at Google: the page shows a code, held for this person, as `holdConnectorGrant` holds. */
const signedIn = (who = userId, at = Date.now()) =>
  holdForConfirmation(database, {
    userId: who,
    kind: "connector",
    provider: "google",
    market: "dev",
    subjectHash: "subject-connect-step",
    now: at,
  });

/** A link sent and not yet pressed, as `createConnectAttempt` makes it. */
const linkSent = (minutesLeft: number, finished?: Date, provider = "google") =>
  database.insert(connectorAttempts).values({
    linkHash: randomUUID(),
    userId,
    provider,
    subjectHash: "subject-connect-step",
    market: "dev",
    abilities: ["mail.read"],
    expiresAt: new Date(Date.now() + minutesLeft * 60_000),
    finishedAt: finished ?? null,
    createdAt: new Date(Date.now() - (10 - minutesLeft) * 60_000),
  });

const said = (
  ownWords: string,
  extra: {
    readonly photo?: Uint8Array;
    readonly channel?: "telegram" | "simulator";
  } = {}
) =>
  answerConnectStep({
    userId,
    channel: extra.channel ?? "telegram",
    ownWords,
    photo:
      extra.photo === undefined
        ? undefined
        : { bytes: extra.photo, mediaType: "image/png" },
    stack,
    ctl,
    now: new Date(),
  });

const words = controlPlane.copy.connect;
const button = words.confirmSend;

/** Words that tell someone to type, send, paste or enter a code (CK7), the button's label aside. */
const tellsToSendACode = (answer: string | undefined) => {
  const rest = (answer ?? "").replaceAll(`"${button}"`, "");
  return (
    /\b(type|send|paste|enter)\b[^.!?]*\bcodes?\b/iu.test(rest) ||
    /\b(type|send|paste|enter)\s+(it|that|this|them)\b/iu.test(rest)
  );
};

/** A grant as a vendor's sign-in returns it, for whoever signed in. */
const grantOf = (accountShown: string | undefined) => ({
  accessToken: "access-made-up",
  refreshToken: undefined,
  expiresAt: Date.now() + 3_600_000,
  abilities: ["mail.read" as const],
  organizationDomain: undefined,
  accountShown,
  accountId: `account-${randomUUID()}`,
});

/**
 * This person's link, pressed and signed in at Google by whoever has it, as the callback does: the
 * link spent, the sign-in back, and the grant held for the link's owner, this person.
 */
async function pressedAndSignedIn(accountShown: string | undefined) {
  const { token } = await createConnectAttempt({
    userId,
    provider: "google",
    subjectHash: "subject-connect-step",
    market: "dev",
    abilities: ["mail.read"],
    now: Date.now(),
  });
  const opened = await openConnectAttempt(token, new Date());
  if (!opened) throw new Error("The link did not open.");
  // Back in the browser that pressed, with the value it was given (OIB6).
  const finished = await finishConnectAttempt(
    opened.state,
    opened.browser,
    new Date()
  );
  if (finished?.userId !== userId)
    throw new Error("The sign-in did not finish.");
  return holdConnectorGrant({
    userId: finished.userId,
    provider: finished.provider,
    subjectHash: finished.subjectHash,
    market: finished.market,
    grant: grantOf(accountShown),
    now: Date.now(),
  });
}

/** A code of theirs still waits: its row is unconfirmed and within its time. */
async function stillWaits(id: string) {
  const [row] = await database
    .select()
    .from(linkConfirmations)
    .where(eq(linkConfirmations.id, id));
  return row?.confirmedAt === null && row.expiresAt.getTime() > Date.now();
}

describe("the founder's four exchanges (2026-11-23)", () => {
  it("a screenshot of the code page, with the code waiting, gets the button to tap, never 'don't share it' or 'type it'", async () => {
    const held = await signedIn();
    const answer = await said("", { photo: ourPage });
    expect(answer).toContain(`on the page you signed in on, tap "${button}"`);
    expect(answer).toContain("Google");
    expect(answer).toContain(words.stepLeft.picture);
    // The page's own code is never said back, never taken off the picture, never asked for.
    expect(answer).not.toContain(shownCode(held.code));
    expect(answer).not.toMatch(/don't share|do not share/iu);
    expect(tellsToSendACode(answer)).toBe(false);
    expect(asked.requests[0]?.family).toBe("picture");
  });

  it("'i have connected' names which step is left, not 'the final step may not be complete'", async () => {
    await signedIn();
    const answer = await said("i have connected");
    expect(answer).toContain(`"${button}"`);
    expect(answer).toMatch(/isn't connected until then/u);
    expect(answer).not.toContain(words.stepLeft.picture);
    expect(tellsToSendACode(answer)).toBe(false);
  });

  it("the page's own button sends '/start' with the code, which finishes it from this chat alone, once", async () => {
    const held = await signedIn();
    const sent = `/start LINK-${held.code}`;
    expect(codeIn(sent)).toBe(held.code);
    const elsewhere = await person();
    // Typed in another person's chat, it matches nothing of theirs and confirms nothing.
    expect(
      (
        await confirmByCode(database, {
          userId: elsewhere,
          code: held.code,
          now: new Date(),
        })
      ).outcome
    ).toBe("none");
    expect(
      (
        await confirmByCode(database, {
          userId,
          code: held.code,
          now: new Date(),
        })
      ).outcome
    ).toBe("confirmed");
    expect(
      (
        await confirmByCode(database, {
          userId,
          code: held.code,
          now: new Date(),
        })
      ).outcome
    ).toBe("none");
  });

  it("a code typed in this chat is still taken exactly as before (no change to the binding)", async () => {
    const held = await signedIn();
    expect(codeIn(shownCode(held.code))).toBe(held.code);
    expect(
      (
        await confirmByCode(database, {
          userId,
          code: held.code,
          now: new Date(),
        })
      ).outcome
    ).toBe("confirmed");
  });
});

describe("someone else pressed this person's link and signed in as themselves (CK7, CK20)", () => {
  it("the chat is never told to type or send the code, nor to say anything: the account is named, masked, and the code runs out by itself", async () => {
    const held = await pressedAndSignedIn("stranger.example@gmail.com");
    // The presser shows this person the page; this person sends the screenshot, or says done.
    const [fromPicture, fromWords] = [
      await said("", { photo: ourPage }),
      await said("i have connected"),
    ];
    expect(fromWords).toBe(
      `Almost there: on the page you signed in on, tap "${button}". Your Google account isn't connected until then. The page signed you in as s•••@gmail.com. If that isn't your account, don't tap anything, and the code runs out by itself within 10 minutes.`
    );
    for (const answer of [fromPicture, fromWords]) {
      expect(tellsToSendACode(answer)).toBe(false);
      expect(answer).toContain("don't tap anything");
      expect(answer).not.toMatch(/not me|\bsay\b|\breply\b/iu);
      expect(answer).not.toContain("stranger.example");
      expect(answer).not.toContain(shownCode(held.code));
    }
    // Nothing is connected, and nothing this chat said ended or confirmed anything: the code
    // still waits, and runs out by itself.
    expect(
      await database
        .select()
        .from(connectorAccounts)
        .where(eq(connectorAccounts.userId, userId))
    ).toEqual([]);
    expect(await stillWaits(held.id)).toBe(true);
    // "Not me" is no longer ours to answer: it goes on to the model, and asks no such question.
    expect(await said("not me")).toBeUndefined();
    expect(await stillWaits(held.id)).toBe(true);
    expect(
      asked.requests.flatMap((request) => request.questions.map(({ id }) => id))
    ).not.toContain("asks_cancel_connect");
  });

  it("where the vendor named no account, it still says not to tap anything, and nothing to say", async () => {
    await pressedAndSignedIn(undefined);
    expect(await said("i have connected")).toBe(
      `Almost there: on the page you signed in on, tap "${button}". Your Google account isn't connected until then. If you didn't sign in on that page yourself, don't tap anything, and the code runs out by itself within 10 minutes.`
    );
  });

  it("'cancel my 3pm meeting' with a code waiting goes on to the model, and the code still waits", async () => {
    const held = await signedIn();
    expect(await said("cancel my 3pm meeting")).toBeUndefined();
    expect(
      (
        await confirmByCode(database, {
          userId,
          code: held.code,
          now: new Date(),
        })
      ).outcome
    ).toBe("confirmed");
  });
});

describe("in their language", () => {
  it.each(["maine connect kar diya", "मैंने कनेक्ट कर दिया", "ya lo conecté"])(
    "%s gets the step left",
    async (message) => {
      await signedIn();
      expect(await said(message)).toContain(`"${button}"`);
    }
  );
});

describe("where the page shows no button (CK12)", () => {
  it("a chat that is not Telegram is told to finish on the page, never to type the code", async () => {
    userId = await person("simulator");
    await signedIn();
    const answer = await said("i have connected", { channel: "simulator" });
    expect(answer).not.toContain(button);
    expect(answer).toContain("finish on the page you signed in on");
    expect(tellsToSendACode(answer)).toBe(false);
  });

  it("a Telegram chat whose bot link does not answer is told the same, as the page would show no button", async () => {
    door.bot = undefined;
    await signedIn();
    const answer = await said("i have connected");
    expect(answer).not.toContain(button);
    expect(answer).toContain("finish on the page you signed in on");
  });
});

describe("where nothing of ours is waiting, or it is not about that", () => {
  it("a bank's code in a picture still goes to the model, which keeps its warning", async () => {
    await signedIn();
    expect(await said("", { photo: bankText })).toBeUndefined();
  });

  it("our page in a picture with no link of theirs open asks nothing and says nothing here", async () => {
    expect(await said("", { photo: ourPage })).toBeUndefined();
    expect(await said("i have connected")).toBeUndefined();
    expect(asked.requests).toEqual([]);
  });

  it("another person's waiting code is not this chat's link", async () => {
    await signedIn(await person());
    expect(await said("i have connected")).toBeUndefined();
    expect(asked.requests).toEqual([]);
  });

  it("anything else they ask, with a link open, goes on as before", async () => {
    await signedIn();
    expect(await said("what's on my calendar tomorrow?")).toBeUndefined();
  });

  it("a question that cannot be asked is never a yes", async () => {
    await signedIn();
    const failing = {
      llm: { decide: () => Promise.reject(new Error("unreachable")) },
    };
    expect(
      await answerConnectStep({
        userId,
        channel: "telegram",
        ownWords: "i have connected",
        // SAFETY: the connect step reads `llm.decide` alone.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one member it reads.
        stack: failing as never,
        ctl,
        now: new Date(),
      })
    ).toBeUndefined();
  });
});

describe("before the code page, while signing in, and after the link (CK9)", () => {
  it("a link not yet pressed says to open it and finish there first", async () => {
    await linkSent(8);
    const answer = await said("i have connected");
    expect(answer).toMatch(/open the link I sent/u);
    expect(answer).toContain(`"${button}"`);
    expect(tellsToSendACode(answer)).toBe(false);
  });

  it("a Google link pressed, its sign-in not back, is in progress on the page it opened, never 'open the link'", async () => {
    const { token } = await createConnectAttempt({
      userId,
      provider: "google",
      subjectHash: "subject-connect-step",
      market: "dev",
      abilities: ["mail.read"],
      now: Date.now(),
    });
    expect(await openConnectAttempt(token, new Date())).toBeDefined();
    const answer = await said("i have connected");
    expect(answer).toBe(
      'A sign-in on your Google link is still in progress: if it\'s yours, finish it on that page, or say "connect Google" for a fresh link.'
    );
  });

  it("a Google sign-in pressed longer ago than it can come back has ended", async () => {
    await database.insert(connectorAttempts).values({
      linkHash: randomUUID(),
      userId,
      provider: "google",
      subjectHash: "subject-connect-step",
      market: "dev",
      abilities: ["mail.read"],
      expiresAt: new Date(Date.now() - 5 * 60_000),
      openedAt: new Date(Date.now() - 12 * 60_000),
      createdAt: new Date(Date.now() - 15 * 60_000),
    });
    expect(await said("i have connected")).toMatch(/ran out/u);
  });

  it("an app link pressed a minute ago, its sign-in still out at the service, is in progress, not 'ran out'", async () => {
    const created = new Date(Date.now() - 2 * 60_000);
    await database.insert(appConnectAttempts).values({
      linkHash: randomUUID(),
      userId,
      subjectHash: "subject-connect-step",
      market: "dev",
      app: "notion",
      connectKind: "oauth-managed",
      expiresAt: new Date(Date.now() + 8 * 60_000),
      openedAt: new Date(Date.now() - 60_000),
      createdAt: created,
    });
    // Held from the press, its browser's cookie not yet back, as `openAppLink` holds it.
    await database.insert(appConnections).values({
      id: randomUUID(),
      userId,
      ownerRef: "owner-made-up",
      subjectHash: "subject-connect-step",
      market: "dev",
      app: "notion",
      sealedAccount: "sealed",
      connectKind: "oauth-managed",
      state: "held",
      cookieHash: "cookie-hash-made-up",
      holdUntil: new Date(Date.now() + 18 * 60_000),
      createdAt: new Date(Date.now() - 60_000),
    });
    const answer = await said("i have connected");
    // The app's name is whatever the catalog calls it; the line is said of the link (CK16).
    expect(answer).toMatch(
      /^A sign-in on your \S+ link is still in progress: if it's yours, finish it on that page/u
    );
    expect(answer).not.toMatch(/the page you opened/u);
    expect(answer).not.toMatch(/ran out/u);
  });

  it("an app link pressed whose sign-in never came back, its hold over, has ended", async () => {
    await database.insert(appConnectAttempts).values({
      linkHash: randomUUID(),
      userId,
      subjectHash: "subject-connect-step",
      market: "dev",
      app: "notion",
      connectKind: "oauth-managed",
      expiresAt: new Date(Date.now() + 8 * 60_000),
      openedAt: new Date(Date.now() - 60_000),
      createdAt: new Date(Date.now() - 2 * 60_000),
    });
    expect(await said("i have connected")).toMatch(/ran out/u);
  });

  it("a code that ran out says so, and how to get a fresh link, in the same message", async () => {
    await linkSent(-25, new Date(Date.now() - 31 * 60_000));
    await signedIn(userId, Date.now() - 30 * 60_000);
    const answer = await said("i have connected");
    expect(answer).toMatch(/ran out, was cancelled or was already used/u);
    expect(answer).toContain('Say "connect Google"');
  });

  it("a link that ended with the account connected since says nothing here", async () => {
    await linkSent(-25, new Date(Date.now() - 31 * 60_000));
    await database.insert(connectorAccounts).values({
      userId,
      provider: "google",
      subjectHash: "subject-connect-step",
      market: "dev",
      abilities: ["mail.read"],
      sealedKey: "sealed",
      sealedAccess: "sealed",
      accessExpiresAt: new Date(Date.now() + 3_600_000),
      updatedAt: new Date(),
    });
    expect(await said("i have connected")).toBeUndefined();
  });

  it("a link that ended long ago is not what they mean", async () => {
    await signedIn(userId, Date.now() - 3 * 60 * 60_000);
    expect(await said("i have connected")).toBeUndefined();
  });
});

/** A row made a while ago, so which came first is not left to the clock's last millisecond. */
const madeAgo = (id: string, minutes: number) =>
  database
    .update(linkConfirmations)
    .set({ createdAt: new Date(Date.now() - minutes * 60_000) })
    .where(eq(linkConfirmations.id, id));

/** A Linear key link of theirs, not yet pressed. */
const linearLink = () =>
  createConnectAttempt({
    userId,
    provider: "linear",
    subjectHash: "subject-connect-step",
    market: "dev",
    abilities: ["mail.read"],
    now: Date.now(),
  });

/** Their attempts, as the key page left them. */
const attemptsOf = () =>
  database
    .select()
    .from(connectorAttempts)
    .where(eq(connectorAttempts.userId, userId));

describe("a key that was refused, and one that could not be checked (CK15, CK21)", () => {
  it("ends its link where the key page refuses it, so it is never 'in progress', and says the key didn't work", async () => {
    const { token } = await linearLink();
    expect((await postKey(token)).status).toBe(401);
    const [attempt] = await attemptsOf();
    expect(attempt?.openedAt).not.toBeNull();
    expect(attempt?.finishedAt).not.toBeNull();
    expect(attempt?.keyOutcome).toBe("refused");
    expect(await said("i have connected")).toBe(
      "Your Linear account isn't connected: that key didn't work. Say \"connect Linear\" for a fresh link."
    );
  });

  it.each([
    "connector.unavailable",
    "connector.timeout",
    "connector.unsupported",
  ])(
    "a check that ended in %s never judged the key: it is said as unchecked, never 'that key didn't work'",
    async (failure) => {
      vendor.keyFails = failure;
      const { token } = await linearLink();
      // 424, not 502: the edge hides a 502 behind its own page (FIXAPPS2).
      expect((await postKey(token)).status).toBe(424);
      const [attempt] = await attemptsOf();
      expect(attempt?.finishedAt).not.toBeNull();
      expect(attempt?.keyOutcome).toBe("unchecked");
      const answer = await said("i have connected");
      expect(answer).toBe(
        'I couldn\'t check that key just now: say "connect Linear" to try again.'
      );
      expect(answer).not.toMatch(/didn't work|still being checked/u);
    }
  );

  it("a finished key attempt with no outcome kept is never said to be refused (fails closed)", async () => {
    await database.insert(connectorAttempts).values({
      linkHash: randomUUID(),
      userId,
      provider: "linear",
      subjectHash: "subject-connect-step",
      market: "dev",
      abilities: ["mail.read"],
      expiresAt: new Date(Date.now() + 8 * 60_000),
      openedAt: new Date(Date.now() - 60_000),
      finishedAt: new Date(Date.now() - 59_000),
      createdAt: new Date(Date.now() - 2 * 60_000),
    });
    expect(await said("i have connected")).not.toMatch(/didn't work/u);
  });
});

/** An app key link of theirs, not yet pressed, as `mintAppLink` makes it. */
const airtableLink = () =>
  createAppAttempt({
    userId,
    subjectHash: "subject-connect-step",
    market: "dev",
    app: "airtable",
    connectKind: "key",
    now: Date.now(),
    minutes: 10,
  });

describe("an app key link, checked and refused (CK22)", () => {
  const used =
    'Your Airtable key link has been used, and nothing from it is connected yet. If its page didn\'t show a code, say "connect Airtable" for a fresh link.';

  it("while its key is being checked, and after the service refuses it, it is said as used, never 'ran out'", async () => {
    const answer = Promise.withResolvers<never>();
    vendor.appKey = () => answer.promise;
    const { token } = await airtableLink();
    const posted = postKey(token, "/connect/apps/key/:token");
    // The press spent the link, and the service has not answered yet.
    await vi.waitFor(async () => {
      const [attempt] = await database
        .select()
        .from(appConnectAttempts)
        .where(eq(appConnectAttempts.userId, userId));
      expect(attempt?.openedAt).not.toBeNull();
    });
    const checking = await said("i have connected");
    answer.reject(new PortError("apps.reconnect", "Refused."));
    expect((await posted).status).toBe(401);
    const refused = await said("i have connected");
    expect({ checking, refused }).toEqual({ checking: used, refused: used });
  });

  it("a key the service could not take is said the same way", async () => {
    vendor.appKey = () =>
      Promise.reject(new PortError("apps.unavailable", "Down."));
    const { token } = await airtableLink();
    // 424, not 502: the edge hides a 502 behind its own page (FIXAPPS2).
    expect((await postKey(token, "/connect/apps/key/:token")).status).toBe(424);
    expect(await said("i have connected")).toBe(used);
  });

  // SXSF-14 and step F's cold check (SXSF-20): the step's line read the app's name naming nobody,
  // which the gate at `internal` refuses, so it went by its slug: "Your notion account ...".
  it("names the app by its own name where a read naming nobody is refused", async () => {
    vendor.namesSomeone = true;
    const answer = Promise.withResolvers<never>();
    vendor.appKey = () => answer.promise;
    const { token } = await airtableLink();
    const posted = postKey(token, "/connect/apps/key/:token");
    await vi.waitFor(async () => {
      const [attempt] = await database
        .select()
        .from(appConnectAttempts)
        .where(eq(appConnectAttempts.userId, userId));
      expect(attempt?.openedAt).not.toBeNull();
    });
    const checking = await said("i have connected");
    answer.reject(new PortError("apps.reconnect", "Refused."));
    await posted;
    expect(checking).toBe(used);
    expect(checking).not.toMatch(/\bairtable\b/u);
  });

  // The sweep takes an app's link once it has run out, while a code it led to can still wait: the
  // name is then read as the person writing, whose link it was (SXSF-20).
  it("names the app by its own name where its link has been swept, as the person writing", async () => {
    vendor.namesSomeone = true;
    await holdForConfirmation(database, {
      userId,
      kind: "app",
      provider: "airtable",
      market: "dev",
      subjectHash: "subject-connect-step",
      now: Date.now(),
    });
    const answer = await answerConnectStep({
      userId,
      channel: "telegram",
      ownWords: "i have connected",
      stack,
      ctl: { ...ctl, correlationHash: "subject-connect-step" },
      now: new Date(),
    });
    expect(answer).toContain(
      "Your Airtable account isn't connected until then."
    );
    expect(answer).not.toMatch(/\bairtable\b/u);
  });
});

describe("several codes waiting for one provider (CK23)", () => {
  it("names that provider once, for the newest code, with no list", async () => {
    const older = await pressedAndSignedIn("first.stranger@gmail.com");
    await madeAgo(older.id, 3);
    await pressedAndSignedIn("second.stranger@gmail.com");
    const answer = await said("i have connected");
    expect(answer).toBe(
      `Almost there: on the page you signed in on, tap "${button}". Your Google account isn't connected until then. The page signed you in as s•••@gmail.com. If that isn't your account, don't tap anything, and the code runs out by itself within 10 minutes.`
    );
    expect(answer?.match(/Google/gu)).toHaveLength(1);
  });
});

describe("a sign-in on a link someone else may have pressed (CK16)", () => {
  it("a stranger pressed this person's forwarded link and has not finished: said of the link, never 'the page you opened'", async () => {
    const { token } = await createConnectAttempt({
      userId,
      provider: "google",
      subjectHash: "subject-connect-step",
      market: "dev",
      abilities: ["mail.read"],
      now: Date.now(),
    });
    // Pressed in the stranger's browser: nothing of this person's chat or session took part.
    expect(await openConnectAttempt(token, new Date())).toBeDefined();
    const answer = await said("i have connected");
    expect(answer).toBe(
      'A sign-in on your Google link is still in progress: if it\'s yours, finish it on that page, or say "connect Google" for a fresh link.'
    );
    expect(answer).not.toMatch(/the page you opened/u);
  });
});

describe("their own newer attempt and an older waiting code (CK17)", () => {
  it("their own newer sign-in, still on Google's screen, is the step left, not a stranger's older code", async () => {
    const stranger = await pressedAndSignedIn("stranger.example@gmail.com");
    await madeAgo(stranger.id, 3);
    const { token } = await createConnectAttempt({
      userId,
      provider: "google",
      subjectHash: "subject-connect-step",
      market: "dev",
      abilities: ["mail.read"],
      now: Date.now(),
    });
    expect(await openConnectAttempt(token, new Date())).toBeDefined();
    const answer = await said("i have connected");
    expect(answer).toMatch(
      /^A sign-in on your Google link is still in progress/u
    );
    expect(answer).not.toContain("s•••@gmail.com");
  });

  it("a newer attempt that ended does not stand before the only waiting code", async () => {
    const stranger = await pressedAndSignedIn("stranger.example@gmail.com");
    await madeAgo(stranger.id, 3);
    await database.insert(connectorAttempts).values({
      linkHash: randomUUID(),
      userId,
      provider: "google",
      subjectHash: "subject-connect-step",
      market: "dev",
      abilities: ["mail.read"],
      expiresAt: new Date(Date.now() + 8 * 60_000),
      openedAt: new Date(Date.now() - 90_000),
      finishedAt: new Date(Date.now() - 60_000),
      createdAt: new Date(Date.now() - 2 * 60_000),
    });
    expect(await said("i have connected")).toContain(
      "The page signed you in as s•••@gmail.com."
    );
  });
});

describe("a key provider's link (CK18)", () => {
  it("not yet pressed, says to add the key, never to sign in", async () => {
    await linkSent(8, undefined, "linear");
    expect(await said("i have connected")).toBe(
      `Your Linear account isn't connected yet: open the link I sent, add your key there, then tap "${button}" on the page that follows.`
    );
  });
});
