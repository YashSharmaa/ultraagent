/**
 * What the figure checks read as "their request" (sb-fix-3, the fifth check's medium): a job's
 * pieces of the person's kind alone, read off its row. An errand's leg is asked their words and the
 * plan's own "{plan}: {step}"; a planner's figure in that step is never theirs.
 */
import { describe, expect, it } from "vitest";
import {
  framedFromModel,
  framedFromPerson,
} from "@core/control-plane/registry/framed";
import { nothingKept, storedOf } from "@core/control-plane/registry/pieces";
import { personWordsOf } from "@db/services/tasks";

describe("their own words of a job, off its row", () => {
  it("reads the person's pieces alone, never a model's or a planner's", () => {
    expect(
      personWordsOf({
        asked: storedOf([
          { framed: framedFromPerson("Book us somewhere in Hobart.") },
          {
            framed: framedFromModel("Stays: A$600 for 3 nights at most"),
            joined: "\n",
          },
        ]),
      })
    ).toBe("Book us somewhere in Hobart.");
  });

  it("reads none where the row records no piece of theirs", () => {
    expect(
      personWordsOf({
        asked: storedOf([{ framed: framedFromModel("Stays: A$600") }]),
      })
    ).toBeUndefined();
    expect(personWordsOf({ asked: nothingKept() })).toBeUndefined();
  });
});
