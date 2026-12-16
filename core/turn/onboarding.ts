/**
 * How someone gets in on a channel that gives us no number and asks for consent first,
 * and how anyone on any channel stops and comes back. Pure, so every step can be tested
 * with no provider and no database, and so nothing here can reach a model: all of this
 * runs before the gate has passed. See docs/architecture.md section 13.
 */
import { connectCodeIn } from "../circles/words";
import type { ChannelEvent, InboundMessage } from "../ports/channel";

export const consentOptionId = "consent.accept";
export const contactOptionId = "contact.share";

/**
 * The yes under the ask that names the number the sign-up page proved (SMS10): its id carries a
 * tag of that proof, so a yes admits on the proof its own ask named and on no other.
 */
const provedConsentPrefix = "consent.proved:";

/** The tag of a proof: the first 16 characters of its link's start hash, which is hex. */
export function proofTagOf(startHash: string) {
  return startHash.slice(0, 16);
}

export function provedConsentOptionId(tag: string) {
  return `${provedConsentPrefix}${tag}`;
}

/** The proof a tap's yes was asked under, or nothing for any other tap. */
export function provedConsentTagOf(event: OnboardingEvent) {
  return event.type === "choice.in" &&
    event.optionId.startsWith(provedConsentPrefix)
    ? event.optionId.slice(provedConsentPrefix.length)
    : undefined;
}

export type OnboardingStage =
  | "consent_asked"
  | "contact_asked"
  /** Told no. Nothing they say gets an answer until they do what was asked. */
  | "closed"
  /**
   * The market turned them away. What they agreed to is gone, and nothing they say gets an
   * answer. They can start over, for when somewhere opens.
   */
  | "declined"
  | "admitted"
  | "revoked";

export interface OnboardingState {
  readonly stage: OnboardingStage;
  readonly prompts: number;
  /** Epoch ms of the last prompt, when one went out. */
  readonly promptedAt: number | undefined;
  readonly consented: boolean;
}

export type OnboardingSignal =
  | "start"
  | "help"
  | "stop"
  | "consent"
  /**
   * A yes under the ask that named the number the sign-up page proved (SMS10). Where that proof no
   * longer waits, it is a yes like any other.
   */
  | "consent_proved"
  /** Their own number, which the channel vouches for. */
  | "evidence"
  /** A contact card that is not theirs, or that the channel will not vouch for. */
  | "wrong_contact"
  | "other";

export interface OnboardingMove {
  readonly stage: OnboardingStage;
  readonly prompts: number;
  readonly consent?: "give" | "revoke";
}

export interface OnboardingStep {
  /**
   * Telegram's one tap (decision FI4): the button that shares their number said Agree, so the
   * number that comes back is their consent too, recorded as they are admitted.
   */
  readonly consentWithNumber?: boolean | undefined;
  /**
   * The number is the one the sign-up page proved by its code by text (SMS1), carried by the link
   * this chat opened first, and not one the channel vouched for: taken from the link's proof, once,
   * on a yes under the ask that named it (SMS10).
   */
  readonly numberFromProof?: boolean | undefined;
  /** Their yes is the consent button this step answers, recorded as they are admitted (SMS1). */
  readonly consentByTap?: boolean | undefined;
  readonly action:
    /** Past the gate: this goes on to a turn. */
    | "pass"
    /** Nothing goes out. */
    | "silent"
    | "help"
    | "ask_consent"
    | "remind_consent"
    | "ask_contact"
    | "remind_contact"
    /** The disclosure, then the number and consent in one tap (decision FI4). */
    | "ask_agree_and_share"
    | "remind_agree_and_share"
    /** Their number is in hand, so the market gate decides. */
    | "admit"
    | "welcome_back"
    /** Asked twice and given nothing: told that the number is what's missing. */
    | "refuse"
    | "stop";
  /** Where this leaves them. Absent when nothing about them changes. */
  readonly move?: OnboardingMove;
}

/** One prompt and one re-prompt, then the decline. */
const maxPrompts = 2;

/**
 * Messages sent in a burst cross the prompt on the wire, so someone who says "hi" twice
 * has not refused anything yet. Only what arrives after they could have read it counts.
 */
const refusalGraceMs = 15_000;

const stay = { action: "silent" } as const satisfies OnboardingStep;

function consentGiven(hasIdentity: boolean): OnboardingStep {
  return hasIdentity
    ? {
        action: "welcome_back",
        move: { stage: "admitted", prompts: 0, consent: "give" },
      }
    : {
        action: "ask_contact",
        move: { stage: "contact_asked", prompts: 1, consent: "give" },
      };
}

const askConsent = {
  action: "ask_consent",
  move: { stage: "consent_asked", prompts: 1 },
} as const satisfies OnboardingStep;

const askContact = {
  action: "ask_contact",
  move: { stage: "contact_asked", prompts: 1 },
} as const satisfies OnboardingStep;

/**
 * The one-tap way in (design 3.2): the disclosure, then one question that asks for their number
 * under a button that says Agree. Nothing is agreed until the number comes back from that button.
 */
const askAgreeAndShare = {
  action: "ask_agree_and_share",
  move: { stage: "contact_asked", prompts: 1 },
} as const satisfies OnboardingStep;

const admitWithConsent = {
  action: "admit",
  consentWithNumber: true,
} as const satisfies OnboardingStep;

/**
 * A proved number and a yes just tapped under the ask that named it: in, with both (SMS1, SMS10).
 * The only way a proof admits anyone: a yes given before, or under any other ask, never does.
 */
const admitWithProof = {
  action: "admit",
  numberFromProof: true,
  consentByTap: true,
} as const satisfies OnboardingStep;

const stopped = {
  action: "stop",
  move: { stage: "revoked", prompts: 0, consent: "revoke" },
} as const satisfies OnboardingStep;

/** They were asked for something and did something else. */
function refusal(
  state: OnboardingState,
  signal: OnboardingSignal,
  now: number
): OnboardingStep {
  const justAsked =
    state.promptedAt !== undefined && now - state.promptedAt < refusalGraceMs;
  // Someone else's contact is an answer, so it cannot have crossed the prompt.
  if (justAsked && signal !== "wrong_contact") return stay;
  if (state.prompts >= maxPrompts) {
    return {
      action: "refuse",
      move: { stage: "closed", prompts: state.prompts },
    };
  }
  if (state.stage === "consent_asked") {
    return {
      action: "remind_consent",
      move: { stage: state.stage, prompts: state.prompts + 1 },
    };
  }
  return {
    action: state.consented ? "remind_contact" : "remind_agree_and_share",
    move: { stage: state.stage, prompts: state.prompts + 1 },
  };
}

function decideFirstContact(
  signal: OnboardingSignal,
  hasIdentity: boolean,
  merged: boolean,
  proved: boolean
): OnboardingStep {
  switch (signal) {
    // There is nothing to stop yet, and nobody has been told anything.
    case "stop":
      return stay;
    case "consent":
      return consentGiven(hasIdentity);
    default:
      // A number the page proved needs only their yes, never the share-number button (SMS1).
      if (proved) return askConsent;
      // Someone we already know has consented before, so only the agreement is asked again.
      return merged && !hasIdentity ? askAgreeAndShare : askConsent;
  }
}

function decideConsentAsked(
  state: OnboardingState,
  signal: OnboardingSignal,
  hasIdentity: boolean,
  now: number
): OnboardingStep {
  switch (signal) {
    case "consent":
      return consentGiven(hasIdentity);
    case "start":
      return askConsent;
    case "stop":
      return stopped;
    case "help":
      return { action: "help" };
    // A number that arrives before they said yes is not used, and it is not stored.
    default:
      return refusal(state, signal, now);
  }
}

function decideContactAsked(
  state: OnboardingState,
  signal: OnboardingSignal,
  now: number,
  proved: boolean
): OnboardingStep {
  switch (signal) {
    // Asked in one tap, the number is the agreement too. Asked after a yes, it is the number.
    case "evidence":
      return state.consented ? { action: "admit" } : admitWithConsent;
    case "consent":
      return stay;
    // A proved link opened after the ask: a yes given before named no number, so the ask that
    // names this one comes, and only its own yes admits on it (SMS10).
    case "start":
      if (proved) return askConsent;
      return state.consented ? askContact : askAgreeAndShare;
    case "stop":
      return stopped;
    case "help":
      return { action: "help" };
    default:
      return refusal(state, signal, now);
  }
}

function decideClosed(
  state: OnboardingState,
  signal: OnboardingSignal,
  hasIdentity: boolean,
  merged: boolean,
  proved: boolean
): OnboardingStep {
  switch (signal) {
    case "consent":
      return consentGiven(hasIdentity);
    // The one-tap button stays on their screen, and pressing it is the agreement it says.
    case "evidence":
      if (state.consented) return { action: "admit" };
      return merged ? admitWithConsent : askConsent;
    case "start":
      if (proved) return askConsent;
      if (state.consented) return askContact;
      return merged && !hasIdentity ? askAgreeAndShare : askConsent;
    case "stop":
      return { action: "silent", move: stopped.move };
    case "help":
      return { action: "help" };
    default:
      return stay;
  }
}

function decideDeclined(
  signal: OnboardingSignal,
  merged: boolean,
  proved: boolean
): OnboardingStep {
  switch (signal) {
    case "start":
      return merged && !proved ? askAgreeAndShare : askConsent;
    case "help":
      return { action: "help" };
    default:
      return stay;
  }
}

function decideRevoked(
  signal: OnboardingSignal,
  hasIdentity: boolean
): OnboardingStep {
  switch (signal) {
    case "consent":
      return consentGiven(hasIdentity);
    case "start":
      return askConsent;
    case "help":
      return { action: "help" };
    default:
      return stay;
  }
}

function decideAdmitted(signal: OnboardingSignal): OnboardingStep {
  switch (signal) {
    case "stop":
      return stopped;
    case "start":
      return { action: "welcome_back" };
    case "help":
      return { action: "help" };
    // Both answer something already answered, from a button still on their screen.
    case "consent":
    case "evidence":
      return stay;
    default:
      return { action: "pass" };
  }
}

export function decideOnboarding(input: {
  readonly state: OnboardingState | undefined;
  readonly signal: OnboardingSignal;
  readonly hasIdentity: boolean;
  /** Epoch ms. */
  readonly now: number;
  /** Consent and the number in one tap, `door.mergedConsent` (decision FI4). */
  readonly merged?: boolean | undefined;
  /**
   * This chat opened a sign-up link that carries a number the page proved by its code by text,
   * still waiting to be taken (SMS1): only a yes is asked, under words that name the number, and
   * the number comes from the proof.
   */
  readonly provedNumber?: boolean | undefined;
  /**
   * A `consent_proved` tap answers the ask that named the proof still waiting, not one that named
   * another (SMS10): only then does it admit on it.
   */
  readonly provedYes?: boolean | undefined;
}): OnboardingStep {
  const { state, hasIdentity, now } = input;
  const merged = input.merged === true;
  // A proof waits only for someone not yet known: anyone known is welcomed back as before.
  const proved = input.provedNumber === true && !hasIdentity;
  if (input.signal === "consent_proved" && proved) {
    // A yes under the ask that named this proof's number admits on it; a yes under an ask that
    // named another number asks again, naming this one (SMS10).
    return input.provedYes === true ? admitWithProof : askConsent;
  }
  // Anywhere else the proved ask's yes is a yes like any other, and admits on no number.
  const signal = input.signal === "consent_proved" ? "consent" : input.signal;
  // "Admitted" with nobody behind it means the person was erased. They start again.
  if (!state || (state.stage === "admitted" && !hasIdentity)) {
    return decideFirstContact(signal, hasIdentity, merged, proved);
  }
  switch (state.stage) {
    case "consent_asked":
      return decideConsentAsked(state, signal, hasIdentity, now);
    case "contact_asked":
      return decideContactAsked(state, signal, now, proved);
    case "closed":
      return decideClosed(state, signal, hasIdentity, merged, proved);
    case "declined":
      return decideDeclined(signal, merged, proved);
    case "revoked":
      return decideRevoked(signal, hasIdentity);
    default:
      return decideAdmitted(signal);
  }
}

/**
 * A channel with no consent step still has to honour a stop at once, with no model. So
 * this is the same stop with nothing else around it: someone we never met has nothing to
 * stop and hears nothing, and someone who stopped stays stopped until they come back.
 */
export function decideWithdrawal(input: {
  readonly withdrawn: boolean;
  readonly signal: Extract<
    OnboardingSignal,
    "start" | "help" | "stop" | "other"
  >;
  readonly hasIdentity: boolean;
}): OnboardingStep {
  const { withdrawn, signal, hasIdentity } = input;
  if (withdrawn) {
    switch (signal) {
      case "start":
        return {
          action: "welcome_back",
          move: { stage: "admitted", prompts: 0, consent: "give" },
        };
      case "help":
        return { action: "help" };
      default:
        return stay;
    }
  }
  if (signal !== "stop") return { action: "pass" };
  return hasIdentity ? stopped : stay;
}

// Reading what someone did -------------------------------------------------------

/** The politeness around a request, which does not change what is being asked. */
const leadingFiller =
  /^(?:(?:please|pls|plz|ok|okay|hey|hi|just|can you|could you|would you|can u|i said|i want you to)\s+)+/u;
const trailingFiller =
  /(?:\s+(?:please|pls|plz|now|right now|thanks|thank you|ok|okay))+$/u;

/**
 * Whole messages only. Someone asking to stop a timer, or how to stop a leak, is asking
 * for help, so a phrase inside a longer message never counts.
 */
const stopRequests: readonly RegExp[] = [
  // The words the research reads as always counting (`us-tcpa/revocation-any-means`), alone.
  /^(?:stop(?: it| this| all| everything)?|stopall|stahp|quit|end|cancel|revoke|unsubscribe(?: me)?)$/u,
  /^(?:no thanks|no|who is this) stop$/u,
  /^(?:stop|quit) (?:texting|text|messaging|message|msging|msg|contacting|writing to|replying to|bothering|spamming|sending messages to|sending me messages|sending messages|sending me these|sending these)(?: me| us)?$/u,
  /^(?:do not|don't|dont) (?:text|message|msg|contact|write to|reply to|bother) me(?: again| anymore| any more)?$/u,
  /^never (?:text|message|msg|contact) me(?: again)?$/u,
  /^leave me alone$/u,
  /^go away$/u,
  /^no more (?:messages|texts|msgs)$/u,
  /^(?:remove me|take me off)(?: (?:from )?(?:your|this|the) list)?$/u,
  /^(?:lose|delete|forget) my number$/u,
  /^wrong number$/u,
  /^i want to stop$/u,
  /^i (?:do not|don't|dont) want (?:these messages|your messages|to hear from you|any more messages)(?: anymore| any more)?$/u,
  /^opt[ -]?out$/u,
  /^opt me out$/u,
  // The two of the seven words that only ever mean this, inside a sentence (decision LB5).
  /^i(?:'d like| (?:want|would like|wanna|need)) to (?:unsubscribe|opt[ -]?out)(?: of (?:this|these|these messages|your messages|messages|texts))?$/u,
  /^(?:unsubscribe|opt) me(?: out)?(?: (?:of|from) (?:this|these|these messages|your messages|messages|texts|the list|this list|your list))?$/u,
  /^(?:stop|quit|end|cancel) (?:all )?(?:the )?(?:messages|texts|msgs)$/u,
  /^(?:i )?(?:revoke|withdraw|cancel|remove)(?: my)? consent$/u,
  /^i (?:do not|don't|dont) consent(?: anymore| any more)?$/u,
];

/**
 * The same in other languages, as one list read at the door, because the door reads a stop before
 * anyone's market is known. A stop has to work with every vendor down, so a typed question cannot
 * be all there is. Whole messages only, and left out on purpose: bas, ruko, para, dur, iptal, sair,
 * alto, baja, each of which means something else as often as not. Written by no native speaker,
 * so each list wants one to read it, and a false stop here cuts someone off with one line.
 */
const stopRequestsElsewhere: ReadonlySet<string> = new Set([
  // Hindi and Hinglish.
  "बंद करो",
  "बंद कर दो",
  "मैसेज मत करो",
  "मैसेज मत भेजो",
  "मैसेज बंद करो",
  "मुझे मैसेज मत करो",
  "मुझे मैसेज मत भेजो",
  "मुझे परेशान मत करो",
  "band karo",
  "band kar do",
  "band kardo",
  "message mat karo",
  "message mat bhejo",
  "message band karo",
  "msg mat karo",
  "msg mat bhejo",
  "mujhe message mat karo",
  "mujhe message mat bhejo",
  "mujhe msg mat karo",
  "pareshan mat karo",
  "mujhe pareshan mat karo",
  // Spanish.
  "basta",
  "deja de escribirme",
  "deja de enviarme mensajes",
  "deja de mandarme mensajes",
  "no me escribas",
  "no me escribas más",
  "no me envíes mensajes",
  "no me mandes mensajes",
  "no quiero más mensajes",
  "darme de baja",
  // Portuguese.
  "pare",
  "pare de me enviar mensagens",
  "pare de me mandar mensagens",
  "não me mande mensagens",
  "não me envie mensagens",
  "não quero mais mensagens",
  // French.
  "arrête",
  "arrêtez",
  "ne m'écris plus",
  "ne m'envoie plus de messages",
  "me désabonner",
  "désabonner",
  // German.
  "hör auf",
  "hören sie auf",
  "schreib mir nicht mehr",
  "keine nachrichten mehr",
  "abmelden",
  // Turkish.
  "bana yazma",
  "bana mesaj atma",
  "mesaj atma",
  "abonelikten çık",
  // Indonesian.
  "berhenti",
  "jangan kirim pesan",
  "jangan hubungi saya",
  // Arabic.
  "توقف",
  "لا ترسل لي رسائل",
  // Russian.
  "стоп",
  "не пиши мне",
  "отпишись",
  // Bengali, Tamil, Telugu, Marathi.
  "বন্ধ করো",
  "நிறுத்து",
  "ఆపు",
  "थांबवा",
  // Chinese, Japanese, Korean.
  "停止",
  "别发了",
  "不要再发消息了",
  "退订",
  "やめて",
  "配信停止",
  "メッセージを送らないで",
  "그만",
  "메시지 보내지 마",
]);

/** A whole message as a request: what is around one does not change what it asks. */
export function normalizedRequest(text: string) {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .replaceAll(/[‘’`]/gu, "'")
      // Marks stay: in Hindi and Bengali they are part of the word, and बंद करो is not ब द कर.
      .replaceAll(/[^\p{L}\p{M}\p{N}' -]+/gu, " ")
      .replaceAll(/\s+/gu, " ")
      .trim()
      .replace(leadingFiller, "")
      .replace(trailingFiller, "")
  );
}

function commandIn(text: string, name: string) {
  return new RegExp(`^/${name}(?:@\\w+)?(?:\\s|$)`, "iu").test(text.trim());
}

/**
 * A start link that carries a code from a page of ours (`/start LINK-123456`, decision RH11) is
 * that code arriving from their chat, which finishes what their link started: not a fresh start.
 * So is a circle invite's (`/start CIRCLE-12345678`, decision CR2), whose card it brings, and a
 * link to connect's (`/start pc-…`, decisions WD5 and WD15), whose request it makes: read as a
 * start, someone already in heard "welcome back" and the link was never opened.
 */
const startWithCode =
  /^\/start(?:@\w+)?\s+(?:link[-_]?\d{6}|circle[-_]?\d{8})$/iu;

/** `/start`, but not one that only carries a code. */
function startsAgain(text: string) {
  return (
    commandIn(text, "start") &&
    !startWithCode.test(text.trim()) &&
    connectCodeIn(text) === undefined
  );
}

/** A natural-language opt-out. It is honoured at once and with no model involved. */
export function isStopRequest(text: string) {
  // A sign says it with no letters at all, and the reading below takes those out.
  if (
    /^(?:\p{Emoji_Presentation}*🛑\p{Emoji_Presentation}*\s*)+$/u.test(
      text.trim()
    )
  ) {
    return true;
  }
  if (commandIn(text, "stop")) return true;
  const request = normalizedRequest(text);
  return (
    stopRequestsElsewhere.has(request) ||
    stopRequests.some((pattern) => pattern.test(request))
  );
}

type OnboardingEvent =
  | InboundMessage
  | Extract<ChannelEvent, { readonly type: "choice.in" }>;

/** What a provider's own opt-out keywords are undone by. Only asked of someone who stopped. */
const comeBackWords =
  /^(?:start|unstop|resume|shuru karo|शुरू करो|empezar|reanudar|começar|recomeçar|reprendre|commencer|starten|başla|mulai|ابدأ|старт|开始|再開|시작)$/iu;

/**
 * What a message says about stopping, on a channel where a number comes with every
 * message and proves nothing new. Plain "start" counts here, because iMessage has no
 * slash commands and it is what a provider's own opt-out tells people to send.
 */
export function withdrawalSignal(
  event: Pick<InboundMessage, "text">,
  withdrawn: boolean
) {
  if (startsAgain(event.text)) return "start" as const;
  if (withdrawn && comeBackWords.test(event.text.trim())) {
    return "start" as const;
  }
  if (commandIn(event.text, "help")) return "help" as const;
  return isStopRequest(event.text) ? ("stop" as const) : ("other" as const);
}

export function onboardingSignal(event: OnboardingEvent): OnboardingSignal {
  if (event.type === "choice.in") {
    if (event.optionId === consentOptionId) return "consent";
    return provedConsentTagOf(event) === undefined ? "other" : "consent_proved";
  }
  if (event.verifiedPhone !== undefined) return "evidence";
  if (event.shared?.kind === "contact") return "wrong_contact";
  if (startsAgain(event.text)) return "start";
  if (commandIn(event.text, "help")) return "help";
  return isStopRequest(event.text) ? "stop" : "other";
}
