/**
 * Where a signing-in number's country stands (`numberMarketOf`, the face round's FCO5), and, where
 * it is not open, whether its market keeps a list (the fix stage, UIV3): the web sign-in links the
 * /waitlist page and says access is opening gradually only for a market whose `waitlistAnswer` is
 * `keep`, never for one held, refused or that it cannot place (ruling R6). The real control plane
 * and the real ladder; only the composition's source is stood in for, with no sign-off.
 */
import { describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { waitlistAnswer } from "@core/compliance/blocks";
import { resolveMarketForPhone } from "@core/control-plane/market-resolution";

vi.mock("@db", () => ({ db: {} }));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () => Promise.resolve({ plane: controlPlane, signoffs: [] }),
    },
  },
}));

const { numberMarketOf } = await import("@agent/lib/account/web");

/** The real answer the /waitlist page gives this number, which the sign-in must agree with. */
function pageKeeps(e164: string) {
  const place = resolveMarketForPhone(controlPlane, e164);
  if (place.outcome !== "market") return false;
  return (
    waitlistAnswer(
      { plane: controlPlane, signoffs: [], now: Date.now() },
      place.market
    ) === "keep"
  );
}

describe("a number whose country is not open (UIV3)", () => {
  it("says a list is kept only where the /waitlist page would keep the number", async () => {
    // Argentina, Germany, the UK and a number no market places.
    for (const e164 of [
      "+5491123456789",
      "+4915112345678",
      "+447911123456",
      "+99912345678",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Four numbers, one plane.
      const market = await numberMarketOf(e164);
      if (market.open) continue;
      expect({ e164, list: market.list }).toEqual({
        e164,
        list: pageKeeps(e164),
      });
    }
  });

  it("keeps a list for a waitlist market, and none for a held one", async () => {
    expect(await numberMarketOf("+5491123456789")).toEqual({
      open: false,
      list: true,
    });
    expect(await numberMarketOf("+4915112345678")).toEqual({
      open: false,
      list: false,
    });
    // The e2e-portal lane's not-open number: the screen it waits for is the no-list one.
    expect(await numberMarketOf("+447911123456")).toEqual({
      open: false,
      list: false,
    });
  });
});
