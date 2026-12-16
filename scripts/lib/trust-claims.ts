/**
 * What `/trust` may say, held to what the declarations behind it say (decision LHG7). The page is
 * written from the statement the server gives (`publicStatement` in core/compliance/public-record.ts)
 * and from the words in config/public-pages.ts; a vendor's own sentences reach it from that
 * vendor's data-handling declaration (`adapters/<port>/<vendor>/definition.ts`), each where
 * web/components/trust/statement.tsx shows it. So a forbidden phrase is judged by whose words it
 * stands in:
 *
 * - in our own words (headings, intros, every sentence a declaration did not give), every one
 *   fails, as it always has;
 * - in a vendor's sentence, it passes only as the words of the code's own declaration, for a
 *   vendor on the statement the page was written from, and no more often than the statement shows
 *   them;
 * - and where that sentence says retention is off, only where zero retention is held for us with
 *   evidence. A sentence saying it is not ours ("not on our plan", "until ... approved",
 *   "unavailable") passes as the declaration's own.
 *
 * The statement says which vendors the page lists and on what day a person checked each account
 * setting; every word is read from the code's declaration, so a server whose statement says
 * something else fails here. `scripts/e2e-ops.ts` reads its own server's page with this, and
 * `tests/trust/page-claims.test.tsx` the live page and the real component's.
 */
import type {
  PublicStatement,
  VendorLine,
} from "../../core/compliance/public-record.ts";
import { attestationExpiresAt } from "../../core/control-plane/decide.ts";
import type { DataHandling } from "../../core/control-plane/types.ts";

/** Saying retention is off, which research and decision 21 say never to say unless it is true. */
const zeroRetention: readonly RegExp[] = [
  /zero[- ]?(?:data[- ]?)?retention/iu,
  /\bzdr\b/iu,
];

/** What no config here supports, said as the page's own. */
export const forbiddenClaims: readonly RegExp[] = [
  ...zeroRetention,
  /in[- ]country/iu,
  /in[- ]region/iu,
  /never leaves/iu,
  /stays? in (?:the )?(?:country|region)/iu,
  /not stored/iu,
  /deleted immediately/iu,
  /hipaa compliant/iu,
  /end[- ]to[- ]end encrypted/iu,
];

/** One thing the page says that its declarations do not, and the phrase it concerns, if any. */
export interface TrustFinding {
  readonly claim: RegExp | undefined;
  /** The adapter whose declared words it is about, or undefined for our own words. */
  readonly adapter: string | undefined;
  readonly detail: string;
}

/** Where a vendor's words were set aside; it cannot join two words of ours into a phrase. */
const setAside = "";

const namedEntities = new Map([
  ["amp", "&"],
  ["apos", "'"],
  ["gt", ">"],
  ["lt", "<"],
  ["nbsp", " "],
  ["quot", '"'],
]);

function decoded(text: string) {
  return text.replaceAll(
    /&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z]+));/giu,
    (whole: string, hex?: string, decimal?: string, name?: string) => {
      if (name !== undefined) {
        return namedEntities.get(name.toLowerCase()) ?? whole;
      }
      const point =
        hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
      return point <= 0x10_ffff ? String.fromCodePoint(point) : whole;
    }
  );
}

function normalized(text: string) {
  return text.replaceAll(/\s+/gu, " ").trim();
}

/** What a person reads on a page, a text node to a line, as the page's markup separates them. */
function pageWords(html: string) {
  return html
    .replaceAll(/<(script|style)\b[\s\S]*?<\/\1>/giu, "<>")
    .split(/<[^>]*>/u)
    .map((node) => normalized(decoded(node)))
    .filter((node) => node !== "")
    .join("\n");
}

/** A vendor the statement lists, read with the code's own declaration for it. */
interface Listed {
  readonly adapter: string;
  readonly handling: DataHandling;
  /** Each account setting the page shows, with the day a person checked it, from the plane. */
  readonly checks: VendorLine["checks"];
}

/** A vendor's words on the page, from one field of its declaration. */
interface Declared {
  readonly vendor: Listed;
  readonly field: string;
  readonly text: string;
  /** For an account setting's own words (its check and its value), the setting. */
  readonly setting: string | undefined;
}

/**
 * The words a declaration puts on `/trust`, each where web/components/trust/statement.tsx shows it
 * once: the notes on where it processes, stores and keeps metadata and on who may look (`Place`),
 * the conditions on who may look, the carve-outs where zero retention is active (`strongerTerms`),
 * each account setting and its value (`line.checks`), each named exception's note, and the legal
 * entity and its country (`UNKNOWN` is said in our words). A vendor's name is not among them: it
 * stands in many places, so a phrase in one is read as ours.
 */
function declaredWords(vendor: Listed): readonly Declared[] {
  const { handling } = vendor;
  const words: Declared[] = [];
  const add = (field: string, text: string | undefined, setting?: string) => {
    const said = normalized(text ?? "");
    if (said !== "") words.push({ vendor, field, text: said, setting });
  };
  for (const place of [
    "processing",
    "atRest",
    "metadata",
    "humanAccess",
  ] as const) {
    add(`${place}.note`, handling[place].note);
  }
  for (const [at, condition] of (
    handling.humanAccess.conditions ?? []
  ).entries()) {
    add(`humanAccess.conditions.${String(at)}`, condition);
  }
  const { zdr } = handling.retention;
  if (zdr.activeForUs) {
    for (const [at, carveOut] of zdr.carveOuts.entries()) {
      add(`retention.zdr.carveOuts.${String(at)}`, carveOut);
    }
  }
  for (const { id, check, expected } of handling.requiredAttestations) {
    add(`requiredAttestations.${id}.check`, check, id);
    add(`requiredAttestations.${id}.expected`, expected, id);
  }
  for (const [at, { note }] of handling.namedExceptions.entries()) {
    add(`namedExceptions.${String(at)}.note`, note);
  }
  for (const [feature, { namedExceptions }] of Object.entries(
    handling.features
  )) {
    for (const [at, { note }] of (namedExceptions ?? []).entries()) {
      add(`features.${feature}.namedExceptions.${String(at)}.note`, note);
    }
  }
  add("vendor.legalEntity", handling.vendor.legalEntity);
  if (handling.vendor.parentJurisdiction !== "UNKNOWN") {
    add("vendor.parentJurisdiction", handling.vendor.parentJurisdiction);
  }
  return words;
}

interface Mention {
  readonly claim: RegExp;
  readonly at: number;
  readonly said: string;
}

function mentionsIn(text: string): readonly Mention[] {
  return zeroRetention.flatMap((claim) =>
    [...text.matchAll(new RegExp(claim.source, "giu"))].map((match) => ({
      claim,
      at: match.index,
      said: match[0],
    }))
  );
}

/**
 * Whether a mention says zero retention is not ours, in the three ways the declarations put it:
 * "its zero retention is not on our plan", "until zero retention is approved for us", "while Zero
 * Retention Mode is unavailable". Anything else is read as saying it is on, so a new way of saying
 * no fails until it is added here and its declaration read.
 */
function denies(text: string, { at, said }: Mention) {
  const before = text.slice(0, at);
  const after = text.slice(at + said.length);
  return (
    /^(?: mode)? (?:is|are) (?:not (?:on|active|available|offered|approved|enabled)|unavailable|inactive)\b/iu.test(
      after
    ) ||
    (/\buntil $/iu.test(before) &&
      /^ (?:is|are) (?:approved|active|available|agreed|signed)\b/iu.test(
        after
      ))
  );
}

/** The clause a mention stands in, between semicolons and the ends of sentences. */
function clauseAt(text: string, at: number) {
  const breaks = [...text.matchAll(/;|\.(?= |$)/gu)].map(({ index }) => index);
  const start = Math.max(-1, ...breaks.filter((index) => index < at)) + 1;
  const end = Math.min(text.length, ...breaks.filter((index) => index > at));
  return text.slice(start, end);
}

function names(clause: string, vendor: string) {
  const escaped = vendor.replaceAll(/[$()*+.?[\\\]^{|}]/gu, "\\$&");
  return new RegExp(
    `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`,
    "u"
  ).test(clause);
}

/**
 * The account settings a declaration's active zero retention rests on: its required attestations
 * whose own words say zero retention is on. None where its declaration does not have it active.
 */
function zeroRetentionSettings(handling: DataHandling) {
  if (!handling.retention.zdr.activeForUs) return [];
  return handling.requiredAttestations
    .filter(({ check, expected }) =>
      [check, expected].some((words) => {
        const said = normalized(words);
        return mentionsIn(said).some((mention) => !denies(said, mention));
      })
    )
    .map(({ id }) => id);
}

/**
 * A person checked this setting for the vendor, on the day the statement shows beside the code's
 * own words for it, and it had not lapsed when the statement was written (90 days, as
 * `attestationProblems` decides).
 */
function checkedFor(vendor: Listed, setting: string, now: number) {
  const index = vendor.handling.requiredAttestations.findIndex(
    ({ id }) => id === setting
  );
  const shown = vendor.checks[index];
  const at = shown?.at ?? null;
  if (
    at === null ||
    shown?.check !== vendor.handling.requiredAttestations[index]?.check
  ) {
    return false;
  }
  const day = Date.parse(at);
  return Number.isFinite(day) && day <= now && now <= attestationExpiresAt(at);
}

/** The vendor's own zero retention: active, on an agreement on record or on settings a person checked. */
function heldByItsOwn(vendor: Listed, now: number) {
  const { zdr } = vendor.handling.retention;
  if (!zdr.activeForUs) return false;
  if ((zdr.contractRef?.trim() ?? "") !== "") return true;
  const settings = zeroRetentionSettings(vendor.handling);
  return (
    settings.length > 0 &&
    settings.every((setting) => checkedFor(vendor, setting, now))
  );
}

/**
 * Or another vendor's, named in the same clause, whose declaration has it active on settings that
 * this vendor's declaration requires as well and a person checked: memory search's reranker,
 * through OpenRouter's account.
 */
function heldThrough(
  vendor: Listed,
  clause: string,
  code: readonly DataHandling[],
  now: number
) {
  return code.some((other) => {
    if (other.adapterId === vendor.adapter) return false;
    if (!names(clause, other.vendor.name)) return false;
    const settings = zeroRetentionSettings(other);
    return (
      settings.length > 0 &&
      settings.every((setting) => checkedFor(vendor, setting, now))
    );
  });
}

/** A setting's own words, where it is one a vendor's active zero retention rests on, and checked. */
function settingHeld(
  { vendor, setting }: Declared,
  code: readonly DataHandling[],
  now: number
) {
  return (
    setting !== undefined &&
    code.some((handling) =>
      zeroRetentionSettings(handling).includes(setting)
    ) &&
    checkedFor(vendor, setting, now)
  );
}

/** Each mention in a vendor's sentence that says retention is off where nothing holds it for us. */
function unheld(item: Declared, code: readonly DataHandling[], now: number) {
  const { vendor, text } = item;
  return mentionsIn(text).filter((mention) => {
    if (!vendor.handling.retention.zdr.activeForUs && denies(text, mention)) {
      return false;
    }
    return !(
      heldByItsOwn(vendor, now) ||
      settingHeld(item, code, now) ||
      heldThrough(vendor, clauseAt(text, mention.at), code, now)
    );
  });
}

/** A phrase with a little of what stands around it, as a person reads it. */
function around(text: string, at: number, length: number) {
  return text
    .slice(Math.max(0, at - 70), at + length + 70)
    .replaceAll(setAside, "…")
    .replaceAll("\n", " | ")
    .trim();
}

/**
 * What a page claims that its declarations do not: each forbidden phrase in our own words; each
 * vendor's sentence shown more often than the statement carries it, or for a vendor the code does
 * not declare; and each sentence saying retention is off where zero retention is not held for us
 * with evidence. `statement` is the one the page was written from, and `declarations` the code's
 * own (`adapterRegistry`).
 */
export function trustPageFindings(
  html: string,
  statement: PublicStatement,
  declarations: readonly DataHandling[]
): readonly TrustFinding[] {
  const ours = new Map(
    declarations.map((handling) => [handling.adapterId, handling])
  );
  const findings: TrustFinding[] = [];
  const listed = statement.vendors.flatMap((line): Listed[] => {
    const handling = ours.get(line.adapter);
    if (handling !== undefined) {
      return [{ adapter: line.adapter, handling, checks: line.checks }];
    }
    findings.push({
      claim: undefined,
      adapter: line.adapter,
      detail: `lists "${line.adapter}", which the code does not declare, so none of its words count as a vendor's`,
    });
    return [];
  });
  const carrying = listed
    .flatMap(declaredWords)
    .filter(({ text }) => forbiddenClaims.some((claim) => claim.test(text)));
  const carried = new Map<string, number>();
  for (const { text } of carrying) {
    carried.set(text, (carried.get(text) ?? 0) + 1);
  }
  let words = pageWords(html);
  const shown = new Set<string>();
  // Longest first, so a sentence inside another is taken with it.
  for (const [text, times] of [...carried].toSorted(
    ([a], [b]) => b.length - a.length
  )) {
    const pieces = words.split(text);
    const found = pieces.length - 1;
    if (found === 0) continue;
    shown.add(text);
    if (found > times) {
      const whose = [
        ...new Set(
          carrying
            .filter((item) => item.text === text)
            .map(({ vendor }) => vendor.adapter)
        ),
      ].join(", ");
      findings.push({
        claim: undefined,
        adapter: undefined,
        detail: `shows ${String(found)} times words its declarations give ${String(times)} times (${whose}): "${text}"`,
      });
    }
    // As many as the statement carries are the vendor's; any more stay, and are read as ours.
    const taken = Math.min(found, times);
    words =
      pieces.slice(0, taken + 1).join(setAside) +
      pieces
        .slice(taken + 1)
        .map((piece) => `${text}${piece}`)
        .join("");
  }
  for (const claim of forbiddenClaims) {
    for (const match of words.matchAll(new RegExp(claim.source, "giu"))) {
      findings.push({
        claim,
        adapter: undefined,
        detail: `says in its own words "${around(words, match.index, match[0].length)}"`,
      });
    }
  }
  for (const item of carrying.filter(({ text }) => shown.has(text))) {
    for (const mention of unheld(item, declarations, statement.generatedAt)) {
      findings.push({
        claim: mention.claim,
        adapter: item.vendor.adapter,
        detail: `shows ${item.vendor.adapter}'s ${item.field}, "${around(item.text, mention.at, mention.said.length)}", which says retention is off where no zero retention is held for it with evidence`,
      });
    }
  }
  return findings;
}
