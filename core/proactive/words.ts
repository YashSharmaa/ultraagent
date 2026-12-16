/**
 * What a person says about being messaged first, and what we may say when we do. Pure, so it
 * can run before any model. Opt-outs here stop what we start and leave a person able to ask for
 * things: a whole-thread stop is `isStopRequest`, which also stops this. English and whole
 * messages only, the same limit as decision T2, so a longer sentence that means this reaches a
 * model, which can pause a schedule with its tools but is not what holds it.
 */
import { readsAsHealthFact } from "../safety/health";

const leadingFiller =
  /^(?:(?:please|pls|plz|ok|okay|hey|hi|just|can you|could you|would you|can u|i said|i want you to|you can)\s+)+/u;
const trailingFiller =
  /(?:\s+(?:please|pls|plz|now|right now|thanks|thank you|ok|okay|anymore|any more|for now))+$/u;

function plain(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[‘’`]/gu, "'")
    .replaceAll(/[^\p{L}\p{N}' -]+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .replace(leadingFiller, "")
    .replace(trailingFiller, "");
}

/**
 * A check-in, however it is spelled: "check-in", "checkin", "check in", and their plurals. The
 * spaced spelling is new in the EQ round, so a typo of a phrase that stops everything stops
 * everything too, and never only the check-ins.
 */
const checkIns = String.raw`check[- ]?ins?`;

const stopFirst: readonly RegExp[] = [
  new RegExp(
    String.raw`^(?:stop|no more|cancel|turn off|pause|disable|mute)(?: all)?(?: my| the| your| these| those)? (?:reminders?|scheduled messages?|notifications?|proactive messages?|alerts?|${checkIns})$`,
    "u"
  ),
  /^(?:stop|quit) (?:reminding|notifying|pinging|nudging)(?: me)?$/u,
  /^(?:do not|don't|dont|never) (?:remind|notify|ping|nudge) me$/u,
  /^(?:do not|don't|dont|never|stop) (?:text|texting|message|messaging|contact|contacting|write to|writing to) me (?:first|on your own|unless i (?:ask|text you|message you|say so))$/u,
  /^only (?:text|message|reply to|answer) me when i (?:ask|text you|message you|text first|write first)$/u,
  /^no more (?:texts|messages) (?:unless i ask|from you first)$/u,
];

const startFirst: readonly RegExp[] = [
  /^(?:resume|restart|turn on|enable|unpause|start)(?: all)?(?: my| the)? (?:reminders?|scheduled messages?|notifications?|alerts?)$/u,
  /^(?:turn|put) (?:my |the )?(?:reminders?|notifications?|alerts?) back on$/u,
  /^(?:it's ok to |okay to )?(?:text|message) me first again$/u,
];

/** They do not want to be messaged first, whatever else they still ask for. */
export function isProactiveStop(text: string) {
  const said = plain(text);
  return stopFirst.some((pattern) => pattern.test(said));
}

export function isProactiveResume(text: string) {
  const said = plain(text);
  return startFirst.some((pattern) => pattern.test(said));
}

/**
 * The narrow stop (decision EQ7; the EQ round's plan, section 3.6): no more "hope it went well"
 * after something, and nothing else stops. Only phrases that stopped nothing before this round, so
 * no phrase that stops everything ever stops less: "stop check-ins" and "no more check-ins" are
 * still `isProactiveStop`'s, and a test holds that the two lists never meet. Whole messages, in
 * English and Hinglish, like every stop (decision T2). Anything worded another way reaches a model,
 * whose typed question stops everything, so an unclear stop stops more, not less.
 */
const stopCheckins: readonly RegExp[] = [
  new RegExp(String.raw`^no ${checkIns}$`, "u"),
  /^no more checking in(?: on me)?$/u,
  /^(?:stop|quit) checking in(?: on me)?$/u,
  /^(?:do not|don't|dont|never) check in(?: on me)?$/u,
  /^no need to check in(?: on me)?$/u,
  // Hinglish: "check-in mat karo", "check in band karo", "check-in nahi chahiye".
  new RegExp(
    String.raw`^(?:mujhe |mujhse |mere pe |mujhpe )?${checkIns} (?:mat (?:karo|kijiye|karna|kiya karo|bhejo)|band (?:karo|kar do|kijiye)|nahi chahiye|nahin chahiye)$`,
    "u"
  ),
];

/**
 * Check-ins back, in their own words, which name them, so a yes to them (EQ7). "check in again"
 * also reads as an airline's check-in, so the caller takes these only from someone whose check-ins
 * were stopped: from anyone else, they go on to a turn like any other message.
 */
const startCheckins: readonly RegExp[] = [
  /^(?:you can )?check in(?: on me)? again$/u,
  /^(?:start|go back to) checking in(?: on me)?(?: again)?$/u,
  new RegExp(
    String.raw`^(?:resume|restart|turn on|enable|unpause|start)(?: the| my)? ${checkIns}(?: again)?$`,
    "u"
  ),
  new RegExp(String.raw`^turn(?: the| my)? ${checkIns} back on$`, "u"),
  new RegExp(String.raw`^${checkIns} (?:back )?on(?: again)?$`, "u"),
  // Hinglish: "check in phir se karo", "check-in wapas chalu karo".
  new RegExp(
    String.raw`^${checkIns} (?:phir se|fir se|wapas|vapas)(?: chalu| shuru)? (?:karo|kar do|kijiye)$`,
    "u"
  ),
];

/** No more check-ins after things, and everything else they get still comes (EQ7). */
export function isCheckinsStop(text: string) {
  const said = plain(text);
  return stopCheckins.some((pattern) => pattern.test(said));
}

/** Check-ins back, in words that name them (EQ7). See `startCheckins` for who it is taken from. */
export function isCheckinsResume(text: string) {
  const said = plain(text);
  return startCheckins.some((pattern) => pattern.test(said));
}

/**
 * Whether their words name check-ins after things, so a yes in them is a yes to those (EQ7): a
 * check-in by any spelling, checking in, a follow-up, or "hope it went well". Positive proof only:
 * words that do not name them are no yes to them, whatever else they agree to.
 */
export function namesCheckins(text: string) {
  return new RegExp(
    String.raw`\b(?:${checkIns}|checking in|follow[- ]?ups?|following up|hope it went well)\b`,
    "u"
  ).test(plain(text));
}

/**
 * A stop of everything that names check-ins ("stop check-ins", "pause the check-ins"). It still
 * stops everything, and its reply offers the narrower choice (founder review 6.2).
 */
export function stopNamesCheckins(text: string) {
  const said = plain(text);
  return (
    isProactiveStop(text) &&
    new RegExp(String.raw`\b${checkIns}$`, "u").test(said)
  );
}

/**
 * Selling, in what we would send first. A deal alert or a take-rate recommendation can count
 * as telemarketing from a helpful agent, and what they asked to be told in their own words is
 * not that, so this reads only what the agent wrote and what it thought of itself.
 */
const sellingAlways: readonly RegExp[] = [
  /\b(?:upgrade to|upgrade your|our (?:plan|premium|pro)|premium plan|pro plan|subscribe to|sponsored|paid partner(?:ship)?|affiliate|referral (?:code|link)|promo(?:tional)? code|coupon code|use code)\b/iu,
  /\b(?:limited[- ]time|act now|don't miss out|buy now|shop now|sign up now|exclusive (?:offer|deal))\b/iu,
];

const sellingUnasked: readonly RegExp[] = [
  /\b(?:deals?|discounts?|\d{1,3}% off|on sale|sale ends|special offer|price drop|cheaper|save \$?\d+|best price|recommend (?:you )?(?:buy|try|book))\b/iu,
];

export function readsAsPromotion(
  text: string,
  kind: "reminder" | "report" | "help"
) {
  if (sellingAlways.some((pattern) => pattern.test(text))) return true;
  return (
    kind === "help" && sellingUnasked.some((pattern) => pattern.test(text))
  );
}

/**
 * What goes out first is read on a lock screen by whoever is nearby, so a fact about someone's
 * health stays out of it, whoever put it there. They can ask what it was, and the thread says.
 */
export function proactiveText(input: {
  readonly text: string;
  /** Says it is time for what they asked, and nothing about what that was. */
  readonly withoutHealth: string;
}) {
  return readsAsHealthFact(input.text)
    ? { text: input.withoutHealth, healthRemoved: true }
    : { text: input.text, healthRemoved: false };
}
