/**
 * The file that comes with background work: the detail behind a short message, made from what the
 * judge let stand and the sources the system itself recorded, and any file a worker made, which
 * goes only when something it found stood. A document a research worker made goes only once its
 * own statements were put to the judge and none was found wrong (`checkedMadeDocuments` in the
 * fan-in, decisions RSA40 to RSA44), and what of it stood is the answer where nothing else did.
 * Each is read back before it goes. Since wave 4 the
 * detail is a hosted page where one can be made (HP10), and the PDF where not. Since wave 6 the
 * page is made whether or not a phone could open its link, and goes ahead of the words as its card
 * and pictures of it, with the link on its buttons where there is one (decisions PR2, PR4, PR9).
 */
import { bubbleCap, oneReply } from "@config/settings";
import { productionComposition } from "@compose/production";
import { withLinkLabels } from "@core/ports/document";
import {
  askedForFile,
  researchReport,
  wantsAResultFile,
} from "@core/documents/report";
import { answerDocument } from "@core/documents/answer-document";
import { otherTurnReader } from "@core/documents/other-turns";
import {
  asksForAFile,
  asksForAPage,
  fileFormAsked,
} from "@core/pages/research";
import { askedFileForm, fileFormNamed } from "@core/documents/file-form";
import type { AskedFileForm } from "@core/documents/file-form";
import { cardKinds, codeKind, connectorKind } from "@core/orchestration/kinds";
import { madeThingOwed } from "@core/orchestration/answer-mode";
import type { AnswerMode } from "@core/orchestration/answer-mode";
import { leadOutrunsMessage } from "@core/orchestration/fan-in";
import {
  jobLeadForMessage,
  jobLeadLines,
  leadOfJob,
} from "@core/orchestration/pick";
import {
  pickedPhotosOf,
  pickTieOfJob,
  previewOfPick,
} from "@core/orchestration/pick-card";
import type { EvidenceItem, WorkerClaim } from "@core/orchestration/report";
import { channelIdSchema } from "@core/control-plane/types";
import type {
  ButtonRows,
  ConversationRef,
  FileLink,
  MessageRef,
  Outcome,
} from "@core/ports/channel";
import type { ControlPlane } from "@core/control-plane/types";
import { fillName } from "@core/turn/entry";
import { withNoticeFolded } from "@core/turn/disclosure";
import type { Ctl } from "@core/ports/common";
import { db } from "@db";
import {
  madeNamesOfTask,
  markMadeFileSent,
  renewMadeFileLink,
  unsentFilesOfTasks,
} from "@db/services/files";
import type { MadeFileRow } from "@db/services/files";
import { inboundOfIds, otherInboundBodies } from "@db/services/messaging";
import { readConversationForProactive } from "@db/services/proactive";
import { evidenceOfTask, workersOfTask } from "@db/services/tasks";
import { checkedChip } from "@core/cards/checked";
import { refusalPictureStart } from "@core/cards/proof";
import { cardLimits } from "@core/cards/limits";
import { cardPartOfName, planCardHtml, planCardName } from "@core/cards/plan";
import type { PlanCardPicture } from "@core/cards/plan";
import { sniffMedia } from "@core/media/sniff";
import { errandOfSource, stepsOfErrands } from "@db/services/errands";
import type { TaskRow } from "@db/services/tasks";
import { storedPageSchema } from "@core/pages/model";
import { isProof, sendProofAlbum } from "../cards/album";
import { asDataUri } from "../cards/pictures";
import { keepProofPage } from "../compute/proof-page";
import { trustLineFor } from "../compute/trust-line";
import type { OwedSend } from "../messaging/delivery";
import { captionClosedBy, oneReplyIn } from "../messaging/one-reply";
import { logFailure, traceMetric } from "../messaging/trace";
import { pageAsFile } from "../pages/picture";
import { keepResearchPage, leadWordsOf } from "../pages/research";
import { turnPrompts } from "../registry/turn";
import { sendPage } from "../pages/send";
import { pageZoneOf } from "../pages/zone";
import {
  fileLabel,
  fileToStoreFirst,
  keepMadeFile,
  landed,
  madeFileLink,
  sendMadeAlbum,
  sendMadeFile,
} from "./files";
import type { KeptFile } from "./files";
import { brandLookFor } from "../teams/kits";
import { destinationOf } from "./stores";

/**
 * The message's last line, where the detail is: the line saying a file follows. None for a page,
 * which has gone ahead of the words as its card, with its link on the card's buttons (PR4).
 */
export function resultFileLine(plane: ControlPlane, file: KeptFile) {
  return file.row.kind === "page"
    ? undefined
    : fillName(plane, plane.copy.files.resultFile);
}

/** Letters and digits alone, for finding one text inside another a writer laid out its own way. */
function plain(text: string) {
  return text.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "");
}

/** How many of a text's first letters and digits a made copy must read back as holding. */
const heldLetters = 40;

/**
 * Whether a made copy's words, read back as letters and digits (`plain`), hold a text's first
 * letters and digits as the copy shows it, a link as its label (OWN50): a run of characters a
 * file's font cannot draw stands for up to three letters or none each, as the PDF writes "Rs" for
 * "₹" (CMD8). Every finding with a rupee figure in its first words made our own PDF fail this, so
 * the PDF they asked for went as "I couldn't make the PDF". Each run is one bounded gap, never a
 * pattern that can take long.
 */
function readsBackHolding(back: string, text: string) {
  let pattern = "";
  let letters = 0;
  let gap = 0;
  for (const char of withLinkLabels(text).toLowerCase()) {
    if (letters >= heldLetters) break;
    if (/[a-z0-9]/u.test(char)) {
      if (gap > 0) pattern += `[a-z0-9]{0,${String(3 * gap)}}`;
      gap = 0;
      pattern += char;
      letters += 1;
    } else if ((char.codePointAt(0) ?? 0) > 127) {
      gap += 1;
    }
  }
  return new RegExp(pattern, "u").test(back);
}

function ctlFor(root: TaskRow, ms: number): Ctl {
  return {
    market: root.market,
    signal: AbortSignal.timeout(ms),
    correlationHash: root.subjectHash,
    trace: { traceId: root.traceId },
  };
}

/** What every worker of the job kept as evidence, in the order each wrote it. */
async function evidenceOfWorkers(
  workers: readonly TaskRow[]
): Promise<EvidenceItem[]> {
  return (
    await Promise.all(workers.map((worker) => evidenceOfTask(db, worker.id)))
  ).flat();
}

/** A code job's proof page, kept for its task. Undefined when it could not be, and the words go alone. */
async function codeJobPage(
  root: TaskRow,
  workers: readonly TaskRow[],
  evidence: readonly EvidenceItem[],
  holdsOther: (made: string) => boolean
) {
  const { plane } = await productionComposition.source.effective();
  const worker = workers.find((row) => row.kind === codeKind) ?? root;
  const kept = await keepProofPage({
    root,
    plane,
    stack: productionComposition.stackFor(root.market),
    ctl: ctlFor(root, 30_000),
    evidence,
    trustLine: await trustLineFor({ market: root.market, taskId: worker.id }),
    holdsOther,
  });
  if (kept !== "held") return kept;
  noteOtherTurn(root, "body", "proof");
  return heldFile;
}

/**
 * A job's made thing the other-turn guard held back (SXS2-P1-6): it would carry words of another
 * message of theirs, so it is not sent, and the message says so in fixed words.
 */
export type HeldResultFile =
  | { readonly held: "other_turn" }
  /**
   * Nothing was made, and their own words asked for the result as a file of this form (CMD7): one
   * true line says it was not made, never silence.
   */
  | { readonly held: "not_made"; readonly form: AskedFileForm };

const heldFile: HeldResultFile = { held: "other_turn" };

/**
 * What `prepareResultFile` kept: the page or the file, and where their own words name a file's
 * form and a page was made, the file they asked for beside it (CMD4), kept for the job to follow
 * the words, or the form that was not made, which the words say in one line, or that was made and
 * held, which the held line says (CMD9).
 */
export interface PreparedResult extends KeptFile {
  readonly beside?: KeptFile | undefined;
  readonly besideMissing?: AskedFileForm | undefined;
  readonly besideHeld?: true | undefined;
  /**
   * The files of the job's own documents held back that the file of ours made here stands in for
   * (CMD12): of the form it is, and every statement of theirs that stood reads back in ours. Their
   * held line is then not said; it is said of any other.
   */
  readonly standsFor?: readonly string[] | undefined;
}

/**
 * A document the job's own worker made that does not go (RSA42, RSA43, RSA101): its files, and the
 * words of each of its statements that stood, where a check read it; `undefined` where none could.
 */
export interface HeldMadeDocument {
  readonly files: readonly string[];
  readonly stood: readonly string[] | undefined;
}

/**
 * The form of file their own words ask the job's result in (CMD7), read on the decision layer only
 * where the words name one (`fileFormNamed`): its clear choice decides, a clear "none" included.
 * Where it is unsure or did not come, the form their words name by its own name, a PDF or a Word
 * file, as before (CMD4), since leaving out a file they asked for is the worse miss and a file made
 * unasked is only one more; a spreadsheet or a deck only on a clear reading.
 */
async function askedFormOf(
  root: TaskRow,
  asked: string
): Promise<AskedFileForm | undefined> {
  if (!fileFormNamed(asked)) return undefined;
  const named = fileFormAsked(asked);
  const guess = named === "docx" ? "word" : named;
  try {
    const prompts = await turnPrompts({ taskId: root.id, market: root.market });
    const form = await askedFileForm(
      productionComposition.stackFor(root.market).llm,
      ctlFor(root, 4000),
      prompts,
      {
        message: asked,
        channel: channelIdSchema.safeParse(root.channel).data,
      }
    );
    if (form === undefined) return guess;
    return form === "none" ? undefined : form;
  } catch (cause) {
    logFailure("result file form", cause);
    return guess;
  }
}

/** Counted by where it was found and on what, never by whose words. */
function noteOtherTurn(
  root: TaskRow,
  where: "asked" | "body",
  kind: "findings" | "page" | "document" | "proof"
) {
  traceMetric("made.other_turn", 1, { market: root.market, where, kind });
}

/**
 * What a job's made things say it was asked, and the guard they are read against (SXS2-P1-4,
 * SXS2-P1-6): the asked line from the job's own record of its messages, by id, never a window of
 * words, left empty where it would carry another message of theirs; and a reader for the words of
 * every other message of theirs in this conversation. What the job was told before its own
 * messages (its context) is the job's too, and so are the words of the pages it read (SXS2-P1-14),
 * so neither is looked for. A job with no record (one started before it, or by a road other than
 * `start_task`) has its label for its asked line, and no message can be told to be another's than
 * its own, so nothing is held back as one, as before.
 */
async function ownWordsOf(root: TaskRow, evidence: readonly EvidenceItem[]) {
  if (root.ownMessageIds.length === 0) {
    // A job started by a tap (a plan's Start) has no message of its own: the ask it came from is
    // its context, read for the form of file it asks the result in (CMD7), never shown as asked.
    // Unread, the label stands in, as it did before.
    const told = await inboundOfIds(db, {
      conversationId: root.conversationId,
      ids: root.contextMessageIds,
    }).catch((cause: unknown) => {
      logFailure("result file asked", cause);
      return [];
    });
    const toldWords = told.map(({ body }) => body).join("\n");
    return {
      asked: root.label,
      askedHeld: false,
      holdsOther: (_made: string) => false,
      formWords: toldWords === "" ? root.label : toldWords,
    };
  }
  const theJobs = [...root.ownMessageIds, ...root.contextMessageIds];
  const [own, told, others] = await Promise.all([
    inboundOfIds(db, {
      conversationId: root.conversationId,
      ids: root.ownMessageIds,
    }),
    inboundOfIds(db, {
      conversationId: root.conversationId,
      ids: root.contextMessageIds,
    }),
    otherInboundBodies(db, {
      conversationId: root.conversationId,
      except: theJobs,
    }),
  ]);
  const bodies = own.map(({ body }) => body);
  const holdsOther = otherTurnReader(
    others,
    [...bodies, ...told.map(({ body }) => body)],
    evidence.flatMap(({ kind, text }) => (kind === "page" ? [text] : []))
  );
  const asked = askedForFile(bodies, root.label);
  // The form of file is read from their own words whole, the job's request (CMD7), never from the
  // asked line, which is the label wherever they wrote two messages ("compare Asana and ClickUp",
  // then "as a pdf pls") and is cut at its length: read only, never shown.
  const formWords = root.request.trim() === "" ? asked : root.request;
  // Their words would carry another message of theirs: the line is left out, never another's.
  return holdsOther(asked)
    ? { asked: "", askedHeld: true, holdsOther, formWords }
    : { asked, askedHeld: false, holdsOther, formWords };
}

/**
 * Made and kept, ready to go after the message. Undefined when what stood is short enough for the
 * message alone, or when nothing could be made: the message is the result either way.
 */
/** What the message itself holds under the founders' shape (FRS1): past it, the page holds it. */
const capWords = bubbleCap.bubbles * bubbleCap.bubbleWords;

export async function prepareResultFile(
  root: TaskRow,
  everyWorker: readonly TaskRow[],
  /**
   * The shape its answer takes: a full one is the message, with no file unless asked (OWN5), as
   * their page ask or the job's own assignment, read before its end cleared it, names one.
   */
  answer: {
    readonly mode: AnswerMode;
    readonly assignment: string;
    /**
     * Our reading of the answer's form and depth, as the job's row held it (OWN7): what decides,
     * with what code settled, whether the ask is owed a document (decision OWN44).
     */
    readonly brief?:
      | {
          readonly answer?: string | undefined;
          readonly depth?: string;
          readonly askedDepth?: string | undefined;
        }
      | undefined;
  } = {
    mode: "short",
    assignment: "",
  },
  /**
   * The job's own documents that do not go, as fan-in's check of them left them (CMD12), or
   * "every" where that check could not be read and so holds them all (RSA43).
   */
  madeHeld: readonly HeldMadeDocument[] | "every" = []
): Promise<PreparedResult | HeldResultFile | undefined> {
  // A plan's page and file are made from its parts of research alone: what a connector part read
  // of their own mail is said in the chat and never kept in a file (SXS3-14, per part; OWN6).
  const workers = everyWorker.filter(({ kind }) => kind !== connectorKind);
  if (workers.length === 0) return undefined;
  // A product search's detail is its card of picks and the stores' photos, so
  // a report file would be a fourth thing to open (decision SC4), and a flight search's is its card
  // of fares (CC5): the live flight run's "The detail and sources are in the file." went after it.
  if (cardKinds.has(root.kind)) return undefined;
  // What their own mail, events and contacts hold is answered in the chat (SXS3-14): the acceptance
  // run's inbox job (16) put four lines' worth into a Google Doc it made in their Drive unasked,
  // a copy of what it read of their mail. A file they want of their mail is the coordinator's own
  // `make_document`, from what its search read (FJ1, MZ4), never a connector job's.
  if (root.kind === connectorKind) return undefined;
  const judged = workers.flatMap((worker) => worker.judged ?? []);
  const kept = judged.flatMap((result) => result.kept);
  // What nothing read could confirm is on the page as it is in the chat, marked there (ANA1).
  const said = [...kept, ...judged.flatMap((result) => result.hedged)];
  const answered = said.length;
  // A code job's detail is its "How I got this" page (HX20's page, W5): what went in, what ran,
  // the figures worked out again, what came out, and where it ran with what it cost (W7), all from
  // the job's own record. It goes ahead of the words as its card, with its link on the buttons.
  if (root.kind === codeKind) {
    if (answered === 0) return undefined;
    // A guard that cannot read their other messages lets nothing through: the words go alone.
    const read = await evidenceOfWorkers(workers)
      .then(async (evidence) => ({
        evidence,
        own: await ownWordsOf(root, evidence),
      }))
      .catch((cause: unknown) => {
        logFailure("result file asked", cause);
        return undefined;
      });
    return read === undefined
      ? undefined
      : codeJobPage(root, workers, read.evidence, read.own.holdsOther);
  }
  // Long enough for a file beside its message, or a page they asked for, however short (PR9). An
  // ask that needs detail, a strategy, a plan or several questions at once, is owed its document
  // however few findings stood (decision OWN44, the cofounder's test of 2026-11-30: a strategy for
  // his own product stood on six sources and went with nothing made), read off the brief and what
  // code settled, never off their words; a deep dive or a comparison keeps its page and gets the
  // same document where none could be made.
  const askedForAPage = asksForAPage(root.request);
  const leads = judged.map((result) => result.lead);
  const owed = madeThingOwed({
    rootKind: root.kind,
    workerKinds: everyWorker.map(({ kind }) => kind),
    leads,
    answer: answer.brief?.answer,
    depth: answer.brief?.depth,
    askedDepth: answer.brief?.askedDepth,
  });
  const jobLead = leadOfJob(leads);
  const documentOwed = owed === "document" && jobLead !== undefined;
  // A pick asked between options they named is owed its page however short (STY17).
  const choiceOwed = owed === "choice";
  // The lines the message leads with whole (a ranking, the pick, each option's price line or the
  // line that it has none, STY3) are never composed shorter: where they alone run past the founders'
  // shape, it cuts them, and the page holds them (STY11, STY13). The gate's dated stay put both its
  // price lines behind "Want the rest?" with no page, as two short findings made none. A full answer
  // is the message, never cut.
  const leadCut = async () => {
    if (jobLead === undefined || answer.mode === "full") return false;
    const { plane } = await productionComposition.source.effective();
    return leadOutrunsMessage(
      jobLeadForMessage(leads, leadWordsOf(plane), []).lines,
      bubbleCap
    );
  };
  const longPast = async () =>
    wantsAResultFile(said, workers.length, capWords) ||
    (await leadCut().catch((cause: unknown) => {
      logFailure("result file lead", cause);
      return false;
    }));
  // Owed nothing beside the words: only a file their own words ask the result in is still made, of
  // what the job holds, or one line says it was not (CMD7). A short comparison asked "as a PDF" with
  // no page word and no table returned here, and the PDF, the page and any line went missing.
  const wordsAlone =
    !documentOwed &&
    !choiceOwed &&
    (answered === 0 || !(askedForAPage || (await longPast())));
  if (wordsAlone && !fileFormNamed(`${root.request}\n${root.label}`)) {
    return undefined;
  }
  try {
    const evidence = await evidenceOfWorkers(workers);
    const { plane } = await productionComposition.source.effective();
    const stack = productionComposition.stackFor(root.market);
    // "What was asked" is the job's own message, from its record, never the judge's wider window:
    // anyone they forward the file to reads it (acceptance run 06, 16, 42 and 43). A guard that cannot
    // read their other messages lets nothing through, and the words go alone.
    const own = await ownWordsOf(root, evidence).catch((cause: unknown) => {
      logFailure("result file asked", cause);
      return undefined;
    });
    if (own === undefined) return undefined;
    const { asked, askedHeld, holdsOther, formWords } = own;
    // The form their own message asks the result in, read once (CMD7).
    const formAsked = await askedFormOf(root, formWords);
    const notMade =
      formAsked === undefined
        ? undefined
        : ({ held: "not_made", form: formAsked } as const);
    // Nothing found: nothing to make a file of, and the words say what could not be found.
    if (wordsAlone && answered === 0) return notMade;
    if (askedHeld) noteOtherTurn(root, "asked", "findings");
    // What the page and the file are both made of never carries another message of theirs: the
    // findings, what could not be checked, the lead and the title (SXS2-P1-6). Each made thing is
    // read again below, as it was made, before it is kept.
    const madeOf = [
      root.label,
      ...said.map(({ text }) => text),
      ...judged.flatMap((result) => result.couldNotCheck),
      ...jobLeadLines(
        judged.map((result) => result.lead),
        leadWordsOf(plane)
      ),
      // A suggestion's fuller answer, which only the document says (OWN46).
      ...(jobLead?.parts ?? []).flatMap(({ detail }) =>
        detail === undefined ? [] : [detail]
      ),
    ].join("\n");
    if (holdsOther(madeOf)) {
      noteOtherTurn(root, "body", "findings");
      return heldFile;
    }
    // A page with what was compared, its photos and its sources (HP10). It
    // goes as its card and pictures whether or not a phone could open its link (PR9), so the PDF
    // below is only for a page that could not be made or would not hold every finding. An ask
    // owed a document gets its document, and a page only where they asked for one (OWN44).
    const page =
      (documentOwed && !askedForAPage) || wordsAlone
        ? undefined
        : await keepResearchPage({
            root,
            plane,
            stack,
            ctl: ctlFor(root, 30_000),
            kept,
            hedged: judged.flatMap((result) => result.hedged),
            couldNotCheck: judged.flatMap((result) => result.couldNotCheck),
            evidence,
            unchecked: judged.some((result) => result.marked),
            asked,
            lead: leadOfJob(judged.map((result) => result.lead)),
            planned: workers.some(
              (worker) => worker.judged?.grid?.part !== undefined
            ),
            holdsOther,
          });
    // Its findings carry another message of theirs, and so would the PDF: nothing goes (SXS2-P1-6).
    if (page === "held") {
      noteOtherTurn(root, "body", "page");
      return heldFile;
    }
    // What is owed beside the message: the whole answer in its document (OWN44, OWN49), however
    // short, and for a deep dive or a comparison the same document.
    const wholeOwed =
      documentOwed || choiceOwed || (owed === "page" && jobLead !== undefined);
    // The form of file their own words, the job's own message, ask the answer in (CMD4): "make me a
    // one-page PDF comparing ..." gets that PDF in the chat, beside the page, never the page alone.
    // The live comparison of 2026-12-10 sent only its page, titled "... PDF", as a page made here
    // ended the making before any file.
    const madeFile = async (form: "pdf" | "docx" | undefined) => {
      const common = {
        title: root.label,
        request: asked,
        kept,
        hedged: judged.flatMap((result) => result.hedged),
        couldNotCheck: judged.flatMap((result) => result.couldNotCheck),
        evidence,
        checkedAt: Date.now(),
        unchecked: judged.some((result) => result.marked),
        // In the page's own copy keys, so the page, the PDF and the document say it alike (JN5).
        unconfirmed: {
          doubted: plane.copy.hostedPages.researchDoubted,
          gap: plane.copy.hostedPages.researchGap,
        },
      };
      // The whole answer, the recommendation first and each question under its own heading, or the
      // findings' report as before; the words a made copy must read back as holding (OWN50).
      const { spec, sources, mustHold } = wholeOwed
        ? answerDocument({
            ...common,
            lead: jobLead,
            words: leadWordsOf(plane),
          })
        : {
            ...researchReport({
              ...common,
              lead: jobLeadLines(
                judged.map((result) => result.lead),
                leadWordsOf(plane)
              ),
            }),
            mustHold: [],
          };
      // A report goes as a Google Doc where their files go to Drive (field round 2, DFO8): the same
      // blocks as Word, which Drive converts, and the PDF everywhere else. The form their own words
      // named is the form made, wherever it goes (CMD4).
      const destination = await destinationOf(
        root.userId,
        stack,
        ctlFor(root, 5000)
      ).catch(() => undefined);
      const asDoc =
        destination?.to === "store" && destination.provider === "google";
      const format = form ?? (asDoc ? "docx" : "pdf");
      const made = await stack.document.render(
        {
          spec: { ...spec, format },
          // In their team's kit where they said yes to one (B9's TMK7).
          brand: await brandLookFor({
            userId: root.userId,
            market: root.market,
          }),
          author: plane.product.name,
          createdAt: Date.now(),
          label: fileLabel(plane, root.market),
          // The Google Doc it becomes shows no page footer, so its label is its last paragraph
          // (VS3's placement, SXS2-P1-8).
          labelAtEnd: asDoc && format === "docx" ? true : undefined,
        },
        ctlFor(root, 15_000)
      );
      const back = await stack.document.readBack(
        { format: made.format, bytes: made.bytes },
        ctlFor(root, 15_000)
      );
      // What it reads back as never carries another message of theirs (SXS2-P1-6).
      if (holdsOther(back.text)) {
        noteOtherTurn(root, "body", "document");
        return heldFile;
      }
      // The reading has to hold every finding, as the file shows it (a link is its label), or the
      // file is not what the message says it is.
      const words = plain(back.text);
      const holdsAll = [...kept.map(({ text }) => text), ...mustHold].every(
        (text) => readsBackHolding(words, text)
      );
      if (!holdsAll) return undefined;
      // The job's own held documents of this form it stands in for: each whose every statement
      // that stood reads back in it, as a finding must (CMD12). One no check read stands for none.
      const standsFor =
        madeHeld === "every"
          ? []
          : madeHeld.flatMap(({ files, stood }) =>
              stood?.every((text) => readsBackHolding(words, text)) === true
                ? files
                : []
            );
      const keptOurs = await keepMadeFile({
        stack,
        ctl: ctlFor(root, 15_000),
        conversationId: root.conversationId,
        userId: root.userId,
        market: root.market,
        taskId: root.id,
        kind: "document",
        file: made,
        title: root.label,
        page: { checkedAt: Date.now(), sources },
      });
      return keptOurs === undefined ? undefined : { ...keptOurs, standsFor };
    };
    // The form made of what they asked, a PDF or a Word file: a spreadsheet or a deck is never made
    // of a job's findings here (CMD7).
    const makeable =
      formAsked === "pdf" ? "pdf" : formAsked === "word" ? "docx" : undefined;
    // The job's own documents that do not go, by file (CMD12).
    const heldIds = new Set(
      madeHeld === "every" ? [] : madeHeld.flatMap(({ files }) => files)
    );
    // The job's own documents of that form, by file: each that goes, and each held. One that goes
    // answers it already: it follows the words, and no second copy of ours is made (RSA42, RSA101).
    // One held never goes, so ours is made of what the job holds, and stands in for it where every
    // statement of it that stood reads back in ours (CMD12): the cold check's live run of
    // 2026-12-10 ("make me a PDF comparing Monday.com and Trello ...") sent the held line and no
    // PDF. Unread, none of ours is made, as before.
    const ownOfForm = async (form: "pdf" | "docx") =>
      await madeNamesOfTask(db, root.id).then(
        (names) => {
          const ofForm = names.filter(
            ({ kind, name }) =>
              kind === "document" && name.toLowerCase().endsWith(`.${form}`)
          );
          const held = ofForm.filter(
            ({ id }) => madeHeld === "every" || heldIds.has(id)
          );
          return {
            goes: held.length < ofForm.length,
            held: new Set(held.map(({ id }) => id)),
          };
        },
        (cause: unknown) => {
          logFailure("result file asked", cause);
          return { goes: true, held: new Set<string>() };
        }
      );
    /**
     * Ours of that form, or none where it could not be made (each said in one true line), with the
     * held files of the job's own of that form it stands in for.
     */
    const askedFile = async (
      form: "pdf" | "docx",
      held: ReadonlySet<string>
    ) => {
      const made = await madeFile(form).catch((cause: unknown) => {
        logFailure("result file asked", cause);
        return undefined;
      });
      if (made === undefined) {
        logFailure(
          "result file asked",
          new Error("The file they asked for could not be made.")
        );
        return undefined;
      }
      if ("held" in made) return made;
      const standsFor = made.standsFor.filter((id) => held.has(id));
      return {
        ...made,
        standsFor: standsFor.length === 0 ? undefined : standsFor,
      };
    };
    if (page) {
      if (formAsked === undefined) return page;
      // The page goes, and one true line that the spreadsheet or the deck was not made (CMD7).
      if (makeable === undefined) return { ...page, besideMissing: formAsked };
      const theirs = await ownOfForm(makeable);
      if (theirs.goes) return page;
      // The file they asked for, kept for the job to follow its words, the page beside it (CMD4).
      // One that could not be made is said in one true line, one made and held in the held line
      // (CMD9), and the page still goes.
      const beside = await askedFile(makeable, theirs.held);
      // Where theirs of that form was held, its held line already says no such file goes: no
      // second line says ours could not be made.
      if (beside === undefined) {
        return theirs.held.size > 0
          ? page
          : { ...page, besideMissing: formAsked };
      }
      return "held" in beside
        ? { ...page, besideHeld: true }
        : { ...page, beside, standsFor: beside.standsFor };
    }
    // Ours of the form they asked, where the job's own of it does not go, or the one true line that
    // it was not made, unless the held line of theirs says it already.
    const askedAlone = async (form: "pdf" | "docx") => {
      const theirs = await ownOfForm(form);
      if (theirs.goes) return undefined;
      return (
        (await askedFile(form, theirs.held)) ??
        (theirs.held.size > 0 ? undefined : notMade)
      );
    };
    // Only the file their words ask the result in brought it here (CMD7): that file, made of what
    // the job holds, or the one true line that it was not.
    if (wordsAlone) {
      return makeable === undefined ? notMade : await askedAlone(makeable);
    }
    // A short result kept for the page they asked for goes as words alone when none could be made,
    // with the file their own words ask it in, or the one true line that it was not (CMD7).
    if (!wholeOwed && !(await longPast())) {
      return makeable === undefined ? notMade : await askedAlone(makeable);
    }
    // A full answer is the message: with no page, a file goes only where they asked for a page or
    // the job names a file's form, or the ask is owed its document; otherwise the words go alone
    // (OWN5, amending OF1 for these; OWN44).
    if (
      !wholeOwed &&
      answer.mode === "full" &&
      !askedForAPage &&
      !asksForAFile(root.request) &&
      !asksForAFile(answer.assignment)
    ) {
      return undefined;
    }
    // Owed its document: a PDF or Word file their own words ask for that could not be made is said
    // in one true line, never silence (CMD7).
    if (makeable !== undefined) {
      const theirs = await ownOfForm(makeable);
      return (await askedFile(makeable, theirs.held)) ?? notMade;
    }
    const made = await madeFile(makeable);
    if (made === undefined || "held" in made) return made;
    const { standsFor: _none, ...file } = made;
    return file;
  } catch (cause) {
    logFailure("result file", cause);
    return undefined;
  }
}

/** Everything this job made that has not gone yet, after its message. */
/**
 * Where a picture goes among a result's: by the name `deliverPicture` and the browser give it.
 * The card of options, then the stores' link cards and photos (SC4), then the proof (CD3).
 */
function pictureOrder(name: string) {
  if (name.startsWith("options.")) return 0;
  if (name.startsWith("card.") || name.startsWith("photo.")) return 1;
  if (isProof(name)) return 2;
  return 3;
}

/** A kept picture's links, kept beside it as the page it shows (CD5). */
function linksOf(file: MadeFileRow): readonly FileLink[] | undefined {
  if (file.kind !== "image" || !file.page) return undefined;
  const links = file.page.sources.flatMap((source) =>
    source.title === undefined ? [] : [{ label: source.title, url: source.url }]
  );
  return links.length === 0 ? undefined : links;
}

/**
 * A kept picture's words on the phone: none under our link card, which says it all, and never an
 * address that goes beside it as a button or a bare link.
 */
function captionOf(file: MadeFileRow, links: readonly FileLink[] | undefined) {
  if (file.kind !== "image" || file.name.startsWith("card.")) return undefined;
  const addresses = new Set((links ?? []).map((link) => link.url));
  return file.title
    .split("\n")
    .filter((line) => !addresses.has(line.trim()))
    .join("\n");
}

/**
 * A job's pictures of where its browser got to, two or more, as one album under one caption
 * (CD3). False when they could not go that way, so each goes on its own as before.
 */
async function sendProofs(
  root: TaskRow,
  stack: ReturnType<typeof productionComposition.stackFor>,
  conversation: ConversationRef,
  proofs: readonly MadeFileRow[]
) {
  try {
    const loaded = (
      await Promise.all(
        proofs.map(async (file) => {
          const bytes = await stack.blob.get(
            file.blobKey,
            ctlFor(root, 20_000)
          );
          return bytes
            ? [
                {
                  id: file.id,
                  name: file.name,
                  mediaType: file.mediaType,
                  bytes,
                  title: file.title,
                },
              ]
            : [];
        })
      )
    ).flat();
    if (loaded.length < 2) return false;
    const outcome = await sendProofAlbum({
      stack,
      ctl: ctlFor(root, 90_000),
      conversation,
      proofs: loaded,
      idempotencyKey: `result:${root.id}:proof-album`,
      // Kept files of the job: each album message is a copy of each that went in it (FGT14).
      of: {
        madeFileIds: loaded.map(({ id }) => id),
        conversationId: root.conversationId,
      },
    });
    if (outcome === "unsupported") return false;
    if (outcome.mode !== "native" && outcome.mode !== "degraded") return false;
    await Promise.all(
      proofs.map((file) => markMadeFileSent(db, file.id, new Date()))
    );
    return true;
  } catch (cause) {
    // Each still goes on its own, as before.
    logFailure("proof album", cause);
    return false;
  }
}

/**
 * A result's page, as its card and pictures, with its link on the card's buttons where a phone can
 * open it (PR4, PR9). Whether it went.
 */
async function sendResultPage(input: {
  readonly root: TaskRow;
  readonly stack: ReturnType<typeof productionComposition.stackFor>;
  readonly conversation: ConversationRef;
  readonly row: MadeFileRow;
  /** The page as kept, with the link it was given, when it is this one. */
  readonly kept?: KeptFile | undefined;
  /** False: its one card, no pictures of its content (W24). */
  readonly contentPictures?: boolean | undefined;
}) {
  const { root, stack, row } = input;
  const bytes = await stack.blob.get(row.blobKey, ctlFor(root, 20_000));
  if (!bytes) return false;
  const parsed = storedPageSchema.safeParse(
    JSON.parse(new TextDecoder().decode(bytes))
  );
  if (!parsed.success) return false;
  // The link minted when it was kept, else a fresh one for as long as the page lasts.
  const url =
    input.kept?.row.id === row.id && input.kept.url !== ""
      ? input.kept.url
      : madeFileLink(await renewMadeFileLink(db, row.id, row.expiresAt));
  const { plane } = await productionComposition.source.effective();
  const sent = await sendPage({
    stack,
    ctl: ctlFor(root, 90_000),
    plane,
    page: parsed.data,
    row,
    conversationId: root.conversationId,
    conversation: input.conversation,
    market: root.market,
    subjectHash: root.subjectHash,
    key: `result:${root.id}:page:${row.id}`,
    links:
      url === undefined || url === ""
        ? undefined
        : { open: url, share: `${url}#share` },
    contentPictures: input.contentPictures,
  });
  return sent.sent;
}

/** One of a job's made files, in its own key, so it goes once however it is sent. */
async function sendResultFile(input: {
  readonly root: TaskRow;
  readonly stack: ReturnType<typeof productionComposition.stackFor>;
  readonly conversation: ConversationRef;
  readonly file: MadeFileRow;
  readonly caption: string | undefined;
  /** The hand-back's words, at the head of its caption (OF1). */
  readonly lead?: string | undefined;
  /** What ends the caption after its own words, never cut: the notice and a kept link (CBK16). */
  readonly closing?: string | undefined;
  /** Its links in place of its own: the job's "How I got this" page, where it rides on it (MG5). */
  readonly links?: readonly FileLink[] | undefined;
  /** The words' own buttons under it, where it carries them (CBK3). */
  readonly buttons?: ButtonRows | undefined;
  /** The message its words answer, where it carries them (LNM4). */
  readonly replyTo?: MessageRef | undefined;
}): Promise<Outcome> {
  const { root, stack, file } = input;
  const bytes = await stack.blob.get(file.blobKey, ctlFor(root, 20_000));
  if (!bytes) return { mode: "skipped", reason: "empty" };
  // For a channel that cannot carry it, a link of its own for a day.
  const token = await renewMadeFileLink(
    db,
    file.id,
    new Date(Date.now() + 86_400_000)
  );
  return sendMadeFile({
    stack,
    ctl: ctlFor(root, 60_000),
    conversation: input.conversation,
    file: { name: file.name, mediaType: file.mediaType, bytes },
    // A link only where a phone can open it (LK1).
    kept: { row: file, url: madeFileLink(token) ?? "" },
    caption: input.caption,
    links: input.links ?? linksOf(file),
    buttons: input.buttons,
    idempotencyKey: `result:${root.id}:file:${file.id}`,
    // A report or a file a worker made goes to their own store first (DFO1, DFO8).
    toStore: file.kind === "document",
    lead: input.lead,
    closing: input.closing,
    delivery: { replyTo: input.replyTo },
  });
}

/**
 * The pick named by the job's answer, the pages the facts under it were read at and the other
 * options its reports name (PCM1, `pickTieOfJob`), read off the job's workers and their evidence.
 */
async function pickTieOf(root: TaskRow) {
  const workers = await workersOfTask(db, root.id);
  return pickTieOfJob({
    lead: leadOfJob(workers.map((worker) => worker.judged?.lead)),
    workers: await Promise.all(
      workers.map(async (worker) => ({
        report: worker.report,
        evidence: await evidenceOfTask(db, worker.id),
        kept: worker.judged?.kept,
      }))
    ),
  });
}

/** The holds already counted on this process, by job and photo: a delivery reads them 5 to 7 times. */
const countedHolds = new Set<string>();
const mostCountedHolds = 2000;

/**
 * Counts photos held from a job's answer once each (PCM15), however many times one delivery reads
 * what is still to go: `off_pick` for an option's photo the pick is not, `pick_unread` where the
 * pick could not be read at all, so nothing was picked against it.
 */
function countHolds(
  rootId: string,
  ids: readonly string[],
  outcome: "off_pick" | "pick_unread"
) {
  const fresh = ids.filter((id) => !countedHolds.has(`${rootId}:${id}`));
  for (const id of fresh) countedHolds.add(`${rootId}:${id}`);
  for (const old of countedHolds) {
    if (countedHolds.size <= mostCountedHolds) break;
    countedHolds.delete(old);
  }
  if (fresh.length > 0) {
    traceMetric("cards.sent", fresh.length, { kind: "photo", outcome });
  }
}

/**
 * Where the answer names a pick, the only own photo that goes is the pick's, tied to it by our code
 * (decision PCM1): every other option's is held, kept in its file and never sent, and where none
 * ties, none goes. A hotel ask once sent the other hotel's card under "My pick: Goa
 * Tidewell". A pick that cannot be read holds every own photo: no card rather than the wrong one.
 * Anything that is not an own photo (a card of options, a proof, a page, a document) is untouched.
 */
async function onlyThePicksPhoto(
  root: TaskRow,
  made: readonly MadeFileRow[]
): Promise<MadeFileRow[]> {
  const photos = made.filter(isOwnPhoto);
  if (photos.length === 0) return [...made];
  const tie = await pickTieOf(root).then(
    (found) => ({ read: true as const, found }),
    (cause: unknown) => {
      logFailure("pick card", cause);
      return { read: false as const, found: undefined };
    }
  );
  if (tie.read && tie.found === undefined) return [...made];
  const picked = new Set(
    tie.found === undefined || tie.found === "none"
      ? []
      : pickedPhotosOf({
          ...tie.found,
          photos: photos.map((file) => ({
            id: file.id,
            page: pageOfPhoto(file),
            words: file.title,
          })),
        })
  );
  countHolds(
    root.id,
    photos.flatMap((file) => (picked.has(file.id) ? [] : [file.id])),
    tie.read ? "off_pick" : "pick_unread"
  );
  return made.filter((file) => !isOwnPhoto(file) || picked.has(file.id));
}

/**
 * What a job made and has not handed over (MY11). A code job that writes a file again under the
 * same name made a new version of it (a check, then the checked copy): only the later goes, and the
 * earlier stays a version in their workspace, never a second file after the first (F4 on the live
 * proof of 2026-11-23: the same spreadsheet sent twice). Any other job's files all go, since two of
 * a browser's downloads may share a name and still be two files.
 */
export async function stillToGo(
  root: TaskRow,
  /**
   * A site's refusal picture is held out of every result but one that found nothing (decision
   * SXS2-P3b-3, amending RR1): `only` asks for those pictures alone, and nothing else ever has one.
   */
  refusals?: "only"
) {
  const unsent = await unsentFilesOfTasks(db, [root.id]);
  const made = await onlyThePicksPhoto(
    root,
    unsent.filter((file) => isRefusalPicture(file) === (refusals === "only"))
  );
  if (root.kind !== codeKind || made.length === 0) return made;
  // Sent ones count too: once the later has gone, the earlier is still not the file.
  const all = await madeNamesOfTask(db, root.id);
  return made.filter((file) => {
    const at = all.findIndex(({ id }) => id === file.id);
    return !all
      .slice(at + 1)
      .some((later) => later.kind === file.kind && later.name === file.name);
  });
}

/**
 * A code job's one made file and its "How I got this" page, where one reply holds (MG5): the page
 * is not a card of its own after the words but a button on that file, so the job's words and its
 * one file are one message (F4 on the live proof: the words, the page's card, then the file). The
 * file is the only unsent thing the job made besides its page, and is a document or a plain picture
 * (a chart it drew, with no links, card or proof of its own; a shopping or research job's pictures
 * still lead, SC4). Undefined otherwise: everything goes as before.
 */
async function oneFileOfCodeJob(root: TaskRow) {
  if (!oneReplyIn(root.market)) return undefined;
  const made = await stillToGo(root);
  const page =
    root.kind === codeKind
      ? made.find((file) => file.kind === "page")
      : undefined;
  const rest = made.filter((file) => file !== page);
  const [file] = rest;
  if (file === undefined || rest.length !== 1) return undefined;
  const plainPicture =
    root.kind === codeKind &&
    file.kind === "image" &&
    pictureOrder(file.name) === 3 &&
    linksOf(file) === undefined;
  if (file.kind !== "document" && !plainPicture) return undefined;
  return { file, page, plainPicture };
}

/** The page's link as a button on the file it rides on, its own title on it, minted as it is kept. */
async function pageButton(
  page: MadeFileRow | undefined,
  kept: KeptFile | undefined
): Promise<readonly FileLink[] | undefined> {
  if (page === undefined) return undefined;
  const url =
    kept?.row.id === page.id && kept.url !== ""
      ? kept.url
      : madeFileLink(await renewMadeFileLink(db, page.id, page.expiresAt));
  return url === undefined || url === ""
    ? undefined
    : [{ label: page.title, url, ownLink: true }];
}

/**
 * Whether a code job's "How I got this" page goes as a button on its one file (MG5), so the page's
 * card is not sent after the words.
 */
export async function pageRidesOnFile(root: TaskRow) {
  const one = await oneFileOfCodeJob(root).catch(() => undefined);
  return one?.page !== undefined;
}

/**
 * A code job's "How I got this" page as a link on its words, where one reply holds and the page is
 * the only thing the job made that is still to go (MW3): the words and the page's link are one
 * message, never the words and then the page's card (F2 and F3 on the live proof). Undefined
 * otherwise, and the page goes as its card as before. Every job kind's page goes after its words
 * (the round-2 diagnosis's x3 fold-in, SXSF-7), so any kind's rides on them here, as research's.
 */
export async function pageOnWords(root: TaskRow, kept?: KeptFile) {
  if (!oneReplyIn(root.market)) return undefined;
  const made = await stillToGo(root).catch(() => []);
  const page = made.find((file) => file.kind === "page");
  if (page === undefined) return undefined;
  // A job's page rides on its words beside the card or photo they ride on (CBK3): the founders'
  // Goa weekend of 2026-11-23 sent its words, then its page as a second message. A document still
  // to go follows the words as itself (CMD4: the PDF they asked for beside the page), so the page's
  // link rides on them all the same: before, a full answer's page went nowhere beside a document,
  // since a full answer's page goes only as its link. Anything else keeps the page's card.
  const rest = made.filter((file) => file !== page);
  const alone =
    root.kind === codeKind
      ? rest.length === 0
      : rest.every(
          (file) =>
            isOptionsCard(file) || isOwnPhoto(file) || file.kind === "document"
        );
  if (!alone) return undefined;
  const [link] =
    (await pageButton(page, kept).catch((cause: unknown) => {
      logFailure("page link on words", cause);
      return undefined;
    })) ?? [];
  return {
    /** Where no phone could open it, or its link could not be had, none. */
    link: link === undefined ? undefined : { label: link.label, url: link.url },
    /**
     * With no link, the page itself as its file, carrying the words as its caption: one message
     * (V333-5, PR9 under one reply). Before, the words went alone and the page never went, since
     * its card was told not to follow them. Undefined where its file could not be read: the page
     * then follows the words as its card, as before CBK5, and is never dropped.
     */
    carrier:
      link === undefined
        ? await pageFileCarrier(root, page).catch((cause: unknown) => {
            logFailure("page as its file", cause);
            return undefined;
          })
        : undefined,
    /** Its link went on the words, so it is sent: its card never follows them. */
    went: async () => {
      if (link !== undefined) await markMadeFileSent(db, page.id, new Date());
    },
  };
}

/**
 * A job's documents that go to their own store, filed there before its words go, so each one's
 * link rides on the words as a button beside the page's and no message of its own follows them,
 * where one reply holds (RLN2). A code job's file carries its page instead (MG5), and documents
 * that go to their phone follow the words as themselves, as before. `skip` is what never goes: a
 * held one, or one a remake stands in place of (RSA42, RSA97). Undefined where none is filed.
 */
export async function filedOnWords(
  root: TaskRow,
  options: { readonly key: string; readonly skip: readonly string[] }
) {
  if (!oneReplyIn(root.market) || root.kind === codeKind) return undefined;
  const documents = (await stillToGo(root)).filter(
    (file) => file.kind === "document" && !options.skip.includes(file.id)
  );
  if (documents.length === 0) return undefined;
  const stack = productionComposition.stackFor(root.market);
  const filed: {
    readonly id: string;
    readonly label: string;
    readonly url: string;
    readonly provider?: string | undefined;
  }[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- In the order they were made, one at a time. */
  for (const row of documents) {
    const link = await fileToStoreFirst({
      stack,
      ctl: ctlFor(root, 90_000),
      row,
      wordsKey: options.key,
    }).catch((cause: unknown) => {
      logFailure("document on words", cause);
      return undefined;
    });
    if (link !== undefined) filed.push({ id: row.id, ...link });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  if (filed.length === 0) return undefined;
  return {
    links: filed.map(({ label, url, provider }) => ({ label, url, provider })),
    /** Their links went with the words, so none follows them as a message of its own. */
    went: async () => {
      await Promise.all(
        filed.map(({ id }) => markMadeFileSent(db, id, new Date()))
      );
    },
  };
}

/**
 * A job's page as one HTML file a phone opens by itself (PR9), on the conversation's clock where
 * it was kept with none (OS-5), to carry the job's words as its caption where no link of it would
 * open (V333-5). Undefined where what was kept is not a page that reads back.
 */
async function pageFileCarrier(
  root: TaskRow,
  row: MadeFileRow
): Promise<OwedSend["carrier"]> {
  const stack = productionComposition.stackFor(root.market);
  const bytes = await stack.blob.get(row.blobKey, ctlFor(root, 20_000));
  if (!bytes) return undefined;
  const parsed = storedPageSchema.safeParse(
    JSON.parse(new TextDecoder().decode(bytes))
  );
  if (!parsed.success) return undefined;
  const zone =
    parsed.data.zone === undefined
      ? await pageZoneOf(root.conversationId)
      : undefined;
  const page = zone === undefined ? parsed.data : { ...parsed.data, zone };
  const { plane } = await productionComposition.source.effective();
  const file = pageAsFile(plane, page);
  // What the file is, after the words where both fit, as the page's own file says it (PR9).
  const caption = fillName(plane, plane.copy.hostedPages.pageAsFile).replaceAll(
    "{{title}}",
    page.title
  );
  return {
    mediaType: file.mediaType,
    // The words' own buttons under it where the chat draws them, as a card takes them (CBK3).
    takesButtons: await drawsUrlButtons(root),
    // One message whatever the words' length: their lead, every word of the page in the file.
    cutsToFit: true,
    send: async (words, conversation, buttons, closing, replyTo) =>
      sendMadeFile({
        stack,
        ctl: ctlFor(root, 60_000),
        conversation,
        file,
        delivery: { replyTo },
        // No link: none would open. Marked sent once it lands, so its card never follows it.
        kept: { row, url: "" },
        caption,
        lead: words,
        closing,
        buttons,
        idempotencyKey: `result:${root.id}:page:${row.id}:words`,
        toStore: false,
      }),
  };
}

/**
 * The "Couldn't confirm" line taken out of words that ride on the job's made document as its
 * caption (MG5): the document is sent with them, so what could not be confirmed is on its page and
 * in its file. Only there: words that go alone keep it. Matched by its letters, in whatever wording
 * the copy gives it (AZ10's "I couldn't find out: …"). Where it is the words' last line, a notice
 * due now was folded onto its end as an aside (DN2): the gap goes, and the aside is folded onto
 * what is said before it, so the person is still told (JC8).
 */
function withoutGapLine(words: string, gapLine: string | undefined) {
  if (gapLine === undefined) return words;
  const gap = plain(gapLine);
  if (gap === "") return words;
  const lines = words
    .trim()
    .split("\n")
    .filter((line) => plain(line) !== gap);
  const last = lines.at(-1) ?? "";
  const aside = plain(last).startsWith(gap) ? afterLetters(last, gap) : "";
  if (aside === "") return lines.join("\n").trim();
  const before = lines.slice(0, -1).join("\n").trim();
  return before === ""
    ? aside
    : (withNoticeFolded([before], aside)[0] ?? before);
}

/**
 * What follows the first `letters` of `line`, counted as `plain` counts them, past the gap's own
 * closing stop.
 */
function afterLetters(line: string, letters: string) {
  let seen = 0;
  for (let index = 0; index < line.length; index += 1) {
    if (seen >= letters.length) {
      return line
        .slice(index)
        .replace(/^[\s.!?;:,]+/u, "")
        .trim();
    }
    // A code unit at a time: a letter `plain` keeps is one unit, and what it drops counts none.
    seen += plain(line.charAt(index)).length;
  }
  return "";
}

/**
 * The one file a job's hand-back goes with, to carry its words as its caption (OF1): a document,
 * or a code job's one plain picture, when it is the only thing of the job's still to go besides its
 * own "How I got this" page, which rides on it as a button (MG5), and one reply holds. `documents`
 * and `pictures` say which of them would go on this hand-back. Undefined otherwise: the words, then
 * each file as before.
 */
export async function resultFileCarrier(
  root: TaskRow,
  allowed: { readonly documents: boolean; readonly pictures: boolean },
  /** The page `prepareResultFile` kept, with the link it was given. */
  kept?: KeptFile,
  /** The words' "Couldn't confirm" line, which goes only where the document does not (MG5). */
  gapLine?: string
): Promise<OwedSend["carrier"]> {
  const one = await oneFileOfCodeJob(root);
  if (one === undefined) {
    return allowed.pictures ? cardCarrier(root) : undefined;
  }
  const { file, page, plainPicture } = one;
  if (
    !(file.kind === "document" && allowed.documents) &&
    !(plainPicture && allowed.pictures)
  ) {
    return undefined;
  }
  const stack = productionComposition.stackFor(root.market);
  return {
    mediaType: file.mediaType,
    send: async (words, conversation, _buttons, _closing, replyTo) => {
      const sent = await sendResultFile({
        root,
        stack,
        conversation,
        replyTo,
        file,
        caption: captionOf(file, undefined),
        lead: file.kind === "document" ? withoutGapLine(words, gapLine) : words,
        links: await pageButton(page, kept),
      });
      // Its page went with it, as its button: never a card of its own after it.
      if (page !== undefined && landed(sent)) {
        await markMadeFileSent(db, page.id, new Date());
      }
      return sent;
    },
  };
}

/** A card of options a job drew (SC1), by the name `deliverPicture` gives it. */
function isOptionsCard(file: MadeFileRow) {
  return file.kind === "image" && file.name.startsWith("options.");
}

/**
 * What a site showed the browser instead of its page, kept with the job (SXS2-P3b-3), by the name
 * the browser's reading gives it.
 */
function isRefusalPicture(file: MadeFileRow) {
  return file.kind === "image" && file.name.startsWith(refusalPictureStart);
}

/**
 * Which part of a plan a card of options is (SXS2-P3b-1), by its name: `options.<part>.png` for a
 * plan's part, `plan` for the plan's one picture of them all (SXS2-P3b-8), and "" for every other
 * card, so each part's last card goes and an earlier card of the same part is the one it replaced
 * (SH3).
 */
function cardPartOf(file: MadeFileRow) {
  return cardPartOfName(file.name);
}

/** The plan's one picture of its parts' cards (decision SXS2-P3b-8). */
function isPlanCard(file: MadeFileRow) {
  return file.kind === "image" && file.name === planCardName;
}

/** The last card of each part, by id: what a widened card replaced is not among them (SH3). */
function lastCardsOf(made: readonly MadeFileRow[]) {
  const last = new Map<string, string>();
  for (const file of made) {
    if (isOptionsCard(file)) last.set(cardPartOf(file), file.id);
  }
  return new Set(last.values());
}

/** A store's, a hotel's or a place's own photo, or our link card of one (wave 3d, CD1). */
function isOwnPhoto(file: MadeFileRow) {
  return (
    file.kind === "image" &&
    (file.name.startsWith("photo.") || file.name.startsWith("card."))
  );
}

/** The pages a card of options draws its rows' own photos from, as it recorded them (CBK9). */
function drawnBy(card: MadeFileRow) {
  return new Set(
    (card.page?.sources ?? []).flatMap((source) =>
      source.pictured === true ? [source.url] : []
    )
  );
}

/** The page an own photo is of, as `show_photo` kept it. */
function pageOfPhoto(file: MadeFileRow) {
  return file.page?.sources[0]?.url;
}

/**
 * The one picture a hand-back's words ride on (CBK3), what it already shows, what it does not, and,
 * for a plan, the cards whose lists and links it carries and the ones it holds back (SXS2-P3b-8).
 */
interface ShownPicture {
  readonly shown: MadeFileRow;
  readonly standsFor: readonly MadeFileRow[];
  readonly besides: readonly MadeFileRow[];
  /** The cards whose numbered lists and links the message carries: the shown one alone, unless a plan. */
  readonly cards?: readonly MadeFileRow[] | undefined;
  /** Cards kept in their files and never sent: a plan's other parts' cards, where none drew them as one. */
  readonly held?: readonly MadeFileRow[] | undefined;
}

/**
 * A plan's parts' last cards, in the plan's order as its errand's steps keep it, each named for its
 * part by the first eight of the part's id (`pictureName` in `agent/lib/cards/deliver.ts`).
 */
async function planCardsOf(root: TaskRow, made: readonly MadeFileRow[]) {
  const last = lastCardsOf(made.filter((file) => !isPlanCard(file)));
  const cards = made.filter(
    (file) => isOptionsCard(file) && !isPlanCard(file) && last.has(file.id)
  );
  const errand = await errandOfSource(db, {
    kind: "job",
    sourceId: root.id,
  }).catch(() => undefined);
  const steps =
    errand === undefined
      ? []
      : await stepsOfErrands(db, [errand.id]).catch(() => []);
  const placeOf = new Map(
    steps.flatMap((step) =>
      step.taskId === null
        ? []
        : [[step.taskId.replaceAll("-", "").slice(0, 8), step.place] as const]
    )
  );
  return cards.toSorted(
    (one, other) =>
      (placeOf.get(cardPartOf(one)) ?? Number.MAX_SAFE_INTEGER) -
      (placeOf.get(cardPartOf(other)) ?? Number.MAX_SAFE_INTEGER)
  );
}

/**
 * A plan's parts' cards drawn again as one picture of ours (decision SXS2-P3b-8), kept with the job
 * as `options.plan.png`, its title every card's list and its page every card's links, so it carries
 * what they would. Undefined where it cannot be drawn here: no renderer, or a card that will not read.
 */
async function drawPlanCard(
  root: TaskRow,
  cards: readonly MadeFileRow[]
): Promise<MadeFileRow | undefined> {
  const stack = productionComposition.stackFor(root.market);
  const each = Math.floor(
    cardLimits.planCard.maxBytes / Math.max(1, cards.length)
  );
  const pictures = await Promise.all(
    cards.map(async (card): Promise<PlanCardPicture | undefined> => {
      const bytes = await stack.blob.get(card.blobKey, ctlFor(root, 20_000));
      if (!bytes) return undefined;
      const sniffed = sniffMedia(bytes);
      if (sniffed.family !== "image") return undefined;
      const image = await stack.media.normalizeImage(
        {
          bytes,
          format: sniffed.format,
          limits: {
            maxPixels: cardLimits.photo.maxPixels,
            maxBytes: each,
            maxSidePx: cardLimits.card.maxHeightPx * cardLimits.card.scale,
            maxMs: cardLimits.photo.normalizeMs,
          },
        },
        ctlFor(root, cardLimits.photo.normalizeMs + 2000)
      );
      return {
        uri: asDataUri(image),
        width: image.width,
        height: image.height,
      };
    })
  );
  const drawable = pictures.filter((picture) => picture !== undefined);
  if (drawable.length !== cards.length) return undefined;
  const html = planCardHtml(drawable);
  if (html === undefined) return undefined;
  const drawn = await stack.browser.renderCard(
    {
      html,
      width: cardLimits.card.widthPx,
      maxHeight: cardLimits.card.maxHeightPx,
      scale: cardLimits.card.scale,
      maxMs: cardLimits.card.renderMs,
    },
    ctlFor(root, cardLimits.card.renderMs + 4000)
  );
  const kept = await keepMadeFile({
    stack,
    ctl: ctlFor(root, 20_000),
    conversationId: root.conversationId,
    userId: root.userId,
    market: root.market,
    taskId: root.id,
    kind: "image",
    file: {
      name: planCardName,
      mediaType: drawn.mediaType,
      bytes: drawn.bytes,
      format: "png",
    },
    title: cards.map((card) => card.title).join("\n\n"),
    page: {
      checkedAt: Date.now(),
      sources: cards.flatMap((card) => card.page?.sources ?? []),
    },
  });
  return kept?.row;
}

/**
 * A plan's answer as one message where one reply holds (decision SXS2-P3b-8; ONR5, CBK3): its parts'
 * cards drawn again as one picture that carries the words, every card's list and every card's
 * links; or, where they cannot be drawn as one here, the first part's card carries them all and the
 * other cards are held, kept and never sent. A part's own photos its card draws stand for it, and
 * every other photo is held (CBK11). Under the step's first build a plan's answer went as one
 * message per card, then the words: three for the acceptance run's 19.
 */
async function planPicture(
  root: TaskRow,
  made: readonly MadeFileRow[]
): Promise<ShownPicture | undefined> {
  const cards = await planCardsOf(root, made);
  const [first] = cards;
  if (first === undefined) return undefined;
  const drawn =
    made.find(isPlanCard) ??
    (cards.length < 2
      ? undefined
      : await drawPlanCard(root, cards).catch((cause: unknown) => {
          logFailure("plan card", cause);
          return undefined;
        }));
  const shown = drawn ?? first;
  const photos = made.filter((file) => isOwnPhoto(file));
  const pages = new Set(cards.flatMap((card) => [...drawnBy(card)]));
  const onCard = photos.filter((file) => {
    const page = pageOfPhoto(file);
    return page !== undefined && pages.has(page);
  });
  const lastIds = new Set(cards.map(({ id }) => id));
  const earlier = made.filter(
    (file) =>
      isOptionsCard(file) &&
      !isPlanCard(file) &&
      !lastIds.has(file.id) &&
      file.id !== shown.id
  );
  return {
    shown,
    // Drawn as one, the picture is every card: each is marked as gone with it.
    standsFor: [...earlier, ...(drawn === undefined ? [] : cards), ...onCard],
    besides: photos.filter((file) => !onCard.includes(file)),
    cards,
    held: drawn === undefined ? cards.slice(1) : [],
  };
}

/**
 * What a job's hand-back shows as one picture where one reply holds (CBK3): its last card of options,
 * else its first own photo. `standsFor` is what that picture shows already (an earlier card, the
 * same options before they were widened, and the own photos its rows draw, CBK9), so none of them
 * goes as a message of its own. `besides` is every other own photo, which it does not show: a
 * second photo, or a row's photo the card drew only a badge for. Undefined where one reply does
 * not hold, for a code job (MG5 has its own), or with no such picture.
 */
async function shownPicture(root: TaskRow): Promise<ShownPicture | undefined> {
  if (!oneReplyIn(root.market) || root.kind === codeKind) return undefined;
  const made = await stillToGo(root);
  // A plan's parts each kept a card (SXS2-P3b-1): its answer is still one message (SXS2-P3b-8).
  const parts = new Set(made.filter(isOptionsCard).map(cardPartOf));
  if (parts.size > 1 || made.some(isPlanCard)) return planPicture(root, made);
  const card = made.findLast((file) => isOptionsCard(file));
  const photos = made.filter((file) => isOwnPhoto(file));
  if (card !== undefined) {
    const drawn = drawnBy(card);
    const onCard = photos.filter((file) => {
      const page = pageOfPhoto(file);
      return page !== undefined && drawn.has(page);
    });
    return {
      shown: card,
      standsFor: [
        ...made.filter((file) => isOptionsCard(file) && file.id !== card.id),
        ...onCard,
      ],
      besides: photos.filter((file) => !onCard.includes(file)),
    };
  }
  const [first, ...rest] = photos;
  if (first === undefined) return undefined;
  return { shown: first, standsFor: [], besides: rest };
}

/**
 * Whether a job kept a picture of what a site showed its browser instead of the page, still to go
 * with a result that found nothing (SXS2-P3b-3).
 */
export async function refusalPicturesToGo(root: TaskRow) {
  return (await stillToGo(root, "only")).length > 0;
}

/** Whether a job still has a picture to go, which is then its message's picture (CBK12). */
export async function picturesToGo(root: TaskRow) {
  const made = await stillToGo(root);
  return made.some((file) => file.kind === "image");
}

/**
 * The addresses a web search listed (CBK15, CBK21): the list `web_search` kept beside its record,
 * from the vendor's own results, and never anything read out of the record's words. Those hold the
 * query as the model wrote it, so a query with line breaks in it set addresses on lines of their
 * own that read as results: a preview the channel's servers would fetch with nobody clicking. A
 * search kept without that list lists nothing, and an address with a name or password in it is
 * none.
 */
function listedBy(search: EvidenceItem) {
  if (search.kind !== "search" || search.source !== "web_search") return [];
  return (search.listed ?? []).filter((address) => {
    if (!/^https?:\/\/\S+$/u.test(address) || !URL.canParse(address)) {
      return false;
    }
    const url = new URL(address);
    return url.username === "" && url.password === "";
  });
}

/**
 * The links a job's words may preview (WV5, CBK12, CBK15): only an address one of its own web
 * searches listed, exactly as listed, and its main topic's own where that is one of them: the page
 * the first fact under its pick rests on, else the page its first kept claim rests on. Never a
 * page its browser was on, which can be a form's result holding what it typed for them (a name, a
 * phone) or a one-time confirm link, nor a fetched address the job built: a preview makes the
 * channel's servers fetch it with nobody clicking. Where its answer names a pick or chooses, only
 * a page tied to the pick (`previewOfPick`, PCM13). Read off the job's evidence, never its words.
 */
export async function previewOfJob(workers: readonly TaskRow[]) {
  const listed: string[] = [];
  let main: string | undefined;
  const records: {
    readonly report: TaskRow["report"];
    readonly evidence: readonly EvidenceItem[];
    readonly kept: readonly WorkerClaim[] | undefined;
  }[] = [];
  for (const worker of workers) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each worker's record, in order.
    const evidence = await evidenceOfTask(db, worker.id).catch(
      (): readonly EvidenceItem[] => []
    );
    records.push({
      report: worker.report,
      evidence,
      kept: worker.judged?.kept,
    });
    for (const item of evidence) listed.push(...listedBy(item));
    const judged = worker.judged;
    if (main !== undefined || !judged) continue;
    const pick = judged.lead?.pick;
    const [fact] = pick === undefined || pick === "unsettled" ? [] : pick.facts;
    const lead =
      judged.kept.find((claim) => claim.text === fact) ?? judged.kept[0];
    main = (lead?.evidence ?? [])
      .map((id) => evidence.find((item) => item.id === id))
      .find(
        (item) =>
          item?.kind === "page" &&
          item.url !== undefined &&
          listed.includes(item.url)
      )?.url;
  }
  return previewOfPick(
    pickTieOfJob({
      lead: leadOfJob(workers.map((worker) => worker.judged?.lead)),
      workers: records,
    }),
    { listed, main }
  );
}

/**
 * The page one claim itself rests on that a search of the same job listed (SLK16, SLK19), by the
 * same rule as `previewOfJob`'s main address: its first cited page our reader read whose address
 * a web search of ours listed, exactly as listed. Never another claim's page, so a message built
 * from this claim cites what backs it. None, undefined.
 */
export function listedPageOf(
  claim: WorkerClaim,
  evidence: readonly EvidenceItem[]
) {
  const listed = new Set(evidence.flatMap(listedBy));
  return claim.evidence
    .map((id) => evidence.find((item) => item.id === id))
    .find(
      (item) =>
        item?.kind === "page" && item.url !== undefined && listed.has(item.url)
    )?.url;
}

/** The most pictures one album holds on any channel that draws one (Telegram's 10). */
const mostInAlbum = 10;

/** The judge made visible under the result's card (bet 11, FI15): how many claims stood. */
async function chipOf(root: TaskRow) {
  return workersOfTask(db, root.id)
    .then((workers) =>
      checkedChip({
        kept: workers.reduce(
          (sum, worker) => sum + (worker.judged?.kept.length ?? 0),
          0
        ),
        hedged: workers.reduce(
          (sum, worker) => sum + (worker.judged?.hedged.length ?? 0),
          0
        ),
        kind: root.kind,
      })
    )
    .catch(() => undefined);
}

/** Pictures the shown one stands for, marked sent once it landed, so none follows it (CBK3). */
async function markStoodFor(files: readonly MadeFileRow[]) {
  await Promise.all(
    files.map((file) =>
      markMadeFileSent(db, file.id, new Date()).catch((cause: unknown) => {
        logFailure("made file sent", cause);
      })
    )
  );
}

/** Whether the job's chat draws url buttons itself; unknown is none, so nothing is lost as one. */
async function drawsUrlButtons(root: TaskRow) {
  const row = await readConversationForProactive(db, root.conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return false;
  const stack = productionComposition.stackFor(root.market);
  return Promise.resolve()
    .then(() =>
      stack.channel.capabilities(
        {
          channel: channel.data,
          conversationId: row.providerConversationId,
          deliveryHint: row.deliveryHint ?? undefined,
        },
        ctlFor(root, 5000)
      )
    )
    .then((capabilities) => capabilities.buttons.url === "native")
    .catch(() => false);
}

/**
 * The card of options, or the one photo, a job's words ride on as its caption where one reply holds
 * (CBK3): one message with the picture first, the words under it, then the card's own numbered
 * list where both fit, the picks' links and the words' own buttons under it where the channel
 * draws url buttons. Where it draws none, the links stay in the card's list as addresses and words
 * with buttons do not ride on it. A Goa weekend plan once sent its words and then its
 * page; a shopping job sent its card, its photos and its words as three messages or more.
 *
 * Own photos it does not show (CBK11) go with it as one album under the words, where there is no
 * card, the channel draws albums and the words have no buttons of their own (an album holds none);
 * otherwise they are held: kept in their files, never marked sent and never a second message
 * (`held`, which the sends after it skip). Words longer than a caption are cut to their lead, the
 * rest on the page's button or left off by code (`cutsToFit`, CBK8).
 */
async function cardCarrier(root: TaskRow): Promise<OwedSend["carrier"]> {
  const picture = await shownPicture(root).catch(() => undefined);
  if (picture === undefined) return undefined;
  const { shown, standsFor, besides } = picture;
  const stack = productionComposition.stackFor(root.market);
  const buttons = await drawsUrlButtons(root);
  // A plan's one message carries every part's list and links, each card's in the plan's order
  // (SXS2-P3b-8); any other job's, its one card's.
  const listed = picture.cards ?? [shown];
  const shownLinks = listed.flatMap((card) => linksOf(card) ?? []);
  const links = buttons && shownLinks.length > 0 ? shownLinks : undefined;
  // The card of picks carries the checked chip under its own list, as it does alone (FI15).
  const chip = isOptionsCard(shown) ? await chipOf(root) : undefined;
  const caption = [
    listed
      .map((card) => captionOf(card, links))
      .filter((part) => part !== undefined && part !== "")
      .join("\n\n"),
    chip,
  ]
    .filter((part) => part !== undefined && part !== "")
    .join("\n");
  const held: string[] = [];
  const album =
    !isOptionsCard(shown) &&
    besides.length > 0 &&
    stack.channel.sendAlbum !== undefined
      ? [shown, ...besides].slice(0, mostInAlbum)
      : undefined;
  return {
    mediaType: shown.mediaType,
    takesButtons: buttons,
    cutsToFit: true,
    held: () => held,
    send: async (words, conversation, wordButtons, closing, replyTo) => {
      if (album !== undefined && (wordButtons?.length ?? 0) === 0) {
        const sent = await sendPhotoAlbum(
          root,
          stack,
          conversation,
          album,
          words,
          closing
        );
        if (sent !== undefined) {
          if (landed(sent)) await markStoodFor([...album, ...standsFor]);
          return sent;
        }
      }
      const sent = await sendResultFile({
        root,
        stack,
        conversation,
        replyTo,
        file: shown,
        caption: caption === "" ? undefined : caption,
        lead: words,
        closing,
        // An empty list keeps the addresses in its caption where no button can hold them.
        links: links ?? [],
        buttons: wordButtons,
      });
      if (landed(sent)) {
        await markStoodFor(standsFor);
        held.push(...besides.map(({ id }) => id));
        // A plan's other cards, where none drew them as one: kept, never a message of their own.
        held.push(...(picture.held ?? []).map(({ id }) => id));
        // Kept in their files and not sent, counted so a held photo is seen (CBK11).
        if (besides.length > 0) {
          traceMetric("cards.sent", besides.length, {
            kind: "photo",
            outcome: "kept",
          });
        }
      }
      return sent;
    },
  };
}

/**
 * A job's own photos as one album with its words as the caption (CBK11): each photo's name, price
 * and link under the words where all of it fits a caption, else the words alone, the addresses
 * then only on the job's page. Undefined where it could not go as an album, so the first photo
 * carries the words alone.
 */
async function sendPhotoAlbum(
  root: TaskRow,
  stack: ReturnType<typeof productionComposition.stackFor>,
  conversation: ConversationRef,
  photos: readonly MadeFileRow[],
  words: string,
  /** The notice and a kept link, after the photos' own lines and never cut (CBK16). */
  closing = ""
): Promise<Outcome | undefined> {
  try {
    const loaded = (
      await Promise.all(
        photos.map(async (file) => {
          const bytes = await stack.blob.get(
            file.blobKey,
            ctlFor(root, 20_000)
          );
          return bytes
            ? [{ name: file.name, mediaType: file.mediaType, bytes }]
            : [];
        })
      )
    ).flat();
    if (loaded.length !== photos.length) return undefined;
    const under = photos
      .map((file) => captionOf(file, undefined) ?? "")
      .filter((part) => part !== "")
      .join("\n\n");
    const outcome = await sendMadeAlbum({
      stack,
      ctl: ctlFor(root, 90_000),
      conversation,
      files: loaded,
      // The closing rides even with no words (CBK22).
      caption:
        captionClosedBy(words, under, closing, oneReply.captionChars) ?? "",
      idempotencyKey: `result:${root.id}:photo-album`,
      // Each photo's every message, so a forget of one takes the album back (FGT8).
      of: {
        madeFileIds: photos.map(({ id }) => id),
        conversationId: root.conversationId,
      },
    });
    if (outcome === "unsupported" || !landed(outcome)) return undefined;
    traceMetric("cards.sent", 1, { kind: "album", outcome: "sent" });
    return outcome;
  } catch (cause) {
    logFailure("result file send", cause);
    return undefined;
  }
}

export async function sendResultFiles(
  root: TaskRow,
  /**
   * Only pictures, or only the rest: a shopping job's pictures go before its words (SC4), and so
   * does a research job's page, as its card and pictures (PR9).
   */
  only?: "images" | "documents",
  /** The page or file `prepareResultFile` kept, with the link it was given. */
  kept?: KeptFile,
  /**
   * A research answer's page goes after its words as one card, with no pictures of its content
   * (W24, ruling R5): its other pictures lead with `pages: "skip"`, and the page follows the words
   * with `pages: "only"` and `contentPictures: false`. Left out, a page goes with its pictures
   * (PR2), in its place among the rest.
   */
  options?: {
    readonly pages?: "skip" | "only" | undefined;
    readonly contentPictures?: boolean | undefined;
    /** Made files the message's carrier held back, which go no other way (CBK11). */
    readonly skip?: readonly string[] | undefined;
    /**
     * These made files alone: our own prepared file where the check of the job's own documents
     * could not be read, so theirs are held and ours still goes (RSA68).
     */
    readonly ids?: readonly string[] | undefined;
    /**
     * The pictures of what a site showed the browser instead of its page, and nothing else: only
     * for a result that found nothing (SXS2-P3b-3). Left out, they never go.
     */
    readonly refusals?: "only" | undefined;
  }
) {
  const made = await stillToGo(root, options?.refusals);
  // A card sent back to be widened is drawn again (SH3), and only the last one goes: the live run
  // of 2026-11-08 sent the card of two and then the card of three. A plan's parts each have their
  // own last card (SXS2-P3b-1), and where its one picture of them all was drawn, that alone goes,
  // standing for every part's card (SXS2-P3b-8).
  const planCard = made.find(isPlanCard);
  const lastCards =
    planCard === undefined ? lastCardsOf(made) : new Set([planCard.id]);
  const partCards =
    planCard === undefined
      ? []
      : made.filter((file) => isOptionsCard(file) && !isPlanCard(file));
  const sorted = made
    .filter(
      (file) => options?.ids === undefined || options.ids.includes(file.id)
    )
    .filter(
      (file) =>
        only === undefined ||
        (file.kind === "image" || file.kind === "page") === (only === "images")
    )
    .filter(
      (file) =>
        options?.pages === undefined ||
        (file.kind === "page") === (options.pages === "only")
    )
    .filter((file) => !isOptionsCard(file) || lastCards.has(file.id))
    // The card of options leads, then the stores' photos, then a page's picture (SC4).
    .toSorted((a, b) => pictureOrder(a.name) - pictureOrder(b.name));
  // Where one reply holds, the card stands for the photos its rows draw (CBK3, CBK9): they never
  // follow it as messages of their own, and are marked sent once it has gone. A photo it does not
  // draw is not marked sent for it (CBK11).
  const standing =
    only !== "documents" && oneReplyIn(root.market) && root.kind !== codeKind
      ? sorted.find((file) => isOptionsCard(file))
      : undefined;
  const drawn = standing === undefined ? new Set<string>() : drawnBy(standing);
  const stoodFor = sorted.filter((file) => {
    const page = isOwnPhoto(file) ? pageOfPhoto(file) : undefined;
    return page !== undefined && drawn.has(page);
  });
  // Photos a carried card or photo held back (CBK11): kept, and never a message after it.
  const skipped = new Set(options?.skip ?? []);
  const files = sorted.filter(
    (file) => !stoodFor.includes(file) && !skipped.has(file.id)
  );
  if (files.length === 0) return;
  const row = await readConversationForProactive(db, root.conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return;
  const conversation = {
    channel: channel.data,
    conversationId: row.providerConversationId,
    deliveryHint: row.deliveryHint ?? undefined,
  };
  const stack = productionComposition.stackFor(root.market);
  const proofs = files.filter(
    (file) => file.kind === "image" && isProof(file.name)
  );
  // The judge made visible under the result's card (bet 11, decision FI15): how many of the
  // claims stood, and where they were checked. Only under the card of picks, once.
  const chip = only === "documents" ? undefined : await chipOf(root);
  const chipUnder = files.find(
    (file) => file.kind === "image" && file.name.startsWith("options.")
  );
  let proofsWent: boolean | undefined;
  // A code job's page rides on its one file as a button where one reply holds (MG5).
  const riding =
    only === "documents" ? await oneFileOfCodeJob(root) : undefined;
  /* oxlint-disable eslint/no-await-in-loop -- In the order they were made, one at a time. */
  for (const file of files) {
    try {
      // A page goes as its card and pictures, with its link on the card's buttons (PR9).
      if (file.kind === "page") {
        if (
          await sendResultPage({
            root,
            stack,
            conversation,
            row: file,
            kept,
            contentPictures: options?.contentPictures,
          })
        ) {
          await markMadeFileSent(db, file.id, new Date());
        }
        continue;
      }
      // Two or more pictures of where the browser got to go together, in their place (CD3).
      if (proofs.length >= 2 && proofs.includes(file)) {
        proofsWent ??= await sendProofs(root, stack, conversation, proofs);
        if (proofsWent) continue;
      }
      const page = riding?.file.id === file.id ? riding.page : undefined;
      const sent = await sendResultFile({
        root,
        stack,
        conversation,
        file,
        // A photo or a card a worker made says what it shows under it (wave 3d, T), and where it
        // opens goes beside it (CD5). The card of picks carries the checked chip (FI15).
        caption:
          chip !== undefined && file.id === chipUnder?.id
            ? [captionOf(file, linksOf(file)), chip]
                .filter((part) => part !== undefined && part !== "")
                .join("\n")
            : captionOf(file, linksOf(file)),
        links: await pageButton(page, kept),
      });
      if (page !== undefined && landed(sent)) {
        await markMadeFileSent(db, page.id, new Date());
      }
      if (file === standing && landed(sent)) await markStoodFor(stoodFor);
      if (file === planCard && landed(sent)) await markStoodFor(partCards);
    } catch (cause) {
      logFailure("result file send", cause);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
}
