import { describe, expect, it } from "vitest";
import type { Ctl } from "@core/ports/common";
import { pptxOf } from "@tests/helpers/simple-pptx";
import { localMediaDefinition } from "../definition";

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };

const port = localMediaDefinition.create({
  env: {},
  fetch: () => Promise.reject(new Error("Reading a file needs no network.")),
  now: Date.now,
  routeFor: () => ({ model: "unused" }),
});

const deck = pptxOf([
  {
    title: "Northwind Analytics",
    lines: ["Seed round, $1.5M"],
    notes: "Open with the customer story.",
  },
  {
    title: "Traction",
    lines: ["$42k MRR, up 18% a month", "120 paying teams"],
  },
  {
    title: "The ask",
    lines: ["$1.5M for 18 months of runway"],
    notes: "Lead: Acme Ventures & friends",
  },
]);

describe("a PowerPoint deck, read like a PDF (GAP-36)", () => {
  it("reads every slide in the deck's own order, each with its notes", async () => {
    const read = await port.extractText(
      {
        bytes: deck,
        format: "zip",
        maxChars: 50_000,
        maxInflatedBytes: 4_000_000,
        maxMs: 5000,
      },
      ctl
    );
    expect(read.kind).toBe("pptx");
    expect(read.truncated).toBe(false);
    const first = read.text.indexOf("Slide 1\nNorthwind Analytics");
    const second = read.text.indexOf("Slide 2\nTraction");
    const third = read.text.indexOf("Slide 3\nThe ask");
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBeGreaterThan(first);
    expect(third).toBeGreaterThan(second);
    expect(read.text).toContain("$42k MRR, up 18% a month\n120 paying teams");
    expect(read.text).toContain("Notes: Open with the customer story.");
    expect(read.text).toContain("Notes: Lead: Acme Ventures & friends");
  });

  it("stops at its limit and says so", async () => {
    const read = await port.extractText(
      {
        bytes: deck,
        format: "zip",
        maxChars: 40,
        maxInflatedBytes: 4_000_000,
        maxMs: 5000,
      },
      ctl
    );
    expect(read.truncated).toBe(true);
    expect(read.text.length).toBeLessThanOrEqual(40);
  });
});

describe("a drawing as a document's thumbnail (GAP-50)", () => {
  it("comes back as a JPEG on white, at most 320 on its longer side", async () => {
    const image = await port.rasterizeSvg(
      {
        svg: '<svg width="640" height="400" viewBox="0 0 640 400"><rect width="100%" height="100%" fill="#ffffff"/><text x="20" y="40" font-size="20">Top rows</text></svg>',
        maxMs: 5000,
        format: "jpeg",
        maxSide: 320,
      },
      ctl
    );
    expect(image.mediaType).toBe("image/jpeg");
    expect(Math.max(image.width, image.height)).toBeLessThanOrEqual(320);
    expect(image.bytes[0]).toBe(0xff);
    expect(image.bytes[1]).toBe(0xd8);
  });
});
