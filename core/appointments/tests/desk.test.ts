/**
 * The appointment desk on a fake provider in the port's own shapes (field round 2, C2; TAT1 to
 * TAT6): booked, moved and cancelled after a yes whose question showed the price and the policy,
 * each proved by the provider's record, remembered, reminded and receipted. Nothing is written
 * without the yes it was asked with; a health booking sends only what its form requires plus what
 * the person chose, never a note. Made-up place, person and times.
 */
import { describe, expect, it } from "vitest";
import type { Ctl } from "@core/ports/common";
import type { PlannedReminder } from "@core/bookings/reminders";
import {
  AppointmentDesk,
  appointmentIdFor,
  appointmentQuestion,
} from "../desk";
import type { AppointmentDeskResult, BookAsk } from "../desk";
import { MemoryAppointmentLedger } from "../ledger";
import { fakeProvider, madeUp } from "@tests/helpers/fake-appointment-provider";
import type { FakeProvider } from "@tests/helpers/fake-appointment-provider";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };
/** 2026-12-01T12:00Z: two days before the slots. */
const now = Date.parse("2026-12-01T12:00:00Z");

const { policy, person } = madeUp;

function deskOn(fake: FakeProvider, at = now) {
  const ledger = new MemoryAppointmentLedger();
  const reminders: { drop: string[]; add: PlannedReminder[] }[] = [];
  const desk = new AppointmentDesk({
    ledger,
    partners: [fake.port],
    reminders: (change) => {
      reminders.push({ drop: [...change.drop], add: [...change.add] });
      return Promise.resolve();
    },
    now: () => at,
  });
  return { desk, ledger, reminders };
}

const ask = (over: Partial<BookAsk> = {}): BookAsk => ({
  ownerRef: "user-1",
  partner: "fake-clinic",
  placeName: "Sample Physio",
  service: "Standard consult",
  category: "beauty",
  timeZone: "America/New_York",
  slot: { locationId: "L1", serviceId: "S1", at: "2026-12-03T10:30" },
  yes: {
    approvalId: "call-1",
    price: { amountMinor: 9000, currency: "USD" },
    policy,
  },
  client: person,
  ...over,
});

/** The member a kind names, where a member's kind may be a union ("booked" | "changed"). */
type Of<K> = AppointmentDeskResult extends infer R
  ? R extends { readonly kind: infer RK }
    ? K extends RK
      ? R
      : never
    : never
  : never;

function isKind<K extends AppointmentDeskResult["kind"]>(
  result: AppointmentDeskResult,
  kind: K
): result is Of<K> {
  return result.kind === kind;
}

/** The result as the kind expected, or the test fails naming what came instead. */
function as<K extends AppointmentDeskResult["kind"]>(
  result: AppointmentDeskResult,
  kind: K
) {
  if (!isKind(result, kind))
    throw new Error(`expected ${kind}, got ${result.kind}`);
  return result;
}

describe("the appointment desk on a fake provider", () => {
  it("books, moves and cancels through chat's yes, each proved, remembered and reminded", async () => {
    const fake = fakeProvider({ required: ["email"] });
    const { desk, ledger, reminders } = deskOn(fake);

    const booked = as(await desk.book(ask(), ctl), "booked");
    expect(booked.record).toMatchObject({
      id: appointmentIdFor("call-1"),
      status: "confirmed",
      confirmationCode: "APT1001",
      at: "2026-12-03T10:30",
    });
    expect(booked.receipt[0]).toBe(
      "Booked: Standard consult at Sample Physio, 3 Dec, 10:30 am."
    );
    expect(booked.receipt).toContain("Reference APT1001.");
    // The day before, two hours before, and the evening before the free cancel ends.
    expect(booked.reminders).toBe(3);
    expect(reminders[0]?.add.map((one) => one.kind)).toEqual([
      "cancel_by",
      "before",
      "before",
    ]);
    expect(reminders[0]?.add.every((one) => one.dueAt > now)).toBe(true);

    const record = await ledger.record(booked.record.id);
    if (!record) throw new Error("not kept");
    const moved = as(
      await desk.change(
        {
          record,
          to: { locationId: "L1", serviceId: "S1", at: "2026-12-03T15:00" },
          yes: {
            approvalId: "call-2",
            price: { amountMinor: 9000, currency: "USD" },
            policy,
          },
          client: person,
        },
        ctl
      ),
      "changed"
    );
    expect(moved.record.at).toBe("2026-12-03T15:00");
    expect(moved.receipt[0]).toBe(
      "Moved: Standard consult at Sample Physio, 3 Dec, 3:00 pm."
    );
    // The old reminders are dropped by key and new ones planned for the new time.
    expect(reminders[1]?.drop).toEqual(reminders[0]?.add.map((one) => one.key));
    expect(
      reminders[1]?.add.some((one) => one.lines[0]?.includes("3:00 pm"))
    ).toBe(true);

    const cancelled = as(
      await desk.cancel(
        { record: moved.record, yes: { approvalId: "call-3", policy } },
        ctl
      ),
      "cancelled"
    );
    expect(cancelled.record.status).toBe("cancelled");
    expect(cancelled.receipt[0]).toBe(
      "Cancelled: Standard consult at Sample Physio, 3 Dec, 3:00 pm."
    );
    expect(reminders[2]?.drop).toEqual(reminders[1]?.add.map((one) => one.key));
    expect(reminders[2]?.add).toEqual([]);
    expect(fake.writes).toEqual(["book", "change", "cancel"]);
  });

  it("shows the price and the cancellation policy in every question before a yes", () => {
    const base = {
      placeName: "Sample Physio",
      service: "Standard consult",
      at: "2026-12-03T10:30",
      category: "beauty" as const,
      policy,
    };
    const book = appointmentQuestion({
      ...base,
      action: "book",
      price: { amountMinor: 9000, currency: "USD" },
    });
    expect(book).toContain(
      "Book Standard consult at Sample Physio, 3 Dec, 10:30 am, $90.00?"
    );
    expect(book).toContain("Free to cancel or move until 2 Dec, 10:00 am.");
    expect(book).toContain(
      "After that, or if nobody turns up, it costs $25.00."
    );
    for (const action of ["change", "cancel"] as const) {
      expect(appointmentQuestion({ ...base, action })).toContain(
        "Free to cancel or move until 2 Dec, 10:00 am."
      );
    }
    expect(
      appointmentQuestion({
        ...base,
        action: "cancel",
        acceptedFee: { amountMinor: 2500, currency: "USD" },
      })
    ).toContain("Cancelling it now costs $25.00, by its policy.");
    expect(
      appointmentQuestion({ ...base, action: "book", policy: {} })
    ).toContain(
      "Its cancellation policy isn't stated, so I can't promise a free cancel."
    );
  });

  it("sends a health booking only the required and chosen fields, and never a note", async () => {
    const fake = fakeProvider({
      required: ["email", "bornOn"],
      optional: ["phone", "insurance"],
    });
    const { desk } = deskOn(fake);
    as(
      await desk.book(
        ask({
          category: "health",
          chosen: ["insurance"],
          note: "sharp pain in my left knee since Tuesday",
        }),
        ctl
      ),
      "booked"
    );
    const [sent] = fake.booked;
    expect(Object.keys(sent?.client ?? {}).toSorted()).toEqual([
      "bornOn",
      "email",
      "familyName",
      "givenName",
      "insurance",
    ]);
    expect(sent?.client.phone).toBeUndefined();
    expect(sent?.note).toBeUndefined();
    expect(JSON.stringify(sent)).not.toContain("knee");
    expect(
      appointmentQuestion({
        action: "book",
        placeName: "Sample Clinic",
        service: "GP",
        at: "2026-12-03T10:30",
        category: "health",
        policy,
        chosen: ["insurance"],
      })
    ).toContain(
      "For a health booking only what its form requires goes, plus your insurance details, and never a note or a reason in words."
    );
  });

  // Field round 2's verify (F2Y4): the category is the model's word in book_appointment's call,
  // so a health partner's booking called "wellness" or "beauty" must still send the least.
  it("treats a health partner's booking as health whatever category the call gave (F2Y4)", async () => {
    const fake = fakeProvider({
      required: ["email", "bornOn"],
      optional: ["phone", "insurance"],
    });
    const zocdoc = { ...fake, port: { ...fake.port, partner: "zocdoc" } };
    const { desk } = deskOn(zocdoc);
    const results = await Promise.all(
      (["beauty", "wellness", "home"] as const).map((category) =>
        desk.book(
          ask({
            partner: "zocdoc",
            category,
            slot: {
              ...ask().slot,
              at: `2026-12-03T${category === "beauty" ? "09:00" : category === "wellness" ? "10:30" : "15:00"}`,
            },
            yes: { ...ask().yes, approvalId: `call-${category}` },
            note: "sharp pain in my left knee since Tuesday",
          }),
          ctl
        )
      )
    );
    for (const result of results) as(result, "booked");
    expect(fake.booked).toHaveLength(3);
    for (const sent of fake.booked) {
      expect(Object.keys(sent.client).toSorted()).toEqual([
        "bornOn",
        "email",
        "familyName",
        "givenName",
      ]);
      expect(sent.note).toBeUndefined();
      expect(JSON.stringify(sent)).not.toContain("knee");
    }
  });

  it("asks only for what a health form requires and is missing, sending nothing", async () => {
    const fake = fakeProvider({ required: ["email", "bornOn"] });
    const { desk, ledger } = deskOn(fake);
    const result = await desk.book(
      ask({
        category: "health",
        client: {
          givenName: "Asha",
          familyName: "Rao",
          email: "asha@example.com",
        },
      }),
      ctl
    );
    expect(result).toEqual({ kind: "needs_details", missing: ["bornOn"] });
    expect(fake.writes).toEqual([]);
    expect(await ledger.recordsOf("user-1")).toEqual([]);
  });

  it("writes nothing the yes does not cover: a changed policy, a gone slot, the same yes twice", async () => {
    const fake = fakeProvider({ required: ["email"] });
    const { desk } = deskOn(fake);
    fake.slotPolicy = {
      ...policy,
      noShowFee: { amountMinor: 5000, currency: "USD" },
    };
    const again = as(await desk.book(ask(), ctl), "ask_again");
    expect(again.lines.join(" ")).toContain("$50.00");
    expect(fake.writes).toEqual([]);

    fake.slotPolicy = policy;
    const gone = as(
      await desk.book(
        ask({
          slot: { locationId: "L1", serviceId: "S1", at: "2026-12-03T11:00" },
        }),
        ctl
      ),
      "not_done"
    );
    expect(gone).toMatchObject({
      reason: "slot_gone",
      alternatives: ["09:00", "10:30", "15:00"],
    });
    expect(fake.writes).toEqual([]);

    as(await desk.book(ask(), ctl), "booked");
    as(await desk.book(ask(), ctl), "already");
    expect(fake.writes).toEqual(["book"]);
  });

  it("asks a yes to the fee before a late cancel, and cancels on that yes", async () => {
    const fake = fakeProvider({ required: ["email"] });
    const early = deskOn(fake);
    const booked = as(await early.desk.book(ask(), ctl), "booked");
    // A day later, past the free window.
    const late = deskOn(fake, Date.parse("2026-12-02T18:00:00Z"));
    await late.ledger.keep(booked.record);
    const fee = as(
      await late.desk.cancel(
        { record: booked.record, yes: { approvalId: "call-9", policy } },
        ctl
      ),
      "fee_needs_yes"
    );
    expect(fee.fee).toEqual({ amountMinor: 2500, currency: "USD" });
    expect(fake.writes).toEqual(["book"]);
    as(
      await late.desk.cancel(
        {
          record: booked.record,
          yes: {
            approvalId: "call-10",
            policy,
            acceptedFee: { amountMinor: 2500, currency: "USD" },
          },
        },
        ctl
      ),
      "cancelled"
    );
    expect(fake.writes).toEqual(["book", "cancel"]);
  });

  it("leaves a lost answer unclear and never sends that yes again", async () => {
    const fake = fakeProvider({ required: ["email"] });
    const { desk, reminders } = deskOn(fake);
    fake.lose = true;
    const unclear = as(await desk.book(ask(), ctl), "unclear");
    expect(unclear.record.status).toBe("unclear");
    expect(unclear.record.confirmationCode).toBeUndefined();
    fake.lose = false;
    as(await desk.book(ask(), ctl), "already");
    expect(fake.writes).toEqual(["book"]);
    expect(reminders).toEqual([]);
  });
});

/** Eight runs of one call at once, as a replayed step or a doubled delivery would start them. */
const eight = <T>(run: () => Promise<T>) =>
  Promise.all(Array.from({ length: 8 }, run));

describe("one yes run eight times at once presses once (F2Y7d, CRT1)", () => {
  it("books once, and every other run reads the first's record", async () => {
    const fake = fakeProvider({ required: ["email"] });
    const { desk, ledger } = deskOn(fake);
    const results = await eight(() => desk.book(ask(), ctl));
    expect(fake.writes).toEqual(["book"]);
    expect(results.filter((one) => one.kind === "booked")).toHaveLength(1);
    expect(results.filter((one) => one.kind === "already")).toHaveLength(7);
    expect(
      new Set(results.map((one) => ("record" in one ? one.record.id : "")))
    ).toEqual(new Set([appointmentIdFor("call-1")]));
    expect(await ledger.recordsOf("user-1")).toHaveLength(1);
  });

  it("moves once", async () => {
    const fake = fakeProvider({ required: ["email"] });
    const { desk } = deskOn(fake);
    const booked = as(await desk.book(ask(), ctl), "booked");
    const yes = {
      approvalId: "call-2",
      price: { amountMinor: 9000, currency: "USD" },
      policy,
    };
    const moves = await eight(() =>
      desk.change(
        {
          record: booked.record,
          to: { locationId: "L1", serviceId: "S1", at: "2026-12-03T15:00" },
          yes,
          client: person,
        },
        ctl
      )
    );
    expect(fake.writes).toEqual(["book", "change"]);
    expect(moves.filter((one) => one.kind === "changed")).toHaveLength(1);
    expect(moves.filter((one) => one.kind === "already")).toHaveLength(7);
  });

  it("cancels once", async () => {
    const fake = fakeProvider({ required: ["email"] });
    const { desk } = deskOn(fake);
    const booked = as(await desk.book(ask(), ctl), "booked");
    const cancels = await eight(() =>
      desk.cancel(
        { record: booked.record, yes: { approvalId: "call-3", policy } },
        ctl
      )
    );
    expect(fake.writes).toEqual(["book", "cancel"]);
    expect(cancels.filter((one) => one.kind === "cancelled")).toHaveLength(1);
    expect(cancels.filter((one) => one.kind === "already")).toHaveLength(7);
  });
});
