/**
 * The relay's census of who is told what (PX21, PX22; the founder, 2026-12-04: a document his
 * cofounder sent never arrived and nobody was told). Every way a relay can end names, for the sender
 * and for the receiver, the line that side reads or the written reason it is told nothing, and no
 * end is silent on both sides but a block's (plan 3.6). The lines are read against the copy, and
 * the sender's lines against the code that says them (`outcomeLine` in `agent/tools/people-send.ts`),
 * so the census cannot drift from what is said. What each line does in a real relay is in `people-relay.test.ts`.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import config from "@config/control-plane";
import { peopleCopySchema } from "@core/circles/people-copy";
import { relayTold } from "@core/circles/relay";
import type { RelayEnd, RelayTold } from "@core/circles/relay";

const copy = peopleCopySchema.parse({});

function lineOf(told: RelayTold) {
  if (!("says" in told)) return "";
  if (told.says === "cardRefusal") return config.copy.cardRefusal;
  return z.string().safeParse(copy[told.says]).data ?? "";
}

function isEnd(key: string): key is RelayEnd {
  return key in relayTold;
}

const ends = Object.entries(relayTold).flatMap(([key, told]) =>
  isEnd(key) ? [{ end: key, told }] : []
);
const afterwards = (end: RelayEnd) =>
  end.startsWith("held_then_") || end === "sent_unread";

describe("every end of a relay tells someone, or says why not (PX21)", () => {
  it("gives each side a line in the copy, or a reason that cites the row it stands on", () => {
    const sides = ends.flatMap(({ end, told }) => [
      { end, side: "sender", told: told.sender },
      { end, side: "receiver", told: told.receiver },
    ]);
    expect(
      sides
        .filter(({ told }) => "says" in told && lineOf(told).trim() === "")
        .map(({ end, side }) => `${end} ${side}`)
    ).toEqual([]);
    expect(
      sides
        .filter(
          ({ told }) =>
            "notTold" in told &&
            (told.notTold.length <= 40 ||
              !/\b(?:[A-Z]{1,3}\d+|plan \d|held_then_sent)\b/u.test(
                told.notTold
              ))
        )
        .map(({ end, side }) => `${end} ${side}`)
    ).toEqual([]);
  });

  it("is silent on both sides only where a block or a removal is (plan 3.6)", () => {
    expect(
      ends
        .filter(
          ({ told }) => !("says" in told.sender) && !("says" in told.receiver)
        )
        .map(({ end }) => end)
    ).toEqual(["held_then_blocked"]);
  });

  it("tells the sender something for every outcome of the send itself", () => {
    const immediate = ends.filter(({ end }) => !afterwards(end));
    expect(immediate.length).toBeGreaterThanOrEqual(10);
    expect(
      immediate
        .filter(({ told }) => !("says" in told.sender))
        .map(({ end }) => end)
    ).toEqual([]);
  });

  it("says no 'Sent' for anything but a send that went, and the hold says what happens next", () => {
    expect(
      ends
        .filter(
          ({ told }) => "says" in told.sender && told.sender.says === "sent"
        )
        .map(({ end }) => end)
        .toSorted((a, b) => a.localeCompare(b))
    ).toEqual(["sent", "sent_unread"]);
    expect(copy.heldLater).toMatch(/later.*no need to send it again/u);
    expect(copy.heldLost).toMatch(/didn't go through/u);
    expect(copy.thingsUnread).toMatch(/haven't read/u);
  });
});

describe("the census is what the sender's code says (PX21)", () => {
  const source = readFileSync("agent/tools/people-send.ts", "utf8");
  const start = source.indexOf("function outcomeLine(");
  const body = source.slice(start, source.indexOf("\n}\n", start));

  it("maps each outcome to the census's line", () => {
    expect(start).toBeGreaterThan(-1);
    const said = new Map<string, string>();
    let pending: string[] = [];
    for (const line of body.split("\n")) {
      const label = /case "([a-z_]+)":/u.exec(line);
      if (label?.[1] !== undefined) pending.push(label[1]);
      if (/default:/u.test(line)) pending.push("default");
      const returned =
        /return fill\(copy\.([A-Za-z]+)/u.exec(line)?.[1] ??
        (/return guardLine\(/u.test(line) ? "guard" : undefined);
      if (returned !== undefined) {
        for (const each of pending) said.set(each, returned);
        pending = [];
      }
    }
    const guards = new Set(["card", "code", "key"]);
    const mismatched = ends
      .filter(({ end }) => !afterwards(end))
      .flatMap(({ end, told }) => {
        const code = said.get(end) ?? said.get("default");
        const census = "says" in told.sender ? told.sender.says : "none";
        if (code === "guard") return guards.has(end) ? [] : [`${end}: guard`];
        return code === census
          ? []
          : [`${end}: code ${String(code)}, census ${census}`];
      });
    expect(mismatched).toEqual([]);
  });

  it("refuses a guard with the census's line", () => {
    const guard = source.slice(
      source.indexOf("function guardLine("),
      source.indexOf("function outcomeLine(")
    );
    expect(guard).toContain('guard === "code") return copy.refusedCode');
    expect(guard).toContain('guard === "key") return copy.refusedKey');
    expect(guard).toContain("cardRefusalText(plane)");
    expect(relayTold.code.sender).toEqual({ says: "refusedCode" });
    expect(relayTold.key.sender).toEqual({ says: "refusedKey" });
    expect(relayTold.card.sender).toEqual({ says: "cardRefusal" });
  });
});
