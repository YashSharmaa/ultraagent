/**
 * Where spoken replies may go now (decision VR2). A voice note says a reply in a voice that is not
 * a person's, through a speech model whose vendor keeps what it said in abuse logs for up to 30
 * days and shuts the model down on 2027-01-06. So, like real-site browsing (RV1), it needs
 * `features.voiceReplies` on in the market's block and the market standing at `internal`, where
 * only the founders are let in, whatever the block says otherwise. A market only this
 * deployment's development runs (`devOnly`) counts as our own testing. Pure.
 */
import { marketStanding } from "../compliance/ladder";
import type { LadderWorld } from "../compliance/ladder";
import type { ControlPlane } from "../control-plane/types";

type MarketConfig = ControlPlane["markets"][string];

/** Why a spoken reply may not go in this market now, or nothing when it may. */
export function spokenReplyRefusal(
  world: LadderWorld,
  marketId: string,
  market: MarketConfig
): { readonly code: string; readonly detail: string } | undefined {
  if (market.features.voiceReplies !== true) return undefined;
  if (market.devOnly) return undefined;
  const { status } = marketStanding(world, marketId);
  return status === "internal"
    ? undefined
    : {
        code: "toggle.voice_replies_internal_only",
        detail: `Spoken replies run only in a market standing at internal (decision VR2), and "${marketId}" stands at ${status}.`,
      };
}
