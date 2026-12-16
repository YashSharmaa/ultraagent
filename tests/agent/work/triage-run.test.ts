/**
 * "What needs me" over their unread mail, through the real run: their mailbox read as the run reads
 * it, every thread asked the real seeds' questions, the answers read by the real table and the card
 * kept (decisions SXS3-7 and SXS3-8; acceptance test 16). The mailbox,
 * the decision layer and the card's store are stood in for; made-up mail close to the run's own.
 *
 * Before: the read took every message in the inbox, read or not, so "go through my unread email"
 * could only be answered about all of it, and the table listed people and bills alone, so the
 * three things that needed them (a renewal to approve, a purchase turned into instalments, a
 * failed check) could never be on the card: "Nothing needs you".
 */
import type { ToolContext } from "eve/tools";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Client from "@agent/lib/google-workspace/client";
import type * as Attributes from "@agent/lib/messaging/attributes";
import type * as Work from "@db/services/work";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import type { Ctl } from "@core/ports/common";
import type { ConnectorAccess } from "@core/ports/connector";
import type { DecideAnswer, DecideRequest } from "@core/ports/llm";
import type { MailMessageSummary, MailPort } from "@core/ports/mail";
import { questionWords } from "@core/ports/llm";
import { toolContextFor } from "@tests/helpers/tool-context";
import { seedPrompts } from "@tests/helpers/prompts";

interface World {
  readonly searches: { readonly text: string }[];
  provider: "google" | "microsoft";
  /** The card as the run kept it. */
  kept: object | undefined;
}
const world = vi.hoisted((): World => ({
  searches: [],
  provider: "google",
  kept: undefined,
}));

/** One made-up mail as a search hands it over, `minutes` before the run's morning. */
function message(
  id: string,
  from: string,
  subject: string,
  snippet: string,
  unread: boolean,
  minutes: number
): MailMessageSummary {
  return {
    id,
    threadId: `t-${id}`,
    from,
    to: "owner@example.com",
    subject,
    date: new Date(
      Date.parse("2026-11-26T08:00:00Z") - minutes * 60_000
    ).toUTCString(),
    messageId: undefined,
    snippet,
    labels: unread ? ["INBOX", "UNREAD"] : ["INBOX"],
  };
}

/**
 * The run's own three, and the ordinary mail around them. Read by the stand-in mailbox only when
 * it is searched, long after this is set.
 */
const mailbox: readonly MailMessageSummary[] = [
  message(
    "1",
    "Cloudly <no-reply@cloudly.example>",
    "Your Ultra plan renews on 3 Dec",
    "Your Ultra plan renews on 3 Dec for $236. As the amount is above ₹15,000, your bank will send you an approval link. Approve it, or your access will pause.",
    true,
    10
  ),
  message(
    "2",
    "Card Alerts <alerts@bank.example>",
    "Purchase converted to EMI",
    "Your purchase of ₹10,828 on card XX8005 on 25 Nov has been converted to EMI as per your request. If you did not ask for this, call us.",
    true,
    20
  ),
  message(
    "3",
    "Code Host <notifications@codehost.example>",
    "[acme/app] Security scans failed",
    "The Security scans check failed on pull request #136 in acme/app.",
    true,
    30
  ),
  message(
    "4",
    "Shine Jobs <alerts@jobs.example>",
    "You are a Top Applicant!",
    "BluePeak Talent is hiring an analyst. Apply now with your updated résumé.",
    true,
    40
  ),
  message(
    "5",
    "Ana Gomez <ana@acme.example>",
    "PO for Thursday",
    "Can you confirm Thursday 3pm works? Please bring the PO.",
    false,
    50
  ),
];

/** Each thread's kind, as the decision layer would read it: keyed by the subject in its question. */
const kinds = new Map([
  ["Your Ultra plan renews on 3 Dec", "notice_to_act"],
  ["Purchase converted to EMI", "notice_to_act"],
  ["[acme/app] Security scans failed", "notice_to_act"],
  ["You are a Top Applicant!", "newsletter_or_marketing"],
  ["PO for Thursday", "person_writing"],
]);

function decide(request: DecideRequest) {
  const answers = request.questions.flatMap((question): DecideAnswer[] => {
    const words = questionWords(question);
    const subject = /Subject: (.*)/u.exec(words.prompt)?.[1]?.trim() ?? "";
    const which = question.id.split("_").at(-1);
    if (which === "kind") {
      return [
        { id: question.id, value: kinds.get(subject) ?? "person_writing" },
      ];
    }
    if (which === "waits") {
      return [
        {
          id: question.id,
          value: true,
          probability: subject === "PO for Thursday" ? 0.93 : 0.2,
        },
      ];
    }
    if (which === "why") {
      return [{ id: question.id, value: "sentence_1" }];
    }
    return [{ id: question.id, value: false, probability: 0.02 }];
  });
  return Promise.resolve({
    answers,
    usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
  });
}

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/messaging", () => ({
  zoneFactsOf: () => Promise.resolve(undefined),
}));
vi.mock("@db/services/work", () => ({
  createWorkCard: (input: Parameters<typeof Work.createWorkCard>[0]) => {
    world.kept = input.card("tag12345");
    return Promise.resolve({
      id: "card-1",
      conversationId: "conversation-1",
      tag: "tag12345",
    });
  },
}));
vi.mock("@agent/lib/work/cards", () => ({
  showWorkCard: () => Promise.resolve("held"),
}));
vi.mock("@agent/lib/messaging/trace", () => ({ logFailure: () => undefined }));
vi.mock("@agent/lib/principal-scope", () => ({
  scopeFromPrincipal: () => ({ userId: "user-1", workspaceId: undefined }),
}));
vi.mock("@agent/lib/messaging/attributes", async (importOriginal) => ({
  ...(await importOriginal<typeof Attributes>()),
  turnAttributes: () => ({
    conversationId: "conversation-1",
    turnKey: "turn-1",
    market: "us",
    subjectHash: "subject-1",
    channel: "telegram",
    threadTo: undefined,
  }),
}));
vi.mock("@agent/lib/registry/turn", () => ({
  turnPrompts: () => Promise.resolve(seedPrompts),
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: { llm: { decide } },
      ctl: (signal: AbortSignal) => ({ market: "us", signal }),
      routing: { turnKey: "turn-1", market: "us" },
    }),
}));
vi.mock("@agent/lib/google-workspace/client", () => ({
  connectionOwner: () => "user-1",
  withConnectedAccount: <T>(
    _context: Parameters<typeof Client.withConnectedAccount>[0],
    _provider: string,
    _port: string,
    _ability: string,
    run: (
      stack: { readonly mail: Pick<MailPort, "search"> },
      access: ConnectorAccess,
      ctl: Ctl
    ) => Promise<T>
  ) =>
    run(
      {
        mail: {
          search: (query: { readonly text: string }) => {
            world.searches.push({ text: query.text });
            if (/in:sent/u.test(query.text)) return Promise.resolve([]);
            // Gmail's own is:unread, as the mailbox reads it; Outlook's listing holds all of it.
            const unreadOnly =
              world.provider === "google" && /\bis:unread\b/u.test(query.text);
            const listed: MailMessageSummary[] = mailbox.filter(
              (mail) => !unreadOnly || mail.labels.includes("UNREAD")
            );
            // One page: the run reads on only past a full page.
            return Promise.resolve(Object.assign(listed, { more: false }));
          },
        },
      },
      { accessToken: "made-up-token" },
      { market: "us", signal: new AbortController().signal }
    ),
}));

const { runTriage } = await import("@agent/lib/work/triage");

/** A person's own turn: the run reads only that they are a user, and their scope is stood in for. */
const auth: ToolContext["session"]["auth"] = {
  current: messagingAuth({
    userId: "user-1",
    channel: "telegram",
    conversationId: "conversation-1",
    conversation: { channel: "telegram", conversationId: "42" },
    market: "us",
    route: "tools",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "subject-1",
  }),
  initiator: null,
};
const context = toolContextFor({ auth });

const since = Date.parse("2026-11-23T08:00:00Z");

beforeEach(() => {
  world.searches.length = 0;
  world.kept = undefined;
  world.provider = "google";
});

describe("what needs them in their unread mail (SXS3-7, SXS3-8)", () => {
  it("asks the mailbox for their unread mail alone, and the card says so", async () => {
    const run = await runTriage(context, {
      provider: "google",
      since,
      most: 200,
      unreadOnly: true,
    });
    expect(world.searches[0]?.text).toMatch(/^in:inbox is:unread after:\d+$/u);
    expect(run.card.read).toBe(4);
    expect(run.card.unreadOnly).toBe(true);
    expect(world.kept).toMatchObject({ unreadOnly: true, read: 4 });
  });

  it("puts the run's three notices on the card, and counts the job alert", async () => {
    const run = await runTriage(context, {
      provider: "google",
      since,
      most: 200,
      unreadOnly: true,
    });
    expect(run.card.rows.map((row) => [row.who, row.notice])).toEqual([
      ["Cloudly", true],
      ["Card Alerts", true],
      ["Code Host", true],
    ]);
    expect(run.card.counts.newsletter).toBe(1);
    expect(run.shown).toBe("held");
  });

  it("reads all of the inbox where they did not say unread, as before", async () => {
    const run = await runTriage(context, {
      provider: "google",
      since,
      most: 200,
    });
    expect(world.searches[0]?.text).toMatch(/^in:inbox after:\d+$/u);
    expect(run.card.read).toBe(5);
    expect(run.card.unreadOnly).toBe(false);
    expect(run.card.rows.map((row) => row.who)).toContain("Ana Gomez");
  });

  it("keeps Outlook's listing to its unread mail where they said unread", async () => {
    world.provider = "microsoft";
    const run = await runTriage(context, {
      provider: "microsoft",
      since,
      most: 200,
      unreadOnly: true,
    });
    expect(run.card.read).toBe(4);
    expect(run.card.rows.map((row) => row.who)).not.toContain("Ana Gomez");
  });
});
