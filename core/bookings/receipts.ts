/**
 * A receipt for each step of a booking's life (decision BKR9): booked, changed, cancelled, or
 * failed, each from the record and its proof alone, never from a model's words. A receipt says
 * the code, the day, the time, the party and the place, what the policy costs and how to change
 * it, and on a failure what did not happen. Pure.
 */
import type { Money } from "../ports/booking/offers";
import { bookingLine } from "./find";
import type { BookingRecord, Receipt, ReceiptKind } from "./model";
import { clockWords, dayWords } from "./reading";

export function moneyWords(money: Money) {
  const digits = money.currency === "JPY" || money.currency === "KRW" ? 0 : 2;
  return `${money.currency} ${(money.amountMinor / 10 ** digits).toFixed(digits)}`;
}

/**
 * A cancel-by time as the venue's own clock reads it, "YYYY-MM-DDTHH:MM". An instant (ending in Z
 * or an offset) is read in the venue's zone, never as its own wall clock (cold audit 98); a wall
 * time stays as written.
 */
function venueWall(cancelBy: string, zone: string | undefined) {
  if (!/(?:Z|[+-]\d{2}:\d{2})$/u.test(cancelBy) || zone === undefined) {
    return cancelBy.slice(0, 16);
  }
  const at = new Date(cancelBy);
  if (Number.isNaN(at.getTime())) return cancelBy.slice(0, 16);
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: zone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      })
        .formatToParts(at)
        .map((part) => [part.type, part.value])
    );
    return `${String(parts.year)}-${String(parts.month)}-${String(parts.day)}T${String(parts.hour)}:${String(parts.minute)}`;
  } catch {
    return cancelBy.slice(0, 16);
  }
}

function policyLines(record: BookingRecord) {
  const lines: string[] = [];
  if (record.policy.deposit) {
    lines.push(`Deposit: ${moneyWords(record.policy.deposit)}.`);
  }
  if (record.policy.noShowFee) {
    lines.push(
      `No-show or late cancel fee: ${moneyWords(record.policy.noShowFee)}.`
    );
  }
  if (record.policy.cancelBy) {
    const local = venueWall(record.policy.cancelBy, record.venue.timeZone);
    lines.push(
      `Free to cancel until ${dayWords(local)}, ${clockWords(local)}.`
    );
  }
  return lines;
}

function changeLine(record: BookingRecord) {
  const how = record.howToChange;
  if (how.route === "link" && how.link)
    return `Change or cancel it here: ${how.link}`;
  if (how.route === "call" && how.phone) {
    return `To change it, I can call them again, or you can on ${how.phone}.`;
  }
  return how.changeInPlace
    ? 'Say "move it" or "cancel it" and I\'ll do it.'
    : 'Say "move it" and I\'ll book the new time first, then cancel this one.';
}

const codeLine = (record: BookingRecord) =>
  record.confirmationCode === undefined
    ? []
    : record.confirmationCode === "by-phone"
      ? ["Confirmed by the restaurant on the phone. They gave no code."]
      : [`Confirmation: ${record.confirmationCode}.`];

export function receiptFor(
  kind: ReceiptKind,
  record: BookingRecord,
  at: number,
  detail?: { readonly previousAt?: string; readonly reason?: string }
): Receipt {
  const line = bookingLine(record);
  let lines: string[];
  switch (kind) {
    case "booked":
      lines = [
        record.status === "mismatch"
          ? `Booked, but not as asked: ${line}.`
          : `Booked: ${line}.`,
        ...codeLine(record),
        ...policyLines(record),
        changeLine(record),
      ];
      break;
    case "changed":
      lines = [
        `Moved: ${line}${detail?.previousAt ? ` (was ${dayWords(detail.previousAt)}, ${clockWords(detail.previousAt)})` : ""}.`,
        ...codeLine(record),
        ...policyLines(record),
      ];
      break;
    case "cancelled":
      lines = [
        `Cancelled: ${line}.`,
        ...codeLine(record),
        ...(record.policy.deposit
          ? ["Any deposit refund follows the place's own policy."]
          : []),
      ];
      break;
    default:
      lines = [
        `Not booked: ${line}.`,
        failureWords(detail?.reason),
        "Nothing was charged and nothing is held.",
      ];
  }
  return {
    kind,
    at,
    code:
      record.confirmationCode === "by-phone"
        ? undefined
        : record.confirmationCode,
    lines,
  };
}

export function failureWords(reason: string | undefined) {
  switch (reason) {
    case "slot_gone":
      return "That time went before it could be booked.";
    case "deposit_asked":
      return "The place asked for a deposit you hadn't agreed to.";
    case "they_said_no":
      return "The restaurant said they couldn't take it.";
    case "recipe_stale":
      return "The booking page changed and I stopped before booking anything.";
    case "too_late":
      return "It's past the time the place allows changes.";
    default:
      return "It couldn't be confirmed.";
  }
}
