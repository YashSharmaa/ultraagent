/**
 * The published crisis protocol, with the count some states ask to see next to it. What the page
 * can get wrong is a number it did not read, so that is the failure this is written against.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import controlPlane from "@config/control-plane";
import type { crisisCountsSchema } from "@core/compliance/public-record";

interface HoistedAnswer {
  answer?: z.infer<typeof crisisCountsSchema> | undefined;
}
const asked = vi.hoisted((): HoistedAnswer => ({}));

vi.mock("@app/_lib/agent-record", () => ({
  readCrisisCounts: () =>
    asked.answer
      ? Promise.resolve(asked.answer)
      : Promise.reject(new Error("Nothing answered.")),
}));

const { default: CrisisProtocolPage } = await import("@app/trust/crisis/page");

const rendered = async () => renderToStaticMarkup(await CrisisProtocolPage());

beforeEach(() => {
  asked.answer = undefined;
});

describe("the crisis protocol page", () => {
  it("says what it does, in the words in config, with the product's name", async () => {
    asked.answer = { reviewed: true, year: 2026, total: 0, states: [] };
    const page = await rendered();
    expect(page).toContain(controlPlane.product.name);
    expect(page).not.toContain("{{name}}");
    expect(page).toContain("sends the referral again");
  });

  it("gives last year's number as the server read it", async () => {
    asked.answer = {
      reviewed: true,
      year: 2026,
      total: 17,
      states: [{ state: "WA", referrals: 17 }],
    };
    const page = await rendered();
    expect(page).toContain("In 2026");
    expect(page).toContain("17 crisis referrals");
    expect(page).not.toContain("{{count}}");
  });

  it("says a published count includes people who were not in danger, because it does", async () => {
    asked.answer = { reviewed: true, year: 2026, total: 1, states: [] };
    expect(await rendered()).toContain("people who were not in danger");
  });

  it("shows no number until a person has looked over one", async () => {
    asked.answer = { reviewed: false, year: 2026 };
    const page = await rendered();
    expect(page).toContain("waiting for a person");
    expect(page).toContain("2026");
    expect(page).not.toMatch(/gave \d+ crisis referrals/u);
    expect(page).not.toContain("{{year}}");
  });

  it("shows no number at all when it could not read one", async () => {
    const page = await rendered();
    expect(page).toContain("could not be read");
    expect(page).not.toMatch(/gave \d+ crisis referrals/u);
  });
});
