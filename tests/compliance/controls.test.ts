/**
 * A control a regime names has to exist: the code it says runs it, and the test it says
 * proves it, by name. Otherwise an obligation could read as automated on the strength of
 * something nobody can run. Each one stays visible here if it stops existing.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { complianceControls, regimeTable } from "@config/regimes";
import {
  ControlPlaneInvalidError,
  defineRegimes,
} from "@core/control-plane/define";

const controls = Object.entries(complianceControls);

describe("every control in the library", () => {
  it("is not empty", () => {
    expect(controls.length).toBeGreaterThan(10);
  });

  it.each(controls)("%s runs code that exists", (_id, control) => {
    const missing = control.runs.filter((entry) => {
      const [file = "", symbol = ""] = entry.split("#");
      return (
        !existsSync(file) ||
        !new RegExp(
          `export (?:async )?(?:function|const|class) ${symbol}\\b`,
          "u"
        ).test(readFileSync(file, "utf8"))
      );
    });
    expect(missing).toEqual([]);
  });

  it.each(controls)("%s is proved by a test that exists", (_id, control) => {
    const missing = control.proofs.filter(
      // A title as written. `it.each` titles count too, as long as the words are there.
      ({ file, test }) =>
        !existsSync(file) || !readFileSync(file, "utf8").includes(test)
    );
    expect(missing).toEqual([]);
  });
});

describe("a regime that names something that is not there", () => {
  const [regime] = regimeTable;
  if (!regime) throw new Error("No regimes.");
  const obligation = regime.obligations[0];
  if (!obligation) throw new Error("No obligations.");

  it("stops the plane loading, naming the control and the obligation", () => {
    const made = {
      ...regime,
      obligations: [
        {
          ...obligation,
          met: { how: "automated" as const, control: "made.up" },
        },
      ],
    };
    expect(() => defineRegimes([made], complianceControls)).toThrow(
      ControlPlaneInvalidError
    );
    expect(() => defineRegimes([made], complianceControls)).toThrow(
      'names unknown control "made.up"'
    );
  });

  it("is caught as a supporting control as well", () => {
    const made = {
      ...regime,
      obligations: [
        {
          ...obligation,
          met: { how: "counsel" as const, supportedBy: "made.up" },
        },
      ],
    };
    expect(() => defineRegimes([made], complianceControls)).toThrow(
      'names unknown control "made.up"'
    );
  });

  it("refuses a regime listed twice", () => {
    expect(() => defineRegimes([regime, regime], complianceControls)).toThrow(
      "listed twice"
    );
  });
});

describe("the EQ round's control (EQ49)", () => {
  it("is in the library, and New York's emotion-question obligation leans on it", () => {
    expect(complianceControls).toHaveProperty(
      "proactive.no_feelings_questions"
    );
    const newYork = regimeTable.find(({ id }) => id === "us-ny-art47");
    const obligation = newYork?.obligations.find(
      ({ id }) => id === "no-unprompted-emotional-questions"
    );
    expect(obligation?.suggestedControl).toBe(
      "proactive.no_feelings_questions"
    );
    expect(obligation?.met).toEqual({
      how: "counsel",
      supportedBy: "proactive.no_feelings_questions",
    });
  });
});
