/**
 * Circle words read at the door with no model (decisions CR2, CR3 and CR6): an invite's code, as a
 * message or a Telegram start link; "my circle"; and simple mode on or off, in English, Hindi or
 * Hinglish, each only as the whole message. Anything else goes on to the turn. Pure.
 */
import { inviteCodeAlphabet, inviteCodeLength } from "../beta/invite";

/** The word a circle code goes with, so eight digits alone are never read as one. */
const codeWord = "CIRCLE";

/** `CIRCLE 1234 5678`, `circle: 12345678`, or a start link's `/start CIRCLE-12345678`. */
const codeAlone = new RegExp(
  String.raw`^\s*(?:\/start(?:@\w+)?\s+)?${codeWord}\s*[:#_-]?\s*(\d{4})[\s_-]?(\d{4})\s*[.!]?\s*$`,
  "iu"
);

export function circleCodeIn(text: string | undefined) {
  if (text === undefined) return undefined;
  const found = codeAlone.exec(text);
  return found ? `${found[1] ?? ""}${found[2] ?? ""}` : undefined;
}

/** As it is shown and sent: the word, then two groups of four. */
export function shownCircleCode(code: string) {
  return `${codeWord} ${code.slice(0, 4)} ${code.slice(4)}`;
}

/** A Telegram start link's payload: letters, digits, `_` and `-` only. */
export function circleStartPayload(code: string) {
  return `${codeWord}-${code}`;
}

const cleaned = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[.!?।]+$/u, "")
    .replaceAll(/\s+/gu, " ");

const myCircle: ReadonlySet<string> = new Set([
  "my circle",
  "show my circle",
  "who's in my circle",
  "who is in my circle",
  "/circle",
  "मेरा सर्कल",
  "mera circle",
]);

/** "my circle", as the whole message. */
export function asksForCircle(text: string) {
  return myCircle.has(cleaned(text));
}

const simpleOn: ReadonlyMap<string, "hi" | "hinglish" | "en"> = new Map([
  ["simple mode", "en"],
  ["simple mode on", "en"],
  ["parent mode", "en"],
  ["parent mode on", "en"],
  ["big buttons", "en"],
  ["सरल मोड", "hi"],
  ["सरल मोड चालू", "hi"],
  ["सरल मोड चालू करो", "hi"],
  ["बड़े बटन", "hi"],
  ["simple mode chalu karo", "hinglish"],
  ["saral mode", "hinglish"],
  ["saral mode chalu karo", "hinglish"],
  ["bade button", "hinglish"],
]);

const simpleOff: ReadonlySet<string> = new Set([
  "normal mode",
  "simple mode off",
  "parent mode off",
  "सामान्य मोड",
  "सरल मोड बंद",
  "सरल मोड बंद करो",
  "normal mode karo",
  "simple mode band karo",
  "saral mode band karo",
]);

/** Simple mode turned on or off in so many words, with the language they said it in. */
export function simpleModeIn(
  text: string
):
  | { readonly on: true; readonly language: "hi" | "hinglish" | "en" }
  | { readonly on: false }
  | undefined {
  const said = cleaned(text);
  const language = simpleOn.get(said);
  if (language !== undefined) return { on: true, language };
  return simpleOff.has(said) ? { on: false } : undefined;
}

const connections: ReadonlySet<string> = new Set([
  "who am i connected to",
  "who am i connected with",
  "who am i connected to here",
  "my connections",
  "my people",
  "show my connections",
]);

/**
 * A link to connect (the web's People page, WD5): `pc-` and twelve of the invite alphabet's
 * letters, as the whole message, a Telegram start link's payload, or that link itself pasted whole
 * into a chat app that has no start links, such as iMessage (WD16), and nothing else.
 */
const connectCodeAlone = new RegExp(
  String.raw`^\s*(?:\/start(?:@\w+)?\s+|(?:https:\/\/)?t\.me\/\w{1,64}\?start=)?(pc-[${inviteCodeAlphabet}]{${String(inviteCodeLength)}})\s*$`,
  "iu"
);

export function connectCodeIn(text: string | undefined) {
  if (text === undefined) return undefined;
  return connectCodeAlone.exec(text)?.[1]?.toLowerCase();
}

/**
 * "who am I connected to", as the whole message (people messaging, PX2). Apart from "my circle" so
 * the door can pass it on where the feature is off (review A15).
 */
export function asksForConnections(text: string) {
  return connections.has(cleaned(text));
}

/**
 * The name they want, from "my handle is yash", "my handle here is yash", "set my handle to yash" or
 * "change my handle to yash", as the whole message and nothing else (review A15). "my username is"
 * is never read: people say it about other sites, and this would make it public. Whether what
 * follows can be a name is `normalizeAtName`'s to say.
 */
export function atNameIn(text: string) {
  const found =
    /^(?:my handle(?: here)? is|(?:set|change) my handle to)\s+@?([^\s]{1,40})$/u.exec(
      cleaned(text)
    );
  return found?.[1];
}
