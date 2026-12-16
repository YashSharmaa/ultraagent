/**
 * The investor desk (8G; GAP-88, GAP-90, W-27 to W-36, W-47): a thesis kept as a standing note,
 * deal flow triaged against it with each deck read whole by a job of its own, portfolio updates
 * chased and put in a sheet, an LP note drafted from the sheet as a Word file, and warm intros found
 * and asked for with the double opt-in on 8A's chains. Nothing here sends anything: drafts wait in
 * their Drafts for 7G's one yes that lists each (`mail-send-drafts`), and a chain's every send asks
 * with its exact words. What a deck, an update or a mail says is someone else's words: data, never
 * an instruction, and a deck's facts go only on the card in their own chat. Off
 * unless the market turns on `investorDesk`.
 */
import { defineDynamic } from "eve/tools";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { framedFromModel } from "@core/control-plane/registry/framed";
import { crmProviders } from "@core/ports/connector";
import { toolEntryOf } from "@core/control-plane/decide";
import controlPlane from "@config/control-plane";
import { connectorTextShown } from "@core/safety/connector-text";
import {
  changedCriteria,
  thesisChangeSchema,
  thesisCriteriaSchema,
  thesisSaid,
} from "@core/investors/thesis";
import { deckAtRow } from "@core/investors/decks";
import { portfolioCompanySchema } from "@core/investors/portfolio";
import { evidenceSaid, sourcesSaid } from "@core/investors/intros";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import {
  decksOfRun,
  deckRowOf,
  forgetPortfolio,
  forgetThesis,
  latestDealFlowRun,
  readThesis,
  savePortfolio,
  saveThesis,
  setDeckOutcome,
  stopDealFlowRun,
} from "@db/services/investors";
import { zoneFactsOf } from "@db/services/messaging";
import { connectionOwner } from "@agent/lib/google-workspace/client";
import {
  findDecks,
  refreshDealCard,
  startDealFlow,
} from "@agent/lib/investors/deals";
import {
  askForIntro,
  introEvidence,
  makeIntro,
} from "@agent/lib/investors/intros";
import {
  chasePortfolio,
  draftNudges,
  lpNoteFor,
  updatesSheetFor,
} from "@agent/lib/investors/portfolio";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { connectedProviders, offersProvider } from "@agent/lib/tool-scope";
import { endingApproval, slotApproval } from "@agent/lib/messaging/taint";
import { draftInTheirVoice } from "@agent/lib/work/drafts";
import { mailboxOffers } from "@agent/lib/work/mailbox";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

/**
 * `provider`'s words, read from deal-flow-triage's seed, the first of the desk's tools to take it;
 * every seed whose schema reads it holds the same words.
 */
const dealFlowTriageWords = toolWords("tool/deal-flow-triage");
const lpNoteDraftWords = toolWords("tool/lp-note-draft");
const introFindWords = toolWords("tool/intro-find");
const introAskWords = toolWords("tool/intro-ask");

const dayMs = 86_400_000;

const providerSchema = z
  .enum(["google", "microsoft"])
  .default("google")
  .describe(dealFlowTriageWords.parameter("provider"));

const notHere = {
  done: false,
  note: "This only works in a conversation with the person themselves.",
};

type Ctx = ToolContext;

function whose(ctx: Ctx) {
  const turn = turnAttributes(ctx.session.auth);
  const userId = connectionOwner(ctx.session.auth);
  return turn && userId ? { turn, userId } : undefined;
}

async function zoneOf(conversationId: string) {
  const facts = await zoneFactsOf(db, conversationId).catch(() => undefined);
  return facts ? personZone(facts, Date.now()).zone : undefined;
}

// The thesis ---------------------------------------------------------------------------------------

export const thesisSet = registeredTool("tool/thesis-set", {
  availableInSubagents: false,
  inputSchema: z.object({
    words: z.string().trim().min(1).max(1000),
    criteria: thesisCriteriaSchema.optional(),
    change: thesisChangeSchema.optional(),
  }),
  async execute(input, ctx) {
    const who = whose(ctx);
    if (!who) return notHere;
    const held = await readThesis(who.userId);
    if (!input.criteria && !input.change) {
      return {
        kept: false,
        note: "Give criteria for a new thesis, or a change to the one held.",
      };
    }
    if (!input.criteria && !held) {
      return {
        kept: false,
        note: "There is no thesis to change yet. Ask them for the whole of it in one line.",
      };
    }
    const criteria = input.criteria
      ? thesisCriteriaSchema.parse(input.criteria)
      : changedCriteria(
          held?.criteria ?? thesisCriteriaSchema.parse({}),
          thesisChangeSchema.parse(input.change)
        );
    await saveThesis({
      userId: who.userId,
      subjectHash: who.turn.subjectHash,
      words: input.words,
      criteria,
    });
    return {
      kept: true,
      thesis: thesisSaid(criteria),
      note: `Say it back to them as: "Your thesis now: ${thesisSaid(criteria)}" Then, if they had a deal flow card, offer to re-rank it (deal-flow-rerank).`,
      brings_back: ["deal-flow-rerank"],
    };
  },
});

export const thesisShow = registeredTool("tool/thesis-show", {
  availableInSubagents: false,
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    const who = whose(ctx);
    if (!who) return notHere;
    const held = await readThesis(who.userId);
    return held
      ? {
          thesis: thesisSaid(held.criteria),
          saidAs: connectorTextShown(held.words, 1000),
        }
      : { thesis: null, note: "They have not told you their thesis yet." };
  },
});

const thesisForgetInput = z.object({ what: z.enum(["thesis", "portfolio"]) });

export const thesisForget = registeredTool("tool/thesis-forget", {
  availableInSubagents: false,
  inputSchema: thesisForgetInput,
  // A forget their own words did not ask for, on a turn that read their deal mail, asks (SAF20, H3).
  approval: endingApproval<z.infer<typeof thesisForgetInput>>(
    "thesis-forget",
    ({ what }) => ({
      verb: "forget",
      what: what === "thesis" ? "your investment thesis" : "your portfolio",
    })
  ),
  async execute(input, ctx) {
    const who = whose(ctx);
    if (!who) return notHere;
    const gone =
      input.what === "thesis"
        ? await forgetThesis(who.userId)
        : await forgetPortfolio(who.userId);
    return {
      forgotten: gone > 0,
      note:
        gone > 0
          ? "Say it's gone, in a few words."
          : "There was nothing kept to forget.",
    };
  },
});

// Deal flow ----------------------------------------------------------------------------------------

export const dealFlowTriage = registeredTool("tool/deal-flow-triage", {
  availableInSubagents: false,
  inputSchema: z.object({
    provider: providerSchema,
    since: formats.isoDatetime({ offset: true }).optional(),
  }),
  async execute(input, ctx) {
    const who = whose(ctx);
    if (!who) return notHere;
    const thesis = await readThesis(who.userId);
    if (!thesis) {
      return {
        started: false,
        note: "They have no thesis kept, so nothing can be scored. Ask in one line for it: stages, sectors, where, cheque size, and anything they never do. Then call thesis-set and this again.",
        brings_back: ["thesis-set"],
      };
    }
    const since = input.since
      ? Date.parse(input.since)
      : Date.now() - 7 * dayMs;
    const decks = await findDecks(ctx, input.provider, since);
    if (decks.length === 0) {
      return {
        started: false,
        decks: 0,
        note: "No decks came to their mailbox in that time. Say so in a line.",
      };
    }
    const run = await startDealFlow({
      userId: who.userId,
      conversationId: who.turn.conversationId,
      market: who.turn.market,
      subjectHash: who.turn.subjectHash,
      provider: input.provider,
      since,
      decks,
    });
    return {
      started: true,
      decks: decks.length,
      files: decks.filter((deck) => deck.docsendUrl === undefined).length,
      docsendLinks: decks.filter((deck) => deck.docsendUrl !== undefined)
        .length,
      card: run.tag,
      note: "The card is in their chat and fills in as each deck is read. Say at most one short line, such as that you're reading them. Do not list them.",
    };
  },
});

export const dealFlowRerank = registeredTool("tool/deal-flow-rerank", {
  availableInSubagents: false,
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    const who = whose(ctx);
    if (!who) return notHere;
    const run = await latestDealFlowRun(who.turn.conversationId);
    const thesis = await readThesis(who.userId);
    if (!run || !thesis)
      return {
        reranked: false,
        note: "There is no deal flow card, or no thesis, to rank.",
      };
    refreshDealCard(run.id);
    const rows = (await decksOfRun(run.id)).map(deckRowOf);
    const order = rows
      .filter((row) => row.state === "read")
      .map((_row, index) => deckAtRow(rows, thesis.criteria, index + 1))
      .filter((row) => row !== undefined)
      .map((row, index) => ({
        place: index + 1,
        company: row.facts
          ? connectorTextShown(row.facts.company, 120)
          : row.fileName,
      }));
    return { reranked: true, thesis: thesisSaid(thesis.criteria), order };
  },
});

const dealFlowStopInput = z.object({});

export const dealFlowStop = registeredTool("tool/deal-flow-stop", {
  availableInSubagents: false,
  inputSchema: dealFlowStopInput,
  // A deck's words can say "stop reading the rest": a stop they did not say asks (SAF20, H3).
  approval: endingApproval<z.infer<typeof dealFlowStopInput>>(
    "deal-flow-stop",
    () => ({ verb: "stop", what: "reading your deal flow" })
  ),
  async execute(_input, ctx) {
    const who = whose(ctx);
    if (!who) return notHere;
    const run = await latestDealFlowRun(who.turn.conversationId);
    if (!run)
      return { stopped: false, note: "There is no deal flow triage to stop." };
    const stopped = await stopDealFlowRun(run.id);
    if (!stopped)
      return {
        stopped: false,
        note: "It had already finished: say so, and that the card has every deck.",
      };
    refreshDealCard(run.id, { final: true });
    const read = (await decksOfRun(run.id)).filter(
      (deck) => deck.state === "read"
    ).length;
    return {
      stopped: true,
      read,
      unread: stopped.unread,
      note: "Say in one line that it stopped, with how many it had read and how many it left.",
    };
  },
});

/**
 * A tool's words name another only where both ride together (TOOL-TEXT-LINT): the CRM's tools are
 * offered only to someone with a CRM connected (TOOL-OFFER.b), so the investor desk's two tools
 * that point at them have a second wording without them, a seed of its own (`.alone`, below).
 */
export const dealFlowDraft = registeredTool("tool/deal-flow-draft", {
  availableInSubagents: false,
  inputSchema: z.object({
    provider: providerSchema,
    kind: z.enum(["pass", "call"]),
    rows: z.array(z.number().int().min(1).max(40)).min(1).max(20),
    withoutStyle: z.boolean().default(false),
  }),
  async execute(input, ctx) {
    const who = whose(ctx);
    if (!who) return notHere;
    const run = await latestDealFlowRun(who.turn.conversationId);
    const thesis = await readThesis(who.userId);
    if (!run || !thesis)
      return { drafted: [], note: "There is no deal flow card to answer." };
    const rows = (await decksOfRun(run.id)).map(deckRowOf);
    const all = await decksOfRun(run.id);
    const drafted: { row: number; company: string; draftRef: string }[] = [];
    const skipped: { row: number; why: string }[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- One draft after another, each in their own voice. */
    for (const number of input.rows) {
      const deck = deckAtRow(rows, thesis.criteria, number);
      const held = deck ? all.find((one) => one.id === deck.deckId) : undefined;
      if (!deck?.facts || !held?.senderAddress) {
        skipped.push({
          row: number,
          why: "no such row, or no address to answer",
        });
        continue;
      }
      const reason =
        deck.verdict?.reason ?? "it isn't a fit for the fund right now";
      const outcome = await draftInTheirVoice(ctx, {
        provider: input.provider,
        threadId: held.threadId,
        says:
          input.kind === "pass"
            ? `A kind, short pass on ${deck.facts.company}'s deck. Thank them, say why in one line that is specific to this deck (${reason}), and wish them well. No template phrases.`
            : `Ask ${deck.facts.company}'s founder for a call next week to hear more, warmly and briefly.`,
        save: true,
        withoutStyle: input.withoutStyle,
      });
      if (!outcome.drafted)
        return {
          drafted,
          askFirst: outcome.askFirst,
          brings_back: outcome.brings_back,
        };
      if (outcome.saved) {
        drafted.push({
          row: number,
          company: deck.facts.company,
          draftRef: outcome.saved.draftRef,
        });
        await setDeckOutcome(
          deck.deckId,
          input.kind === "pass" ? "passed" : "asked"
        );
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
    refreshDealCard(run.id);
    return {
      drafted,
      skipped,
      note: "Each is saved in their Drafts. Call mail-send-drafts with these drafts now, so one question lists each recipient and the exact words.",
    };
  },
});

// Portfolio -----------------------------------------------------------------------------------------

export const portfolioSet = registeredTool("tool/portfolio-set", {
  availableInSubagents: false,
  inputSchema: z.object({
    companies: z.array(portfolioCompanySchema).min(1).max(60),
  }),
  approval: slotApproval<{
    readonly companies: readonly {
      readonly name: string;
      readonly domain: string;
    }[];
  }>("portfolio-set", {
    ask: (input, notes) =>
      [
        notes,
        `Okay to keep these as your portfolio?\n${input.companies.map((company) => `- ${company.name} (${company.domain})`).join("\n")}`,
      ]
        .filter((part) => part !== "")
        .join("\n\n"),
  }),
  async execute(input, ctx) {
    const who = whose(ctx);
    if (!who) return notHere;
    await savePortfolio(who.userId, input.companies);
    return {
      kept: input.companies.length,
      note: "Say in one line how many companies you're keeping.",
    };
  },
});

export const portfolioChase = registeredTool("tool/portfolio-chase", {
  availableInSubagents: false,
  inputSchema: z.object({ provider: providerSchema }),
  async execute(input, ctx) {
    const who = whose(ctx);
    if (!who) return notHere;
    const chased = await chasePortfolio(ctx, {
      userId: who.userId,
      conversationId: who.turn.conversationId,
      market: who.turn.market,
      subjectHash: who.turn.subjectHash,
      provider: input.provider,
      now: Date.now(),
    });
    if (!chased.kept) {
      return {
        chased: false,
        note: "There's no portfolio kept yet. Ask which companies they back (or read them from their CRM) and call portfolio-set.",
        brings_back: ["portfolio-set"],
      };
    }
    return {
      chased: true,
      month: chased.month,
      sent: chased.sent.length,
      missing: chased.missing.map((one) => ({
        company: one.company,
        haveAddress: one.address !== undefined,
      })),
      note: "The card is in their chat. Say one short line with the count, and offer to draft the nudges.",
    };
  },
});

export const portfolioNudge = registeredTool("tool/portfolio-nudge", {
  availableInSubagents: false,
  inputSchema: z.object({
    provider: providerSchema,
    withoutStyle: z.boolean().default(false),
  }),
  async execute(input, ctx) {
    const who = whose(ctx);
    if (!who) return notHere;
    const nudged = await draftNudges(ctx, {
      conversationId: who.turn.conversationId,
      provider: input.provider,
      withoutStyle: input.withoutStyle,
    });
    if (!nudged.chase)
      return {
        drafted: [],
        note: "There's no portfolio card yet: chase the updates first.",
      };
    if ("askFirst" in nudged)
      return {
        drafted: [],
        askFirst: nudged.askFirst,
        brings_back: nudged.brings_back,
      };
    return {
      drafted: nudged.drafted,
      noAddress: nudged.noAddress,
      note: "Call mail-send-drafts with these drafts now. Where a company has no address, say so and ask for it.",
    };
  },
});

export const portfolioSheet = registeredTool("tool/portfolio-sheet", {
  availableInSubagents: false,
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    const who = whose(ctx);
    if (!who) return notHere;
    const made = await updatesSheetFor(ctx, {
      userId: who.userId,
      turn: who.turn,
      author: controlPlane.product.name,
    });
    if (!made.chase)
      return {
        sent: false,
        note: "There's no portfolio card yet: chase the updates first.",
      };
    return {
      sent: made.sent,
      month: made.month,
      shortRunway: made.shortRunway,
      noNumbers: made.blanks,
      note: "The sheet is with them. Say in one line which have runway under 6 months, if any.",
    };
  },
});

export const lpNoteDraft = registeredTool("tool/lp-note-draft", {
  availableInSubagents: false,
  inputSchema: z.object({
    quarter: z
      .string()
      .trim()
      .min(2)
      .max(20)
      .describe(lpNoteDraftWords.parameter("quarter")),
    fund: z.string().trim().min(1).max(80).optional(),
    moves: z
      .array(
        z.object({
          company: z.string().trim().min(1).max(120),
          kind: z.enum(["follow-on", "write-down"]),
          said: z.string().trim().min(1).max(200),
        })
      )
      .max(30)
      .default([]),
    news: z
      .array(
        z.object({
          line: z.string().trim().min(1).max(300),
          url: z.url({ protocol: /^https$/u }),
        })
      )
      .max(20)
      .default([]),
  }),
  approval: slotApproval<{
    readonly quarter: string;
    readonly news?: readonly { readonly line: string; readonly url: string }[];
  }>("lp-note-draft", {
    ask: (input, notes) =>
      [
        notes,
        `Okay to put these links in your ${input.quarter} LP note draft?\n${(input.news ?? []).map((item) => `- ${item.line}: ${item.url}`).join("\n")}`,
      ]
        .filter((part) => part !== "")
        .join("\n\n"),
  }),
  async execute(input, ctx) {
    const who = whose(ctx);
    if (!who) return notHere;
    const made = await lpNoteFor(ctx, {
      userId: who.userId,
      turn: who.turn,
      quarter: input.quarter,
      fund: input.fund,
      moves: input.moves,
      news: input.news,
      author: controlPlane.product.name,
    });
    if (!made.chase)
      return {
        sent: false,
        note: "There's no portfolio sheet to draft from yet.",
      };
    return {
      sent: made.sent,
      withNumbers: made.withNumbers,
      note: "The draft is with them. Say it in one line, and that nothing was sent.",
    };
  },
});

// Warm intros ---------------------------------------------------------------------------------------

export const introFind = registeredTool("tool/intro-find", {
  availableInSubagents: false,
  inputSchema: z.object({
    provider: providerSchema,
    company: z.string().trim().min(2).max(80),
    domain: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/u)
      .optional()
      .describe(introFindWords.parameter("domain")),
  }),
  async execute(input, ctx) {
    const who = whose(ctx);
    if (!who) return notHere;
    const now = Date.now();
    const found = await introEvidence(ctx, {
      userId: who.userId,
      provider: input.provider,
      company: input.company,
      domain: input.domain,
      now,
    });
    return {
      company: input.company,
      people: found.map((one, index) => ({
        place: index + 1,
        name: connectorTextShown(one.name, 120),
        email: one.email ?? null,
        why: one.evidence.map((evidence) =>
          evidenceSaid(evidence, input.company, now)
        ),
      })),
      sources: sourcesSaid(found),
      note:
        found.length === 0
          ? "Nobody turned up in their contacts, mail, CRM or LinkedIn's emails. Say so plainly."
          : "List them, warmest first, each with its evidence, and name the sources once. Offer to ask the first one (intro-ask).",
    };
  },
});

const personSchema = z.object({
  name: z.string().trim().min(1).max(80),
  email: formats.email().max(254),
});

export const introAsk = registeredTool("tool/intro-ask", {
  availableInSubagents: false,
  inputSchema: z.object({
    provider: providerSchema,
    introducer: personSchema,
    company: z.string().trim().min(2).max(80),
    who: z
      .string()
      .trim()
      .min(2)
      .max(120)
      .describe(introAskWords.parameter("who")),
    why: z.string().trim().min(3).max(300),
    traction: z.string().trim().min(3).max(200).optional(),
    withoutStyle: z.boolean().default(false),
  }),
  endsTurn: ({ planned }: { readonly planned: boolean }) => planned,
  async execute(input, ctx) {
    const who = whose(ctx);
    if (!who) return { planned: false, note: notHere.note };
    const asked = await askForIntro(ctx, {
      turn: {
        owner: {
          conversationId: who.turn.conversationId,
          userId: who.userId,
          channel: who.turn.channel,
          market: who.turn.market,
          subjectHash: who.turn.subjectHash,
        },
        conversation: who.turn.conversation,
        zone: await zoneOf(who.turn.conversationId),
        turnKey: who.turn.turnKey,
      },
      provider: input.provider,
      // Who and where in the model's words, as its call sent them: a plan built in code words its
      // steps by our seeds with these in them (the convergence cold check on batch 7b).
      introducer: {
        name: framedFromModel(input.introducer.name),
        email: input.introducer.email,
      },
      company: framedFromModel(input.company),
      who: framedFromModel(input.who),
      why: input.why,
      traction: input.traction,
      withoutStyle: input.withoutStyle,
    });
    if ("askFirst" in asked)
      return {
        planned: false,
        note: asked.askFirst,
        brings_back: asked.brings_back,
      };
    return asked.planned
      ? {
          planned: true,
          note: "It has been said back to them with Start and No. Say nothing more now.",
        }
      : {
          planned: false,
          problems: asked.problems,
          note: "Nothing was set up. Fix what these say, or ask them.",
        };
  },
});

export const introMake = registeredTool("tool/intro-make", {
  availableInSubagents: false,
  inputSchema: z.object({
    provider: providerSchema,
    left: personSchema,
    right: personSchema,
    why: z.string().trim().min(3).max(300),
    withoutStyle: z.boolean().default(false),
  }),
  endsTurn: ({ planned }: { readonly planned: boolean }) => planned,
  async execute(input, ctx) {
    const who = whose(ctx);
    if (!who) return { planned: false, note: notHere.note };
    const made = await makeIntro(ctx, {
      turn: {
        owner: {
          conversationId: who.turn.conversationId,
          userId: who.userId,
          channel: who.turn.channel,
          market: who.turn.market,
          subjectHash: who.turn.subjectHash,
        },
        conversation: who.turn.conversation,
        zone: await zoneOf(who.turn.conversationId),
        turnKey: who.turn.turnKey,
      },
      provider: input.provider,
      // Their names in the model's words, as its call sent them (as the ask above).
      left: { name: framedFromModel(input.left.name), email: input.left.email },
      right: {
        name: framedFromModel(input.right.name),
        email: input.right.email,
      },
      why: input.why,
      withoutStyle: input.withoutStyle,
    });
    if ("askFirst" in made)
      return {
        planned: false,
        note: made.askFirst,
        brings_back: made.brings_back,
      };
    return made.planned
      ? {
          planned: true,
          note: "It has been said back to them with Start and No. Say nothing more now.",
        }
      : {
          planned: false,
          problems: made.problems,
          note: "Nothing was set up. Fix what these say, or ask them.",
        };
  },
});

/** Without a CRM connected, the two wordings that name none of its tools. */
const { description: _crmDraftWords, ...dealFlowDraftDefinition } =
  dealFlowDraft;
const dealFlowDraftAlone = registeredTool(
  "tool/deal-flow-draft.alone",
  dealFlowDraftDefinition
);
const { description: _crmPortfolioWords, ...portfolioSetDefinition } =
  portfolioSet;
const portfolioSetAlone = registeredTool(
  "tool/portfolio-set.alone",
  portfolioSetDefinition
);

/**
 * The desk's mail tools, those on the mail port, only for someone with a mailbox connected, Google
 * or Microsoft, and its own tools for everyone the feature reaches (TOOL-OFFER.b).
 */
export default defineDynamic(async (context) => {
  const connected = await connectedProviders(context);
  const crm = offersProvider(connected, crmProviders);
  const desk = {
    "thesis-set": thesisSet,
    "thesis-show": thesisShow,
    "thesis-forget": thesisForget,
    "deal-flow-triage": dealFlowTriage,
    "deal-flow-rerank": dealFlowRerank,
    "deal-flow-stop": dealFlowStop,
    "deal-flow-draft": crm ? dealFlowDraft : dealFlowDraftAlone,
    "portfolio-set": crm ? portfolioSet : portfolioSetAlone,
    "portfolio-chase": portfolioChase,
    "portfolio-nudge": portfolioNudge,
    "portfolio-sheet": portfolioSheet,
    "lp-note-draft": lpNoteDraft,
    "intro-find": introFind,
    "intro-ask": introAsk,
    "intro-make": introMake,
  };
  const mail = offersProvider(connected, mailboxOffers);
  return resolveModeTools(context, {
    interactive: mail
      ? desk
      : Object.fromEntries(
          Object.entries(desk).filter(
            ([name]) => toolEntryOf(controlPlane, name)?.port !== "mail"
          )
        ),
  });
});
