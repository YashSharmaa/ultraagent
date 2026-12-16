/**
 * Another way to reach someone, because any route can vanish on a platform's or a government's
 * decision. Where a channel has shown us a number, that number is the second route and nothing
 * needs asking. Where it has not, they are told once where else they can find us, and never
 * again, and an account on the other channel with the same number links the two when it comes.
 * It is a route, not a joined account: decision V10 holds, and neither reads the other's memory.
 */
import type { ChannelDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { claimSecondChannelOffer, noteSecondChannel } from "@db/services/age";
import type { TurnAttributes } from "./attributes";
import { sendOwed } from "./delivery";
import { logFailure } from "./trace";

/** Where a verified number can be reached with no account on record there. */
const reachableByNumber = "imessage";

/** A number has just been proved. Nothing is sent to it: it is only written down. */
export async function captureSecondChannel(input: {
  readonly channel: string;
  readonly externalId: string;
  readonly phoneE164: string | null | undefined;
  readonly market: string;
}) {
  if (!input.phoneE164) return;
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, input.market);
  const canUseIt =
    input.channel !== reachableByNumber &&
    market?.channels[reachableByNumber]?.enabled === true;
  await noteSecondChannel(db, {
    channel: input.channel,
    externalId: input.externalId,
    phoneE164: input.phoneE164,
    byNumber: canUseIt ? reachableByNumber : undefined,
  }).catch((cause: unknown) => {
    logFailure("second channel", cause);
  });
}

/**
 * Said once, on a turn that went well and asked nothing else, where another channel's door is
 * open and it can say how to find it. A person who ignores it is never told again.
 */
export async function offerSecondChannelOnce(
  turn: TurnAttributes,
  identity: {
    readonly externalId: string;
    readonly secondChannel: string | null;
    readonly secondChannelOfferedAt: Date | null;
  },
  openDoor: (channel: "telegram") => Promise<ChannelDoor | undefined>
) {
  if (identity.secondChannel !== null) return false;
  if (identity.secondChannelOfferedAt !== null) return false;
  // A channel that shows a number has one, and only the other way round needs saying.
  if (turn.channel !== reachableByNumber) return false;
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, turn.market);
  if (market?.channels.telegram?.enabled !== true) return false;
  const door = await openDoor("telegram");
  const link = await door?.reachLink?.({
    market: "door",
    signal: AbortSignal.timeout(5000),
  });
  if (!link) return false;
  const claimed = await claimSecondChannelOffer(db, {
    channel: turn.channel,
    externalId: identity.externalId,
  });
  if (!claimed) return false;
  const text = fillName(plane, plane.copy.onboarding.secondChannel).replaceAll(
    "{{link}}",
    link
  );
  await sendOwed({
    conversationId: turn.conversationId,
    conversation: turn.conversation,
    market: turn.market,
    subjectHash: turn.subjectHash,
    key: "second-channel:offer",
    body: text,
    bubbles: [text],
  });
  return true;
}
