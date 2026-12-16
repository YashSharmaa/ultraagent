/**
 * What the person reads about their tickets, before the yes and after it (decisions TKX4 and TKX6):
 * the show, the place and the time, the seats by row and number, every fee by its own name and the
 * total, and what the seller lets them do afterwards, said before the yes because most sellers
 * take no change of mind. Short, as the bot speaks. Pure.
 */
import { clockWords, dayWords } from "../bookings/reading";
import type { Charges } from "./charges";
import { moneyText } from "./charges";
import type { Seat } from "./seats";
import { seatWords } from "./seats";
import type { TicketSeller } from "./sellers";
import { afterSaleLines } from "./sellers";

export function ticketCount(count: number) {
  return `${String(count)} ${count === 1 ? "ticket" : "tickets"}`;
}

export function showLine(input: {
  readonly title: string;
  readonly venueName: string;
  readonly at: string;
  readonly count: number;
}) {
  return `${ticketCount(input.count)}, ${input.title}, ${input.venueName}, ${dayWords(input.at)}, ${clockWords(input.at)}.`;
}

export function seatsLine(seats: readonly Seat[]) {
  if (seats.length === 0) return "General admission, no assigned seats.";
  const sections = [
    ...new Set(seats.map((seat) => seat.section).filter(Boolean)),
  ];
  const together =
    seats.length > 1 &&
    new Set(seats.map((seat) => seat.row)).size === 1 &&
    seats
      .map((seat) => seat.number)
      .toSorted((left, right) => left - right)
      .every(
        (number, index, all) =>
          index === 0 || number - (all[index - 1] ?? 0) <= 2
      );
  return `Seats ${seatWords(seats)}${sections.length > 0 ? `, ${sections.join(", ")}` : ""}${together ? ", together" : ""}.`;
}

export function chargesLine(charges: Charges) {
  const parts = [
    ...(charges.tickets ? [`tickets ${moneyText(charges.tickets)}`] : []),
    ...charges.fees.map(
      (fee) => `${fee.label.toLowerCase()} ${moneyText(fee.amount)}`
    ),
  ];
  return `${parts.join(", ")}: ${moneyText(charges.total)} in all.`.replace(
    /^./u,
    (first) => first.toUpperCase()
  );
}

/** The question the yes answers, every line of it bound to what the checkout page shows. */
export function beforeYesLines(input: {
  readonly ask: {
    readonly title: string;
    readonly venueName: string;
    readonly at: string;
    readonly count: number;
  };
  readonly seller: TicketSeller;
  readonly seats: readonly Seat[];
  readonly charges: Charges;
}): readonly string[] {
  return [
    showLine(input.ask),
    seatsLine(input.seats),
    chargesLine(input.charges),
    ...afterSaleLines(input.seller),
    `Buy them on ${input.seller.name} for ${moneyText(input.charges.total)}?`,
  ];
}
