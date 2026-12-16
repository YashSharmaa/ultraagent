/**
 * "Forget my login for X" on a turn that read someone else's words (SAF11, H3 of the outside
 * review of 3 December): it asked nothing, so a planted line could take a kept sign-in. It now
 * takes the slot approval with its own forget words: unasked only where their own words this turn
 * say to forget or sign out, and otherwise asked, naming the site. On their own turn it still asks
 * nothing (`slotApproval` returns nothing on a session that read nothing).
 */
import type * as EveTools from "eve/tools";
import { describe, expect, it, vi } from "vitest";
import type * as Taint from "@agent/lib/messaging/taint";
import { judgeCall } from "@core/safety/provenance";
import type { SlotEvidence } from "@core/safety/provenance";
import { withEvaluableDynamic } from "@tests/helpers/dynamic";

type Asking = Parameters<
  typeof Taint.slotApproval<{ readonly site: string }>
>[1];

const asked = vi.hoisted(() => new Map<string, Asking>());

vi.mock("eve/tools", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveTools>())
);
vi.mock("@agent/lib/messaging/taint", async (importOriginal) => {
  const original = await importOriginal<typeof Taint>();
  return {
    ...original,
    slotApproval: (tool: string, asking: Asking) => {
      asked.set(tool, asking);
      return original.slotApproval(tool, asking);
    },
  };
});

await import("@agent/tools/forget_login");

function forgetLogin() {
  const asking = asked.get("forget_login");
  if (asking === undefined) throw new Error("forget_login asks nothing.");
  return asking;
}

/** A session that has read a page, and what they typed since. */
function evidence(own: string): SlotEvidence {
  return {
    own,
    alsoTheirs: "",
    read: { forwarded: "", heard: "", inRead: () => false, unseen: false },
    inAddressRead: () => false,
    wholeAddressRead: () => false,
    saidYes: () => false,
    issued: () => false,
    inTheirRecords: () => false,
    wroteWhatWasRead: () => false,
    listed: () => false,
    hostVouched: () => false,
    hostHeardOf: () => false,
    now: Date.parse("2026-12-04T10:00:00+05:30"),
    zone: undefined,
  };
}

/** What a turn that read something holds this call for, with their own words this turn. */
function holdsFor(ownThisTurn: string) {
  return judgeCall({
    values: [],
    evidence: evidence(ownThisTurn),
    theirVerb: forgetLogin().theirVerb?.({ site: "amazon" }),
    ownThisTurn,
  });
}

describe("forget_login on a turn that read something (SAF11)", () => {
  it("goes unasked where their own words say to forget it or sign out", () => {
    expect(holdsFor("forget my login for Amazon")).toEqual([]);
    expect(holdsFor("sign me out of Zomato for good")).toEqual([]);
  });

  it("asks, naming the site, where their words do not", () => {
    expect(holdsFor("what does this email say?")).toEqual([
      expect.objectContaining({ slot: "intent" }),
    ]);
    expect(forgetLogin().ask({ site: "amazon.in" }, "", [])).toBe(
      "Okay to forget your kept sign-in for amazon.in?"
    );
  });
});
