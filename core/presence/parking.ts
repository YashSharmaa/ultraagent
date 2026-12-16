/**
 * "I parked here" and "where did I park?" (LC-04; decisions LOC3 and LOC4), and the day of history
 * a person can turn on (LOC2). Read at the door in fixed words with no model: the pin is the location
 * they sent with or just before the words, kept for 24 hours, and the answer is that pin, when it
 * was dropped, how far it is in a straight line from where they are now if they are sharing, and a
 * walking link their own channel makes. Pure.
 */
import { z } from "zod";

/** Whole messages only, so "I parked outside, can you find a cafe" goes to a model as it is. */
const parkedWords =
  /^(?:(?:i(?:'ve| have)?|just|we(?:'ve| have)?)\s+)*(?:parked|park(?:ed)? (?:here|the car here))(?:\s+(?:here|the car|my car|right here|over here|at this spot))*\s*[.!]*$|^(?:remember|save|note|keep)\s+(?:where i(?:'ve)? parked|my parking(?: spot)?|this parking(?: spot)?|where my car is|my car(?:'s)? (?:spot|location))\s*[.!]*$|^(?:this is where i(?:'ve)? parked|my car is here|car(?:'s)? (?:is )?here|parking spot|parked here)\s*[.!]*$/iu;

const whereParkedWords =
  /^(?:(?:so|ok|okay|hey|wait),?\s+)?(?:where(?:'d| did) i (?:park|leave (?:the|my) car)(?: (?:today|again|earlier))?|where(?:'s| is) my car(?: parked)?|where is (?:the|my) car(?: parked)?|where did we park|where am i parked|find my car|where did i parked)\s*[?.!]*$/iu;

const historyOnWords =
  /^(?:(?:please|pls)\s+)?(?:(?:turn|switch)\s+on\s+(?:my\s+)?location history|location history on|keep (?:my )?location history|keep (?:a day of )?(?:where i(?:'ve)? been|my locations?)(?: for (?:a|the) day| for 24 hours)?|remember where i(?:'ve)? been(?: today)?)\s*[.!]*$/iu;

const historyOffWords =
  /^(?:(?:please|pls)\s+)?(?:(?:turn|switch)\s+off\s+(?:my\s+)?location history|location history off|stop (?:keeping|saving) (?:my )?(?:location(?: history)?|where i(?:'ve)? been))\s*[.!]*$/iu;

const forgetWords =
  /^(?:(?:please|pls)\s+)?(?:forget|delete|erase|remove) (?:my |every |all (?:of )?my )?(?:location(?:s| history)?|where i(?:'ve)? (?:parked|been)|my parking(?: spot)?)\s*[.!]*$/iu;

export type ParkingWords =
  | "parked"
  | "where"
  | "history_on"
  | "history_off"
  | "forget";

export function parkingWordsIn(text: string): ParkingWords | undefined {
  const words = text.trim();
  if (words === "" || words.length > 80) return undefined;
  if (whereParkedWords.test(words)) return "where";
  if (forgetWords.test(words)) return "forget";
  if (historyOffWords.test(words)) return "history_off";
  if (historyOnWords.test(words)) return "history_on";
  if (parkedWords.test(words)) return "parked";
  return undefined;
}

const copyText = z.string().min(1);

export const presenceCopySchema = z.strictObject({
  parkedSaved: copyText.default(
    'Got it, that\'s where you parked. Ask "where did I park?" any time in the next 24 hours.'
  ),
  parkedAskPin: copyText.default(
    "Send me your location and I'll keep it as where you parked, for 24 hours."
  ),
  parkedAskPinInWords: copyText.default(
    "Send me your location from the chat's attach menu and I'll keep it as where you parked, for 24 hours."
  ),
  parkedHere: copyText.default("You parked here {{time}}{{about}}."),
  /** After `parkedHere`, from where they are sharing now: a straight line, so always "about". */
  parkedAbout: copyText.default(", {{distance}} from you now"),
  parkedWalk: copyText.default("Walk there: {{link}}"),
  parkedPoint: copyText.default("It's at {{point}}."),
  parkedNone: copyText.default(
    'I don\'t have where you parked. Next time, send your location and say "parked here".'
  ),
  parkedFromHistory: copyText.default(
    "I don't have a parking pin, but the last place you shared was {{time}}."
  ),
  historyOn: copyText.default(
    'Okay. While you share your location live, I\'ll keep a point every few minutes, and each one goes after 24 hours. Say "location history off" to stop.'
  ),
  historyOff: copyText.default(
    "Okay, location history is off, and I've deleted the points I kept."
  ),
  forgotten: copyText.default(
    "Done. I've deleted every location I had for you: where you are, where you parked and any history."
  ),
});

export type PresenceCopy = z.infer<typeof presenceCopySchema>;
