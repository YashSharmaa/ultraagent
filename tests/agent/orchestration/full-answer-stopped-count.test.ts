/**
 * Two rounds' rules meeting in one answer (the release tree of v0.33.26): a count's list of who went
 * quiet (QCN43: every listed row in the count's order under its own heading, how many more the
 * count's line counts right under it, and the opener told rows listed, never options ranked) in an
 * answer one part of which they stopped at their word (RPL4: no composed opener, so the stopped part
 * is not said again). The list and its more stand whole with no opener, and the opener, where every
 * part stands, is told the listed rows. Made-up people; the composer is scripted.
 */
import { describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { promptSeeds } from "@config/prompts/seeds";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import type { EvidenceItem } from "@core/orchestration/report";
import type { CompleteRequest } from "@core/ports/llm";
import type { TaskRow } from "@db/services/tasks";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});
/** The scripted composer: the opener it writes, and every request it was asked. */
interface Composer {
  readonly opener: string;
  readonly asked: string[];
}
const composer = vi.hoisted((): Composer => ({
  opener: "Here are the people you've gone quiet with.",
  asked: [],
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({
      llm: {
        complete: (request: CompleteRequest) => {
          composer.asked.push(JSON.stringify(request));
          return Promise.resolve({
            finishReason: "stop",
            text: composer.opener,
          });
        },
      },
    }),
  },
}));
vi.mock("@agent/lib/registry/call", () => ({
  callPrompts: () => Promise.resolve(seedSnapshot(promptSeeds).view()),
}));
vi.mock("@agent/lib/messaging/group-calls", () => ({
  heldAsGroup: () => Promise.resolve(false),
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));

const { fullWords } = await import("@agent/lib/orchestration/full-answer");

const names = [
  "Tara Quinn",
  "Felix Ng",
  "Noor Aziz",
  "Iris Vale",
  "Omar Haddad",
];
const rows = names.map((name, at) => ({
  row: `m1.${String(at + 1)}`,
  line: `${name} (p${String(at)}.example): 1 email thread; your mail of ${String(1 + at)} November 2026 has had no answer from them.`,
}));
const countLine =
  "From your Gmail: 40 messages you wrote and 900 that came in, 3 September 2026 to 3 December 2026. Gone quiet for 7 days or more: 3 wrote to you and have no answer from you (3 of them you have never written to) and 2 have not answered your last mail.";
const count: EvidenceItem = {
  id: "rec-1",
  kind: "connector",
  source: "connector_records",
  text: JSON.stringify({
    read: {
      source: "mail",
      provider: "google",
      via: "grant",
      account: "Gmail",
      not_read: [],
      line: countLine,
      quiet: { owed: 3, unanswered: 2, first_time: 3, days: 7 },
      listed: rows.slice(0, 3).map(({ row }) => row),
      gone_quiet: rows.map(({ row }) => row),
    },
    rows,
  }),
};

/** A task's row with only the fields the full answer reads set. */
function rowOf(fields: Partial<TaskRow>): TaskRow {
  // SAFETY: only the fields the full answer reads are set; the rest are never read here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A partial row for an answer.
  return {
    id: "root",
    kind: "research",
    label: "Gone quiet and a Kyoto weekend",
    request:
      "Two things: who have I gone quiet with in the last three months, and plan a weekend in Kyoto",
    market: "us",
    userId: "user",
    conversationId: "conversation",
    subjectHash: "subject",
    traceId: "0".repeat(32),
    stopReason: null,
    ...fields,
  } as TaskRow;
}

const quiet = rowOf({
  id: "quiet",
  kind: "connector",
  label: "Gone quiet",
  judged: {
    kept: rows
      .slice(0, 3)
      .map(({ line }) => ({ text: line, evidence: ["rec-1"] })),
    hedged: [],
    marked: false,
    incomplete: false,
    couldNotCheck: [],
    honest: false,
    lead: {
      ranking: {
        items: rows.slice(0, 3).map(({ row, line }) => ({ row, line })),
      },
    },
  },
});

async function said(partStopped: boolean) {
  composer.asked.length = 0;
  const words = await fullWords({
    plane: controlPlane,
    root: rowOf({}),
    workers: [quiet],
    planned: false,
    evidence: new Map([["quiet", [count]]]),
    gap: undefined,
    notes: [],
    withPage: false,
    partStopped,
  });
  return (words?.text ?? "").split("\n");
}

function listOf(lines: readonly string[]) {
  const numbered = lines.filter((one) => /^\d+\. /u.test(one));
  const last = lines.indexOf(numbered.at(-1) ?? "");
  return {
    numbered,
    heading: lines[lines.indexOf(numbered[0] ?? "") - 1],
    after: lines[last + 1],
  };
}

describe("a count's list in an answer with a part they stopped (QCN43 with RPL4)", () => {
  it("says the whole list and how many more its line counts, with no composed opener", async () => {
    const lines = await said(true);
    expect(lines).not.toContain(composer.opener);
    expect(lines.join("\n")).not.toContain("Kyoto");
    const { numbered, heading, after } = listOf(lines);
    expect(numbered).toEqual(
      rows.slice(0, 3).map(({ line }, at) => `${String(at + 1)}. ${line}`)
    );
    expect(heading).toBe("Who has gone quiet:");
    expect(after).toBe("And 2 more.");
    expect(lines.join("\n")).not.toContain("best first");
  });

  it("where every part stands, the same list under the opener, which is told rows listed, not ranked", async () => {
    const lines = await said(false);
    expect(lines).toContain(composer.opener);
    const { numbered, heading, after } = listOf(lines);
    expect(numbered).toHaveLength(3);
    expect(heading).toBe("Who has gone quiet:");
    expect(after).toBe("And 2 more.");
    expect(composer.asked.join("\n")).toMatch(
      /\b0 options ranked best first, 3 people or things from their own records listed\b/u
    );
  });
});
