/**
 * An appointment's cancellation and change policy, said before the yes and checked again before
 * each write (decision APT5). A slot whose policy is not stated says so in words, and is never
 * shown as free to cancel. A cancel or a move past the free window, or one that costs a fee, needs
 * a yes to that fee in its own words; nothing here assumes one. Pure.
 */
import type { Money } from "../ports/booking/offers";
import type { BookingPolicy } from "../ports/booking-partner";

const months = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** "3 Dec, 9:00 am", from the wall clock an ISO 8601 time was written in. Never converted. */
export function wallClock(iso: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/u.exec(iso);
  if (!match) return iso;
  const [, , month, day, hour, minute] = match;
  const h = Number(hour);
  const twelve = h % 12 === 0 ? 12 : h % 12;
  return `${String(Number(day))} ${months[Number(month) - 1] ?? month ?? ""}, ${String(twelve)}:${minute ?? "00"} ${h >= 12 ? "pm" : "am"}`;
}

export function money(amount: Money) {
  try {
    return new Intl.NumberFormat("en", {
      style: "currency",
      currency: amount.currency,
    }).format(
      amount.amountMinor /
        10 **
          (new Intl.NumberFormat("en", {
            style: "currency",
            currency: amount.currency,
          }).resolvedOptions().maximumFractionDigits ?? 2)
    );
  } catch {
    return `${(amount.amountMinor / 100).toFixed(2)} ${amount.currency}`;
  }
}

/** The lines a person reads before they say yes. Never empty: an unstated policy is said so. */
export function policyLines(policy: BookingPolicy): readonly string[] {
  const lines: string[] = [];
  if (policy.deposit) {
    lines.push(`It takes a ${money(policy.deposit)} deposit to book.`);
  }
  if (policy.cancelBy) {
    lines.push(`Free to cancel or move until ${wallClock(policy.cancelBy)}.`);
    if (policy.noShowFee) {
      lines.push(
        `After that, or if nobody turns up, it costs ${money(policy.noShowFee)}.`
      );
    }
  } else if (policy.noShowFee) {
    lines.push(
      `A late cancel or a no-show costs ${money(policy.noShowFee)}; the cut-off isn't stated.`
    );
  }
  if (
    policy.changeBy &&
    policy.changeBy !== policy.cancelBy &&
    !policy.cancelBy
  ) {
    lines.push(`It can be moved until ${wallClock(policy.changeBy)}.`);
  }
  if (lines.length === 0) {
    lines.push(
      "Its cancellation policy isn't stated, so I can't promise a free cancel."
    );
  }
  return lines;
}

function sameMoney(x: Money | undefined, y: Money | undefined) {
  return x?.amountMinor === y?.amountMinor && x?.currency === y?.currency;
}

/** Whether two statements of a policy are the same promise. */
export function samePolicy(a: BookingPolicy, b: BookingPolicy) {
  return (
    a.cancelBy === b.cancelBy &&
    a.changeBy === b.changeBy &&
    sameMoney(a.deposit, b.deposit) &&
    sameMoney(a.noShowFee, b.noShowFee)
  );
}

export type CancelVerdict =
  /** Within the free window, by the policy's own words. */
  | { readonly kind: "free"; readonly until: string }
  /** Past the window, or no window stated with a fee: it costs this, which needs its own yes. */
  | { readonly kind: "fee"; readonly fee: Money }
  /** Past the window with no fee stated: the place may refuse or charge; ask the person. */
  | { readonly kind: "late" }
  /** Nothing is stated: never called free. */
  | { readonly kind: "unknown" };

/** Where a cancel (or a move, with `changeBy`) stands now, epoch ms. */
export function cancelVerdict(
  policy: BookingPolicy,
  now: number,
  which: "cancel" | "change" = "cancel"
): CancelVerdict {
  const by =
    which === "change" ? (policy.changeBy ?? policy.cancelBy) : policy.cancelBy;
  if (by !== undefined) {
    const at = Date.parse(by);
    if (Number.isFinite(at) && now <= at) return { kind: "free", until: by };
    return policy.noShowFee
      ? { kind: "fee", fee: policy.noShowFee }
      : { kind: "late" };
  }
  return policy.noShowFee
    ? { kind: "fee", fee: policy.noShowFee }
    : { kind: "unknown" };
}
