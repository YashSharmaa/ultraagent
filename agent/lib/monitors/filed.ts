/**
 * Following what a person forwards (decision AM14), or what their own inbox had (WT8). Filing a
 * trip with a reference follows it for a later mail under that reference that changes its dates or
 * places, and a flight to its check-in the day before; filing a bill due two days or more from now
 * follows it to the day before it is due; and an order with a delivery day, to that morning, each through a monitor of
 * kind `filed` that the sweep checks hourly with no model, reading `filed_items`. A later mail
 * under a reference already followed checks that monitor at once, so the change is said as soon
 * as the mail is filed, in place of the plain filed line. Only where the market has monitors on.
 */
import { randomUUID } from "node:crypto";
import { productionComposition } from "@compose/production";
import type { FiledFacts, FiledKind } from "@core/agent-mail/filing";
import { firstCheckAt } from "@core/monitors/cadence";
import { filedName, followPlan } from "@core/monitors/filed";
import { monitorLimits } from "@core/monitors/model";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { filedUnderReference } from "@db/services/agent-mail";
import { createMonitor, filedMonitorsFor } from "@db/services/monitors";
import { readConversationForProactive } from "@db/services/proactive";
import { ensureScope } from "@db/services/scope";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { checkMonitorNow } from "./sweep";
import { monitorsOn } from "./switch";

const hourMs = 60 * 60_000;

/** What became of following one filed item. */
export interface Followed {
  /** A monitor already following it said the change, or holds it until it can. */
  readonly said: boolean;
  /** What it is followed for, so the filed line can say so. */
  readonly following?: "trip" | "bill" | "order" | undefined;
}

const scopeOf = (userId: string) => accessScopeForUser(`better-auth:${userId}`);

/** What a filed item of theirs is followed for, if anything follows it. */
export async function followingOf(userId: string, itemId: string) {
  const [monitor] = await filedMonitorsFor(db, {
    scope: scopeOf(userId),
    itemIds: [itemId],
  });
  return monitor?.target.kind === "filed" ? monitor.target.watch : undefined;
}

export async function followFiled(input: {
  readonly userId: string;
  readonly market: string;
  readonly conversation: {
    readonly conversationId: string;
    readonly channel: string;
  };
  readonly item: {
    readonly id: string;
    readonly kind: FiledKind;
    readonly facts: FiledFacts;
  };
  readonly now?: number | undefined;
}): Promise<Followed> {
  const { item, userId } = input;
  if (item.kind !== "trip" && item.kind !== "bill" && item.kind !== "order") {
    return { said: false };
  }
  const { plane } = await productionComposition.source.effective();
  if (!monitorsOn(plane, input.market)) return { said: false };
  const now = input.now ?? Date.now();
  const scope = scopeOf(userId);
  // A later mail under a reference already followed: that monitor looks now, and says the change.
  if (item.facts.reference) {
    const earlier = await filedUnderReference(db, {
      userId,
      kind: item.kind,
      reference: item.facts.reference,
      except: item.id,
    });
    const [following] = await filedMonitorsFor(db, {
      scope,
      itemIds: earlier.map((each) => each.id),
    });
    if (following?.target.kind === "filed") {
      const outcome = await checkMonitorNow(following.id, now);
      return {
        said: outcome === "alerted" || outcome === "held",
        following: following.target.watch,
      };
    }
  }
  const row = await readConversationForProactive(
    db,
    input.conversation.conversationId
  );
  const zone = (row && personZone(row, now).zone) ?? "UTC";
  const plan = followPlan({ kind: item.kind, facts: item.facts, zone, now });
  if (!plan) return { said: false };
  await ensureScope(scope);
  const id = randomUUID();
  const everyMinutes = monitorLimits.defaultEveryMinutes;
  const made = await createMonitor(db, {
    id,
    scope,
    market: input.market,
    conversationChannel: input.conversation.channel,
    conversationId: input.conversation.conversationId,
    label: filedName(item.facts).slice(0, 120),
    target: { kind: "filed", itemId: item.id, watch: plan.watch },
    state: plan.state,
    host: undefined,
    everyMinutes,
    fasterAgreed: false,
    // A trip can change more than once before it happens; a bill is reminded of once.
    afterHit: plan.watch === "trip" ? "keep" : "stop",
    offer: "none",
    nextCheckAt: firstCheckAt({ id, now, everyMinutes }) + hourMs,
    expiresAt: plan.until,
    now,
  });
  return {
    said: false,
    following: made.outcome === "created" ? plan.watch : undefined,
  };
}
