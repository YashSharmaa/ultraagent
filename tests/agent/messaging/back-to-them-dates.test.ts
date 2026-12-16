/**
 * Every tool whose words only come back to the person (`reach: "back_to_them"`, decision Y1), and
 * what it now asks when a time in it only a page, a mail or a forward had (342, the founders'
 * answer of 2026-11-19; ruling R6; C3B3). The rule is at the root, `judgeValue`, so each caller
 * with a `date` slot asks once with the time shown; one with no `date` slot is unchanged. A new
 * caller fails the list here until it is named with what it asks. Pure: the real tools table, the
 * real judge, and the source of `agent/tools` read as text.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { toolEntryOf } from "@core/control-plane/decide";
import { judgeCall, slotValuesOf } from "@core/safety/provenance";
import type { SlotEvidence } from "@core/safety/provenance";
import { digestHolds, digestOf } from "@core/safety/read-digest";
import {
  addressPiecesToRemember,
  addressesToRemember,
  tokensToRemember,
} from "@core/safety/saved-text";

/** Each back-to-them caller, and what it asks now when only something read had the time. */
const callers = {
  "schedules-create": "asks once, the time shown (only when `say` is set)",
  "schedules-update":
    "no date: back to them only when it pauses or deletes with no new time",
  "automations-create": "asks once, the date shown",
  "automations-update": "asks once, the date shown",
  "monitors-create": "asks once, the date shown",
  "briefs-set": "no date slot: unchanged",
  "remind-at-place": "no date slot: unchanged",
  "week-recap": "no date slot: unchanged",
  "money-note": "asks once, the due date shown (a forwarded bill's own date)",
  "money-update": "no date slot: unchanged",
  "invoice-make": "no date slot: unchanged",
  "invoice-update": "no date slot: unchanged",
  "price-protect": "asks once, the end date shown",
  "google-tasks-add": "asks once, the due date shown",
  // The split in their own chat only (SV2); in a group the same tool is still checked.
  split_bill: "no date slot: unchanged",
  // A running job's new direction, judged as words on a turn that read something (SAF22).
  adjust_task: "no date slot: unchanged",
} as const;

/** Callers whose reach is a function of their own, which a text scan cannot see. */
const reachByFunction = new Set(["schedules-update"]);

const toolsFolder = "agent/tools";

/** Each `slotApproval` in agent/tools whose own text says `back_to_them`. */
function backToThemInSource() {
  const found = new Set<string>();
  for (const file of readdirSync(toolsFolder)) {
    if (!file.endsWith(".ts")) continue;
    const text = readFileSync(join(toolsFolder, file), "utf8");
    const parts = text.split(/slotApproval(?:<[^(]*>)?\(\s*/u).slice(1);
    for (const part of parts) {
      const name = /^"([^"]+)"/u.exec(part)?.[1];
      const reach = /reach:\s*\(\)\s*=>\s*"back_to_them"|"back_to_them"/u.test(
        part.slice(0, 1200)
      );
      if (name && reach) found.add(name);
    }
  }
  return found;
}

const now = Date.parse("2026-11-06T10:00:00+05:30");
const when = "2026-11-07T17:45:00+05:30";
const page = "Renewal is at 17:45 on 7 Nov";

function evidence(own: string): SlotEvidence {
  const digest = digestOf(tokensToRemember(page));
  const addresses = digestOf(addressPiecesToRemember(page));
  const whole = digestOf(addressesToRemember(page));
  return {
    own,
    alsoTheirs: "",
    read: {
      forwarded: "",
      heard: "",
      inRead: (token) => digestHolds(digest, token),
      unseen: false,
    },
    inAddressRead: (token) => digestHolds(addresses, token),
    wholeAddressRead: (form) => digestHolds(whole, form),
    saidYes: () => false,
    issued: () => false,
    inTheirRecords: () => false,
    wroteWhatWasRead: () => false,
    listed: () => false,
    hostVouched: () => false,
    hostHeardOf: () => false,
    now,
    zone: undefined,
  };
}

function dateFieldsOf(tool: string) {
  const slots = toolEntryOf(controlPlane, tool)?.slots ?? {};
  return Object.entries(slots)
    .filter(([, slot]) => slot === "date")
    .map(([field]) => field);
}

describe("a time only something read had, on a tool that only comes back to them (342)", () => {
  it("names every caller in agent/tools, and no other", () => {
    expect([...backToThemInSource(), ...reachByFunction].toSorted()).toEqual(
      Object.keys(callers).toSorted()
    );
  });

  it("has no date to ask about where an update only pauses or deletes", () => {
    // Back to them only with no `timing` (`updateReach`): no date in it reaches the rule.
    expect(dateFieldsOf("schedules-update")).toEqual(["timing"]);
  });

  it("asks once on each caller with a date slot, and not when the time is theirs", () => {
    const direct = Object.entries(callers).filter(
      ([tool]) => !reachByFunction.has(tool)
    );
    for (const [tool, what] of direct) {
      const fields = dateFieldsOf(tool);
      const asks = what.startsWith("asks");
      expect({ tool, dated: fields.length > 0 }).toEqual({
        tool,
        dated: asks,
      });
      for (const field of fields) {
        const values = slotValuesOf({ [field]: "date" }, { [field]: when });
        expect({ tool, field, read: values.length }).toEqual({
          tool,
          field,
          read: 1,
        });
        const theirs = judgeCall({
          values,
          evidence: evidence("remind me at 17:45 tomorrow"),
          reach: "back_to_them",
        });
        const pageOnly = judgeCall({
          values,
          evidence: evidence("what does that say"),
          reach: "back_to_them",
        });
        expect({ tool, field, theirs: theirs.length }).toEqual({
          tool,
          field,
          theirs: 0,
        });
        expect({
          tool,
          field,
          holds: pageOnly.map((hold) => hold.slot),
        }).toEqual({ tool, field, holds: ["date"] });
      }
    }
  });
});
