/**
 * Keynote, Pages and Numbers files read through the PDF preview inside them (decision MOF5): the
 * words of every page come from the same PDF reader as any PDF, inside the file's own inflation
 * budget, and a newer file with no PDF inside is refused in words that say what to send instead.
 * Each fixture is built here: an iWork package's index part and its `QuickLook/Preview.pdf`.
 */
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";
import { simplePdf } from "@tests/helpers/simple-pdf";
import { localMediaDefinition } from "../definition";

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };
const port = localMediaDefinition.create({
  env: {},
  fetch: () => Promise.reject(new Error("Reading a file needs no network.")),
  now: Date.now,
  routeFor: () => ({ model: "unused" }),
});

const preview = () =>
  new Uint8Array(
    simplePdf({
      pages: [
        ["Launch plan for the spring range"],
        ["Budget 42,000 and three hires"],
      ],
    })
  );

function read(
  bytes: Uint8Array,
  maxInflatedBytes = 8 * 1024 * 1024,
  iwork = true
) {
  return port.extractText(
    {
      bytes,
      format: "zip",
      maxChars: 100_000,
      maxInflatedBytes,
      maxMs: 15_000,
      iwork,
    },
    ctl
  );
}

describe("a Keynote, Pages or Numbers file", () => {
  it("is read from the preview PDF inside a Keynote package", async () => {
    const keynote = zipSync({
      "index.apxl": new TextEncoder().encode("<key:presentation/>"),
      "QuickLook/Preview.pdf": preview(),
      "QuickLook/Thumbnail.jpg": new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    });
    const read1 = await read(keynote);
    expect(read1.kind).toBe("iwork");
    expect(read1.text).toContain("Launch plan for the spring range");
    expect(read1.text).toContain("Budget 42,000 and three hires");
  });

  it("is read from a zipped Pages package, with its folder in front", async () => {
    const pages = zipSync({
      "Letter.pages/Index/Document.iwa": new Uint8Array([0, 1, 2]),
      "Letter.pages/QuickLook/Preview.pdf": preview(),
    });
    expect((await read(pages)).text).toContain("Launch plan");
  });

  it("is refused, saying to export it, when it holds no PDF preview", async () => {
    const newer = zipSync({
      "Index/Document.iwa": new Uint8Array([0, 1, 2]),
      "preview.jpg": new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    });
    const failure = await read(newer).then(
      () => undefined,
      (cause: unknown) => cause
    );
    expect(failure).toBeInstanceOf(PortError);
    expect(failure).toMatchObject({ code: mediaFailureCodes.unsupported });
    expect(failure instanceof PortError ? failure.message : "").toContain(
      "export it as a PDF"
    );
  });

  it("stops a preview that expands past the file's budget, as any entry does", async () => {
    const keynote = zipSync({
      "index.apxl": new TextEncoder().encode("<key:presentation/>"),
      "QuickLook/Preview.pdf": preview(),
    });
    const failure = await read(keynote, 64).then(
      () => undefined,
      (cause: unknown) => (cause instanceof PortError ? cause.code : "other")
    );
    expect(failure).toBe(mediaFailureCodes.tooLarge);
  });

  it("is refused as before where the switch is off (officeExtras, FD1)", async () => {
    const keynote = zipSync({
      "index.apxl": new TextEncoder().encode("<key:presentation/>"),
      "QuickLook/Preview.pdf": preview(),
    });
    const failure = await read(keynote, 8 * 1024 * 1024, false).then(
      () => undefined,
      (cause: unknown) => (cause instanceof PortError ? cause.code : "other")
    );
    expect(failure).toBe(mediaFailureCodes.unsupported);
  });

  it("leaves an ordinary zip that only holds a file called Preview.pdf to the office reader", async () => {
    const other = zipSync({ "QuickLook/Preview.pdf": preview() });
    const failure = await read(other).then(
      () => undefined,
      (cause: unknown) => (cause instanceof PortError ? cause.code : "other")
    );
    expect(failure).toBe(mediaFailureCodes.unsupported);
  });
});
