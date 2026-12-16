/**
 * The errands note for a turn (decision ER4), in place of the open-tasks note: every errand by its
 * #n with where it stands, what finished lately with the picks it kept, offers that still stand,
 * which errand this message replied to, and a status they asked for a moment before this message,
 * which this turn then answers in its one reply (GAP-57). Never throws: a turn goes on without it.
 */
import { errandHasEnded } from "@core/errands/model";
import { errandsNote } from "@core/errands/note";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { RegisteredText } from "@core/ports/registered-text";
import { db } from "@db";
import { claimStatusAsk, inboundRefsFrom, linksOf } from "@db/services/errands";
import { offerViewOf, standingOffers } from "@db/services/offers";
import { logFailure } from "../messaging/trace";
import { errandsOf } from "./views";
import type { ErrandOwner } from "./views";

/** A status asked this long before a message is the same breath as that message. */
const statusWithMs = 10_000;

export async function errandsNoteOfTurn(
  prompts: RegistryView,
  input: ErrandOwner & {
    readonly turnKey: string;
    readonly zone?: string | undefined;
    /** The first message this turn answers. */
    readonly fromInboundId: bigint;
  }
): Promise<RegisteredText | undefined> {
  try {
    const now = Date.now();
    const errands = await errandsOf(input, { now });
    const [offers, refs] = await Promise.all([
      standingOffers(db, {
        conversationId: input.conversationId,
        now,
        sources: ["watch", "help", "failure", "forward", "voice"],
      }),
      inboundRefsFrom(db, {
        conversationId: input.conversationId,
        fromId: input.fromInboundId,
      }),
    ]);
    const links = await linksOf(db, {
      conversationId: input.conversationId,
      refs,
    });
    const aboutId = links.findLast(
      ({ errandId }) => errandId !== null
    )?.errandId;
    const about = errands.find(({ id }) => id === aboutId);
    const anyOpen = errands.some(({ state }) => !errandHasEnded(state));
    const statusAsked = anyOpen
      ? await claimStatusAsk(db, {
          conversationId: input.conversationId,
          by: input.turnKey,
          withinMs: statusWithMs,
          now,
        })
      : false;
    return errandsNote(prompts, {
      errands,
      now,
      zone: input.zone,
      offers: offers.map(offerViewOf),
      about,
      statusAsked,
    });
  } catch (cause) {
    logFailure("errands note", cause);
    return undefined;
  }
}
