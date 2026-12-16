/**
 * The answer to a mail the person wrote to their own address, by email as well as in their chat
 * (decisions EMC4, EMC5): sent from the delivery of a turn's reply, so it carries the turn's own
 * words that reached them, never a line that rode in the same message (EMC16), and never more than
 * once a mail. See `message.ts` for how the mail became a turn.
 */
import { productionComposition } from "@compose/production";
import { agentMailMessages } from "@config/settings";
import { answerSubject, withoutOwnLinks } from "@core/agent-mail/own-message";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { addressOfUser, claimMailAnswer } from "@db/services/agent-mail";
import { readUserProfile } from "@db/services/user-profile";
import {
  applicationOrigin,
  filesOrigin,
  publicConnectOrigin,
  publicFilesOrigin,
  publicKeyOrigin,
  publicOrigin,
  publicVaultOrigin,
  publicWalletOrigin,
  publicWebOrigin,
} from "@shared/environment/origin";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { auditLater, logFailure } from "../messaging/trace";

const sendLimitMs = 15_000;

/**
 * Every address of ours a link in an answer could open (EMC10): the app, the web pages, the files
 * host, the vault, a connect link's, a key page's and the wallet's, each a one-time link's home.
 */
function ownOrigins() {
  return [
    publicOrigin,
    publicWebOrigin,
    publicFilesOrigin,
    publicVaultOrigin,
    publicConnectOrigin,
    publicKeyOrigin,
    publicWalletOrigin,
    filesOrigin,
    applicationOrigin,
  ].flatMap((originOf) => {
    try {
      const origin = originOf();
      return origin === undefined ? [] : [origin];
    } catch {
      // None set here (`applicationOrigin` throws without one), so no link of ours can name it.
      return [];
    }
  });
}

/**
 * The answer to a mail they wrote, by email as well (EMC5): the turn's own words of its reply that
 * reached their chat, and nothing that rode with them there (EMC16), from their own agent address,
 * to the one proven address the mail came from, threaded under it. Claimed once, by the turn whose
 * burst holds that mail's line, so a second bubble or a retry sends nothing more; the address is
 * forgotten by the claim itself. Never throws: their chat has the answer whatever comes of this.
 */
export async function answerByMail(input: {
  readonly conversationId: string;
  readonly turnKey: string;
  readonly market: string;
  readonly subjectHash: string;
  readonly words: readonly string[];
  /** The turn stopped to ask them something: its question stays in their chat (EMC10). */
  readonly asks: boolean;
}) {
  try {
    const landed = input.words.join("\n\n").trim();
    if (landed === "") return;
    const claimed = await claimMailAnswer(db, {
      conversationId: input.conversationId,
      turnKey: input.turnKey,
      answerableSince: new Date(
        Date.now() - agentMailMessages.answerWithinHours * 60 * 60 * 1000
      ),
    });
    if (!claimed) return;
    const [door, address, profile, { plane }] = await Promise.all([
      productionComposition.openMailDoor(),
      addressOfUser(db, claimed.userId),
      readUserProfile(accessScopeForUser(`better-auth:${claimed.userId}`)),
      productionComposition.source.effective(),
    ]);
    const domain = door?.domain();
    if (!address || domain === undefined) return;
    const copy = plane.copy.agentMail;
    const ours = `${address.localPart}@${domain}`;
    // A question, its buttons and its link are answered in their chat alone; a link of ours in a
    // reply opens only from there (EMC10).
    const said = input.asks
      ? fillName(plane, copy.answerAsked)
      : withoutOwnLinks(
          landed,
          ownOrigins(),
          fillName(plane, copy.answerLinkInChat)
        );
    await productionComposition.stackFor(input.market).agentMail.send(
      {
        from: {
          address: ours,
          name: profile.firstName
            ? `${profile.firstName}'s assistant`
            : `${plane.product.name} assistant`,
        },
        // The one address it came from, and nobody else on it (EMC4).
        to: [claimed.replyTo],
        subject: answerSubject(claimed.subject, copy.answerNoSubject),
        text: `${said}\n\n--\n${fillName(plane, copy.answerSignature)}`,
        replyTo: ours,
        inReplyTo: claimed.messageId,
        references: claimed.references,
        answers: true,
        // One answer a mail, whichever turn or bubble sends it.
        idempotencyKey: `mail-answer:${claimed.id}`,
      },
      {
        market: input.market,
        signal: AbortSignal.timeout(sendLimitMs),
        correlationHash: input.subjectHash,
      }
    );
    auditLater({
      type: "agent_mail.answered",
      actor: { kind: "agent" },
      subject: input.subjectHash,
      market: input.market,
      reasonCode: "answered",
    });
  } catch (cause) {
    logFailure("agent mail answer", cause);
  }
}
