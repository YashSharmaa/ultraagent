/**
 * The last step of a connection, said plainly (the founders' test of 2026-11-23). A connect link
 * ends on a page that shows a code, and nothing is connected until that code comes back from the
 * person's own chat (decision FX15). The link's message says so up front (CK1, CK12), and while a
 * link of theirs is open or just ended, a message saying they finished, or a picture of that page,
 * gets the one step left in fixed words (CK2, CK7 to CK11). Code reads the state; a typed question
 * reads their message; this file holds the table between them and the words. Pure.
 *
 * No step-left line tells anyone to type or send a code they read (CK7): a page can be shown to
 * someone else, who pressed a forwarded link and signed in as themselves, and the code it shows
 * would connect that account to this chat. The only path named is the page's own button, on the
 * page they signed in on, which sends from the presser's own chat and so is refused by the binding
 * in any other. Nor is anything to be said to end a code (CK20): one that is not theirs is left
 * untapped, and runs out by itself.
 */
import type { ChannelId, ControlPlane } from "../control-plane/types";
import type { DecideAnswer } from "../ports/llm";
import { yesFrom } from "./chance";
import { connectStep, connectStepThresholds } from "./questions";

type ConnectCopy = ControlPlane["copy"]["connect"];

/**
 * Where their newest connect link stands, as `connectStepOf` reads it from state: `code`, a code
 * shown and waiting; `link`, sent and not yet pressed; `signing`, pressed and its sign-in (or its
 * key's check) not yet back, within its time (CK9); `refused`, a key link whose key the vendor
 * refused (CK15, CK21); `unchecked`, a key link whose check ended without judging the key (CK21);
 * `used`, an app's key link pressed with no code from it, whether its key is still being checked
 * or was not taken (CK22); `lapsed`, ended without connecting anything.
 */
export type ConnectStage =
  | "code"
  | "link"
  | "signing"
  | "refused"
  | "unchecked"
  | "used"
  | "lapsed";

/**
 * The chats whose links open in a browser of their own by default (decision OIB4): Telegram's, on
 * Android and iOS. A link sent there says what to do if it opens inside the chat.
 */
const linksOpenInsideChat: ReadonlySet<ChannelId> = new Set(["telegram"]);

/** Whether a link sent on this channel may open in the chat's own browser (OIB4). */
export function opensInsideChat(channel: ChannelId | undefined) {
  return channel !== undefined && linksOpenInsideChat.has(channel);
}

/**
 * The link message's last line (CK1): sign in (or add the key), then finish on the page that
 * follows. `button` is whether that page will show the button that sends the code from their chat,
 * by the same code the page uses (`codeButtonFor`, CK12); a browser already signed in to their web
 * account finishes with no code, so the line says "if it shows a code". `insideChat`, the provider's
 * or app's name, adds the short tip for a sign-in link sent where links open inside the chat
 * (OIB4); a key is typed on our own page, which works there, so a key link never has it.
 */
export function lastStepLine(
  words: ConnectCopy,
  input: {
    readonly button: boolean;
    readonly byKey: boolean;
    readonly insideChat?: string | undefined;
  }
) {
  const line = (input.button ? words.lastStep.button : words.lastStep.typed)
    .replaceAll(
      "{{step}}",
      input.byKey ? words.lastStep.key : words.lastStep.signIn
    )
    .replaceAll("{{send}}", words.confirmSend);
  return input.insideChat === undefined || input.byKey
    ? line
    : `${line} ${words.lastStep.insideChat.replaceAll("{{provider}}", input.insideChat)}`;
}

/**
 * The one message a fresh link goes in, said with no model when they say a link of theirs isn't
 * working or ask for it again (decision OIB3): the link and how long it works, then, for a sign-in
 * link, the one-line tip to open it in Chrome or Safari where they are signed in (with what to tap
 * where links open inside the chat, OIB4), then the link's last line, and who runs an app's page.
 */
export function freshLinkMessage(
  words: ConnectCopy,
  input: {
    /** The provider's or app's name as a person reads it. */
    readonly name: string;
    readonly url: string;
    readonly minutes: number;
    readonly button: boolean;
    readonly byKey: boolean;
    readonly insideChat: boolean;
    /** An app's line naming who runs the page it opens (CMB4). */
    readonly service?: string | undefined;
  }
) {
  const tip = input.insideChat
    ? words.freshTip.insideChat
    : words.freshTip.plain;
  return [
    words.fresh
      .replaceAll("{{provider}}", input.name)
      .replaceAll("{{url}}", input.url)
      .replaceAll("{{minutes}}", String(input.minutes)),
    ...(input.byKey ? [] : [tip.replaceAll("{{provider}}", input.name)]),
    lastStepLine(words, { button: input.button, byKey: input.byKey }),
    ...(input.service === undefined ? [] : [input.service]),
  ].join("\n");
}

/**
 * Whether what they sent is about finishing their link, from the typed question's answer (CK2,
 * CK20), or says the link isn't working or asks for it again (`trouble`, OIB3), which is read
 * first, so "I signed in but it says it couldn't" is trouble. A picture is read by its own question
 * alone, so a bank's code with "done" beside it is not taken as our page; words by theirs.
 * Unasked or unanswered is never a yes, so the turn goes to the model as it did before (fails
 * closed).
 */
export function connectAskOf(
  answers: readonly DecideAnswer[] | undefined,
  sent: { readonly picture: boolean }
): "finished" | "trouble" | undefined {
  if (answers === undefined) return undefined;
  if (
    !sent.picture &&
    yesFrom(
      answers,
      connectStep.linkTrouble,
      connectStepThresholds.linkTroubleFrom
    )
  ) {
    return "trouble";
  }
  const finished = sent.picture
    ? yesFrom(
        answers,
        connectStep.connectPage,
        connectStepThresholds.connectPageFrom
      )
    : yesFrom(
        answers,
        connectStep.saysFinished,
        connectStepThresholds.saysFinishedFrom
      );
  return finished ? "finished" : undefined;
}

/**
 * An account as the chat may name it (CK7): an address's first letter and its domain, or a name's
 * first letter. Enough to tell it is theirs, too little to tell anyone else whose it is.
 */
export function maskedAccountOf(shown: string) {
  const trimmed = shown.trim();
  const at = trimmed.lastIndexOf("@");
  if (at > 0 && at < trimmed.length - 1) {
    return `${trimmed.slice(0, 1)}•••${trimmed.slice(at)}`;
  }
  return trimmed === "" ? undefined : `${trimmed.slice(0, 1)}•••`;
}

/**
 * The one step left, in fixed words (CK2, CK7, CK9, CK10). A code shown: the page's button where
 * that page has one, and otherwise to finish on that page; never "type it" or "send it" (CK7), then
 * whose account the page signed in as, masked, and if it is not theirs, to tap nothing, since the
 * code runs out by itself within `minutes` (CK20): nothing to say, and nothing ended by a word. A
 * link not pressed: open it, sign in (or add the key, CK18) and finish there. A sign-in in progress
 * on their link: finish it on that page, or a fresh link, said of the link and not of who opened
 * it, since a forwarded link may be pressed by anyone (CK16). A key the vendor refused: a fresh
 * link (CK15); one it could not judge: that it could not be checked, and to try again (CK21). An
 * app's key link pressed with no code from it: that it was used, and a fresh one if its page
 * showed no code (CK22). One that ended: a fresh link. A picture's code is never taken (CK3), and
 * the reply says why.
 */
export function stepLeftLine(
  words: ConnectCopy,
  input: {
    readonly stage: ConnectStage;
    /** The page shows the button that sends the code from their chat (`codeButtonFor`). */
    readonly button: boolean;
    /** The provider's or app's name as a person reads it. */
    readonly name: string;
    readonly picture: boolean;
    /** The account the held sign-in was, as the page names it, where it is known. */
    readonly account?: string | undefined;
    /** Its link takes a key on our page, not a sign-in at the vendor (CK18). */
    readonly byKey?: boolean | undefined;
    /** How long a code waits before it runs out by itself (`confirmMinutes`, CK20). */
    readonly minutes: number;
  }
) {
  const left = words.stepLeft;
  const fill = (line: string) =>
    line
      .replaceAll("{{send}}", words.confirmSend)
      .replaceAll("{{provider}}", input.name);
  const byKey = input.byKey === true;
  if (input.stage !== "code") {
    const link = byKey
      ? input.button
        ? left.link.keyButton
        : left.link.keyPage
      : input.button
        ? left.link.button
        : left.link.page;
    const after = {
      signing: byKey ? left.signingKey : left.signing,
      refused: left.keyFailed,
      unchecked: left.keyUnchecked,
      used: left.keyUsed,
      lapsed: left.lapsed,
    };
    return fill(input.stage === "link" ? link : after[input.stage]);
  }
  const masked =
    input.account === undefined ? undefined : maskedAccountOf(input.account);
  return [
    fill(input.button ? left.code.button : left.code.page),
    ...(input.picture ? [left.picture] : []),
    fill(
      masked === undefined
        ? left.notYours
        : left.account.replaceAll("{{account}}", masked)
    ).replaceAll("{{minutes}}", String(input.minutes)),
  ].join(" ");
}
