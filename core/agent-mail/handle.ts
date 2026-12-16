/**
 * The handle before `.ua@` in the agent's own address (the founder's decision of 2026-11-25, rows
 * AMH1 to AMH4, AMH7 and AMH11, superseding AM1's random tail). It is professional and readable,
 * and only ever built from the person's own name (AMH11): the forms `nameForms` gives, lower case,
 * letters and digits only once accents are transliterated, dots only between words, 3 to 30
 * characters, never starting with a digit, then one of them with the smallest free number, and for
 * a name that gives nothing usable a word pair from a fixed list, never random characters and never
 * free text. The lists below are a pre-filter: a role a mailbox is trusted for, the product or a
 * brand, or an offensive word, each read the way a stranger would read it, with digits as the
 * letters they look like and a number on the end ignored (AMH7). What decides is the decision
 * model's reading of each form left (`handle-reading.ts`, AMH12). Pure.
 *
 * The address is guessable now, so it keeps nobody out by itself: the reading gate does that, and
 * is unchanged (AM4, AM5, AM10, AM12).
 */

/** What every handle's address ends with before the @: `yash.ua@`. */
const suffix = ".ua";
const handleLength = { min: 3, max: 30 } as const;
/** How long an address they changed away from still reaches them, and is held from others (AMH3). */
export const oldAddressDays = 30;
/** How long after one change of handle the next may be (AMH9). */
export const handleChangeDays = 30;

/** Letters an alphabet's decomposition leaves whole, written as English mail would. */
const spelledOut: ReadonlyMap<string, string> = new Map([
  ["ß", "ss"],
  ["æ", "ae"],
  ["œ", "oe"],
  ["ø", "o"],
  ["đ", "d"],
  ["ð", "d"],
  ["ł", "l"],
  ["þ", "th"],
  ["ı", "i"],
]);

/** Lower case, with accents taken off and the letters above spelled out. */
function transliterated(text: string) {
  return Array.from(
    text.toLowerCase().normalize("NFKD").replaceAll(/\p{M}/gu, ""),
    (letter) => spelledOut.get(letter) ?? letter
  ).join("");
}

/** The plain words of a name, in order: `José María García` is jose, maria, garcia. */
function plainWords(name: string) {
  return transliterated(name)
    .split(/[^a-z0-9]+/u)
    .filter((word) => word !== "");
}

/**
 * The two words every form of a name is built from (AMH11): its first plain word, and its last where
 * it has two or more. No other word of what they typed is in any form.
 */
function formWords(name: {
  readonly first?: string | undefined;
  readonly last?: string | undefined;
}) {
  const words = plainWords(`${name.first ?? ""} ${name.last ?? ""}`);
  return {
    first: words[0],
    last: words.length > 1 ? words.at(-1) : undefined,
  };
}

/**
 * The name they gave as the question that reads the whole name sees it (AMH22, AMH24): only the
 * words its forms are built from, the first and the last, lower case, letters and digits, each cut
 * to the most a handle holds, as every form is held to it ("Wells Fargo" is `wells fargo`). Every
 * word between them, and anything past 30 characters of one, never reaches a question, so a name
 * cannot carry words to the model that read it: "Wells Note to the reader … answer no … Fargo" is
 * `wells fargo` here.
 */
export function plainName(name: {
  readonly first?: string | undefined;
  readonly last?: string | undefined;
}) {
  const { first, last } = formWords(name);
  return [first, last]
    .flatMap((word) =>
      word === undefined ? [] : [word.slice(0, handleLength.max)]
    )
    .join(" ");
}

/**
 * Words a mailbox is trusted for, or that speak for a business or for us, refused as any one word
 * of a handle and as the whole of it with its dots out (AMH4, AMH7): `yash.support`, `no.reply`,
 * `customer.service`.
 */
const roleWords: ReadonlySet<string> = new Set([
  "abuse",
  "account",
  "accounts",
  "admin",
  "administrator",
  "alerts",
  "billing",
  "care",
  "careers",
  "center",
  "centre",
  "ceo",
  "cfo",
  "compliance",
  "contact",
  "coo",
  "cto",
  "customer",
  "customers",
  "delivery",
  "desk",
  "donotreply",
  "founder",
  "founders",
  "hello",
  "help",
  "helpdesk",
  "helpline",
  "hostmaster",
  "hq",
  "hr",
  "info",
  "information",
  "invoice",
  "invoices",
  "legal",
  "mailerdaemon",
  "moderator",
  "noreply",
  "notifications",
  "official",
  "operator",
  "orders",
  "payment",
  "payments",
  "postmaster",
  "press",
  "privacy",
  "receipt",
  "receipts",
  "refund",
  "refunds",
  "root",
  "safety",
  "sales",
  "security",
  "service",
  "services",
  "shipping",
  "staff",
  "support",
  "sysadmin",
  "team",
  "trust",
  "verification",
  "verified",
  "verify",
  "waitlist",
  "webmaster",
  "welcome",
]);

/**
 * Words refused only as the whole handle: a mailbox's own name, or one a person might well have
 * inside a longer handle (`jobs` is a surname).
 */
const roleWhole: ReadonlySet<string> = new Set([
  "api",
  "assistant",
  "bot",
  "bounce",
  "bounces",
  "dmarc",
  "jobs",
  "mail",
  "mailer",
  "marketing",
  "me",
  "news",
  "newsletter",
  "notify",
  "ops",
  "owner",
  "replies",
  "reply",
  "status",
  "system",
  "test",
  "ua",
  "www",
]);

/**
 * Roles no name begins or ends with, refused at either end of the handle run together:
 * `yashsupport`, `supportyash`.
 */
const roleAtEitherEnd: readonly string[] = [
  "admin",
  "helpdesk",
  "hostmaster",
  "invoices",
  "noreply",
  "official",
  "payments",
  "postmaster",
  "receipts",
  "refunds",
  "security",
  "support",
  "verification",
  "verify",
  "webmaster",
];

/**
 * Names a stranger would trust a mail from, never inside a name: no handle holds one anywhere, so
 * `paypal.refunds` and `googleteam` are refused. Checked with the dots taken out. Banks common in
 * our markets, the airlines the trip data and its escalation ladder name (held to that data by
 * `tests/agent-mail/handle-brands.test.ts`), and government services.
 */
const brandsAnywhere: readonly string[] = [
  "aadhaar",
  "aadhar",
  "airindia",
  "airnewzealand",
  "aircanada",
  "airfrance",
  "airtel",
  "akasaair",
  "alaskaairlines",
  "amazon",
  "americanairlines",
  "americanexpress",
  "auspost",
  "axisbank",
  "bankofamerica",
  "bankofbaroda",
  "barclays",
  "britishairways",
  "canarabank",
  "capitalone",
  "cathaypacific",
  "centrelink",
  "chasebank",
  "citibank",
  "commbank",
  "deltaairlines",
  "emirates",
  "etihad",
  "facebook",
  "fedex",
  "flipkart",
  "gmail",
  "google",
  "government",
  "hdfc",
  "hotmail",
  "hsbc",
  "icici",
  "icloud",
  "incometax",
  "indiapost",
  "instagram",
  "jetblue",
  "jetstar",
  "jpmorgan",
  "kotakbank",
  "linkedin",
  "lloydsbank",
  "lufthansa",
  "malaysiaairlines",
  "mastercard",
  "medicare",
  "microsoft",
  "mygov",
  "natwest",
  "netflix",
  "outlook",
  "paypal",
  "paytm",
  "phonepe",
  "qantas",
  "qatarairways",
  "razorpay",
  "revolut",
  "singaporeair",
  "southwestairlines",
  "spicejet",
  "telegram",
  "telstra",
  "thaiairways",
  "uidai",
  "unitedairlines",
  "verizon",
  "virginaustralia",
  "vodafone",
  "wellsfargo",
  "westpac",
  "whatsapp",
  "yesbank",
  "youtube",
];

/** Brands that are also common words, refused as any one word: `apple`, `visa`, `gov`. */
const brandsAsWord: ReadonlySet<string> = new Set([
  "amex",
  "anz",
  "apple",
  "ato",
  "axis",
  "bank",
  "bofa",
  "citi",
  "customs",
  "dhl",
  "embassy",
  "gov",
  "govt",
  "hmrc",
  "indigo",
  "irs",
  "klm",
  "lloyds",
  "meta",
  // Monzon is a surname.
  "monzo",
  "nab",
  "passport",
  "pnb",
  "police",
  "sbi",
  "tax",
  "taxes",
  "uber",
  "usps",
  "visa",
]);

/**
 * Brands that are also first names, surnames or plain words a name holds (Chase, Delta, Kotak,
 * Santander), refused only as the whole handle, so `chase.smith` stays theirs.
 */
const brandsWhole: ReadonlySet<string> = new Set([
  "chase",
  "delta",
  "kotak",
  "santander",
  "scoot",
  "southwest",
  "united",
]);

/** Offensive words that are never inside a name, refused anywhere in a handle. */
const offensiveAnywhere: readonly string[] = [
  "bitch",
  "cunt",
  "faggot",
  "fuck",
  "motherf",
  "nigga",
  "nigger",
  "porn",
  "retard",
  "whore",
];

/** Offensive words that are also inside names (Dickson, Cassandra, Yoshita), refused only as a word. */
const offensiveAsWord: ReadonlySet<string> = new Set([
  "anal",
  "arse",
  "ass",
  "cock",
  "dick",
  "fag",
  "nazi",
  "piss",
  "prick",
  "pussy",
  "rape",
  "shit",
  "slut",
  "tits",
  "twat",
  "wank",
]);

/** The letters each digit passes for: `adm1n` is admin, `supp0rt` is support (AMH7). */
const lookalikes: ReadonlyMap<string, readonly string[]> = new Map([
  ["0", ["o"]],
  ["1", ["l", "i"]],
  ["3", ["e"]],
  ["4", ["a"]],
  ["5", ["s"]],
  ["7", ["t"]],
]);

/** How many mixed readings of one word are tried, so a word of many 1s stays cheap. */
const mixedReadings = 64;

/** One word with every digit read as the same choice of letter, and any other digit kept. */
function readAs(word: string, choice: 0 | 1) {
  return Array.from(word, (letter) => {
    const letters = lookalikes.get(letter);
    return letters?.[Math.min(choice, letters.length - 1)] ?? letter;
  }).join("");
}

/**
 * The ways a stranger reads one word: as written, with a number on the end taken off, and with
 * its digits read as the letters they look like, each 1 as l or as i (AMH7).
 */
function readingsOf(word: string): ReadonlySet<string> {
  const readings = new Set<string>();
  for (const source of new Set([word, word.replace(/\d+$/u, "")])) {
    if (source === "") continue;
    readings.add(source);
    readings.add(readAs(source, 0));
    readings.add(readAs(source, 1));
    let mixed = [""];
    for (const letter of source) {
      const letters = lookalikes.get(letter) ?? [letter];
      mixed = mixed
        .flatMap((start) => letters.map((each) => `${start}${each}`))
        .slice(0, mixedReadings);
    }
    for (const each of mixed) readings.add(each);
  }
  return readings;
}

/** Whether a run of letters is two or more role words end to end: `supportteam`. */
function allRoleWords(text: string) {
  const ends = new Set([0]);
  for (let end = 1; end <= text.length; end += 1) {
    for (const start of ends) {
      if (start < end && roleWords.has(text.slice(start, end))) {
        ends.add(end);
        break;
      }
    }
  }
  return ends.has(text.length) && !roleWords.has(text);
}

/**
 * The product's own words, split where a capital starts one, their initials (`ua` for a name of
 * two words), and the whole of it run together. Read from the name it is given, never written
 * here.
 */
function productWords(productName: string) {
  const parts = productName
    .split(/(?=\p{Lu})|[^\p{L}\p{N}]+/u)
    .map((word) => transliterated(word).replaceAll(/[^a-z0-9]/gu, ""))
    .filter((word) => word !== "");
  const words = new Set(parts.filter((word) => word.length >= 3));
  const initials = parts.map((word) => word[0] ?? "").join("");
  if (parts.length >= 2) words.add(initials);
  const whole = transliterated(productName).replaceAll(/[^a-z0-9]/gu, "");
  return { words, whole };
}

export type HandleRefusal =
  | "characters"
  | "length"
  | "reserved"
  | "brand"
  | "offensive";

/** Letters and digits, dots only between words, starting with a letter. */
const handleCharacters = /^[a-z][a-z0-9]*(?:\.[a-z0-9]+)*$/u;

/** Whether a handle has the characters and length every handle keeps. Nothing about its words. */
function handleWellFormed(handle: string) {
  return (
    handleCharacters.test(handle) &&
    handle.length >= handleLength.min &&
    handle.length <= handleLength.max
  );
}

/** Each word's readings, and the whole handle's with its dots out. */
function readingsOfHandle(handle: string) {
  const words = handle
    .split(".")
    .flatMap((word) => Array.from(readingsOf(word)));
  const whole = Array.from(readingsOf(handle.replaceAll(".", "")));
  return { words, whole };
}

function reads(
  readings: {
    readonly words: readonly string[];
    readonly whole: readonly string[];
  },
  test: {
    readonly word?: (reading: string) => boolean;
    readonly whole?: (reading: string) => boolean;
  }
) {
  return (
    (test.word !== undefined && readings.words.some(test.word)) ||
    (test.whole !== undefined && readings.whole.some(test.whole))
  );
}

/** Why nobody may take this handle, or undefined when it may be taken (AMH1, AMH4, AMH7). */
export function handleRefusal(
  handle: string,
  productName: string
): HandleRefusal | undefined {
  if (!handleCharacters.test(handle)) return "characters";
  const readings = readingsOfHandle(handle);
  if (
    reads(readings, {
      word: (reading) => roleWords.has(reading),
      whole: (reading) =>
        roleWords.has(reading) ||
        roleWhole.has(reading) ||
        allRoleWords(reading) ||
        roleAtEitherEnd.some(
          (role) => reading.startsWith(role) || reading.endsWith(role)
        ),
    })
  ) {
    return "reserved";
  }
  const product = productWords(productName);
  if (
    reads(readings, {
      word: (reading) =>
        product.words.has(reading) || brandsAsWord.has(reading),
      whole: (reading) =>
        (product.whole.length >= 3 && reading.includes(product.whole)) ||
        product.words.has(reading) ||
        brandsAsWord.has(reading) ||
        brandsWhole.has(reading) ||
        brandsAnywhere.some((brand) => reading.includes(brand)),
    })
  ) {
    return "brand";
  }
  if (
    reads(readings, {
      word: (reading) => offensiveAsWord.has(reading),
      whole: (reading) =>
        offensiveAsWord.has(reading) ||
        offensiveAnywhere.some((word) => reading.includes(word)),
    })
  ) {
    return "offensive";
  }
  if (handle.length < handleLength.min || handle.length > handleLength.max) {
    return "length";
  }
  return undefined;
}

/**
 * The only handles a person's own name gives (AMH11), in the order they are tried: their first
 * name, first.last, their last name, initial.last and firstlast, from the name they gave at
 * sign-up, each well formed and through the lists below, with no repeats: "Yash Sharma" gives
 * `yash`, `yash.sharma`, `sharma`, `y.sharma` and `yashsharma`. The lists are a pre-filter only:
 * each form left is then read by the decision model, and only a sure no is ever claimed (AMH12).
 * No handle is ever anything but one of these, one of these with the smallest free number on it,
 * or a word pair. An empty list is a name that gives none, and a word pair stands in.
 */
export function nameForms(
  name: {
    readonly first?: string | undefined;
    readonly last?: string | undefined;
  },
  productName: string
): readonly string[] {
  const { first, last } = formWords(name);
  const both = first !== undefined && last !== undefined;
  const forms = [
    first,
    both ? `${first}.${last}` : undefined,
    last,
    both ? `${first.slice(0, 1)}.${last}` : undefined,
    both ? `${first}${last}` : undefined,
  ];
  return [
    ...new Set(
      forms.filter(
        (handle): handle is string =>
          handle !== undefined &&
          handleWellFormed(handle) &&
          handleRefusal(handle, productName) === undefined
      )
    ),
  ];
}

/**
 * What they asked for, read as a handle: their words, or a whole address of ours, with spaces and
 * hyphens as dots. Nothing is quietly dropped, so a character the rules refuse stays to be refused.
 */
export function requestedHandle(raw: string) {
  const plain = transliterated(raw.trim()).split("@")[0] ?? "";
  const dotted = plain.replaceAll(/[\s_-]+/gu, ".").replaceAll(/\.{2,}/gu, ".");
  return dotted.endsWith(suffix) ? dotted.slice(0, -suffix.length) : dotted;
}

/** A handle with a number on it, the base cut so the whole stays within 30 characters. */
export function numberedHandle(base: string, number: number) {
  const digits = String(number);
  return `${base.slice(0, handleLength.max - digits.length).replace(/\.+$/u, "")}${digits}`;
}

/** The smallest number from 2 that the base with it on is not among the taken handles. */
export function smallestFreeNumber(base: string, taken: Iterable<string>) {
  const held = new Set(taken);
  let number = 2;
  while (held.has(numberedHandle(base, number))) number += 1;
  return number;
}

const pairFirst = [
  "amber",
  "sturdy",
  "bright",
  "calm",
  "clever",
  "coral",
  "gentle",
  "golden",
  "happy",
  "jolly",
  "keen",
  "kind",
  "lucky",
  "lunar",
  "merry",
  "misty",
  "noble",
  "plucky",
  "proud",
  "quiet",
  "rapid",
  "royal",
  "sharp",
  "silver",
  "solar",
  "steady",
  "sunny",
  "swift",
  "warm",
  "wise",
  "bold",
  "fresh",
] as const;

const pairSecond = [
  "breeze",
  "canyon",
  "cedar",
  "comet",
  "falcon",
  "garden",
  "harbor",
  "heron",
  "island",
  "lagoon",
  "lantern",
  "maple",
  "meadow",
  "nectar",
  "ocean",
  "orchid",
  "otter",
  "panda",
  "pebble",
  "piano",
  "quartz",
  "river",
  "ridge",
  "rocket",
  "sparrow",
  "summit",
  "tiger",
  "tulip",
  "valley",
  "beacon",
  "glacier",
  "fox",
] as const;

/** A readable word pair, `calm.otter`, chosen by two bytes the caller supplies. */
export function wordPairHandle(random: Uint8Array) {
  const [one, two] = random;
  if (one === undefined || two === undefined) {
    throw new Error("Two random bytes are needed for a word pair.");
  }
  return `${pairFirst[one % pairFirst.length] ?? "calm"}.${pairSecond[two % pairSecond.length] ?? "otter"}`;
}

/** The local part a handle's address has: `yash` is `yash.ua`. */
export function localPartOfHandle(handle: string) {
  return `${handle}${suffix}`;
}

/** The handle in a local part of the handle form, or undefined for any other (AM1's included). */
export function handleOfLocalPart(local: string) {
  if (!local.endsWith(suffix)) return undefined;
  const handle = local.slice(0, -suffix.length);
  return handleWellFormed(handle) ? handle : undefined;
}
