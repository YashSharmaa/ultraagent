/**
 * Each of these answers was checked against the vendor's real API on 2026-11-04: it took
 * the real file and the one with only an owner's password, and answered 400 invalid_file
 * to the rest. One such 400 would otherwise fail every later turn of a session.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";
import { simplePdf } from "@tests/helpers/simple-pdf";
import { localMediaDefinition } from "../definition";

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };
const fixture = (name: string) =>
  new Uint8Array(readFileSync(`tests/fixtures/media/${name}`));

const port = localMediaDefinition.create({
  env: {},
  fetch: () => Promise.reject(new Error("Checking a file needs no network.")),
  now: Date.now,
  routeFor: () => ({ model: "unused" }),
});

async function outcome(bytes: Uint8Array, maxMs = 10_000) {
  return port.checkPdf({ bytes, maxMs, maxTextChars: 100_000 }, ctl).then(
    (checked) => `opens, ${String(checked.pages)} page`,
    (cause: unknown) =>
      cause instanceof PortError ? cause.code : "something else"
  );
}

const invoice = fixture("invoice.pdf");

const read = (bytes: Uint8Array, maxTextChars = 100_000) =>
  port.checkPdf({ bytes, maxMs: 10_000, maxTextChars }, ctl);

describe("what a PDF says", () => {
  it("reads the words on every page, because a model reads them all", async () => {
    const { pages, text, truncated } = await read(
      simplePdf({
        pages: [["the first page"], ["the second page", "with two lines"]],
      })
    );
    expect(pages).toBe(2);
    expect(truncated).toBe(false);
    expect(text).toContain("the first page");
    expect(text).toContain("the second page");
    expect(text).toContain("with two lines");
  });

  it("reads a real one, with a real font in it", async () => {
    const { text } = await read(invoice);
    expect(text.trim().length).toBeGreaterThan(0);
  });

  it("reads what is filled in on a form, where a card number would go", async () => {
    const { text } = await read(
      simplePdf({
        pages: [["a booking form"]],
        formValue: "4242 4242 4242 4242",
      })
    );
    expect(text).toContain("4242 4242 4242 4242");
  });

  it("reads its properties, which a person can type in too", async () => {
    const { text } = await read(
      simplePdf({ pages: [["hello"]], title: "card 4242 4242 4242 4242" })
    );
    expect(text).toContain("4242 4242 4242 4242");
  });

  it("says when there is more than it read, so nobody can vouch for the rest", async () => {
    const { text, truncated } = await read(
      simplePdf({ pages: [["x".repeat(80)], ["y".repeat(80)]] }),
      50
    );
    expect(truncated).toBe(true);
    expect(text).toHaveLength(50);
  });

  it("calls a page it cannot read damaged, rather than saying it holds nothing", async () => {
    const answer = await outcome(
      new TextEncoder().encode(
        "%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n"
      )
    );
    expect(answer).toBe(mediaFailureCodes.unreadable);
  });
});

describe("whether a PDF will open", () => {
  it("opens a real one", async () => {
    expect(await outcome(invoice)).toBe("opens, 1 page");
  });

  it("opens one with only an owner's password, because anyone can", async () => {
    expect(await outcome(fixture("owner-locked.pdf"))).toBe("opens, 1 page");
  });

  it("calls one that needs a password locked", async () => {
    expect(await outcome(fixture("locked.pdf"))).toBe(
      mediaFailureCodes.encrypted
    );
  });

  it.each([
    [
      "a header and an end marker",
      new TextEncoder().encode("%PDF-1.7\ngarbage\n%%EOF\n"),
    ],
    ["half a real file", invoice.subarray(0, invoice.length >> 1)],
    [
      "half a real file with a false ending",
      new Uint8Array(
        Buffer.concat([
          invoice.subarray(0, invoice.length >> 1),
          Buffer.from("\n%%EOF\n"),
        ])
      ),
    ],
    ["an empty file", new Uint8Array()],
    ["noise", new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 9, 8, 7, 6, 5])],
  ])("calls %s damaged", async (_label, bytes) => {
    expect(await outcome(bytes)).toBe(mediaFailureCodes.unreadable);
  });

  it("stops at its time limit, and keeps everyone else moving meanwhile", async () => {
    let longestStall = 0;
    let last = Date.now();
    const ticker = setInterval(() => {
      longestStall = Math.max(longestStall, Date.now() - last);
      last = Date.now();
    }, 2);
    expect(await outcome(invoice, 1)).toBe(mediaFailureCodes.timedOut);
    clearInterval(ticker);
    expect(longestStall).toBeLessThan(100);
  });
});
