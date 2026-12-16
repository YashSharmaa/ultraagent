/**
 * What reaches someone who is not the person. It goes through the mail tool as the framework gets
 * it, on real SQL, because what it reads and writes is keyed on an account, and the tool holds
 * a principal. What it adds comes from config, which is the point of Korea's label: nothing about
 * it is written into the code that puts it there.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as Database from "@db";
import controlPlane from "@config/control-plane";
import { noticeText } from "@core/turn/entry";
import type { z } from "zod";
import type * as GmailModule from "@agent/lib/google-workspace/gmail";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { thirdPartyContacts } from "@db/schema/third-party";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { toolContextFor } from "@tests/helpers/tool-context";

interface HoistedMail {
  readonly bodies: string[];
  failing: boolean;
}
const sent = vi.hoisted((): HoistedMail => ({ bodies: [], failing: false }));

vi.mock("@agent/lib/google-workspace/gmail", async (importOriginal) => ({
  ...(await importOriginal<typeof GmailModule>()),
  sendGmail: (...args: Parameters<typeof GmailModule.sendGmail>) => {
    const [, input] = args;
    if (sent.failing) return Promise.reject(new Error("Gmail said no."));
    sent.bodies.push(input.body);
    return Promise.resolve({ id: "message-1", threadId: "thread-1" });
  },
}));

const { gmailSend } = await import("@agent/tools/gmail");

const client = new PGlite();
const database = drizzle(client);

let count = 0;

async function inASession(market: string) {
  count += 1;
  const externalId = `person-${String(count)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market,
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market,
  });
  return {
    userId: identity.userId,
    context: toolContextFor({
      auth: {
        current: messagingAuth({
          userId: identity.userId,
          channel: "simulator",
          conversationId,
          conversation: { channel: "simulator", conversationId: "thread" },
          market,
          route: "tools",
          turnKey: `turn-${String(count)}`,
          inboundId: 1n,
          subjectHash: "abcdefabcdefabcd",
        }),
        initiator: null,
      },
    }),
  };
}

const mail = (
  to: string,
  body = "See you at 7."
): z.infer<typeof GmailModule.gmailSendSchema> => ({
  to: [to],
  cc: [],
  bcc: [],
  subject: "Friday",
  body,
});

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

beforeEach(() => {
  sent.bodies.length = 0;
  sent.failing = false;
});

afterAll(async () => {
  await client.close();
});

describe("mail to someone who is not the person", () => {
  it("says who it comes from the first time, and not after that", async () => {
    const { context } = await inASession("dev");
    await gmailSend.execute(mail("sam@example.com"), context);
    await gmailSend.execute(mail("SAM@example.com "), context);
    await gmailSend.execute(mail("alex@example.com"), context);
    const [first, second, other] = sent.bodies;
    expect(first?.endsWith("See you at 7.")).toBe(true);
    expect(first).toContain("AI");
    expect(first).not.toBe("See you at 7.");
    expect(second).toBe("See you at 7.");
    expect(other).toBe(first);
  });

  it("keeps a keyed hash of who, and not their address", async () => {
    const { context, userId } = await inASession("dev");
    await gmailSend.execute(mail("sam@example.com"), context);
    const rows = await database
      .select()
      .from(thirdPartyContacts)
      .where(eq(thirdPartyContacts.userId, userId));
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("sam@example.com");
  });

  it("is someone else's first message when someone else sends it", async () => {
    const one = await inASession("dev");
    const two = await inASession("dev");
    await gmailSend.execute(mail("sam@example.com"), one.context);
    await gmailSend.execute(mail("sam@example.com"), two.context);
    expect(sent.bodies[1]).toBe(sent.bodies[0]);
    expect(sent.bodies[1]).not.toBe("See you at 7.");
  });

  it("has not told anyone until it has gone, so a failed send still says who it is from next time", async () => {
    const { context, userId } = await inASession("dev");
    sent.failing = true;
    await expect(
      gmailSend.execute(mail("sam@example.com"), context)
    ).rejects.toThrow("Gmail said no.");
    expect(
      await database
        .select()
        .from(thirdPartyContacts)
        .where(eq(thirdPartyContacts.userId, userId))
    ).toEqual([]);
    sent.failing = false;
    await gmailSend.execute(mail("sam@example.com"), context);
    expect(sent.bodies[0]).toContain("AI");
    expect(sent.bodies[0]).not.toBe("See you at 7.");
  });

  it("introduces itself when anyone on the message has not heard from it, and tells them all", async () => {
    const { context, userId } = await inASession("dev");
    await gmailSend.execute(mail("sam@example.com"), context);
    await gmailSend.execute(
      { ...mail("sam@example.com"), cc: ["alex@example.com"] },
      context
    );
    expect(sent.bodies[1]).not.toBe("See you at 7.");
    await gmailSend.execute(
      { ...mail("alex@example.com"), cc: ["sam@example.com"] },
      context
    );
    expect(sent.bodies[2]).toBe("See you at 7.");
    expect(
      await database
        .select()
        .from(thirdPartyContacts)
        .where(eq(thirdPartyContacts.userId, userId))
    ).toHaveLength(2);
  });

  describe("the question it asks first", () => {
    const asked = (input: ReturnType<typeof mail>) => {
      const { approval } = gmailSend;
      if (!approval || !("prompt" in approval) || !approval.prompt) {
        throw new Error("Mail asks nothing.");
      }
      return approval.prompt({
        callId: "call-1",
        toolName: "gmail-send",
        input,
      });
    };

    it("shows who it goes to, what it says and that the first one says what wrote it", () => {
      const words = asked({
        ...mail("sam@example.com", "We owe you four hundred dollars."),
        bcc: ["hidden@example.com"],
      });
      expect(words).toContain("sam@example.com");
      expect(words).toContain("hidden@example.com");
      expect(words).toContain("Friday");
      expect(words).toContain("We owe you four hundred dollars.");
      expect(words).toContain(controlPlane.copy.thirdPartyAsk.opensWith);
    });

    it("says how much more there is, when it cannot show all of it", () => {
      const words = asked(mail("sam@example.com", "x".repeat(1700)));
      expect(words).toContain("x".repeat(1500));
      expect(words).not.toContain("x".repeat(1501));
      expect(words).toContain("200 more characters");
    });
  });

  it("asks every time, because it goes out as them", async () => {
    const { context } = await inASession("dev");
    const { approval } = gmailSend;
    if (!approval || !("request" in approval)) {
      throw new Error("Mail has no approval.");
    }
    // SAFETY: this policy reads nothing of it, and these are the fields any gate reads.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The two fields a gate reads.
    const asked = await approval.request({
      session: context.session,
      toolInput: mail("sam@example.com"),
    } as never);
    expect(asked).toBe("user-approval");
    expect(sent.bodies).toEqual([]);
  });
});

describe("a market's own mark on whatever leaves the service", () => {
  const korea = controlPlane.markets.kr?.notices;

  it("is Korea's, in config, and no other market's", () => {
    expect(korea?.outputLabel).toBeTruthy();
    const others = Object.entries(controlPlane.markets).filter(
      ([id, market]) => id !== "kr" && market.notices.outputLabel
    );
    expect(others).toEqual([]);
  });

  it("goes on every message, not only the first", async () => {
    const { context } = await inASession("kr");
    await gmailSend.execute(mail("sam@example.com"), context);
    await gmailSend.execute(mail("sam@example.com"), context);
    const label = korea?.outputLabel ?? "";
    expect(label).not.toBe("");
    expect(sent.bodies[0]).toContain(label);
    expect(sent.bodies[1]).toContain(label);
    expect(sent.bodies[1]).toContain("See you at 7.");
  });

  it("says who it comes from in that market's words", async () => {
    const { context } = await inASession("kr");
    await gmailSend.execute(mail("sam@example.com"), context);
    expect(sent.bodies[0]).toContain(
      noticeText(controlPlane, "thirdPartyNoName", "kr")
    );
    expect(korea?.thirdPartyNoName).toBeTruthy();
  });

  it("is not there anywhere else", async () => {
    const { context } = await inASession("dev");
    await gmailSend.execute(mail("sam@example.com"), context);
    await gmailSend.execute(mail("sam@example.com"), context);
    expect(sent.bodies[1]).toBe("See you at 7.");
  });
});
