/**
 * A proof card shows plain step words, the figures and the check's verdict, never a command, a
 * path, error output or a traceback (OS-2, ruling E3). The replay's S03 card showed `cd` lines and
 * `[stderr]`, and S28's a design-skill file and a `ModuleNotFoundError` traceback. The records below
 * are as our code writes them (`agent/subagents/code-agent/lib/runs.ts`, `python_session.ts`); the
 * far variants are a Python cell that timed out and a password that did not open a PDF.
 */
import { describe, expect, it } from "vitest";
import type { EvidenceItem } from "@core/orchestration/report";
import { storedPageSchema } from "@core/pages/model";

const { proofPageOf } = await import("@agent/lib/compute/proof-page");

// SAFETY: A task row with the fields the page reads.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A task row with the fields the page reads.
const root = {
  label: "Supplier invoice against the order",
  judged: null,
} as never;

const runs: EvidenceItem[] = [
  {
    id: "r1",
    kind: "execution",
    source: "bash",
    text: "Ran on the job's own machine (command 36b90ef769f8): cd /workspace/projects/supplier-60b9fe || { mkdir -p /workspace/projects/supplier-60b9fe; }; python3 work/check.py\nExit code 1 after 0.1 s.\nIt printed nothing.\n[stderr]\nbash: line 1: cd: /workspace/projects/supplier-60b9fe: No such file or directory",
  },
  {
    id: "r2",
    kind: "execution",
    source: "bash",
    text: "Ran on the job's own machine (command 514c0e33fdb4): python -c 'import fitz'\nExit code 127 after 0.1 s.\nIt printed (the end of it):\n/opt/ffmpeg/bin/ffmpeg\n[stderr]\nTraceback (most recent call last)\n File \"<string>\", line 1, in <module>\nModuleNotFoundError: No module named 'fitz'",
  },
  {
    id: "r3",
    kind: "execution",
    source: "bash",
    text: "Ran on the job's own machine (command a8a4177daff5): cat $HOME/.agents/skills/design/references/design-images.md\nExit code 0 after 1.6 s.\nIt printed (the end of it):\n# Design: images",
  },
  {
    id: "r4",
    kind: "execution",
    source: "python_session",
    text: "Ran in the Python session of project ledger on the job's own machine (cell 0a1b2c3d4e5f): df = pd.read_csv('/workspace/in/ledger.csv')\nIt stopped: past its time, and was interrupted.\nIt printed nothing.\n[error]\nKeyboardInterrupt",
  },
  {
    id: "r5",
    kind: "execution",
    source: "unlock_file",
    text: "The password they gave did not open statement.pdf (exit code 2).",
  },
];

function pageOf(evidence: readonly EvidenceItem[]) {
  return proofPageOf({
    root,
    evidence,
    trustLine: undefined,
    madeBy: "Made by Testbot",
    checkedAt: 1,
    until: 2,
  });
}

describe("a proof card's steps (OS-2, E3)", () => {
  it("never shows a command, a path, error output or a traceback", () => {
    const page = pageOf(runs);
    expect(storedPageSchema.safeParse(page).success).toBe(true);
    const words = JSON.stringify(page);
    for (const machine of [
      "cd ",
      "/workspace",
      "$HOME",
      "[stderr]",
      "[error]",
      "Traceback",
      "ModuleNotFoundError",
      "No such file",
      "python",
      "import ",
      "command 36b90ef769f8",
      "exit code",
      "Exit code",
      "KeyboardInterrupt",
      "It printed",
    ]) {
      expect(words).not.toContain(machine);
    }
  });

  it("says each step in plain words, how it ended and how long it took", () => {
    const ran = pageOf(runs).sections.find(
      (section) => section.heading === "What ran"
    );
    const [steps, failed] = ran?.blocks ?? [];
    expect(steps).toEqual({
      type: "steps",
      items: [
        {
          title: "Ran a command on the job's own machine",
          text: "Stopped with an error after 0.1 s.",
        },
        {
          title: "Ran a command on the job's own machine",
          text: "Stopped with an error after 0.1 s.",
        },
        {
          title: "Ran a command on the job's own machine",
          text: "Finished in 1.6 s.",
        },
        {
          title: "Ran Python on the job's own machine",
          text: "Stopped: it ran past its time.",
        },
      ],
    });
    const went = pageOf(runs).sections.find(
      (section) => section.heading === "What went in"
    );
    expect(went?.blocks).toEqual([
      {
        type: "list",
        items: [
          "Tried the password they gave on a locked PDF, and it did not open it",
        ],
      },
    ]);
    expect(failed).toEqual({
      type: "text",
      text: "2 steps stopped with an error. What they printed is kept on the job's record, not shown here.",
    });
  });

  it("says nothing of an error where every step finished", () => {
    const ran = pageOf(runs.slice(2, 3)).sections.find(
      (section) => section.heading === "What ran"
    );
    expect(ran?.blocks).toHaveLength(1);
  });

  it("carries the conversation's zone, so its day reads on their clock (OS-5)", () => {
    const page = proofPageOf({
      root,
      evidence: runs,
      trustLine: undefined,
      madeBy: "Made by Testbot",
      checkedAt: 1,
      until: 2,
      zone: "Asia/Kolkata",
    });
    expect(page.zone).toBe("Asia/Kolkata");
  });
});
