/**
 * The words of this declaration that `/trust` prints (am-close, AMH15): the open-retention
 * exception's note and the residency notes. They speak of a kind of vendor, never its name, and
 * never of zero retention, which this vendor's terms do not give, and they stay true to its DPA:
 * kept for the agreement's term, deleted within 90 days of its end, at status internal only.
 */
import { describe, expect, it } from "vitest";
import { resendMailDefinition } from "../definition";

const { handling } = resendMailDefinition;
const exception = handling.namedExceptions.find(
  ({ id }) => id === "open-retention"
);
const printed = [
  exception?.note ?? "",
  handling.processing.note ?? "",
  handling.atRest.note ?? "",
];

describe("the agent mail vendor's words on the public record", () => {
  it("name no vendor and say nothing of zero retention", () => {
    for (const words of printed) {
      expect(words).not.toMatch(/resend/iu);
      expect(words).not.toMatch(/zero[- ]?(?:data[- ]?)?retention|\bzdr\b/iu);
    }
  });

  it("say what the agreement says, and where it is used", () => {
    expect(exception?.covers).toEqual(["retention"]);
    expect(exception?.note).toContain("for the agreement's term");
    expect(exception?.note).toContain("no fixed number of days");
    expect(exception?.note).toContain("within 90 days of its end");
    expect(exception?.note).toContain("at status internal only");
  });

  // The addresses are guessable and the service receives all mail to the domain (AMH5), so the
  // record never says only our testers' own mail goes there (am-proof, AMH21): it says whose the
  // addresses are, and that mail to them reaches it whoever sends it.
  it("never says only our testers' own mail reaches it, and says mail reaches it whoever sends it", () => {
    expect(exception?.note).not.toMatch(/only mail/iu);
    expect(exception?.note).toContain(
      "Every address given out on its domain is one of our own testers'"
    );
    expect(exception?.note).toContain("whoever sends it");
  });
});
