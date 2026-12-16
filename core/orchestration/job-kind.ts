/**
 * What kind of job an ask is, settled in code before a worker starts (decisions SC5, CC4). The
 * person never names a tool: a product to buy goes the shopping way, a flight to Google Flights in
 * the browser, and live options only a site's own search shows (a hotel, tickets, a table) to the
 * browser, and each comes back as a card. The coordinator names a kind, and one typed request to the
 * decision layer moves it on where it named plain research, or the browser for what is a flight. A
 * word list never decides it (the founders' rule: patterns only pre-filter), and a late, failed or
 * unsure answer keeps the coordinator's kind. The live flight ask of 2026-11-08 ran as research on a
 * search and one travel page and came back as text with no card. Pure.
 */
import { seedPiece } from "../control-plane/registry/pieces";
import type {
  WrittenPiece,
  WrittenWords,
} from "../control-plane/registry/pieces";
import type { SlotText } from "../control-plane/registry/slot-text";
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { capCurrencyIn } from "../browser/spend-cap";
import { readsAsShopping, shoppingQuestions } from "../commerce/shopping";
import type { DecideAnswer, DecideQuestion } from "../ports/llm";
import { chanceOfYes, yesFrom } from "../turn/chance";
import type { TaskKind } from "./kinds";

export const jobKindCacheKey = "job-kind-v1";
export const flightQuestionId = "is_flight_search";
export const siteSearchQuestionId = "needs_a_sites_own_search";

const jobKindThresholds = {
  flightFrom: 0.7,
  siteFrom: 0.7,
  /** A browser job runs as research only on a clear no, below this (AR6). */
  siteNoBelow: 0.2,
} as const;

/** Built per call, as every bundle is: the product question, and the two about a site's search. */
export function jobKindQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [
    ...shoppingQuestions(prompts),
    asDecideQuestion(prompts.question("question/job-kind.flight")),
    asDecideQuestion(prompts.question("question/job-kind.site-search")),
  ];
}

/**
 * The kind a job runs as. Shopping and flight stay as they were named. A flight moves research and
 * the browser to the flight kind; a product moves research to shopping; a site's own search moves
 * research to the browser; and a browser job that needs no site, on a clear no, runs as research
 * (AR6). Nothing else moves.
 */
export function kindOfJob(
  answers: readonly DecideAnswer[],
  asked: TaskKind
): TaskKind {
  if (asked === "shopping" || asked === "flight") return asked;
  // A clear yes only: a value with no chance moves nothing (decision QQ1).
  if (yesFrom(answers, flightQuestionId, jobKindThresholds.flightFrom)) {
    return "flight";
  }
  // A browser job for what reading pages answers (a plan, an itinerary, a comparison) runs as
  // research, on a clear no alone (AR6): a trip plan sent to the browser answered a rate fragment.
  if (asked === "browser") {
    const site = chanceOfYes(
      answers.find(({ id }) => id === siteSearchQuestionId)
    );
    return site !== undefined && site < jobKindThresholds.siteNoBelow
      ? "research"
      : asked;
  }
  if (asked !== "research") return asked;
  if (readsAsShopping(answers)) return "shopping";
  return yesFrom(answers, siteSearchQuestionId, jobKindThresholds.siteFrom)
    ? "browser"
    : asked;
}

const followsUpQuestionId = "follows_up_earlier_job";
const followsUpFrom = 0.7;

/**
 * Whether this ask changes or follows up their last job (W14, decision KJ4), asked only when there
 * is one. The founders' "actually just 3 banks, and add Wise and Payoneer" started a job that knew
 * nothing of "Compare the 5 best business bank accounts ...", so it had no table, sources or pick.
 */
export function followsUpQuestion(prompts: RegistryView): DecideQuestion {
  return asDecideQuestion(prompts.question("question/job-kind.follows-up"));
}

/** A clear yes only: missing, refused, late or unsure carries nothing of the earlier job. */
export function followsUp(answers: readonly DecideAnswer[]) {
  return yesFrom(answers, followsUpQuestionId, followsUpFrom);
}

/** The inbox card's own tool, by its name in `config/tools.ts` (SXS3-18). */
export const inboxCardTool = "inbox-triage";

const inboxCardQuestionId = "goes_through_inbox_for_what_needs_them";
const inboxCardFrom = 0.7;

/**
 * Whether a connector job is the inbox card's to answer (SXS3-18): their inbox or their unread mail
 * gone through for what needs them. The acceptance run's "Go through my unread email from the last
 * 3 days and tell me only what actually needs me. Then draft a reply to the most urgent one, but
 * don't send it." ran as a connector job, 2 min 18 s for one job alert and "I couldn't find this
 * in what I read", where the card reads every thread in seconds and names the rows a draft can go
 * to. Asked beside the job's other questions, over the same state, only where the card's tool works
 * for this turn. Built per call, as every bundle is.
 */
export function inboxCardQuestion(prompts: RegistryView): DecideQuestion {
  return asDecideQuestion(prompts.question("question/job-kind.inbox-card"));
}

/** A clear yes only: no, unsure, refused, late or missing starts the connector job as before. */
export function isTheInboxCards(answers: readonly DecideAnswer[]) {
  return yesFrom(answers, inboxCardQuestionId, inboxCardFrom);
}

/**
 * What `start_task` gives back for a connector job that is the inbox card's (SXS3-18): no job
 * starts and nothing is spent, and the card's tool, on this turn already, is named with what to do
 * after it. The words are the result's, never a description's (K10).
 */
export function inboxCardRefusal() {
  return {
    started: false,
    note: `No job started: going through their inbox for what needs them is the inbox card's, in this turn, never a job. Call ${inboxCardTool} now, with unread true where they said unread and since as far back as they said, then do what they asked next from its result: a draft is mail-draft-reply with its inboxRow, saved and never sent.`,
  } as const;
}

/**
 * Where a search starts when they named the most they would pay (OJ-5): its address carries the
 * cap's currency in the parameter its site reads money from, so the totals it shows are in the
 * money of the cap and can be read against it. The browser's market rule (`inTheirMarket`, RR8)
 * keeps a currency the address already says. With no cap, no currency on the cap, or a site that
 * reads none from its address, the start is as it was and the market's money stands. Their own
 * words decide it (`capCurrencyIn`: a cap on one night or one person names its money too), never a
 * model's.
 */
export function startInCapCurrency<
  T extends {
    readonly address: string;
    readonly marketParams?:
      | { readonly currency?: string | undefined }
      | undefined;
  },
>(start: T | undefined, request: string): T | undefined {
  const param = start?.marketParams?.currency;
  const currency = capCurrencyIn(request);
  if (start === undefined || param === undefined || currency === undefined) {
    return start;
  }
  let url: URL;
  try {
    url = new URL(start.address);
  } catch {
    return start;
  }
  url.searchParams.set(param, currency);
  return { ...start, address: url.href };
}

/**
 * Where a flight search starts, as the lines its worker is told name it: the control plane's names
 * for its site and the sites to try next, each as slot text made where the plane is read, and
 * their addresses (registry batch 7b, decision PRG239).
 */
export interface FlightToldStart {
  readonly name: SlotText;
  readonly address: string;
  readonly fallbacks: readonly {
    readonly name: SlotText;
    readonly address: string;
  }[];
}

/**
 * How a flight search goes, said to its worker after the coordinator's assignment, so a flight ask
 * always comes back as a card of options: the file's flight search first (Google Flights), its
 * results read into a card, and the airline's or a travel site's pages only when they asked to be
 * taken that far (CC4). The site comes from the control plane, since `core/` names no host. Every
 * line is a seed's (registry batch 7b, decision PRG239), joined to the words before it as the code
 * once joined them: each step a line apart, and what follows the first in its own line.
 */
export function flightTold(
  told: WrittenWords<"model">,
  start: FlightToldStart | undefined,
  /**
   * `listings`: the job may hand back options itself (`report_options` is granted), so a site that
   * shows only its error page still ends in a card, from its own search's listings (W20).
   */
  can: { readonly listings?: boolean | undefined } = {}
): WrittenWords<"model"> {
  // A Delhi to Sydney search once got only the site's error page and no card.
  const otherwise: readonly WrittenPiece<"model">[] =
    start === undefined || start.fallbacks.length === 0
      ? []
      : [
          {
            seed: seedPiece("message/job.flight.otherwise-head", {
              name: start.name,
            }),
            joined: "",
          },
          ...start.fallbacks.flatMap((other, at) => [
            ...(at === 0
              ? []
              : [
                  {
                    seed: seedPiece("message/job.flight.otherwise-then"),
                    joined: "" as const,
                  },
                ]),
            {
              seed: seedPiece("message/job.flight.otherwise-site", {
                name: other.name,
                address: other.address,
              }),
              joined: "" as const,
            },
          ]),
          { seed: seedPiece("message/job.flight.otherwise-tail"), joined: "" },
        ];
  return [
    ...told,
    { seed: seedPiece("message/job.flight.how"), joined: "\n" },
    {
      seed:
        start === undefined
          ? seedPiece("message/job.flight.open-any")
          : seedPiece("message/job.flight.open", {
              name: start.name,
              address: start.address,
            }),
      joined: "\n",
    },
    ...otherwise,
    { seed: seedPiece("message/job.flight.closest"), joined: "" },
    ...(can.listings === true
      ? [{ seed: seedPiece("message/job.flight.listed"), joined: "" as const }]
      : []),
    { seed: seedPiece("message/job.flight.step-two"), joined: "\n" },
    { seed: seedPiece("message/job.flight.step-three"), joined: "\n" },
  ];
}
