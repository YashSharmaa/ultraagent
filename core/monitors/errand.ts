/**
 * An errand watch, in code (ae-r1, "an acknowledgement is not an answer"; core-build, AE120 to
 * AE141): a send that asked something carries its own watch, every reply is placed on a party only
 * on positive proof, and every placed reply is told, once. A look writes only its log: one reading
 * per placed reply, set once (`mergeErrandLook`). Everything the watch says or decides is worked
 * out from the person's own sends (the target) and that log, never stored (`errandStanding`): who
 * has answered which question, the one automatic acknowledgement a party gets, the promise and the
 * chase time it sets. A reply's kind, read by one typed question, only chooses its line's words; it
 * never decides whether the reply is told, and never ends the watch, which ends only by the
 * person's word or its time limit. The one reply left untold is an automatic acknowledgement code
 * proves (RFC 3834's headers, or a ticket system's machine address naming our Message-ID) from a
 * party, or someone else on the thread, whose earlier one since the question was asked was read
 * already. An answer, a refusal or a bounce stops that party's chaser alone, and a reply code proves
 * automatic never counts as an answer, however it is read (AE97). The airline errand case: IndiGo's
 * ticket system acknowledges from `noreply@` in a new thread with "[#4821]" and "24-48 business
 * hours", and that is one line with the reference and the promise on their clock, the watch going
 * on and the chase moved to the promise.
 *
 * Told is not always a message (er-r4, EC2): the notify gate (`errandReplyNotifies`) makes an
 * answer, part of one, an ask, a refusal, a bounce and a To party's first acknowledgement a line of
 * its own, and keeps the rest (a CC desk's auto-reply, a later acknowledgement, someone else's) to
 * the case card, or, where no card lives, to the next line as one rider. A mail that claims a
 * party's name with none of the proof below is placed on nobody (`claimedParty`, EC3).
 *
 * Proof, in order (critic high 4): the reply is in the thread our mail started; or its
 * In-Reply-To or References names one of our Message-IDs (a ticket system that changes the subject
 * or the address keeps these); or it comes from a party's own registrable domain with an aligned
 * DMARC pass in the topmost Authentication-Results, which the receiving mailbox stamps (low 17),
 * no list's headers, and our own subject (no "Re:", tags or spacing apart) or the reference that
 * party already gave as a whole token (AE93, AE98): a brand's other mail with a reference of its
 * own is never placed, nor one that only shares words with ours. A name's words alone never place
 * a reply here.
 *
 * What a reply is: `bounce` only where code proves it (low 18; ae-fix, AE85): a delivery system's
 * own mailbox whose domain passed DMARC, placed on our mail by the thread or References, saying a
 * delivery failed (not that it is late or went), of the party X-Failed-Recipients names and never
 * of another; a delivery system's other mail settles nobody. Every other kind is one typed
 * choice over the subject and the first words, with the headers' word that it is automatic
 * (RFC 3834) as a fact beside it. Unsure is `answer`, so the person is told rather than left
 * waiting. An automatic acknowledgement an escalation could rest on is read whole as well (esc,
 * EX11): its whole text's sure kind stands over its first words', so an answer below a ticket
 * system's boilerplate is told as one, and it is a receipt (`wholeAck`) only where the whole read
 * was an acknowledgement at the stricter receipt line. Patterns here only ever pre-filter or read a
 * figure; none decides a kind. Pure.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { errandReplyNotifies } from "../errands/cadence";
import type { ErrandReplyFrom } from "../errands/cadence";
import type { DecideAnswer, DecideQuestion } from "../ports/llm";
import type { LlmMessage } from "../ports/llm";
import { asUntrustedData } from "../safety/untrusted";
import {
  afterBusinessDays,
  promisedInstant,
  readPromise,
} from "../safety/when-promised";
import { chanceOfChosen } from "../turn/chance";
import { addressIn, fromAPerson, offNight } from "./chase";
import { senderName, shownWords } from "./check";
import type { MailSeen, MonitorHit } from "./check";
import { chaserDraftShownSchema, errandReadingsHardMost } from "./model";
import type {
  ErrandChaserDraft,
  ErrandReplyKind,
  MonitorState,
  MonitorTarget,
} from "./model";

type ReplyTarget = Extract<MonitorTarget, { kind: "reply" }>;
export type ErrandTarget = NonNullable<ReplyTarget["errand"]>;
/** An errand watch's target: a reply watch with the record its sends made. */
export type ErrandWatchTarget = ReplyTarget & { readonly errand: ErrandTarget };
type ErrandState = NonNullable<NonNullable<MonitorState["reply"]>["errand"]>;
export type ErrandReading = NonNullable<ErrandState["readings"]>[string];
type TargetParty = ErrandTarget["parties"][number];

/** A party as placement reads it: its address, its role, and the reference it gave, if any. */
export interface Party {
  readonly address: string;
  readonly role: "to" | "cc";
  readonly ref?: string | undefined;
}

const hourMs = 60 * 60_000;

// Domains --------------------------------------------------------------------------------------

/** Second levels under which a name is registered, for the common markets (not a full list). */
const secondLevels: ReadonlySet<string> = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "co.in",
  "net.in",
  "org.in",
  "gov.in",
  "ac.in",
  "firm.in",
  "com.au",
  "net.au",
  "org.au",
  "gov.au",
  "edu.au",
  "co.nz",
  "org.nz",
  "com.sg",
  "com.my",
  "co.za",
  "com.br",
  "co.jp",
  "com.mx",
  "com.ar",
  "com.tr",
  "com.cn",
  "com.hk",
  "co.kr",
  "com.sa",
  "com.eg",
  "com.pk",
  "com.bd",
  "com.ph",
  "co.id",
  "com.vn",
]);

/** The name a domain is registered under: `goindigo.in`, `booking.com`, `bank.co.uk`. */
export function registrableDomain(domain: string | undefined) {
  if (domain === undefined) return undefined;
  const labels = domain
    .toLowerCase()
    .replace(/\.$/u, "")
    .split(".")
    .filter((label) => label !== "");
  if (labels.length < 2) return undefined;
  const lastTwo = labels.slice(-2).join(".");
  if (secondLevels.has(lastTwo) && labels.length >= 3) {
    return labels.slice(-3).join(".");
  }
  return lastTwo;
}

export function domainOfAddress(address: string | undefined) {
  const at = address?.lastIndexOf("@") ?? -1;
  return address === undefined || at < 0 ? undefined : address.slice(at + 1);
}

/** Countries whose working week skips Friday and Saturday, by their top-level domain. */
const fridayWeekend: ReadonlySet<string> = new Set([
  "sa",
  "qa",
  "kw",
  "om",
  "bh",
  "eg",
  "jo",
  "iq",
  "dz",
  "ly",
  "sd",
  "ye",
]);

/** The sender's weekend as UTC weekdays (0 Sunday), read from their domain's country (low 16). */
export function weekendOf(address: string | undefined) {
  const tld = domainOfAddress(address)?.split(".").at(-1)?.toLowerCase();
  return tld !== undefined && fridayWeekend.has(tld) ? [5, 6] : [0, 6];
}

/** Message-IDs as a header lists them, bare and lower case. */
function messageIdsIn(header: string | undefined) {
  return [...(header ?? "").matchAll(/<([^<>\s]+)>/gu)].map((match) =>
    (match[1] ?? "").toLowerCase()
  );
}

function bareId(id: string) {
  return id.replace(/^\s*</u, "").replace(/>\s*$/u, "").toLowerCase();
}

/**
 * The domain the topmost Authentication-Results says passed DMARC, where the receiving mailbox's
 * own server stamped it, or undefined (critic low 17). A header further down a sender can forge.
 */
export function dmarcPassedFor(results: string | undefined) {
  if (results === undefined) return undefined;
  const stamped = /^\s*mx\.google\.com\s*;/iu.test(results);
  if (!stamped) return undefined;
  const match = /\bdmarc=pass\b[^;]*?\bheader\.from=([a-z0-9.-]+)/iu.exec(
    results
  );
  return match?.[1]?.toLowerCase();
}

// Placing a reply ------------------------------------------------------------------------------

export type ErrandProof = "thread" | "references" | "domain" | "claimed";

export interface PlacedReply {
  readonly message: MailSeen;
  /**
   * The party it is from, by its own domain (by whole address at an open mailbox). Undefined for
   * a sender the thread or our Message-ID places who is none of them (ae-fix, AE81): someone else
   * on the thread, told if they answer, never credited to a party.
   */
  readonly party: Party | undefined;
  readonly proof: ErrandProof;
  /** For a mail claiming a party's name (er-r4, EC3): the name it claims, as a line says it. */
  readonly claimedAs?: string | undefined;
}

/**
 * Mailboxes anyone can open an address at: a domain here names nobody, so a party there is matched
 * by its whole address alone. A gmail.com sender passes DMARC as Gmail, whoever they are.
 */
const openMailboxes =
  /^(?:gmail|googlemail|yahoo|ymail|outlook|hotmail|live|msn|icloud|me|mac|aol|proton|protonmail|pm|zoho|yandex|mail|gmx|rediffmail|fastmail|hey|tutanota|qq|163|126|naver|seznam|web|libero|orange|btinternet)\./u;

export function openMailbox(domain: string | undefined) {
  return domain !== undefined && openMailboxes.test(domain);
}

/** The party a sender is, by registrable domain (by whole address at an open mailbox), To first. */
function partyByDomain(parties: readonly Party[], from: string | undefined) {
  const address = addressIn(from);
  const domain = registrableDomain(domainOfAddress(address));
  if (domain === undefined || address === undefined) return undefined;
  const matching = parties.filter((party) => {
    const own = registrableDomain(domainOfAddress(party.address));
    return openMailbox(own)
      ? party.address.toLowerCase() === address
      : own === domain;
  });
  return matching.find((party) => party.role === "to") ?? matching[0];
}

/**
 * A subject as two mails share it (ae-decouple, AE98): any number of "Re:", "Fwd:" and their
 * kin at its start, every bracketed tag ("[#4821]", "(Ref: Q-77120)") and the spacing taken
 * out, folded to lower case. Two subjects match only when these are the same, never on words
 * they happen to share.
 */
function subjectKey(subject: string | undefined) {
  let key = (subject ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/\[[^\]]*\]|\([^)]*\)/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  for (;;) {
    const bare = key.replace(/^(?:re|fwd?|aw|wg|sv|antw)\s*:\s*/u, "");
    if (bare === key) return key;
    key = bare;
  }
}

/** Whether a reply's subject is ours, as `subjectKey` folds both. */
function carriesOurSubject(
  theirs: string | undefined,
  ours: string | undefined
) {
  const wanted = subjectKey(ours);
  return wanted !== "" && subjectKey(theirs) === wanted;
}

/**
 * Whether a mail names a party's own known reference as a whole token, in its subject or first
 * words (ae-simplify, AE93): "4821" is in "[#4821]", never in "XK4821".
 */
function namesTheirReference(message: MailSeen, ref: string | undefined) {
  if (ref === undefined) return false;
  return `${message.subject ?? ""}\n${message.snippet ?? ""}`
    .normalize("NFKC")
    .toUpperCase()
    .split(/[^A-Z0-9-]+/u)
    .includes(ref);
}

/**
 * Whether a mail is a party's reply to our errand mail, and whose, on positive proof only. Our own
 * sent mail and drafts never are, nor a mail of ours by its Message-ID.
 */
export function placeErrandReply(input: {
  readonly target: ReplyTarget & { readonly errand: ErrandTarget };
  readonly parties: readonly Party[];
  readonly message: MailSeen;
}): PlacedReply | undefined {
  const { target, parties, message } = input;
  const ours = new Set(target.errand.ours.map(bareId));
  if ((message.labels ?? []).some((label) => /^(?:SENT|DRAFT)$/u.test(label)))
    return undefined;
  if (message.messageId !== undefined && ours.has(bareId(message.messageId)))
    return undefined;
  const headers = message.replyHeaders;
  if (parties.length === 0) return undefined;
  // A sender who matches no party is never credited to one (ae-fix, AE81): a vendor's helpdesk
  // on the thread is someone else on it, whoever the thread was with.
  const byDomain = partyByDomain(parties, message.from);
  if (target.threadId !== undefined && message.threadId === target.threadId) {
    return { message, party: byDomain, proof: "thread" };
  }
  const named = [
    ...messageIdsIn(headers?.inReplyTo),
    ...messageIdsIn(headers?.references),
  ];
  if (named.some((id) => ours.has(id))) {
    return { message, party: byDomain, proof: "references" };
  }
  if (byDomain === undefined) return undefined;
  // A party's own domain, proven by an aligned DMARC pass, and about this: our own subject, or the
  // reference that party already gave us as a whole token (ae-simplify, AE93; ae-decouple, AE98).
  // A reference of any other shape ("web check-in open, ref XK4821") is the brand's other mail,
  // never a reply; nor is a list's or a newsletter's.
  const passed = registrableDomain(
    dmarcPassedFor(headers?.authenticationResults)
  );
  const fromDomain = registrableDomain(
    domainOfAddress(addressIn(message.from))
  );
  const precedence = headers?.precedence?.trim().toLowerCase();
  // A list's or a newsletter's mail, by its Precedence or a list's own headers (AE98).
  const bulk =
    precedence === "bulk" ||
    precedence === "list" ||
    (headers?.listUnsubscribe ?? "").trim() !== "" ||
    (headers?.listId ?? "").trim() !== "";
  const aboutThis =
    carriesOurSubject(message.subject, target.errand.subject) ||
    namesTheirReference(message, byDomain.ref);
  if (passed !== undefined && passed === fromDomain && !bulk && aboutThis) {
    return { message, party: byDomain, proof: "domain" };
  }
  return undefined;
}

// A mail claiming a party's name -------------------------------------------------------------

/** A name folded as two names compare: lower case, letters and digits, single spaces. */
function nameKey(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** A brand's word in front of its name in its domain ("goindigo", "flydubai"), for a name's key. */
const domainLead = /^(?:go|fly|my|get|the)(?=[a-z]{4,})/u;

/** A party with the names a mail may claim it by (er-r4, EC3). */
export interface NamedParty extends Party {
  /** Folded names: its domain's own word, with any lead word off, and the names its machine signs with. */
  readonly names: readonly string[];
  /** How it is said: the name its machine signed with, if any. */
  readonly shown?: string | undefined;
}

/**
 * The names each party may be claimed by (er-r4, EC3): its registrable domain's own word ("goindigo"
 * and "indigo"), never an open mailbox's ("gmail" names nobody), and the names its own automatic
 * replies were signed with ("IndiGo", "Booking.com"), never a person's name. Four letters or more.
 */
export function namedParties(
  target: ErrandWatchTarget,
  state: MonitorState
): readonly NamedParty[] {
  const readings = Object.values(state.reply?.errand?.readings ?? {});
  const placing: readonly Party[] = target.errand.parties.map(
    ({ address, role }) => ({ address, role })
  );
  return target.errand.parties.map(({ address, role }) => {
    const names = new Set<string>();
    const domain = registrableDomain(domainOfAddress(address));
    if (domain !== undefined && !openMailbox(domain)) {
      const word = domain.split(".")[0] ?? "";
      names.add(word);
      names.add(word.replace(domainLead, ""));
    }
    const signed = readings.filter(
      (reading) =>
        reading.automatic &&
        reading.proof !== "claimed" &&
        reading.kind !== "bounce" &&
        partyByDomain(placing, reading.from)?.address.toLowerCase() ===
          address.toLowerCase()
    );
    for (const reading of signed) names.add(nameKey(reading.who));
    return {
      address,
      role,
      names: [...names].filter((name) => name.replaceAll(" ", "").length >= 4),
      shown: signed.at(0)?.who,
    };
  });
}

/**
 * A mail that claims to be a party with none of the proof that places a reply (er-r4, EC3; plan
 * script 5): its sender's own name holds a party's name as whole words, and it comes from another
 * registrable domain than that party's own (a gmail.com "IndiGo Refunds"). Only mail placement left
 * aside is read here, so nothing that is a party's reply is ever one. Not a delivery system's, a
 * list's or a newsletter's. A pre-filter for what the case card says, never a verdict that lets
 * anything through: a claimed mail is never treated as theirs whatever this says. The party it
 * claims and the name it is said by.
 */
export function claimedParty(input: {
  readonly parties: readonly NamedParty[];
  readonly message: MailSeen;
}): { readonly party: Party; readonly who: string } | undefined {
  const { message } = input;
  if (message.from === undefined || fromDeliverySystem(message)) {
    return undefined;
  }
  if ((message.labels ?? []).some((label) => /^(?:SENT|DRAFT)$/u.test(label)))
    return undefined;
  const headers = message.replyHeaders;
  const precedence = headers?.precedence?.trim().toLowerCase();
  if (
    precedence === "bulk" ||
    precedence === "list" ||
    (headers?.listUnsubscribe ?? "").trim() !== "" ||
    (headers?.listId ?? "").trim() !== ""
  ) {
    return undefined;
  }
  const display = senderName(message.from);
  if (display === undefined) return undefined;
  const said = ` ${nameKey(display)} `;
  const sender = registrableDomain(domainOfAddress(addressIn(message.from)));
  for (const party of input.parties) {
    const own = registrableDomain(domainOfAddress(party.address));
    if (own === undefined || own === sender) continue;
    const name = party.names.find((each) => said.includes(` ${each} `));
    if (name === undefined) continue;
    const words = display
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word !== "");
    const count = name.split(" ").length;
    const at = words.findIndex(
      (_word, index) =>
        nameKey(words.slice(index, index + count).join(" ")) === name
    );
    const who =
      party.shown ??
      shownWords(
        at < 0 ? display : words.slice(at, at + count).join(" "),
        40
      ) ??
      "A sender";
    return { party: { address: party.address, role: party.role }, who };
  }
  return undefined;
}

// What a reply is ------------------------------------------------------------------------------

/** RFC 3834's mark, X-Autoreply, or a bulk Precedence: a machine wrote it. A fact, not a kind. */
export function machineMade(message: MailSeen) {
  const headers = message.replyHeaders;
  const submitted = headers?.autoSubmitted?.trim().toLowerCase();
  if (submitted !== undefined && submitted !== "" && submitted !== "no") {
    return true;
  }
  if (headers?.autoReply !== undefined && headers.autoReply.trim() !== "") {
    return true;
  }
  const precedence = headers?.precedence?.trim().toLowerCase();
  if (
    precedence === "auto_reply" ||
    precedence === "bulk" ||
    precedence === "junk" ||
    precedence === "list"
  ) {
    return true;
  }
  return !fromAPerson(message.from);
}

/**
 * Whether code proves a reply automatic (ae-simplify, AE91), so an acknowledgement read off it
 * may go untold once its party's one line was said: RFC 3834's Auto-Submitted (anything but
 * "no"), X-Autoreply, or an automatic Precedence; or a machine's address (`noreply@`, `alerts@`)
 * whose In-Reply-To or References names our own Message-ID, as a ticket system's does. A person's
 * address with no such header never is, whatever its words say.
 */
export function provenAutomatic(
  message: MailSeen,
  ours: readonly string[]
): boolean {
  const headers = message.replyHeaders;
  const submitted = headers?.autoSubmitted?.trim().toLowerCase();
  if (submitted !== undefined && submitted !== "" && submitted !== "no") {
    return true;
  }
  if (headers?.autoReply !== undefined && headers.autoReply.trim() !== "") {
    return true;
  }
  const precedence = headers?.precedence?.trim().toLowerCase();
  if (
    precedence === "auto_reply" ||
    precedence === "bulk" ||
    precedence === "junk" ||
    precedence === "list"
  ) {
    return true;
  }
  if (fromAPerson(message.from)) return false;
  const own = new Set(ours.map(bareId));
  return [
    ...messageIdsIn(headers?.inReplyTo),
    ...messageIdsIn(headers?.references),
  ].some((id) => own.has(id));
}

/**
 * A delivery system's own mailbox, by the address's local part alone: a display name anyone can
 * set ("Mail Delivery System" at any domain) never makes one (ae-fix, AE85). Exchange's own
 * sender is `MicrosoftExchange` and 32 hex digits.
 */
const deliveryLocalPart =
  /^(?:mailer-daemon|postmaster|mail-daemon|mailerdaemon|microsoftexchange[0-9a-f]{32})$/iu;

/** Whether a mail comes from a delivery system's own mailbox, by its address alone. */
export function fromDeliverySystem(message: MailSeen) {
  const local = (addressIn(message.from) ?? "").split("@")[0] ?? "";
  return deliveryLocalPart.test(local);
}

/**
 * A notice that a delivery is only late, or went (ae-fix, AE85): Gmail's "(Delay)" and
 * "(Success)", Exchange's "Delivered:", "Relayed:" and "Delivery delayed:", a "will retry". Never
 * a failure, whatever else it says.
 */
const lateOrDeliveredSubject =
  /\((?:delay|delayed|success|relayed|expanded)\)|^\s*(?:delivered|relayed|delayed|warning)\s*:|\bdelivery (?:is |has been )?delayed\b|\bdelay(?:ed)? (?:mail|notification|notice)\b|\bstill being retried\b/iu;
const lateSnippet =
  /\b(?:temporary (?:problem|failure|error)|will (?:retry|be retried|keep trying|continue (?:to try|trying)|try again)|warning only|(?:hasn'?t|has not) (?:yet been delivered|been delivered yet)|still (?:trying|being retried))\b/iu;

/** A delivery failure's own words: what a notice says when the mail did not go. */
const failureWords =
  /\b(?:fail(?:ure|ed)?|undeliver(?:able|ed)|not (?:be )?delivered|wasn'?t delivered|(?:couldn'?t|could not|cannot|can'?t) be delivered|returned (?:mail|to sender)|address not found|(?:does not|doesn'?t) exist|no such (?:user|recipient|mailbox)|user unknown|unknown (?:user|recipient)|rejected|mailbox (?:unavailable|not found)|non-?delivery)\b/iu;

/** Every address a notice's subject and first words name, lower case. */
function addressesNamed(text: string): ReadonlySet<string> {
  return new Set(
    [...text.matchAll(/[\w.%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/giu)].map(
      (match) => match[0].toLowerCase()
    )
  );
}

/**
 * A bounce of our errand mail, proven in code (critic low 18; ae-fix, AE85), and the party it is
 * of. Every one of these holds, or it is none:
 * - placed on our mail by the thread or References (never by a domain alone);
 * - from a delivery system's own mailbox (`fromDeliverySystem`), whose own domain passed DMARC in
 *   the stamp the receiving mailbox wrote, so no one on the thread can write as one;
 * - a failure: neither a delay nor a success notice, and X-Failed-Recipients or a failure's words;
 * - of a party: the one X-Failed-Recipients names, and none when it names only others (a mistyped
 *   address later in the thread); with no such header, the party its first words name, none when
 *   they name only others, and else the delivery system's own party or the one To party.
 * A delivery system's mail that proves none of it is no reply (`kindErrandReplies` sets it
 * aside): a delivery system is no party and writes none, so a false bounce stops no chaser.
 */
export function provenBounce(
  placed: PlacedReply,
  parties: readonly Party[]
): Party | undefined {
  const { message } = placed;
  if (placed.proof === "domain") return undefined;
  if (!fromDeliverySystem(message)) return undefined;
  const headers = message.replyHeaders;
  const passed = registrableDomain(
    dmarcPassedFor(headers?.authenticationResults)
  );
  const own = registrableDomain(domainOfAddress(addressIn(message.from)));
  if (passed === undefined || passed !== own) return undefined;
  const subject = message.subject ?? "";
  const snippet = message.snippet ?? "";
  if (lateOrDeliveredSubject.test(subject) || lateSnippet.test(snippet)) {
    return undefined;
  }
  const byAddress = (named: ReadonlySet<string>) =>
    parties.find((party) => named.has(party.address.toLowerCase()));
  const failed: ReadonlySet<string> = new Set(
    (headers?.failedRecipients ?? "")
      .split(/[\s,;]+/u)
      .map((each) => addressIn(each))
      .filter((each) => each !== undefined)
  );
  if (failed.size > 0) return byAddress(failed);
  const words = `${subject}\n${snippet}`;
  if (!failureWords.test(words)) return undefined;
  const named = addressesNamed(words);
  if (named.size > 0) return byAddress(named);
  const toParties = parties.filter((party) => party.role === "to");
  return placed.party ?? (toParties.length === 1 ? toParties.at(0) : undefined);
}

export const errandReplyQuestionId = "errand_reply_kind";

/** The question set's cached prefix, the same for everyone (never per person). */
const errandReplyPrefix = "errand-reply-kind-v1";
const errandReplyArtifact = "question/errand.reply-kind";

/** The kinds a typed question may choose: everything but `bounce`, which only code proves. */
const askedKinds: readonly ErrandReplyKind[] = [
  "acknowledged",
  "answer",
  "partial",
  "needs_you",
  "declined",
  "away",
];

/** The one typed question a placed reply gets (AE3), built per call. */
export function errandReplyQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [asDecideQuestion(prompts.question(errandReplyArtifact))];
}

/** The question set's cache key: the code's own while its seed serves (decision PRG70). */
export function errandReplyKey(prompts: RegistryView) {
  return prompts.cacheKeyOf(errandReplyPrefix, [errandReplyArtifact]);
}

/** What the question is asked over: who, the automatic mark, the subject and the first words. */
export function errandReplyInput(message: MailSeen): readonly LlmMessage[] {
  const who =
    shownWords(
      message.from === undefined ? undefined : senderName(message.from),
      60
    ) ?? "a sender";
  const text = [
    `From: ${who}`,
    `Headers mark it automatic: ${machineMade(message) ? "yes" : "no"}`,
    `Subject: ${asUntrustedData(message.subject ?? "").slice(0, 200)}`,
    asUntrustedData(message.snippet ?? "").slice(0, 600),
  ].join("\n");
  return [{ role: "user", content: [{ type: "text", text }] }];
}

// An automatic acknowledgement read whole (esc, EX11) ------------------------------------------

export const errandWholeReplyQuestionId = "errand_reply_kind_whole";

const errandWholeReplyPrefix = "errand-reply-kind-whole-v1";
const errandWholeReplyArtifact = "question/errand.reply-kind-whole";

/**
 * The one typed question an automatic acknowledgement's whole text gets (esc, EX11), built per
 * call: the same kinds as the first words' question, asked over everything the screen passed.
 */
export function errandWholeReplyQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [asDecideQuestion(prompts.question(errandWholeReplyArtifact))];
}

/** Its cache key: the code's own while its seed serves (decision PRG70). */
export function errandWholeReplyKey(prompts: RegistryView) {
  return prompts.cacheKeyOf(errandWholeReplyPrefix, [errandWholeReplyArtifact]);
}

/**
 * The most of a body's own lines the whole read is asked over (esc, EX11), as much as a look reads
 * of one (`errandMail.bodyChars`). A body with more is never cut to fit: a receipt is read whole or
 * not at all.
 */
export const errandWholeReplyMost = 4000;

/**
 * What the whole read is asked over: who, the subject, and the body's own lines, every line
 * quoting earlier mail (">") left out, so our own question quoted back is never read as theirs.
 * Undefined where those lines are more than `errandWholeReplyMost`: it is not read whole then, and
 * it is no receipt. The body comes made ready as data by its caller, read through the screen
 * (SCV-PV20); this only leaves out.
 */
export function errandWholeReplyInput(
  message: MailSeen,
  body: string
): readonly LlmMessage[] | undefined {
  const who =
    shownWords(
      message.from === undefined ? undefined : senderName(message.from),
      60
    ) ?? "a sender";
  const own = body
    .split(/\r?\n/u)
    .filter((line) => !/^\s*>/u.test(line))
    .join("\n")
    .trim();
  if (own.length > errandWholeReplyMost) return undefined;
  const text = [
    `From: ${who}`,
    `Subject: ${asUntrustedData(message.subject ?? "").slice(0, 200)}`,
    own,
  ].join("\n");
  return [{ role: "user", content: [{ type: "text", text }] }];
}

/**
 * The whole read, settled (esc, EX11): its kind where the typed answer is one of the kinds and at
 * least `sureFrom` sure, and whether it is a receipt, an acknowledgement at least `receiptFrom`
 * sure. Undefined where it is unsure, refused or failed: the first words' reading then stands, and
 * it is no receipt (fail closed).
 */
export function errandWholeKindRead(
  answers: readonly DecideAnswer[] | undefined,
  lines: { readonly sureFrom: number; readonly receiptFrom: number }
): { readonly kind: ErrandReplyKind; readonly receipt: boolean } | undefined {
  const answer = answers?.find(
    (each) => each.id === errandWholeReplyQuestionId
  );
  const kind = askedKinds.find((each) => each === answer?.value);
  const chance = chanceOfChosen(answer);
  if (kind === undefined || chance === undefined || chance < lines.sureFrom) {
    return undefined;
  }
  return {
    kind,
    receipt: kind === "acknowledged" && chance >= lines.receiptFrom,
  };
}

/**
 * The kind, settled: the typed answer where it is one of the kinds and sure enough; otherwise
 * `answer`, so nothing they waited for goes untold (fail toward telling).
 */
export function errandKindOf(
  answers: readonly DecideAnswer[] | undefined,
  sureFrom: number
): ErrandReplyKind {
  return errandKindRead(answers, sureFrom).kind;
}

/**
 * The kind, and whether the typed question was sure of it (core-build, AE132): `sure` is false
 * where the kind fell back to `answer`, so it is told and never counts as their answer.
 */
export function errandKindRead(
  answers: readonly DecideAnswer[] | undefined,
  sureFrom: number
): Pick<KindedReply, "kind" | "sure"> {
  const answer = answers?.find((each) => each.id === errandReplyQuestionId);
  const value = answer?.value;
  const kind = askedKinds.find((each) => each === value);
  const chance = chanceOfChosen(answer);
  if (kind === undefined || chance === undefined || chance < sureFrom) {
    return { kind: "answer", sure: false };
  }
  return { kind, sure: true };
}

// Their reference and their promise ------------------------------------------------------------

/** A reference holds a digit: the lookahead says so before a word is taken as one. */
const referencePatterns = () => [
  /\[\s*(?:[a-z ]{0,20}[#:]\s*)?((?=[a-z-]*\d)[a-z0-9][a-z0-9-]{2,23})\s*\]/giu,
  /\b(?:ticket|case|reference|ref|request|complaint|incident|service request|sr|query|enquiry|inquiry|docket|token)\s*(?:no\.?|number|num|id|#)?\s*[:#.-]?\s*((?=[a-z-]*\d)[a-z0-9][a-z0-9-]{2,23})\b/giu,
  /#\s?(\d{3,16})\b/gu,
  // A ticket form on its own: capital letters, a dash, digits ("GRV-20931", "INC-0042").
  /\b([A-Z]{2,6}-\d{3,12})\b/gu,
];

const referenceForm = /^[A-Z0-9][A-Z0-9-]{2,23}$/u;

/**
 * Their reference for the case, in a code-checked shape (letters, digits and dashes, a digit among
 * them), from the subject or the first words, and never one already in our own subject.
 */
export function referenceIn(input: {
  readonly subject: string | undefined;
  readonly snippet: string | undefined;
  readonly ourSubject?: string | undefined;
}) {
  const ours = (input.ourSubject ?? "").toUpperCase();
  for (const text of [input.subject ?? "", input.snippet ?? ""]) {
    for (const pattern of referencePatterns()) {
      for (const match of text.normalize("NFKC").matchAll(pattern)) {
        const value = (match[1] ?? "").toUpperCase();
        if (!referenceForm.test(value) || !/\d/u.test(value)) continue;
        if (ours.includes(value)) continue;
        return value;
      }
    }
  }
  return undefined;
}

/** A reference as a line shows it: whole when short, its last four after "ending" when long. */
export function referenceShown(ref: string) {
  return ref.length > 6
    ? { ref: ref.slice(-4), ending: true }
    : { ref, ending: false };
}

/**
 * When a promise moves the chase (AE5, critic medium 13): the upper end of the window from when
 * it arrived, in the sender's working days as the person's own days fall (their zone, the sender's
 * weekend and the public holidays of each state they could be in, the latest end kept, ESW9,
 * ESW15), plus a margin, never further than `capBusinessDays` working days from then, and off their
 * night. Undefined where no window was read.
 */
export function promisedChaseAt(input: {
  readonly text: string | undefined;
  readonly receivedAt: number;
  readonly sender: string | undefined;
  readonly zone: string;
  readonly marginHours: number;
  readonly capBusinessDays: number;
  /** The public holidays of each state they could be in (`holidaysWhere`); left out, none. */
  readonly holidays?: readonly ((date: string) => boolean)[] | undefined;
}) {
  const window = readPromise(input.text);
  if (window === undefined) return undefined;
  const calendar = {
    weekend: weekendOf(addressIn(input.sender)),
    zones: [input.zone],
    holidays: input.holidays,
  };
  const promised = promisedInstant({
    window,
    from: input.receivedAt,
    calendar,
  });
  const cap = afterBusinessDays(
    input.receivedAt,
    input.capBusinessDays,
    calendar
  );
  return offNight(
    Math.min(promised, cap) + input.marginHours * hourMs,
    input.zone
  );
}

// A look's readings ----------------------------------------------------------------------------

/** One placed reply with its kind, its reference, and the chase time its promise reads as. */
export interface KindedReply extends PlacedReply {
  readonly kind: ErrandReplyKind;
  /**
   * Whether the typed question was sure of the kind (core-build, AE132): a kind that fell back to
   * `answer` (unsure, or the question failed) is told, and never counts as their answer, so it
   * stops no chaser and moves no chain step. A bounce code proves is sure.
   */
  readonly sure: boolean;
  readonly ref?: string | undefined;
  readonly promisedBy?: number | undefined;
  /**
   * That its whole text was read too and was only an acknowledgement at the receipt line (esc,
   * EX11): what makes a proven-automatic acknowledgement a receipt an escalation may rest on.
   */
  readonly wholeAck?: true | undefined;
}

/**
 * What stops a party's chaser (ae-simplify, AE92): a reply of theirs read as an answer or a
 * refusal that code does not prove automatic (ae-decouple, AE97) and the question was sure of
 * (AE132), or a bounce code proves. Nothing here ends a watch.
 */
const answeredKinds: ReadonlySet<ErrandReplyKind> = new Set([
  "answer",
  "declined",
]);

/** The kinds an automatic reply may be read as and go untold after the party's first one. */
const ackKinds: ReadonlySet<ErrandReplyKind> = new Set([
  "acknowledged",
  "away",
]);

/**
 * The readings a watch's log keeps before it lets proven-automatic repeats go (core-build, AE134):
 * past it the oldest silent ones go, which no line tells and no answer reads. Past the schema's
 * hard most, the oldest told ones go.
 */
export const errandReadingsMost = 60;

/** Who a sender is, as a line says it: their own name where one wrote, else their domain's. */
function senderShown(from: string | undefined, address: string | undefined) {
  const named =
    from === undefined ? undefined : shownWords(senderName(from), 40);
  if (named !== undefined && !/@/u.test(named)) return named;
  const domain = registrableDomain(domainOfAddress(address));
  const word = domain?.split(".")[0] ?? "They";
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** Who a party is, as a line says it: the sender's own name where one wrote, else their domain. */
function partyShown(party: Pick<Party, "address">, from?: string) {
  return senderShown(from, party.address);
}

/** When a mail arrived, epoch ms: the mailbox's own time, else its Date header. */
function whenOf(message: MailSeen) {
  if (message.receivedAt !== undefined) return message.receivedAt;
  const at = Date.parse(message.date ?? "");
  return Number.isNaN(at) ? undefined : at;
}

/**
 * A placed reply as the log keeps it (core-build, AE121, AE132): facts, the line's names and an
 * answer's gist, already cleaned, and never the mail's words beyond it. The address it came from is
 * kept, and a bounce's failed address, so whose it is can be worked out again on each read: a sender
 * a later send of theirs made a party is theirs from then on (AE132). A bounce is named by the party
 * it failed; anyone else by their own name.
 */
export function readingOf(input: {
  readonly reply: KindedReply;
  readonly ours: readonly string[];
  readonly gist?: string | undefined;
  readonly now: number;
}): ErrandReading {
  const { reply } = input;
  const arrived = whenOf(reply.message);
  const at =
    arrived !== undefined && Number.isFinite(arrived) ? arrived : input.now;
  const party = reply.party;
  const sender = addressIn(reply.message.from);
  const bounce = reply.kind === "bounce";
  const claimed = reply.proof === "claimed";
  const who = claimed
    ? (reply.claimedAs ?? senderShown(reply.message.from, sender))
    : party === undefined
      ? senderShown(reply.message.from, sender)
      : bounce
        ? partyShown(party)
        : partyShown(party, reply.message.from);
  const ref =
    reply.ref !== undefined && /^[A-Z0-9][A-Z0-9-]{2,23}$/u.test(reply.ref)
      ? reply.ref
      : undefined;
  return {
    at,
    from: (sender ?? "").slice(0, 254),
    failed: bounce ? party?.address.toLowerCase().slice(0, 254) : undefined,
    who: who.slice(0, 60) || "They",
    subject: shownWords(reply.message.subject, 100),
    proof: reply.proof,
    kind: reply.kind,
    sure: bounce || reply.sure,
    automatic: provenAutomatic(reply.message, input.ours),
    // Only an acknowledgement read whole as one, never a bounce or a claimed mail (esc, EX11).
    wholeAck:
      reply.wholeAck === true &&
      reply.kind === "acknowledged" &&
      !bounce &&
      !claimed
        ? true
        : undefined,
    ref,
    promisedBy: reply.promisedBy,
    // A claimed mail's words are never relayed: no gist, whatever was read (EC3).
    gist:
      input.gist === undefined || claimed
        ? undefined
        : input.gist.slice(0, 120),
  };
}

// The log, merged ------------------------------------------------------------------------------

/** What one look adds to a watch's log: every field merges by set-if-absent, max or union. */
export interface ErrandLook {
  /** One reading per placed reply, by its line's key. */
  readonly readings?: Readonly<Record<string, ErrandReading>> | undefined;
  /**
   * Readings whose line is known to have gone (AE133), by key, with when: `toldAt`, set once on a
   * reading the log holds.
   */
  readonly told?: Readonly<Record<string, number>> | undefined;
  /**
   * Quiet readings the case card or a line's rider showed them (er-r4, EC2), by key, with when:
   * `toldAt` as well, set once, but never counted as a message of the watch's.
   */
  readonly shown?: Readonly<Record<string, number>> | undefined;
  /** Every id the look read and may leave behind, placed or not, so none is read again. */
  readonly seen?: readonly string[] | undefined;
  readonly historyId?: string | undefined;
  /**
   * The newest message a search read with every older one read (ae-fix, AE86): `since` moves to
   * it, so a look that read only part of a window goes on from there.
   */
  readonly readThrough?: number | undefined;
  /** Its read went through at this time. */
  readonly okAt?: number | undefined;
  /** Its read failed at this time, and why. */
  readonly failed?:
    | { readonly at: number; readonly reason: "connection" | "read" }
    | undefined;
  /** A chaser's draft, by the chase time it was written for, as its line shows it (AE144). */
  readonly drafts?: Readonly<Record<string, ErrandChaserDraft>> | undefined;
  /** The chase time whose chaser line went (AE136). */
  readonly chaseToldFor?: number | undefined;
  /** A provisional, sourced reading of the question (er-r56): set once, never changed. */
  readonly provisional?: ErrandProvisional | undefined;
  /** When a line or the card first showed the provisional reading: set once. */
  readonly provisionalShownAt?: number | undefined;
  /** The escalation step whose offer line went (esc, EX6): the newest window kept. */
  readonly escalationOffered?:
    | { readonly rung: string; readonly anchor: number }
    | undefined;
  readonly now: number;
}

/** A watch's provisional reading, as its log holds it (er-r56). */
export type ErrandProvisional = NonNullable<
  NonNullable<ErrandState["provisional"]>
>;

/** The larger of two counters, as digits: the history read only moves forward (AE82). */
function laterCounter(one: string | undefined, other: string | undefined) {
  if (one === undefined) return other;
  if (other === undefined) return one;
  return BigInt(one) >= BigInt(other) ? one : other;
}

function maxOf(...values: readonly (number | undefined)[]) {
  const known = values.filter((each) => each !== undefined);
  return known.length === 0 ? undefined : Math.max(...known);
}

/**
 * The readings a log keeps (AE134): all of them up to `errandReadingsMost`; past it, the oldest
 * proven-automatic repeats go, which no line tells and nothing reads; past the hard most, the
 * oldest whose line went. Never one still owed a line.
 */
function prunedReadings(
  target: ErrandWatchTarget,
  state: MonitorState,
  readings: Readonly<Record<string, ErrandReading>>
) {
  const entries = Object.entries(readings).toSorted(
    ([oneKey, one], [otherKey, other]) =>
      one.at - other.at || oneKey.localeCompare(otherKey)
  );
  if (entries.length <= errandReadingsMost) return readings;
  const standing = errandStanding(target, {
    ...state,
    reply: {
      since: state.reply?.since ?? 0,
      seen: state.reply?.seen ?? [],
      ...state.reply,
      errand: { ...state.reply?.errand, readings },
    },
  });
  let over = entries.length - errandReadingsMost;
  const dropped = new Set<string>();
  for (const [key] of entries) {
    if (over <= 0) break;
    if (standing.silent.has(key)) {
      dropped.add(key);
      over -= 1;
    }
  }
  let hard = entries.length - dropped.size - errandReadingsHardMost;
  for (const [key, reading] of entries) {
    if (hard <= 0) break;
    if (!dropped.has(key) && reading.toldAt !== undefined) {
      dropped.add(key);
      hard -= 1;
    }
  }
  return Object.fromEntries(entries.filter(([key]) => !dropped.has(key)));
}

/**
 * A look's log written onto a watch's state as it stands (core-build, AE121, I3): readings set if
 * absent and each one's `toldAt` set once (AE133), the counter and `since` by max, ids seen by
 * union, the read's times by max, a chaser line's time by max and its words set if absent, dropped
 * once the row's own [Send] went for that time. Two looks over the same mail, in either order, or a
 * look that ran on a stale copy, come to the same state. Nothing here touches what a person's
 * action writes; `target` is the row's, read under its lock.
 */
export function mergeErrandLook(
  state: MonitorState,
  look: ErrandLook,
  target: ErrandWatchTarget
): MonitorState {
  const before = state.reply;
  const record = before?.errand;
  const had = record?.readings ?? {};
  const merged: Record<string, ErrandReading> = {};
  for (const [key, reading] of Object.entries({
    ...look.readings,
    ...had,
  })) {
    const toldAt = reading.toldAt ?? look.told?.[key] ?? look.shown?.[key];
    merged[key] = toldAt === undefined ? reading : { ...reading, toldAt };
  }
  const readings = prunedReadings(target, state, merged);
  const newestAt = maxOf(
    record?.newestAt,
    ...Object.values(look.readings ?? {}).map(({ at }) => at)
  );
  const read = record?.read;
  const okAt = maxOf(read?.okAt, look.okAt);
  const failedAt = maxOf(read?.failedAt, look.failed?.at);
  const parked = failedAt !== undefined && failedAt > (okAt ?? 0);
  const failedSince = parked
    ? Math.min(
        ...[read?.failedSince, read?.failedAt, look.failed?.at].filter(
          (each): each is number => each !== undefined && each > (okAt ?? 0)
        )
      )
    : undefined;
  const reason =
    look.failed !== undefined && look.failed.at >= (read?.failedAt ?? 0)
      ? look.failed.reason
      : read?.reason;
  const chase = before?.chase;
  const sentFor = target.chase?.sentFor ?? 0;
  const drafts = Object.fromEntries(
    Object.entries({ ...look.drafts, ...chase?.drafts }).filter(
      ([at]) => Number(at) > sentFor
    )
  );
  const toldFor = maxOf(chase?.toldFor, look.chaseToldFor);
  // The newest window's offer is kept: a window only moves forward (esc, EX6).
  const offered = record?.escalationOffered;
  const escalationOffered =
    look.escalationOffered === undefined ||
    (offered !== undefined && offered.anchor >= look.escalationOffered.anchor)
      ? offered
      : look.escalationOffered;
  const nextChase =
    chase === undefined &&
    toldFor === undefined &&
    Object.keys(drafts).length === 0
      ? undefined
      : {
          ...chase,
          toldFor,
          drafts: Object.keys(drafts).length === 0 ? undefined : drafts,
        };
  return {
    ...state,
    reply: {
      // Only mail after the newest placed reply counts from here, less the slack (AE8).
      since: Math.max(
        before?.since ?? look.now,
        (newestAt ?? 0) - 2 * 60_000,
        look.readThrough ?? 0
      ),
      seen: [...new Set([...(look.seen ?? []), ...(before?.seen ?? [])])].slice(
        0,
        50
      ),
      chase: nextChase,
      errand: {
        readings: Object.keys(readings).length === 0 ? undefined : readings,
        historyId: laterCounter(record?.historyId, look.historyId),
        newestAt,
        provisional: provisionalMerged(
          record?.provisional ?? look.provisional,
          look.provisionalShownAt
        ),
        read:
          okAt === undefined && failedAt === undefined
            ? undefined
            : {
                okAt,
                failedAt,
                failedSince,
                reason: parked ? reason : undefined,
              },
        escalationOffered,
      },
    },
  };
}

/** A provisional reading set once, and when it was first shown set once (er-r56). */
function provisionalMerged(
  provisional: ErrandProvisional | undefined,
  shownAt: number | undefined
) {
  if (provisional === undefined) return undefined;
  if (provisional.toldAt !== undefined || shownAt === undefined) {
    return provisional;
  }
  return { ...provisional, toldAt: shownAt };
}

/** Whether an errand watch's reads are failing now: its last failure after its last good read. */
export function errandReadParked(state: MonitorState) {
  const read = state.reply?.errand?.read;
  return read?.failedAt !== undefined && read.failedAt > (read.okAt ?? 0);
}

/**
 * A state as an ended watch keeps it (critic low 21): no log of readings, gists or counter, no
 * chaser's words. Its chaser's record of how it closed stays.
 */
export function endedErrandState(state: MonitorState): MonitorState {
  if (state.reply === undefined) return state;
  const { errand: _errand, ...reply } = state.reply;
  const chase =
    reply.chase === undefined
      ? undefined
      : { ...reply.chase, words: undefined, drafts: undefined };
  return { ...state, reply: { ...reply, chase } };
}

// How a watch stands, worked out -------------------------------------------------------------------

/** One party as the person's sends and the log make it, worked out on each read. */
interface PartyStanding {
  readonly address: string;
  readonly role: "to" | "cc";
  /** The latest send that asked them. */
  readonly askedAt: number;
  /** Their newest answer, refusal or proven bounce since they were last asked. */
  readonly answeredAt?: number | undefined;
  /** The same, counting only readings whose line went to the person (AE139). */
  readonly answeredToldAt?: number | undefined;
  /** The newest reference they gave. */
  readonly ref?: string | undefined;
  /** The promise of their newest acknowledgement since they were last asked. */
  readonly promisedBy?: number | undefined;
}

/** One reading the watch tells, with its line's key and whose it is, worked out. */
export interface ToldReading {
  readonly key: string;
  readonly reading: ErrandReading;
  /** The party it is from (or, for a bounce, of), by address; none for someone else. */
  readonly party?: string | undefined;
  /** Where it came from, as the notify gate reads it (er-r4, EC2). */
  readonly from: ErrandReplyFrom;
  /** Whether it is a message of its own (the notify gate), or a quiet change the card shows. */
  readonly notifies: boolean;
}

export interface ErrandStanding {
  readonly parties: readonly PartyStanding[];
  /** Every reading that is told, oldest first: all but proven-automatic repeats. */
  readonly told: readonly ToldReading[];
  /** The told readings that notify and whose line has not gone yet, oldest first (AE133, EC2). */
  readonly owed: readonly ToldReading[];
  /** The told readings the notify gate keeps quiet: the card shows them, no line of their own (EC2). */
  readonly quiet: readonly ToldReading[];
  /** The quiet readings neither the card nor a line's rider has shown yet, oldest first (EC2). */
  readonly unshown: readonly ToldReading[];
  /** The keys of readings that are proven-automatic repeats, and so never told (AE91). */
  readonly silent: ReadonlySet<string>;
  /** When the chaser is due: their named time, else a To party's promise, else the send's own. */
  readonly chaseAt: number | undefined;
  /** The party the chaser goes to has answered, refused or bounced since that send. */
  readonly chaseAnswered: boolean;
  /** Every To party has answered, refused or bounced since it was last asked (AE95). */
  readonly toAnswered: boolean;
  /** The same, by lines that went to the person only: what a chain's step reads (AE139). */
  readonly toAnsweredTold: boolean;
}

function askedAtOf(party: TargetParty, errand: ErrandTarget) {
  return party.askedAt ?? errand.sentAt;
}

/** Whether a reading is a party's answer: an answer or a refusal, sure and not automatic, or a bounce. */
export function isAnswer(reading: ErrandReading) {
  return (
    reading.kind === "bounce" ||
    (answeredKinds.has(reading.kind) && !reading.automatic && reading.sure)
  );
}

/**
 * How an errand watch stands (core-build, AE122), a pure function of the person's sends and the
 * log, nothing stored. Whose each reading is comes from the address it came from (a bounce's failed
 * address) and the parties as they stand now (AE132). Each reading is told unless code proves it
 * automatic, it reads as an acknowledgement or an away notice, and an earlier automatic one from the
 * same party (or the same someone else) arrived after the question it answers was asked
 * (`askedOf`). A party's answer is its newest answer or refusal code does not prove automatic and
 * the question was sure of, or a proven bounce, after it was last asked; a later acknowledgement
 * never clears it (AE92, AE97). A To party's newest acknowledgement since it was asked sets the
 * promise, which moves the chase unless they named a time themselves for that send (AE5, AE101).
 */
export function errandStanding(
  target: ErrandWatchTarget,
  state: MonitorState
): ErrandStanding {
  const { errand } = target;
  // Oldest first; of two that arrived together, one already told first, so a repeat read with the
  // same stamp never takes the place of the line that went.
  const entries = Object.entries(state.reply?.errand?.readings ?? {}).toSorted(
    ([oneKey, one], [otherKey, other]) =>
      one.at - other.at ||
      Number(one.toldAt === undefined) - Number(other.toldAt === undefined) ||
      oneKey.localeCompare(otherKey)
  );
  const byAddress = new Map(
    errand.parties.map((party) => [party.address.toLowerCase(), party])
  );
  const placing: readonly Party[] = errand.parties.map(({ address, role }) => ({
    address,
    role,
  }));
  /**
   * Whose a reading is, worked out now: a bounce's failed party, else the sender's party; a mail
   * claiming a party's name is nobody's (EC3).
   */
  const partyOf = (reading: ErrandReading) => {
    if (reading.proof === "claimed") return undefined;
    if (reading.kind === "bounce") {
      const failed = reading.failed?.toLowerCase();
      return failed !== undefined && byAddress.has(failed) ? failed : undefined;
    }
    return partyByDomain(placing, reading.from)?.address.toLowerCase();
  };
  /** The question a reading answers: the latest send that asked them before it arrived. */
  const askedOf = (address: string | undefined, at: number) => {
    const party = address === undefined ? undefined : byAddress.get(address);
    if (party === undefined) return 0;
    const asked = askedAtOf(party, errand);
    return asked <= at ? asked : 0;
  };
  const told: ToldReading[] = [];
  const silent = new Set<string>();
  const acks = new Map<string, number[]>();
  const owners = new Map<string, string | undefined>();
  // The To acknowledgements that notified, oldest first: for the notify gate's "first" (EC2), the
  // sure ones of any To party; for its "new promise" (er-last, EJ2), the promise each party's last
  // carried.
  const toAcks: {
    readonly at: number;
    readonly sure: boolean;
    readonly party: string | undefined;
    readonly promisedBy: number | undefined;
  }[] = [];
  const fromOf = (
    reading: ErrandReading,
    party: string | undefined
  ): ErrandReplyFrom =>
    reading.proof === "claimed"
      ? "claimed"
      : party === undefined
        ? "someone_else"
        : (byAddress.get(party)?.role ?? "to");
  /**
   * Whether a To party's acknowledgement moves its promise (er-last, EJ2): it carries one, and it
   * is not the one that party's last notified acknowledgement since it was asked carried, which is
   * the one they were told.
   */
  const movesPromise = (reading: ErrandReading, party: string | undefined) => {
    if (reading.kind !== "acknowledged" || reading.promisedBy === undefined) {
      return false;
    }
    if (fromOf(reading, party) !== "to") return false;
    const asked = askedOf(party, reading.at);
    const toldPromise = toAcks.findLast(
      (each) =>
        each.party === party &&
        each.at >= asked &&
        each.promisedBy !== undefined
    )?.promisedBy;
    return toldPromise !== reading.promisedBy;
  };
  const gated = (
    key: string,
    reading: ErrandReading,
    party: string | undefined
  ): ToldReading => {
    const from = fromOf(reading, party);
    const asked = askedOf(party, reading.at);
    const since = toAcks.filter(({ at, sure }) => sure && at >= asked);
    const notifies = errandReplyNotifies({
      kind: reading.kind,
      sure: reading.sure,
      from,
      firstToAck: since.length === 0,
      newPromise: movesPromise(reading, party),
    });
    if (notifies && from === "to" && ackKinds.has(reading.kind)) {
      toAcks.push({
        at: reading.at,
        sure: reading.sure,
        party,
        promisedBy: reading.promisedBy,
      });
    }
    return { key, reading, party, from, notifies };
  };
  for (const [key, reading] of entries) {
    const party = partyOf(reading);
    owners.set(key, party);
    const repeatable = reading.automatic && ackKinds.has(reading.kind);
    if (!repeatable) {
      told.push(gated(key, reading, party));
      continue;
    }
    const who =
      party === undefined ? `sender:${reading.from}` : `party:${party}`;
    const asked = askedOf(party, reading.at);
    const earlier = acks.get(who) ?? [];
    if (earlier.some((at) => at >= asked)) {
      silent.add(key);
    } else {
      told.push(gated(key, reading, party));
    }
    acks.set(who, [...earlier, reading.at]);
  }
  const parties = errand.parties.map((party): PartyStanding => {
    const address = party.address.toLowerCase();
    const askedAt = askedAtOf(party, errand);
    const theirs = entries.filter(([key]) => owners.get(key) === address);
    const since = theirs.filter(([, reading]) => reading.at >= askedAt);
    const answered = since.filter(([, reading]) => isAnswer(reading));
    const promised = since.filter(
      ([, reading]) =>
        reading.kind === "acknowledged" && reading.promisedBy !== undefined
    );
    return {
      address: party.address,
      role: party.role,
      askedAt,
      answeredAt: answered.at(-1)?.[1].at,
      answeredToldAt: answered.findLast(
        ([, reading]) => reading.toldAt !== undefined
      )?.[1].at,
      ref: theirs.findLast(([, reading]) => reading.ref !== undefined)?.[1].ref,
      promisedBy: promised.at(-1)?.[1].promisedBy,
    };
  });
  const toParties = parties.filter((party) => party.role === "to");
  const promise = maxOf(...toParties.map(({ promisedBy }) => promisedBy));
  const chase = target.chase;
  const named =
    chase?.namedAt !== undefined && chase.namedAt >= (chase.sentAt ?? 0);
  const chaseAt =
    chase === undefined ? undefined : named ? chase.at : (promise ?? chase.at);
  const chased = chase?.to?.toLowerCase();
  const chasedParty = parties.find(
    ({ address }) => address.toLowerCase() === chased
  );
  return {
    parties,
    told,
    owed: told.filter(
      ({ reading, notifies }) => notifies && reading.toldAt === undefined
    ),
    quiet: told.filter(({ notifies }) => !notifies),
    unshown: told.filter(
      ({ reading, notifies }) => !notifies && reading.toldAt === undefined
    ),
    silent,
    chaseAt,
    chaseAnswered:
      chasedParty?.answeredAt !== undefined &&
      chasedParty.answeredAt >= (chase?.sentAt ?? 0),
    toAnswered:
      toParties.length > 0 &&
      toParties.every(({ answeredAt }) => answeredAt !== undefined),
    toAnsweredTold:
      toParties.length > 0 &&
      toParties.every(({ answeredToldAt }) => answeredToldAt !== undefined),
  };
}

/**
 * Whether an errand's chaser is due now (core-build, AE126, AE136): its time has come, no chaser
 * line went for that time, the party it goes to has not answered since the send, and they did not
 * send one for that time themselves. Another party's answer never stops it (AE92).
 */
export function errandChaseDue(
  target: ErrandWatchTarget,
  state: MonitorState,
  standing: ErrandStanding,
  now: number
) {
  const at = standing.chaseAt;
  return (
    target.chase !== undefined &&
    at !== undefined &&
    now >= at &&
    (state.reply?.chase?.toldFor ?? 0) < at &&
    !standing.chaseAnswered &&
    (target.chase.sentFor ?? 0) < at
  );
}

/** The line a told reading says, as an alert's hit: typed fields only (AE6). */
export function errandLineHit(
  told: ToldReading,
  standing: ErrandStanding
): Extract<MonitorHit, { kind: "reply" }> {
  const { reading } = told;
  const party = standing.parties.find(
    ({ address }) => address.toLowerCase() === told.party
  );
  return {
    kind: "reply",
    from: reading.who,
    subject: reading.subject,
    count: 1,
    errand: {
      how: reading.kind,
      ref: reading.ref ?? party?.ref,
      // Only a To party's promise moves the chase, so only theirs is said as a time to wait for.
      dueAt: party?.role === "to" ? reading.promisedBy : undefined,
      gist: reading.gist,
      receivedAt: reading.at,
      someoneElse:
        party === undefined && told.from !== "claimed" ? true : undefined,
      claimed:
        told.from === "claimed"
          ? {
              domain:
                registrableDomain(domainOfAddress(reading.from)) ?? "another",
            }
          : undefined,
    },
  };
}

/** The parties placement reads: the target's, each with the newest reference it gave. */
export function placingParties(standing: ErrandStanding): readonly Party[] {
  return standing.parties.map(({ address, role, ref }) => ({
    address,
    role,
    ref,
  }));
}

/**
 * Whether every To party of an errand watch has answered, refused or bounced since it was last
 * asked, by lines that went to the person (ae-decouple, AE95; core-build, AE139): what a chain's
 * watch step reads to move on, so it never runs ahead of a line held for the morning.
 */
export function errandToAnswered(
  target: ErrandWatchTarget,
  state: MonitorState
) {
  return errandStanding(target, state).toAnsweredTold;
}

/**
 * Who an open errand still waits on, for a line that names it (ae-r2, AE61): the first To party
 * that has not answered, refused or bounced, by its domain's name (`Goindigo`, `Booking`).
 * Undefined when none waits, or at an open mailbox, whose domain names nobody.
 */
export function errandAwaited(target: ErrandWatchTarget, state: MonitorState) {
  const party = errandStanding(target, state).parties.find(
    (each) => each.role === "to" && each.answeredAt === undefined
  );
  if (party === undefined) return undefined;
  if (openMailbox(registrableDomain(domainOfAddress(party.address)))) {
    return undefined;
  }
  return partyShown(party);
}

/**
 * Whether the party an errand's chaser goes to has answered, refused or bounced since the send
 * (ae-simplify, AE92): its [Send] sends nothing then. The watch goes on either way. With `of`, the
 * party and send a draft was written for (AE144), which a follow-up may since have moved on from.
 */
export function errandChaseAnswered(
  target: ErrandWatchTarget,
  state: MonitorState,
  of?: { readonly to: string; readonly sentAt?: number | undefined }
) {
  const standing = errandStanding(target, state);
  if (of === undefined) return standing.chaseAnswered;
  const party = standing.parties.find(
    ({ address }) => address.toLowerCase() === of.to.toLowerCase()
  );
  return (
    party?.answeredAt !== undefined && party.answeredAt >= (of.sentAt ?? 0)
  );
}

/** A chaser draft as its line showed it (AE144): bare words, from an earlier build, have no address. */
export function chaserDraftOf(draft: ErrandChaserDraft) {
  return chaserDraftShownSchema.parse(draft);
}

// A follow-up send --------------------------------------------------------------------------------

/** Our Message-IDs a watch keeps (core-build, AE138): the first, which ticket systems answer, and the newest five. */
function oursKept(ours: readonly string[]) {
  const unique = [...new Set(ours)];
  if (unique.length <= 6) return unique;
  return [unique[0] ?? "", ...unique.slice(-5)];
}

/**
 * A later send in an errand's thread, added to its live watch (core-build, AE123, I4): its
 * Message-ID beside ours (the first and the newest five, AE138), its parties merged by address,
 * each one's role from the send with the latest `roleAt` (a CC desk the new send writes To is To,
 * AE118) and `askedAt` moved to the new send, except a To desk the new send only copies, which
 * keeps what it answered; a new party added up to 12. The subject, the send time and the chase are
 * the newest send's, its chase firing at its own time (AE112, AE117), with any time they named,
 * any chaser they sent and a [Send] in hand kept as facts. `sentAt` is the time taken before the
 * mail went, so a reply stamped by the mailbox after it is always after the question (AE135).
 * A send that asks nothing (`asks: false`, core-fix, AE146) adds its Message-ID and any new party,
 * so a reply to it is placed, and asks nobody again: every party's role and `askedAt`, the chase
 * and the errand's own send time stay as they were. Pure, and the same whichever of two sends lands first.
 */
export function errandFollowUp(
  target: ErrandWatchTarget,
  send: {
    readonly messageId: string;
    readonly parties: readonly {
      readonly address: string;
      readonly role: "to" | "cc";
    }[];
    readonly subject?: string | undefined;
    readonly sentAt: number;
    readonly chase?: ReplyTarget["chase"];
    /** False for a send that asks nothing: it only joins (AE146). */
    readonly asks?: boolean | undefined;
  }
): ErrandWatchTarget {
  const { errand } = target;
  const asks = send.asks !== false;
  const newer = asks && send.sentAt >= errand.sentAt;
  const parties = errand.parties.map((party): TargetParty => {
    const sent = send.parties.find(
      ({ address }) => address.toLowerCase() === party.address.toLowerCase()
    );
    // A party it does not name keeps the question it was asked, written out, since the errand's
    // own send time moves to this send; so does every party of a send that asks nothing (AE146).
    if (sent === undefined || !asks) {
      return {
        ...party,
        roleAt: party.roleAt ?? errand.sentAt,
        askedAt: askedAtOf(party, errand),
      };
    }
    const roleAt = party.roleAt ?? errand.sentAt;
    const latest = send.sentAt >= roleAt;
    const role = latest ? sent.role : party.role;
    const copiedOnly = party.role === "to" && sent.role === "cc";
    const askedAt = askedAtOf(party, errand);
    return {
      address: party.address,
      role,
      roleAt: Math.max(roleAt, send.sentAt),
      askedAt: copiedOnly ? askedAt : Math.max(askedAt, send.sentAt),
    };
  });
  const known = new Set(parties.map(({ address }) => address.toLowerCase()));
  for (const sent of send.parties) {
    if (parties.length >= 12) break;
    if (known.has(sent.address.toLowerCase())) continue;
    known.add(sent.address.toLowerCase());
    parties.push({
      address: sent.address,
      role: sent.role,
      roleAt: send.sentAt,
      askedAt: send.sentAt,
    });
  }
  const old = target.chase;
  const fresh = asks ? send.chase : undefined;
  const chase =
    fresh === undefined ||
    (old !== undefined && (old.sentAt ?? 0) > send.sentAt)
      ? old
      : {
          ...fresh,
          namedAt: old?.namedAt,
          sentFor: old?.sentFor,
          sendClaim: old?.sendClaim,
        };
  return {
    ...target,
    chase,
    errand: {
      ours: oursKept([...errand.ours, send.messageId]),
      parties,
      subject: newer ? (send.subject ?? errand.subject) : errand.subject,
      sentAt: asks ? Math.max(errand.sentAt, send.sentAt) : errand.sentAt,
      // The errand's one question is the first send's (er-r56): a follow-up only chases it.
      question: errand.question,
    },
  };
}

// A send that asks something -------------------------------------------------------------------

/** Words that ask for an answer without a question mark. A pre-filter for offering a watch only. */
const askingWords =
  /\b(?:please (?:confirm|advise|let (?:me|us) know|reply|respond|tell|clarify|check|share|send)|let (?:me|us) know|kindly (?:confirm|advise|revert|reply|let)|get back to (?:me|us)|i(?:'d| would) (?:like|appreciate) (?:to know|an answer|a reply|your (?:help|answer|reply|confirmation))|could you|can you|would you|awaiting your (?:reply|response))\b/iu;

/**
 * Whether a mail they send asks something of the people it goes to, read from their own words
 * (lines quoted with ">" left out): a question, or plain words asking for an answer. Only what a
 * watch is offered on; it decides nothing for anyone.
 */
export function asksSomething(body: string) {
  const own = body
    .split(/\r?\n/u)
    .filter((line) => !/^\s*>/u.test(line))
    .join("\n");
  return /\?/u.test(own) || askingWords.test(own);
}
