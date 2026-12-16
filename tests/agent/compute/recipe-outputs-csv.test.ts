/**
 * A recipe's CSV, through the check its run's files go through (S1, decision B2S1). A recipe kept
 * before the semicolon and bar readings (A2B8) has no code job to write its file another way, so a
 * run whose CSV is refused says which file and why, and an ordinary statement whose first column
 * is a signed amount is kept as it always was. Made-up files; nothing is stored.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { keepRecipeOutputs } from "@agent/lib/compute/recipe-outputs";
import { stoppedLine } from "@agent/lib/compute/recipe-runs";
import controlPlane from "@config/control-plane";

const kept = vi.hoisted(() => {
  const names: string[] = [];
  return { names };
});

vi.mock("@agent/lib/documents/files", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  keepMadeFile: async (input: { readonly file: { readonly name: string } }) => {
    kept.names.push(input.file.name);
    return { row: { id: `made-${String(kept.names.length)}` } };
  },
}));

function run(name: string, text: string) {
  return keepRecipeOutputs({
    // SAFETY: a CSV is judged before the stack is used, and a kept one goes to the mocked keepMadeFile.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- No port of the stack is reached here.
    stack: { media: {} } as never,
    ctl: { market: "au", signal: new AbortController().signal },
    plane: controlPlane,
    conversationId: "conversation-1",
    userId: "user-1",
    market: "au",
    made: [
      {
        path: `out/${name}`,
        title: "Your statement",
        name,
        bytes: new TextEncoder().encode(text),
      },
    ],
    now: Date.parse("2026-11-19T09:00:00Z"),
  });
}

describe("a recipe's CSV (S1)", () => {
  beforeEach(() => {
    kept.names.length = 0;
  });

  it("keeps a statement whose first column is a signed amount", async () => {
    const result = await run(
      "statement.csv",
      "amount,description\n-12.50,Groceries\n+200.00,Salary\n"
    );
    expect(result).toEqual({
      ok: true,
      made: [{ id: "made-1", title: "Your statement", kind: "file" }],
    });
    expect(kept.names).toEqual(["statement.csv"]);
  });

  it("says which file was refused, and why, so its person can be told", async () => {
    const result = await run(
      "statement.csv",
      "amount,description\n-12.50,Coffee (large)\n"
    );
    expect(result).toEqual({
      ok: false,
      failure: "made_refused",
      refused: {
        title: "Your statement",
        why: "csv_formula",
        detail:
          "read by semicolons, as a spreadsheet set to a decimal comma opens a CSV, row 2 is one cell that starts with a sign and has a word before a bracket, as a function call does",
      },
    });
    expect(kept.names).toEqual([]);
  });
});

describe("a recipe's refused CSV, in its person's words (S1)", () => {
  it("names the file and the reason", () => {
    expect(
      stoppedLine("Payouts", "made_refused", undefined, {
        title: "Your statement",
      })
    ).toBe(
      "Payouts couldn't run this time: its file “Your statement” has a cell a spreadsheet could run as a formula, so I didn't send it."
    );
    expect(stoppedLine("Payouts", "made_refused")).toBe(
      "Payouts couldn't run this time: a file it made wasn't safe to send."
    );
  });
});
