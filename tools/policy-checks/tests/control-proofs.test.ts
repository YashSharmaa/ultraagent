import { describe, expect, it } from "vitest";
import { controlProofFailures, proofFiles } from "../control-proofs";

const file = "tests/a.test.ts";
const test = "says what it says";
const controls = { "a.control": { proofs: [{ file, test }] } };
const obligations = [{ key: "regime/one", control: "a.control" }];
const passing = {
  file,
  fullName: `a group > ${test}`,
  status: "passed",
};

describe("a control's proof", () => {
  it("counts when its test ran and passed", () => {
    expect(
      controlProofFailures({ controls, obligations, ran: [passing] })
    ).toEqual([]);
  });

  it("does not count when its test did not run at all", () => {
    expect(controlProofFailures({ controls, obligations, ran: [] })).toEqual([
      `a.control: "${test}" did not run, in ${file}.`,
    ]);
  });

  it.each(["failed", "skipped", "pending", "todo"])(
    "does not count when its test was %s",
    (status) => {
      expect(
        controlProofFailures({
          controls,
          obligations,
          ran: [{ ...passing, status }],
        })
      ).toEqual([`a.control: "${test}" ${status}, in ${file}.`]);
    }
  );

  it("does not count a test of that name in another file", () => {
    expect(
      controlProofFailures({
        controls,
        obligations,
        ran: [{ ...passing, file: "tests/b.test.ts" }],
      })
    ).toHaveLength(1);
  });

  it("does not count one case of an it.each passing beside one that failed", () => {
    expect(
      controlProofFailures({
        controls,
        obligations,
        ran: [passing, { ...passing, status: "failed" }],
      })
    ).toHaveLength(1);
  });
});

describe("an obligation marked automated", () => {
  it("cannot name a control that is not there", () => {
    expect(
      controlProofFailures({
        controls,
        obligations: [{ key: "regime/two", control: "made.up" }],
        ran: [passing],
      })
    ).toEqual(["regime/two names made.up, which is not in the library."]);
  });

  it("cannot name a control with no test", () => {
    expect(
      controlProofFailures({
        controls: { "a.control": { proofs: [] } },
        obligations,
        ran: [],
      })
    ).toEqual(["regime/one names a.control, which no test proves."]);
  });
});

describe("what gets run", () => {
  it("is each file once", () => {
    expect(
      proofFiles({
        "a.control": { proofs: [{ file, test }] },
        "b.control": {
          proofs: [
            { file, test: "another" },
            { file: "tests/b.test.ts", test },
          ],
        },
      })
    ).toEqual([file, "tests/b.test.ts"]);
  });
});
