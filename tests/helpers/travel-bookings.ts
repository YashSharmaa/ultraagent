/**
 * Travel bookings kept in memory, for the travel desk's tests and its fake-mode run. The composition
 * root backs the same interface with the database.
 */
import type {
  TravelBooking,
  TravelBookings,
} from "@core/travel-partners/record";

export function memoryTravelBookings(): TravelBookings & {
  readonly all: () => readonly TravelBooking[];
} {
  const rows = new Map<string, TravelBooking>();
  return {
    get: (id) => Promise.resolve(rows.get(id)),
    byKey: (key) =>
      Promise.resolve([...rows.values()].find((row) => row.keys.includes(key))),
    put: (booking) => {
      rows.set(booking.id, booking);
      return Promise.resolve();
    },
    claim: (booking) => {
      const taken = [...rows.values()].some((row) =>
        row.keys.some((key) => booking.keys.includes(key))
      );
      if (taken || rows.has(booking.id)) return Promise.resolve(false);
      rows.set(booking.id, booking);
      return Promise.resolve(true);
    },
    claimKey: (bookingId, key) => {
      const row = rows.get(bookingId);
      const taken = [...rows.values()].some((each) => each.keys.includes(key));
      if (row === undefined || taken) return Promise.resolve(false);
      rows.set(bookingId, { ...row, keys: [...row.keys, key] });
      return Promise.resolve(true);
    },
    held: () =>
      Promise.resolve(
        [...rows.values()].filter((row) => row.status === "held")
      ),
    forget: (ownerRef) => {
      let gone = 0;
      for (const [id, row] of rows) {
        if (row.ownerRef === ownerRef) {
          rows.delete(id);
          gone += 1;
        }
      }
      return Promise.resolve(gone);
    },
    all: () => [...rows.values()],
  };
}
