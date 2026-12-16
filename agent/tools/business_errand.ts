/**
 * Errands with businesses, by the best way to reach each (agents round 2, s2; decisions AGR-s2-1 to
 * AGR-s2-3): quotes, a refund, a cancellation and an order
 * chased. Each business is reached by its own AI agent first, where its domain's card verifies or
 * its UCP profile names one that does (`businessAgentAt`), and by email from the person's own
 * assistant address otherwise. Nothing is sent here: each route's own tool asks the person first,
 * with the exact words, and its send moves the errand's one status on (`noteBusinessSent`).
 *
 * - Quotes ask at least three businesses, and none is shown until three were asked and two came
 *   back; then every one that came back is shown side by side, never one alone (rule 3).
 * - A refund, a cancellation or an order chased goes to the business's agent first, with email kept
 *   as its fallback in the same errand: when the agent could not help or did not answer, the email
 *   is next, and the status says so.
 *
 * The words a business is sent are written in code from the person's own ask alone (`what`), never
 * a limit, a calendar or anything kept about them. What a business answers is its own: an amount
 * it quoted is kept as the business's, and shown as its. Only on the person's own turn in their own
 * chat, each route asked of the gate as them (AGB-gate-5).
 */
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { businessCopy } from "@config/copy";
import { agentProtocols } from "@config/settings";
import { isAddress, normalizeAddress } from "@core/agent-mail/address";
import {
  asBusinesses,
  businessWords,
  isSupportKind,
  nextFallback,
  quoteVerdict,
  reachedAmong,
  wasSent,
} from "@core/agent-protocols/business";
import type {
  BusinessKind,
  BusinessTarget,
  TargetStage,
} from "@core/agent-protocols/business";
import { priceText } from "@core/turn/disclosure";
import { db } from "@db";
import {
  businessErrandOf,
  changeBusinessErrand,
  keepBusinessErrand,
} from "@db/services/agent-peers";
import type { BusinessErrand } from "@db/services/agent-peers";
import { businessAgentAt, businessStatusOf } from "@agent/lib/a2a/business";
import { peerTurnOwner } from "@agent/lib/a2a/turn";
import { buyerOf } from "@agent/lib/commerce/buyer";
import { toolWords } from "@agent/lib/registry/define";
import { defineDynamic, registeredTool } from "@agent/lib/tools/define";
import { resolveModeTools, withSwitchOn } from "@agent/lib/turn-tools";

const { business } = agentProtocols;

const notHere = {
  found: false,
  note: "This only works for the person themselves, in their own chat.",
};

type Ctx = ToolContext;

/** The person, on their own turn in their own direct chat. */
function whose(context: Ctx) {
  const found = buyerOf(context.session.auth);
  return found && found.turn.inGroup !== true ? found : undefined;
}

const errandWords = toolWords("tool/business-errand");

const inputSchema = z.object({
  kind: z.enum(["quote", "refund", "cancel", "order"]),
  what: z
    .string()
    .trim()
    .min(3)
    .max(business.whatChars)
    .optional()
    .describe(errandWords.parameter("what")),
  at: z
    .array(z.string().trim().min(3).max(260))
    .max(business.targetsAtMost)
    .optional()
    .describe(errandWords.parameter("at")),
  errand: z
    .string()
    .max(40)
    .optional()
    .describe(errandWords.parameter("errand")),
  from: z.string().max(260).optional().describe(errandWords.parameter("from")),
  heard: z.enum(["quoted", "declined", "no_answer"]).optional(),
  amount_minor: z.number().int().nonnegative().optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/u)
    .optional(),
  terms: z.string().trim().max(300).optional(),
});
type Input = z.infer<typeof inputSchema>;

/**
 * Each business named, reached by its own agent first and email otherwise, or not at all. One
 * business named several ways (its site, its `www.` name, an address there) is one business, under
 * the first name given, with each route behind its first (`asBusinesses`, rule 3, AGR-s2-7).
 */
async function reached(context: Ctx, named: readonly string[]) {
  const mailer = await peerTurnOwner(context, "agentEmail");
  const routes: Omit<BusinessTarget, "stage">[] = [];
  const missed: string[] = [];
  const seen = new Set<string>();
  for (const label of named) {
    if (seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    // oxlint-disable-next-line eslint/no-await-in-loop -- One business at a time, in their order.
    const agent = await businessAgentAt(context, label);
    const email = isAddress(label) ? normalizeAddress(label) : undefined;
    if (agent) routes.push({ route: "agent", target: agent.domain, label });
    // An email given beside an agent stays as that business's fallback.
    if (email !== undefined && mailer) {
      routes.push({ route: "email", target: email, label });
    }
    if (!agent && (email === undefined || !mailer)) missed.push(label);
  }
  const targets = asBusinesses(routes);
  // A name for a business reached another way (its site, beside its address) was not missed.
  const unreachable = missed.filter((label) => !reachedAmong(label, targets));
  return { targets, unreachable };
}

/** What to send to one business, for its route's own tool to ask with. */
function sendOf(errand: BusinessErrand, target: BusinessTarget) {
  const words = businessWords(businessCopy, errand.kind, {
    what: errand.what,
  });
  return target.route === "agent"
    ? { route: "agent", to: target.target, words }
    : {
        route: "email",
        to: target.target,
        subject: businessCopy.subjects[errand.kind],
        body: words,
      };
}

const sendNote =
  "Show them who is asked and the words. Only on their yes send each with agent_ask (recipient, words) or agent-email-send (to, subject, body) exactly as given; each asks them first.";

const quoteNotes = {
  ask_more: (asked: number, need: number) =>
    `${String(asked)} asked so far: send to ${String(need)} more first, or add businesses with at. No quote is shown until at least ${String(business.quotesAskAtLeast)} were asked.`,
  waiting: (quoted: number) =>
    `${String(quoted)} quoted so far. Say you're waiting for more: none is shown until at least ${String(business.quotesShowAtLeast)} came back.`,
  too_few: (quoted: number) =>
    `Only ${String(quoted)} of the businesses asked quoted. Say so plainly and offer to ask more places; never offer one alone as the pick.`,
  show: "Show every quote side by side, at least these two, cheapest first, never only one. The figures are the businesses' own, not theirs, and nothing is booked or paid.",
} as const;

/** An errand as the model reads it: its id, its one status and what to send now. */
interface ErrandView {
  readonly found: true;
  readonly errand: string;
  readonly status: string;
  send?: readonly ReturnType<typeof sendOf>[];
}

/** The errand's state for the model: its status, and what is next. */
function view(errand: BusinessErrand) {
  const status = businessStatusOf(errand);
  const ready = errand.targets.filter((target) => target.stage === "found");
  const sends = ready.map((target) => sendOf(errand, target));
  const base: ErrandView = { found: true, errand: errand.id, status };
  if (sends.length > 0) base.send = sends;
  if (errand.kind !== "quote") {
    return sends.length === 0
      ? {
          ...base,
          note: "Tell them the status. If the business couldn't help or didn't answer, call again with errand and heard declined or no_answer.",
        }
      : {
          ...base,
          note: `${sendNote} If its agent can't help or doesn't answer, call again with errand and heard declined or no_answer: the fallback is next, in this errand.`,
        };
  }
  const verdict = quoteVerdict(errand.targets, {
    askAtLeast: business.quotesAskAtLeast,
    showAtLeast: business.quotesShowAtLeast,
  });
  switch (verdict.kind) {
    case "ask_more":
      return {
        ...base,
        note: `${sends.length === 0 ? "" : `${sendNote} `}${quoteNotes.ask_more(verdict.asked, verdict.need)} When a business answers by email, call again with errand, from, heard and its amount.`,
      };
    case "waiting":
      return { ...base, note: quoteNotes.waiting(verdict.quoted) };
    case "too_few":
      return { ...base, note: quoteNotes.too_few(verdict.quoted) };
    default:
      return {
        ...base,
        quotes: verdict.quotes.map((target) => ({
          from: target.label,
          amount:
            target.quote === undefined
              ? undefined
              : priceText({
                  amountMinor: target.quote.amountMinor,
                  currency: target.quote.currency,
                }),
          terms: target.quote?.terms,
        })),
        note: quoteNotes.show,
      };
  }
}

/** A new errand: every business named, reached by the best route, kept, with its words. */
async function start(context: Ctx, userId: string, input: Input) {
  const { kind, what } = input;
  const named = input.at ?? [];
  if (what === undefined || named.length === 0) {
    return {
      found: false,
      note: "Say what it is for in their words (what), and each business's website or email (at).",
    };
  }
  if (kind === "quote" && named.length < business.quotesAskAtLeast) {
    return {
      found: false,
      note: `Quotes are asked of at least ${String(business.quotesAskAtLeast)} businesses, so the first price doesn't set the choice. Find more places (or ask them for more), then call again with three or more.`,
    };
  }
  const { targets, unreachable } = await reached(context, named);
  const cannot =
    unreachable.length === 0
      ? ""
      : ` None of these could be reached: ${unreachable.join(", ")}; ask for an email address for them.`;
  const reachable = new Set(targets.map((target) => target.label)).size;
  if (kind === "quote" && reachable < business.quotesAskAtLeast) {
    return {
      found: false,
      note: `Only ${String(reachable)} of these can be asked, and quotes need at least ${String(business.quotesAskAtLeast)}.${cannot}`,
    };
  }
  if (targets.length === 0) {
    return {
      found: false,
      note: `No way to reach that business is open here.${cannot} Ask for its support email.`,
    };
  }
  // Quotes: every business is asked; for a quote of one business by both routes, its agent only.
  // Support: the first route is asked, and each one after it waits as its fallback.
  const stages = targets.map((target, index): TargetStage => {
    if (kind !== "quote") return index === 0 ? "found" : "waiting";
    const first = targets.findIndex((each) => each.label === target.label);
    return first === index ? "found" : "waiting";
  });
  const staged: BusinessTarget[] = [];
  for (const [index, target] of targets.entries()) {
    staged.push(
      Object.assign({}, target, { stage: stages[index] ?? "waiting" })
    );
  }
  const errand = await keepBusinessErrand(db, {
    userId,
    kind: kind satisfies BusinessKind,
    what,
    targets: staged,
    now: new Date(),
    days: business.errandDays,
    most: business.errandsPerPerson,
  });
  const shown = view(errand);
  return cannot === "" ? shown : { ...shown, note: `${shown.note}${cannot}` };
}

/** Whether a business in the errand is the one they named as answering. */
function isFrom(target: BusinessTarget, from: string) {
  const named = from.trim().toLowerCase();
  if (named === "") return false;
  return (
    target.target === named ||
    target.label.toLowerCase() === named ||
    target.target.endsWith(`.${named}`) ||
    named.endsWith(`@${target.target}`)
  );
}

/** What they heard from one business, kept; a support errand's fallback comes next on a no. */
function heardFrom(
  input: Input,
  kind: BusinessKind
): (targets: readonly BusinessTarget[]) => readonly BusinessTarget[] {
  return (targets) => {
    const { from = "", heard } = input;
    // Only a business that was sent the ask can have answered it (AGR-s2-8).
    const at = targets.findIndex(
      (target) => wasSent(target) && isFrom(target, from)
    );
    if (at === -1 || heard === undefined) return targets;
    const quoted =
      heard === "quoted" &&
      input.amount_minor !== undefined &&
      input.currency !== undefined;
    const changed: BusinessTarget[] = [...targets];
    const answered = changed[at];
    if (answered === undefined) return targets;
    const heardNow: BusinessTarget = {
      route: answered.route,
      target: answered.target,
      label: answered.label,
      stage: quoted ? "answered" : "declined",
    };
    changed[at] = quoted
      ? Object.assign(heardNow, {
          quote: {
            amountMinor: input.amount_minor ?? 0,
            currency: input.currency ?? "",
            terms: input.terms,
          },
        })
      : heardNow;
    if (!isSupportKind(kind) || quoted) return changed;
    const next = nextFallback(changed);
    const nextAt = next === undefined ? -1 : changed.indexOf(next);
    if (next !== undefined && nextAt !== -1) {
      changed[nextAt] = Object.assign({}, next, { stage: "found" as const });
    }
    return changed;
  };
}

/** Their errand, moved on by what they heard and any business added. */
async function carryOn(context: Ctx, userId: string, input: Input) {
  const id = input.errand ?? "";
  const now = new Date();
  const errand = await businessErrandOf(db, { userId, id, now });
  if (!errand || errand.kind !== input.kind) {
    return {
      found: false,
      note: "No errand of theirs has that id and kind. Start a new one.",
    };
  }
  if (input.heard === "quoted" && input.amount_minor === undefined) {
    return {
      found: false,
      note: "A quote needs its amount_minor and currency, as the business gave them.",
    };
  }
  // An answer is taken only from a business that was sent the ask: its route's own tool moved it
  // on after their yes (AGR-s2-8). One never sent anything has nothing to answer.
  if (
    input.heard !== undefined &&
    !errand.targets.some(
      (target) => wasSent(target) && isFrom(target, input.from ?? "")
    )
  ) {
    return {
      found: false,
      note: "Nothing was sent to that business in this errand yet, so no answer from it is kept. Send it first with its route's own tool, after their yes; then call again with what it said.",
    };
  }
  const added =
    input.at === undefined || input.at.length === 0
      ? []
      : (await reached(context, input.at)).targets;
  const changed = await changeBusinessErrand(db, {
    userId,
    id,
    now,
    change: (targets) => {
      const heard = heardFrom(input, errand.kind)(targets);
      const stage: TargetStage =
        errand.kind === "quote" ||
        heard.every((one) => one.stage === "declined")
          ? "found"
          : "waiting";
      const fresh: Omit<BusinessTarget, "stage">[] = [];
      for (const target of added) {
        const known = heard.some(
          (one) => one.route === target.route && one.target === target.target
        );
        if (!known) fresh.push(target);
      }
      // One business is one, however often it is added (AGR-s2-7): a route to a business the errand
      // already has waits behind it in a quote, never asked as one more business.
      const grouped = asBusinesses<Omit<BusinessTarget, "stage">>([
        ...heard,
        ...fresh,
      ]);
      const labelOf = (one: Omit<BusinessTarget, "stage">) =>
        grouped.find(
          (each) => each.route === one.route && each.target === one.target
        )?.label ?? one.label;
      const keptLabels = new Set(heard.map(labelOf));
      const all: BusinessTarget[] = [
        ...heard.map((one) => Object.assign({}, one, { label: labelOf(one) })),
        ...fresh.map((one) => {
          const label = labelOf(one);
          const own: TargetStage =
            errand.kind === "quote" && keptLabels.has(label)
              ? "waiting"
              : stage;
          return Object.assign({}, one, { label, stage: own });
        }),
      ];
      return all.slice(0, business.targetsAtMost + 4);
    },
  });
  return changed ? view(changed) : { found: false, note: "That errand ended." };
}

export const businessErrandTool = registeredTool("tool/business-errand", {
  availableInSubagents: false,
  inputSchema,
  async execute(input, context) {
    const who = whose(context);
    // The switch, asked of the gate as them (AGB-gate-5): nobody it does not serve is helped here.
    if (!who || !(await peerTurnOwner(context, "businessAgents"))) {
      return notHere;
    }
    return input.errand === undefined
      ? start(context, who.userId, input)
      : carryOn(context, who.userId, input);
  },
});

/** Offered where their market has `businessAgents` on (`withSwitchOn`; AGR-s2-5). */
export default defineDynamic(async (context) => {
  const found = buyerOf(context.session.auth);
  const tools = { "business-errand": businessErrandTool };
  return resolveModeTools(context, {
    interactive:
      found === undefined ? tools : withSwitchOn(found.turn.market, tools),
  });
});
