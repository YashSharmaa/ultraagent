import { describe, expect, it } from "vitest";
import { fittingWorkReaction, landedReaction, readMessage } from "../triage";

const read = (body: string) => readMessage({ body, attachments: [] });

describe("what goes on a message to say it landed (decision WV6)", () => {
  it("puts eyes on a request being read, and never on a short reply", () => {
    const request = read("what's the total and is anything odd here?");
    expect(landedReaction(request, "looking")).toBe("looking");
    for (const reply of ["yes", "you guess", "either"]) {
      expect(landedReaction(read(reply), "looking")).toBeUndefined();
    }
  });

  it("still lets a reminder say it was noted, whatever its length", () => {
    expect(landedReaction(read("ok"), "reminder")).toBe("reminder");
  });

  it("puts no tick on a request about a death", () => {
    expect(fittingWorkReaction("done", "find a florist for the funeral")).toBe(
      undefined
    );
    expect(fittingWorkReaction("done", "find a florist for friday")).toBe(
      "done"
    );
  });
});
