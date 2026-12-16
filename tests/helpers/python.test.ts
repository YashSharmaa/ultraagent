/**
 * The Python suites' gate (cold audit c1 scripts-db-tests-7 and 161): with no python3 they skip
 * loudly, and under CI they fail, never skip without a word.
 */
import { describe, expect, it, vi } from "vitest";
import { pythonForSuite, readyForSuite } from "./python";

// A PATH that holds no python3 (macOS keeps one in /usr/bin, Homebrew another in /opt/homebrew).
const noPython = { PATH: "/nonexistent-b2e" };

describe("a suite that needs python3", () => {
  it("throws under CI when there is none, naming the suite and the tool", () => {
    expect(() =>
      pythonForSuite("the data skill", { ...noPython, CI: "1" })
    ).toThrow(/the data skill: python3 not found/u);
    expect(() =>
      pythonForSuite("the data skill", { ...noPython, CI: "true" })
    ).toThrow(/python3 not found/u);
  });

  it("skips loudly outside CI, saying so on stderr", () => {
    const write = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    try {
      expect(pythonForSuite("the data skill", noPython)).toBe(false);
      expect(write).toHaveBeenCalledWith(
        expect.stringMatching(/^SKIPPED the data skill: python3 not found/u)
      );
    } finally {
      write.mockRestore();
    }
  });

  it("runs when what it needs is here", () => {
    expect(readyForSuite("pillow", true, "uv", { CI: "1" })).toBe(true);
    expect(() =>
      readyForSuite("pillow", false, "uv with pillow", { CI: "1" })
    ).toThrow(/pillow: uv with pillow not found/u);
  });
});
