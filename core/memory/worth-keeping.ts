/**
 * Two things a route with its tools off gets wrong, read with no model. A reply that says it kept
 * something, on a turn that has nothing to keep it with, is a promise nobody will honour: "got it,
 * i'll keep peanuts in mind" went out on the real stack with nothing saved. And a message that
 * plainly states something to keep is sent to a route that can, ahead of a model having to think
 * of asking. These are patterns and not a reading, in English and a little Hindi, so a claim or a
 * statement worded another way is left to a model's judgement, which is what happens anyway.
 */
import { allergyOrIntolerance } from "../safety/health";

/** A reply claiming to have noted, saved or remembered something, or that it will. */
const keptClaims: readonly RegExp[] = [
  /\b(?:noted|saved)\b/iu,
  /\bi(?:'|’)?(?:ll| will|ve| have)\s+(?:\w+\s+)?(?:remember|keep|note|save|make a note|bear|hold on to|got that down)\b/iu,
  /\b(?:keep|keeping|bear|bearing)\s+(?:\w+\s+){0,5}in mind\b/iu,
  /\b(?:made|making|make) a note\b/iu,
  /\bwon(?:'|’)?t forget\b/iu,
  /\bgot (?:that|it) (?:down|saved|noted)\b/iu,
  /\b(?:yaad|note|save)\s+(?:rakh|kar)\w*\b/iu,
  /याद\s*रख|नोट\s*कर|सेव\s*कर/u,
];

export function claimsToHaveKept(reply: string) {
  return keptClaims.some((pattern) => pattern.test(reply));
}

const closeToThem =
  "sister|brother|mom|mum|mother|dad|father|wife|husband|partner|son|daughter|kid|kids|child|children|boss|manager|accountant|lawyer|doctor|dentist|landlord|friend|dog|cat|name|address|birthday|anniversary|assistant|team|company|business|office";

const statements: readonly RegExp[] = [
  // Asking in so many words.
  /\b(?:remember|forget|keep in mind|note that|make a note)\b/iu,
  /\b(?:yaad rakh|bhool ja|bhul ja|note kar)\w*\b/iu,
  /याद\s*रख|भूल\s*जा/u,
  // A standing rule.
  /\b(?:any|every|all)\s+[^.!?\n]{2,60}?\s+(?:goes?|should|must|needs?|has to|have to)\b/iu,
  /\b(?:from now on|going forward|by default|whenever|every time|each time)\b/iu,
  /\b(?:always|never)\s+(?:send|ask|book|use|pay|cc|copy|call|email|text|message|remind|put|pick|choose|get|order)\b/iu,
  // What matters about them or the people around them.
  allergyOrIntolerance,
  /\b(?:i|we)(?:'|’)?(?:m| am|re| are)\s+(?:a\s+)?(?:vegetarian|vegan|pescatarian|gluten|lactose|diabetic|based in|moving to|from)\b/iu,
  /\b(?:i|we)\s+(?:don(?:'|’)?t|do not|can(?:'|’)?t|cannot)\s+(?:eat|drink|fly|drive)\b/iu,
  /\b(?:i|we)\s+(?:prefer|live in|work at|work for)\b/iu,
  new RegExp(
    `\\bmy\\s+(?:\\w+\\s+)?(?:${closeToThem})(?:'s)?\\b[^.!?\\n]{0,40}\\b(?:is|are|was|eats?|lives?|works?|hates?|likes?|loves?|prefers?|named|called)\\b`,
    "iu"
  ),
  // Something that has changed.
  /\b(?:no longer|not anymore|any ?more)\b/iu,
  /\b\w+s\s+[^.!?\n]{1,30}\bnow\s*[.!]?\s*$/iu,
  /\bactually\b[^.!?\n]{0,40}\b(?:is|are|it(?:'|’)s|not)\b/iu,
];

/** A whole message that only asks something is a question, whatever words are in it. */
function onlyAsks(words: string) {
  return /\?\s*$/u.test(words) && !/[.!\n]\s*\S/u.test(words);
}

export function statesSomethingToKeep(words: string) {
  const said = words.trim();
  if (said === "" || onlyAsks(said)) return false;
  return statements.some((pattern) => pattern.test(said));
}
