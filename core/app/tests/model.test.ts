import { describe, expect, it } from "vitest";
import type { StoredPage } from "../../pages/model";
import {
  applyPageEdits,
  approvalTerms,
  backupsWithinMs,
  canonicalJson,
  connectorStatus,
  deletionSteps,
  inviteState,
  openingOf,
  openingParameter,
  pageFieldsOf,
} from "../model";

const slotWords = {
  recipient: "To",
  payee: "Paying",
  amount: "Amount",
  url: "Address",
  date: "When",
  id: "Which",
  words: "Words",
} as const;

const page: StoredPage = {
  v: 1,
  kind: "comparison",
  title: "Three air purifiers",
  summary: "The Breeze 300 is the one to get.",
  checkedAt: 1_700_000_000_000,
  until: 1_800_000_000_000,
  sections: [
    {
      heading: "At a glance",
      blocks: [
        { type: "text", text: "Quiet at night." },
        { type: "list", items: ["Cheap filters", "Small"] },
        {
          type: "table",
          caption: "Prices",
          columns: ["Model", "Price"],
          rows: [["Breeze 300", "₹9,000"]],
        },
      ],
    },
  ],
  sources: [{ url: "https://breeze.example/300" }],
  madeBy: "Made for you",
  keepsContacts: false,
};

describe("where the app opens", () => {
  it("reads a view and an item, and nothing it does not know", () => {
    expect(openingOf("approvals")).toEqual({
      view: "approvals",
      item: undefined,
    });
    expect(openingOf("page_0f0e0d0c-0b0a-4908-8706-050403020100")).toEqual({
      view: undefined,
      item: undefined,
    });
    expect(openingOf("pages_0f0e0d0c-0b0a-4908-8706-050403020100")).toEqual({
      view: "pages",
      item: "0f0e0d0c-0b0a-4908-8706-050403020100",
    });
    expect(openingOf("home")).toEqual({ view: undefined, item: undefined });
    expect(openingOf("board_1_2")).toEqual({
      view: undefined,
      item: undefined,
    });
    expect(openingOf("board_<script>")).toEqual({
      view: "board",
      item: undefined,
    });
    expect(openingParameter("memory")).toBe("memory");
    expect(openingParameter("pages", "abc")).toBe("pages_abc");
  });
});

describe("an approval's full terms", () => {
  it("names each slot by its own label, then every other value by its field", () => {
    const terms = approvalTerms({
      args: {
        to: "priya@fund.example",
        body: "Thursday works.\nSee you then.",
        subject: "Lunch",
        cc: [],
        options: { quiet: true },
      },
      slots: { to: "recipient", body: "words" },
      slotWords,
    });
    expect(terms).toEqual([
      { label: "To", value: "priya@fund.example" },
      { label: "Body", value: "Thursday works.\nSee you then." },
      { label: "Subject", value: "Lunch" },
      { label: "Options", value: "Quiet: true" },
    ]);
  });

  it("reads every field as words where the table says all of them are", () => {
    expect(
      approvalTerms({
        args: { note: "Call the clinic" },
        slots: { "*": "words" },
        slotWords,
      })
    ).toEqual([{ label: "Note", value: "Call the clinic" }]);
  });

  it("shows nothing it was not given, and cuts a value too long to read", () => {
    expect(approvalTerms({ args: undefined, slots: {}, slotWords })).toEqual(
      []
    );
    const long = "x".repeat(5000);
    const [row] = approvalTerms({ args: { text: long }, slots: {}, slotWords });
    expect(row?.value.length).toBe(4001);
  });

  it("writes the same terms the same way, whatever their order", () => {
    expect(canonicalJson({ b: 1, a: [2, { d: null, c: "x" }] })).toBe(
      canonicalJson({ a: [2, { c: "x", d: null }], b: 1 })
    );
  });
});

describe("a deletion's timeline", () => {
  const at = 1_700_000_000_000;

  it("goes from asked to deleted here, the vendor's step, and out of backups", () => {
    expect(
      deletionSteps(
        {
          scope: "disconnect",
          requestedAt: at,
          deletedHereAt: at + 1000,
          held: false,
          vendorStep: "revoked",
          vendorAt: at + 1000,
        },
        at + 2000
      ).map(({ step, state }) => [step, state])
    ).toEqual([
      ["requested", "done"],
      ["deletedHere", "done"],
      ["revoked", "done"],
      ["backups", "pending"],
    ]);
  });

  // Cold audit 27 and 39: a store left unfinished keeps "deleted here" pending.
  it("never shows deleted here as done while a store is unfinished", () => {
    const steps = deletionSteps(
      {
        scope: "disconnect",
        requestedAt: at,
        deletedHereAt: at + 1000,
        held: false,
        vendorStep: "revoked",
        vendorAt: at + 1000,
        incomplete: true,
      },
      at + 2000
    );
    expect(steps.find(({ step }) => step === "deletedHere")?.state).toBe(
      "pending"
    );
  });

  it("hands the vendor's step to them where the vendor keeps its access", () => {
    const steps = deletionSteps(
      {
        scope: "disconnect",
        requestedAt: at,
        deletedHereAt: at,
        held: false,
        vendorStep: "not_at_vendor",
      },
      at + backupsWithinMs + 1
    );
    expect(steps.map(({ step, state }) => [step, state])).toEqual([
      ["requested", "done"],
      ["deletedHere", "done"],
      ["notAtVendor", "yours"],
      ["backups", "done"],
    ]);
  });

  it("says a hold kept it, and nothing after", () => {
    expect(
      deletionSteps(
        { scope: "imported", requestedAt: at, deletedHereAt: at, held: true },
        at
      ).map(({ step }) => step)
    ).toEqual(["requested", "held"]);
  });

  it("is pending where nothing has been deleted yet", () => {
    expect(
      deletionSteps({ scope: "imported", requestedAt: at, held: false }, at)
    ).toEqual([
      { step: "requested", state: "done", at },
      { step: "deletedHere", state: "pending", at: undefined },
    ]);
  });
});

describe("editing a page", () => {
  it("offers its words and never its numbers, links or sources", () => {
    const paths = pageFieldsOf(page).map(({ path }) => path);
    expect(paths).toEqual([
      "title",
      "summary",
      "s.0.heading",
      "s.0.b.0.text",
      "s.0.b.1.item.0",
      "s.0.b.1.item.1",
      "s.0.b.2.caption",
    ]);
  });

  it("lands an edit, keeps what it said before for one undo, and reads back as a page", () => {
    const result = applyPageEdits(page, [
      { path: "title", value: "Two air purifiers" },
      { path: "s.0.b.1.item.1", value: "Small and light" },
      { path: "summary", value: page.summary ?? "" },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.page.title).toBe("Two air purifiers");
    expect(result.page.sections[0]?.blocks[1]).toEqual({
      type: "list",
      items: ["Cheap filters", "Small and light"],
    });
    expect(result.before).toEqual([
      { path: "title", value: "Three air purifiers" },
      { path: "s.0.b.1.item.1", value: "Small" },
    ]);
    const undone = applyPageEdits(result.page, result.before);
    expect(undone.ok && undone.page).toEqual(page);
  });

  it("lets a summary or a caption go, and never a title", () => {
    const gone = applyPageEdits(page, [
      { path: "summary", value: " " },
      { path: "s.0.b.2.caption", value: "" },
    ]);
    expect(gone.ok && gone.page.summary).toBeUndefined();
    expect(gone.ok && gone.page.sections[0]?.blocks[2]).not.toHaveProperty(
      "caption",
      "Prices"
    );
    expect(applyPageEdits(page, [{ path: "title", value: "" }])).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("refuses a field it never offered, such as a price or a source", () => {
    expect(
      applyPageEdits(page, [{ path: "sources.0.url", value: "https://x" }])
    ).toEqual({ ok: false, reason: "unknown_field" });
    expect(
      applyPageEdits(page, [{ path: "s.0.b.2.rows.0.1", value: "₹1" }])
    ).toEqual({ ok: false, reason: "unknown_field" });
  });

  it("refuses words longer than the page itself takes", () => {
    expect(
      applyPageEdits(page, [{ path: "title", value: "t".repeat(400) }])
    ).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("a connector card and an invite", () => {
  it("says connected, needs reconnecting, not connected or not here", () => {
    expect(
      connectorStatus({ connectable: true, accounts: [{ status: "active" }] })
    ).toBe("connected");
    expect(
      connectorStatus({ connectable: true, accounts: [{ status: "lapsed" }] })
    ).toBe("lapsed");
    expect(connectorStatus({ connectable: true, accounts: [] })).toBe("none");
    expect(connectorStatus({ connectable: false, accounts: [] })).toBe(
      "notHere"
    );
  });

  it("names an invite's status and nothing about who", () => {
    const now = 1_700_000_000_000;
    const row = {
      acceptedAt: null,
      revokedAt: null,
      expiresAt: new Date(now + 1),
    };
    expect(inviteState(row, now)).toBe("sent");
    expect(inviteState({ ...row, expiresAt: new Date(now) }, now)).toBe(
      "expired"
    );
    expect(inviteState({ ...row, acceptedAt: new Date(now) }, now)).toBe(
      "joined"
    );
    expect(inviteState({ ...row, revokedAt: new Date(now) }, now)).toBe(
      "revoked"
    );
  });
});
