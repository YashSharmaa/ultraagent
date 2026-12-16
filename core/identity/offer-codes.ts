/**
 * The codes of the one offer of iMessage on Telegram (decisions IMO1 to IMO12), alone, so the
 * telemetry's closed lists read them with nothing else. Pure, with no imports.
 */

/**
 * Why no offer rides this reply, as code alone counts it (never what anyone said):
 * - `not_telegram`: only a Telegram chat is offered iMessage;
 * - `group`, `incognito`: never in a room, and never in a chat that keeps nothing;
 * - `crisis`: a crisis pause is on;
 * - `danger_unread`: no reading of their message found no danger;
 * - `not_light`: the EQ read's one answer is no (`offerMayRide`, EQ18), from the turn's own read or
 *   with the hold read fresh as the reply goes (PSV7): no positive proof that this is not a serious
 *   moment, or a light one that is theirs (a goodbye, a repair, their own good news, IMO3). One
 *   code for all of them, since the offer is never told which, and a code that said which would
 *   put the reply's shape on a telemetry point (SXR20);
 * - `persona_off`: the market runs without a persona until their age is established;
 * - `spoken`: the turn's answer goes as a voice note too, which would say the line a second time
 *   with no buttons under it, and stand between the line and a typed yes;
 * - `minor`;
 * - `age_first`: their age question is still to be asked, and asking it comes first (XJ8);
 * - `told`: offered it once already, or told the way there when they asked (IMO4);
 * - `no_device`: nothing says they have an iPhone, as no sign-up from one is on record;
 * - `channel_off`: iMessage is off for their market, its provider is switched off there, or its
 *   line cannot be texted here;
 * - `linked`: iMessage is on their account already;
 * - `reply_asks`: the reply asks them something already;
 * - `reply_carries`: another offer of the turn, or a line held to ride with it, is in the message;
 * - `turn_said`: a line of this turn went before the reply (a scam check's, a tool's own), so the
 *   reply is not the turn's one message and the turn may be a safety one;
 * - `too_long`: the reply and the line do not fit in one message.
 */
const linkOfferRefusals = [
  "not_telegram",
  "group",
  "incognito",
  "crisis",
  "danger_unread",
  "not_light",
  "persona_off",
  "spoken",
  "minor",
  "age_first",
  "told",
  "no_device",
  "channel_off",
  "linked",
  "reply_asks",
  "reply_carries",
  "turn_said",
  "too_long",
] as const;
export type LinkOfferRefusal = (typeof linkOfferRefusals)[number];

/**
 * What one reply's offer came to, for the operators by its market alone: a refusal, `offered`,
 * `released` where the reply that carried it never went (IMO7), or `failed` where a read failed.
 */
export const linkOfferOutcomes = [
  ...linkOfferRefusals,
  "offered",
  "released",
  "failed",
] as const;
export type LinkOfferOutcome = (typeof linkOfferOutcomes)[number];
