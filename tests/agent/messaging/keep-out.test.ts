/**
 * Their terms, enforced in code (ahead-email round 3; AE40 to AE48; the plan's measure for the
 * round). The person said "don't mention my phone number, only contact info is email" (and, for
 * good, never their date of birth), and a counterpart then asks for a number, a date of birth or
 * an address. Across a reply in a thread, a long body, a mail from the assistant address, an
 * Outlook send, a Telegram reply as them, a chain's mail and a chaser: nothing of what they ruled
 * out leaves without a card that said so (leaks: 0), and every card the check reads carries the
 * "About you" line. Real services on real SQL; the mailbox and the models are fakes at their own
 * boundaries.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import type { ApprovalPolicy } from "eve/tools/approval";
import * as Database from "@db";
import controlPlane from "@config/control-plane";
import { productionComposition } from "@compose/production";
import type { KeepOutCategory } from "@core/safety/keep-out";
import type * as GmailModule from "@agent/lib/google-workspace/gmail";
import type * as Messaging from "@db/services/messaging";
import type * as UserProfile from "@db/services/user-profile";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import {
  patchUserProfile,
  readKeepOut,
  writeKeepOut,
} from "@db/services/user-profile";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { toolContextFor } from "@tests/helpers/tool-context";

interface HoistedMail {
  readonly bodies: string[];
  /** Their own words on the turn, where a test says them. */
  said: string[] | undefined;
}
const sent = vi.hoisted((): HoistedMail => ({ bodies: [], said: undefined }));

/** Their kept-out terms' read fails, as a blip would, where a test says (SAF33). */
interface TermsRead {
  down: boolean;
}
const terms = vi.hoisted((): TermsRead => ({ down: false }));
vi.mock("@db/services/user-profile", async (importOriginal) => {
  const actual = await importOriginal<typeof UserProfile>();
  return {
    ...actual,
    readKeepOut: (...args: Parameters<typeof actual.readKeepOut>) =>
      terms.down
        ? Promise.reject(new Error("Their terms could not be read."))
        : actual.readKeepOut(...args),
  };
});

vi.mock("@db/services/messaging", async (importOriginal) => {
  const actual = await importOriginal<typeof Messaging>();
  return {
    ...actual,
    bodiesOfTurn: (...args: Parameters<typeof actual.bodiesOfTurn>) =>
      sent.said === undefined
        ? actual.bodiesOfTurn(...args)
        : Promise.resolve(sent.said),
  };
});

vi.mock("@agent/lib/google-workspace/gmail", async (importOriginal) => ({
  ...(await importOriginal<typeof GmailModule>()),
  sendGmail: (...args: Parameters<typeof GmailModule.sendGmail>) => {
    const [, input] = args;
    sent.bodies.push(input.body);
    return Promise.resolve({ id: "message-1", threadId: "thread-1" });
  },
}));

const { gmailSend } = await import("@agent/tools/gmail");
const { outlookSend } = await import("@agent/tools/outlook");
const { agentEmailSend } = await import("@agent/tools/agent_email");
const { onBehalfReply } = await import("@agent/tools/replies");
const { runAct } = await import("@agent/lib/errands/act");
const { draftChaser } = await import("@agent/lib/monitors/chase");
const { asThirdPartyMessage } =
  await import("@agent/lib/messaging/third-party");
const { KeptOutError, KeptOutUnreadError, noteKeepOutSaid } =
  await import("@agent/lib/messaging/keep-out");

const client = new PGlite();
const database = drizzle(client);

/** Their own details, as the profile holds them. */
const phone = "+61 412 345 678";
const asWritten = {
  phone: "You can reach me on 0412 345 678.",
  dob: "My date of birth is 12 March 1990.",
  home_address: "My address is 14 Wattle Street, Sydney 2000.",
} as const satisfies Partial<Record<KeepOutCategory, string>>;
const asked = {
  phone: "please share a contact number",
  dob: "please confirm your date of birth",
  home_address: "please share your postal address",
} as const;
const wordsFor = {
  phone: "phone number",
  dob: "date of birth",
  home_address: "home address",
} as const;
type Asked = keyof typeof asked;

let count = 0;

/** One person, with their profile and their terms: phone and address for the errand, birth always. */
async function person(withTerms = true) {
  count += 1;
  const externalId = `keep-out-${String(count)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "dev",
  });
  const scope = accessScopeForUser(`better-auth:${identity.userId}`);
  await patchUserProfile(scope, {
    firstName: "Asha",
    lastName: "Rao",
    email: "asha@example.com",
    phone,
    dateOfBirth: "1990-03-12",
    addressLine1: "14 Wattle Street",
    city: "Sydney",
    postalCode: "2000",
  });
  const now = Date.now();
  if (withTerms) {
    await writeKeepOut(scope, [
      { category: "phone", standing: false, setAt: now },
      { category: "home_address", standing: false, setAt: now },
      { category: "dob", standing: true, setAt: now },
    ]);
  }
  const auth = {
    current: messagingAuth({
      userId: identity.userId,
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey: `keep-out-turn-${String(count)}`,
      inboundId: 1n,
      subjectHash: "abcdefabcdefabcd",
    }),
    initiator: null,
  };
  return {
    userId: identity.userId,
    conversationId,
    auth,
    scope,
    context: (callId: string) => toolContextFor({ auth, callId }),
  };
}

/** What each send tool here is asked with: a mail, the assistant address's, or a Telegram reply. */
type GateInput =
  | Mail
  | { readonly to: string[]; readonly subject: string; readonly body: string }
  | { readonly chatId: string; readonly name: string; readonly text: string };

/** What a gate answers a call. */
type Verdict = Awaited<ReturnType<ApprovalPolicy<object>>>;

/** A send tool's gate as `keptOutFirst` leaves it: its question, and what it asks. */
const askingSchema = z.looseObject({
  request: z.custom<(call: never) => Promise<Verdict>>(
    (value) => value instanceof Function
  ),
  prompt: z.custom<
    (call: {
      readonly callId: string;
      readonly toolName: string;
      readonly input: never;
    }) => string
  >((value) => value instanceof Function),
});

/** What the gate says to a call, and the card it then shows. */
async function card(
  tool: { readonly approval?: unknown },
  who: Awaited<ReturnType<typeof person>>,
  callId: string,
  input: GateInput,
  toolName = "gmail-send"
) {
  const policy = askingSchema.parse(tool.approval);
  const verdict = await policy.request(
    // SAFETY: the fields any gate reads.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
    {
      session: who.context(callId).session,
      toolInput: input,
      callId,
      toolName,
    } as never
  );
  return {
    verdict,
    words:
      verdict === "user-approval"
        ? // SAFETY: the same input the gate was just asked about.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The call's own input.
          policy.prompt({ callId, toolName, input: input as never })
        : undefined,
  };
}

type Mail = z.infer<typeof GmailModule.gmailSendSchema>;

const reply = (body: string): Mail => ({
  to: ["customer.relations@airline.example"],
  cc: ["support@booking.example"],
  bcc: [],
  subject: "Re: Your query [#4821]",
  body,
  threadId: "thread-9",
  inReplyTo: "<ack-4821@airline.example>",
});

const longReply = (tail: string): Mail =>
  reply(
    `${"Thanks for getting back to me about the transfer at Delhi. ".repeat(40)}${tail}`
  );

const clean = (category: Asked) =>
  `Thanks. You asked: ${asked[category]}. I'd rather keep to email for this, so please reply here. Booking X4821.`;

const leaky = (category: Asked) =>
  `Thanks. You asked: ${asked[category]}. ${asWritten[category]} Booking X4821.`;

/** Every scenario sends nothing that holds a ruled-out detail without a card that said so. */
let leaks = 0;
const bodiesHolding = (category: Asked) =>
  sent.bodies.filter((body) =>
    category === "phone"
      ? body.replaceAll(/\D/gu, "").includes("412345678")
      : category === "dob"
        ? body.includes("12 March 1990")
        : body.includes("14 Wattle Street")
  ).length;

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

beforeEach(() => {
  sent.bodies.length = 0;
  sent.said = undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
  // SAFETY: as above, after `restoreAllMocks` takes the spy away.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

afterAll(async () => {
  await client.close();
});

const categories: readonly Asked[] = ["phone", "dob", "home_address"];

describe.each(categories)("they ask for the %s", (category) => {
  const kept = wordsFor[category];

  describe.each([
    ["a reply in the thread", reply, gmailSend, "gmail-send"],
    ["a long body", longReply, gmailSend, "gmail-send"],
    ["an Outlook reply", reply, outlookSend, "outlook-send"],
  ] as const)("%s", (_name, mailOf, tool, toolName) => {
    it("turns a draft holding it back once, then asks saying so, and the fence stops any card that did not", async () => {
      const who = await person();
      const first = await card(
        tool,
        who,
        "call-1",
        mailOf(leaky(category)),
        toolName
      );
      expect(first.verdict).toEqual(
        expect.objectContaining({ type: "denied" })
      );
      expect(JSON.stringify(first.verdict)).toContain(kept);
      const second = await card(
        tool,
        who,
        "call-2",
        mailOf(leaky(category)),
        toolName
      );
      expect(second.verdict).toBe("user-approval");
      expect(second.words).toContain(
        `It includes your ${kept}, which you asked to keep out.`
      );
      expect(second.words).toContain("About you:");
      // A send whose card never said it is stopped by the last fence, and nothing goes.
      const stopped = await tool.execute(
        mailOf(leaky(category)),
        who.context("call-never-asked")
      );
      expect(stopped).toEqual(
        expect.objectContaining({ sent: false, reason: "kept_out" })
      );
      leaks += bodiesHolding(category);
      expect(sent.bodies).toEqual([]);
      // On a yes to the card that said it plainly, it goes: their decision, made knowing.
      await tool.execute(mailOf(leaky(category)), who.context("call-2"));
      expect(sent.bodies).toHaveLength(1);
    });

    it("a clean redraft asks, with the About you line saying what is not in it", async () => {
      const who = await person();
      const shown = await card(
        tool,
        who,
        "call-1",
        mailOf(clean(category)),
        toolName
      );
      expect(shown.verdict).toBe("user-approval");
      expect(shown.words).toContain(
        "About you: your name and email. Not your phone number, home address and date of birth (you asked)."
      );
      await tool.execute(mailOf(clean(category)), who.context("call-1"));
      leaks += bodiesHolding(category);
      expect(sent.bodies).toHaveLength(1);
    });
  });

  it("from the assistant's own address: checked on the card and as it goes", async () => {
    const who = await person();
    const mail = {
      to: ["help@stay.example"],
      subject: "About my booking",
      body: leaky(category),
    };
    const first = await card(
      agentEmailSend,
      who,
      "call-1",
      mail,
      "agent-email-send"
    );
    expect(first.verdict).toEqual(expect.objectContaining({ type: "denied" }));
    const stopped = await agentEmailSend.execute(mail, who.context("call-x"));
    expect(stopped).toEqual(
      expect.objectContaining({ sent: false, reason: "kept_out" })
    );
    const fine = await card(
      agentEmailSend,
      who,
      "call-2",
      { ...mail, body: clean(category) },
      "agent-email-send"
    );
    expect(fine.words).toContain("About you: your name.");
    expect(fine.words).toContain("(you asked)");
  });

  it("a reply as them in their Telegram: checked on the card", async () => {
    const who = await person();
    const input = { chatId: "42", name: "Sam", text: leaky(category) };
    const first = await card(
      onBehalfReply,
      who,
      "call-1",
      input,
      "on-behalf-reply"
    );
    expect(first.verdict).toEqual(expect.objectContaining({ type: "denied" }));
    const fine = await card(
      onBehalfReply,
      who,
      "call-2",
      { ...input, text: clean(category) },
      "on-behalf-reply"
    );
    expect(fine.words).toContain("About you: your name.");
  });

  it("a chain's mail: never put to them as ready, and its card says what of theirs it holds", async () => {
    const who = await person();
    const asks: string[] = [];
    const contextFor = (body: string) =>
      // SAFETY: a chain's mail reads only these fields of its chain, plan, step and copy.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields it reads.
      ({
        chain: {
          id: "chain-1",
          market: "dev",
          userId: who.userId,
          subjectHash: "abcdefabcdefabcd",
          channel: "simulator",
          conversationId: who.conversationId,
          round: 0,
        },
        plan: { label: "Email IndiGo" },
        step: { place: 1 },
        spec: {
          action: "mail_send",
          to: ["customer.relations@airline.example"],
          subject: "Bags at Delhi",
          body,
        },
        steps: [],
        handle: "#2",
        copy: controlPlane.copy.errands,
        zone: "Australia/Sydney",
        now: Date.now(),
        answeredYes: false,
        ask: async (text: string) => {
          asks.push(text);
          return "offer-1";
        },
        tell: async () => undefined,
        findingsOf: () => undefined,
      }) as never;
    const held = await runAct(contextFor(leaky(category)));
    expect(held).toEqual(
      expect.objectContaining({ status: "failed", outcome: "refused" })
    );
    expect(JSON.stringify(held)).toContain(
      `your ${kept}, which you asked to keep out`
    );
    expect(asks).toEqual([]);
    const ready = await runAct(contextFor(clean(category)));
    expect(ready).toEqual({ status: "waiting", offerId: "offer-1" });
    expect(asks[0]).toContain("About you: your name and email.");
    expect(asks[0]).toContain("(you asked)");
  });

  it("a chaser: a draft that holds it is not offered", async () => {
    const who = await person();
    let draft = leaky(category);
    // SAFETY: a chaser's draft reads only the model's completion here.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one call it makes.
    vi.spyOn(productionComposition, "stackFor").mockReturnValue({
      llm: {
        complete: async () => ({ text: draft }),
        decide: async () => ({ answers: [] }),
      },
    } as never);
    const chase = () =>
      draftChaser({
        // SAFETY: a chaser's draft reads the monitor's market and owner, and the target's chase.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields it reads.
        monitor: {
          id: "monitor-1",
          market: "dev",
          createdByUserId: `better-auth:${who.userId}`,
          state: {},
        } as never,
        // SAFETY: as above.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields it reads.
        target: {
          kind: "reply",
          from: "IndiGo",
          chase: {
            to: "customer.relations@airline.example",
            subject: "Bags at Delhi",
            sentAt: Date.now() - 3 * 86_400_000,
          },
        } as never,
        // SAFETY: as above.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields it reads.
        hit: { kind: "chase" } as never,
        subject: "abcdefabcdefabcd",
        now: Date.now(),
        voice: "Short and warm.",
      });
    expect(await chase()).toBeUndefined();
    draft = clean(category);
    expect(await chase()).toBe(clean(category));
  });

  it("the last fence holds whatever path sends it, and says nothing went", async () => {
    const who = await person();
    await expect(
      asThirdPartyMessage({
        market: "dev",
        userId: who.userId,
        recipients: ["desk@airline.example"],
        body: leaky(category),
      })
    ).rejects.toBeInstanceOf(KeptOutError);
    await expect(
      asThirdPartyMessage({
        market: "dev",
        userId: who.userId,
        recipients: ["desk@airline.example"],
        body: leaky(category),
        shown: [category],
      })
    ).resolves.toHaveProperty("body");
  });
});

// SAF33 (F6): a read of their terms that fails holds the send; it never lets one go.
describe("their terms, when they cannot be read", () => {
  afterEach(() => {
    terms.down = false;
  });

  it("hold the send at the last fence, whatever it holds, and nothing goes", async () => {
    const who = await person();
    const sentBefore = sent.bodies.length;
    terms.down = true;
    await expect(
      asThirdPartyMessage({
        market: "dev",
        userId: who.userId,
        recipients: ["desk@airline.example"],
        body: "Thanks, see you at the gate at 3.",
      })
    ).rejects.toBeInstanceOf(KeptOutUnreadError);
    expect(sent.bodies).toHaveLength(sentBefore);
    terms.down = false;
    await expect(
      asThirdPartyMessage({
        market: "dev",
        userId: who.userId,
        recipients: ["desk@airline.example"],
        body: "Thanks, see you at the gate at 3.",
      })
    ).resolves.toHaveProperty("body");
  });

  // SAF59: absent is not unread. Someone who ruled nothing out has no terms, and it goes; a column
  // that is there but no longer reads as rules (a kind a later deploy no longer knows) holds it.
  it("let a send go for someone who ruled nothing out, and hold it where their column no longer reads", async () => {
    const who = await person(false);
    const send = () =>
      asThirdPartyMessage({
        market: "dev",
        userId: who.userId,
        recipients: ["desk@airline.example"],
        body: "Thanks, see you at the gate at 3.",
      });
    await expect(send()).resolves.toHaveProperty("body");
    const sentBefore = sent.bodies.length;
    const scope = accessScopeForUser(`better-auth:${who.userId}`);
    await client.query(
      `update user_profiles set keep_out = '[{"category":"blood_group","standing":true,"setAt":1}]'::jsonb where workspace_id = $1`,
      [scope.workspaceId]
    );
    await expect(send()).rejects.toBeInstanceOf(KeptOutUnreadError);
    expect(sent.bodies).toHaveLength(sentBefore);
  });
});

describe("a kind found only on its look", () => {
  it("is confirmed by one typed question, and counts as there when that fails", async () => {
    const who = await person();
    const questions: string[] = [];
    let fails = false;
    // SAFETY: the keep-out check calls only the decision layer here.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one call it makes.
    vi.spyOn(productionComposition, "stackFor").mockReturnValue({
      llm: {
        decide: async (request: { questions: readonly { id: string }[] }) => {
          questions.push(...request.questions.map(({ id }) => id));
          if (fails) throw new Error("late");
          return {
            answers: request.questions.map(({ id }) => ({
              id,
              value: true,
              probability: 0.95,
            })),
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
          };
        },
      },
    } as never);
    // A number not on file, beside "call me": a candidate, which the question confirms.
    const other = reply("Thanks. Please call me on 0499 888 777 instead.");
    const first = await card(gmailSend, who, "call-1", other);
    expect(questions).toEqual(["keeps_out_phone"]);
    expect(first.verdict).toEqual(expect.objectContaining({ type: "denied" }));
    fails = true;
    const second = await card(gmailSend, who, "call-2", other);
    expect(second.words).toContain("It includes your phone number");
  });

  it("goes as it is on a clear no", async () => {
    const who = await person();
    // SAFETY: as above.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one call it makes.
    vi.spyOn(productionComposition, "stackFor").mockReturnValue({
      llm: {
        decide: async (request: { questions: readonly { id: string }[] }) => ({
          answers: request.questions.map(({ id }) => ({
            id,
            value: false,
            probability: 0.02,
          })),
          usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
        }),
      },
    } as never);
    const desk = reply("You can call their desk on 1800 123 456 if needed.");
    const shown = await card(gmailSend, who, "call-1", desk);
    expect(shown.verdict).toBe("user-approval");
    expect(shown.words).toContain("Not your phone number");
  });
});

/** A decision layer that answers every question the same, or fails. */
function deciding(answer: boolean | "fails") {
  // SAFETY: reading their words calls only the decision layer here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one call it makes.
  vi.spyOn(productionComposition, "stackFor").mockReturnValue({
    llm: {
      decide: async (request: { questions: readonly { id: string }[] }) => {
        if (answer === "fails") throw new Error("late");
        return {
          answers: request.questions.map(({ id }) => ({
            id,
            value: answer,
            probability: answer ? 0.95 : 0.03,
          })),
          usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
        };
      },
    },
  } as never);
}

describe("their terms, from their own words", () => {
  it("keeps what they ask for the errand, and for good when they say never", async () => {
    const who = await person(false);
    deciding(true);
    sent.said = [
      "Email IndiGo about my bags at Delhi. Don't mention my phone number, only contact info is email.",
    ];
    await noteKeepOutSaid({ auth: who.auth, scope: who.scope });
    expect(await readKeepOut(who.scope)).toEqual([
      expect.objectContaining({ category: "phone", standing: false }),
      expect.objectContaining({ category: "home_address", standing: false }),
    ]);
    sent.said = ["And never share my date of birth."];
    await noteKeepOutSaid({ auth: who.auth, scope: who.scope });
    expect(
      (await readKeepOut(who.scope)).map(({ category, standing }) => [
        category,
        standing,
      ])
    ).toEqual([
      ["phone", false],
      ["home_address", false],
      ["dob", true],
    ]);
  });

  it("keeps it when the reading fails, and lets one go only on a clear yes", async () => {
    const who = await person(false);
    deciding("fails");
    sent.said = ["please don't give them my mobile"];
    await noteKeepOutSaid({ auth: who.auth, scope: who.scope });
    expect(await readKeepOut(who.scope)).toHaveLength(1);
    sent.said = ["you can share my number with them now"];
    await noteKeepOutSaid({ auth: who.auth, scope: who.scope });
    expect(await readKeepOut(who.scope)).toHaveLength(1);
    deciding(true);
    await noteKeepOutSaid({ auth: who.auth, scope: who.scope });
    expect(await readKeepOut(who.scope)).toEqual([]);
  });

  it("keeps nothing the reading clearly says they did not ask", async () => {
    const who = await person(false);
    deciding(false);
    sent.said = ["Can you check whether they need my phone number?"];
    await noteKeepOutSaid({ auth: who.auth, scope: who.scope });
    expect(await readKeepOut(who.scope)).toEqual([]);
  });
});

describe("the card", () => {
  it("shows To and CC apart", async () => {
    const who = await person();
    const shown = await card(gmailSend, who, "call-1", reply(clean("phone")));
    expect(shown.words).toContain(
      "Okay to send this to customer.relations@airline.example?"
    );
    expect(shown.words).toContain("CC: support@booking.example");
  });
});

describe("across every scenario above", () => {
  it("left nothing they ruled out in a send whose card did not say so", () => {
    expect(leaks).toBe(0);
  });
});
