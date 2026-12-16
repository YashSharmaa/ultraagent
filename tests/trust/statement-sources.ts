/**
 * Every public sentence, keyed (the guards round, GDC3; the fresh-eyes audit's class 1, "public
 * words saying more than the code does"). The pages' own copy objects are walked, so a sentence
 * added to any of them is a new key, and `tests/trust/statements.test.tsx` fails until
 * `tests/trust/statement-map.ts` says what code fact it rests on and which test holds it.
 *
 * The sources: the trust page and its policies (`config/public-pages.ts`), the health policy,
 * terms and crisis pages (`core/control-plane/copy-defaults.ts`), the landing site
 * (`siteCopy`), and the lines the bot sends first: the disclosure, the consent, the notices, the
 * bot's profile, the beta's usage notice and the declines, the web account page and the web's
 * four places beside it, People and Invites among them (`accountCopy`, `placesCopy`),
 * the sign-up page's consent line (`portal.consent`), its lines for someone not let in yet
 * (`portal.notYet`), its email hint (`portal.form`) and its foot line (`portal.foot`), the waitlist's lines in a chat and the /waitlist page's heading and body
 * (`copy.waitlistPage`), and each market's
 * own words in `config/control-plane.ts`: the disclosure the bot sends first, its notices and its
 * crisis line (decision GDV5), each distinct text once, under the first market that has it.
 */
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { accountCopy, copy, placesCopy, siteCopy } from "@config/copy";
import { publicPages } from "@config/public-pages";
import {
  crisisProtocolPage,
  healthPolicyPage,
  termsPage,
} from "@core/control-plane/copy-defaults";
import { publishedSchedule } from "@core/compliance/public-record";

/** Each copy object a public sentence lives in, under the prefix its keys start with. */
const sources = {
  trust: publicPages.trust,
  policies: publicPages.policies,
  ports: publicPages.ports,
  exceptionWords: publicPages.exceptionWords,
  trainingWords: publicPages.trainingWords,
  coverWords: publicPages.coverWords,
  placeWords: publicPages.placeWords,
  firmnessWords: publicPages.firmnessWords,
  enforcementWords: publicPages.enforcementWords,
  erasureWords: publicPages.erasureWords,
  healthPolicyPage,
  termsPage,
  crisisProtocolPage,
  siteCopy,
  // With the waitlist's lines in a chat, whose words are the schema's defaults: the hold, the
  // stop's answer and the one notice (the founders' answer F13).
  "copy.onboarding": {
    ...copy.onboarding,
    placeHeld: controlPlane.copy.onboarding.placeHeld,
    placeForgotten: controlPlane.copy.onboarding.placeForgotten,
    opened: controlPlane.copy.onboarding.opened,
  },
  "copy.notice": copy.notice,
  "copy.botProfile": copy.botProfile,
  "copy.beta": copy.beta,
  "copy.decline": copy.decline,
  // The web account page: sign-in, connections and disconnecting (decision GDV5).
  accountCopy,
  // The web's four places beside it (WD1 to WD14): the dock and its menu, the vault's sections,
  // People and Invites, and the lines a link to connect is answered with in a chat. Every promise
  // there (works once, they won't hear it was a no, a friend's place only where we serve them) is
  // held here as the account page's are.
  placesCopy,
  // The sign-up page's line above the button, which a digest of is kept as the consent shown
  // (the founders' answer F8, 2026-11-19), and the line that links both pages where no consent
  // line shows. Only these keys: the rest of the portal's copy is not walked yet.
  "portal.consent": {
    consentAttest: controlPlane.copy.portal.consentAttest,
    consentPlain: controlPlane.copy.portal.consentPlain,
    // Where the Terms and the privacy policy are, on Telegram's way in and a computer's (R10).
    policiesLine: controlPlane.copy.portal.policiesLine,
  },
  // The sign-up page's lines for someone not let in yet, what it says once a chat has held the
  // place (the UI round, rulings R1 and R6), and since OBW2 its list by email: the box's words and
  // the line once joined. The invite's own lines and the rest of the portal's copy are not walked yet.
  "portal.notYet": {
    inviteOnly: controlPlane.copy.portal.inviteOnly,
    full: controlPlane.copy.portal.full,
    waitlist: controlPlane.copy.portal.waitlist,
    waitlistConsent: controlPlane.copy.portal.waitlistConsent,
    joinedList: controlPlane.copy.portal.joinedList,
    waitlisted: controlPlane.copy.portal.waitlisted,
  },
  // The sign-up form's hint on what the email it asks of everyone is for (OBW1, OBW2).
  "portal.form": { emailHint: controlPlane.copy.portal.emailHint },
  // The sign-up page's foot line on whose it is (the UI round's SITE-1, ruling R9): it no longer
  // says "personal", so its words are walked. The rest of the foot is links.
  "portal.foot": { personal: controlPlane.copy.portal.personal },
  // The /waitlist page's heading (the UI round, R6), its lines on what is kept (the founders'
  // answer F13) and the email field's hint, which says what the email is for (CBT20). The rest of
  // that page's copy is not walked yet.
  "copy.waitlistPage": {
    heading: controlPlane.copy.waitlistPage.heading,
    emailHint: controlPlane.copy.waitlistPage.emailHint,
  },
  "copy.waitlistPage.body": controlPlane.copy.waitlistPage.body,
  // Its line on joining, which says what is kept (the fix stage, cold finding 9). The other
  // results are not walked yet.
  "copy.waitlistPage.results": {
    joined: controlPlane.copy.waitlistPage.results.joined,
  },
  // The landing site's list (JWL1 to JWL14, cold checks K1 and W3): the consent the site's form
  // shows and whose digest the route keeps, the app's leave form, and every answer /waitlist says.
  "copy.waitlistLead": {
    consent: controlPlane.copy.waitlistLead.consent,
    consentBefore: controlPlane.copy.waitlistLead.consentBefore,
    leaveHeading: controlPlane.copy.waitlistLead.leaveHeading,
    leaveLabel: controlPlane.copy.waitlistLead.leaveLabel,
    leave: controlPlane.copy.waitlistLead.leave,
    backLink: controlPlane.copy.waitlistLead.backLink,
  },
  "copy.waitlistLead.results": controlPlane.copy.waitlistLead.results,
  // The welcome note the list sends once on joining (WLM5), every key, the note nothing sends yet
  // included.
  "copy.welcomeLetter": controlPlane.copy.welcomeLetter,
  // The Mini App's line on where what it keeps is stored, which reads the record (PT3). Only
  // these two keys: the rest of the Mini App's copy is not walked yet.
  "copy.app.where": {
    promiseWhere: controlPlane.copy.app.promiseWhere,
    promiseWhereOwnMachine: controlPlane.copy.app.promiseWhereOwnMachine,
  },
} as const;

/**
 * The schedule's rows whose `kept` words are walked (the addendum to round e5 for filed
 * mail; the public truth round, PT2, PT8, PT12 and PT13, for the rest). The other rows' periods
 * are held by `schedule`'s tests, and their words are not walked here yet.
 */
const walkedKept: ReadonlySet<string> = new Set([
  "filed_mail",
  "attachments",
  "waitlist",
  "waitlist_site",
  "form_details",
  "made_files",
  "work_desk",
  "live_location",
  "kept_sign_ins",
  "vault",
  "export_links",
  "receipts",
  "retired_mail_addresses",
]);

/**
 * The published schedule's words, as `/trust` shows them (PT16): every row's reason, every floor's
 * reason, and the kept words of the rows above. The schedule for a place that says nothing of its
 * own is keyed `retention.<class>.<field>`; a place whose row differs adds each different text
 * once, keyed by the first such place in name order: `retention.in.messages.floor.<obligation>`.
 */
function scheduleStatements(into: Map<string, string>) {
  const { schedule, differences } = publishedSchedule(controlPlane);
  const seen = new Set<string>();
  const add = (key: string, text: string) => {
    if (seen.has(text)) return;
    seen.add(text);
    into.set(key, text);
  };
  const rowTexts = (row: (typeof schedule)[number], at: string) => {
    if (walkedKept.has(row.class)) add(`${at}.${row.class}.kept`, row.kept);
    add(`${at}.${row.class}.basis`, row.basis);
    for (const floor of row.floors) {
      add(`${at}.${row.class}.floor.${floor.obligation}`, floor.basis);
    }
  };
  for (const row of schedule) rowTexts(row, "retention");
  for (const { market, rows } of differences.toSorted((a, b) =>
    a.market < b.market ? -1 : a.market > b.market ? 1 : 0
  )) {
    for (const row of rows) rowTexts(row, `retention.${market}`);
  }
}

/** A copy object: words, lists of words, and objects of either. */
type CopyTree = string | CopyTree[] | { [key: string]: CopyTree };

const copyTree: z.ZodType<CopyTree> = z.lazy(() =>
  z.union([z.string(), z.array(copyTree), z.record(z.string(), copyTree)])
);

const words = z.string();

function leaves(value: CopyTree, at: string, into: Map<string, string>) {
  const text = words.safeParse(value);
  if (text.success) {
    into.set(at, text.data);
    return;
  }
  for (const [key, each] of Object.entries(value)) {
    leaves(each, `${at}.${key}`, into);
  }
}

/** The words a market's own entry carries that a person reads: what it sends first, and its line. */
const marketWords = z.object({
  disclosure: z.string().optional(),
  notices: z.record(z.string(), z.string()).optional(),
  safety: z
    .object({ crisisResource: z.string().nullable().optional() })
    .optional(),
});

/**
 * Each distinct text of a market's own words, keyed by the first market (in name order) that has
 * it: `markets.__default__.disclosure`, `markets.kr.notices.thirdParty`. A sentence put into one
 * market's words is a new key, and a changed one is a changed text under its key.
 */
function marketStatements(into: Map<string, string>) {
  const firstWithText = new Map<string, string>();
  for (const [id, entry] of Object.entries(controlPlane.markets).toSorted(
    // By code unit, as a plain sort orders the names, so a key never moves with the locale.
    ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)
  )) {
    const market = marketWords.parse(entry);
    const fields: [string, string | null | undefined][] = [
      ["disclosure", market.disclosure],
      ...Object.entries(market.notices ?? {}).map(
        ([name, text]): [string, string] => [`notices.${name}`, text]
      ),
      ["safety.crisisResource", market.safety?.crisisResource],
    ];
    for (const [field, text] of fields) {
      if (text === undefined || text === null || text === "") continue;
      const seen = `${field}\u0000${text}`;
      if (firstWithText.has(seen)) continue;
      firstWithText.set(seen, id);
      into.set(`markets.${id}.${field}`, text);
    }
  }
}

/** Every public sentence by its key: `trust.sections.google.practices.1`. */
export function publicStatements() {
  const found = new Map<string, string>();
  for (const [prefix, value] of Object.entries(sources)) {
    leaves(copyTree.parse(value), prefix, found);
  }
  marketStatements(found);
  scheduleStatements(found);
  return found;
}
