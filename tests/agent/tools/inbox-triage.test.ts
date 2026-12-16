/**
 * The inbox card's tool, as the coordinator meets it (decisions SXS3-7, SXS3-9, SXS3-10, SXS3-16
 * and SXS3-17; the acceptance run of 2026-11-26, scenario 16). The run's ask was "Go through my
 * unread email from the last 3 days and tell me only what actually needs me. Then draft a reply to
 * the most urgent one, but don't send it." The tool's own words sent it away ("Never for what is
 * unread or who wrote, even beside another ask: search mail."), so it ran as a background job:
 * 2 min 18 s, one job alert, no draft and no "Nothing was sent". Here: its words from its seed,
 * `unread` reading their unread mail alone, the rows a draft can answer named by code, with why the
 * others have nobody to answer, and the notes beside the card. The run itself is stood in for
 * (`triage-run.test.ts` reads it through); made-up rows.
 */
import type * as EveTools from "eve/tools";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type * as Read from "@agent/lib/google-workspace/read";
import type * as Triage from "@agent/lib/work/triage";
import { promptSeeds } from "@config/prompts/seeds";
import type { InboxCard } from "@core/living/inbox";
import { toolContextFor } from "@tests/helpers/tool-context";
import { withEvaluableDynamic } from "@tests/helpers/dynamic";

/** One row of the card, as the run keeps it. */
type Row = InboxCard["rows"][number];
/** What the tool asks of the run. */
type Asked = Parameters<typeof Triage.runTriage>[1];

interface World {
  asked: Asked[];
  rows: Row[];
  notRead: number;
  /** Emails the read could not open (the vendor limited it). */
  unread: number;
}
const world = vi.hoisted((): World => ({
  asked: [],
  rows: [],
  notRead: 0,
  unread: 0,
}));

vi.mock("eve/tools", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveTools>())
);
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/messaging", () => ({
  zoneFactsOf: () => Promise.resolve(undefined),
}));
// The read as the tool hands it to the framing: its JSON, parsed. Framing has its own tests.
vi.mock("@agent/lib/google-workspace/read", () => ({
  asConnectorRead: (
    _context: Parameters<typeof Read.asConnectorRead>[0],
    read: string
  ) => Promise.resolve(z.json().parse(JSON.parse(read))),
}));
vi.mock("@agent/lib/work/triage", () => ({
  runTriage: (
    _context: Parameters<typeof Triage.runTriage>[0],
    input: Asked
  ) => {
    world.asked.push(input);
    return Promise.resolve({
      card: {
        tag: "tag12345",
        provider: "google",
        since: input.since,
        read: 40,
        notRead: world.notRead,
        counts: {
          more: 0,
          newsletter: 20,
          notification: 12,
          linkedin: 0,
          receipt: 5,
          deck: 0,
          fyi: 0,
          unsorted: 0,
        },
        rows: world.rows,
      },
      unread: world.unread,
      cardId: "card-1",
      shown: "held",
      threads: world.rows.map((row) => ({ ...row, at: row.at })),
    });
  },
}));

const { inboxTriage } = await import("@agent/tools/triage");

const row = (number: number, who: string, extra: Partial<Row> = {}): Row => ({
  threadId: `t-${String(number)}`,
  messageIds: [`m-${String(number)}`],
  who,
  address: `${who.toLowerCase().replaceAll(" ", ".")}@mail.example`,
  subject: `Subject ${String(number)}`,
  why: `Why ${String(number)}.`,
  at: Date.parse("2026-11-26T08:00:00Z") - number * 60_000,
  flagged: false,
  maybe: false,
  state: "open",
  ...extra,
});

const resultSchema = z.object({
  unreadOnly: z.boolean().optional(),
  toAnswer: z.array(z.number()),
  note: z.string(),
  rows: z.array(
    z.object({
      row: z.number(),
      from: z.string().optional(),
      notice: z.boolean().optional(),
      threads: z.number().optional(),
    })
  ),
});

/** What the tool is called with, as the framework hands it over once its defaults are filled. */
type Input = Parameters<typeof inboxTriage.execute>[0];

async function triage(input: Partial<Input>) {
  const result = await inboxTriage.execute(
    { provider: "google", maxThreads: 200, ...input },
    toolContextFor({ toolName: "inbox-triage" })
  );
  return resultSchema.parse(result);
}

beforeEach(() => {
  world.asked.length = 0;
  world.rows = [];
  world.notRead = 0;
  world.unread = 0;
});

describe("the inbox card's tool (SXS3-7)", () => {
  it("takes its words from its seed, and no longer sends their unread mail away", () => {
    const seed = promptSeeds.find((one) => one.id === "tool/inbox-triage");
    expect(seed).toBeDefined();
    expect(inboxTriage.description).toBe(seed?.body);
    // The words that sent the acceptance run's ask to a background job.
    expect(inboxTriage.description).not.toContain("Never for what is unread");
    expect(inboxTriage.description).toContain(
      "go through my unread mail and tell me what needs me"
    );
  });

  it("reads their unread mail alone where they said unread, and says so", async () => {
    world.rows = [row(1, "Cloudly", { notice: true })];
    const result = await triage({
      since: "2026-11-23T08:00:00+05:30",
      unread: true,
    });
    expect(world.asked[0]).toMatchObject({ unreadOnly: true });
    expect(result.unreadOnly).toBe(true);
    await triage({ since: "2026-11-23T08:00:00+05:30" });
    expect(world.asked[1]).toMatchObject({ unreadOnly: false });
  });
});

describe("a draft of the most urgent, and what was sent (SXS3-9, SXS3-10)", () => {
  it("names no row to answer where every row is a notice, as the run's three were, and says nothing was sent", async () => {
    world.rows = [
      row(1, "Cloudly", { notice: true }),
      row(2, "Card Alerts", { notice: true }),
      row(3, "Code Host", { notice: true }),
    ];
    const result = await triage({ unread: true });
    expect(result.toAnswer).toEqual([]);
    expect(result.rows.map((each) => each.notice)).toEqual([true, true, true]);
    // Said with why, since SXS3-17: no row has a person to answer, and why.
    expect(result.note).toContain(
      "No row has a person to answer: where they asked for a draft, say so and why in one line, and draft nothing."
    );
    expect(result.note).toContain("A notice row is automatic");
    expect(result.note).toContain('end with "Nothing was sent."');
  });

  it("names the rows a person wrote, never a notice or a flagged row, for the draft", async () => {
    world.rows = [
      row(1, "Stranger", { flagged: true }),
      row(2, "Ana Gomez"),
      row(3, "Cloudly", { notice: true }),
      row(4, "Raj Mehta", { maybe: true }),
    ];
    const result = await triage({});
    expect(result.toAnswer).toEqual([2, 4]);
    expect(result.note).toContain(
      "Rows 2 and 4 have a person to answer: a draft of the most urgent reply"
    );
    expect(result.note).toContain("mail-draft-reply with its inboxRow");
    // A held row keeps its site: the address our code read rides on each row.
    expect(result.rows[1]?.from).toBe("ana.gomez@mail.example");
  });

  // The cold check of step x3 (SXS3-17): a bill the table puts on the card as an ordinary row, from
  // a no-reply address, was named "a person to answer", so "draft a reply to the most urgent one"
  // drafted to nobody; and a job board's alert read as someone writing was the run's "What could I
  // reply to the recruiter".
  it("names no bill and no address nobody reads as a person to answer, and says why", async () => {
    world.rows = [
      row(1, "Acme Hosting", {
        address: "no-reply@acmehosting.example",
        subject: "Invoice #881: $49 due 30 Nov",
        bill: true,
      }),
      row(2, "BluePeak Talent Solutions", { address: "alerts@jobs.example" }),
      row(3, "Tom Baker", { address: "tom@supplier.example", bill: true }),
    ];
    const result = await triage({ unread: true });
    expect(result.toAnswer).toEqual([]);
    expect(result.note).toContain(
      "Rows 1 and 3 are bills or orders: paid or checked where they came from, with no person named to answer, so draft nothing for them unless they ask for that reply."
    );
    expect(result.note).toContain(
      "Row 2 is from an address nobody reads, such as a no-reply or an alert's: a reply would reach no one, so draft nothing for it."
    );
    expect(result.note).toContain(
      "No row has a person to answer: where they asked for a draft, say so and why in one line, and draft nothing."
    );
    expect(result.note).not.toContain("a draft of the most urgent reply");
  });

  it("names a person beside a bill, and only the person", async () => {
    world.rows = [
      row(1, "Acme Hosting", {
        address: "no-reply@acmehosting.example",
        bill: true,
      }),
      row(2, "Ana Gomez"),
    ];
    const result = await triage({});
    expect(result.toAnswer).toEqual([2]);
    expect(result.note).toContain(
      "Row 2 has a person to answer: a draft of the most urgent reply"
    );
    expect(result.note).toContain("Row 1 is a bill or an order");
  });

  it("says how many emails one sender's notice row stands for (SXS3-16)", async () => {
    world.rows = [row(1, "Code Host", { notice: true, threads: 9 })];
    const result = await triage({});
    expect(result.rows.map((each) => each.threads)).toEqual([9]);
    world.rows = [row(1, "Cloudly", { notice: true })];
    expect((await triage({})).rows.map((each) => each.threads)).toEqual([
      undefined,
    ]);
  });

  it("tells how older mail is read on only where some was left, never as 'keep going'", async () => {
    world.rows = [row(1, "Ana Gomez")];
    expect((await triage({})).note).not.toContain("read further back");
    world.notRead = 1;
    const note = (await triage({})).note;
    expect(note).toContain('"read further back" reads on with before');
    expect(note).toContain('Never ask them to say "keep going"');
  });
});

describe("emails the read could not open (GRL6, ONP3)", () => {
  it("says how many in one line from the copy, names no vendor, and offers to try them again", async () => {
    world.rows = [row(1, "Ana Gomez")];
    world.unread = 3;
    const { note } = await triage({ since: "2026-11-23T08:00:00+05:30" });
    expect(note).toContain(
      "Say this one line as it is: \"3 of those emails didn't open this time, so they aren't in this yet. Want me to try them again?\""
    );
    expect(note).toContain(
      "A yes to it calls this tool again with the same since."
    );
    expect(note).not.toMatch(/Google|Gmail/u);
  });

  it("says nothing of it where every email opened", async () => {
    world.rows = [row(1, "Ana Gomez")];
    const { note } = await triage({});
    expect(note).not.toContain("of those emails");
  });
});
