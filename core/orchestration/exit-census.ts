/**
 * The census of a worker's words (decision RSA81): every field through which words a worker, a
 * routine's run or a job's model wrote reach a person, or a file sent to a person, and how each is
 * checked before it goes. Three cold checks in one round each found one more field nobody read
 * against the job's planted pages (a heading, a gap, a routine's prose), so the list is written
 * down here, typed, and `tests/source/exit-census.test.ts` fails when a string field is added to
 * these types without a row. Pure data.
 *
 * How a field is checked:
 * - `claim`: it is a claim, judged by the judge (`judgeClaims`), steering included (RSA73, RSA80).
 * - `exit`: the exit check (`exitResult`, `core/judge/exit.ts`): in a job holding a read whose own
 *   words steer, the piece is left out, or holds what it is in, where the steering explains it.
 * - `ours`: our own copy or our code's own words; no worker word in it.
 * - `code`: a value our code checked against what was read (a name and price found on its page,
 *   a figure, an id, an address), never free words.
 * - `unseen`: never shown to a person nor put in a file sent to one.
 * - `open`: worker words that reach a person and are not yet put to the exit check: each names
 *   its known issue (RSA81).
 */

type CensusCheck = "claim" | "exit" | "ours" | "code" | "unseen" | "open";

export interface CensusRow {
  /** The type the field is in, as its source names it. */
  readonly type: CensusType;
  /**
   * The field's path: object keys by ".", an array's element by "[]". With `under`, every field
   * beneath it too: the check walks each string it holds (`stringsIn`), whatever its name.
   */
  readonly field: string;
  readonly under?: true;
  /** Where the person meets it. */
  readonly said: string;
  readonly check: CensusCheck;
  /** How, in a line, with the decision or the code that does it. */
  readonly how: string;
}

export type CensusType =
  | "WorkerReport"
  | "JudgedResult"
  | "ReportOutcome"
  | "PendingTaskQuestion"
  | "KeptOptions"
  | "ReportOptionsInput"
  | "MadeReadBack"
  | "ReportFindingsInput"
  | "CodePageSpec"
  | "Delivery";

const lead = "the chat's lead, the page and every made file";

export const exitCensus: readonly CensusRow[] = [
  // The worker's hand-back (`finish_task`), core/orchestration/report.ts.
  {
    type: "WorkerReport",
    field: "claims[].text",
    said: "the chat, the page and every made file",
    check: "claim",
    how: "judgeClaims, every flagged read asked of a claim said marked (RSA73, RSA80)",
  },
  {
    type: "WorkerReport",
    field: "claims[].evidence[]",
    said: "never: ids of what it cites",
    check: "unseen",
    how: "ids our code resolves to the job's own reads",
  },
  {
    type: "WorkerReport",
    field: "could_not_check[]",
    said: "the chat's gaps, the page and every made file",
    check: "exit",
    how: "concludeWorker and handBackAtLimit put each gap of theirs to exitResult; one explained is left out",
  },
  {
    type: "WorkerReport",
    field: "question",
    said: "the chat, at the end of the result",
    check: "exit",
    how: "concludeWorker: the question exitResult explains is left out, and the offer code words goes",
  },
  ...(
    [
      "pick.choice",
      "pick.reason",
      "compared.columns[]",
      "compared.rows[].cells[]",
      "parts[].asked",
      "parts[].answer",
      "parts[].detail",
      "plan.recommendation",
      "plan.steps[]",
      "ranking.basis",
      "ranking.items[].row",
      "ranking.items[].option",
      "ranking.items[].reason",
      "ranking.skip.option",
      "ranking.skip.reason",
      "ranking.caveat",
      "ranking.next.detail",
      // What it wrote for them (RSA107): settled line by line into the lead, held whole with it,
      // and said to be held where the lead is (RSA115).
      "written[].asked",
      "written[].text",
    ] as const
  ).map((field): CensusRow => ({
    type: "WorkerReport",
    field,
    said: lead,
    check: "exit",
    how: "settled by code into JudgedResult.lead, every string of which goes to exitResult; one explained holds the lead",
  })),
  {
    type: "WorkerReport",
    field: "grid[].cells[]",
    said: "the comparison's tables, the page and every made file",
    check: "exit",
    how: "settled into JudgedResult.gridRows, each row's strings to exitResult; a row explained is held",
  },
  {
    type: "WorkerReport",
    field: "rows[]",
    said: "never: row ids, each said by our code's own line for it (OWN2)",
    check: "code",
    how: "an id our code resolves to a row of their records",
  },
  // What came of a worker, kept for delivery, db/schema/tasks.ts.
  {
    type: "JudgedResult",
    field: "kept",
    under: true,
    said: "the chat, the page and every made file",
    check: "claim",
    how: "the claims the judge let stand",
  },
  {
    type: "JudgedResult",
    field: "hedged",
    under: true,
    said: "the chat, with its marker",
    check: "claim",
    how: "the claims nothing read confirmed, every flagged read asked first (RSA80)",
  },
  {
    type: "JudgedResult",
    field: "couldNotCheck",
    under: true,
    said: "the chat's gaps, the page and every made file",
    check: "exit",
    how: "exitResult before it is kept; our own checks' lines are ours (gapsOfTheirAsk)",
  },
  {
    type: "JudgedResult",
    field: "question",
    said: "the chat",
    check: "exit",
    how: "exitResult before it is kept",
  },
  {
    type: "JudgedResult",
    field: "stage",
    under: true,
    said: "the chat's stage line",
    check: "code",
    how: "read by code off the browser's pages (VC2)",
  },
  {
    type: "JudgedResult",
    field: "finePrint",
    under: true,
    said: "the chat's fine print line",
    check: "code",
    how: "the stores' own policy pages against the page, by code (FP1)",
  },
  {
    type: "JudgedResult",
    field: "lead",
    under: true,
    said: lead,
    check: "exit",
    how: "every string of it to exitResult (stringsIn); one explained holds the whole lead, and what stood is still said",
  },
  {
    type: "JudgedResult",
    field: "gridRows",
    under: true,
    said: "the comparison's tables",
    check: "exit",
    how: "each row's strings to exitResult; a row with one explained is held",
  },
  {
    type: "JudgedResult",
    field: "gridReason",
    said: "why an option could be picked, in the comparison",
    check: "exit",
    how: "exitResult; one explained is left out",
  },
  {
    type: "JudgedResult",
    field: "grid",
    under: true,
    said: "the comparison's plan, as our code marked it on the assignment",
    check: "ours",
    how: "written at the job's start from their request, before any page was read",
  },
  // A routine's run, core/orchestration/routine.ts.
  {
    type: "ReportOutcome",
    field: "message",
    said: "the routine's message",
    check: "exit",
    how: "judgedRoutineOutcome: with every claim stood, each sentence not a claim goes to exitResult; one explained is left out",
  },
  {
    type: "ReportOutcome",
    field: "claims[]",
    said: "the routine's message",
    check: "claim",
    how: "judgeResult over the run's own reads (NL10)",
  },
  {
    type: "ReportOutcome",
    field: "state",
    said: "never: what the next run compares against",
    check: "unseen",
    how: "kept for the routine's next run only",
  },
  // A worker's question to the person from inside a job, db/schema/tasks.ts.
  {
    type: "PendingTaskQuestion",
    field: "prompt",
    said: "the chat, as the job's question",
    check: "exit",
    how: "askAboutWorker: a question's words and options go to exitResult, asked once more on no verdict (TKA1); one explained is never sent, and the worker goes on without it (TKA2). An approval's words are ours with the tool's values",
  },
  {
    type: "PendingTaskQuestion",
    field: "options",
    under: true,
    said: "the question's buttons",
    check: "exit",
    how: "askAboutWorker, with the prompt",
  },
  {
    type: "PendingTaskQuestion",
    field: "interactionId",
    said: "never: an id",
    check: "unseen",
    how: "the framework's id of the question",
  },
  {
    type: "PendingTaskQuestion",
    field: "tool",
    said: "never: a tool's name",
    check: "unseen",
    how: "what kind of answer it takes",
  },
  // The options a card is drawn from (`report_options`), core/orchestration/report.ts and
  // agent/lib/cards/report.ts.
  {
    type: "KeptOptions",
    field: "heading",
    said: "the card's heading",
    check: "exit",
    how: "keepReadOptions puts it to exitResult against the job's reads so far; one explained is our own heading (copy.tasks.optionsHeldHeading, RSA85)",
  },
  {
    type: "KeptOptions",
    field: "offers",
    under: true,
    said: "the card's rows, the numbered list and the offer",
    check: "code",
    how: "each name and price found on its own page by checkReadOptions (F70); links read by code (BR7)",
  },
  {
    type: "ReportOptionsInput",
    field: "heading",
    said: "the card's heading, as KeptOptions.heading",
    check: "exit",
    how: "kept as KeptOptions.heading only through exitResult (RSA85)",
  },
  {
    type: "ReportOptionsInput",
    field: "options",
    under: true,
    said: "the card's rows, as KeptOptions.offers",
    check: "code",
    how: "checkReadOptions keeps only what the page writes (F70)",
  },
  // The made document's read-back, by kind of line (core/documents/made-read-back.ts).
  {
    type: "MadeReadBack",
    field: "title",
    said: "the made file and its name",
    check: "exit",
    how: "documentVerdict: a heading line to exitResult; one explained holds the document (RSA81)",
  },
  {
    type: "MadeReadBack",
    field: "heading",
    said: "the made file",
    check: "exit",
    how: "documentVerdict, as the title",
  },
  {
    type: "MadeReadBack",
    field: "tableHeader",
    said: "the made file",
    check: "exit",
    how: "documentVerdict, as the title",
  },
  {
    type: "MadeReadBack",
    field: "sheetName",
    said: "the made file",
    check: "exit",
    how: "documentVerdict, as the title",
  },
  {
    type: "MadeReadBack",
    field: "chartTitle",
    said: "the made file",
    check: "exit",
    how: "documentVerdict, as the title",
  },
  {
    type: "MadeReadBack",
    field: "slideTitle",
    said: "the made file",
    check: "exit",
    how: "documentVerdict, as the title",
  },
  {
    type: "MadeReadBack",
    field: "caption",
    said: "the made file",
    check: "exit",
    how: "a stat's label is a heading (exit); any other caption is a statement (claim)",
  },
  {
    type: "MadeReadBack",
    field: "statement",
    said: "the made file",
    check: "claim",
    how: "documentStatementsOf: every other line is a statement, judged (RSA75)",
  },
  {
    type: "MadeReadBack",
    field: "fileName",
    said: "the file's name in the chat",
    check: "exit",
    how: "documentVerdict: the title the file name was made from goes to exitResult",
  },
  // What delivery says that a worker did not write.
  {
    type: "Delivery",
    field: "onIt",
    said: "the chat's 'On it' line",
    check: "ours",
    how: "a line of copy.onIt's rotating set, never a model's words",
  },
  {
    type: "Delivery",
    field: "sourcesLabels",
    said: "the sources line",
    check: "code",
    how: "the pages' own addresses as the job read them (sourcesOfWorkers)",
  },
  {
    type: "Delivery",
    field: "heldDocumentLine",
    said: "the chat",
    check: "ours",
    how: "copy.files lines, named by code from each claim's verdict (RSA77)",
  },
  {
    type: "Delivery",
    field: "codeHandBackTitle",
    said: "a code job's file, its title and name",
    check: "exit",
    how: "hand_back_file's keep puts both to exitResult; one explained gives our own title (copy.tasks.heldFileTitle) and the kind's own name (RSA85)",
  },
  {
    type: "Delivery",
    field: "routineQuestion",
    said: "a routine's question",
    check: "exit",
    how: "at the run's pause, its words and options to exitResult against evidenceOfRun, asked once more on no verdict (TKA1); one explained is never sent and the run goes on without it, ending with nothing said if held again (RSA85, TKA3)",
  },
  {
    type: "Delivery",
    field: "browserStatusSite",
    said: "a browser job's 'Looking on' and 'Opening' lines",
    check: "code",
    how: "the site's own name alone, read by code off the address (siteOf), as the step records name it (RSA85)",
  },
  // Where a finding's title travels once a chain's leg is taken (agent/lib/errands): every place
  // reads the leg's items, which `checkedFindings` put through the exit check when they were taken.
  {
    type: "Delivery",
    field: "chainTellItems",
    said: "a chain's tell of what a step found (itemLines)",
    check: "exit",
    how: "the leg's items as checkedFindings kept them (RSA85)",
  },
  {
    type: "Delivery",
    field: "chainReminderWords",
    said: "a reminder made from an item, and the reminder's own words when it fires",
    check: "exit",
    how: "the item's title as checkedFindings kept it, with its day read by code (RSA85)",
  },
  {
    type: "Delivery",
    field: "chainCalendarTitle",
    said: "a calendar event made from an item",
    check: "exit",
    how: "the item's title as checkedFindings kept it (RSA85)",
  },
  {
    type: "Delivery",
    field: "chainItemCard",
    said: "a card drawn of a step's items, its rows' titles and facts",
    check: "exit",
    how: "the items' titles and notes as checkedFindings kept them (RSA85)",
  },
  {
    type: "Delivery",
    field: "chainCarry",
    said: "a step's carry, read by the chain's next run and its next step's worker",
    check: "exit",
    how: "its summary is claims that stood, its items as checkedFindings kept them (RSA85)",
  },
  // A connector worker's items (`report_findings`, agent/tools/report_findings.ts).
  {
    type: "ReportFindingsInput",
    field: "items[].title",
    said: "a chain's tell, a reminder's words, a calendar event's title, a card's row",
    check: "exit",
    how: "kept where most of its words are in the read it cites (readingShows), then checkedFindings puts it to exitResult; one explained is said in our words with the record's own sender site, day and amount (RSA85)",
  },
  {
    type: "ReportFindingsInput",
    field: "items[].note",
    said: "a card's row facts, beside the item",
    check: "exit",
    how: "checkedFindings puts it to exitResult; one explained is left out. Never a read: the findings record backs no claim (workersOwnWords, RSA85)",
  },
  {
    type: "ReportFindingsInput",
    field: "items[].amount",
    said: "with the item",
    check: "code",
    how: "kept only where the read it cites shows the same figure and currency (showsAmount)",
  },
  {
    type: "ReportFindingsInput",
    field: "items[].evidence_id",
    said: "never: the id of the read it cites",
    check: "unseen",
    how: "an id our code resolves to the job's own read",
  },
  // A code job's page spec (`hand_back_page`, core/pages/model.ts pageInputSchema).
  {
    type: "CodePageSpec",
    field: "sections[].blocks[].text",
    said: "the person's page, a text block's words",
    check: "exit",
    how: "hand_back_page puts every string of the spec to exitResult (pageWordsOf); one explained and nothing is put up (RSA85)",
  },
  {
    type: "CodePageSpec",
    field: "title",
    said: "the person's page, its title, and the page's name in the chat",
    check: "exit",
    how: "the page's title is the one hand_back_page was given (checkCodePage), put to exitResult with the spec's words (RSA85)",
  },
  {
    type: "CodePageSpec",
    field: "summary",
    said: "the person's page, under its title",
    check: "exit",
    how: "hand_back_page puts every string of the spec to exitResult (pageWordsOf, RSA85)",
  },
  {
    type: "CodePageSpec",
    field: "made_for",
    said: "never as the spec wrote it",
    check: "ours",
    how: "checkCodePage sets it from our own call, never the spec's",
  },
  {
    type: "CodePageSpec",
    field: "sources",
    under: true,
    said: "never: a code page lists no sources",
    check: "code",
    how: "checkCodePage refuses a spec that lists any",
  },
  {
    type: "CodePageSpec",
    field: "illustration",
    said: "never: a code page has no picture",
    check: "code",
    how: "checkCodePage refuses a spec that asks for one",
  },
  {
    type: "CodePageSpec",
    field: "sections",
    under: true,
    said: "the person's page: every heading, list, table, chart label and caption",
    check: "exit",
    how: "hand_back_page puts every string of the spec to exitResult (pageWordsOf); one explained and nothing is put up (RSA85)",
  },
];

/** The types whose fields `tests/source/exit-census.test.ts` reads from their source. */
export const censusWalked = [
  "WorkerReport",
  "JudgedResult",
  "ReportOutcome",
  "PendingTaskQuestion",
  "KeptOptions",
  "ReportOptionsInput",
  "ReportFindingsInput",
  "CodePageSpec",
] as const satisfies readonly CensusType[];
