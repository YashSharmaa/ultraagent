/**
 * The appointment vertical's own rules: the policy said before the yes and checked at each write,
 * only what a provider's form needs leaving for it, reminders and receipts from the record,
 * and a place's own clock.
 */
import { describe, expect, it } from "vitest";
import {
  instantAtPlace,
  instantToWall,
  wallToInstant,
} from "@core/ports/booking/appointments";
import { clientFor, keptOf, reasonFor } from "../client";
import { cancelVerdict, policyLines } from "../policy";
import { receiptLines, remindersFor } from "../record";
import type { AppointmentRecord } from "../record";

describe("an appointment's policy", () => {
  const policy = {
    cancelBy: "2026-12-02T10:00:00+11:00",
    noShowFee: { amountMinor: 3000, currency: "AUD" },
    deposit: { amountMinor: 2000, currency: "AUD" },
  };

  it("is said in words before the yes, and an unstated one is never called free", () => {
    expect(policyLines(policy)).toEqual([
      "It takes a A$20.00 deposit to book.",
      "Free to cancel or move until 2 Dec, 10:00 am.",
      "After that, or if nobody turns up, it costs A$30.00.",
    ]);
    expect(policyLines({})).toEqual([
      "Its cancellation policy isn't stated, so I can't promise a free cancel.",
    ]);
  });

  it("is free inside the window, costs its fee after it, and is unknown when nothing is stated", () => {
    expect(cancelVerdict(policy, Date.parse("2026-12-01T00:00:00Z"))).toEqual({
      kind: "free",
      until: policy.cancelBy,
    });
    expect(cancelVerdict(policy, Date.parse("2026-12-02T00:00:00Z"))).toEqual({
      kind: "fee",
      fee: policy.noShowFee,
    });
    expect(
      cancelVerdict(
        { cancelBy: policy.cancelBy },
        Date.parse("2026-12-02T00:00:00Z")
      )
    ).toEqual({ kind: "late" });
    expect(cancelVerdict({}, 0)).toEqual({ kind: "unknown" });
  });
});

describe("what goes to a provider", () => {
  const given = {
    givenName: "Asha",
    familyName: "Rao",
    email: "asha@example.com",
    phone: "+61400000000",
    bornOn: "1990-01-01",
    insurance: { memberId: "M-1" },
  };

  it("is only what its form requires, and insurance only when they chose to give it", () => {
    expect(
      clientFor({ required: ["phone"], optional: ["insurance"] }, given)
    ).toEqual({
      kind: "ready",
      client: { givenName: "Asha", familyName: "Rao", phone: "+61400000000" },
    });
    expect(
      clientFor({ required: ["phone"], optional: ["insurance"] }, given, [
        "insurance",
      ])
    ).toMatchObject({
      client: { insurance: { memberId: "M-1" } },
    });
  });

  it("never carries a note for health, and keeps only a name to greet them by", () => {
    expect(reasonFor("health", ["gp"], "gp", "my rash is back")).toEqual({
      kind: "ok",
      reasonId: "gp",
    });
    expect(reasonFor("beauty", [], undefined, "  short layers ")).toEqual({
      kind: "ok",
      reasonId: undefined,
      note: "short layers",
    });
    expect(reasonFor("health", ["gp"], undefined, undefined, true)).toEqual({
      kind: "refused",
      why: "reason_required",
    });
    expect(keptOf({ ...given, sexAtBirth: "female" })).toEqual({
      givenName: "Asha",
    });
  });
});

describe("the record after a proof", () => {
  const record: AppointmentRecord = {
    id: "a1",
    ownerRef: "owner-ref",
    category: "beauty",
    via: "square-appointments",
    route: "partner",
    placeName: "Sample Salon",
    service: "Women's cut",
    at: "2026-12-03T10:00",
    timeZone: "America/New_York",
    externalId: "BK4821",
    confirmationCode: "BK4821",
    policy: {
      cancelBy: "2026-12-01T10:00:00-05:00",
      noShowFee: { amountMinor: 2500, currency: "USD" },
    },
    manageLink: "https://example.test/manage",
    status: "confirmed",
  };

  it("plans the day before, two hours before, and the last free cancel, only those still ahead", () => {
    expect(remindersFor(record, "2026-11-20T09:00")).toEqual([
      {
        kind: "last_free_cancel",
        at: "2026-11-30T22:00",
        text: "Last chance to cancel or move Women's cut at Sample Salon free: until 1 Dec, 10:00 am.",
      },
      {
        kind: "day_before",
        at: "2026-12-02T10:00",
        text: "Tomorrow: Women's cut at Sample Salon, 3 Dec, 10:00 am.",
      },
      {
        kind: "soon",
        at: "2026-12-03T08:00",
        text: "In two hours: Women's cut at Sample Salon.",
      },
    ]);
    expect(remindersFor(record, "2026-12-03T09:00")).toEqual([]);
    expect(
      remindersFor({ ...record, status: "cancelled" }, "2026-11-20T09:00")
    ).toEqual([]);
  });

  it("writes each receipt from the record with its code and policy", () => {
    expect(receiptLines("booked", record)).toEqual([
      "Booked: Women's cut at Sample Salon, 3 Dec, 10:00 am.",
      "Reference BK4821.",
      "Free to cancel or move until 1 Dec, 10:00 am.",
      "After that, or if nobody turns up, it costs $25.00.",
      "Manage it: https://example.test/manage",
    ]);
    expect(receiptLines("cancelled", record)).toEqual([
      "Cancelled: Women's cut at Sample Salon, 3 Dec, 10:00 am.",
      "Reference BK4821.",
    ]);
  });
});

describe("a place's clock", () => {
  it("turns a wall time into an instant and back, across a daylight change", () => {
    expect(wallToInstant("2026-12-03T10:00", "America/New_York")).toBe(
      "2026-12-03T15:00:00Z"
    );
    expect(wallToInstant("2026-07-03T10:00", "America/New_York")).toBe(
      "2026-07-03T14:00:00Z"
    );
    expect(wallToInstant("2026-12-03T10:00", "Asia/Kolkata")).toBe(
      "2026-12-03T04:30:00Z"
    );
    expect(instantToWall("2026-12-02T23:00:00Z", "Australia/Sydney")).toBe(
      "2026-12-03T10:00"
    );
    expect(instantAtPlace("2026-12-02T15:00:00Z", "America/New_York")).toBe(
      "2026-12-02T10:00:00-05:00"
    );
  });
});
