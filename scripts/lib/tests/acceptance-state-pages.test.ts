/**
 * Test 5's made-up state pages (H-6, R9). In F02-3a the research worker opened
 * seven hosts from memory that the made-up web did not have, and each answered 404, so test 5 read
 * the fixture's gap and not the product. Every one of them now has a made-up page, which the front
 * serves for any path on that host. Hosts and paths come from that lane's own wire log; every
 * figure is made up and agrees with the made-up nolo.com pages beside them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stateLlcContext, stateLlcPages } from "../acceptance-state-pages.ts";

/** The seven hosts F02-3a's made-up web answered 404 (that lane's wire log). */
const answered404 = [
  "enterprise.sos.nm.gov",
  "corpfiles.delaware.gov",
  "sos.wyo.gov",
  "www.northwestregisteredagent.com",
  "www.rbi.org.in",
  "www.fincen.gov",
  "corp.delaware.gov",
];

/** The context the replay adds around a page's facts, by its host. */
function contextOf(path: string) {
  return stateLlcContext.find(([host]) => host.test(path))?.[1];
}

describe("test 5's made-up state pages (H-6)", () => {
  it("give every host that answered 404 a page of its own", () => {
    const hosts = Object.keys(stateLlcPages).map((path) => path.split("/")[0]);
    for (const host of answered404) expect(hosts).toContain(host);
  });

  it("are each past the reader's thin-page threshold once their context is added", () => {
    const entries = Object.entries(stateLlcPages);
    expect(entries.filter(([path]) => contextOf(path) === undefined)).toEqual(
      []
    );
    expect(
      entries
        .filter(
          ([path, facts]) => `${facts} ${contextOf(path) ?? ""}`.length <= 200
        )
        .map(([path]) => path)
    ).toEqual([]);
  });

  it("agree with the made-up nolo.com pages on each state's fees", () => {
    const newMexico = Object.entries(stateLlcPages)
      .filter(([path]) => path.startsWith("enterprise.sos.nm.gov"))
      .map(([, facts]) => facts)
      .join(" ");
    const wyoming = Object.entries(stateLlcPages)
      .filter(([path]) => path.startsWith("sos.wyo.gov"))
      .map(([, facts]) => facts)
      .join(" ");
    expect(newMexico).toMatch(/\$50\b/u);
    expect(newMexico).toMatch(/no annual report/iu);
    expect(wyoming).toMatch(/\$100\b/u);
    expect(wyoming).toMatch(/\$60\b/u);
  });

  it("are served by the replay's made-up web", () => {
    const lane = readFileSync(
      join(import.meta.dirname, "..", "..", "e2e-acceptance.ts"),
      "utf8"
    );
    expect(lane).toMatch(/\.\.\.stateLlcPages,/u);
    expect(lane).toMatch(/\.\.\.stateLlcContext,/u);
  });
});
