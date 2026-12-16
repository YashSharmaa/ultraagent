/**
 * Where the browser stands is checked in one place, for every cause (decision BW40), and what a site
 * is is decided in one place, for every safety rule (BW41). Read off the source: a tool of the
 * browser worker that acts on a page or reads one gets its browser and its page from
 * `standingBrowser` in `lib/standing.ts`, never `ownedBrowser` itself, so a tool added that does not
 * fails here; and the one-site rules, the share gate's site and the request policy's site compare
 * sites with `ownSiteOf`, never `siteOf`, which takes two tenants of a shared hosting name for one.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const worker = "agent/subagents/browser-agent";
const toolsDirectory = join(worker, "tools");
const tools = readdirSync(toolsDirectory)
  .filter((name) => name.endsWith(".ts"))
  .map((name) => ({
    name,
    source: readFileSync(join(toolsDirectory, name), "utf8"),
  }));

/** A call on a browser's page: what acts on it, reads it, or reaches it by the debugger. */
const pageCall =
  /\.(?:observe|act|target|input|capture|readMedia|upload|download|debugEndpoint)\(/u;

/**
 * The tools that reach a browser some other way, and why. `hand_to_person` hands the browser to the
 * person and back (`handedBrowser`, which works while they hold it): it reads the page's address,
 * its signals and its title only through the screen (BW43), and the next act or read checks where
 * it stands. `manage_browsers` opens and closes browsers and reads no page.
 */
const otherWays = new Map<string, RegExp>([
  ["hand_to_person.ts", /\bhandedBrowser\(/u],
  ["manage_browsers.ts", /\bworkerBrowser\(/u],
]);

describe("where the browser stands, checked in one place (BW40)", () => {
  it("every tool that acts on a page or reads one gets it from standingBrowser", () => {
    const touching = tools.filter(
      ({ source }) =>
        pageCall.test(source) || /\bstandingBrowser\(/u.test(source)
    );
    expect(touching.length).toBeGreaterThanOrEqual(17);
    const outside = touching
      .filter(({ name, source }) => {
        const other = otherWays.get(name);
        if (other !== undefined) return !other.test(source);
        return !/\bstandingBrowser\(/u.test(source);
      })
      .map(({ name }) => name);
    expect(outside).toEqual([]);
  });

  it("no tool gets an owned browser around the check", () => {
    expect(
      tools
        .filter(({ source }) => /\bownedBrowser\(/u.test(source))
        .map(({ name }) => name)
    ).toEqual([]);
    // A browser of the worker's with no page of its own: opening one, and drawing a card.
    expect(
      tools
        .filter(({ source }) => /\bworkerBrowser\(/u.test(source))
        .map(({ name }) => name)
        .toSorted()
    ).toEqual(["manage_browsers.ts", "report_options.ts"]);
  });

  it("checks the page a call ends on before it is read to the model", () => {
    const pageOnSiteBefore = (name: string) => {
      const source = tools.find((tool) => tool.name === name)?.source ?? "";
      const checked = source.lastIndexOf("pageOnSite(");
      const shown = source.lastIndexOf("presentPage(");
      return checked !== -1 && checked < shown;
    };
    expect(pageOnSiteBefore("browser_act.ts")).toBe(true);
    expect(pageOnSiteBefore("site_recipe.ts")).toBe(true);
    // A picture's click or key is checked where it left the browser, and before its picture
    // (third cold check): it has no read behind where it leads.
    const pictures =
      tools.find((tool) => tool.name === "computer_action.ts")?.source ?? "";
    const checked = pictures.lastIndexOf("standsAfter()");
    expect(checked).toBeGreaterThan(-1);
    expect(checked).toBeLessThan(pictures.lastIndexOf(".capture("));
    // By its address first, nothing dismissed on a page it has not passed (BW46).
    expect(pictures).toMatch(/\bstandingPage\(/u);
    expect(pictures.match(/await standsAfter\(\)/gu)?.length).toBe(3);
  });

  it("no tool reaches the port around the check, by the stack or through a helper (third cold check)", () => {
    // The turn's stack holds the browser port itself: a tool that took it from there would act and
    // read with no check, whatever else it calls.
    expect(
      tools
        .filter(({ source }) =>
          /\bturnStack\(|\bstack\.browser\b/u.test(source)
        )
        .map(({ name }) => name)
    ).toEqual([]);
    // A helper in lib/ that opened the worker's browser itself would hand a tool a port with no
    // check behind it: only session.ts, which defines the ways in, does.
    const lib = join(worker, "lib");
    const helpers = readdirSync(lib, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".ts") && !name.includes("tests"))
      .filter((name) =>
        /\bworkerBrowser\(|\bhandedBrowser\(|\bstack\.browser\b/u.test(
          readFileSync(join(lib, name), "utf8")
        )
      )
      .toSorted();
    expect(helpers).toEqual(["session.ts"]);
  });

  it("is the only place that gets an owned browser for a page, but the commit gate's question", () => {
    const lib = join(worker, "lib");
    const callers = readdirSync(lib)
      .filter((name) => name.endsWith(".ts"))
      .filter((name) =>
        /\bownedBrowser\(/u.test(readFileSync(join(lib, name), "utf8"))
      )
      .toSorted();
    // `session.ts` defines it; `commit.ts` reads a press's element for the person's question
    // before the call runs, and gives the browser back after their answer (open: BW40's row).
    expect(callers).toEqual(["commit.ts", "session.ts", "standing.ts"]);
  });
});

/** A call of `siteOf` itself, not of `ownSiteOf` or a method of that name. */
const siteOfCall = /(?<![A-Za-z_.$])siteOf\(/u;

describe("what a site is, in one place (BW41)", () => {
  it("the one-site rules, followed sites, the share gate and the request policy use ownSiteOf", () => {
    for (const path of [
      `${worker}/tools/browser_act.ts`,
      `${worker}/tools/share_details.ts`,
      `${worker}/tools/fill_stand_ins.ts`,
      `${worker}/tools/site_recipe.ts`,
      `${worker}/tools/upload_file.ts`,
      `${worker}/tools/hand_cart_over.ts`,
      `${worker}/tools/hand_upi_to_app.ts`,
      `${worker}/tools/manage_browsers.ts`,
      `${worker}/lib/standing.ts`,
      `${worker}/lib/look-only.ts`,
      `${worker}/lib/offer-pass.ts`,
      `${worker}/lib/reading.ts`,
      "core/browser/steps.ts",
    ]) {
      expect({
        path,
        calls: siteOfCall.test(readFileSync(path, "utf8")),
      }).toEqual({ path, calls: false });
    }
  });

  it("the request policy compares sites with ownSiteOf", () => {
    const source = readFileSync("core/ports/browser.ts", "utf8");
    const policy = source.slice(
      source.indexOf("export function pageRequestAllowed("),
      source.indexOf("export interface CreateBrowser")
    );
    expect(policy).toContain("ownSiteOf(");
    expect(siteOfCall.test(policy)).toBe(false);
  });

  it("the commit gate's share check (`mayShare`) compares sites with ownSiteOf", () => {
    const source = readFileSync(`${worker}/lib/commit.ts`, "utf8");
    const start = source.indexOf("export function mayShare(");
    const body = source.slice(start, source.indexOf("\n}\n", start));
    expect(body).toContain("ownSiteOf(");
    expect(siteOfCall.test(body)).toBe(false);
  });
});
