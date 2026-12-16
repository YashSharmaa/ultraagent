/**
 * An appointment provider's own page, opened on the person's phone, where they pick a time and
 * book it themselves. Nothing is sent from here, and nothing is booked.
 */
import { PortUnsupportedError } from "@core/ports/common";
import type { AppointmentsPort } from "@core/ports/booking/appointments";
import type { LinkVendor } from "./vendors";

export function createAppointmentLinkPort(
  vendor: LinkVendor
): AppointmentsPort {
  return {
    books: false,
    search: (query) =>
      Promise.resolve({
        offers: [
          {
            id: vendor.link(query),
            vertical: "appointment",
            title: query.provider ?? query.service,
            supplier: vendor.name,
            startsAt: query.window.from,
            link: vendor.link(query),
            completion: "link",
            terms:
              "pick a time and book it there; its cancellation policy shows before you confirm",
          },
        ],
        partial: false,
        attributions: [],
      }),
    book: () => Promise.reject(new PortUnsupportedError(vendor.id, "booking")),
  };
}
