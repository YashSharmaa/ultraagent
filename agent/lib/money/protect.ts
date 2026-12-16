/**
 * Price protection after a purchase (bet 24, MY-04; decision MO11): a standing watch on what they
 * bought, from now until its return window closes, made as an ordinary price watch so it is on
 * their list, stopped in words like any other, and read on the monitors' own clock. It starts from
 * what they paid, tells them once when the price is under it by more than the config's floor, in
 * the money desk's words ("It dropped ₹1,200 inside your return window", with how to claim), and
 * ends with the window. It reads a public page and tells them; it asks no store for anything.
 */
import { randomUUID } from "node:crypto";
import { moneyDesk as moneyConfig } from "@config/money";
import { momentOf } from "@core/money/model";
import type { MoneyCurrency } from "@core/money/model";
import { firstCheckAt } from "@core/monitors/cadence";
import { monitorHost, monitorLimits } from "@core/monitors/model";
import type { MonitorTarget } from "@core/monitors/model";
import type { AccessScope } from "@shared/identity/access-scope";
import { db } from "@db";
import { createMonitor } from "@db/services/monitors";
import { ensureScope } from "@db/services/scope";

/** The price at or under which a drop is worth a claim: what they paid less the config's floor. */
function claimLine(paidMinor: number) {
  const floor = Math.ceil((paidMinor * moneyConfig.protectFromBp) / 10_000);
  return Math.max(1, paidMinor - floor + 1);
}

export async function protectPurchase(input: {
  readonly scope: AccessScope;
  readonly market: string;
  readonly conversation: {
    readonly conversationChannel: string;
    readonly conversationId: string;
  };
  readonly url: string;
  readonly item: string;
  readonly paidMinor: number;
  readonly currency: MoneyCurrency;
  /** The last day of the return window, on their calendar. */
  readonly until: string;
  readonly zone: string;
  readonly now: number;
}) {
  const target: MonitorTarget = {
    kind: "price",
    url: input.url,
    belowMinor: claimLine(input.paidMinor),
    currency: input.currency,
    restock: false,
    protect: { paidMinor: input.paidMinor, until: input.until },
  };
  const id = randomUUID();
  const everyMinutes = monitorLimits.defaultEveryMinutes;
  await ensureScope(input.scope);
  return createMonitor(db, {
    id,
    scope: input.scope,
    market: input.market,
    conversationChannel: input.conversation.conversationChannel,
    conversationId: input.conversation.conversationId,
    label: input.item.slice(0, 120),
    target,
    // It starts from what they paid: a price under the line on the first look is a drop to tell.
    state: {
      price: {
        firstMinor: input.paidMinor,
        lastMinor: input.paidMinor,
        currency: input.currency,
        name: input.item.slice(0, 120),
      },
    },
    host: monitorHost(target),
    everyMinutes,
    fasterAgreed: false,
    afterHit: "stop",
    offer: "none",
    nextCheckAt: firstCheckAt({ id, now: input.now, everyMinutes }),
    // The window's last day, to its end on their clock.
    expiresAt: momentOf(input.until, 24 * 60 - 1, input.zone),
    now: input.now,
  });
}
