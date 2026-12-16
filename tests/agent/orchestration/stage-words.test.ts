/**
 * Where a booking got to, said in the config's own words (decisions VC1 and VC2): each stage short
 * of a receipt says nothing was booked, and a press nothing confirmed says so with the page's words.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { stageAfterPress, stageWords } from "@core/browser/stage";

const fill = (template: string, values: ReadonlyMap<string, string>) =>
  template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values.get(name) ?? whole
  );

describe("the stage line a person reads", () => {
  it("says each stage plainly in the config's copy, and nothing booked at every one short of a receipt", () => {
    const copy = controlPlane.copy.tasks;
    const words = stageWords(copy, {
      stage: "review",
      merchant: "trip.com",
      total: "$612.00",
      currency: "USD",
      what_is_left: "x",
    });
    expect(words && fill(words.template, words.values)).toBe(
      "Reached the review page on trip.com, total US$612.00, nothing booked."
    );
    const unconfirmed = stageWords(
      copy,
      stageAfterPress({
        url: "https://book.example/done",
        button: "Confirm booking",
        total: "$84.00",
        pageText: "",
        confirmed: false,
        quote: "Your payment was not successful.",
      })
    );
    expect(unconfirmed && fill(unconfirmed.template, unconfirmed.values)).toBe(
      'I pressed "Confirm booking" but couldn\'t confirm it went through; the page says: "Your payment was not successful". Please check before trying again.'
    );
    expect(
      stageWords(copy, {
        stage: "confirmed",
        merchant: "book.example",
        total: null,
        currency: null,
        what_is_left: "x",
      })
    ).toBeUndefined();
  });
});
