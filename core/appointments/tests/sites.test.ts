/**
 * Every appointment site's recipe on its made-up replica (decision APT10): book, move and cancel,
 * each with its proof and the policy shown before the yes, then the faults: a slot gone, a
 * relabelled button, a deposit nobody agreed to, a lost press, a bot check and a wrong time.
 */
import { describe, expect, it } from "vitest";
import type { Ctl } from "@core/ports/common";
import type { PersonalKind } from "@core/browser/steps";
import type { FlowSiteProfile as SiteProfile } from "@core/bookings/sites/profile";
import { appointmentSites } from "../sites";
import { runAppointmentSite } from "../site-flow";
import type { AppointmentSiteRun } from "../site-flow";
import { policyLines } from "../policy";
import { replicaOf } from "./replica";
import type { Fault, Replica } from "./replica";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const placeName = "Sample Wellness Rooms";
const at = "2026-12-03T10:00";
const later = "2026-12-03T14:30";
const policy = {
  cancelBy: "2026-12-02T10:00:00-05:00",
  noShowFee: { amountMinor: 2500, currency: "USD" },
};
const shown = policyLines(policy);
const before = Date.parse("2026-11-20T09:00:00Z");
const tooLate = Date.parse("2026-12-03T08:00:00Z");

function valuesFor(profile: SiteProfile, local: string) {
  return {
    day: profile.dayValue(local),
    choice: profile.slotLabel(local),
    first_name: "Asha",
    last_name: "Rao",
    email: "asha@example.com",
    phone: "5550100",
    born_on: "1990-01-01",
  };
}

function runOn(
  replica: Replica,
  profile: SiteProfile,
  flow: "book" | "change" | "cancel",
  local: string,
  extra: Partial<AppointmentSiteRun> = {}
) {
  const pressed: string[] = [];
  const shared: PersonalKind[] = [];
  const run: AppointmentSiteRun = {
    port: replica.port,
    sessionId: "s1",
    ctl,
    profile,
    flow,
    start: `${replica.origin}${flow === "book" ? "/place" : "/manage"}`,
    values: valuesFor(profile, local),
    ask: { locationId: "loc", at: local, placeName },
    approvalId: "ap1",
    policyShown: shown,
    policy,
    now: before,
    code: replica.code,
    currency: "USD",
    mayShare: (kind) => {
      shared.push(kind);
      return true;
    },
    mayGo: (address) => Promise.resolve(address.startsWith(replica.origin)),
    beforePress: () => Promise.resolve(),
    press: async (press) => {
      pressed.push(press.target.name);
      expect(press.binding.venueName).toBe(placeName);
      expect(press.binding.at).toBe(local);
      if (!press.target.ref) throw new Error("no ref");
      return replica.port.act(
        "s1",
        { type: "click", ref: press.target.ref },
        ctl
      );
    },
    ...extra,
  };
  return { outcome: runAppointmentSite(run), pressed, shared };
}

/** The label of the press that books: no fault may ever reach it. */
function finalOf(profile: SiteProfile) {
  const last = profile.flows.book.steps.at(-1);
  return last !== undefined && "at" in last ? (last.at.name ?? "") : "";
}

/**
 * The gate's floor reads some sites' "Book now" as a commit, so it is asked about bound to the
 * same appointment (one yes covers it); what no fault may reach is the press that books.
 */
function booking(profile: SiteProfile, pressed: readonly string[]) {
  const index = pressed.indexOf(finalOf(profile));
  return index < 0 ? [] : pressed.slice(index);
}

const options = {
  placeName,
  offered: [at, "2026-12-03T11:15", later],
  policyLine: shown.join(" "),
};

describe.each(
  appointmentSites().map((profile) => [profile.id, profile] as const)
)("%s on its replica", (_id, profile) => {
  it("books with the policy shown first, and proves it by the page's code, day, time and place", async () => {
    const replica = replicaOf(profile, options);
    const { outcome, pressed } = runOn(replica, profile, "book", at);
    expect(await outcome).toEqual({ kind: "proved", code: replica.code });
    expect(pressed.at(-1)).toBe(finalOf(profile));
    expect(replica.booked.get(replica.code)).toBe(at);
  });

  it("never books without the policy shown before the yes", async () => {
    const replica = replicaOf(profile, options);
    const { outcome } = runOn(replica, profile, "book", at, {
      policyShown: [],
    });
    expect(await outcome).toEqual({ kind: "policy_not_shown" });
    expect(replica.acted).toEqual([]);
  });

  it("moves it inside the free window and proves the new time", async () => {
    const replica = replicaOf(profile, {
      ...options,
      existing: { code: "APT7731", at },
    });
    const { outcome } = runOn(replica, profile, "change", later);
    expect(await outcome).toEqual({ kind: "proved", code: "APT7731" });
    expect(replica.booked.get("APT7731")).toBe(later);
  });

  it("cancels inside the free window and proves it by the cancelled page and its code", async () => {
    const replica = replicaOf(profile, {
      ...options,
      existing: { code: "APT7731", at },
    });
    const { outcome } = runOn(replica, profile, "cancel", at);
    expect(await outcome).toEqual({ kind: "proved", code: "APT7731" });
    expect(replica.cancelled.has("APT7731")).toBe(true);
  });

  it("asks before a late cancel that costs a fee, and goes ahead only on a yes to that fee", async () => {
    const replica = replicaOf(profile, {
      ...options,
      existing: { code: "APT7731", at },
    });
    const late = runOn(replica, profile, "cancel", at, { now: tooLate });
    expect(await late.outcome).toEqual({
      kind: "fee_needs_yes",
      verdict: { kind: "fee", fee: { amountMinor: 2500, currency: "USD" } },
    });
    expect(replica.acted).toEqual([]);
    const yes = runOn(replica, profile, "cancel", at, {
      now: tooLate,
      acceptedFee: { amountMinor: 2500, currency: "USD" },
    });
    expect(await yes.outcome).toEqual({ kind: "proved", code: "APT7731" });
  });
});

describe("faults on a replica", () => {
  const profile = appointmentSites()[0];
  if (!profile) throw new Error("no site");
  const book = async (faults: readonly Fault[]) => {
    const replica = replicaOf(profile, { ...options, faults });
    const { outcome, pressed } = runOn(replica, profile, "book", at);
    return { result: await outcome, pressed, replica };
  };

  it.each(appointmentSites().map((one) => [one.id, one] as const))(
    "%s: a slot gone presses nothing and offers what is left",
    async (_id, one) => {
      const replica = replicaOf(one, { ...options, faults: ["slot_gone"] });
      const { outcome, pressed } = runOn(replica, one, "book", at);
      const result = await outcome;
      expect(result).toMatchObject({
        kind: "stopped",
        site: { kind: "slot_gone" },
      });
      expect(booking(one, pressed)).toEqual([]);
      expect(replica.booked.size).toBe(0);
    }
  );

  it("a relabelled button stops the replay as stale, before any press", async () => {
    const { result, pressed } = await book(["relabelled"]);
    expect(result).toMatchObject({ kind: "stopped", site: { kind: "stale" } });
    expect(pressed).toEqual([]);
  });

  it("a deposit nobody agreed to stops before the press", async () => {
    const { result, pressed } = await book(["deposit"]);
    expect(result).toMatchObject({
      kind: "stopped",
      site: {
        kind: "deposit_asked",
        deposit: { amountMinor: 4000, currency: "USD" },
      },
    });
    expect(booking(profile, pressed)).toEqual([]);
  });

  it("a lost press is unclear and never pressed again", async () => {
    const { result, pressed } = await book(["press_lost"]);
    expect(result).toEqual({ kind: "unclear", reason: "press_lost" });
    expect(booking(profile, pressed)).toEqual([finalOf(profile)]);
  });

  it("a bot check hands the site to the person", async () => {
    const { result, pressed } = await book(["captcha"]);
    expect(result).toMatchObject({
      kind: "stopped",
      site: { kind: "handover", reason: "captcha" },
    });
    expect(booking(profile, pressed)).toEqual([]);
  });

  it("a confirmation that names another time is a mismatch, never called booked", async () => {
    const { result } = await book(["wrong_time"]);
    expect(result).toMatchObject({
      kind: "mismatch",
      proof: { differs: ["time"] },
    });
  });
});
