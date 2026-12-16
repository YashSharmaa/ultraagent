/**
 * A person's Stripe payouts, read with their own restricted key (wave 9, 9B; WS-34; decision
 * MO13): every payout whose arrival falls in the window, then each one's balance transactions,
 * from which its figures are worked out here, exactly, in minor units: gross is what charges
 * brought in, fees every line's fee (a dispute's fee among them), refunds and disputes what was
 * taken back, and net the payout's own amount. Only ids, days, codes and numbers leave this file:
 * a charge's customer, card or description never does.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { Payout, PayoutsPort } from "@core/ports/payouts";
import { payoutStatuses } from "@core/ports/payouts";

const base = "https://api.stripe.com";
const callLimitMs = 15_000;
/** One window's payouts and one payout's lines, at most: a business's year, a big payout's day. */
const mostPayouts = 400;
const mostLines = 5000;

const payoutSchema = z.looseObject({
  id: z.string().regex(/^po_[A-Za-z0-9]+$/u),
  amount: z.number().int(),
  currency: z.string().regex(/^[a-z]{3}$/u),
  arrival_date: z.number().int(),
  status: z.enum(payoutStatuses),
  failure_code: z.string().nullish(),
});

const lineSchema = z.looseObject({
  id: z.string().optional(),
  amount: z.number().int(),
  fee: z.number().int().default(0),
  type: z.string(),
  reporting_category: z.string().optional(),
  source: z.string().nullish(),
});

const pageOf = <T extends z.ZodType>(item: T) =>
  z.looseObject({
    object: z.literal("list"),
    data: z.array(item),
    has_more: z.boolean().default(false),
  });

/** A line a dispute took back: by its reporting category, or a dispute's own id as its source. */
function isDispute(line: z.infer<typeof lineSchema>) {
  return (
    line.reporting_category === "dispute" ||
    (line.source ?? "").startsWith("dp_")
  );
}

/** A day as `2026-11-02`, from Stripe's seconds since 1970, on UTC's calendar. */
function dayOf(seconds: number) {
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}

function secondsOf(day: string) {
  return Math.floor(Date.parse(`${day}T00:00:00Z`) / 1000);
}

export function createStripePayoutsPort(deps: AdapterDeps): PayoutsPort {
  async function get<T extends z.ZodType>(
    path: string,
    token: string,
    schema: T,
    ctl: Ctl
  ): Promise<z.infer<T>> {
    const response = await deps
      .fetch(`${base}${path}`, {
        headers: {
          accept: "application/json",
          authorization: `Bearer ${token}`,
        },
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("payouts.unreachable", "Stripe did not answer.", {
          cause,
          retryable: true,
        });
      });
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      throw new PortError(
        "payouts.unauthorized",
        "Stripe refused the key, or it cannot read payouts and balance."
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new PortError(
        "payouts.status",
        `Stripe answered ${String(response.status)}.`,
        {
          retryable: response.status === 429 || response.status >= 500,
        }
      );
    }
    const parsed = schema.safeParse(
      await response.json().catch(() => undefined)
    );
    if (!parsed.success) {
      throw new PortError(
        "payouts.unreadable",
        "Stripe's answer did not parse."
      );
    }
    return parsed.data;
  }

  /** Every page of a list, by `starting_after`, up to `most` items. */
  async function all<T extends z.ZodType>(
    path: string,
    token: string,
    item: T,
    most: number,
    idOf: (value: z.infer<T>) => string | undefined,
    ctl: Ctl
  ) {
    const items: z.infer<T>[] = [];
    let after: string | undefined;
    for (;;) {
      const joiner = path.includes("?") ? "&" : "?";
      // oxlint-disable-next-line eslint/no-await-in-loop -- Pages follow one another by their cursor.
      const page = await get(
        `${path}${joiner}limit=100${after === undefined ? "" : `&starting_after=${encodeURIComponent(after)}`}`,
        token,
        pageOf(item),
        ctl
      );
      items.push(...page.data);
      const last = page.data.at(-1);
      after = last === undefined ? undefined : idOf(last);
      // Past the cap the list is refused, never cut: a cut list reads as the whole window (185).
      if (items.length > most || (items.length === most && page.has_more)) {
        throw new PortError(
          "payouts.too_many",
          `More than ${String(most)} in that window: ask for a shorter one.`
        );
      }
      if (!page.has_more || after === undefined) break;
    }
    return items;
  }

  return {
    async listPayouts({ access, from, to }, ctl) {
      const payouts = (
        await all(
          `/v1/payouts?arrival_date[gte]=${String(secondsOf(from))}&arrival_date[lt]=${String(secondsOf(to))}`,
          access.accessToken,
          payoutSchema,
          mostPayouts,
          (payout) => payout.id,
          ctl
        )
      )
        // The window as asked, whatever a page held beside it.
        .filter((payout) => {
          const day = dayOf(payout.arrival_date);
          return day >= from && day < to;
        })
        .toSorted(
          (a, b) => a.arrival_date - b.arrival_date || a.id.localeCompare(b.id)
        );
      const read: Payout[] = [];
      for (const payout of payouts) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One payout's lines after another's.
        const lines = await all(
          `/v1/balance_transactions?payout=${encodeURIComponent(payout.id)}`,
          access.accessToken,
          lineSchema,
          mostLines,
          (line) => line.id,
          ctl
        );
        // The payout's own line (its amount going to the bank) is not one of what made it up.
        const parts = lines.filter((line) => line.type !== "payout");
        read.push({
          id: payout.id,
          arrival: dayOf(payout.arrival_date),
          status: payout.status,
          currency: payout.currency.toUpperCase(),
          grossMinor: parts
            .filter((line) => line.type === "charge" || line.type === "payment")
            .reduce((sum, line) => sum + line.amount, 0),
          feesMinor: parts.reduce((sum, line) => sum + line.fee, 0),
          // Taken back, so their lines are negative: as amounts they are what left.
          refundsMinor: parts
            .filter(
              (line) => line.type === "refund" || line.type === "payment_refund"
            )
            .reduce((sum, line) => sum - line.amount, 0),
          disputesMinor: parts
            .filter(isDispute)
            .reduce((sum, line) => sum - line.amount, 0),
          netMinor: payout.amount,
          disputes: [
            ...new Set(
              parts
                .filter(isDispute)
                .flatMap((line) =>
                  line.source?.startsWith("dp_") ? [line.source] : []
                )
            ),
          ],
          failure: payout.failure_code ?? undefined,
        });
      }
      return read;
    },
  };
}
