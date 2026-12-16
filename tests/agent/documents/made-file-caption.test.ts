/**
 * A made file never goes with an empty caption (QA1): its title, and for a workbook the row that
 * sums a table, each sum under its own column's heading, worked out from the numbers and never
 * from a label; where no row sums one, the headings of what it holds. Every word is the file's
 * own. Made-up workbooks in several languages and shapes, as the media port writes their text.
 */
import { describe, expect, it, vi } from "vitest";
import {
  madeFileCaption,
  numberLocaleOf,
  titleFromName,
} from "@agent/lib/documents/caption";
import type {
  ConversationRef,
  OutFile,
  SendFileOptions,
} from "@core/ports/channel";
import type * as OneReply from "@agent/lib/messaging/one-reply";
import controlPlane from "@config/control-plane";

/** What a file a tool sent as its turn's answer is noted as (MG4), kept here. */
const noted = vi.hoisted((): string[] => []);
vi.mock("@agent/lib/messaging/one-reply", async (importOriginal) => ({
  ...(await importOriginal<typeof OneReply>()),
  noteOwnMessage: async (
    _turnKey: string,
    _tool: string,
    how?: OneReply.OwnMessageHow
  ) => {
    noted.push(how?.as === "sent" ? how.text : "");
  },
}));

const { sendMadeFile } = await import("@agent/lib/documents/files");

const sheet = (name: string, rows: readonly (readonly (string | number)[])[]) =>
  [`Sheet: ${name}`, ...rows.map((row) => row.map(String).join("\t"))].join(
    "\n"
  );

describe("a workbook's caption (QA1)", () => {
  it("names a Hindi household budget's sum under its own heading, grouped as the market reads", () => {
    const text = sheet("बजट", [
      ["घर का मासिक बजट"],
      ["मद", "राशि (₹)"],
      ["किराया", 18000],
      ["राशन", 9500],
      ["बिजली", 2300],
      ["कुल", 29800],
    ]);
    const caption = madeFileCaption({
      title: "घर का बजट",
      kind: "sheet",
      text,
      locale: numberLocaleOf("in"),
    });
    expect(caption).toBe("घर का बजट\nकुल: राशि (₹) 29,800");
  });

  it("finds a sum row with no word for 'total' at all, in a German expense sheet with cents", () => {
    const text = sheet("Reise", [
      ["Datum", "Posten", "Betrag EUR"],
      ["2026-03-02", "Zug", 89.9],
      ["2026-03-02", "Hotel", 412.5],
      ["2026-03-03", "Essen", 57.35],
      ["", "Summe der Reise", 559.75],
    ]);
    const caption = madeFileCaption({
      title: "Reisekosten März",
      kind: "sheet",
      text,
      locale: numberLocaleOf("de"),
    });
    // Grouped and pointed as a German reader reads money.
    expect(caption).toContain("Summe der Reise: Betrag EUR 559,75");
  });

  it("says what a list with no sum holds, by its headings, and invents no figure", () => {
    const text = sheet("Stock", [
      ["SKU", "Item", "Shelf", "On hand"],
      ["A-101", "Ceramic mug", "B2", 14],
      ["A-102", "Tea tin", "B3", 9],
      ["A-103", "Linen napkin", "C1", 31],
    ]);
    const caption = madeFileCaption({
      title: "Shop inventory",
      kind: "sheet",
      text,
      locale: "en",
    });
    expect(caption).toBe("Shop inventory\nSKU, Item, Shelf, On hand");
    expect(caption).not.toMatch(/\b54\b/u);
  });

  it("gives each sum row of two sheets its own line, led by its sheet", () => {
    const text = [
      sheet("Q1", [
        ["Region", "Revenue"],
        ["North", 120],
        ["South", 80],
        ["All regions", 200],
      ]),
      sheet("Q2", [
        ["Region", "Revenue"],
        ["North", 150],
        ["South", 95],
        ["All regions", 245],
      ]),
    ].join("\n");
    const caption = madeFileCaption({
      title: "Revenue by quarter",
      kind: "sheet",
      text,
      locale: "en",
    });
    expect(caption?.split("\n")).toEqual([
      "Revenue by quarter",
      "Q1 · All regions: Revenue 200",
      "Q2 · All regions: Revenue 245",
    ]);
  });

  it("does not take a row of zeros under zeros, or a lone matching cell, for a sum", () => {
    const text = sheet("Scores", [
      ["Player", "Round 1", "Round 2", "Round 3", "Bonus"],
      ["a player", 3, 0, 7, 0],
      ["another", 4, 0, 2, 0],
      ["a third", 7, 0, 8, 0],
    ]);
    // Round 1 of the third row equals 3 + 4, but Round 3 does not sum, and zeros prove nothing.
    const caption = madeFileCaption({
      title: "League",
      kind: "sheet",
      text,
      locale: "en",
    });
    expect(caption).toBe("League\nPlayer, Round 1, Round 2, Round 3, Bonus");
  });

  it("keeps the first sum and the last ones when a total row sums many columns", () => {
    const text = sheet("Payroll", [
      ["Name", "Base", "Overtime", "Bonus", "Tax", "Net"],
      ["a clerk", 3000, 200, 100, 600, 2700],
      ["a driver", 2800, 400, 0, 550, 2650],
      ["Team", 5800, 600, 100, 1150, 5350],
    ]);
    const caption = madeFileCaption({
      title: "Payroll",
      kind: "sheet",
      text,
      locale: "en",
    });
    expect(caption).toBe(
      "Payroll\nTeam: Base 5,800 · Bonus 100 · Tax 1,150 · Net 5,350"
    );
  });

  it("is the title alone for a PDF, and a file's name stands in for a missing title", () => {
    expect(
      madeFileCaption({
        title: "Board pack, March",
        kind: "page",
        text: "Board pack\nAgenda",
        locale: "en",
      })
    ).toBe("Board pack, March");
    expect(titleFromName("site-visit_notes.pdf")).toBe("site visit notes");
    expect(numberLocaleOf("dev")).toBe("en");
  });
});

const xlsx =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** A stack whose media port reads a workbook as `text`, and whose channel keeps each caption. */
function stackWith(text: string) {
  const sent: { caption: string | undefined }[] = [];
  return {
    sent,
    // SAFETY: the parts of a stack a file to the phone touches, and nothing else.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A partial stack, as tests use.
    stack: {
      media: {
        extractText: async () => ({ kind: "xlsx", text, truncated: false }),
      },
      channel: {
        capabilities: async () => ({ thumbnail: "none" }),
        sendFile: async (
          _conversation: ConversationRef,
          _file: OutFile,
          options: SendFileOptions
        ) => {
          sent.push({ caption: options.caption });
          return { mode: "native" };
        },
      },
    } as never,
  };
}

describe("a made file sent to the chat (QA1)", () => {
  const send = (stack: never, caption?: string) =>
    sendMadeFile({
      stack,
      ctl: { market: "in", signal: AbortSignal.timeout(5000) },
      conversation: { channel: "telegram", conversationId: "1" },
      file: {
        name: "clinic-rota_totals.xlsx",
        mediaType: xlsx,
        bytes: new Uint8Array([80, 75, 3, 4]),
      },
      kept: undefined,
      caption,
      idempotencyKey: "caption-test",
      toStore: false,
    });

  it("goes with what it holds and its sum, where nothing wrote a caption", async () => {
    const world = stackWith(
      sheet("Rota", [
        ["Nurse", "Shifts", "Hours"],
        ["a nurse", 5, 40],
        ["another nurse", 4, 36],
        ["Week", 9, 76],
      ])
    );
    await send(world.stack);
    expect(world.sent).toEqual([
      { caption: "clinic rota totals\nWeek: Shifts 9 · Hours 76" },
    ]);
  });

  it("keeps the caption a caller wrote", async () => {
    const world = stackWith(sheet("Rota", [["a"], ["b"]]));
    await send(world.stack, "Your rota, as asked");
    expect(world.sent).toEqual([{ caption: "Your rota, as asked" }]);
  });

  // With no lead the closing ends the caption, and the turn's record of what it showed keeps it,
  // so closing words it already holds stay unsent (MW1, MFF13; the fix check's CF1-3).
  it("notes a closing it ends on in the turn's record, where no lead carried it", async () => {
    const world = stackWith(sheet("Rota", [["a"], ["b"]]));
    const marker = controlPlane.copy.tasks.notDoubleCheckedSome;
    noted.length = 0;
    await sendMadeFile({
      stack: world.stack,
      ctl: { market: "in", signal: AbortSignal.timeout(5000) },
      conversation: { channel: "telegram", conversationId: "1" },
      file: {
        name: "clinic-rota_totals.xlsx",
        mediaType: xlsx,
        bytes: new Uint8Array([80, 75, 3, 4]),
      },
      kept: undefined,
      caption: "Your rota, as asked",
      closing: `\n\n${marker}`,
      answers: { turnKey: "turn-record", tool: "make_document" },
      idempotencyKey: "caption-record",
      toStore: false,
    });
    expect(world.sent).toEqual([
      { caption: `Your rota, as asked\n\n${marker}` },
    ]);
    expect(noted).toEqual([
      `Your rota, as asked\n${marker}\nclinic-rota_totals.xlsx`,
    ]);
  });
});

describe("the closing rides a file's caption even with no words (CBK22)", () => {
  const notice = "(I'm an AI agent.)";
  const page =
    "https://files.example/files/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";
  const card =
    "Coworking day passes\n1. Bluegrid Commons ₹650\n2. Harbour Loft ₹590";
  const sendCard = (stack: never, lead: string, closing: string) =>
    sendMadeFile({
      stack,
      ctl: { market: "in", signal: AbortSignal.timeout(5000) },
      conversation: { channel: "telegram", conversationId: "1" },
      file: {
        name: "options.png",
        mediaType: "image/png",
        bytes: new Uint8Array([137, 80, 78, 71]),
      },
      kept: undefined,
      caption: card,
      lead,
      closing,
      idempotencyKey: "closing-test",
      toStore: false,
    });

  it("empty words with the notice due: the card's list, then the notice, the page's link last", async () => {
    const world = stackWith("");
    await sendCard(world.stack, "", `${notice}\n${page}`);
    const caption = world.sent[0]?.caption ?? "";
    expect(caption).toBe(`${card}\n\n${notice}\n${page}`);
    expect(caption.split("\n").at(-1)).toBe(page);
  });

  it("with words, the closing still ends it after the card's list", async () => {
    const world = stackWith("");
    await sendCard(world.stack, "Bluegrid is the pick.", ` ${notice}`);
    expect(world.sent[0]?.caption).toBe(
      `Bluegrid is the pick.\n\n${card}\n\n${notice}`
    );
  });

  it("no words and no closing: the caption as it was", async () => {
    const world = stackWith("");
    await sendCard(world.stack, "", "");
    expect(world.sent[0]?.caption).toBe(card);
  });
});
