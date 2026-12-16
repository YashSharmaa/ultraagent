/**
 * A real resolution of an errand, and the escalation it can earn (er-r56; plan rounds 5 and 6).
 * Pure, from the person's own sends (the target) and the watch's log, nothing stored here.
 *
 * Round 5. Each answer is a claim on the errand's one question (yes, no, it depends, unclear), read
 * by one typed question over their own question and the answer's screened gist, with who said it
 * and when (`errandClaims`). Claims are reconciled (`reconcileClaims`): one party's word, both
 * agreeing, or two that differ, naming whose word counts from a small sourced table where one row
 * fits, and naming neither where none does (the pattern of `figuresDisagree` and
 * `statesOnlyWhatStood`: nothing is said that the claims did not say). The plain answer is at most
 * three sentences: what was said, what to do next, and whose word it rests on and when, never
 * compared with the provisional reading (`plainAnswerText`; er-final, EK1). A provisional reading
 * (the send's reply may say it, labelled as provisional) comes only from a
 * question with nothing of theirs in it (`publicQueryOf`), checked twice by a typed question (it can
 * be answered from public sources; it holds nothing about a person), and is our own words checked
 * against its source (`provisionalHeld`). The close says one line (`resolutionLine`): their
 * question, whose word, what they said (the screened gist) and when, with a stance only where it
 * holds (`stanceHolds`, er-fix).
 *
 * Round 6, rebuilt on provable silence (esc, EX1 to EX12; the design review's, after four cold checks):
 * one allowlist (`isReceipt`), one pure predicate (`escalationProof`) that every site calls, one
 * record of the steps whose mail went, one digest over the mail its [Send it] sends. A step is
 * earned only where the organisation's sourced ladder has a next step with a sourced window, that
 * window has passed since the email it counts from (their last send that asked it, or the last
 * step's mail), every reading in the log is a receipt, read whole as one (EX11), and a read went
 * through after the window ended. A refusal or a poor answer never earns it: the person pushes
 * those in words. Its draft says what a rule asks, never that a law is met or breached, and cites
 * the first mail's date, the reference, the promise and the steps already taken, all code-held
 * facts (`escalationWords`).
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import {
  organisationOfDomain,
  ownLadder,
  rungAfter,
  rungWho,
  sectorOfDomain,
} from "../commerce/after-sale/escalation";
import type {
  EscalationBook,
  EscalationLadder,
  EscalationOrganisation,
  EscalationRung,
} from "../control-plane/escalation";
import type { DecideAnswer, DecideQuestion, LlmMessage } from "../ports/llm";
import {
  afterBusinessDays,
  afterCalendarDays,
  beforeHolidaysEnd,
  holidaysWhere,
  regionOfZone,
} from "../safety/when-promised";
import { stripInvisible } from "../safety/untrusted";
import { chanceOfChosen } from "../turn/chance";
import { zonesFor } from "../turn/disclosure";
import { addressIn } from "./chase";
import { shownWords } from "./check";
import {
  domainOfAddress,
  errandReadParked,
  errandReadingsMost,
  errandStanding,
  registrableDomain,
  weekendOf,
} from "./errand";
import type { ErrandReading, ErrandWatchTarget } from "./errand";
import { errandClaimStances } from "./model";
import type {
  ErrandClaimStance,
  MonitorCopy,
  MonitorState,
  MonitorStatus,
} from "./model";

function fill(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (_, key: string) => values[key] ?? ""
  );
}

// Their question --------------------------------------------------------------------------------

/**
 * The one question a send asked, in their own words: the first sentence of their own lines (none
 * quoted with ">") that ends in a question mark, cleaned as a line quotes anything (no link,
 * address or long number). None where they asked in other words.
 */
export function errandQuestionOf(body: string) {
  const own = body
    .split(/\r?\n/u)
    .filter((line) => !/^\s*>/u.test(line))
    .join("\n");
  const asked = /[^.?!\n]*\?/u.exec(own)?.[0];
  return asked === undefined ? undefined : shownWords(asked.trim(), 200);
}

const firstPerson = () =>
  /\b(?:i|i'm|i've|i'd|i'll|me|my|mine|we|we're|our|ours|us|myself|please|kindly|hi|hello|dear)\b/giu;

/**
 * A question as a public search may carry it, with nothing of theirs in it (critic high 6): no
 * address, link or number (a booking, a ticket, a phone, a flight), no booking-reference shape, no
 * first-person words. None when too little is left to ask. This is the pre-filter; the typed
 * check (`publicCheckQuestions`) must still say both that public sources can answer it and that it
 * holds nothing about a person before it goes anywhere.
 */
export function publicQueryOf(question: string) {
  const kept = question
    .normalize("NFKC")
    .replaceAll(/https?:\/\/\S+/giu, " ")
    .replaceAll(/\S+@\S+/gu, " ")
    // A booking or ticket reference: letters and digits mixed, five or more.
    .replaceAll(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{5,}\b/gu, " ")
    .replaceAll(/\b[A-Z0-9]{2}\s?\d{2,4}\b/gu, " ")
    .replaceAll(/\d[\d\s/-]*/gu, " ")
    .replaceAll(firstPerson(), " ")
    .replaceAll(/[^\p{L}\p{M}\s'?-]/gu, " ")
    .replaceAll(/\s+/gu, " ");
  // Letters, their marks, spaces and ' ? - are all that is left, so no tag; and nothing a person
  // cannot see (a variation selector is a mark), so it goes to a model as it is (SCV-PV20).
  const cleaned = stripInvisible(kept).trim();
  const words = cleaned.split(" ").filter((word) => word.length > 1);
  if (words.length < 4) return undefined;
  return cleaned.slice(0, 160);
}

// The typed questions ---------------------------------------------------------------------------

const errandClaimQuestionId = "errand_claim";
const errandClaimPrefix = "errand-claim-v1";

/** What an answer says to their question: one typed choice. */
export function errandClaimQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [asDecideQuestion(prompts.question("question/errand.claim"))];
}

/** Its cache key: the code's own while its seed serves (decision PRG70). */
export function errandClaimKey(prompts: RegistryView) {
  return prompts.cacheKeyOf(errandClaimPrefix, ["question/errand.claim"]);
}

/**
 * The claim question's input. Each field comes made ready by its caller (SCV-PV20): their own
 * question as data, and a gist written from words the screen passed, as data too; this only cuts.
 */
export function errandClaimInput(
  question: string,
  gist: string
): readonly LlmMessage[] {
  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: `question: ${question.slice(0, 200)}\nreply: ${gist.slice(0, 200)}`,
        },
      ],
    },
  ];
}

/**
 * The stance, settled (er-esc, EG2): the typed answer where it is one of the options and sure
 * enough; otherwise `unsure` (fail closed), kept apart from a sure `unclear`, so nothing below the
 * sure line is ever read as "it does not answer".
 */
export function errandClaimRead(
  answers: readonly DecideAnswer[] | undefined,
  sureFrom: number
): ErrandClaimStance {
  const answer = answers?.find((each) => each.id === errandClaimQuestionId);
  const stance = errandClaimStances.find(
    (each) => each !== "unsure" && each === answer?.value
  );
  const chance = chanceOfChosen(answer);
  if (stance === undefined || chance === undefined || chance < sureFrom) {
    return "unsure";
  }
  return stance;
}

/** Whether a stance says something to the question: yes, no or it depends. Never unclear or unsure. */
export function stanceDefinite(
  stance: ErrandClaimStance | undefined
): stance is "yes" | "no" | "depends" {
  return stance === "yes" || stance === "no" || stance === "depends";
}

const publicCheckPrefix = "errand-public-v1";
const publicAnswerableId = "public_answerable";
const holdsPersonalId = "holds_personal";

/**
 * Two typed checks on a public query before any search (critic high 6): it can be answered from
 * public sources (an airport's, an airline's or a government's own pages), and it holds nothing
 * about a person. Both must be sure.
 */
export function publicCheckQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return publicCheckArtifacts.map((id) =>
    asDecideQuestion(prompts.question(id))
  );
}

const publicCheckArtifacts = [
  "question/monitor.public-answerable",
  "question/monitor.holds-personal",
] as const;

/** Its cache key: the code's own while its seeds serve (decision PRG70). */
export function publicCheckKey(prompts: RegistryView) {
  return prompts.cacheKeyOf(publicCheckPrefix, publicCheckArtifacts);
}

/** The public check's input: `publicQueryOf`'s query, which holds nothing to make ready. */
export function publicCheckInput(query: string): readonly LlmMessage[] {
  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: `query: ${query.slice(0, 200)}`,
        },
      ],
    },
  ];
}

function predicate(
  answers: readonly DecideAnswer[] | undefined,
  id: string,
  sureFrom: number
) {
  const answer = answers?.find((each) => each.id === id);
  const chance = chanceOfChosen(answer);
  if (answer === undefined || chance === undefined || chance < sureFrom) {
    return undefined;
  }
  return answer.value === true || answer.value === "true";
}

/** Whether both checks said, sure, that the query is public and holds nothing personal. */
export function publicCheckRead(
  answers: readonly DecideAnswer[] | undefined,
  sureFrom: number
) {
  return (
    predicate(answers, publicAnswerableId, sureFrom) === true &&
    predicate(answers, holdsPersonalId, sureFrom) === false
  );
}

const provisionalHeldPrefix = "errand-provisional-held-v1";
const provisionalHeldId = "provisional_held";

/** The judge of a provisional reading: does its source's own text state it? */
export function provisionalHeldQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [
    asDecideQuestion(prompts.question("question/monitor.provisional-held")),
  ];
}

/** Its cache key: the code's own while its seed serves (decision PRG70). */
export function provisionalHeldKey(prompts: RegistryView) {
  return prompts.cacheKeyOf(provisionalHeldPrefix, [
    "question/monitor.provisional-held",
  ]);
}

/**
 * The judge's input: the reading and its source, each as the screen passed it, made ready as data
 * by the caller (SCV-PV20); this only cuts.
 */
export function provisionalHeldInput(
  reading: string,
  source: string
): readonly LlmMessage[] {
  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: `reading: ${reading.slice(0, 240)}\nsource: ${source.slice(0, 800)}`,
        },
      ],
    },
  ];
}

export function provisionalHeldRead(
  answers: readonly DecideAnswer[] | undefined,
  sureFrom: number
) {
  return predicate(answers, provisionalHeldId, sureFrom) === true;
}

/**
 * A provisional reading as the writer gave it: its words, then a last line "SOURCE <n>" naming one
 * of the numbered results. The words cleaned as a line quotes anything; every figure in them must
 * be in that result's own text. None where it names no result or a figure is not there.
 */
export function provisionalOf(
  written: string,
  results: readonly { readonly url: string; readonly text: string }[]
) {
  const lines = written.trim().split(/\r?\n/u);
  const last = lines.at(-1) ?? "";
  const index = Number(/^\s*SOURCE\s*:?\s*(\d)\s*$/iu.exec(last)?.[1] ?? "0");
  const result = results[index - 1];
  if (result === undefined) return undefined;
  const text = shownWords(lines.slice(0, -1).join(" "), 200);
  if (text === undefined || /\bNONE\b/u.test(text)) return undefined;
  const figures = text.match(/\d+(?:[.,]\d+)?/gu) ?? [];
  if (figures.some((figure) => !result.text.includes(figure))) return undefined;
  return { text, url: result.url };
}

// Claims, reconciled ------------------------------------------------------------------------------

/** One party's newest claim on the question since it was asked. */
export interface ErrandClaim {
  /** The reading it was read from, by its line's key (er-esc): only that reading's line says it. */
  readonly key: string;
  readonly address: string;
  readonly role: "to" | "cc";
  /** How a line names them. */
  readonly who: string;
  readonly stance: ErrandClaimStance;
  /**
   * Whether the reply was read as a whole answer (kind `answer`), never a part answer or a refusal:
   * only a whole answer's stance is ever said, and only a whole answer is filed on a trip (er-fix).
   */
  readonly full: boolean;
  readonly at: number;
  readonly gist?: string | undefined;
  /**
   * What the party is by its own domain, an airline or a booking site, whatever the errand's market
   * (ESW4): whose word counts rests on that alone.
   */
  readonly sector?: EscalationOrganisation["sector"] | undefined;
}

/**
 * Whether their question asks more than one thing (er-fix: the cold check's two-part question): a
 * second question mark, a semicolon, or "and", "or", "also" or "plus" opening a second clause. One
 * stance cannot say which part a reply covers, so a question in parts is never given one: its lines
 * say what the party said (the gist) and no yes or no. This reads toward "in parts", so a miss only
 * ever leaves a stance word out; it never adds one.
 */
export function askedInParts(question: string | undefined) {
  if (question === undefined) return false;
  if ((question.match(/\?/gu)?.length ?? 0) > 1 || question.includes(";")) {
    return true;
  }
  return /\b(?:and|or|also|plus)\b,?\s+(?:do|does|did|is|are|was|were|am|can|could|will|would|should|shall|may|might|must|have|has|had|how|what|when|where|which|who|whom|whose|why|if|whether|i|we)\b/iu.test(
    question
  );
}

/**
 * Whether a claim's stance may be said (er-fix): a whole answer, definite, to a question that asks
 * one thing. A part answer, a refusal or any reply to a question in parts is said by its gist alone.
 */
export function stanceHolds(
  claim: Pick<ErrandClaim, "full" | "stance">,
  question: string | undefined
) {
  return claim.full && stanceDefinite(claim.stance) && !askedInParts(question);
}

const claimKinds: ReadonlySet<string> = new Set([
  "answer",
  "partial",
  "declined",
]);

/**
 * Each party's newest claim since it was last asked, from answers, part answers and refusals that
 * are sure and not automatic, To parties first. A refusal counts as `unclear` whatever was read.
 */
export function errandClaims(
  target: ErrandWatchTarget,
  state: MonitorState,
  book: EscalationBook
): readonly ErrandClaim[] {
  const standing = errandStanding(target, state);
  const claims: ErrandClaim[] = [];
  for (const party of standing.parties) {
    const address = party.address.toLowerCase();
    const newest = standing.told.findLast(
      (told) =>
        told.party === address &&
        told.reading.at >= party.askedAt &&
        claimKinds.has(told.reading.kind) &&
        told.reading.sure &&
        !told.reading.automatic &&
        told.reading.claim !== undefined
    );
    if (newest === undefined) continue;
    const reading: ErrandReading = newest.reading;
    claims.push({
      key: newest.key,
      address: party.address,
      role: party.role,
      who: reading.who,
      stance:
        reading.kind === "declined" ? "unclear" : (reading.claim ?? "unclear"),
      full: reading.kind === "answer",
      at: reading.at,
      gist: reading.gist,
      sector: sectorOfDomain(
        book,
        registrableDomain(domainOfAddress(party.address))
      ),
    });
  }
  return claims.toSorted(
    (one, other) =>
      Number(one.role !== "to") - Number(other.role !== "to") ||
      one.at - other.at
  );
}

export type Reconciled =
  | { readonly kind: "none" }
  | { readonly kind: "one"; readonly claim: ErrandClaim }
  | { readonly kind: "agree"; readonly claims: readonly ErrandClaim[] }
  | {
      readonly kind: "differ";
      readonly claims: readonly [ErrandClaim, ErrandClaim];
      readonly governs?:
        | {
            readonly claim: ErrandClaim;
            readonly why: string;
            readonly source: string;
          }
        | undefined;
    };

/**
 * The claims, reconciled: nothing definite yet (`none`, every claim unclear or unsure), one
 * party's word, all that answered agreeing, or two that differ, with whose word counts where a
 * sourced row fits the question and the two parties' sectors (`book.governs`, sourced in config),
 * and none named otherwise.
 */
export function reconcileClaims(
  claims: readonly ErrandClaim[],
  question: string | undefined,
  book: EscalationBook
): Reconciled {
  const definite = claims.filter(({ stance }) => stanceDefinite(stance));
  const [first, ...rest] = definite;
  if (first === undefined) return { kind: "none" };
  if (rest.length === 0) return { kind: "one", claim: first };
  const other = rest.find(({ stance }) => stance !== first.stance);
  if (other === undefined) return { kind: "agree", claims: definite };
  const row = book.governs.find(
    (each) =>
      question !== undefined &&
      each.about.test(question) &&
      [first, other].some(({ sector }) => sector === each.over) &&
      [first, other].some(({ sector }) => sector === each.under)
  );
  const governing =
    row === undefined
      ? undefined
      : [first, other].find(({ sector }) => sector === row.over);
  return {
    kind: "differ",
    claims: [first, other],
    governs:
      row === undefined || governing === undefined
        ? undefined
        : { claim: governing, why: row.why, source: row.source },
  };
}

// The plain answer --------------------------------------------------------------------------------

function stanceWords(stance: ErrandClaimStance, copy: MonitorCopy) {
  // An unclear or unsure claim is never said as an answer; where one is, it reads as "it depends".
  const words: Readonly<Record<ErrandClaimStance, string>> = {
    yes: copy.errandStanceYes,
    no: copy.errandStanceNo,
    depends: copy.errandStanceDepends,
    unclear: copy.errandStanceDepends,
    unsure: copy.errandStanceDepends,
  };
  return words[stance];
}

function dayShown(at: number, zone: string) {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: zone,
  }).format(at);
}

function gistPart(gist: string | undefined) {
  return gist === undefined ? "" : `: "${gist.replace(/[.\s]+$/u, "")}"`;
}

export interface ProvisionalShown {
  readonly text: string;
  readonly site: string;
  readonly stance?: ErrandClaimStance | undefined;
}

/**
 * What a claim says after its party's name (er-fix): the stance and the gist where the stance holds
 * (`stanceHolds`: a whole answer to a question that asks one thing), and the gist alone otherwise,
 * so a line always carries what they said and never a yes or no a part answer did not give.
 */
function saidOf(
  claim: ErrandClaim,
  question: string | undefined,
  copy: MonitorCopy
) {
  return stanceHolds(claim, question)
    ? ` ${stanceWords(claim.stance, copy)}${gistPart(claim.gist)}`
    : gistPart(claim.gist);
}

/**
 * The claims a plain answer names, by their lines' keys (er-words, EH1): the one party's, or the two
 * an agreement or a difference names. A reply whose claim is not among them is never told by that
 * plain answer: it is told by its own line, with its own gist.
 */
export function plainAnswerNames(reconciled: Reconciled): readonly string[] {
  if (reconciled.kind === "none") return [];
  if (reconciled.kind === "one") return [reconciled.claim.key];
  return reconciled.claims.slice(0, 2).map(({ key }) => key);
}

/**
 * The plain answer (plan round 5): at most three sentences. The first says what was said (one
 * party, both agreeing, or both naming whose word counts, or that it can't be told); the second
 * what to do next; the third whose word it rests on and when. Undefined while no claim is definite.
 *
 * It never compares a reply with the provisional reading (er-final, EK1): "it matches" or "that
 * changes my earlier reading" assumes they saw it, and that cannot be proven, since the reading is
 * marked shown (`toldAt`) when the send's tool returns, not when a reply carried it.
 *
 * The cold check (er-fix): every sentence carries the party's gist, the stance only where it holds
 * (`stanceHolds`), and where it does not (a part answer, a question in parts) no agreement or
 * difference is said either, since the stances were read over a question the replies did not
 * answer whole: each party is said by its own gist.
 *
 * The rule (er-words, EH1): every party a plain answer names is named with its own gist, each with
 * its own stance where that holds, then one short clause on agreement or whose word counts. Where a
 * party it would name has no gist of its own there is no plain answer (undefined), so nothing tells
 * that reply but its own line.
 */
export function plainAnswerText(input: {
  readonly reconciled: Reconciled;
  readonly question: string | undefined;
  readonly zone: string;
  readonly copy: MonitorCopy;
}) {
  const { reconciled, copy, question } = input;
  if (reconciled.kind === "none") return undefined;
  const named = new Set(plainAnswerNames(reconciled));
  const claimsOf: readonly ErrandClaim[] =
    reconciled.kind === "one" ? [reconciled.claim] : reconciled.claims;
  if (
    claimsOf.some(
      ({ key, gist }) => named.has(key) && (gist ?? "").trim() === ""
    )
  ) {
    return undefined;
  }
  const holds = (claim: ErrandClaim) => stanceHolds(claim, question);
  let said: string;
  let next: string;
  let resting: ErrandClaim | undefined;
  switch (reconciled.kind) {
    case "one": {
      const { claim } = reconciled;
      said = fill(copy.errandAnswerSaysOnly, {
        who: claim.who,
        gist: saidOf(claim, question, copy),
      });
      next = !holds(claim)
        ? fill(copy.errandNextRest, { who: claim.who })
        : claim.stance === "depends"
          ? copy.errandNextDepends
          : fill(copy.errandNextWriting, { who: claim.who });
      resting = claim;
      break;
    }
    case "agree": {
      const [one, other] = reconciled.claims;
      if (one === undefined || other === undefined) return undefined;
      if (holds(one) && holds(other)) {
        said = fill(copy.errandAnswerAgree, {
          who: one.who,
          gist: saidOf(one, question, copy),
          other: other.who,
          otherGist: saidOf(other, question, copy),
        });
        next =
          one.stance === "depends"
            ? copy.errandNextDepends
            : copy.errandNextDone;
      } else {
        said = fill(copy.errandAnswerEach, {
          who: one.who,
          gist: saidOf(one, question, copy),
          other: other.who,
          otherGist: saidOf(other, question, copy),
        });
        next = fill(copy.errandNextRest, { who: one.who });
      }
      resting = one;
      break;
    }
    case "differ": {
      const [one, other] = reconciled.claims;
      const { governs } = reconciled;
      const stated = holds(one) && holds(other);
      const values = {
        who: one.who,
        other: other.who,
        gist: saidOf(one, question, copy),
        otherGist: saidOf(other, question, copy),
      };
      if (governs === undefined) {
        said = fill(
          stated ? copy.errandAnswerDifferOpen : copy.errandAnswerEach,
          values
        );
        next = copy.errandNextWhich;
        resting = undefined;
      } else {
        said = fill(
          stated ? copy.errandAnswerDiffer : copy.errandAnswerEachGoverns,
          { ...values, governs: governs.claim.who, why: governs.why }
        );
        next = fill(copy.errandNextWriting, { who: governs.claim.who });
        resting = governs.claim;
      }
      break;
    }
  }
  const sentences = [said, next];
  if (resting !== undefined) {
    sentences.push(
      fill(copy.errandOnWord, {
        who: resting.who,
        date: dayShown(resting.at, input.zone),
      })
    );
  }
  return sentences.join(" ");
}

/** The provisional reading as a line or the card says it, labelled, naming who will confirm. */
export function provisionalLine(
  provisional: ProvisionalShown,
  who: string,
  copy: MonitorCopy
) {
  return fill(copy.errandProvisional, {
    text: provisional.text.replace(/[.\s]+$/u, ""),
    site: provisional.site,
    who,
  });
}

// The close ---------------------------------------------------------------------------------------

/** The claim whose word a reconciliation rests on, where one does. */
export function restingClaim(reconciled: Reconciled) {
  return reconciled.kind === "one"
    ? reconciled.claim
    : reconciled.kind === "agree"
      ? reconciled.claims[0]
      : reconciled.kind === "differ"
        ? reconciled.governs?.claim
        : undefined;
}

/** The most a resolution line holds: the errand row's and the trip's own bound. */
const resolutionMost = 200;

/**
 * The one line an errand closes with (plan round 5): their own question, whose word settled it, what
 * they actually said (the gist) and when. The cold check (er-fix): a line that said only "said no"
 * to a question in two parts, of a reply that covered one, told them the wrong thing, so the gist
 * is always carried and the stance only where it holds (`stanceHolds`). Their question is cut
 * before the gist ever is, to fit the row's 200 characters. Undefined while no claim is definite,
 * or where there is neither a stance that holds nor a gist to say.
 */
export function resolutionLine(input: {
  readonly reconciled: Reconciled;
  readonly question: string | undefined;
  readonly zone: string;
  readonly copy: MonitorCopy;
}) {
  const { copy, question } = input;
  const claim = restingClaim(input.reconciled);
  if (claim === undefined) return undefined;
  if (!stanceHolds(claim, question) && claim.gist === undefined) {
    return undefined;
  }
  const values = {
    who: claim.who,
    said: saidOf(claim, question, copy),
    date: dayShown(claim.at, input.zone),
  };
  const bare = fill(copy.errandResolutionNoQuestion, values);
  if (question === undefined) {
    return bare.length <= resolutionMost
      ? bare
      : `${bare.slice(0, resolutionMost - 1).trimEnd()}…`;
  }
  const asked = question.replace(/[?\s]+$/u, "?");
  const whole = fill(copy.errandResolution, { ...values, question: asked });
  if (whole.length <= resolutionMost) return whole;
  // Their question is cut, never the gist: what was said is the line's point.
  const room = resolutionMost - (whole.length - asked.length) - 1;
  if (room < 12) {
    return bare.length <= resolutionMost
      ? bare
      : `${bare.slice(0, resolutionMost - 1).trimEnd()}…`;
  }
  return fill(copy.errandResolution, {
    ...values,
    question: `${asked.slice(0, room).trimEnd()}…`,
  });
}

/**
 * The close-out a [Tell them it's sorted] drafts, for the parties that have not given the answer
 * themselves: code's own words, never a model's, sent only on their tap of [Send it].
 *
 * It says "answered" only where the claim's stance holds (`stanceHolds`: a whole answer to a
 * question that asks one thing; er-ship, EI4). A part answer, or any reply to a question in parts,
 * did not answer the question, so the close-out says that the party replied and what they said
 * (the gist), and never that they answered.
 */
export function closeOutDraft(input: {
  readonly target: ErrandWatchTarget;
  readonly claim: Pick<
    ErrandClaim,
    "address" | "who" | "at" | "full" | "stance" | "gist"
  >;
  readonly zone: string;
  readonly copy: MonitorCopy;
}) {
  const { claim, copy } = input;
  const to = input.target.errand.parties
    .map(({ address }) => address)
    .filter((address) => address.toLowerCase() !== claim.address.toLowerCase());
  if (to.length === 0) return undefined;
  const subject = input.target.errand.subject ?? "my email";
  const values = {
    who: claim.who,
    date: dayShown(claim.at, input.zone),
    gist: gistPart(claim.gist),
  };
  return {
    to,
    subject: fill(copy.errandCloseOutSubject, { subject }).slice(0, 200),
    words: fill(
      stanceHolds(claim, input.target.errand.question)
        ? copy.errandCloseOutWords
        : copy.errandCloseOutWordsSaid,
      values
    ),
  };
}

// Escalation on provable silence (esc, EX1) ----------------------------------------------------

/**
 * Whether a reading is a receipt (esc, EX1, EX11; the design review's): code proves it automatic by its
 * headers, the typed question is sure it is an acknowledgement, its whole text was read too and was
 * only an acknowledgement at the stricter receipt line (`wholeAck`), and it is no mail claiming a
 * party's name. Nothing else is one: an allowlist, so a kind, a sureness, a proof or a body nobody
 * read reads as a reply. The first words alone never make one: a ticket system's second mail can
 * open with its boilerplate and answer below it (the cold check's IndiGo update).
 */
export function isReceipt(reading: ErrandReading) {
  return (
    reading.automatic &&
    reading.kind === "acknowledged" &&
    reading.sure &&
    reading.wholeAck === true &&
    reading.proof !== "claimed"
  );
}

/**
 * Whether an escalation could ever rest on an errand's receipts (esc, EX11): the organisation of
 * its own first party, by its registrable domain and in the errand's market (ESW4), has its own
 * ladder with a step that has a window. Only there is an automatic acknowledgement read whole,
 * which costs a read of its body and one more typed question; anywhere else no step can be offered,
 * and its first words' reading stands as it always did.
 */
export function receiptsCanEscalate(
  target: Pick<ErrandWatchTarget, "from">,
  book: EscalationBook,
  market: string
) {
  const organisation = organisationOfDomain(
    book,
    registrableDomain(domainOfAddress(addressIn(target.from))),
    market
  );
  if (organisation === undefined) return false;
  return (
    ownLadder(book, organisation)?.rungs.some(
      (rung) => rung.after !== undefined
    ) ?? false
  );
}

/**
 * Where an errand stands on its organisation's own ladder (esc, EX2; ESW5, ESW6): the organisation
 * of its own first party in the errand's market, the steps that are for it, and the step after
 * those whose mail went or which they lodged, in order, with the person's state or territory where
 * their own zone tells it (ESW11), which picks a portal step's own page (ESW8).
 */
interface EscalationPlace {
  readonly organisation: EscalationOrganisation;
  /** The organisation's own ladder: only the steps that are for it (ESW5). */
  readonly ladder: EscalationLadder;
  /** The step after those done, and its place on that ladder. */
  readonly rung: EscalationRung;
  readonly index: number;
  readonly region?: string | undefined;
}

/** The errand as its place is read: what the proof reads, and the market it is in (ESW4). */
interface EscalationWatch {
  readonly status: MonitorStatus;
  readonly target: ErrandWatchTarget;
  readonly state: MonitorState;
  readonly market: string;
}

/**
 * An errand's organisation and its own ladder (ESW4, ESW5), on an active watch whose record reads,
 * or none: the organisation of its own first party in the errand's market, the steps that are for
 * it, and the person's state or territory where their own zone (`zone`, where known) tells it.
 */
export function escalationLadder(
  watch: Pick<EscalationWatch, "status" | "target" | "market">,
  book: EscalationBook,
  zone?: string
) {
  const { target } = watch;
  if (watch.status !== "active") return undefined;
  if (target.escalation?.unreadable === true) return undefined;
  const organisation = organisationOfDomain(
    book,
    registrableDomain(domainOfAddress(addressIn(target.from))),
    watch.market
  );
  if (organisation === undefined) return undefined;
  const ladder = ownLadder(book, organisation);
  if (ladder === undefined) return undefined;
  return {
    organisation,
    ladder,
    region: regionOfZone(book.workingDays, watch.market, zone),
  };
}

/**
 * The step an errand stands at (ESW6): the step after those whose mail went or which they lodged,
 * in order, on its organisation's own ladder, or none. What the proof (EX1), a portal step's lodging
 * and a step chosen on [Take it further] (ESW7) all read.
 */
export function escalationPlace(
  watch: Pick<EscalationWatch, "status" | "target" | "market">,
  book: EscalationBook,
  zone?: string
): EscalationPlace | undefined {
  const own = escalationLadder(watch, book, zone);
  if (own === undefined) return undefined;
  const next = rungAfter(own.ladder, watch.target.escalation?.sent ?? []);
  if (next === undefined) return undefined;
  return { ...own, rung: next.rung, index: next.index };
}

/**
 * The place a lodging at `step` is for (ESW6, ESW21): where the errand still stands at that place on
 * its organisation's own ladder and the step there is a portal step not given on their choice alone;
 * else none. [I've lodged it] reads it before its write and again on the row as the write locked it,
 * so a second tap, at its own time and under a digest of its own, finds the errand past that step
 * and keeps nothing.
 */
export function lodgeablePlace(
  watch: Pick<EscalationWatch, "status" | "target" | "market">,
  book: EscalationBook,
  step: number,
  zone?: string
) {
  const place = escalationPlace(watch, book, zone);
  if (place === undefined || place.index !== step) return undefined;
  if (place.rung.kind !== "portal" || place.rung.choice === true) {
    return undefined;
  }
  return place;
}

/** What an escalation's offer, draft, claim and send all rest on (esc, EX1). */
interface EscalationProof extends EscalationPlace {
  /**
   * When the email the window counts from went: their last send that asked it, or the previous
   * step's mail, whichever is later. Never a chaser or any other send that asked nothing, so it is
   * not always when they last wrote, and no text says it is (esc, EX12).
   */
  readonly anchor: number;
  /** When its window ended: the window from the anchor, or a receipt's later promise. */
  readonly lapsedAt: number;
}

/**
 * Whether an errand's next escalation step is earned now, on provable silence only (esc, EX1, the
 * one function every site calls: the look's offer, the draft, the claim and the send). All of these
 * hold, or there is no proof:
 *
 * - The watch is active, and its escalation record reads.
 * - The step: the organisation of the errand's own first party (`target.from`) by its registrable
 *   domain, its sector's and market's ladder, and the step after those whose mail went, in order
 *   (`rungAfter`), which has a sourced window (`after`). A step with none is never offered.
 * - Silence: every reading in the watch's log is a receipt (`isReceipt`), whoever it is from, of
 *   whatever kind and at whatever time: no party, time, kind or claim filter. A reply of any kind
 *   from anyone (a party, another desk on the thread, a claimed name), sure or unsure, blocks it,
 *   and so does an acknowledgement whose whole text was not read as one (EX11), and a log at its
 *   cap, which may have let a promise go.
 * - Lapse: `now` is at or past `lapsedAt`, the window counted from the anchor (their last asking
 *   send, or the previous step's mail, whichever is later), or any receipt's later promise. Counted
 *   on their own calendar (ESW9, ESW15, ESW16): their zone's dates, or every zone their country
 *   spans; the organisation's weekend; and the holidays of each state they could be in, the latest
 *   end kept.
 * - Within the lists: `lapsedAt` comes before the market's last listed holiday begins anywhere
 *   (`beforeHolidaysEnd`, ESW17), so no count that read a day its lists do not hold is offered.
 * - Looked: the read is not parked, and a read went through at or after `lapsedAt`.
 */
export function escalationProof(
  watch: EscalationWatch,
  now: number,
  book: EscalationBook,
  /** The person's own zone, where known: business days are theirs (ESW9). */
  zone?: string
): EscalationProof | undefined {
  const { target, state } = watch;
  const place = escalationPlace(watch, book, zone);
  const window = place?.rung.after;
  if (place === undefined || window === undefined) return undefined;
  // A step given only on their choice is never offered, whatever window a book gives it (ESW7).
  if (place.rung.kind === "portal" && place.rung.choice === true) {
    return undefined;
  }
  const sent = target.escalation?.sent ?? [];
  const readings = Object.values(state.reply?.errand?.readings ?? {});
  if (readings.length >= errandReadingsMost) return undefined;
  if (!readings.every((reading) => isReceipt(reading))) return undefined;
  const anchor = Math.max(target.errand.sentAt, sent.at(-1)?.at ?? 0);
  // Days as the person lives them (ESW9, ESW15, ESW16): their own zone's dates, or every zone their
  // market's country spans where it is not known (a market of the book is one country's own,
  // `tests/docs/escalation-sources.test.ts`), the latest end kept (V7); for working days, the
  // organisation's weekend and the holidays of each state they could be in, each list on its own.
  const zones = zonesFor(zone, watch.market.toUpperCase());
  const ends =
    window.count === "business"
      ? afterBusinessDays(anchor, window.days, {
          weekend: weekendOf(target.from),
          zones,
          holidays: holidaysWhere(book.workingDays, watch.market, zone),
        })
      : afterCalendarDays(anchor, window.days, zones);
  const lapsedAt = Math.max(
    ends,
    ...readings.map(({ promisedBy }) => promisedBy ?? 0)
  );
  if (now < lapsedAt) return undefined;
  // Never past the holidays its market's lists hold, with their last day to spare (ESW17).
  if (!beforeHolidaysEnd(book.workingDays, watch.market, lapsedAt)) {
    return undefined;
  }
  const read = state.reply?.errand?.read;
  if (errandReadParked(state) || (read?.okAt ?? 0) < lapsedAt) {
    return undefined;
  }
  return { ...place, anchor, lapsedAt };
}

/** Whether a proof is for the step and the window a draft was made for: what a draft is bound to (EX5). */
export function sameEscalation(
  proof: EscalationProof | undefined,
  drafted: { readonly rung: string; readonly anchor: number }
) {
  return (
    proof !== undefined &&
    proof.rung.id === drafted.rung &&
    proof.anchor === drafted.anchor
  );
}

/**
 * A day as an escalation's line or words name it (ESW20): "1 Dec" on a line, "1 December 2026" in
 * words, in the person's own zone or their market's country's first (`dayZoneOf`), and with "UTC"
 * said where neither is known, never UTC's day unsaid. Every market the book holds has its
 * country's zones, so that is never reached there (`tests/docs/escalation-sources.test.ts`).
 */
export function escalationDay(
  at: number,
  zone: string | undefined,
  month: "short" | "long"
) {
  const timeZone = zone ?? "UTC";
  const shown = new Intl.DateTimeFormat(
    "en-GB",
    month === "long"
      ? { day: "numeric", month: "long", year: "numeric", timeZone }
      : { day: "numeric", month: "short", timeZone }
  ).format(at);
  return zone === undefined ? `${shown} (UTC)` : shown;
}

/**
 * The step's offer, on a line of its own (esc, EX6, EX12): who has not answered the email the
 * window counts from, named by its day (the proof's anchor, never said to be when they last wrote:
 * a chaser they sent since never moves it), that only automatic replies came after that email
 * where any did, and the step by its own name, with what its tap shows: the mail for a mail step,
 * the link and the text to paste for a portal. Code's words over code-held facts.
 */
export function escalationOfferText(input: {
  readonly proof: EscalationProof;
  readonly state: MonitorState;
  /** The zone their days are shown in (`dayZoneOf`); none, UTC's, said (ESW20). */
  readonly zone: string | undefined;
  readonly copy: MonitorCopy;
}) {
  const { proof, copy } = input;
  // The proof holds, so every reading is a receipt: only those after that email came to it.
  const receipts = Object.values(
    input.state.reply?.errand?.readings ?? {}
  ).some(({ at }) => at >= proof.anchor);
  return fill(
    proof.rung.kind === "portal"
      ? copy.errandEscalationOfferPortal
      : copy.errandEscalationOffer,
    {
      organisation: proof.organisation.name,
      date: escalationDay(proof.anchor, input.zone, "short"),
      receipts: receipts ? copy.errandEscalationReceipts : "",
      who: rungWho(proof.rung, proof.organisation, proof.region),
    }
  );
}

/**
 * An escalation's words, in code (plan round 6; esc, EX5): the first mail's date, their own
 * question, the reference and the latest promise its receipts gave, each earlier step whose mail
 * went or which they lodged, by its place on the organisation's own ladder, and what the rule asks,
 * by its name. Never that a law was met or breached, and never a window: our pacing is no deadline
 * (ESW2). Drafted only on a proof, so the log holds nothing but receipts and "I have not had an
 * answer" is never said after a refusal or any other reply. With no stored question (er-words,
 * EH4) the mail says what it was about, by its subject where it had one, and never presents the
 * subject as their question. It closes with their own line that an AI assistant helped write it
 * and that they checked it (`errandEscalationClosing`; the founder, 2026-11-27, ESW12): true only
 * because they approve these exact words before anything goes (EX5). Their keep-out list is checked
 * on these words before the card and again at the send, as on every mail.
 */
export function escalationWords(input: {
  readonly target: ErrandWatchTarget;
  readonly state: MonitorState;
  readonly proof: EscalationProof;
  /** The zone their days are shown in (`dayZoneOf`); none, UTC's, said (ESW20). */
  readonly zone: string | undefined;
  readonly copy: MonitorCopy;
}) {
  const { target, copy, proof } = input;
  const receipts = Object.values(input.state.reply?.errand?.readings ?? {})
    .filter((reading) => isReceipt(reading))
    .toSorted((one, other) => one.at - other.at);
  const ref = receipts.findLast((reading) => reading.ref !== undefined)?.ref;
  const promised = Math.max(
    0,
    ...receipts.map(({ promisedBy }) => promisedBy ?? 0)
  );
  const first = Math.min(
    target.errand.sentAt,
    ...target.errand.parties.map(
      ({ askedAt }) => askedAt ?? target.errand.sentAt
    )
  );
  const day = (at: number) => escalationDay(at, input.zone, "long");
  const steps = (target.escalation?.sent ?? [])
    .flatMap(({ rung: id, at }, index) => {
      // What went is the ladder's own first steps in order (the proof's place), so each is its own.
      const rung = proof.ladder.rungs[index];
      return rung?.id !== id
        ? []
        : [
            fill(copy.errandEscalationStep, {
              who: rungWho(rung, proof.organisation, proof.region),
              date: day(at),
            }),
          ];
    })
    .join("");
  const { question } = target.errand;
  const subject = target.errand.subject?.trim();
  const about = subject === undefined || subject === "" ? undefined : subject;
  return fill(
    question === undefined
      ? copy.errandEscalationWordsAbout
      : copy.errandEscalationWords,
    {
      organisation: proof.organisation.name,
      first: day(first),
      question: question?.replace(/[?\s]+$/u, "?") ?? "",
      about:
        about === undefined
          ? ""
          : fill(copy.errandEscalationAbout, { subject: about }),
      ref: ref === undefined ? "" : fill(copy.errandEscalationRef, { ref }),
      promise:
        promised === 0
          ? ""
          : fill(copy.errandEscalationPromise, { promised: day(promised) }),
      steps,
      rule:
        proof.rung.rule === undefined
          ? ""
          : fill(copy.errandEscalationRule, {
              rule: proof.rung.rule.name,
              asks: proof.rung.rule.asks,
            }),
      closing: copy.errandEscalationClosing,
    }
  );
}
