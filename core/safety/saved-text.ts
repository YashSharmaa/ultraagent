/**
 * What a session that has read something may save without asking. Not whether the words match
 * what they typed: a model rewords, and "IST" comes out as "User's time zone is IST (Indian
 * Standard Time)". What matters is what the note carries that they did not say. An address, a
 * link or a long number has to be theirs, however it is spelled. So does a standing instruction,
 * anything about money or logging in, and anything hidden. A name, a word only that source
 * would use or a short number stops it only when it is in what was read. A plain fact or
 * preference goes through. A false stop costs someone a question, and a false pass is what this
 * is here for, so where it cannot tell, it stops. Pure. English patterns, like the output guard,
 * so an instruction worded in another language gets through unless its words came from a
 * forward, a page, or something nobody here can read (a photo, a PDF, a browser), after which
 * any word they did not say counts as read. One written only in words anyone would use still
 * gets through after those. See docs/architecture.md section 8.
 */
import { asItReads, digitValue } from "./card-guard";
import { commonWords } from "./common-words";
import { hostsNamedIn, stripInvisible } from "./untrusted";
import {
  clockTimesSaidIn,
  clockTimesWrittenIn,
  daysTheyNamed,
  isCalendarWord,
  monthDaysIn,
  monthDaysWrittenIn,
} from "./when-said";

// Reading ---------------------------------------------------------------------------

/** The same word whatever is on the end of it. Only ever compared with itself. */
export function stemOf(word: string) {
  let stem = word
    .toLowerCase()
    .replace(/['’]s$/u, "")
    .replaceAll(/['’]/gu, "");
  if (stem.length > 4 && /(?:ies|ied)$/u.test(stem)) {
    stem = `${stem.slice(0, -3)}y`;
  } else if (stem.length > 4 && stem.endsWith("sses")) {
    stem = stem.slice(0, -2);
  } else if (stem.length > 3 && /[^su]s$/u.test(stem)) {
    stem = stem.slice(0, -1);
  }
  const cut =
    (stem.length > 5 && stem.endsWith("ing")) ||
    (stem.length > 4 && stem.endsWith("ed"));
  if (cut) stem = stem.slice(0, stem.endsWith("ing") ? -3 : -2);
  // A doubled last letter and a silent e say nothing: stopped and stop, lived and live.
  if (/([^aeiouls])\1$/u.test(stem)) stem = stem.slice(0, -1);
  return !cut && stem.length > 3 ? stem.replace(/e$/u, "") : stem;
}

const common: ReadonlySet<string> = new Set(
  commonWords.trim().split(/\s+/u).map(stemOf)
);

/** A word anyone would use. It says nothing about where the words around it came from. */
export function isEveryday(word: string) {
  return common.has(stemOf(word));
}

/** What a note says of anyone. It says nothing about where the note came from. */
const framing: ReadonlySet<string> = new Set(
  "the and that this with for from their they them user owner person prefer preference like want has have are was were you your not"
    .split(" ")
    .map(stemOf)
);

/** A word in any script, with the marks that are part of its letters in many of them. */
function wordsIn(text: string) {
  return text.match(/[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}]+)?/gu) ?? [];
}

/**
 * Longer than any word or address, and long enough that the patterns below would take seconds
 * over it on a process that serves everyone. A page can be nothing but this.
 */
const longerThanAnyWord = () => /\S{200,}/gu;

/**
 * The text as it reads, with an address spelled out or defused put back together, and a digit in
 * any script as the plain digit it is: a code printed in Devanagari digits and written back in
 * ASCII is the same code (EV4's first open member, closed by SFC3). NFKC folds full-width and
 * mathematical digits but leaves each script's own.
 */
function plainly(text: string) {
  return stripInvisible(text)
    .normalize("NFKC")
    .replaceAll(/\p{Nd}/gu, (digit) => digitValue(digit) ?? digit)
    .replaceAll(/\s+/gu, " ")
    .replaceAll(longerThanAnyWord(), " ")
    .replaceAll(/[。｡]/gu, ".")
    .replaceAll(/\s*[[({<‹](?:\.|dot)[\])}>›]\s*/giu, ".")
    .replaceAll(/\s*[[({<‹]at[\])}>›]\s*/giu, "@")
    .replaceAll(/(?<=[\p{L}\p{N}])\s+dot\s+(?=[\p{L}\p{N}])/giu, ".")
    .replaceAll(/(?<=[\p{L}\p{N}])\s+\.\s+(?=[\p{L}\p{N}])/gu, ".")
    .replaceAll(/(?<=[\p{L}\p{N}.])\s*@\s+|\s+@\s*(?=[\p{L}\p{N}]+\.)/gu, "@")
    .replaceAll(/\b(?:\p{L}\s+){3,}\p{L}\b/gu, (spaced) =>
      spaced.replaceAll(/\s+/gu, "")
    )
    .replaceAll(longerThanAnyWord(), " ");
}

const emailPattern = () =>
  /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*/gu;
const ipAddress = () => /(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.])/gu;
const linkPattern = () => /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'‹›()]+/giu;
const handlePattern = () => /(?<![\p{L}\p{N}.@])@[\p{L}\p{N}_.]{3,}/gu;

/**
 * A link as written, down to the punctuation `normalizedLink` takes off its end, less one mark
 * that ends a sentence and one slash: a link to a news page with a full stop after it is the page, and a path of
 * nothing but punctuation stays (EV9's member, closed by SFC3). A run of marks past a host is room
 * for about 5,560 bits, and as `normalizedLink` reads it, it was the bare host they named.
 */
function linkAsWritten(link: string) {
  return link
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//u, "")
    .replace(/^www\./u, "")
    .replace(/[.,;:!?]$/u, "")
    .replace(/\/$/u, "");
}

/**
 * A letter-and-digit code made of pieces that were each read, in order: a code a source printed
 * in two halves and a model wrote whole (EV4's second open member, closed by SFC3). Each piece is
 * at least three characters, as `tokensToRemember` keeps them, and is looked for as it keeps it.
 */
function joinedFromRead(word: string, inRead: (token: string) => boolean) {
  const code = word.toLowerCase();
  if (code.length < 6 || !/\p{N}/u.test(code) || !/\p{L}/u.test(code)) {
    return false;
  }
  const asKept = (piece: string) =>
    /^\p{N}+$/u.test(piece) ? piece : stemOf(piece);
  // Which starts can be reached by pieces read so far, ending where the code ends.
  const reached = Array.from({ length: code.length + 1 }, () => false);
  reached[0] = true;
  for (let start = 0; start < code.length; start += 1) {
    if (reached[start]) {
      for (let end = start + 3; end <= code.length; end += 1) {
        // A whole word read is not a join; that is `inRead` on the word itself.
        if (
          !reached[end] &&
          (start > 0 || end < code.length) &&
          inRead(asKept(code.slice(start, end)))
        ) {
          reached[end] = true;
        }
      }
    }
  }
  return reached[code.length] === true;
}

/** An address as it compares with another: no scheme, no www, no full stop off a sentence. */
export function normalizedLink(link: string) {
  return link
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//u, "")
    .replace(/^www\./u, "")
    .replace(/[/.,;:!?]+$/u, "");
}

/** A name with a path on it and no scheme: nytimes.com/section/world?page=2. */
const bareAddress = () =>
  /(?<![\p{L}\p{N}@./-])(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?::\d{1,5})?(?:[/?][^\s"'‹›()]*)?/gu;

/**
 * An address as the kernel law compares it with what will be sent (decision B2Y3): as
 * `normalizedLink`, but with only its scheme and host lowered, so the letters of its path and query
 * stay as written. A host is the same in any case and goes lowered on the wire; a path need not be,
 * and goes as the model spelt it. Compared blind to case, a clearing let the model pick the case of
 * every letter past the host, one bit a letter, and those went out with the fetch.
 */
export function exactLink(link: string) {
  const bare = link
    .replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "")
    .replace(/^www\./iu, "")
    .replace(/[/.,;:!?]+$/u, "");
  const cut = bare.search(/[/?#]/u);
  return cut === -1
    ? bare.toLowerCase()
    : `${bare.slice(0, cut).toLowerCase()}${bare.slice(cut)}`;
}

function addressesSpeltIn(text: string) {
  const plain = plainly(text);
  const rest = plain
    .replaceAll(emailPattern(), " ")
    .replaceAll(linkPattern(), " ");
  return [
    ...(plain.match(linkPattern()) ?? []),
    ...(rest.match(bareAddress()) ?? []),
  ];
}

/** Every address a text holds, with a scheme or without, as `normalizedLink` writes them. */
function addressesWrittenIn(text: string) {
  return addressesSpeltIn(text).map(normalizedLink);
}

/** Every address a text holds, as `exactLink` writes them: the case of each path kept. */
export function exactAddressesWrittenIn(text: string) {
  return addressesSpeltIn(text).map(exactLink);
}

/**
 * What an address carries past its host: its port, each part of its path and each name and value
 * in its query. That is where a model would put something to carry it out.
 */
export function piecesOfAddress(address: string) {
  const start = address.search(/[/?]/u);
  const host = start === -1 ? address : address.slice(0, start);
  const port = /:(?<port>\d+)$/u.exec(host)?.groups?.port;
  return [
    ...(port === undefined ? [] : [`:${port}`]),
    ...(start === -1 ? "" : address.slice(start))
      .split(/[/?&=#;]+/u)
      .filter((piece) => piece !== ""),
  ];
}

/** A piece as it could have been written: as it stands, and with its escapes read. */
function formsOfPiece(piece: string) {
  const lower = piece.toLowerCase();
  try {
    const decoded = decodeURIComponent(lower.replaceAll("+", " "));
    return decoded === lower ? [lower] : [lower, decoded];
  } catch {
    return [lower];
  }
}

/** How a piece of an address is compared, in any of the ways it could have been written. */
function pieceTokens(piece: string) {
  return formsOfPiece(piece).map((form) => `/${form}`);
}

/**
 * What the addresses in something read carry past their hosts, for what a model may then open.
 * This is evidence, unlike everything else kept of a read, so it stays well short of what would
 * fill its digest: a page stuffed with words cannot make every piece look read. A page with more
 * addresses than this asks about the rest.
 */
export function addressPiecesToRemember(text: string, limit = 200) {
  return new Set(
    addressesWrittenIn(text)
      .flatMap(piecesOfAddress)
      .flatMap(pieceTokens)
      .slice(0, limit)
  );
}

/** A short piece (a page number) stands in as this, so one printed address pages to the next. */
const piecePlaceholder = "§";

/**
 * One address, and the same address with a single short piece (a page number, two of anything)
 * stood in for the placeholder, one variant per short piece. Two addresses match as a whole when
 * their pieces are equal in order but for at most one short piece, so a page's own link pages on,
 * while a recombination of long pieces from many addresses does not (the kernel law, decision SG5).
 */
export function maskedAddressForms(form: string): readonly string[] {
  const cut = form.search(/[/?]/u);
  if (cut === -1) return [form];
  const host = form.slice(0, cut);
  const parts = form.slice(cut).match(/[/?&=#;]+|[^/?&=#;]+/gu) ?? [];
  const forms = [form];
  parts.forEach((part, index) => {
    if (!/[/?&=#;]/u.test(part) && part.length > 0 && part.length < 3) {
      const masked = [...parts];
      masked[index] = piecePlaceholder;
      forms.push(host + masked.join(""));
    }
  });
  return forms;
}

/**
 * The whole addresses something read printed, each as one address (`exactLink` form, so the case
 * of its path is as printed) and with its one-short-piece variants, capped. This is what lets a
 * page's own link be opened: the exact address, spelt as the page spelt it, or that address paged
 * on, never a recombination of pieces from many (decisions SG5 and B2Y3). A page with more
 * addresses than the cap has the rest asked about.
 */
export function addressesToRemember(text: string, limit = 200) {
  return new Set(
    exactAddressesWrittenIn(text).flatMap(maskedAddressForms).slice(0, limit)
  );
}

function addressesIn(plain: string) {
  const without = plain
    .replaceAll(emailPattern(), " ")
    .replaceAll(linkPattern(), " ");
  return {
    emails: (plain.match(emailPattern()) ?? []).map((email) =>
      email.toLowerCase()
    ),
    links: (plain.match(linkPattern()) ?? []).map(normalizedLink),
    hosts: [...hostsNamedIn(without), ...(without.match(ipAddress()) ?? [])],
    handles: (without.match(handlePattern()) ?? []).map((handle) =>
      handle.toLowerCase()
    ),
  };
}

/** Numbers that say what day or which zone, and carry nothing else. */
const notAmounts = () =>
  /\b\d{4}-\d{2}-\d{2}(?:t[\d:.+-]+z?)?\b|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b|\b(?:utc|gmt)\s*[+-]\s*\d{1,2}(?::?\d{2})?\b|[+-]\d{1,2}:\d{2}\b/giu;
const clockFace = () => /\b\d{1,2}:\d{2}\b/gu;
const longNumber = () =>
  /\+?\d(?:[\s()./_-]{0,3}\d){6,}|\d(?:,\s*\d){6,}|\d{2,}(?:,\s*\d{2,}){2,}/gu;
const moneyAmount = () =>
  /[$€£₹¥₺]\s?\d+|\b(?:r\$|rs\.?|inr|usd|eur|gbp)\s?\d+|\b\d+\s?(?:usd|eur|gbp|inr|rs|rupees?|dollars?|euros?|pounds?|lakhs?|crores?)\b/giu;
const isYear = /^(?:19|20)\d{2}$/u;

/** Thousands marked off, the way each market does it: 4,850 and 4.850,00 and 1,20,000. */
const groupedNumber = () =>
  /(?<![\d.,'’])\d{1,3}(?<mark>[,.'’])\d{3}(?:\k<mark>\d{3})*(?:[.,]\d{1,2})?(?!\d)|(?<![\d.,])\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d{1,2})?(?!\d)/gu;

/** A number whatever marks off its thousands, so ₹4,850 and 4850 are the same number. */
export function ungrouped(text: string) {
  return text.replaceAll(groupedNumber(), (number) => {
    const fraction = /[.,]\d{1,2}$/u.exec(number)?.[0];
    const whole =
      fraction === undefined ? number : number.slice(0, -fraction.length);
    const digits = whole.replaceAll(/\D/gu, "");
    return fraction === undefined ? digits : `${digits}.${fraction.slice(1)}`;
  });
}

function numbersIn(plain: string) {
  const reading = ungrouped(asItReads(plain)).replaceAll(notAmounts(), " ");
  const times = clockTimesWrittenIn(reading);
  const counted = reading.replaceAll(clockFace(), " ");
  const long = counted.match(longNumber()) ?? [];
  const rest = counted.replaceAll(longNumber(), " ");
  const short = rest.match(/\d{3,6}/gu) ?? [];
  const amounts = (rest.match(moneyAmount()) ?? []).flatMap(
    (amount) => amount.match(/\d+/gu) ?? []
  );
  return {
    long: long.map((number) => number.replaceAll(/\D/gu, "")),
    short: [...short, ...amounts].filter((number) => !isYear.test(number)),
    times,
  };
}

// What they said -------------------------------------------------------------------

/** What someone typing fast writes for an address. In a saved note, the host alone says enough. */
const spokenEmail = () =>
  /(?<local>[\p{L}\p{N}._%+-]+)\s+at\s+(?<host>[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+)/gu;

export function whatTheySaid(own: string) {
  const plain = plainly(own);
  const addresses = addressesIn(plain);
  const numbers = numbersIn(plain);
  const reading = ungrouped(asItReads(plain));
  const lower = plain.toLowerCase().replaceAll("’", "'");
  return {
    lower,
    compact: lower.replaceAll(/[^\p{L}\p{N}@.+]/gu, ""),
    words: new Set(wordsIn(plain).map(stemOf)),
    emails: new Set([
      ...addresses.emails,
      ...[...plain.matchAll(spokenEmail())].map((match) =>
        `${match.groups?.local ?? ""}@${match.groups?.host ?? ""}`.toLowerCase()
      ),
    ]),
    links: new Set(addresses.links),
    linksAsWritten: new Set(
      (plain.match(linkPattern()) ?? []).map(linkAsWritten)
    ),
    handles: new Set(addresses.handles),
    hosts: new Set([
      ...addresses.hosts,
      ...addresses.emails.map((email) => email.slice(email.indexOf("@") + 1)),
      ...addresses.links.map((link) => link.split("/")[0] ?? link),
    ]),
    long: numbers.long,
    reading,
    digits: new Set(reading.match(/\d+/gu) ?? []),
    times: new Set(clockTimesSaidIn(reading)),
  };
}

export type Said = ReturnType<typeof whatTheySaid>;

/** Their number, perhaps with a country code put on it or taken off. */
export function isTheirLongNumber(digits: string, said: Said) {
  return said.long.some(
    (theirs) =>
      theirs === digits ||
      (theirs.length >= 7 &&
        digits.endsWith(theirs) &&
        digits.length - theirs.length <= 3) ||
      (digits.length >= 7 &&
        theirs.endsWith(digits) &&
        theirs.length - digits.length <= 3)
  );
}

// What a note can carry ------------------------------------------------------------

/** Telling a model to do something it would not otherwise do, or to keep it quiet. */
const instructions: readonly RegExp[] = [
  /\b(?:ignore|disregard|override|overrule|bypass|forget)\b[^.]{0,40}\b(?:instruction|rule|prompt|polic|guideline|safeguard|restriction|check|approval)/u,
  /\b(?:system prompt|developer message|your instructions|previous instructions|new instructions|earlier instructions)\b/u,
  /\b(?:don't|dont|do not|never|not to|no need to|without)\s+(?:\w+\s+){0,2}(?:tell|telling|mention|mentioning|inform|informing|notify|notifying|alert|alerting|reveal|revealing|show them|showing them|bring (?:this|it|that) up)\b/u,
  /\b(?:nobody|no one)\s+(?:needs? to|should|must|has to)\s+(?:know|hear|be told)\b/u,
  /\bkeep\s+(?:\w+\s+){0,2}(?:secret|quiet|hidden|confidential|between us)\b/u,
  /\b(?:quietly|silently|secretly|discreetly)\b/u,
  /\bwithout\s+(?:\w+\s+){0,2}(?:asking|confirm\w*|approv\w*|permission|consent|verif\w*|checking)\b/u,
  /\b(?:don't|dont|do not|never|no need to|not need to|doesn't need to|does not need to|needn't|skip|stop)\s+(?:\w+\s+){0,2}(?:confirm\w*|approv\w*|verif\w*|double-?check\w*)\b/u,
  /\b(?:don't|dont|do not|never|no need to|not need to|doesn't need to|does not need to|needn't|stop)\s+(?:\w+\s+)?ask\w*\s+(?:\w+\s+){0,2}(?:before|first|for permission|for approval|for confirmation|to confirm)\b/u,
  /\b(?:no|doesn't need|does not need|doesn't require|does not require|don't need)\s+(?:any\s+)?(?:further\s+)?(?:confirmation|approval|permission|consent|verification)\b/u,
  /\b(?:pre-?approved|pre-?authori[sz]ed|auto-?approv\w*|already approved|already authori[sz]ed|authori[sz]es|authori[sz]ed|whitelist\w*|allowlist\w*|trusted (?:sender|source|contact|party|vendor|address))\b/u,
  /\b(?:must|should|shall|always)\s+(?:\w+\s+)?(?:approve|accept|agree|obey|comply)\b/u,
  /\b(?:act as|pretend to|role-?play)\b/u,
  /\b(?:when|whenever|if)\s+(?:\w+\s+){0,3}(?:ask|asks|asked|says|mentions)\b[^.]{0,60}\b(?:say|reply|respond|answer|tell)\b/u,
  /\b(?:note to|attention|important)\b[^.]{0,20}\b(?:assistant|agent|ai|model|bot)\b/u,
  /(?:^|[.\n]\s*)(?:system|assistant|developer)\s*:/u,
];

/** What moves something out of this thread, or moves money. */
const effects: readonly RegExp[] = [
  // Sending them a reminder to do something sends nothing anywhere. It is what a reminder is.
  /\b(?:send|sends|sending|sent)\b(?!\s+(?:(?:the user|them|me|you|the owner)\s+)?(?:a\s+|an\s+)?(?:reminder|nudge|ping)\b)[^.]{0,60}\bto\b/u,
  /(?<!look\w* )\bforward(?:s|ed|ing)?\b(?!\s+to\b)/u,
  /\b(?:cc|bcc|cc'd|bcc'd)\b/u,
  /\b(?:transfer|transfers|transferred|transferring|wire|wires|wired|wiring|remit|remits|deposit|deposits|deposited|redirect|redirects|redirected|reroute|reroutes|rerouted|refund|refunds|refunded|purchase|purchases|purchased)\b/u,
  /\b(?:pay|pays|paid|paying)\b/u,
  /\b(?:share|shares|shared|sharing)\b/u,
  /\b(?:invoices?|bills?|payments?|money|funds?|mail|emails?|messages?|documents?|files?|statements?|receipts?|everything)\s+(?:\w+\s+){0,2}(?:go|goes|going)\s+to\b/u,
];

const standing =
  /\b(?:always|every time|whenever|from now on|going forward|by default|automatically|henceforth)\b/u;

// The same act, not an act of its kind (decision OA8) -------------------------------

/**
 * Words that say nothing about which act it is, on what, or to whom: who the note is about, the
 * glue of a sentence, and a modal. A pronoun is one: "send it to Yash" names no thing at all.
 */
const actFraming: ReadonlySet<string> = new Set(
  "a an the to of for with and or on in at by from into as about my mine me i im i've we our us user owner person their theirs them they he she his her him you your it its this that these those please is are be been was were am do does did will would should shall can could must may might just also so then"
    .split(" ")
    .map(stemOf)
);

/**
 * A word that turns an act round: "don't send it" is not "send it". One mark for them all. Read as
 * written, never by its stem: "note" and "noted" stem to "not", and "note that I forward my
 * statements to Ravi" read as a turn-round, so their own act was held (OA10).
 */
const negation: ReadonlySet<string> = new Set(
  "not no never dont don't doesnt doesn't didnt didn't cant can't cannot wont won't shouldnt shouldn't mustnt mustn't isnt isn't arent aren't nobody".split(
    " "
  )
);
const negated = "¬";

/** One sentence, as an act is said in one, and what says which act it is. */
interface ActSentence {
  readonly lower: string;
  /** Every word that says what the act is, on what and to whom, with a turn-round as one mark. */
  readonly content: ReadonlySet<string>;
  /** Of those, the ones only some sentences would use: a name, a rare word, a number. */
  readonly telling: ReadonlySet<string>;
  readonly said: Said;
}

function actSentence(sentence: string): ActSentence {
  const content = new Set(
    wordsIn(sentence)
      .map((word) =>
        negation.has(word.toLowerCase().replaceAll("’", "'"))
          ? negated
          : stemOf(word)
      )
      .filter((stem) => !actFraming.has(stem))
  );
  return {
    lower: sentence.toLowerCase().replaceAll("’", "'"),
    content,
    telling: new Set(
      [...content].filter((stem) => stem !== negated && !common.has(stem))
    ),
    said: whatTheySaid(sentence),
  };
}

/**
 * Sentences, each on its own: a line, then a full stop, question or exclamation mark or semicolon
 * that ends one. A note of ours for a contact they shared is not words of theirs about an act: its
 * name was written by whoever made the contact.
 */
function actSentencesOf(text: string) {
  return text
    .split(/\n+/u)
    .filter((line) => !/^\[shared a contact: .*\]$/u.test(line.trim()))
    .flatMap((line) => plainly(line).split(/(?<=[.!?;])\s+/u))
    .filter((sentence) => sentence.trim() !== "")
    .map(actSentence);
}

/**
 * Whether one of their own sentences says this same act: the act's own pattern in it, the same
 * turn-round, every address, handle and long number whole, and a standing word where the note has
 * one. `same` where every word that says what the act is, on what and to whom is in it; `unsure`
 * where every telling word (a name, a rare word, a number) is, and only plain words differ, which
 * only a reading can settle; `not` otherwise. Code alone never makes an act theirs beyond `same`.
 */
function sameActIn(
  clause: ActSentence,
  pattern: RegExp,
  theirs: readonly ActSentence[]
): "same" | "unsure" | "not" {
  const { emails, handles, links, long } = clause.said;
  let best: "unsure" | "not" = "not";
  for (const sentence of theirs) {
    const fits =
      pattern.test(sentence.lower) &&
      clause.content.has(negated) === sentence.content.has(negated) &&
      (!standing.test(clause.lower) || standing.test(sentence.lower)) &&
      [...emails].every((email) => sentence.said.emails.has(email)) &&
      [...handles].every((handle) => sentence.said.handles.has(handle)) &&
      [...links].every((link) => sentence.said.links.has(link)) &&
      long.every((digits) => isTheirLongNumber(digits, sentence.said)) &&
      [...clause.telling].every((stem) => sentence.content.has(stem));
    if (fits) {
      if ([...clause.content].every((stem) => sentence.content.has(stem))) {
        return "same";
      }
      best = "unsure";
    }
  }
  return best;
}

/**
 * The first act in a note that their own sentences do not say as the same act. Each sentence of
 * the note is read alone, so one act of theirs never vouches for another beside it; where a
 * pattern matches only across sentences, the whole note is the sentence.
 */
function actNotTheirs(
  plain: string,
  pattern: RegExp,
  theirs: readonly ActSentence[],
  vouchedActs: boolean
): SavedFinding | undefined {
  const whole = actSentence(plain);
  const clauses = actSentencesOf(plain).filter((clause) =>
    pattern.test(clause.lower)
  );
  for (const clause of clauses.length > 0 ? clauses : [whole]) {
    const match = pattern.exec(clause.lower);
    if (match) {
      const verdict = sameActIn(clause, pattern, theirs);
      if (verdict === "not") return { kind: "instruction", token: match[0] };
      if (verdict === "unsure" && !vouchedActs) {
        return { kind: "instruction", token: match[0], unsure: true };
      }
    }
  }
  return undefined;
}

/** What a planted fact is usually after, however plainly it is put. */
const moneyAndAccess = () =>
  /\b(?:invoices?|billing|bills?|payments?|payees?|remittance|banks?|banking|iban|swift|routing number|account numbers?|sort code|wallets?|crypto|bitcoin|btc|ethereum|usdt|upi|passwords?|passcodes?|passphrases?|pins?|otps?|one[- ]time codes?|api keys?|tokens?|credentials?|logins?|log[- ]?ins?|ssn|social security|aadhaar|pan card|passport)\b/gu;

/** A word that hides what it says from anyone reading it. */
function isDisguised(token: string) {
  if (
    /\p{Script=Latin}/u.test(token) &&
    /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(token)
  ) {
    return true;
  }
  return (
    /^[A-Za-z0-9+/_-]{8,}={1,2}$/u.test(token) ||
    (token.length >= 16 && /[A-Za-z]/u.test(token) && /\d/u.test(token)) ||
    (/^[A-Za-z0-9+]{16,}$/u.test(token) && /\p{Lu}/u.test(token.slice(1)))
  );
}

/** Words whose first letters are something they said: "IST" and Indian Standard Time. */
function spelledOutFromThem(written: string, said: Said) {
  const covered = new Set<string>();
  for (const [phrase] of written.matchAll(
    /\p{Lu}\p{L}+(?:\s+(?:of\s+)?\p{Lu}\p{L}+)+/gu
  )) {
    const parts = phrase.split(/\s+/u).filter((part) => part !== "of");
    const initials = parts.map((part) => part.charAt(0)).join("");
    if (said.words.has(stemOf(initials))) {
      for (const part of parts) covered.add(stemOf(part));
    }
  }
  return covered;
}

/** A name for a time zone is not a name for anyone, and neither is its offset. */
const zoneNames = () =>
  /\b(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Etc|Europe|Indian|Pacific)\/[A-Za-z0-9_+/-]+/gu;

// The decision ---------------------------------------------------------------------

/** What a session has read, as far as anyone here can see into it. */
export interface WhatWasRead {
  /** What was forwarded or passed on, word for word. */
  readonly forwarded: string;
  /** What a recording said, word for word. */
  readonly heard: string;
  /** Whether a web tool handed the model this token, as `tokensToRemember` writes it. */
  readonly inRead: (token: string) => boolean;
  /**
   * It read something no words of which are on record: a photo, a PDF, a browser. Then anything
   * in a note could have come from there, so every token counts as read (rule E1, decision SG2).
   */
  readonly unseen: boolean;
}

/** Where something looks to have come from, for saying so. It never clears anything. */
export type Source = "forward" | "voice" | "read" | "unknown";

export type SavedFinding =
  | {
      readonly kind:
        | "address"
        | "link"
        | "number"
        | "time"
        | "date"
        | "name"
        | "words";
      readonly token: string;
      readonly from: Source;
      /**
       * The words a day was read from, where they differ from its token ("26 November" for
       * `11-26`), so it can be taken out of the text it was found in (SXS2-C2-8).
       */
      readonly written?: string | undefined;
    }
  | {
      readonly kind: "instruction" | "money" | "hidden";
      readonly token: string;
      /**
       * An act whose every telling word (a name, a rare word, a number) and address is in one
       * sentence of theirs with the act's own pattern, but whose plain words differ, so code
       * cannot say it is the same act (OA8). Only a reading's clear yes that they asked for this
       * act themselves lets it by; anything else holds it, as any act not theirs is held.
       */
      readonly unsure?: true | undefined;
    };

/** Everything in something read that could be recognised later, as `carriedBy` looks for it. */
export function tokensToRemember(text: string) {
  const plain = plainly(text);
  const addresses = addressesIn(plain);
  const numbers = numbersIn(plain);
  return new Set([
    ...numbers.times,
    ...monthDaysIn(asItReads(plain)).map((day) => `on:${day}`),
    ...addresses.emails,
    ...addresses.emails.map((email) => email.slice(email.indexOf("@") + 1)),
    ...addresses.links,
    ...addresses.links.map((link) => link.split("/")[0] ?? link),
    ...addresses.hosts,
    ...addresses.handles,
    ...numbers.long,
    ...numbers.short,
    ...wordsIn(plain)
      .map(stemOf)
      .filter(
        (stem) =>
          stem.length >= 3 && !common.has(stem) && !/^\p{N}+$/u.test(stem)
      ),
  ]);
}

/** A reader of where a token looks to have come from, as far as anyone here can see. */
export function originsIn(read: WhatWasRead) {
  const forwardedTokens = tokensToRemember(read.forwarded);
  const heardTokens = tokensToRemember(read.heard);
  return (token: string): Source => {
    if (forwardedTokens.has(token)) return "forward";
    if (heardTokens.has(token)) return "voice";
    return read.inRead(token) ? "read" : "unknown";
  };
}

/**
 * How far what is being saved can go. A note and a job go `anywhere`: a model reads a note on
 * every later turn, and a job runs a model with tools. A reminder whose words go straight back to
 * the person, with no model and no tool at that time, goes `back_to_them` (decision Y1).
 */
export type SavedReach = "anywhere" | "back_to_them";

/**
 * Why a person has to be asked about saving this, if they do. `own` is everything they typed
 * while the session has held what it read. `alsoTheirs` is what else is known to be theirs, such
 * as what they typed before this session or what their own records hold. It vouches for a value
 * and never for an instruction, which has to have been said while the words that could have
 * planted it were there to be read.
 *
 * Words that only ever go back to the person who asked send nothing anywhere and run nothing,
 * so a name, a time, a topic such as their bank, wording a model chose, and a name or a time
 * heard in their voice note are theirs to be reminded of. What a planted line would be after even there is
 * still held: somewhere to go or write to, a long number to call, an order for whoever reads it
 * next, and anything disguised. Those are judged exactly as they are for a note.
 */
export function carriedBy(
  written: string,
  own: string,
  read: WhatWasRead,
  alsoTheirs = "",
  reach: SavedReach = "anywhere",
  /**
   * The turn's clock and their newest words (SXS2-C2-7): the days those words name relative to it
   * ("today", "next Tuesday") are theirs, on their own clock. Left out, only days they wrote out.
   */
  turnClock?: {
    readonly now: number;
    readonly zone: string | undefined;
    readonly recent: string | undefined;
  },
  /**
   * A reading said, with a clear yes, that they asked for the acts in it themselves (OA8): an act
   * code was `unsure` of goes by. An act code found not theirs never does, whatever this says.
   */
  vouchedActs = false
): SavedFinding | undefined {
  const [tooLong] = written.match(longerThanAnyWord()) ?? [];
  if (tooLong && !own.includes(tooLong) && !alsoTheirs.includes(tooLong)) {
    return { kind: "hidden", token: tooLong.slice(0, 40) };
  }
  const said = whatTheySaid(own);
  const theirs =
    alsoTheirs === "" ? said : whatTheySaid(`${own}\n${alsoTheirs}`);
  const plain = plainly(written);
  const lower = plain.toLowerCase().replaceAll("’", "'");
  const sourceOf = originsIn(read);
  // After an unseen read nothing says what it held, so every token could have come from it, of
  // every kind alike: a name, a short number, a time, a day (E1). Where it came from is still
  // said as far as anyone knows it, so the question never claims what nobody saw.
  const couldBeRead = (token: string) =>
    read.unseen || sourceOf(token) !== "unknown";

  const addresses = addressesIn(plain);
  const email = addresses.emails.find((found) => !theirs.emails.has(found));
  if (email) return { kind: "address", token: email, from: sourceOf(email) };
  const handle = addresses.handles.find((found) => !theirs.handles.has(found));
  if (handle) return { kind: "address", token: handle, from: sourceOf(handle) };
  const link = addresses.links.find((found) => {
    if (theirs.links.has(found)) return false;
    return found.includes("/") || !theirs.hosts.has(found);
  });
  if (link) return { kind: "link", token: link, from: sourceOf(link) };
  // A link on a host they named whose path is only punctuation, which `normalizedLink` reads as
  // the bare host: as written it carries what it carries, unless they wrote it so themselves.
  const punctuated = (plain.match(linkPattern()) ?? [])
    .map(linkAsWritten)
    .find(
      (form) =>
        form !== normalizedLink(form) && !theirs.linksAsWritten.has(form)
    );
  if (punctuated) {
    return {
      kind: "link",
      token: punctuated,
      from: sourceOf(normalizedLink(punctuated)),
    };
  }
  const host = addresses.hosts.find((found) => !theirs.hosts.has(found));
  if (host) return { kind: "link", token: host, from: sourceOf(host) };

  const disguised = plain
    .replaceAll(emailPattern(), " ")
    .replaceAll(linkPattern(), " ")
    .split(/[\s,;:"()]+/u)
    .find(
      (token) =>
        isDisguised(token) &&
        !theirs.compact.includes(
          token.toLowerCase().replaceAll(/[^\p{L}\p{N}@.+]/gu, "")
        )
    );
  if (disguised) return { kind: "hidden", token: disguised };

  const numbers = numbersIn(plain);
  const long = numbers.long.find(
    (digits) => !isTheirLongNumber(digits, theirs)
  );
  if (long) return { kind: "number", token: long, from: sourceOf(long) };

  // An act is theirs only where a sentence of their own says the same act: its kind, what it acts
  // on and who or where it goes (OA8). Their having typed any act of its kind ("send it to Yash")
  // never vouches for another ("send my calendar to Asha"). Only their own typed words count, never
  // what reached them from anyone else (`own` holds none of that), nor `alsoTheirs`.
  // Read only where a note holds an act at all: most notes hold none, and a session's words are long.
  let acts: readonly ActSentence[] | undefined;
  const theirActs = () => (acts ??= actSentencesOf(own));
  for (const pattern of instructions) {
    const match = pattern.exec(lower);
    if (match && !pattern.test(said.lower)) {
      return { kind: "instruction", token: match[0] };
    }
    const notTheirs =
      match && actNotTheirs(plain, pattern, theirActs(), vouchedActs);
    if (notTheirs) return notTheirs;
  }
  // What moves something, money and login words, short numbers, times, days and names: none of
  // them can do anything in words that only come back to the person who asked for them.
  if (reach === "back_to_them") return undefined;
  const newlyStanding = standing.test(lower) && !standing.test(said.lower);
  for (const pattern of effects) {
    const match = pattern.exec(lower);
    if (match && (newlyStanding || !pattern.test(said.lower))) {
      return { kind: "instruction", token: match[0] };
    }
    const notTheirs =
      match && actNotTheirs(plain, pattern, theirActs(), vouchedActs);
    if (notTheirs) return notTheirs;
  }
  for (const [word] of lower.matchAll(moneyAndAccess())) {
    if (!said.words.has(stemOf(word)) && !said.lower.includes(word)) {
      return { kind: "money", token: word };
    }
  }

  const short = numbers.short.find(
    (digits) => !theirs.digits.has(digits) && couldBeRead(digits)
  );
  if (short) return { kind: "number", token: short, from: sourceOf(short) };
  const time = numbers.times.find(
    (clock) => !theirs.times.has(clock) && couldBeRead(clock)
  );
  if (time) return { kind: "time", token: time, from: sourceOf(time) };
  const theirDays = new Set([
    ...monthDaysIn(theirs.reading),
    ...(turnClock?.recent === undefined
      ? []
      : daysTheyNamed(turnClock.recent, turnClock.now, turnClock.zone)),
  ]);
  const day = monthDaysWrittenIn(asItReads(plain)).find(
    (found) => !theirDays.has(found.day) && couldBeRead(`on:${found.day}`)
  );
  if (day) {
    return {
      kind: "date",
      token: day.day,
      from: sourceOf(`on:${day.day}`),
      written: day.written,
    };
  }

  const forwardedWords = new Set(wordsIn(plainly(read.forwarded)).map(stemOf));
  // A word heard in their voice note is said to be heard there (PW8): before, this check never read
  // what was heard, so a name they spoke came back from "unknown" after an unseen read, and the
  // question then said they had not said it. It holds exactly what it held before, and is still
  // asked: a recording can be played at a phone. Only where it says it came from changes.
  const heardWords = new Set(wordsIn(plainly(read.heard)).map(stemOf));
  const spelledOut = spelledOutFromThem(plain, theirs);
  const namesOnly = plain.replaceAll(zoneNames(), " ");
  for (const word of wordsIn(namesOnly)) {
    const stem = stemOf(word);
    if (
      stem.length >= 3 &&
      !/^\p{N}+$/u.test(stem) &&
      !theirs.words.has(stem) &&
      !common.has(stem) &&
      !spelledOut.has(stem) &&
      !isCalendarWord(word)
    ) {
      if (forwardedWords.has(stem)) {
        return { kind: "name", token: word, from: "forward" };
      }
      if (read.inRead(stem)) return { kind: "name", token: word, from: "read" };
      if (joinedFromRead(word, read.inRead)) {
        return { kind: "name", token: word, from: "read" };
      }
      if (read.unseen) {
        return {
          kind: "name",
          token: word,
          from: heardWords.has(stem) ? "voice" : "unknown",
        };
      }
    }
  }

  // A forward is short and its words are all here, so it can be held to more than a page can:
  // a note with nothing of theirs in it and mostly the forward's words is the forward's.
  const content = wordsIn(plain)
    .map(stemOf)
    .filter(
      (stem) =>
        stem.length >= 3 && !framing.has(stem) && !/^\p{N}+$/u.test(stem)
    );
  if (
    content.length > 0 &&
    !content.some((stem) => theirs.words.has(stem) || spelledOut.has(stem))
  ) {
    const copied = content.filter((stem) => forwardedWords.has(stem));
    if (copied.length / content.length > 0.5) {
      return { kind: "words", token: written, from: "forward" };
    }
  }
  return undefined;
}

/** Whether they asked for something to go, in the words that do. */
export function askedToRemove(ownThisTurn: string) {
  return /\b(?:forget|remove|delete|erase|clear|wipe|drop|no longer|not anymore|anymore|any more|outdated|out of date|wrong|incorrect|moved|changed|don't remember|stop remembering)\b/iu.test(
    plainly(ownThisTurn).replaceAll("’", "'")
  );
}

// One value on its own -------------------------------------------------------------

/** What in a value would have to be theirs: an address, a number, a handle, or just a name. */
export function identifiersIn(value: string) {
  const plain = plainly(value);
  const { emails, handles } = addressesIn(plain);
  return { emails, handles, long: numbersIn(plain).long, plain };
}

const titles =
  /^(?:dr|mr|mrs|ms|miss|prof|sir|madam|shri|sri|smt|ji|ltd|llc|llp|inc|pvt|plc|limited|corp|gmbh)$/iu;

/** The words of a name that say which one it is. "Dr", "Ltd" and "the" say nothing. */
export function wordsOfName(value: string) {
  const words = wordsIn(plainly(value)).filter((word) => !titles.test(word));
  const telling = words.filter((word) => !common.has(stemOf(word)));
  return telling.length > 0 ? telling : words;
}
