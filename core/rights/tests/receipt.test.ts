import { describe, expect, it } from "vitest";
import { rightsCopySchema } from "../copy";
import {
  receiptAddress,
  receiptLines,
  receiptSchema,
  receiptSignedText,
  receiptSummary,
} from "../receipt";
import type { ErasureReceipt } from "../receipt";

const copy = rightsCopySchema.parse({});

const receipt: ErasureReceipt = {
  version: 1,
  id: "6f4e1c9a-1111-4a2b-8c3d-0123456789ab",
  requestedAt: "2026-11-05T10:00:00.000Z",
  completedAt: "2026-11-05T10:00:05.000Z",
  market: "in",
  deleted: [
    { class: "messages", count: 12 },
    { class: "memory", count: 0 },
  ],
  held: [
    { kind: "ledger", until: "2031-11-05", linkedUntil: "2027-11-05" },
    { kind: "consent", until: "2027-11-05" },
    {
      kind: "floor",
      class: "messages",
      until: "2027-11-05",
      obligation: "in-dpdp/r8-3",
      why: "India's DPDP rules set a year.",
    },
  ],
  outside: [
    { vendor: "OpenAI", days: 30 },
    { vendor: "Someone", days: null },
  ],
  channel: "telegram",
  incomplete: ["browser profile"],
  elsewhere: ["imessage"],
};

describe("what a receipt's signature covers", () => {
  it("is the same bytes however a database hands the fields back", () => {
    // A jsonb column comes back with its keys in its own order.
    // SAFETY: the same fields in another order, which is what this has to survive.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The order is what is under test.
    const shuffled = Object.fromEntries(
      Object.entries(receipt).toReversed()
    ) as ErasureReceipt;
    expect(JSON.stringify(shuffled)).not.toBe(JSON.stringify(receipt));
    expect(receiptSignedText(shuffled)).toBe(receiptSignedText(receipt));
  });

  it("changes when any fact in it does", () => {
    const signed = receiptSignedText(receipt);
    expect(
      receiptSignedText({
        ...receipt,
        held: receipt.held.filter(({ kind }) => kind !== "floor"),
      })
    ).not.toBe(signed);
    expect(
      receiptSignedText({ ...receipt, completedAt: "2026-11-06T10:00:05.000Z" })
    ).not.toBe(signed);
  });

  it("cannot be taken for a checkpoint signed by the same key", () => {
    expect(receiptSignedText(receipt).startsWith("erasure-receipt-v1\n")).toBe(
      true
    );
  });

  it("refuses a field nobody declared, which would otherwise go unsigned", () => {
    expect(() => receiptSchema.parse({ ...receipt, extra: "x" })).toThrow(
      /Unrecognized key/u
    );
  });
});

describe("what a person reads", () => {
  const lines = receiptLines({
    copy,
    receipt,
    channelName: "Telegram",
    url: "https://example.test/rights/receipt/1",
    keyId: "key-1",
  }).join("\n");

  it("says what went, and not what there was none of", () => {
    expect(lines).toContain("your messages");
    expect(lines).not.toContain("what I remembered");
  });

  it("says each thing held, why, and until when", () => {
    expect(lines).toContain("until 2031-11-05");
    expect(lines).toContain("destroyed on 2027-11-05");
    expect(lines).toContain("India's DPDP rules set a year.");
    expect(lines).toContain("sealed where nothing here can read them");
  });

  it("says what others hold, naming none of them, and a period some do not state (LPW1)", () => {
    expect(lines).toContain(
      "Service providers I use delete their copies within 30 days where they say, and some keep theirs for a time they don't state. I can't reach those copies."
    );
    expect(lines).not.toMatch(/OpenAI|Someone|Outside my reach/u);
    expect(lines).toContain(
      "This chat stays in your own Telegram app, and only you can clear it."
    );
  });

  it("says what it could not finish, and where else they have an account", () => {
    expect(lines).toContain("I could not finish deleting: browser profile");
    expect(lines).toContain("on iMessage");
  });

  it("gives the id and key when it has no link to give", () => {
    const withNoLink = receiptLines({
      copy,
      receipt,
      channelName: "Telegram",
      url: undefined,
      keyId: "key-1",
    }).join("\n");
    expect(withNoLink).toContain(`Receipt ${receipt.id}, signed by key key-1`);
  });
});

describe("the words for what is left", () => {
  it("never call it anonymous, in any line anyone can read", () => {
    expect(
      Object.entries(copy).filter(([, line]) =>
        /anonym|de-?identif|untraceable/iu.test(line)
      )
    ).toEqual([]);
  });
});

describe("what they read in chat (decision Y2)", () => {
  const onlyOpenAiAndTelegram: ErasureReceipt = {
    ...receipt,
    deleted: [
      { class: "messages", count: 12 },
      { class: "memory", count: 3 },
      { class: "profile", count: 1 },
      { class: "traces", count: 4 },
    ],
    outside: [
      { vendor: "OpenAI", days: 30 },
      { vendor: "Telegram", days: null },
    ],
    incomplete: [],
    elsewhere: [],
  };
  const lines = receiptSummary({
    copy,
    receipt: onlyOpenAiAndTelegram,
    channelName: "Telegram",
    url: "https://agent.example/rights/receipt/1",
  });

  it("is four short lines at most", () => {
    expect(lines.length).toBeLessThanOrEqual(4);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(160);
  });

  it("says what others hold in one line, naming none of them (LPW1)", () => {
    expect(lines[2]).toBe(
      "Service providers I use delete their copies within 30 days where they say, and some keep theirs for a time they don't state. I can't reach those copies."
    );
    expect(lines.join("\n")).not.toMatch(/OpenAI|Out of my reach|copies at/u);
  });

  it("says what went in a person's words, what stays and until when, and where the rest is", () => {
    const said = lines.join("\n");
    expect(said).toContain(
      "Done, I've deleted your messages, what I remembered, your profile and your usage records."
    );
    expect(said).toContain(
      "This chat stays in your own Telegram app, and only you can clear it. Signed receipt:"
    );
    expect(said).toContain("Still held:");
    expect(said).toContain("until 2031-11-05 at the latest");
    expect(said).toContain(
      "Signed receipt: https://agent.example/rights/receipt/1"
    );
  });

  it("says to ask for it when there is no link a phone can open", () => {
    const said = receiptSummary({
      copy,
      receipt: onlyOpenAiAndTelegram,
      channelName: "Telegram",
      url: undefined,
    }).join("\n");
    expect(said).not.toContain("http");
    // By its id, which still finds it once the request no longer links to them (C3F14).
    expect(said).toContain(
      `Say "send receipt ${onlyOpenAiAndTelegram.id}" any time in the next 24 months`
    );
  });

  it("keeps what it could not finish and the other account inside the four lines", () => {
    const said = receiptSummary({
      copy,
      receipt,
      channelName: "Telegram",
      url: undefined,
    });
    expect(said.length).toBeLessThanOrEqual(4);
    expect(said.join("\n")).toContain(
      "couldn't finish deleting browser profile"
    );
    expect(said.join("\n")).toContain("iMessage account");
  });
});

describe("a receipt's address", () => {
  it.each([
    "http://localhost:3000",
    "https://localhost:3000",
    "https://127.0.0.1:3000",
    "https://192.168.1.20",
    "https://agent.local",
    "http://agent.example",
  ])("is none a phone could open for %s", (origin) => {
    expect(receiptAddress(origin, receipt.id)).toBeUndefined();
  });

  it("is the public one where there is one", () => {
    expect(receiptAddress("https://agent.example/", receipt.id)).toBe(
      `https://agent.example/rights/receipt/${receipt.id}`
    );
  });
});

describe("the words for what went and who else holds a copy (LPW1)", () => {
  const everything: ErasureReceipt = {
    ...receipt,
    deleted: (
      [
        "messages",
        "memory",
        "profile",
        "work",
        "sessions",
        "attachments",
        "vault",
        "traces",
        "spend",
        "usage",
        "account",
      ] as const
    ).map((kind) => ({ class: kind, count: 1 })),
    incomplete: [],
    elsewhere: [],
  };

  it("says each thing once, in a person's words and none of our mechanics", () => {
    const said = receiptSummary({
      copy,
      receipt: everything,
      channelName: "Telegram",
      url: undefined,
    });
    expect(said[0]).toBe(
      "Done, I've deleted your messages, what I remembered, your profile, your reminders and ongoing work, files you sent, the passwords and details you saved, your usage records and your account."
    );
    expect(said.join("\n")).not.toMatch(
      /framework|timing records|cost records|usage counts|vault/u
    );
  });

  it("works out the longest period from what each provider states", () => {
    const said = receiptLines({
      copy,
      receipt: {
        ...everything,
        outside: [
          { kind: "provider", days: 30 },
          { days: 90 },
          { kind: "provider", days: 7 },
        ],
      },
      channelName: "Telegram",
      url: undefined,
      keyId: "key-1",
    });
    expect(said).toContain(
      "Service providers I use delete their copies on their own schedules, within 90 days at most."
    );
  });

  it("never folds a provider that states no period into the longest", () => {
    const said = receiptLines({
      copy,
      receipt: { ...everything, outside: [{ days: null }, { days: null }] },
      channelName: "Telegram",
      url: undefined,
      keyId: "key-1",
    });
    expect(said).toContain(
      "Service providers I use keep their copies for a time they don't state. I can't reach those copies."
    );
    expect(said.join("\n")).not.toMatch(/within \d+ days/u);
  });

  it("says a connected service keeps their own account there, and no provider line when none handled anything", () => {
    const said = receiptSummary({
      copy,
      receipt: {
        ...everything,
        outside: [{ kind: "connected", days: null }],
      },
      channelName: "Telegram",
      url: undefined,
    });
    expect(said[2]).toBe(
      "A service you connected keeps what's already in your own account there."
    );
    expect(said.join("\n")).not.toContain("Service providers");
  });

  it("keeps a receipt signed with a vendor's name verifying as it was signed", () => {
    const named: ErasureReceipt = {
      ...receipt,
      outside: [{ vendor: "OpenAI", days: 30 }],
    };
    expect(receiptSignedText(named)).toContain(
      '"outside":[{"vendor":"OpenAI","days":30}]'
    );
  });
});
