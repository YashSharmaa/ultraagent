/**
 * A code sent from a person's own chat, which confirms what a link of theirs opened: an account
 * (Google, Microsoft, Slack or Notion) held until now, or a browser session on the vault. A link
 * can be forwarded, and the code is shown only on the page the press opened, so only someone with
 * this chat and that page can finish it. Answered in fixed words, with no model, because no model
 * needs to read it.
 *
 * Connecting an account is never the end of what they asked (decision RH5): "what's on my calendar
 * tomorrow?" sent them the link, so once the account is in, the turn that was waiting runs again
 * with a fixed note naming what it now allows, and they never have to say they are done.
 */
import controlPlane from "@config/control-plane";
import { productionComposition } from "@compose/production";
import {
  slotFromControlPlane,
  slotFromStore,
} from "@core/control-plane/registry/slot-text";
import { abilityCodesOf } from "@core/turn/stored-forms";
import { db } from "@db";
import {
  codeIn,
  confirmByCode,
  sentByStartLink,
} from "@db/services/confirmations";
import { releaseHeldGrant } from "@db/services/connectors";
import { noteConsent } from "@db/services/reconnect";
import type { ChannelPort, ConversationRef } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import type { ResumeAfterCode } from "@core/turn/resume";
import {
  fillProvider,
  isConnectorProvider,
  whatItAllows,
} from "../google-workspace/connect";
import { answerAppCode } from "../apps/connection/connect";
import { startMailPush } from "../mail-push/watch";
import { resumedAccountTag, resumedTag } from "./grant-answers";
import { auditLater, logFailure } from "./trace";

export interface LinkCodeAnswer {
  /** Said at once, in fixed words. */
  readonly said: string;
  /**
   * For the turn that runs after it, when an account just came in: what came in, which the turn
   * is told in `note/resume.*`'s words (`resumeNote` in `core/turn/resume.ts`, decision PRG163).
   * The person's message is the code, so it is not read as a request, and nothing they asked
   * before is repeated: the session has it.
   */
  readonly resume?: ResumeAfterCode | undefined;
  /**
   * The account that just came in, where one did: its provider and their name for it, what marks
   * the turn that runs on it as resumed for that account (SXSY4-1), and its row's key, the one fact
   * its "connected" line says (SXSY4-2).
   */
  readonly connected?:
    | {
        readonly provider: string;
        readonly account: string;
        readonly rowKey: string;
      }
    | undefined;
}

/** The fact a "connected" line says, so a newer one for the same account replaces it (SXSY4-2). */
export function connectedFact(rowKey: string) {
  return `connected:${rowKey}`;
}

/**
 * A code that came by a page's start link (`/start LINK-123456`, RH11), once it has been read: the
 * chat sent those words for them when they tapped the page's button, so they are taken back from
 * the chat and "/start" never stays there as their words (SXSY4-4; acceptance run 15 showed
 * "/start" as the person's message twice, which reads as starting over). Only where the channel
 * lets a bot take back what a person sent (Telegram, in a private chat); elsewhere, and for a code
 * they typed themselves, nothing changes. Never waited for, and never throws.
 */
export function takeBackStartLink(input: {
  readonly channel: Pick<ChannelPort, "unsend">;
  readonly conversation: ConversationRef;
  /** Their own words in the message, as stored. */
  readonly words: string;
  /** The channel's id for that message, where it gave one. */
  readonly messageId: string | null | undefined;
  readonly ctl: Ctl;
}) {
  const { messageId } = input;
  if (messageId === undefined || messageId === null) return;
  if (!sentByStartLink(input.words)) return;
  void input.channel
    .unsend({ conversation: input.conversation, messageId }, input.ctl)
    .catch((cause: unknown) => {
      logFailure("start link", cause);
    });
}

/** The turn's tags for the account that came in on its code, or none (SXSY4-1). */
export function resumedTags(
  answer: LinkCodeAnswer | undefined
): Readonly<Record<string, string>> {
  return answer?.connected === undefined || answer.resume === undefined
    ? {}
    : {
        [resumedTag]: answer.connected.provider,
        [resumedAccountTag]: answer.connected.account,
      };
}

/**
 * Their watches parked while an account needed connecting again look at once, from where they
 * left off (AE60): a grant of ours coming back (ae-r2) and an app our own tools read through the
 * connection service's relay (OLK28) both wake them here. Never waited for, and it never throws, a
 * failed load included. Loaded when asked, and here rather than in a file the root agent imports:
 * the sweep reaches the desk, and eve bundles the root agent into one module, which loading the
 * sweep from one of its files split in two (SXR34, `tests/agent/eve-bundle.test.ts`).
 */
function wakeParked(userId: string, provider: string, now: Date) {
  void import("../monitors/sweep")
    .then(({ wakeParkedWatches }) =>
      wakeParkedWatches({ userId, provider, now: now.getTime() })
    )
    .catch((cause: unknown) => {
      logFailure("monitor wake", cause);
    });
}

/** What to say back, when the message was a code and something of theirs was waiting for one. */
export async function answerLinkCode(input: {
  readonly userId: string;
  readonly ownWords: string;
  readonly now: Date;
}): Promise<LinkCodeAnswer | undefined> {
  const code = codeIn(input.ownWords);
  if (code === undefined) return undefined;
  const result = await confirmByCode(db, {
    userId: input.userId,
    code,
    now: input.now,
  });
  if (result.outcome === "none") return undefined;
  if (result.outcome === "wrong") {
    return { said: controlPlane.copy.connect.wrongCode };
  }
  if (result.row.kind === "vault") {
    return { said: controlPlane.copy.webLink.confirmed };
  }
  // Another app, held at the connection service until this code (the apps round).
  if (result.row.kind === "app") {
    const answered = await answerAppCode(result.row, input.now);
    // One our own tools read through the relay wakes what its lapse parked (OLK28).
    if (answered.wakes !== undefined) {
      wakeParked(result.row.userId, answered.wakes, input.now);
    }
    return { said: answered.said, resume: answered.resume };
  }
  const released = await releaseConfirmedGrant(result.row, input.now);
  if (!released) return { said: controlPlane.copy.connect.failed };
  // What came in, as slot text made where each is read (the registry release's fix, PRG214): the
  // copy's name for the provider, as the effective control plane holds it, and the account's
  // closed ability codes, as the grant kept them. A provider the copy has no name for resumes on no
  // note, so no word of code's own ever stands for one.
  const { plane } = await productionComposition.source.effective();
  const providerName = isConnectorProvider(released.provider)
    ? plane.copy.connect.providers[released.provider]
    : undefined;
  // Fewer abilities than the link asked: the boxes left unticked at the vendor, said plainly with
  // how to add them, so a later read never fails with no word (OB-10).
  const words = controlPlane.copy.connect;
  const leftOff =
    released.leftOff.length === 0
      ? ""
      : ` ${words.leftOff.replaceAll("{{what}}", whatItAllows(released.leftOff))}`;
  // Every box left unticked: no "I can … now" with nothing in it, only that it is connected and
  // what was left off (OB-10's cold check).
  const confirmed =
    released.abilities.length === 0
      ? words.confirmed
          .split(/(?<=[.?!])\s+/u)
          .filter((sentence) => !sentence.includes("{{what}}"))
          .join(" ")
      : words.confirmed.replaceAll(
          "{{what}}",
          whatItAllows(released.abilities)
        );
  return {
    said: fillProvider(
      `${confirmed}${leftOff}`,
      released.account === "primary"
        ? released.provider
        : `${fillProvider("{{provider}}", released.provider)} (${released.account})`
    ),
    // One of several accounts at a provider goes by their own name for it (WA3).
    resume:
      providerName === undefined
        ? undefined
        : {
            kind: "account",
            account: slotFromControlPlane(providerName),
            abilities: slotFromStore(abilityCodesOf(released.abilities)),
            name: released.account,
          },
    connected: {
      provider: released.provider,
      account: released.account,
      rowKey: released.rowKey,
    },
  };
}

/**
 * An account held for its code, once that code is confirmed: saved, a fresh window for the
 * reconnect line, its inbox's push started (GPU7), and on the ledger. The chat's code and a signed-in browser's own return from the
 * vendor (FCO8) both end here, so an account comes in one way.
 */
export async function releaseConfirmedGrant(
  row: Parameters<typeof releaseHeldGrant>[0],
  now: Date
) {
  const released = await releaseHeldGrant(row).catch((cause: unknown) => {
    logFailure("held grant", cause);
    return undefined;
  });
  if (!released) return undefined;
  // A fresh window for the reconnect line (GPU14). It never holds the connection up.
  await noteConsent({
    userId: row.userId,
    // The account row's own key, so each of several accounts has its own window (WA3).
    provider: released.rowKey,
    at: now,
  }).catch((cause: unknown) => {
    logFailure("connector consent", cause);
  });
  // Its inbox's push, where it is Google and push is on there (GPU7). Never waited for: a watch that
  // cannot start leaves the connection as it is, and the hourly sweep tries again.
  void startMailPush({
    userId: row.userId,
    rowKey: released.rowKey,
    account: released.account,
    market: released.market,
    subjectHash: released.subjectHash,
    abilities: released.abilities,
    now: now.getTime(),
  });
  // Watches parked while it had lapsed look again at once (ae-r2, AE60).
  wakeParked(row.userId, released.provider, now);
  auditLater({
    type: "connector.connected",
    actor: { kind: "user" },
    subject: released.subjectHash,
    market: released.market,
    target: { kind: "connector", id: released.provider },
    // The service in the clear as well as under the target's keyed ref, so the ledger can count
    // Google's connections for its 100 places while the app is unverified (WD8, WD17): the keyed
    // ref differs for each person, so it alone cannot say which service a row is about.
    adapter: released.provider,
    itemCount: released.abilities.length,
  });
  return released;
}
