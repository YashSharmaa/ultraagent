/**
 * Making things: a file someone asked for, and a picture where a market allows one. A hosted page
 * is `pages.ts`. Each file is read back by a parser that did not write it before anyone is
 * told what is in it, and what the model hears about the file is that reading, not its own plan.
 *
 * A coordinator's file goes straight to them. A worker cannot reach anyone, so what it makes is
 * kept for its result, and the reading goes on the record as evidence for the judge.
 */
import { createHash } from "node:crypto";
import { defineDynamic } from "eve/tools";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { toolWords } from "@agent/lib/registry/define";
import { registeredTool } from "@agent/lib/tools/define";
import { productionComposition } from "@compose/production";
import {
  buildLedger,
  ledgerRulesSchema,
  ledgerWithoutFormulas,
} from "@core/documents/ledger";
import type { Ledger } from "@core/documents/ledger";
import {
  statementAnswer,
  statementCaption,
  statementFileCaption,
} from "@core/documents/statement";
import {
  calendarEventSchema,
  contactsFromTable,
  documentBlockSchema,
  documentEditSchema,
  documentFormatSchema,
  documentMediaTypes,
  documentSpecSchema,
  flatFormulaColumns,
  oneWideRow,
  sheetSchema,
  slideAskSchema,
  slideOfAsk,
  themeIds,
} from "@core/ports/document";
import type { DocumentReadBack, DocumentSpec } from "@core/ports/document";
import { EmptyChainError, PortError } from "@core/ports/common";
import { aiImageLine } from "@core/brand/mark";
import { db } from "@db";
import { conversationUserId } from "@db/services/files";
import { bodiesOfTurn } from "@db/services/messaging";
import { readTask } from "@db/services/tasks";
import {
  fileLabel,
  keepMadeFile,
  landed,
  sendMadeFile,
} from "@agent/lib/documents/files";
import {
  noExportNote,
  theirTransactionsFile,
} from "@agent/lib/documents/their-file";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { logFailure } from "@agent/lib/messaging/trace";
import { offeredOnCall, resolveModeTools } from "@agent/lib/turn-tools";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { withJobsAnswered } from "@agent/lib/orchestration/start";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { madeReadBackText } from "@core/documents/made-read-back";
import { turnStack } from "@agent/lib/turn-stack";
import { turnPrompts } from "@agent/lib/registry/turn";
import { followLink, saveToVouched } from "@agent/lib/documents/stores";
import { brandLookFor } from "@agent/lib/teams/kits";
import { teamsOf } from "@db/services/teams";
import { attachmentPath } from "@agent/subagents/browser-agent/lib/their-files";
import { sniffMedia } from "@core/media/sniff";
import { readsDayFirst } from "@core/actions/values";
import { designLint, designVerify, oneReply } from "@config/settings";
import { noteOwnMessage, oneReplyIn } from "@agent/lib/messaging/one-reply";
import { hardFindings, lintMadeFile } from "@core/design/lint";
import type { DesignFinding } from "@core/design/lint";
import {
  groundNumbers,
  groundingFindings,
  numberGroupsOfSpec,
} from "@core/design/grounding";
import type { GroundingResult, NumberSources } from "@core/design/grounding";
import { everyTheirFileIn } from "@agent/lib/orchestration/their-files";
import { fixNote, honestNote, nextStep } from "@core/design/verify";
import { wordsOnRecord } from "@agent/lib/messaging/taint";
import { featureOn } from "@agent/lib/commerce/buyer";
import {
  clearFixRounds,
  fixRoundsSoFar,
  noteFixRound,
} from "@agent/lib/design/rounds";
import { ownEntry } from "@core/control-plane/decide";
import { numberLocaleOf } from "@agent/lib/documents/caption";
import { chartPicture, lookAtDeck } from "@agent/lib/documents/deck-look";
import { pageZoneOf } from "@agent/lib/pages/zone";

const editDocumentWords = toolWords("tool/edit-document");

/** Where this file is for, from whichever side is making it. */
async function whoFor(context: ToolContext) {
  const worker = taskWorkerIdentity(context.session.auth);
  if (worker) {
    const task = await readTask(db, worker.taskId);
    if (!task) return undefined;
    return {
      as: "worker" as const,
      taskId: worker.rootId,
      conversationId: task.conversationId,
      userId: task.userId,
      market: task.market,
    };
  }
  const turn = turnAttributes(context.session.auth);
  if (!turn) return undefined;
  const userId = await conversationUserId(db, turn.conversationId);
  if (!userId) return undefined;
  return {
    as: "coordinator" as const,
    turn,
    conversationId: turn.conversationId,
    userId,
    market: turn.market,
  };
}

/**
 * Where they said their files go, followed only when it is in their own words this session: a
 * link a page or a file put in front of the model is never where their files go (DFO2). What it
 * did, for the model to say in a line.
 */
async function saveToOf(saveTo: string, userId: string, context: ToolContext) {
  const record = await wordsOnRecord(context.session.auth);
  const turn = turnAttributes(context.session.auth);
  const phone = saveTo.trim().toLowerCase() === "phone";
  const vouched =
    record !== undefined &&
    turn !== undefined &&
    saveToVouched({
      saveTo,
      sessionOwn: record.own,
      requestBodies: phone ? await bodiesOfTurn(db, turn.turnKey) : [],
    });
  if (!vouched) {
    return {
      followed: false,
      note: phone
        ? "They didn't ask for the phone in this message, so their files go where they did. Only move them to the phone when they ask for that."
        : "That link is not one they sent themselves, so their files go where they did. Ask them to send the folder link if they want it.",
    };
  }
  const { stack, ctl } = await turnStack(context);
  const done = await followLink({
    stack,
    ctl: ctl(context.abortSignal),
    userId,
    saveTo,
  }).catch((cause: unknown) => {
    logFailure("save to", cause);
    return { done: "unreachable" as const };
  });
  return {
    followed:
      done.done === "folder" || done.done === "store" || done.done === "phone",
    ...savedNote(done),
  };
}

function savedNote(done: Awaited<ReturnType<typeof followLink>>) {
  if (done.done === "picker") {
    return {
      note: `Their store has not let us use that folder yet. Send them this one-tap link in a line, saying it lets us put files in that folder: ${done.url}`,
    };
  }
  if (done.done === "not_connected") {
    return {
      note: `Their ${done.provider === "google" ? "Google Drive" : "Microsoft"} files are not connected for writing yet, so this file went to the chat. Offer to connect it.`,
    };
  }
  const notes = {
    folder: "Their files go in that folder from now on.",
    store:
      "That link is a file, not a folder, so their files go in our app's own folder in that store from now on.",
    phone: "Their files come to this chat from now on.",
    store_off:
      "Saving to SharePoint or OneDrive is not on yet, so this file went to the chat. Say so in a line.",
    not_a_store_link:
      "That is not a Google Drive, SharePoint or OneDrive link, so their files go where they did.",
    unreachable:
      "That folder could not be opened with their connection, so their files go where they did. Say so in a line.",
  } satisfies Record<
    Exclude<
      Awaited<ReturnType<typeof followLink>>["done"],
      "picker" | "not_connected"
    >,
    string
  >;
  return { note: notes[done.done] };
}

/** What the reading found, short enough for a model to read and exact enough to repeat. */
function summaryOf(back: DocumentReadBack) {
  return {
    pages: back.pages,
    slides: back.slides,
    events: back.events,
    sheets: back.sheets?.map((sheet) => ({
      name: sheet.name,
      rows: Math.max(0, sheet.rows.length - 1),
      charts: sheet.charts,
      header: sheet.rows[0],
    })),
    starts_with: back.text.slice(0, 600),
  };
}

/** A file whose reading has none of its title in it did not come out as it was asked for. */
function readsAtAll(spec: DocumentSpec, back: DocumentReadBack) {
  if (spec.format === "xlsx") {
    return (
      back.sheets?.length === spec.sheets.length &&
      back.sheets.every((sheet) => sheet.rows.length >= 1)
    );
  }
  if (spec.format === "csv") return back.text.trim() !== "";
  if (spec.format === "ics") return back.events === spec.events.length;
  if (spec.format === "vcf") return back.contacts === spec.contacts.length;
  const words = spec.title
    .toLowerCase()
    .split(/\W+/u)
    .filter((word) => word.length > 3);
  const text = back.text.toLowerCase();
  return words.length === 0 || words.some((word) => text.includes(word));
}

/**
 * Whether the file came out as asked, with what the design lint found in its reading (decisions
 * DLT1 to DLT5): the read-back's own facts and the heading levels a PDF's reading cannot show; and,
 * where the session holds a record of what it was told and read, every figure on a slide, a sheet,
 * a Word file's or a PDF's page and the caption traced to it and to the files they sent (MFF2,
 * MFF5). A file from their own export is their figures, worked out by code, and is not traced.
 */
function readsAsAsked(
  spec: DocumentSpec,
  back: DocumentReadBack,
  sources: NumberSources | undefined,
  caption: string | undefined
) {
  const none: readonly DesignFinding[] = [];
  if (!readsAtAll(spec, back)) {
    return { reads: false, findings: none, figures: undefined };
  }
  const findings = lintMadeFile(spec, back, designLint);
  const figures = sources
    ? groundNumbers(
        [
          ...numberGroupsOfSpec(spec),
          ...(caption === undefined
            ? []
            : [{ where: "the caption", prose: true, texts: [caption] }]),
        ],
        sources
      )
    : undefined;
  return { reads: true, findings, figures };
}

/**
 * What a made file's figures add to its design check (MFF3): a figure nothing backs is told to the
 * model as the hard finding it was, for `designVerify.figureRounds` rounds; after them only counted
 * as untraced, advisory. They never hold a file: that is the caller's.
 */
function figureFindings(figures: GroundingResult | undefined, told: boolean) {
  if (figures === undefined) return [];
  return groundingFindings(
    told
      ? {
          invented: [],
          unchecked: [...figures.invented, ...figures.unchecked],
          backed: figures.backed,
        }
      : figures
  );
}

/**
 * The job path's own line for what nothing could double-check (ANA1), to end a made file's caption
 * once where a figure in it is unbacked (MFF3): all of it where none of its figures stood, else
 * some of it. Earned (MFF11): a figure nothing states, or one that could not be traced because
 * they sent a photo or a document whose words are not on record; never a short figure the read
 * digest cannot hold after a text read, which keeps the base's advisory count alone.
 */
function notDoubleCheckedOf(
  figures: GroundingResult | undefined,
  copy: {
    readonly notDoubleCheckedAll: string;
    readonly notDoubleCheckedSome: string;
  },
  unseen: boolean
) {
  if (figures === undefined) return undefined;
  if (figures.invented.length + (unseen ? figures.unchecked.length : 0) === 0)
    return undefined;
  return `\n\n${figures.backed === 0 ? copy.notDoubleCheckedAll : copy.notDoubleCheckedSome}`;
}

/**
 * A round about figures alone (MFF13): what nothing states, and that a right one may stay, since the
 * file then goes with the marker; never "it did not pass its design check" or "illustrative". In the
 * registry's words: its first line (`note/made-file.figures-told`, the round and the rounds its
 * number slots), then one line per finding, numbered here, each naming the figure as the file wrote
 * it and so never a slot, then its last line (`note/made-file.figures-keep`), joined by new lines.
 */
/**
 * Whose registry a note about a made file is read from: the chat turn's own, or, for a job's worker,
 * its task's by its market. A worker's file is not traced for figures (the job's delivery judges
 * it), so its notes here are never said; the turn is still named so the read is typed for both.
 */
function noteTurnOf(
  target: NonNullable<Awaited<ReturnType<typeof whoFor>>>
): Parameters<typeof turnPrompts>[0] {
  return target.as === "coordinator"
    ? target.turn
    : { taskId: target.taskId, market: target.market };
}

async function figuresNote(
  turn: Parameters<typeof turnPrompts>[0],
  step: Extract<ReturnType<typeof nextStep>, { step: "fix" }>,
  rounds: number
) {
  const prompts = await turnPrompts(turn);
  const lines = step.fixes.map(
    (item, at) => `${String(at + 1)}. ${item.where}: ${item.detail}`
  );
  return [
    prompts.text("note/made-file.figures-told", {
      round: step.round,
      rounds,
    }).text,
    ...lines,
    prompts.text("note/made-file.figures-keep").text,
  ].join("\n");
}

/**
 * What the model hears once a marked file has gone (MFF13), in the registry's words
 * (`note/made-file.marked`), to end the result's note after a space; nothing where it went unmarked.
 */
async function markedNoteOf(
  turn: Parameters<typeof turnPrompts>[0],
  notDoubleChecked: string | undefined
) {
  if (notDoubleChecked === undefined) return "";
  const prompts = await turnPrompts(turn);
  return ` ${prompts.text("note/made-file.marked").text}`;
}

const notHere = {
  made: false,
  note: "Files can only be made in a conversation with the person themselves.",
};

/**
 * After a made file has gone, what the model says in the chat (decision SXS1-3): a question they
 * asked is answered there, never left inside the file. "Add nothing" left the acceptance run's
 * two spreadsheet questions answered only inside a PowerPoint whose caption was its title
 * (scenario 14, 2026-11-26). A tool result note, kept in code as every tool's result note still is
 * (registry batch 4 moves a tool's description and parameters, not its result notes): it moves
 * into the registry unchanged once result notes have a kind there.
 */
const answerInChatNote =
  "If their message asked a question or for a judgement, such as which is largest, what changed most or whether it is worth it, answer it now in the chat from what you worked out: the answer first, then why, with the figures that decide it, so they never have to open the file to read it.";

function failedNote(cause: unknown) {
  if (cause instanceof EmptyChainError) {
    return "Making files is not available where this person is right now. Say so plainly.";
  }
  if (cause instanceof PortError && cause.code === "document.too_large") {
    return "That file would be too large to send. Offer a shorter one.";
  }
  return "The file could not be made just now. Say so plainly, and do not say it was sent.";
}

/** make_document's words, from its seed (`config/prompts/tool/make-document.md`, SXSY1-8). */
const makeWords = toolWords("tool/make-document");
/** Where `officeExtras` is off: its description and the three parameters it words its own way. */
const plainWords = toolWords("tool/make-document.plain");

const makeDocumentInput = z.object({
  format: documentFormatSchema,
  title: z.string().trim().min(1).max(200),
  made_for: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional()
    .describe(makeWords.parameter("made_for")),
  // The look, from the themes table (THM1 to THM4; landed by B3, who owns this file this round).
  // Each of the three is one of its list, as zod's own refusal names it, and the model reads the
  // list in their words (the design skill's themes, the mode's and density's own texts), not again
  // as an enum on every turn (SXSY1-9).
  theme: z
    .string()
    .pipe(z.enum(themeIds))
    .optional()
    .describe(makeWords.parameter("theme")),
  mode: z
    .string()
    .pipe(z.enum(["persuade", "read", "operate", "experience"]))
    .optional()
    .describe(makeWords.parameter("mode")),
  density: z
    .string()
    .pipe(z.enum(["light", "standard", "dense"]))
    .optional()
    .describe(makeWords.parameter("density")),
  caption: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe(makeWords.parameter("caption")),
  blocks: z
    .array(documentBlockSchema)
    .max(800)
    .optional()
    .describe(makeWords.parameter("blocks")),
  sheets: z
    // A cell's own formula is code's to set, for a ledger's totals (W25), never a model's.
    .array(sheetSchema.omit({ cellFormulas: true }))
    .max(12)
    .optional()
    .describe(makeWords.parameter("sheets")),
  // A slide's figures in one list, one drawn alone and two to four as cards (SXSY1-9).
  slides: z
    .array(slideAskSchema)
    .max(60)
    .optional()
    .describe(makeWords.parameter("slides")),
  // The count they asked for, 0 for none, checked against the read-back before the deck goes;
  // a deck without it is not made (SXSY1-1, SXSY1-11).
  slides_asked: z
    .number()
    .int()
    .min(0)
    .max(60)
    .optional()
    .describe(makeWords.parameter("slides_asked")),
  // A chart they asked for, in the chat as a picture beside the file (SXSY1-7).
  chart_here: z
    .boolean()
    .optional()
    .describe(makeWords.parameter("chart_here")),
  events: z
    .array(calendarEventSchema)
    .max(50)
    .optional()
    .describe(makeWords.parameter("events")),
  columns: z
    .array(z.string().trim().min(1).max(200))
    .max(60)
    .optional()
    .describe(makeWords.parameter("columns")),
  rows: z
    .array(z.array(z.union([z.string().max(4000), z.number(), z.null()])))
    .max(50_000)
    .optional()
    .describe(makeWords.parameter("rows")),
  from_their_file: ledgerRulesSchema
    .optional()
    .describe(makeWords.parameter("from_their_file")),
  reply_language: z
    .string()
    .trim()
    .min(2)
    .max(20)
    .optional()
    .describe(makeWords.parameter("reply_language")),
  team: z
    .string()
    .trim()
    .min(2)
    .max(60)
    .optional()
    .describe(makeWords.parameter("team")),
  save_to: z
    .string()
    .trim()
    .min(5)
    .max(2000)
    .optional()
    .describe(makeWords.parameter("save_to")),
});

const makeDocument = registeredTool("tool/make-document", {
  inputSchema: makeDocumentInput,
  async execute(input, context) {
    const target = await whoFor(context);
    if (!target) return notHere;
    // A deck is counted against the number they asked for, so it is not made until the model says
    // what that was, 0 for none: a count left out would let ours make one too many (SXSY1-11).
    if (input.format === "pptx" && input.slides_asked === undefined) {
      return { made: false, note: countMissingNote };
    }
    const { stack, ctl } = await turnStack(context);
    const followed =
      input.save_to === undefined || target.as !== "coordinator"
        ? undefined
        : await saveToOf(input.save_to, target.userId, context);
    const { plane } = await productionComposition.source.effective();
    let ledger: Ledger | undefined;
    if (input.from_their_file) {
      // Their dates in their market's order where no row shows it (MM-STATEMENT-READER).
      const theirs = theirTransactionsFile(context.messages, {
        dayFirst: readsDayFirst(target.market),
      });
      if (!theirs) {
        return { made: false, note: noExportNote(context.messages) };
      }
      ledger = buildLedger(theirs.read, input.from_their_file, theirs.others);
    }
    // What their export shows is worked out before the file is drawn, so the answer goes first and
    // the file follows it. The words are English, so another language gets them to put in its own.
    const answer = ledger ? statementAnswer(ledger) : undefined;
    const inEnglish = (input.reply_language ?? "en")
      .toLowerCase()
      .startsWith("en");
    let answered = false;
    // The ledger's own file, as code lays it out from their export, checked before the answer is
    // placed (SXS2-P3-6): an export with more rows, or more months, than one sheet here holds (26
    // columns, and the Subscriptions tab takes one a month, so past 22 months) makes no file, and
    // an answer waiting to ride on it would never go.
    const ledgerRaw =
      ledger === undefined
        ? undefined
        : {
            format: "xlsx",
            title: input.title,
            madeFor: input.made_for,
            // Its live totals are an office extra (W25, MOF6): typed values where that is off.
            sheets: featureOn(target.market, "officeExtras")
              ? ledger.sheets
              : ledgerWithoutFormulas(ledger.sheets),
          };
    const tooBig =
      ledgerRaw !== undefined &&
      sheetsTooBig(
        documentSpecSchema.safeParse(
          Object.fromEntries(
            Object.entries(ledgerRaw).filter(([, value]) => value !== undefined)
          )
        )
      );
    // Where one reply holds, the answer is the file's caption, one message with it (MZ5); the
    // live proof of 2026-11-22 had it go ahead of the file as a message of its own. What they asked
    // goes first, a line each, and the detail only while the file's own line keeps its room after it
    // (SXS2-P3-1): the acceptance run's 40 said two of six findings and no month, then "The rest is
    // in the Findings tab." It is always made where the file will go (SXS2-P3-6): a long export says
    // less of it, never a message of its own ahead of the file.
    const caption =
      ledger !== undefined &&
      !tooBig &&
      target.as === "coordinator" &&
      inEnglish &&
      oneReplyIn(target.turn.market)
        ? statementCaption(
            ledger,
            {
              room: oneReply.captionChars - statementLineOf(ledger).length - 2,
              most: oneReply.captionChars,
            },
            plane.copy.files
          )
        : undefined;
    const carried = caption?.text;
    if (
      answer &&
      target.as === "coordinator" &&
      inEnglish &&
      carried === undefined
    ) {
      // With no file to follow, the answer is the whole message, and it ends by saying none was made.
      const bubbles = tooBig
        ? [...answer, plane.copy.files.statementNoFile]
        : answer;
      const sent = await sendOwed({
        conversationId: target.turn.conversationId,
        conversation: target.turn.conversation,
        market: target.turn.market,
        subjectHash: target.turn.subjectHash,
        turnKey: target.turn.turnKey,
        // Once a turn: a second try at the file does not say it all again. It is the turn's answer,
        // keyed as one, so the turn counts as answered and its voice note says it (XJ8).
        key: `${target.turn.turnKey}:reply:statement`,
        body: bubbles.join("\n\n"),
        bubbles,
        threadTo: target.turn.threadTo,
      });
      answered = sent === "landed" || sent === "deferred";
      // With no file after it, it is the tool's own message, the turn's answer, so closing words it
      // holds stay unsent where one reply holds (MG4, MW1).
      if (tooBig && sent === "landed") {
        await noteOwnMessage(target.turn.turnKey, "make_document", {
          as: "sent",
          text: bubbles.join("\n\n"),
        });
      }
      // An export too big for one file here: its answer went alone, saying no file was made, and
      // that was the turn's one message, so nothing is tried again, categories or not (SXS2-P3-6).
      if (tooBig && answered) {
        return {
          made: false,
          note: (await turnPrompts(target.turn)).text("note/statement.no-file")
            .text,
        };
      }
    }
    // A sheet with every row "Other" is not the one they asked for, and a second file after it
    // would send two, so the file waits for the categories. The answer needs none, so it has gone.
    if (input.from_their_file?.categories.length === 0) {
      return {
        made: false,
        answer: answered || carried !== undefined ? undefined : answer,
        note: `${answered ? "The answer has gone to them. " : ""}The file was not made yet. Call make_document again now with from_their_file.categories naming a category for each kind of payee in their file, such as {match: 'AWS', category: 'Cloud'}${answered ? ", and say nothing in between: the answer is not sent twice" : carried !== undefined ? ", and say nothing in between: the answer goes with the file" : ""}.`,
      };
    }
    // Contact cards and a sheet's formulas, totals and shading are the founders' first (FD1, MOF1).
    const extras =
      input.format === "vcf" ||
      (input.sheets ?? []).some(
        (sheet) =>
          sheet.totals !== undefined ||
          sheet.highlight !== undefined ||
          sheet.columns.some((column) => column.formula !== undefined)
      );
    if (extras && !featureOn(target.market, "officeExtras")) {
      return {
        made: false,
        note: "Contact cards, formulas, totals and highlights are not available here yet. Make the file without them, or say so.",
      };
    }
    const raw = ledgerRaw ?? {
      format: input.format,
      title: input.title,
      madeFor: input.made_for,
      theme: input.theme,
      mode: input.mode,
      density: input.density,
      blocks: input.blocks,
      sheets: input.sheets,
      slides: input.slides?.map(slideOfAsk),
      // 0 is "they gave no number": nothing to count against (SXSY1-11).
      slidesAsked:
        input.format === "pptx" && input.slides_asked !== 0
          ? input.slides_asked
          : undefined,
      events: input.events,
      contacts:
        input.format === "vcf"
          ? contactsFromTable(input.columns ?? [], input.rows ?? [])
          : undefined,
      columns: input.format === "vcf" ? undefined : input.columns,
      rows: input.format === "vcf" ? undefined : input.rows,
    };
    const spec = documentSpecSchema.safeParse(
      Object.fromEntries(
        Object.entries(raw).filter(([, value]) => value !== undefined)
      )
    );
    if (!spec.success) {
      return {
        made: false,
        note: `That is not enough to make a ${input.format}: ${spec.error.issues
          .slice(0, 3)
          .map(
            (issue) => `${pathAsAsked(issue.path).join(".")} ${issue.message}`
          )
          .join("; ")}. Fix it and try again.`,
      };
    }
    try {
      // Drawn in their team's brand kit where they said yes to one (field round 2, B9's TMK7).
      const teamId = input.team
        ? (await teamsOf(db, target.userId)).find(
            (team) => team.name.toLowerCase() === input.team?.toLowerCase()
          )?.id
        : undefined;
      const brand = await brandLookFor({
        userId: target.userId,
        market: target.market,
        teamId,
      });
      // A market whose law asks for a label of its own on what leaves the service (SXSY1-3).
      const lawLabel =
        ownEntry(plane.markets, target.market)?.notices.outputLabel !==
        undefined;
      // The day the file says it was made, which its read-back marks as its byline (RSA73).
      const createdAt = Date.now();
      const made = await stack.document.render(
        {
          spec: spec.data,
          author: plane.product.name,
          createdAt,
          label: fileLabel(plane, target.market),
          // On every slide only where the market's law asks for a label of its own (SXSY1-3).
          labelOnSlides: lawLabel,
          // A date on the file as the market writes one, in their zone (SXSY1-5).
          dates: {
            locale: numberLocaleOf(target.market),
            timeZone: await pageZoneOf(target.conversationId),
          },
          brand,
        },
        ctl(context.abortSignal)
      );
      const back = await stack.document.readBack(
        { format: made.format, bytes: made.bytes },
        ctl(context.abortSignal)
      );
      const record =
        ledger || target.as !== "coordinator"
          ? undefined
          : await wordsOnRecord(context.session.auth).catch(
              (cause: unknown) => {
                logFailure("design grounding", cause);
                return undefined;
              }
            );
      // Every file they sent in this chat is theirs, as their words are (MFF2).
      const sources =
        record === undefined
          ? undefined
          : { ...record, files: everyTheirFileIn(context.messages) };
      const asked = readsAsAsked(
        spec.data,
        back,
        sources,
        ledger ? undefined : input.caption
      );
      if (!asked.reads) {
        return {
          made: false,
          note: "The file did not read back as asked, so it was not sent. Say it didn't work.",
        };
      }
      // A formula column the same on every row while what it reads differs reads one fixed row
      // (OM-2): the file is not sent, and the reason goes back so it is made again right.
      const flat = flatColumnsOf(spec.data, back);
      if (flat !== undefined) return { made: false, note: flat };
      // A deck whose slides, read back, are not the number they asked for is not sent (SXSY1-1):
      // the reason goes back so it is made again right, and after the rounds an honest line.
      const countKey = `${target.conversationId}:pptx:count`;
      const miscounted = slideCountOf(spec.data, back);
      if (miscounted !== undefined) {
        const round = fixRoundsSoFar(countKey) + 1;
        if (round > designVerify.decks.countRounds) {
          clearFixRounds(countKey);
          return { made: false, note: countGiveUpNote(miscounted) };
        }
        noteFixRound(countKey, round);
        return { made: false, note: countNote(miscounted) };
      }
      clearFixRounds(countKey);
      // A hard design finding blocks the send: at most two rounds of fixes, then an honest line. A
      // figure nothing backs is told with them, or alone, for its own rounds, and never holds the
      // file: it goes with it, marked (MFF1, MFF3).
      const roundKey = `${target.conversationId}:${spec.data.format}`;
      // The telling is this file's own (MFF12): another file in the chat is told of its figures.
      const figureKey = `${roundKey}:figures:${spec.data.title.slice(0, 120)}`;
      const figuresTold =
        fixRoundsSoFar(figureKey) >= designVerify.figureRounds;
      const figures = figureFindings(asked.figures, figuresTold);
      const lintHolds = hardFindings(asked.findings).length > 0;
      const rounds = lintHolds
        ? designVerify.fixRounds
        : designVerify.figureRounds;
      const step = nextStep(
        [...asked.findings, ...figures],
        lintHolds ? fixRoundsSoFar(roundKey) : fixRoundsSoFar(figureKey),
        { ...designVerify, fixRounds: rounds }
      );
      if (step.step === "fix") {
        if (lintHolds) noteFixRound(roundKey, step.round);
        if (hardFindings(figures).length > 0) {
          noteFixRound(figureKey, fixRoundsSoFar(figureKey) + 1);
        }
        return {
          made: false,
          design: step.fixes.map((item) => item.code),
          note: lintHolds
            ? fixNote(step, rounds)
            : await figuresNote(noteTurnOf(target), step, rounds),
        };
      }
      // Only a lint finding gives up: with none, a figure told its rounds is advisory, so it ships.
      if (step.step === "give_up") {
        clearFixRounds(roundKey);
        clearFixRounds(figureKey);
        return {
          made: false,
          design: step.fixes.map((item) => item.code),
          note: honestNote(step),
        };
      }
      clearFixRounds(roundKey);
      const notDoubleChecked = notDoubleCheckedOf(
        asked.figures,
        plane.copy.tasks,
        sources?.unseen === true
      );
      const markedNote = await markedNoteOf(
        noteTurnOf(target),
        notDoubleChecked
      );
      const advice =
        step.advisory.length === 0
          ? undefined
          : step.advisory
              .slice(0, 3)
              .map((item) => item.detail)
              .join(" ");
      // A deck's slides drawn and looked at before it goes (SXSY1-6): a sure fault sends it back
      // for one redraft, and after that it goes with the fault named for the model to say.
      const deckKey = `${target.conversationId}:pptx:look`;
      const deckLook = await lookAtDeck({
        stack,
        ctl: ctl(context.abortSignal),
        channel: target.as === "coordinator" ? target.turn.channel : undefined,
        spec: spec.data,
        back,
      });
      const deckStep =
        deckLook?.verdict === "fix"
          ? nextStep(deckLook.findings, fixRoundsSoFar(deckKey), {
              fixRounds: designVerify.decks.lookRounds,
              fixesListed: designVerify.fixesListed,
            })
          : undefined;
      if (deckStep?.step === "fix") {
        noteFixRound(deckKey, deckStep.round);
        return {
          made: false,
          design: deckStep.fixes.map((item) => item.code),
          note: `${fixNote(deckStep, designVerify.decks.lookRounds)}\nOn a slide that means fewer words, a shorter title, or the rest on a slide of its own.`,
        };
      }
      clearFixRounds(deckKey);
      // Cleared only once the deck's look has passed or given up, so a redraft the look asks for is
      // not told its figures again (MFF12).
      clearFixRounds(figureKey);
      const lookStill =
        deckStep?.step === "give_up"
          ? `A look at its slides still found: ${deckStep.fixes.map((item) => item.detail).join(" ")} Say so in a few words, and offer to fix it.`
          : undefined;
      const kept = await keepMadeFile({
        stack,
        ctl: ctl(context.abortSignal),
        conversationId: target.conversationId,
        userId: target.userId,
        market: target.market,
        taskId: target.as === "worker" ? target.taskId : undefined,
        kind: "document",
        file: made,
        title: spec.data.title,
      });
      const holds = summaryOf(back);
      const layout = wideRowNote(spec.data);
      const lost =
        made.lostCharacters && made.lostCharacters > 0
          ? `${String(made.lostCharacters)} characters could not be drawn in this format and show as ?. A docx keeps them.`
          : undefined;
      const totals = ledger
        ? {
            transactions: ledger.rows,
            // Only the start of their file was given, so every figure covers only these rows.
            only_the_start_was_read: ledger.cut ? true : undefined,
            unread_lines: ledger.skipped,
            months: ledger.months,
            findings: ledger.look.findings.map((finding, at) => ({
              number: at + 1,
              type: finding.label,
              payee: finding.payee,
              dates: finding.dates,
              at_stake: finding.atStake,
              detail: finding.detail,
            })),
            checked: ledger.look.checks.map((check) => check.detail),
            subscriptions: ledger.services.map((service) => ({
              service: service.payee,
              kind: service.kind,
              normal_monthly: service.normal,
            })),
            largest_categories: ledger.byCategory.slice(0, 8),
          }
        : undefined;
      if (target.as === "worker") {
        if (!kept) {
          return {
            made: false,
            note: "The file could not be kept for the result just now.",
          };
        }
        // Its read-back, named by its first line: what the delivery puts to the judge, statement by
        // statement, against what the job read, before the file goes (decisions RSA40, RSA41).
        // Its headings marked by the file's own structure, so a heading is never put to the judge and
        // every other line is (RSA73); a read-back cut short says so on its last line.
        const evidenceId = await recordEvidence(context, {
          kind: "file_readback",
          source: "make_document",
          text: madeReadBackText({
            name: made.name,
            text: back.text,
            spec: spec.data,
            createdAt,
          }),
        });
        return {
          made: true,
          evidence_id: evidenceId,
          name: made.name,
          holds,
          layout,
          totals,
          lost,
          answer,
          design_advice: advice,
          design_look: lookStill,
          // A fact in the file rests on what was read, never on the file that repeats it: our
          // delivery checks every statement in it against what was read, and holds it when one is
          // found wrong (RSA46).
          note: answer
            ? "It goes to them with your result once its statements are checked against what you read. answer is what the export shows, worked out exactly: build the result on it, in that order, keeping every figure. A claim that the file holds something cites this evidence_id; a fact in it cites the page, search or file it came from."
            : "It goes to them with your result once its statements are checked against what you read. A claim that the file holds something cites this evidence_id; a fact in it cites the page or search it came from, and still goes in your claims.",
        };
      }
      // A chart they asked for goes in the chat as a picture, ahead of the file (SXSY1-7), with
      // the market's own label on it only where its law asks for one.
      const chartShown =
        input.chart_here === true
          ? await sendChartPicture({
              stack,
              ctl: ctl(context.abortSignal),
              spec: spec.data,
              back,
              target,
              callId: context.callId,
              label: lawLabel ? fileLabel(plane, target.market) : undefined,
            })
          : undefined;
      const chartNote =
        chartShown === undefined
          ? undefined
          : chartShown
            ? chartShownNote
            : chartNotShownNote;
      const outcome = await sendMadeFile({
        stack,
        ctl: ctl(context.abortSignal),
        conversation: target.turn.conversation,
        file: made,
        kept,
        caption:
          ledger && back.sheets
            ? statementFileCaption(back.sheets, {
                cutAfterRows: ledger.cut ? ledger.rows : undefined,
              })
            : input.caption,
        idempotencyKey: `${target.turn.turnKey}:file:${context.callId}`,
        // The turn's answer, its one message once it lands (MG4), except where the model is still
        // to say a statement's answer after it (no caption carried it, and it did not go first).
        answers:
          !totals || answered || carried !== undefined
            ? { turnKey: target.turn.turnKey, tool: "make_document" }
            : undefined,
        // Their own store first, as its link alone, where one is connected (field round 2, DFO1).
        toStore: true,
        lead: carried,
        // What nothing backs goes with it, its caption ending once on the job path's line (MFF3).
        closing: notDoubleChecked,
      });
      // The answer went at the head of the file's own message (MZ5).
      if (carried !== undefined && landed(outcome)) answered = true;
      if (!landed(outcome)) {
        return {
          made: true,
          sent: false,
          // Whether a picture of its chart went ahead of it, so nothing said of it is untrue.
          chart_picture: chartNote,
          note: "The file was made but could not be sent on this channel. Say so plainly.",
        };
      }
      if (outcome.stored !== undefined) {
        return {
          made: true,
          sent: true,
          name: made.name,
          as:
            outcome.stored.provider === "google"
              ? "google_drive_link"
              : "microsoft_link",
          holds,
          layout,
          totals,
          lost,
          design_advice: advice,
          design_look: lookStill,
          chart_picture: chartNote,
          answer: answered ? undefined : answer,
          save_to: followed,
          note: `It is in their own store, in our app's folder or the one they chose, read back from there, and its link has gone to them. Do not send the link again or paste the file. ${answerInChatNote} Otherwise say in a line at most what is in it, from holds.${markedNote}`,
        };
      }
      // A job this turn started for the same ask ends here, and the model hears so (OX3).
      return await withJobsAnswered(
        turnAttributes(context.session.auth),
        { callId: context.callId, name: "make_document" },
        {
          save_to: followed,
          made: true,
          sent: true,
          name: made.name,
          as: outcome.mode === "degraded" ? outcome.as : "file",
          holds,
          layout,
          totals,
          lost,
          // Advisory only, such as copy tells: worth a better next file, never a reason to redo this one.
          design_advice: advice,
          design_look: lookStill,
          chart_picture: chartNote,
          // Only when it has not gone already, so the model has it to put into their language.
          answer: answered ? undefined : answer,
          note: !totals
            ? `It has gone to them, its caption saying what is in it. Do not paste it or describe it. ${answerInChatNote} Otherwise add nothing unless you ask them something.${markedNote}`
            : carried !== undefined && answered
              ? await statementCaptionNote(target.turn, caption?.left ?? [])
              : answered
                ? "The answer has gone to them already, before the file: what to check first, the duplicates, what else is worth a look, what checked out fine, and the subscriptions month by month, then the file with a line saying where the charts are. Do not repeat any of it or describe the file. Reply with one short line at most: one useful offer that fits, such as drafting a note to a supplier about a double payment."
                : "It has gone to them. Now send answer as your reply, in their language, bubble by bubble and in that order, keeping every figure and cent exactly. Call a finding something to check, not fraud. Do not paste the sheet.",
        }
      );
    } catch (cause) {
      logFailure("make document", cause);
      return { made: false, note: failedNote(cause) };
    }
  },
});

/**
 * The line a statement's file goes with as it is drawn from the ledger, before the file is made:
 * its tabs and where its charts are (`statementFileCaption`). Its caption keeps this line's room
 * after the answer where the answer's asked lines leave it (SXS2-P3-1).
 */
function statementLineOf(ledger: Ledger) {
  return statementFileCaption(
    ledger.sheets.map((sheet) => ({
      name: sheet.name,
      charts: sheet.chart === undefined ? 0 : 1,
    })),
    { cutAfterRows: ledger.cut ? ledger.rows : undefined }
  );
}

/**
 * Whether a ledger's own file is refused for its size alone (SXS2-P3-6): a sheet with more columns
 * or rows than one sheet here holds, which their export decides and no second try changes. A cell
 * or a title it refuses is not this.
 */
function sheetsTooBig(parsed: ReturnType<typeof documentSpecSchema.safeParse>) {
  return (
    !parsed.success &&
    parsed.error.issues.some(
      (issue) =>
        issue.code === "too_big" &&
        issue.path[0] === "sheets" &&
        (issue.path[2] === "columns" || issue.path[2] === "rows") &&
        issue.path.length <= 4
    )
  );
}

/**
 * What the model is told once a statement's answer went as its file's caption (SXS2-P3-1): that it
 * was the whole message where nothing was left for the file, and where something was, that what
 * they asked went first and the caption's last line names the rest, so the model never adds the
 * whole answer again and never "add nothing" over a part it left out. In the registry's words.
 */
async function statementCaptionNote(
  turn: Parameters<typeof turnPrompts>[0],
  left: readonly string[]
) {
  const prompts = await turnPrompts(turn);
  return prompts.text(
    left.length === 0
      ? "note/statement.caption-whole"
      : "note/statement.caption-left"
  ).text;
}

/**
 * Why a made workbook is not sent: a formula column the same on every data row while a column it
 * reads differs (OM-2), from the read-back, which is what anyone opening it sees. Undefined when
 * every formula column holds.
 */
function flatColumnsOf(spec: DocumentSpec, back: DocumentReadBack) {
  if (spec.format !== "xlsx") return undefined;
  const flat = spec.sheets.flatMap((sheet, at) => {
    const read = back.sheets?.[at];
    return read === undefined ? [] : flatFormulaColumns(sheet, read);
  });
  if (flat.length === 0) return undefined;
  const named = flat
    .slice(0, 3)
    .map(({ header, value }) => `"${header}" shows ${value}`)
    .join("; ");
  return `Not sent: ${named} on every row while the figures it reads differ, so its formula reads one fixed row. Write each row's own cell with {r}, such as B{r}, and make it again. If every row truly is the same, write the figure as a value.`;
}

/**
 * A deck whose read-back count is not the number they asked for (SXSY1-1), with both, or
 * undefined where it is, where it is not a deck, or where they gave no number. A deck whose count
 * could not be read is not the number they asked for: fail closed. Its notes below are tool result
 * notes, kept in code as every tool's still is: the registry's plan has no kind for them yet.
 */
function slideCountOf(spec: DocumentSpec, back: DocumentReadBack) {
  if (spec.format !== "pptx" || spec.slidesAsked === undefined)
    return undefined;
  if (back.slides === spec.slidesAsked) return undefined;
  return {
    asked: spec.slidesAsked,
    has: back.slides,
    opensWithTitle: spec.slides[0]?.layout === "title",
  };
}

function countNote(count: NonNullable<ReturnType<typeof slideCountOf>>) {
  const has =
    count.has === undefined
      ? "its slides could not be counted"
      : `it has ${String(count.has)} slides`;
  return `Not sent: ${has}, and they asked for ${String(count.asked)}. Make it again with exactly ${String(count.asked)}, counting a title slide. ${count.opensWithTitle ? "Your first slide is the title slide." : "Ours is added ahead of yours only when there is room, so either make your first slide a title slide or leave room for ours."} A slide with more points than fit goes on as a second slide, so keep each to a few.`;
}

/** A deck asked for with no count, refused before anything is drawn (SXSY1-11). */
const countMissingNote =
  "Not made: with a pptx, give slides_asked, how many slides they asked for, counting a title slide, or 0 if they gave no number. Then make it again.";

/**
 * A spec's complaint as the model wrote the slide: a slide's one figure is the spec's `stat`, which
 * the model gave as the first of its `stats` (SXSY1-9).
 */
function pathAsAsked(path: readonly PropertyKey[]): readonly PropertyKey[] {
  return path[0] === "slides" && path[2] === "stat"
    ? [...path.slice(0, 2), "stats", 0, ...path.slice(3)]
    : path;
}

function countGiveUpNote(count: NonNullable<ReturnType<typeof slideCountOf>>) {
  return `Nothing was sent, and do not try again now. Tell them plainly, in a line, that the deck kept coming out at ${count.has === undefined ? "a different number of" : String(count.has)} slides, not the ${String(count.asked)} they asked for, and offer to send it as it is or with fewer points.`;
}

// What the model hears of a chart they asked for (SXSY1-7). Tool result notes, kept in code as
// every tool's result note still is: the registry's plan has no kind for them yet (SXSY1-8).
const chartShownNote =
  "Its first chart went to them as a picture in the chat, ahead of the file. Do not send it again.";
const chartNotShownNote =
  "No picture of a chart went to them: the file holds no chart with figures in it, or it could not be drawn or sent here. Do not say they can see a chart in the chat.";

/**
 * The first chart a made file holds, drawn from the figures its own chart keeps (SXSY1-10), as a
 * picture in the chat ahead of the file (SXSY1-7): kept as a made picture, so it goes with its
 * conversation, and never to their store. Whether it landed.
 */
async function sendChartPicture(input: {
  readonly stack: Awaited<ReturnType<typeof turnStack>>["stack"];
  readonly ctl: ReturnType<Awaited<ReturnType<typeof turnStack>>["ctl"]>;
  readonly spec: DocumentSpec;
  readonly back: DocumentReadBack;
  readonly target: Extract<
    NonNullable<Awaited<ReturnType<typeof whoFor>>>,
    { readonly as: "coordinator" }
  >;
  readonly callId: string;
  readonly label?: string | undefined;
}) {
  try {
    const drawn = await chartPicture({
      stack: input.stack,
      ctl: input.ctl,
      back: input.back,
      label: input.label,
    });
    if (drawn === undefined) return false;
    // A chart the file keeps with no title of its own goes under the file's.
    const picture = {
      bytes: drawn.bytes,
      title: drawn.title.trim() === "" ? input.spec.title : drawn.title,
    };
    const file = {
      name: "chart.png",
      mediaType: "image/png",
      bytes: picture.bytes,
      format: "png",
    };
    const kept = await keepMadeFile({
      stack: input.stack,
      ctl: input.ctl,
      conversationId: input.target.conversationId,
      userId: input.target.userId,
      market: input.target.market,
      kind: "image",
      file,
      title: picture.title,
    });
    const outcome = await sendMadeFile({
      stack: input.stack,
      ctl: input.ctl,
      conversation: input.target.turn.conversation,
      file,
      kept,
      caption: picture.title,
      idempotencyKey: `${input.target.turn.turnKey}:chart:${input.callId}`,
      // A picture goes in the chat, never as a link to their store (W18, ruling R5). It leaves
      // `answers` out: it rides ahead of the file, which is the turn's answer (MG4, SXSY1-12).
      toStore: false,
    });
    return landed(outcome);
  } catch (cause) {
    logFailure("chart picture sent", cause);
    return false;
  }
}

/** A note on a workbook laid out as one wide row (OM-2): never a refusal, a summary can be one. */
function wideRowNote(spec: DocumentSpec) {
  if (spec.format !== "xlsx") return undefined;
  const wide = spec.sheets.find((sheet) => oneWideRow(sheet));
  return wide === undefined
    ? undefined
    : `"${wide.name}" is one row across ${String(wide.columns.length)} columns. A sheet reads best one row per item, the items down the side; if these columns are items, offer that layout.`;
}

/** A sheet with no formula column, total row or shading, where `officeExtras` is off (MOF6). */
const plainSheetSchema = sheetSchema
  .omit({ totals: true, highlight: true, cellFormulas: true })
  .extend({
    columns: z
      .array(sheetSchema.shape.columns.element.omit({ formula: true }))
      .min(1)
      .max(26),
  });

/**
 * make_document where the market has `officeExtras` off: the same tool, whose sheets hold none of
 * the extras' words, so a person who cannot use them does not carry them (decision MFI3).
 */
const { description: _madeWords, ...makeDocumentRest } = makeDocument;
const makePlainDocument = registeredTool("tool/make-document.plain", {
  ...makeDocumentRest,
  inputSchema: makeDocumentInput.extend({
    format: documentFormatSchema.exclude(["vcf"]),
    columns: makeDocumentInput.shape.columns.describe(
      plainWords.parameter("columns")
    ),
    rows: makeDocumentInput.shape.rows.describe(plainWords.parameter("rows")),
    sheets: z
      .array(plainSheetSchema)
      .max(12)
      .optional()
      .describe(plainWords.parameter("sheets")),
  }),
});

const makeImage = registeredTool("tool/make-image", {
  inputSchema: z.object({
    prompt: z.string().trim().min(1).max(2000),
    layout: z.enum(["square", "portrait", "landscape"]).default("square"),
  }),
  async execute(input, context) {
    const target = await whoFor(context);
    if (target?.as !== "coordinator") return notHere;
    const { stack, ctl } = await turnStack(context);
    const { plane } = await productionComposition.source.effective();
    try {
      const picture = await stack.image.generate(
        { prompt: input.prompt, aspect: input.layout, quality: "standard" },
        ctl(context.abortSignal)
      );
      // Marked as generated by the image port, before it reached here.
      const file = {
        name: "picture.png",
        mediaType: "image/png",
        bytes: picture.bytes,
        format: "png",
      };
      const kept = await keepMadeFile({
        stack,
        ctl: ctl(context.abortSignal),
        conversationId: target.conversationId,
        userId: target.userId,
        market: target.market,
        kind: "image",
        file,
        title: input.prompt.slice(0, 200),
      });
      const outcome = await sendMadeFile({
        stack,
        ctl: ctl(context.abortSignal),
        conversation: target.turn.conversation,
        file,
        kept,
        // The visible half of the mark goes with it, every time.
        caption: aiImageLine(plane),
        idempotencyKey: `${target.turn.turnKey}:image:${context.callId}`,
        // The turn's answer: its one message once it lands (MG4).
        answers: { turnKey: target.turn.turnKey, tool: "image" },
        // A picture goes in the chat, never as a link to their store (W18, ruling R5, amending
        // F2Y7a); a copy goes there only when they ask, through send_picture.
        toStore: false,
      });
      return landed(outcome)
        ? {
            made: true,
            sent: true,
            picture: kept?.row.id,
            note: "It has gone to them, marked as made with AI, as the whole message: add nothing unless you ask them something.",
          }
        : {
            made: true,
            sent: false,
            note: "The picture was made but could not be sent here. Say so plainly.",
          };
    } catch (cause) {
      logFailure("make image", cause);
      const refused =
        cause instanceof PortError && cause.code === "image.refused";
      return {
        made: false,
        note: refused
          ? "The picture service would not draw that. Say so plainly, and offer something else."
          : cause instanceof EmptyChainError ||
              (cause instanceof PortError && cause.code.startsWith("toggle."))
            ? "Making pictures is not available where this person is. Say so plainly."
            : "The picture could not be made just now. Say so plainly.",
      };
    }
  },
});

/** Their Word, Excel or PowerPoint file, from this conversation's own sandbox, where what they sent was put. */
async function theirOfficeFile(context: ToolContext, path: string) {
  const at = attachmentPath(path);
  if (!at) return undefined;
  const format = /\.docx$/iu.test(at.name)
    ? "docx"
    : /\.xlsx$/iu.test(at.name)
      ? "xlsx"
      : /\.pptx$/iu.test(at.name)
        ? "pptx"
        : undefined;
  if (!format) return undefined;
  const sandbox = await context.getSandbox();
  const bytes = await Promise.resolve(
    sandbox.readBinaryFile({ path: at.path })
  ).catch(() => null);
  if (!bytes || sniffMedia(bytes).family !== "zip") return undefined;
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  return hash === at.hash
    ? ({ name: at.name, format, bytes: new Uint8Array(bytes) } as const)
    : undefined;
}

const editDocumentInput = z.strictObject({
  path: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .describe(editDocumentWords.parameter("path")),
  edits: z.array(documentEditSchema).min(1).max(40),
});

const editDocument = registeredTool("tool/edit-document", {
  availableInSubagents: false,
  inputSchema: editDocumentInput,
  async execute(input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) return notHere;
    const userId = await conversationUserId(db, turn.conversationId);
    if (!userId) return notHere;
    const file = await theirOfficeFile(context, input.path);
    if (!file) {
      return {
        made: false,
        note: "That is not a Word, Excel or PowerPoint file they sent here. Use its attached-file path exactly.",
      };
    }
    if (file.format === "pptx" && !featureOn(turn.market, "officeExtras")) {
      return {
        made: false,
        note: "Decks can't be changed here yet. Say so plainly.",
      };
    }
    const { stack, ctl } = await turnStack(context);
    if (!stack.document.edit)
      return {
        made: false,
        note: "Files can't be changed here. Say so plainly.",
      };
    try {
      const edited = await stack.document.edit(
        { format: file.format, bytes: file.bytes },
        input.edits,
        ctl(context.abortSignal)
      );
      const back = await stack.document.readBack(
        { format: file.format, bytes: edited.bytes },
        ctl(context.abortSignal)
      );
      // A replacement counts only where its new words read back from the new file.
      const results = edited.results.map((result, index) => {
        const edit = input.edits[index];
        if (
          result.done &&
          edit?.type === "replace" &&
          edit.with !== "" &&
          !back.text.includes(edit.with)
        ) {
          return { done: false as const, why: "did_not_read_back" as const };
        }
        return result;
      });
      const done = results.filter((result) => result.done).length;
      if (done === 0) {
        return {
          made: false,
          results,
          note: "Nothing could be changed, so no file was sent. Say what wasn't found, in a line.",
        };
      }
      const name =
        file.name.replace(/\.(docx|xlsx|pptx)$/iu, "") +
        `-edited.${file.format}`;
      const out = {
        name,
        mediaType: documentMediaTypes[file.format],
        bytes: edited.bytes,
      };
      const kept = await keepMadeFile({
        stack,
        ctl: ctl(context.abortSignal),
        conversationId: turn.conversationId,
        userId,
        market: turn.market,
        kind: "document",
        file: { ...out, format: file.format },
        title: name,
      });
      const outcome = await sendMadeFile({
        stack,
        ctl: ctl(context.abortSignal),
        conversation: turn.conversation,
        file: out,
        kept,
        caption: `Changed ${String(done)} of ${String(results.length)}, each read back from the new file. Your own file is as it was.`,
        idempotencyKey: `${turn.turnKey}:edit:${context.callId}`,
        // A new file in their store, as it is, next to nothing of theirs written over (F2Y7a).
        toStore: true,
        asIs: true,
      });
      return {
        made: true,
        sent: outcome.mode === "native" || outcome.mode === "degraded",
        results,
        note: "The changed copy is with them. Say in one line what changed and what wasn't found.",
      };
    } catch (cause) {
      logFailure("document edit", cause);
      return { made: false, note: failedNote(cause) };
    }
  },
});

const [replaceEdit, appendEdit, setEdit, appendRowEdit] =
  documentEditSchema.options;

/** edit_document where `officeExtras` is off, which leaves decks out of its words (MOF3, MFI3). */
const { description: _decksWords, ...editDocumentDefinition } = editDocument;
const plainEditDocument = registeredTool("tool/edit-document.plain", {
  ...editDocumentDefinition,
  inputSchema: editDocumentInput.extend({
    edits: z
      .array(
        z.discriminatedUnion("type", [
          replaceEdit.omit({ slide: true }),
          appendEdit.omit({ slide: true }),
          setEdit,
          appendRowEdit,
        ])
      )
      .min(1)
      .max(40),
  }),
});

const coordinatorTools = {
  edit_document: editDocument,
  make_document: makeDocument,
  make_image: makeImage,
};

const workerTools = { make_document: makeDocument };

export default defineDynamic((context) => {
  if (taskWorkerIdentity(context.session.auth)) {
    // A worker holds what its task was granted, as the wire already says (EQ90).
    return offeredOnCall(context.session.auth, workerTools);
  }
  const turn = turnAttributes(context.session.auth);
  if (!turn) return null;
  return resolveModeTools(context, {
    interactive: featureOn(turn.market, "officeExtras")
      ? coordinatorTools
      : {
          ...coordinatorTools,
          edit_document: plainEditDocument,
          make_document: makePlainDocument,
        },
  });
});
