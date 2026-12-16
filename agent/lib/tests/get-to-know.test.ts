/**
 * The chat's get-to-know asks (SMS7): the name first where nothing gives one, then the email once,
 * no sooner than the settings' gap, never both on one turn, and never again once asked or known.
 */
import { describe, expect, it } from "vitest";
import { askDue } from "../messaging/get-to-know";

const from = new Date("2026-11-26T10:00:00Z");
const minute = 60_000;
const base = {
  from,
  knowsName: false,
  hasEmail: false,
  nameAskedAt: null,
  emailAskedAt: null,
  now: from.getTime() + minute,
  emailAfterMs: 30 * minute,
};

describe("which ask is due", () => {
  it("asks the name first, where nothing gives one", () => {
    expect(askDue(base)).toBe("name");
  });

  it("never asks the name of someone whose channel or own words gave one", () => {
    expect(askDue({ ...base, knowsName: true })).toBeUndefined();
  });

  it("asks the email only after its gap from the name's ask, and never on the same turn", () => {
    const asked = new Date(from.getTime() + minute);
    expect(
      askDue({ ...base, nameAskedAt: asked, now: asked.getTime() })
    ).toBeUndefined();
    expect(
      askDue({
        ...base,
        nameAskedAt: asked,
        now: asked.getTime() + 30 * minute,
      })
    ).toBe("email");
  });

  it("asks the email of someone known by name, after the gap from when they came in", () => {
    expect(
      askDue({ ...base, knowsName: true, now: from.getTime() + 29 * minute })
    ).toBeUndefined();
    expect(
      askDue({ ...base, knowsName: true, now: from.getTime() + 30 * minute })
    ).toBe("email");
  });

  it("asks each once, and never the email they already gave", () => {
    const later = from.getTime() + 90 * minute;
    expect(
      askDue({
        ...base,
        nameAskedAt: from,
        emailAskedAt: from,
        now: later,
      })
    ).toBeUndefined();
    expect(
      askDue({ ...base, nameAskedAt: from, hasEmail: true, now: later })
    ).toBeUndefined();
  });
});
