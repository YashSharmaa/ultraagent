/**
 * What goes to someone who is not the person: the first message says who it is from, and it
 * never goes as if they had written it unless they approved that message, which the tool's own
 * approval holds. A market can add its own mark on whatever leaves the service, as Korea's law
 * asks, and that comes from config. Only email can reach a third party today, and no market is
 * offered it yet, so this is on the path it will take. Readings for counsel, not legal advice.
 */
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import { thirdPartyMessage } from "@core/turn/disclosure";
import { noticeText } from "@core/turn/entry";
import { db } from "@db";
import {
  claimThirdPartyContact,
  listThirdPartyContacts,
} from "@db/services/cases";
import type { KeepOutCategory } from "@core/safety/keep-out";
import { refuseKeptOut } from "./keep-out";
import { subjectHash } from "./subject";
import { logFailure } from "./trace";

/**
 * A message on its way to these people, as it should arrive, and what to call once it has. Nobody
 * counts as told until it has gone: a send that fails leaves the next try still saying who it is
 * from. A record that could not be kept only means saying it once more, so it stops nothing. A
 * message holding a detail they asked to keep out, that its card did not say, throws
 * `KeptOutError` before anything is framed, whichever path sends it.
 */
export async function asThirdPartyMessage(input: {
  readonly market: string;
  readonly userId: string;
  readonly recipients: readonly string[];
  readonly body: string;
  /** What to call the person it is for. Left out, it says nobody has told us. */
  readonly userName?: string | null | undefined;
  /** Its subject, which their terms are read in too. */
  readonly subject?: string | undefined;
  /**
   * The kept-out kinds its card said plainly and they said yes to (`keptOutShown`). Any other kind
   * they ruled out, found in it on positive proof, stops it here: the last fence (AE45).
   */
  readonly shown?: readonly KeepOutCategory[] | undefined;
  /**
   * False for an escalation's mail (the founder, 2026-11-27; esc-windows, ESW12): the person's own
   * complaint in their own first person, from their own mailbox, whose exact bytes they approve
   * (EX5), which closes with their own line that an AI assistant helped write it in place of the
   * opening introduction. Nobody is then counted as told, so anything else to that desk still opens
   * with the introduction. Left out, the first message to anyone opens with it, as always.
   */
  readonly introduce?: boolean | undefined;
}) {
  await refuseKeptOut({
    userId: input.userId,
    outgoing: { subject: input.subject, body: input.body },
    shown: input.shown,
  });
  const { plane } = await productionComposition.source.effective();
  const hashes = input.recipients.map((recipient) =>
    subjectHash("third-party", recipient.trim().toLowerCase())
  );
  const known = await listThirdPartyContacts(db, {
    userId: input.userId,
    recipientHashes: hashes,
  });
  const introduction = input.userName
    ? noticeText(plane, "thirdParty", input.market).replaceAll(
        "{{user}}",
        input.userName
      )
    : noticeText(plane, "thirdPartyNoName", input.market);
  const introduces = input.introduce !== false;
  return {
    body: thirdPartyMessage({
      body: input.body,
      firstMessage: introduces && hashes.some((hash) => !known.includes(hash)),
      introduction,
      label: ownEntry(plane.markets, input.market)?.notices.outputLabel,
    }),
    delivered: async () => {
      // Told who it is from only where it said so: a mail that opened with no introduction tells
      // nobody, so their next message from us still does.
      if (!introduces) return;
      await Promise.all(
        hashes.map((recipientHash) =>
          claimThirdPartyContact(db, {
            userId: input.userId,
            recipientHash,
          })
        )
      ).catch((cause: unknown) => {
        logFailure("third-party contact", cause);
      });
    },
  };
}
