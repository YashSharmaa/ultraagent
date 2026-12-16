/**
 * A fake appointment provider in the partner port's own shapes (field round 2, C2): three slots a
 * day with a price and a cancellation policy, and every write and every booking request it was
 * sent kept for the test to read. Made-up place and person; nothing leaves the process.
 */
import type {
  AppointmentBookRequest,
  AppointmentBooking,
  AppointmentClient,
  AppointmentPartnerPort,
  AppointmentSlot,
  ClientNeeds,
} from "@core/ports/booking/appointments";
import type { BookingPolicy } from "@core/ports/booking-partner";

const policy: BookingPolicy = {
  cancelBy: "2026-12-02T10:00:00-05:00",
  noShowFee: { amountMinor: 2500, currency: "USD" },
};

const person: AppointmentClient = {
  givenName: "Asha",
  familyName: "Rao",
  email: "asha@example.com",
  phone: "+15550100",
  bornOn: "1990-01-01",
  insurance: { planId: "plan-1", memberId: "MEMBER-777" },
};

export interface FakeProvider {
  readonly port: AppointmentPartnerPort;
  readonly writes: string[];
  readonly booked: AppointmentBookRequest[];
  slotPolicy: BookingPolicy;
  lose: boolean;
}

export function fakeProvider(needs: ClientNeeds): FakeProvider {
  const records = new Map<string, AppointmentBooking>();
  const state = {
    writes: new Array<string>(),
    booked: new Array<AppointmentBookRequest>(),
    slotPolicy: policy,
    lose: false,
  };
  const fake = state;
  const slot = (at: string): AppointmentSlot => ({
    locationId: "L1",
    serviceId: "S1",
    at,
    price: { amountMinor: 9000, currency: "USD" },
    policy: fake.slotPolicy,
  });
  let next = 1;
  const port: AppointmentPartnerPort = {
    partner: "fake-clinic",
    supplier: "Fake Clinic",
    can: {
      availability: true,
      book: true,
      change: true,
      cancel: true,
      lookup: true,
      idempotentBook: false,
    },
    needs,
    availability: (query) =>
      Promise.resolve(
        ["09:00", "10:30", "15:00"].map((clock) =>
          slot(`${query.from.slice(0, 10)}T${clock}`)
        )
      ),
    book: (request) => {
      fake.writes.push("book");
      fake.booked.push(request);
      if (fake.lose) return Promise.reject(new Error("socket closed"));
      const id = `APT${String(1000 + next)}`;
      next += 1;
      const booking: AppointmentBooking = {
        bookingId: id,
        confirmationCode: id,
        locationId: request.slot.locationId,
        serviceId: request.slot.serviceId,
        at: request.slot.at,
        status: "confirmed",
        policy: request.slot.policy,
      };
      records.set(id, booking);
      return Promise.resolve(booking);
    },
    lookup: (id) => Promise.resolve(records.get(id) ?? null),
    change: (request) => {
      fake.writes.push("change");
      const moved: AppointmentBooking = {
        ...request.booking,
        at: request.to.at,
        policy: request.to.policy,
      };
      records.set(moved.bookingId, moved);
      return Promise.resolve(moved);
    },
    cancel: (request) => {
      fake.writes.push("cancel");
      const gone: AppointmentBooking = {
        ...request.booking,
        status: "cancelled",
      };
      records.set(gone.bookingId, gone);
      return Promise.resolve(gone);
    },
  };
  return Object.assign(state, { port });
}

/** The made-up policy and person the fake and its tests share. */
export const madeUp = { policy, person };
