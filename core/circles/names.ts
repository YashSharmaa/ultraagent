/**
 * Names people are found by (people messaging, PX2; review A6): "@yash". A name is ASCII after NFKC,
 * so a letter from another script that looks like a Latin one is refused outright, and its
 * skeleton (look-alike digits and letter pairs folded, dots and underscores dropped) is unique, so
 * "ya.sh", "yash_" and "rnike" can never stand beside "yash" and "mike". Words a lure would borrow
 * are refused in any part of a name, and a brand anywhere in it. The reserved list is a pre-filter;
 * uniqueness by skeleton is the structural check. Also the card-name filter circles already used
 * (`lureWords`, `safeName`), so cards and names share one list. Pure.
 */

/** Words a lure would borrow, so "SBI Bank asks to add you" is never on a card (as invites, A7). */
const lureWords =
  /^(?:bank|police|government|govt|admin|support|official|security|team|agent|paytm|hdfc|icici|sbi|amazon|flipkart|google|apple|whatsapp|telegram|microsoft|irs|ato|uidai|aadhaar)$/iu;

/**
 * A name fit for a card or a line's header, or nothing when it could pass for a bank, a brand, a
 * role, us or someone's assistant (PXY1). A person's own first name goes on every card and, once
 * they connect, every line they send ("↪ Yash:"), so it is read by the handle's rules: every lure
 * word as the whole name or any part of it ("HDFCBank", "SBIcare", "Westpac", "System",
 * "Assistant"), the extra words the caller adds (the product's name), and no name that mixes Latin
 * letters with another script's ("НDFC" with a Cyrillic "Н"). A refused name is shown as nobody's,
 * and the caller falls back to the handle or "Someone".
 */
export function safeName(
  name: string | undefined,
  extraReserved: readonly string[] = []
) {
  if (name === undefined || lureWords.test(name)) return undefined;
  return nameReadsAsOther(name, extraReserved) ? undefined : name;
}

/**
 * Plain words a group is called by ("Goa team", "All hands", "Family care"), which a handle may not
 * hold but a group's name may, beside anything: they are not reserved words in a group's name.
 * "Team" alone stays a group's name too: it is the tool's own example, and the card names who added
 * them beside it.
 */
const plainGroupWords: ReadonlySet<string> = new Set([
  "team",
  "all",
  "me",
  "here",
  "care",
  "help",
  "everyone",
]);

/** Words that make a whole group's name read as us or as staff (DX2). */
const systemWords: ReadonlySet<string> = new Set([
  "assistant",
  "system",
  "admin",
  "support",
  "security",
  "official",
]);

/**
 * Banks and payment brands, refused in any part of a group's name (DX2, as DPT1 had it): the longer
 * ones anywhere inside it ("hdfcbank1"), the short ones as a word of it, and "sbi" at either end
 * ("sbicare"), as a handle reads them.
 */
const bankBrandsInside = [
  "bank",
  "hdfc",
  "icici",
  "paytm",
  "commbank",
  "westpac",
  // The verifier's QA (DY3): the banks and payment brands of the markets we open first, whose
  // names are no ordinary word, so "Kotak Alerts" goes the way "HDFC Alerts" does.
  "kotak",
  "idfc",
  "canara",
  "indusind",
  "phonepe",
  "paypal",
  "venmo",
  "mastercard",
  "hsbc",
  "barclays",
  "natwest",
  "monzo",
  "revolut",
  "santander",
] as const;
const bankBrandWords: ReadonlySet<string> = new Set([
  "sbi",
  "nab",
  "anz",
  // DY3: short ones, as a word of the name only.
  "pnb",
  "rbi",
  "upi",
  "gpay",
  "amex",
  "citi",
  "zelle",
  "bofa",
]);
/** DY3: brands written as two words, read on a word or two neighbours joined ("Wells Fargo"). */
const bankBrandPairs = [
  "wellsfargo",
  "googlepay",
  "cashapp",
  "americanexpress",
] as const;
/**
 * DY3: banks and card brands that are also plain words ("Chase's birthday", "Visa run Bali"), so
 * they are refused only beside a notice word, as rule (c) reads a brand ("Chase alerts").
 */
const plainWordBrands: ReadonlySet<string> = new Set([
  "chase",
  "visa",
  "axis",
  "discover",
]);

/** Words that stand before a name and change nothing it passes for ("The Agent", DY3). */
const articles: ReadonlySet<string> = new Set(["the", "a", "an"]);

/**
 * Words a notice is written with (DX2). A reserved or brand word beside one of them ("Apple
 * Support", "AI assistant updates", "Apple ID verification") reads as a message from that brand
 * or from us.
 */
const noticeWords: ReadonlySet<string> = new Set([
  "alert",
  "alerts",
  "update",
  "updates",
  "notice",
  "notices",
  "support",
  "security",
  "verify",
  "verification",
  "helpdesk",
  "service",
  "services",
  "official",
]);

/**
 * A group's name fit for a card ("Yash added you to {{list}}"), or nothing (DPT1, as the founders'
 * rule of 2026-11-17 has it, DX2). It is the owner's own words, so three things are refused, and
 * everything else is allowed ("AI club", "Apple pickers", "Google docs gang", "Travel agent"):
 *
 * - (a) a name that as a whole is a reserved word ("AI", "Apple", "Bot"), the product's name
 *   (`extraReserved`), or a system word ("System", "Support", "Admin"); "Team" alone is kept;
 * - (b) a bank or payment brand in any part of it ("HDFC Alerts", "NAB alerts", "sbicare");
 * - (c) a reserved or brand word, or the product's name, anywhere beside a notice word ("Apple
 *   Support", "AI assistant updates", "Apple ID verification", "AppleSupport").
 *
 * A word that mixes Latin letters with another script's ("НDFC" with a Cyrillic "Н") is refused
 * too, since it is how (a) to (c) would be dodged. Handles and first names keep their stricter
 * rule (`safeName`, `normalizeAtName`). The verifier's QA (DY3) read (a) and (b) as written: an
 * article before a reserved name ("The Agent") and a name of reserved words alone ("AI assistant")
 * are (a), and (b) covers the banks and payment brands of our first markets ("Kotak Alerts",
 * "PayPal", "UPI support"), with the ones that are plain words ("Chase", "Visa") read by (c).
 */
export function safeListName(
  name: string,
  extraReserved: readonly string[] = []
) {
  const shown = name.trim();
  const extras = new Set(
    extraReserved
      .map((word) =>
        word
          .normalize("NFKC")
          .toLowerCase()
          .replaceAll(/[^a-z0-9]/gu, "")
      )
      .filter((word) => word.length > 0)
  );
  const letters = shown.normalize("NFKD").replaceAll(/\p{M}/gu, "");
  // A word that mixes scripts passes for a Latin one it is not.
  const mixed = letters
    .split(/[^\p{L}\p{N}]+/u)
    .some(
      (word) =>
        /\p{Script=Latin}/u.test(word) && /[^\P{L}\p{Script=Latin}]/u.test(word)
    );
  if (mixed) return undefined;
  // Words joined into one ("AppleSupport") are read inside the word, below.
  const words = letters
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word.length > 0);
  const whole = words.join("");
  if (whole === "") return shown;
  const forms = (word: string) => [word, folded(word)];

  // (a) The whole of it, with or without an article before it ("The Agent", DY3).
  const isReservedWord = (word: string) =>
    forms(word).some(
      (form) =>
        reservedTokens.has(form) || systemWords.has(form) || extras.has(form)
    );
  const named = words.filter((word) => !articles.has(word));
  const namedWhole = named.join("");
  if (
    [whole, namedWhole].some(
      (candidate) =>
        candidate !== "" && candidate !== "team" && isReservedWord(candidate)
    )
  ) {
    return undefined;
  }
  // (a) A name that is nothing but reserved words, two or more of them more than a plain group
  // word ("AI assistant", "Agent Bot"), is as much a reserved word as either alone (DY3).
  if (
    named.length >= 2 &&
    named.every((word) => isReservedWord(word)) &&
    named.filter((word) => !plainGroupWords.has(word)).length >= 2
  ) {
    return undefined;
  }

  // (b) A bank or payment brand in any part of it.
  const wholeForms = forms(whole);
  if (
    wholeForms.some(
      (form) =>
        bankBrandsInside.some((brand) => form.includes(brand)) ||
        form.startsWith("sbi") ||
        form.endsWith("sbi")
    ) ||
    words.some((word) =>
      forms(word).some((form) => bankBrandWords.has(form))
    ) ||
    words.some((word, at) =>
      [word, `${word}${words[at + 1] ?? ""}`].some((joinedWords) =>
        forms(joinedWords).some((form) =>
          bankBrandPairs.some((brand) => form.includes(brand))
        )
      )
    )
  ) {
    return undefined;
  }

  // (c) A reserved or brand word beside a notice word.
  const isNotice = (word: string) =>
    forms(word).some((form) => noticeWords.has(form));
  const isReserved = (word: string) =>
    forms(word).some(
      (form) =>
        (reservedTokens.has(form) && !plainGroupWords.has(form)) ||
        extras.has(form) ||
        plainWordBrands.has(form) ||
        brandsInside.some((brand) => form.includes(brand)) ||
        [...extras].some((extra) => extra.length >= 4 && form.includes(extra))
    );
  const joined = (word: string) =>
    forms(word).some((form) =>
      [
        ...brandsInside,
        ...[...extras].filter((extra) => extra.length >= 4),
      ].some((brand) => {
        const at = form.indexOf(brand);
        if (at < 0) return false;
        const rest = form.slice(0, at) + " " + form.slice(at + brand.length);
        return [...noticeWords].some((notice) => rest.includes(notice));
      })
    );
  const besideNotice = words.some(
    (word, at) =>
      isReserved(word) &&
      words.some((other, place) => place !== at && isNotice(other))
  );
  return besideNotice || words.some(joined) ? undefined : shown;
}

/** Whether a person's own name reads as a lure by the handle's rules, or mixes scripts (PXY1). */
function nameReadsAsOther(name: string, extraReserved: readonly string[]) {
  const letters = name
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase();
  if (
    /\p{Script=Latin}/u.test(letters) &&
    /[^\P{L}\p{Script=Latin}]/u.test(letters)
  ) {
    return true;
  }
  const key = letters.replaceAll(/[^a-z0-9]/gu, "");
  return key !== "" && atNameReserved(key, extraReserved);
}

/**
 * Words refused as any part of a name: every `lureWords` entry, the Australian lures, and the words
 * that make a name read as us or as someone's assistant (A6).
 */
const reservedTokens: ReadonlySet<string> = new Set([
  ...lureWords.source
    .replace(/^\^\(\?:/u, "")
    .replace(/\)\$$/u, "")
    .split("|"),
  "commbank",
  "westpac",
  "nab",
  "anz",
  "mygov",
  "centrelink",
  "auspost",
  "kyc",
  "verify",
  "verified",
  "helpdesk",
  "care",
  "assistant",
  "bot",
  "ai",
  "help",
  "staff",
  "mod",
  "moderator",
  "system",
  "everyone",
  "all",
  "me",
  "here",
  "root",
  "otp",
  "refund",
]);

/**
 * Brands and roles refused anywhere inside a name, joined to anything ("sbisupport", "hdfcbank1"),
 * read on the folded name so "g00gle" is caught too. Short ones ("sbi", "nab") are tokens only, so
 * an ordinary name that holds those letters stays free.
 */
const reservedInside = [
  "bank",
  "support",
  "official",
  "helpdesk",
  "security",
  "police",
  "admin",
  "paytm",
  "hdfc",
  "icici",
  "amazon",
  "flipkart",
  "google",
  "apple",
  "whatsapp",
  "telegram",
  "microsoft",
  "uidai",
  "aadhaar",
  "commbank",
  "westpac",
  "centrelink",
  "auspost",
  "mygov",
] as const;

/**
 * Brands long enough to find inside a word joined to another ("AppleSupport", "googlealerts"):
 * `reservedInside` but the banks (refused anywhere in a group's name), the system words and the
 * notice words.
 */
const brandsInside = [
  "police",
  "amazon",
  "flipkart",
  "google",
  "apple",
  "whatsapp",
  "telegram",
  "microsoft",
  "uidai",
  "aadhaar",
  "centrelink",
  "auspost",
  "mygov",
] as const;

/** Case and accents aside, for comparing a name with what they wrote. */
function fold(text: string) {
  return text.normalize("NFKD").replaceAll(/\p{M}/gu, "").toLowerCase();
}

/**
 * Whether who a message goes to is named in their own words this turn (DPT2): "dhruv", "@dhruv",
 * "Dhruv's" or "Dhruv Oberoi", case and accents aside, as whole words. A recipient the model chose
 * ("my cofounder" read as Dhruv), or one that came from someone else's words, is not, so the send
 * asks first with the name shown. Nothing here guesses a nickname: "mom" for "Mum" asks.
 */
export function namedInOwnWords(to: string, own: string) {
  const wanted = fold(to).trim().replace(/^@/u, "");
  if (wanted === "") return false;
  const pattern = wanted
    .replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`)
    .replaceAll(/\s+/gu, String.raw`\s+`);
  return new RegExp(
    String.raw`(?<![\p{L}\p{N}._])@?${pattern}(?![\p{L}\p{N}_]|\.[\p{L}\p{N}])`,
    "u"
  ).test(fold(own));
}

/** How long a name may be, from the settings. */
export interface AtNameRules {
  readonly minChars: number;
  readonly maxChars: number;
}

/** Digits and letter pairs that pass for letters, folded before anything is compared. */
function folded(key: string) {
  return key
    .replaceAll("0", "o")
    .replaceAll("1", "l")
    .replaceAll("5", "s")
    .replaceAll("rn", "m")
    .replaceAll("vv", "w");
}

/**
 * What a name looks like, for uniqueness: look-alikes folded, dots and underscores dropped. "ya.sh",
 * "yash_" and "yash" share one; so do "rnike" and "mike".
 */
export function skeletonOf(key: string) {
  return folded(key.normalize("NFKC").toLowerCase()).replaceAll(/[._]/gu, "");
}

/**
 * Whether any part of a name is a word nobody may hold: each token of the name and of its folded
 * form (split on dots, underscores and digits), any reserved brand inside it, and the extra words
 * the caller adds (the product's name).
 */
function atNameReserved(key: string, extra: readonly string[] = []) {
  const extras = extra
    .map((word) =>
      word
        .normalize("NFKC")
        .toLowerCase()
        .replaceAll(/[^a-z0-9]/gu, "")
    )
    .filter((word) => word.length > 0);
  const tokens = [
    ...key.split(/[._0-9]+/u),
    ...folded(key).split(/[._0-9]+/u),
  ].filter((token) => token.length > 0);
  if (
    tokens.some((token) => reservedTokens.has(token) || extras.includes(token))
  ) {
    return true;
  }
  const whole = skeletonOf(key);
  // A short brand joined to a word at either end ("sbicare", "kycdesk"), which no name starts or
  // ends with by chance often (PXY1). In the middle it stays free.
  if (
    reservedEnds.some((word) => whole.startsWith(word) || whole.endsWith(word))
  ) {
    return true;
  }
  return [...reservedInside, ...extras.filter((word) => word.length >= 4)].some(
    (word) => whole.includes(word)
  );
}

/** Short brands refused at either end of a name, where inside it they'd catch ordinary names. */
const reservedEnds = ["sbi", "kyc"] as const;

export type AtNameCheck =
  | {
      readonly ok: true;
      /** As it is shown, without the "@". */
      readonly name: string;
      /** As it is compared and stored unique. */
      readonly key: string;
      readonly skeleton: string;
    }
  | { readonly ok: false; readonly reason: "shape" | "reserved" };

/**
 * A name as someone typed it ("@Yash", "yash"), or why it can't be one. After NFKC and lower case,
 * only a to z, 0 to 9, dots and underscores; it starts with a letter; it has no ".." and does not
 * end in "."; its length is within the rules. Then nothing in it may be reserved.
 */
export function normalizeAtName(
  raw: string,
  rules: AtNameRules,
  extraReserved: readonly string[] = []
): AtNameCheck {
  const key = raw.trim().replace(/^@/u, "").normalize("NFKC").toLowerCase();
  if (
    key.length < rules.minChars ||
    key.length > rules.maxChars ||
    !/^[a-z][a-z0-9._]*$/u.test(key) ||
    key.includes("..") ||
    key.endsWith(".")
  ) {
    return { ok: false, reason: "shape" };
  }
  if (atNameReserved(key, extraReserved)) {
    return { ok: false, reason: "reserved" };
  }
  return { ok: true, name: key, key, skeleton: skeletonOf(key) };
}

/**
 * Best guesses at a name from what they're called, in order: the first name, then with the next
 * name's initial, then the two joined, then a letter, then a number. The caller keeps the first that
 * passes `normalizeAtName` and is free. Nothing here is checked.
 */
export function suggestAtNames(
  callName: string | undefined,
  rules: AtNameRules
): readonly string[] {
  const words = (callName ?? "")
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .split(/\s+/u)
    .map((word) => word.replaceAll(/[^a-z0-9]/gu, ""))
    .filter((word) => /^[a-z]/u.test(word));
  const [first = "friend", second] = words;
  const cut = (text: string) => text.slice(0, rules.maxChars);
  const base = cut(first);
  const guesses = [
    base,
    ...(second === undefined
      ? []
      : [cut(`${base}.${second.slice(0, 1)}`), cut(`${base}.${second}`)]),
    ..."abcdefghijklmnopqrstuvwxyz"
      .split("")
      .map((letter) => cut(`${base.slice(0, rules.maxChars - 2)}.${letter}`)),
    ...Array.from({ length: 98 }, (_, index) =>
      cut(`${base.slice(0, rules.maxChars - 2)}${String(index + 2)}`)
    ),
  ];
  return [...new Set(guesses)];
}

/**
 * A name as a line shows it: "@yash", or "yash" on Telegram, which may turn "@yash" into a link to
 * someone else's account there (open risk R5) until a live check says it doesn't.
 */
export function shownAtName(name: string, channel: string) {
  return channel === "telegram" ? name : `@${name}`;
}

/**
 * Whether these words hold this handle whole, "@" and all, as a person wrote it (PX17): "add
 * @dhruv" holds "@dhruv"; "add dhruv" does not, nor does "@dhruv.k" hold "@dhruv". Case aside.
 */
export function handleWritten(words: string, handle: string) {
  const wanted = handle.trim().toLowerCase();
  if (!wanted.startsWith("@") || wanted.length < 2) return false;
  return wholeAt(words.toLowerCase(), wanted, false);
}

/**
 * Whether `wanted` stands whole in `text`: nothing of a name carries on after it, and, where
 * `startsWhole`, nothing of one comes before it either ("yash.a" is not in "myyash.a").
 */
function wholeAt(text: string, wanted: string, startsWhole: boolean) {
  for (
    let at = text.indexOf(wanted);
    at !== -1;
    at = text.indexOf(wanted, at + 1)
  ) {
    const after = text.slice(at + wanted.length, at + wanted.length + 2);
    const before = text.slice(Math.max(0, at - 1), at);
    // A dot or an underscore ends a sentence or carries on the name: it carries on only before
    // another letter or digit.
    if (
      !/^(?:[\p{L}\p{N}]|[._][\p{L}\p{N}])/u.test(after) &&
      (!startsWhole || !/[\p{L}\p{N}._]/u.test(before))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Whether a word has a shape only a handle has (PX23): a dot, an underscore or a digit in a word
 * that passes `normalizeAtName`, as "yash.a", "dhruv_k" and "meera2" do, the forms `suggestAtNames`
 * gives when a first name was taken. A plain first name ("yash") has none, so it is never read as a
 * handle without its "@" (PX17: the model must not turn "yash" into "@yash").
 */
export function readsAsHandle(word: string, rules: AtNameRules) {
  const bare = word.trim();
  if (bare.startsWith("@")) return false;
  const checked = normalizeAtName(bare, rules);
  return checked.ok && /[._\d]/u.test(checked.key);
}

/**
 * Whether these words hold this name whole as a handle could be typed without its "@" (PX23):
 * "add yash.a" holds "yash.a", and so does "add @yash.a"; "myyash.a" and "yash.ab" do not. Case
 * aside, after NFKC as a handle is read.
 */
export function bareHandleWritten(words: string, name: string) {
  const wanted = name.trim().replace(/^@/u, "").normalize("NFKC").toLowerCase();
  if (wanted === "") return false;
  return wholeAt(words.normalize("NFKC").toLowerCase(), wanted, true);
}

/**
 * The handles our own lines in a chat showed there (PX23), read back from those lines by the
 * templates that show a handle (`{{handle}}` in `copy.people`): "Meera (meera) wants to connect"
 * shows "meera". Our words only: a person's relayed line is never passed in, so nobody's words can
 * make a plain name read as a handle. Each comes back as a name, without its "@".
 */
export function handlesShownIn(
  templates: readonly string[],
  bodies: readonly string[]
): ReadonlySet<string> {
  const shown = new Set<string>();
  const patterns = templates
    .filter((template) => template.includes("{{handle}}"))
    .map((template) => {
      const parts = template.split(/(\{\{[a-z]+\}\})/u).map((part) => {
        if (part === "{{handle}}") {
          // The whole name: never "yash" out of "yash.a" where a template's "." follows.
          return "@?([\\p{L}\\p{N}._]+)(?![\\p{L}\\p{N}_]|\\.[\\p{L}\\p{N}])";
        }
        if (/^\{\{[a-z]+\}\}$/u.test(part)) return "[\\s\\S]*?";
        return part.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
      });
      return new RegExp(parts.join(""), "gu");
    });
  for (const body of bodies) {
    for (const pattern of patterns) {
      for (const match of body.matchAll(pattern)) {
        const name = match[1]?.replace(/[._]+$/u, "").toLowerCase();
        if (name !== undefined && name !== "") shown.add(name);
      }
    }
  }
  return shown;
}
