/**
 * BW30: where a browser job's next step was on a site nothing on its page led to, its answer says
 * so with that site's front page, from code's own record (`browser_elsewhere`), and never from the
 * worker's words; a page of that site the job read afterwards takes it back off.
 */
import { describe, expect, it } from "vitest";
import { elsewhereSites } from "../report";
import type { EvidenceItem } from "../report";

const kept = (url: string, text: string): EvidenceItem => ({
  id: `elsewhere-${text}`,
  kind: "tool_result",
  source: "browser_elsewhere",
  url,
  text,
});

describe("the sites a browser job could not go on to (BW30)", () => {
  it("names each once, by its front page", () => {
    expect(
      elsewhereSites([
        kept("https://www.skyline.example/", "skyline.example"),
        kept("https://www.skyline.example/", "skyline.example"),
      ])
    ).toEqual([{ site: "skyline.example", url: "https://skyline.example/" }]);
  });

  it("drops one the job reached after all, and reads no other source or kind", () => {
    const read: EvidenceItem = {
      id: "p1",
      kind: "page",
      source: "browser_snapshot",
      url: "https://www.skyline.example/fares",
      text: "Fares",
    };
    expect(
      elsewhereSites([
        kept("https://www.skyline.example/", "skyline.example"),
        read,
      ])
    ).toEqual([]);
    expect(
      elsewhereSites([
        { ...kept("https://a.example/", "a.example"), source: "browser_act" },
        { ...kept("https://b.example/", "b.example"), kind: "refused" },
      ])
    ).toEqual([]);
  });
});
