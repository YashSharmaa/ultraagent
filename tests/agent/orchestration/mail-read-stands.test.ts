/**
 * A fact from their own mail stands as read (decision SXS3-13; the acceptance run of 2026-11-26,
 * scenario 16). A worker's mail read went on its record as a `tool_result`, which the lead never
 * counts as something read, so every part of the inbox job's answer could at best be said with the
 * doubt marker: "What could I reply to the recruiter (I couldn't double-check this one a second
 * way): ...", or as "What needs attention first: I couldn't find this in what I read." Here the
 * read goes through `asConnectorRead` as a worker's would, its record is taken as it was written,
 * and the lead is settled on it. Made-up mail; a stand-in screen that passes everything.
 */
import { describe, expect, it, vi } from "vitest";
import type * as Screen from "@agent/lib/messaging/screen";
import type * as Worker from "@agent/lib/orchestration/worker";
import type { JsonValue } from "@core/control-plane/types";
import { evidenceKindSchema } from "@core/orchestration/report";
import type { EvidenceItem, WorkerReport } from "@core/orchestration/report";
import { leadLines, settleLead } from "@core/orchestration/pick";
import { toolContextFor } from "@tests/helpers/tool-context";
import { leadWordsFor } from "@tests/helpers/lead-words";

type Recorded = Parameters<typeof Worker.recordEvidence>[1];

interface Records {
  readonly items: Recorded[];
}
const recorded = vi.hoisted((): Records => ({ items: [] }));

vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: (
    _context: Parameters<typeof Worker.recordEvidence>[0],
    item: Recorded
  ) => {
    recorded.items.push(item);
    return Promise.resolve(`e${String(recorded.items.length)}`);
  },
}));
vi.mock("@agent/lib/messaging/screen", () => ({
  screenedJson: (
    _context: Parameters<typeof Screen.screenedJson>[0],
    value: JsonValue
  ) =>
    Promise.resolve({
      value,
      read: { text: JSON.stringify(value), status: "clean" },
    }),
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  noteConnectorRead: () => Promise.resolve(),
  noteIfSmuggled: () => undefined,
}));
vi.mock("@agent/lib/schedules/identity", () => ({
  scheduledRunIdentity: () => undefined,
}));
vi.mock("@db/services/scheduled-agent-run-reads", () => ({
  noteScheduledRunTool: () => Promise.resolve(),
}));

const { asConnectorRead } = await import("@agent/lib/google-workspace/read");

/** Row ANA1's words, as the lead prints them. */
const words = leadWordsFor({
  pickLead: "My pick: {{choice}}.",
  pickDoubt: "I couldn't double-check this part a second way: {{doubt}}",
  pickUnsettled:
    "I haven't named a pick, because nothing I found backs one over the others.",
  partNotFound: "{{part}}: I couldn't find this in what I read.",
  partDoubt:
    "{{part}} (I couldn't double-check this one a second way): {{answer}}",
  partAdvice: "{{part}} (my suggestion): {{answer}}",
  // A ranking's words (OWN4), as the copy has them.
  rankingLead: "Where I'd start, best first:",
  rankingItem: "{{n}}. {{option}}: {{reason}}",
  rankingItemDoubt:
    "{{n}}. {{option}} (I couldn't double-check this one a second way): {{reason}}",
  rankingRow: "{{n}}. {{line}} {{reason}}",
  rankingSkip: "I'd skip {{option}}: {{reason}}",
  rankingSkipDoubt:
    "I'd skip {{option}} (I couldn't double-check this one a second way): {{reason}}",
  caveatLine: "One thing I couldn't see: {{caveat}}",
  planLead: "Here's what I'd do: {{recommendation}}",
  planSteps: "The plan, step by step:",
  planStep: "{{n}}. {{step}}",
  adviceLead:
    "These are my own suggestions, from what I read and what you told me:",
});

const renewal =
  "Cloudly renews your plan on 3 Dec for $236, and your bank will send an approval link.";
const recruiter =
  "BluePeak Talent asks for an updated résumé by Friday for the analyst role.";

const mailbox = {
  messages: [
    {
      id: "19b0001",
      threadId: "19b0001",
      from: "Cloudly Billing <billing@cloudly.example>",
      subject: "Your plan renews on 3 Dec",
      date: "Wed, 26 Nov 2026 08:10:00 +0000",
      snippet: `${renewal} Approve it when it comes, or access pauses.`,
      labels: ["INBOX", "UNREAD"],
    },
    {
      id: "19b0002",
      threadId: "19b0002",
      from: "BluePeak Talent <alerts@jobs.bluepeak.example>",
      subject: "You are a top applicant",
      date: "Wed, 26 Nov 2026 07:40:00 +0000",
      snippet: `${recruiter} Reply with your résumé attached.`,
      labels: ["INBOX", "UNREAD"],
    },
  ],
};

/** A worker's mail search, read through the connector boundary as a job's tool reads it. */
async function workerReadsMail(): Promise<EvidenceItem> {
  recorded.items.length = 0;
  await asConnectorRead(
    toolContextFor({ toolName: "gmail-search" }),
    JSON.stringify(mailbox),
    {
      issued: mailbox.messages.flatMap(({ id, threadId }) => [id, threadId]),
      senders: mailbox.messages.map(({ from }) => from),
    }
  );
  const [item] = recorded.items;
  if (item === undefined) throw new Error("Nothing was recorded.");
  return {
    id: "e1",
    kind: evidenceKindSchema.parse(item.kind),
    source: item.source,
    text: item.text,
  };
}

/** The inbox job's answer as its worker gave it: two parts, each on one fact from the mail. */
const report: WorkerReport = {
  claims: [
    { text: renewal, evidence: ["e1"] },
    { text: recruiter, evidence: ["e1"] },
  ],
  could_not_check: [],
  parts: [
    { asked: "What needs attention first", answer: renewal, rests_on: [0] },
    {
      asked: "What could I reply to the recruiter",
      answer: recruiter,
      rests_on: [1],
    },
  ],
};

describe("a fact from their own mail stands as read (SXS3-13)", () => {
  it("records a worker's mail read as something read, under the source a disconnect deletes by", async () => {
    const item = await workerReadsMail();
    expect(item.kind).toBe("connector");
    expect(item.source).toBe("connector_read");
  });

  it("answers each part from the mail the judge let stand, with no doubt marker and no 'couldn't find'", async () => {
    const item = await workerReadsMail();
    const lead = settleLead({
      report,
      stood: new Set([renewal, recruiter]),
      unconfirmed: new Set(),
      evidence: [item],
      request:
        "Go through my unread email from the last 3 days and tell me only what actually needs me.",
    });
    const lines = leadLines(lead ?? {}, words);
    expect(lines).toEqual([
      `What needs attention first: ${renewal}`,
      `What could I reply to the recruiter: ${recruiter}`,
    ]);
    // The acceptance run's own words, which a fact from their mail can no longer be said with.
    const said = lines.join("\n");
    expect(said).not.toContain("I couldn't find this in what I read");
    expect(said).not.toContain(
      "(I couldn't double-check this one a second way)"
    );
  });

  it("still marks a fact the judge did not let stand, read from mail or not", async () => {
    const item = await workerReadsMail();
    const lead = settleLead({
      report,
      stood: new Set([recruiter]),
      unconfirmed: new Set([renewal]),
      evidence: [item],
      request: "what needs me?",
    });
    expect(leadLines(lead ?? {}, words)[0]).toBe(
      `What needs attention first (I couldn't double-check this one a second way): ${renewal}`
    );
  });
});
