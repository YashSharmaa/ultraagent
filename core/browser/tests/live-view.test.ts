/**
 * PCM5: a picture of where the browser is goes while a job works only in a booking flow as our code
 * holds it, never as words say. A hotel ask asked which to book; its browser's
 * picture of one hotel's date picker went between "On it" and the answer, saying "Nothing is
 * confirmed yet." where nothing was being confirmed.
 */
import { describe, expect, it } from "vitest";
import { pictureGoesWhileWorking } from "@core/browser/live-view";

describe("a picture goes while the job works only in a booking flow (PCM5)", () => {
  it("holds a choose question's picture of a hotel page or its date picker", () => {
    // `details` is any page with an empty field labelled for an email or a phone: a hotel's own
    // page with a newsletter box reads as one, so the page alone never opens it (cold check).
    for (const stage of [undefined, "search", "details"] as const) {
      expect(
        pictureGoesWhileWorking({
          yesOnRecord: false,
          commitInReach: false,
          stage,
        })
      ).toBe(false);
    }
  });

  it("sends it at a step of a booking code read off the page", () => {
    for (const stage of [
      "cart",
      "review",
      "confirmed",
      "unconfirmed",
    ] as const) {
      expect(
        pictureGoesWhileWorking({
          yesOnRecord: false,
          commitInReach: false,
          stage,
        })
      ).toBe(true);
    }
  });

  it("sends a details step where the run is doing a booking there", () => {
    expect(
      pictureGoesWhileWorking({
        yesOnRecord: false,
        commitInReach: true,
        stage: "details",
      })
    ).toBe(true);
  });

  it("sends it with their yes on the record, or a press that commits pressed or asked about", () => {
    expect(
      pictureGoesWhileWorking({
        yesOnRecord: true,
        commitInReach: false,
        stage: undefined,
      })
    ).toBe(true);
    expect(
      pictureGoesWhileWorking({
        yesOnRecord: false,
        commitInReach: true,
        stage: "search",
      })
    ).toBe(true);
  });
});
