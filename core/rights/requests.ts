/**
 * The rights someone can use by simply asking, read with no model. A whole message from a short
 * list, because a model has no say in these: what it says about what it did is not what the
 * record says, and it can claim to have deleted something. Anything worded another way reaches
 * a model, which has a tool for each of them. English only (decision T2's limit), and a
 * forwarded message or a voice note never counts, because neither is the person asking.
 */
import { normalizedRequest } from "../turn/onboarding";

export type RightsRequestKind =
  | "know"
  /** Someone asking what is remembered gets that in a line, and is told how to ask for all of it. */
  | "remember"
  | "did"
  | "export"
  | "erase";

const requests: readonly {
  readonly kind: RightsRequestKind;
  readonly words: RegExp;
}[] = [
  {
    kind: "remember",
    words:
      /^what (?:do|else do) you (?:know|remember) (?:about|on) me$|^what(?:'s| is) in your memory about me$|^show me (?:my memory|what you (?:know|remember) about me)$/u,
  },
  {
    kind: "know",
    words:
      /^what (?:do|else do) you (?:have|hold|keep) (?:about|on) me$|^what(?:'s| is) (?:saved|stored|kept) about me$|^show me what you have about me$|^(?:show me )?(?:my )?(?:full|whole) record$|^(?:show me )?everything you (?:know|have|hold|keep|remember) (?:about|on) me$/u,
  },
  {
    kind: "did",
    words:
      /^what (?:did|have) you (?:do|done)(?: for me| today| lately| so far)?$|^what have you been doing$|^show me what you did$/u,
  },
  {
    kind: "export",
    words:
      /^(?:export|download)(?: all)? my data$|^(?:send|give) me (?:a copy of )?my data$|^(?:can i have|i want) (?:a copy of )?my data$/u,
  },
  {
    kind: "erase",
    words:
      /^(?:delete|erase|wipe)(?: all)? (?:everything|my data|my account|all my data|everything you (?:know|have|hold) about me)$|^forget (?:everything about me|me)$/u,
  },
];

export function rightsRequestIn(text: string): RightsRequestKind | undefined {
  const request = normalizedRequest(text);
  return requests.find(({ words }) => words.test(request))?.kind;
}

/**
 * Asking for the receipt of a deletion they made. It only answers someone who has one: anyone
 * else asking for "my receipt" means a shop's, and goes on to a model as usual.
 */
export function asksForReceipt(text: string) {
  return /^(?:(?:please )?(?:send|show|give|resend)(?: me)? |can i (?:have|get|see) |i want |where(?:'s| is) )?(?:my |the |a copy of my )?(?:signed |deletion |erasure )*receipt(?: again| please)?$/u.test(
    normalizedRequest(text)
  );
}

/**
 * A deletion's receipt asked for by the id its chat line named ("send receipt <id>", quotes and
 * case as they like; C3A4). A receipt names nobody and its id is the web page's bearer already, so
 * this answers from any chat, for as long as the receipt is kept. The id, in lower case.
 */
export function receiptIdAskedFor(text: string) {
  return /^(?:please )?(?:send|show|give|resend)(?: me)? (?:the |my )?(?:signed |deletion |erasure )*receipt ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?: please)?$/u.exec(
    normalizedRequest(text)
  )?.[1];
}

/** A typed yes to a deletion has to say so. A plain "yes" could answer anything. */
export function confirmsErasure(text: string) {
  return /^(?:yes )?delete(?: it)?$/u.test(normalizedRequest(text));
}

/**
 * A whole message that says plainly to keep it, which a model has no way to read: the question
 * went by the door, and nothing said there is in the transcript.
 */
export function keepsEverything(text: string) {
  return /^(?:(?:actually|ok|okay|oh|wait|sorry|no|nah|never ?mind|nvm) )*(?:no|nope|nah|never ?mind|nvm|keep it(?: all)?|keep everything|keep my data|cancel(?: that| it)?|forget it|don'?t(?: delete(?: it| anything| everything)?)?|do not(?: delete(?: it| anything| everything)?)?)$/u.test(
    normalizedRequest(text)
  );
}

/**
 * Keeping less, asked for in a whole message (decisions RR13 and RR14): incognito on and off, and
 * the sound of their voice notes not kept, kept again, or deleted. Each is read at the door with no
 * model, as the rights above are, and only from them in their own words: a voice note or a
 * forward never counts. Each list adds a hold or ends one they started; a phrase it misses goes to
 * a model as usual, which keeps everything as before, and nothing here can turn a hold off that
 * they did not ask to end.
 */
export type PrivacyRequestKind =
  | "incognito_on"
  | "incognito_off"
  | "voice_drop"
  | "voice_keep"
  | "voice_delete";

const voiceNotes = String.raw`(?:(?:my|the|all my|all the|any of my) )?(?:voice notes?|voice messages?|voice memos?|voice recordings?|recordings?|audio(?: messages?| notes?)?)`;

const privacyRequests: readonly {
  readonly kind: PrivacyRequestKind;
  readonly words: RegExp;
}[] = [
  {
    kind: "incognito_off",
    words:
      /^(?:(?:end|stop|exit|leave|quit|close|turn off|switch off|come out of|get out of)(?: the)? incognito(?: mode| chat)?|incognito(?: mode)? off|no more incognito)$/u,
  },
  {
    kind: "incognito_on",
    words:
      /^(?:(?:go|going|turn on|switch on|start|enter|switch to|use|be|let'?s go|let'?s be)(?: in| into)? )?incognito(?: mode| chat)?(?: on)?$/u,
  },
  {
    kind: "voice_drop",
    words: new RegExp(
      String.raw`^(?:(?:don'?t|do not|stop|never|no longer) (?:keep|keeping|store|storing|save|saving|hold|holding) ${voiceNotes}(?: any ?more)?|${voiceNotes} (?:not kept|off))$`,
      "u"
    ),
  },
  {
    kind: "voice_delete",
    words: new RegExp(
      String.raw`^(?:delete|erase|remove|wipe|forget|get rid of) ${voiceNotes}$`,
      "u"
    ),
  },
  {
    kind: "voice_keep",
    words: new RegExp(
      String.raw`^(?:you can )?(?:keep|store|save) ${voiceNotes} again$`,
      "u"
    ),
  },
];

export function privacyRequestIn(text: string): PrivacyRequestKind | undefined {
  const request = normalizedRequest(text);
  return privacyRequests.find(({ words }) => words.test(request))?.kind;
}

export const eraseYesOption = "rights.erase.yes";
export const eraseNoOption = "rights.erase.no";

/** Past this, an unanswered "delete everything" is not a yes anybody meant. */
export const eraseAskWindowMs = 60 * 60 * 1000;

/**
 * Pausing the account from a second route (F51, AS-01), a whole message read at the
 * door with no model. "Pause my account" stops every send and every job on every channel of
 * theirs, and only "resume my account" from the chat that paused it lifts it. A bare "pause" is
 * left alone, since it may mean a job ("pause #3" is the errand's own words).
 */
export type PauseRequestKind = "pause" | "resume";

const pauseWords =
  /^(?:please )?(?:pause|freeze|lock) (?:my account|everything|it all|all activity|all of it|the agent|you|my agent)(?: now)?(?: please)?$/u;
const resumeWords =
  /^(?:please )?(?:resume|unpause|un-pause|unfreeze|unlock) (?:my account|everything|it all|all activity|all of it|the agent|my agent)(?: now)?(?: please)?$/u;

export function pauseRequestIn(text: string): PauseRequestKind | undefined {
  const request = normalizedRequest(text);
  if (pauseWords.test(request)) return "pause";
  if (resumeWords.test(request)) return "resume";
  return undefined;
}
