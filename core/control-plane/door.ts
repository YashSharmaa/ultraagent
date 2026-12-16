/**
 * Which adapter answers a channel's webhooks in this deployment. A door is about the
 * deployment, not a person: a webhook arrives before anyone's market is known, so
 * this cannot be a market decision, and a closed market still has to be able to say
 * no. Market gates run later, per person.
 */
import { decide, featureOnIn, ownEntry } from "./decide";
import type { PolicyWorld } from "./decide";
import type { ChannelId } from "./types";

export type DoorDecision =
  | { readonly open: true; readonly adapter: string }
  | { readonly open: false; readonly reason: string };

function listedAdapters(world: PolicyWorld, channel: ChannelId) {
  const adapters = new Set<string>();
  for (const stack of Object.values(world.plane.stacks)) {
    for (const adapter of stack.channel[channel] ?? []) adapters.add(adapter);
  }
  for (const market of Object.values(world.plane.markets)) {
    for (const adapter of market.overrides.channel?.[channel] ?? []) {
      adapters.add(adapter);
    }
  }
  return [...adapters];
}

/**
 * Could this adapter serve anyone at all here? A market being off or a person being
 * off the list does not count against it, because the door still has to say no to
 * them. Its own declaration does: nobody should answer through an adapter whose
 * evidence lapsed or that no market's data policy allows.
 */
function servesSomeMarket(
  world: PolicyWorld,
  channel: ChannelId,
  adapter: string
) {
  return Object.entries(world.plane.markets).some(([market, config]) => {
    if (config.devOnly && world.production) return false;
    if (ownEntry(config.channels, channel) === undefined) return false;
    const { reasons, outcome } = decide(world, {
      market,
      port: "channel",
      channel,
      adapter,
      betaAllowlisted: true,
      internalSubject: true,
    });
    if (outcome !== "deny") return true;
    return !reasons.some(
      (reason) =>
        reason.step === "data-policy" || reason.step === "availability"
    );
  });
}

function adapterRefusal(
  world: PolicyWorld,
  channel: ChannelId,
  adapter: string
) {
  if (ownEntry(world.plane.adapters, adapter)?.enabled === false) {
    return "door.adapter_off";
  }
  const entry = world.catalog.get(adapter);
  if (!entry) return "door.adapter_unknown";
  if (!entry.handling) return "door.declaration_invalid";
  if (entry.adapter.status !== "built") return "door.adapter_not_built";
  if (entry.adapter.devOnly && world.production) return "door.dev_only";
  const expiresAt = Date.parse(`${entry.handling.reviewBy}T23:59:59.999Z`);
  if (!(world.now <= expiresAt)) return "door.review_expired";
  const availability = world.envFor
    ? entry.adapter.availability(world.envFor(entry.adapter))
    : { available: true as const };
  if (!availability.available) return "door.adapter_unavailable";
  return servesSomeMarket(world, channel, adapter)
    ? undefined
    : "door.data_policy";
}

/** Open only if a market in this deployment lists the channel and an adapter can serve it. */
export function decideDoor(
  world: PolicyWorld,
  channel: ChannelId
): DoorDecision {
  const listedSomewhere = Object.values(world.plane.markets).some(
    (market) =>
      ownEntry(market.channels, channel) !== undefined &&
      !(market.devOnly && world.production)
  );
  if (!listedSomewhere) return { open: false, reason: "door.channel_unlisted" };

  let reason = "door.no_adapter";
  for (const adapter of listedAdapters(world, channel)) {
    const refusal = adapterRefusal(world, channel, adapter);
    if (!refusal) return { open: true, adapter };
    reason = refusal;
  }
  return { open: false, reason };
}

/**
 * Which adapter answers the agent's own mail webhooks. Like a channel's door it is about the
 * deployment: a mail arrives before anyone's market is known. It opens only where some market
 * has `agentEmail` on and could use the adapter, so a deployment with the feature off everywhere
 * reads no mail at all (decision AM3).
 */
export function decideMailDoor(world: PolicyWorld): DoorDecision {
  const adapters = new Set<string>();
  for (const stack of Object.values(world.plane.stacks)) {
    for (const adapter of stack["agent-mail"]) adapters.add(adapter);
  }
  for (const market of Object.values(world.plane.markets)) {
    for (const adapter of market.overrides["agent-mail"] ?? []) {
      adapters.add(adapter);
    }
  }
  const wanted = Object.entries(world.plane.markets).filter(
    ([, config]) =>
      config.features.agentEmail === true &&
      !(config.devOnly && world.production)
  );
  if (wanted.length === 0) return { open: false, reason: "door.feature_off" };
  let reason = "door.no_adapter";
  for (const adapter of adapters) {
    if (ownEntry(world.plane.adapters, adapter)?.enabled === false) {
      reason = "door.adapter_off";
      continue;
    }
    const entry = world.catalog.get(adapter);
    if (!entry?.handling || entry.adapter.status !== "built") {
      reason = "door.adapter_not_built";
      continue;
    }
    const availability = world.envFor
      ? entry.adapter.availability(world.envFor(entry.adapter))
      : { available: true as const };
    if (!availability.available) {
      reason = "door.adapter_unavailable";
      continue;
    }
    const serves = wanted.some(
      ([market]) =>
        decide(world, {
          market,
          port: "agent-mail",
          adapter,
          features: ["agentEmail"],
          betaAllowlisted: true,
          internalSubject: true,
        }).outcome !== "deny"
    );
    if (serves) return { open: true, adapter };
    reason = "door.data_policy";
  }
  return { open: false, reason };
}

/**
 * Which mail adapter answers a mailbox's push (decision GPU3). Like the agent mail's door it is about
 * the deployment: a ping names a mailbox before anyone's market is known. It opens only where some
 * market has `mailPush` on (deny by default), an adapter of the `mail` stacks is built, enabled and
 * available, and that adapter says its push is wired (`pushes`, which only the composition root can
 * ask), so a deployment with the feature off everywhere, or no push wiring, answers no push at all.
 */
export function decideMailPushDoor(
  world: PolicyWorld,
  pushes: (adapter: string) => boolean
): DoorDecision {
  const adapters = new Set<string>();
  for (const stack of Object.values(world.plane.stacks)) {
    for (const adapter of stack.mail) adapters.add(adapter);
  }
  for (const market of Object.values(world.plane.markets)) {
    for (const adapter of market.overrides.mail ?? []) adapters.add(adapter);
  }
  const wanted = Object.entries(world.plane.markets).filter(
    ([market, config]) =>
      featureOnIn(world.plane, market, "mailPush") &&
      !(config.devOnly && world.production)
  );
  if (wanted.length === 0) return { open: false, reason: "door.feature_off" };
  let reason = "door.no_adapter";
  // An adapter that could push but is not wired is the reason worth naming (the doctor's line),
  // whatever another adapter after it lacks.
  let unwired = false;
  for (const adapter of adapters) {
    if (ownEntry(world.plane.adapters, adapter)?.enabled === false) {
      reason = "door.adapter_off";
      continue;
    }
    const entry = world.catalog.get(adapter);
    if (!entry?.handling || entry.adapter.status !== "built") {
      reason = "door.adapter_not_built";
      continue;
    }
    if (entry.adapter.devOnly && world.production) {
      reason = "door.dev_only";
      continue;
    }
    const availability = world.envFor
      ? entry.adapter.availability(world.envFor(entry.adapter))
      : { available: true as const };
    if (!availability.available) {
      reason = "door.adapter_unavailable";
      continue;
    }
    if (!pushes(adapter)) {
      unwired = true;
      continue;
    }
    const serves = wanted.some(
      ([market]) =>
        decide(world, {
          market,
          port: "mail",
          adapter,
          betaAllowlisted: true,
          internalSubject: true,
        }).outcome !== "deny"
    );
    if (serves) return { open: true, adapter };
    reason = "door.data_policy";
  }
  return { open: false, reason: unwired ? "door.unavailable" : reason };
}
