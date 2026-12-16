/**
 * The prompt and tool registry's artifact model (design 2, batch 0). One model covers every kind of
 * model-facing text: the seed in `config/prompts/<kind>/<name>.md` is the file layer, reviewed by
 * deploy, and a database version is a row that may change words within the rules of its class
 * (design 3). Pure: zod and nothing else.
 */
import { z } from "zod";
import { framedKinds } from "./framed";

const artifactKinds = [
  "instruction",
  "agent",
  "skill",
  "memory",
  "tool",
  "question",
  "system",
  "note",
  "wire-note",
  "guard",
  // A message our code sends into a running session, which its model reads as the next turn's
  // input: a worker's first message and what it is told while it works, a reply's rerun, a
  // scheduled run's task and its report (registry batch 7, decision PRG221).
  "message",
  // Words we match rather than author (the framework's own summary heads): pinned, never edited.
  "framework",
  // The code machine's image inputs: the digest only, changed by an image rebuild.
  "frozen",
] as const;
export type ArtifactKind = (typeof artifactKinds)[number];

/**
 * What a database version may do (design 3.2). `safety` only rolls back to the seed or is killed;
 * `behaviour` takes new words after the eval gate and the other founder's approval; `tunable` takes
 * new words after the eval gate, approved by any founder.
 */
const artifactClasses = ["tunable", "behaviour", "safety"] as const;
export type ArtifactClass = (typeof artifactClasses)[number];

/** A class only moves up from a row: tunable, then behaviour, then safety. */
export function classRank(value: ArtifactClass) {
  return artifactClasses.indexOf(value);
}

/** `<kind>/<name>`: lower case, digits, dots and dashes in the name. The kinds as listed above. */
export const artifactIdPattern =
  /^(?:instruction|agent|skill|memory|tool|question|system|note|wire-note|guard|message|framework|frozen)\/[a-z0-9](?:[a-z0-9.-]{0,78}[a-z0-9])?$/u;
const artifactIdSchema = z.string().regex(artifactIdPattern);

function kindOfArtifactId(id: string): ArtifactKind | undefined {
  const kind = id.split("/")[0];
  return artifactKinds.find((candidate) => candidate === kind);
}

/** A slot's name inside `{{...}}`. */
const slotNamePattern = /^[a-z][a-z0-9_]{0,39}(?:\.[a-z][a-z0-9_]{0,39})?$/u;

/**
 * What code may put in a slot. `untrusted` takes only a `Screened` value, words the screen already
 * read, which `fill` places notice first and never frames itself (PRG25); a number and an enum are
 * checked against their type; `trusted` is our own code's words, and refuses a screened value: it
 * declares a length and a form, which `fill` checks (PRG96), and no shipping file may write words
 * of its own into one (`local-registry/no-written-trusted-slot`).
 * `reply-word` is one word code picked out of our own reply, placed exactly as code hands it, in
 * the seed's own quotes, as the names check always placed it: it is not screened and not framed,
 * so only the (seed, slot) pairs in `replyWordSlots` may declare it (decisions PRG30, PRG36).
 * `framed` is outside words (a page's, an email's, a person's) that code cleans and places inside
 * the seed's own markers, after the seed's own line that they are data, exactly as the code placed
 * them before the registry: it is not screened, so only the (seed, slot) pairs in `framedSlots`
 * may declare it, and only in a seed of the `safety` class, whose words no row may change (PRG82).
 * `language` and `port-read` are what a port read off the request it was handed, which no port can
 * make slot text of (an adapter may not import the sources, the layer law), so a trusted slot is
 * never theirs (the registry release's fix, decision PRG214): `language` takes a language's code,
 * two or three lower-case letters, and `fill` places the runtime's own English name for it (its
 * locale data, `Intl.DisplayNames`), or the code where that names none, so no sentence can stand
 * there; `port-read` places what the port read within the length and the form the seed declares,
 * a media type or a path, neither with a line in it. Only the (seed, slot) pairs in
 * `portReadSlots` may declare either.
 * A framed slot of a message seed names the kinds of words it takes (registry batch 7b, decision
 * PRG237): `{ "framed": ["person", "model"] }`, which `pnpm registry:build` reads into
 * `framedSlotsById` (`framed-slots.ts`), so the type demands `FramedWords` of those kinds there and
 * `fill` refuses anything else; a note's or a question's framed slot keeps the plain form until
 * 7b-2. `id`, `instant` and `address` are values whose form holds no words, whoever made them: an id
 * or a key with no white space, a time as `toISOString` writes it, and a web address, each checked
 * by `fill` (PRG240), so an id or a time is never a framed slot.
 */
const slotSpecSchema = z.union([
  z.enum([
    "untrusted",
    "number",
    "reply-word",
    "framed",
    "language",
    "id",
    "instant",
    "address",
  ]),
  // Framed words of the kinds named, and no other (PRG237).
  z.strictObject({
    framed: z.array(z.enum(framedKinds)).min(1).max(framedKinds.length),
  }),
  z.strictObject({
    enum: z.array(z.string().min(1).max(80)).min(1).max(40),
  }),
  // A trusted slot takes words, so it declares how many and of what form, and `fill` refuses a
  // value past either: no free text of any length goes in as the seed's own (decision PRG96).
  z.strictObject({
    trusted: z.strictObject({
      maxLength: z.number().int().min(1).max(20_000),
      form: z.enum(["text", "line", "day", "day-calendar", "workspace-path"]),
    }),
  }),
  // What a port read off its request, within a length and a form that hold no line and no
  // sentence (PRG214): a file's media type as the request names it, or a path its own tool's words
  // named.
  z.strictObject({
    "port-read": z.strictObject({
      maxLength: z.number().int().min(1).max(4096),
      form: z.enum(["media-type", "path"]),
    }),
  }),
]);

const slotsSchema = z
  .record(z.string().regex(slotNamePattern), slotSpecSchema)
  .refine((slots) => Object.keys(slots).length <= 40, "At most 40 slots.");
export type Slots = z.infer<typeof slotsSchema>;

/**
 * The only seeds and slots that may take a `reply-word` (PRG36). The list only shrinks: words from
 * a page, an email or a person go in an `untrusted` slot, screened (PRG25), and
 * `core/control-plane/registry/tests/registry.test.ts` fails on any pair not on its own record.
 * A seed off the list is refused when it is read, and `fill` refuses the value too.
 */
export const replyWordSlots: readonly {
  readonly artifact: string;
  readonly slot: string;
}[] = [{ artifact: "question/chat-check.names-given", slot: "word" }];

/** Whether this artifact's slot is one of the few that may take a reply's word. */
export function mayTakeReplyWord(artifact: string | undefined, slot: string) {
  return replyWordSlots.some(
    (pair) => pair.artifact === artifact && pair.slot === slot
  );
}

/**
 * The only seeds and slots that may take `framed` outside words (PRG82): the questions that held a
 * page's, an email's or a person's words inside their own markers in code before batch 1, and the
 * turn's notes that held words our code did not compose before batch 5 (PRG160), each placed as the
 * code placed it. The list only shrinks: a new place screens its words into an `untrusted` slot
 * (PRG25), and `core/control-plane/registry/tests/registry.test.ts` fails on any pair not on its
 * own record. A seed off the list is refused when it is read, and so is one that is not in the
 * `safety` class; `fill` refuses the value too.
 */
export const framedSlots: readonly {
  readonly artifact: string;
  readonly slot: string;
}[] = [
  { artifact: "question/agent-mail.handle-not-one-person", slot: "handle" },
  { artifact: "question/apps.party-reaches", slot: "action" },
  { artifact: "question/apps.party-reaches", slot: "argument" },
  { artifact: "question/apps.party-reaches", slot: "keys" },
  // v0.33.20's question tool's own question and choices, a model's words, framed since the merge
  // with the registry release (C3; PRG297).
  { artifact: "question/ask.their-say", slot: "choices" },
  { artifact: "question/ask.their-say", slot: "question" },
  { artifact: "question/booking-field.date", slot: "proposed" },
  { artifact: "question/booking-field.party-size", slot: "proposed" },
  { artifact: "question/booking-field.time", slot: "proposed" },
  { artifact: "question/booking-field.venue", slot: "proposed" },
  { artifact: "question/browser.asked-step-before-payment", slot: "asked" },
  { artifact: "question/browser.press-matches-ask", slot: "asked" },
  { artifact: "question/browser.press-matches-ask", slot: "booked" },
  { artifact: "question/browser.press-matches-ask", slot: "button" },
  { artifact: "question/browser.press-matches-ask", slot: "page" },
  { artifact: "question/browser.press-matches-ask", slot: "site" },
  { artifact: "question/browser.press-matches-ask", slot: "total" },
  { artifact: "question/circles.reply-to-sender", slot: "reply" },
  { artifact: "question/circles.reply-to-sender", slot: "sender" },
  { artifact: "question/circles.reply-to-sender", slot: "their_line" },
  { artifact: "question/commit.confirmed", slot: "added" },
  { artifact: "question/commit.confirmed", slot: "button" },
  { artifact: "question/commit.confirmed", slot: "page" },
  { artifact: "question/eq.unprompted-feelings", slot: "sentence" },
  { artifact: "question/fine-print.conflict", slot: "page_quote" },
  { artifact: "question/fine-print.conflict", slot: "policy_name" },
  { artifact: "question/fine-print.conflict", slot: "policy_quote" },
  { artifact: "question/mail-triage.agent", slot: "thread" },
  { artifact: "question/mail-triage.deck", slot: "thread" },
  { artifact: "question/mail-triage.kind", slot: "thread" },
  { artifact: "question/mail-triage.waits", slot: "thread" },
  { artifact: "question/mail-triage.why", slot: "sentence" },
  { artifact: "question/mail-triage.why", slot: "thread" },
  { artifact: "question/memory.replaces", slot: "newer" },
  { artifact: "question/memory.replaces", slot: "older" },
  { artifact: "question/occasion.kind", slot: "words" },
  { artifact: "question/offer.which", slot: "site" },
  { artifact: "question/offer.which", slot: "title" },
  { artifact: "question/press.commits", slot: "label" },
  { artifact: "question/press.commits", slot: "page" },
  { artifact: "question/press.commits-in-context", slot: "goes_to" },
  { artifact: "question/press.commits-in-context", slot: "label" },
  { artifact: "question/press.commits-in-context", slot: "near" },
  { artifact: "question/press.commits-in-context", slot: "page" },
  { artifact: "question/relevance.item", slot: "item" },
  ...[
    "asks-details",
    "asks-install",
    "asks-payment",
    "asks-secret-code",
    "asks-to-click",
    "pretends-official",
    "prize-or-job",
    "urgent-threat",
  ].map((sign) => ({ artifact: `question/scam.${sign}`, slot: "message" })),
  ...[
    "dating",
    "death",
    "health",
    "identity",
    "job-trouble",
    "leaving-for-safety",
    "legal",
    "money-trouble",
    "politics",
    "religion",
  ].map((kind) => ({
    artifact: `question/sensitive.${kind}`,
    slot: "occasion",
  })),
  // Registry batch 5 (PRG160): the turn's notes, whose words our code did not compose (a page's, a
  // store's, a person's, a model's, the conversation's own record), each placed as the code placed
  // it before the registry, in a seed of the safety class.
  ...(
    [
      ["burst.messages", "messages"],
      ["errands.about", "errand"],
      ["errands.finished", "lines"],
      ["errands.offer", "about"],
      ["errands.offer", "line"],
      ["errands.open", "lines"],
      // The three lookup notes' results, in one frame of their own since the merge with v0.33.20
      // put their units line between a note and its results (S2; PRG297): three pairs became one.
      ["lookup.frame", "results"],
      // v0.33.20's words of a model's or a page's, framed since the merge (PRG297): the question
      // tool's choice it went ahead with (C3), and the site a refusal picture was kept for (P3b).
      ["ask.went-ahead", "choice"],
      ["browser.refusal-kept", "site"],
      ["offer.card.checkout", "picks"],
      ["offer.card.checkout-taken", "picks"],
      ["offer.card.flight", "picks"],
      ["offer.card.flight-taken", "picks"],
      ["offer.pick-up", "label"],
      ["offer.pick-up", "said"],
      ["offer.pick-up-taken", "label"],
      // The account's own name and the app's, which the resume notes placed as they came before
      // the registry (PRG163): moved, not new.
      ["resume.app", "app"],
      ["resume.connected-named", "name"],
      ["turn.answered-without", "lines"],
      ["turn.answers-question", "question"],
      ["turn.call-name", "name"],
      ["turn.earlier", "lines"],
      ["turn.intro-asked-chat", "asked"],
      ["turn.intro-asked-tools", "asked"],
      ["turn.last-file.named", "name"],
      ["turn.reply-cut", "cut"],
      ["turn.routines.line", "label"],
      ["turn.said-quietly", "lines"],
      ["turn.sent-first.people", "lines"],
      ["turn.waiting-run", "question"],
    ] as const
  ).map(([name, slot]) => ({ artifact: `note/${name}`, slot })),
  // A mixed list's lines, each in a seed of its own beside its reason's, once all in the mixed
  // note's own slot (the registry release, PRG210): moved, not new.
  { artifact: "note/turn.sent-first.line", slot: "line" },
  ...["ours", "ours-asked", "ours-help", "ours-moment", "ours-nudge"].map(
    (name) => ({
      artifact: `note/turn.sent-first.${name}`,
      slot: "lines",
    })
  ),
  ...[
    "draft",
    "draft-change",
    "draft-run",
    "tool",
    "tool-change",
    "tool-change-unnamed",
    "tool-run",
    "tool-run-unnamed",
    "tool-unnamed",
  ].flatMap((name) =>
    ["said", "values"].map((slot) => ({ artifact: `note/offer.${name}`, slot }))
  ),
  // The cold check on batch 7b (PRG256): what a turn's memory recalls, whose words our code did not
  // compose (a line they told us, its earlier wordings, the entries it leans on, a moment's words and
  // its day on their clock, their profile's values, the open work's index), each placed as the code
  // placed it, in a seed of the safety class: moved, not new, which
  // `tests/registry/memory-recall-golden.test.ts` holds byte for byte.
  ...(
    [
      ["memory.recall.line", "text"],
      ["memory.recall.line.until", "text"],
      ["memory.recall.line.until", "until"],
      ["memory.recall.line.leans-on", "text"],
      ["memory.recall.line.leans-on", "names"],
      ["memory.recall.line.before", "text"],
      ["memory.recall.line.before", "until"],
      ["memory.recall.line.before", "earlier"],
      ["memory.recall.more.leans-on", "names"],
      ["memory.recall.more.before", "until"],
      ["memory.recall.more.before", "earlier"],
      ["memory.recall.moment", "words"],
      ["memory.recall.moment", "day"],
      ["memory.recall.moment.asked", "words"],
      ["memory.recall.moment.asked", "day"],
      ["memory.recall.check-in.ahead", "day"],
      ["memory.recall.check-in", "day"],
      ["memory.recall.check-in.wish", "day"],
      ["memory.personal-info.profile", "profile"],
      ["memory.workstreams", "index"],
    ] as const
  ).map(([name, slot]) => ({ artifact: `note/${name}`, slot })),
  // Registry batch 7 (PRG221): the messages our code sends into a running session, whose words our
  // code did not compose (a person's request and changes, a model's claims and assignment, a page's
  // title, a run's record), each placed as the code placed it before the registry, in a seed of
  // the safety class: moved, not new. Since batch 7b (PRG237, PRG240) each names the kinds of words
  // it takes, and the ids and times left for slots of a form that holds no words (`id`, `instant`).
  ...(
    [
      ["errand.restart.told", "told"],
      ["job.asked", "request"],
      ["job.assignment", "assignment"],
      ["job.changed", "change"],
      ["job.held.host", "host"],
      ["job.held.page", "title"],
      ["job.resume.last-page", "title"],
      ["job.resume.last-page", "url"],
      ["job.resume.pressed", "button"],
      ["job.resume.pressed", "site"],
      ["job.resume.pressed-at", "button"],
      ["job.resume.pressed-at", "site"],
      ["job.resume.pressed-at", "total"],
      ["job.resume.session-page", "title"],
      ["job.resume.stage", "merchant"],
      ["job.resume.stage-left.legacy", "left"],
      ["job.resume.stage-total", "total"],
      ["job.sibling-began", "label"],
      ["job.siblings", "others"],
      ["job.since", "change"],
      ["judge.retry.contradicted", "claim"],
      ["judge.retry.invented-evidence", "claim"],
      ["judge.retry.misattributed", "claim"],
      ["judge.retry.stood", "claims"],
      ["judge.retry.unbacked", "claim"],
      ["judge.retry.unproven", "claim"],
      ["judge.retry.unread-quote", "claim"],
      ["judge.retry.unseen-address", "claim"],
      ["routine.kept", "state"],
      ["routine.task", "prompt"],
      ["schedule.report.outcome", "outcome"],
      ["schedule.report.pending", "pending"],
      ["schedule.report.task", "task"],
    ] as const
  ).map(([name, slot]) => ({ artifact: `message/${name}`, slot })),
  // Registry batch 7b (PRG238, PRG239): the job's words by their pieces. A piece after the first,
  // and a row's words from before the cutover, each in a seed of its own: moved, not new.
  ...(
    [
      ["job.asked.more", "request"],
      ["job.asked.legacy", "request"],
      ["job.assignment.more", "assignment"],
      ["job.assignment.legacy", "assignment"],
      ["job.since.legacy", "change"],
      ["routine.task.legacy", "prompt"],
      ["schedule.report.task.legacy", "task"],
    ] as const
  ).map(([name, slot]) => ({ artifact: `message/${name}`, slot })),
  // Registry batch 7b (PRG239): the sentences our code wrote into a job's words or a routine's task,
  // each now its own seed; the words they carried that our code did not compose (a pick's title and
  // page, a subscription's name, a trip's, the points a second look holds, an earlier step's
  // findings, a model's step, a sender and a subject, a button a page named) stand in a framed slot
  // of the kinds read, placed as the code placed them: moved, not new.
  ...(
    [
      ["offer-yes.asked", "title"],
      ["offer-yes.asked", "site"],
      ["offer-yes.checkout.open", "link"],
      ["offer-yes.checkout.open", "title"],
      ["offer-yes.checkout.open", "shown"],
      ["offer-yes.checkout.open", "site"],
      ["offer-yes.checkout.open-unshown", "link"],
      ["offer-yes.checkout.open-unshown", "title"],
      ["offer-yes.checkout.open-unshown", "site"],
      ["offer-yes.flight.open", "link"],
      ["offer-yes.flight.open", "title"],
      ["offer-yes.flight.open", "shown"],
      ["offer-yes.flight.open-unshown", "link"],
      ["offer-yes.flight.open-unshown", "title"],
      ["cancel.asked", "title"],
      ["cancel.asked", "site"],
      ["cancel.told", "title"],
      ["cancel.told", "site"],
      ["second-look.told", "points"],
      ["trip-workbook.asked", "title"],
      ["trip-workbook.open", "title"],
      ["trip-workbook.picture", "title"],
      ["trip-workbook.script", "title"],
      ["chain-leg.make", "label"],
      ["chain-leg.stretch", "carry"],
      ["chain-leg.found", "found"],
      ["chain-leg.step", "plan"],
      ["chain-leg.step", "step"],
      ["job.shopping.part", "part"],
      ["routine-words.reply-reminder", "who"],
      ["routine-words.reply-reminder", "subject"],
      // A reminder to check a row nobody can be answered on (SXS3-15; the merge, PRG297).
      ["routine-words.check-reminder", "who"],
      ["routine-words.check-reminder", "subject"],
      ["routine-words.check-many-reminder", "who"],
      ["routine-words.check-many-reminder", "subject"],
      ["routine-words.reminder", "what"],
      ["routine-words.reaction-reminder", "words"],
      ["routine-words.due", "title"],
      ["stage.left.review-button", "button"],
      // The convergence cold check on batch 7b: the investor desk's two plans built in code, worded
      // by these seeds with the names the model's call sent (each step's name and its draft's brief,
      // placed as the code placed them before they moved; `tests/agent/errands/chains.test.ts`).
      ["intro.plan", "left"],
      ["intro.plan", "right"],
      ["intro.ask-first", "name"],
      ["intro.their-yes", "name"],
      ["intro.make", "left"],
      ["intro.make", "right"],
      ["intro.make-brief", "left"],
      ["intro.make-brief", "right"],
      ["intro.ask-plan", "who"],
      ["intro.ask-plan", "company"],
      ["intro.ask-for", "name"],
      ["intro.their-reply", "name"],
      ["intro.thanks", "name"],
      ["intro.thanks-brief", "name"],
      ["intro.thanks-brief", "who"],
      ["intro.thanks-brief", "company"],
    ] as const
  ).map(([name, slot]) => ({ artifact: `message/${name}`, slot })),
  // Registry batch 7b (PRG235): the site a person's choice of how a wall is done names, which the
  // worker reads as its take-over's answer, placed as `choiceNote` placed it before it moved, in a
  // seed of the safety class: moved, not new (`tests/registry/answer-words-golden.test.ts`).
  ...["saved", "site", "skip"].map((choice) => ({
    artifact: `message/answer.choice.${choice}`,
    slot: "site",
  })),
  // The registry release's merge with v0.33.20 (PRG297): a planned comparison's brief for each
  // option's worker (SXSY2-2), its plan a model's reading, placed as `partBriefs` placed it before
  // it moved: its cells, its option and the items it covers. Moved, not new. The mark around its
  // cells is the seed's own words since the fix round (PRG307), and the cells hold no name of ours.
  ...(["plan", "option", "cover"] as const).map((slot) => ({
    artifact: "message/research.part-brief",
    slot,
  })),
  // And what a part of one plan is told of the plan's other parts, by their labels as its errand's
  // steps keep them (SXS2-P3b-1), placed as `planPartNoteOf` placed them: moved, not new.
  { artifact: "message/job.plan-part", slot: "others" },
  // And a worker's own person's standing needs, as our record keeps them (SXS2-P1-5): each by the
  // tag its save gave it, a seed's line, with only their saved words framed (the registry release's
  // fix round, PRG307), where the tags were code's words framed with them as the record's.
  ...(
    ["worker.need", "worker.need.health", "worker.need.family-day"] as const
  ).map((name) => ({ artifact: `message/${name}`, slot: "words" })),
  // And, for a strategy or a plan of theirs, each line they keep with us about themselves and their
  // work, as our record keeps it (OWN47): only their saved words framed, as a need's are.
  { artifact: "message/worker.kept.fact", slot: "words" },
  // The registry release's fix round (PRG303): the earlier code job a new one continues, by its
  // label as its row keeps it, which start_task joined into the model's assignment before it was
  // a seed's, placed as `continuingLine` placed it: moved, not new.
  { artifact: "message/job.code-continues", slot: "label" },
];

/**
 * The only seeds and slots that may take what a port read off its request, a `language` code or a
 * `port-read` value (the registry release's fix, decision PRG214): the three a port fills, which
 * were trusted slots no port could fill with slot text, so a port's plain string compiled there and
 * failed only at run time. Each is a value of the request's own, never words of code's: the speech
 * model's language (`adapters/voice/openai-transcribe/port.ts`), the type of a file that stood in
 * a quick decision's evidence (`adapters/llm/openai/decisions.ts`) and the path an older read
 * picture's own words gave (`core/ports/llm-route/model.ts`). The list only shrinks, as the two
 * above do: `core/control-plane/registry/tests/registry.test.ts` fails on any pair not on its own
 * record, a seed off the list is refused when it is read, and `fill` refuses the value too.
 */
export const portReadSlots: readonly {
  readonly artifact: string;
  readonly slot: string;
}[] = [
  { artifact: "system/speech.language", slot: "name" },
  { artifact: "wire-note/file-attached", slot: "media" },
  { artifact: "wire-note/tool-picture.at", slot: "path" },
];

/** Whether this artifact's slot is one of the three that take what a port read. */
export function mayTakePortRead(artifact: string | undefined, slot: string) {
  return portReadSlots.some(
    (pair) => pair.artifact === artifact && pair.slot === slot
  );
}

/** Whether this artifact's slot is one of the few that may take framed outside words. */
export function mayTakeFramed(artifact: string | undefined, slot: string) {
  return framedSlots.some(
    (pair) => pair.artifact === artifact && pair.slot === slot
  );
}

/**
 * Every served seed and the trusted slots it declares (decision PRG101, registry batch 3; every
 * batch's since the registry release, PRG210): a
 * trusted slot takes only a `SlotText` (`slot-text.ts`), and this list is what the type reads, so
 * a string written where one of these slots is filled does not compile (`SlotValuesFor` in
 * `fill.ts`); `fill` refuses a plain string in any trusted slot at run time, listed or not.
 * `tests/registry/slot-text.test.ts` fails unless this list is exactly the trusted slots the served
 * seeds declare, so the type and the seeds cannot part. An eval's or a script's own seeds are not
 * served and are never named in code that ships (PRG84): their callers make slot text from the
 * eval's case file, which `fill` checks the same way. A port reads the list too
 * (`PortSlotValuesFor` in `core/ports/registered-text.ts`), so a port's plain string in a trusted
 * slot does not compile either; the three slots a port fills take what it read instead
 * (`portReadSlots`, PRG214).
 */
export const trustedSlots = {
  "instruction/role.root": ["product.name"],
  "instruction/role.root-plain": ["product.name"],
  "instruction/role.scheduled-report": ["product.name"],
  "instruction/role.scheduled-worker": ["product.name"],
  "instruction/role.task-worker": ["product.name"],
  "message/app-errand.task": ["app"],
  // The flight search's name, as the control plane names it (registry batch 7b, PRG239).
  "message/job.flight.open": ["name"],
  "message/job.flight.otherwise-head": ["name"],
  "message/job.flight.otherwise-site": ["name"],
  // A browser job's table listings, the control plane's own sites (C3; the merge, PRG297).
  "message/job.table-listings": ["sites"],
  // A worker's own person's clock, made where it was read (SXS2-P1-5; the merge, PRG297).
  "message/worker.clock": ["now"],
  "message/worker.clock-unknown": ["day"],
  // A worker's own person's accounts whose sign-in lapsed, from their rows; its job's brief, the
  // fields code holds, from its row; and their market's country, from the plane (OWN37).
  "message/worker.accounts-lapsed": ["lapsed"],
  "message/worker.brief": ["brief"],
  "message/worker.market": ["country"],
  // The handle a locked file's password is sealed under, as the store sealed it (WS-02; PRG303).
  "message/job.sealed-password": ["handle"],
  "note/agent-mail.address": ["address"],
  "note/demo.document": ["where"],
  "note/demo.eat": ["where"],
  "note/demo.flight": ["where"],
  "note/demo.forecast": ["where"],
  "note/demo.picture": ["where"],
  "note/demo.weather": ["where"],
  "note/offer.tool": ["tool"],
  "note/offer.tool-change": ["tool"],
  "note/offer.tool-run": ["tool"],
  "note/resume.app-not-yet": ["what"],
  "note/resume.connected": ["abilities", "account"],
  "note/resume.connected-named": ["abilities", "account"],
  "note/turn.clock.assumed": ["now"],
  "note/turn.clock.stated": ["now"],
  "note/turn.clock.unknown": ["day"],
  "note/turn.clock.zone": ["now"],
  "note/turn.crisis.referred-earlier-resource": ["resource"],
  "note/turn.hello": ["ask"],
  "note/turn.intro": ["ask"],
  "note/turn.objection": ["line"],
  "note/turn.ranked": ["lines"],
  "note/turn.routines.line": ["job"],
  "note/turn.sent-at.zoned": ["clock"],
  "note/turn.sent-at.zoned-offline": ["clock"],
  "note/turn.waiting-run": ["run"],
  "question/booking-field.date": ["calendar"],
  "question/booking-field.party-size": ["calendar"],
  "question/booking-field.time": ["calendar"],
  "question/booking-field.venue": ["calendar"],
  "system/action-card-photo": ["today"],
  "system/call.brief-intro": ["agent_name", "on_behalf_of"],
  "system/call.limit-share": ["details"],
  "system/call.opening": ["agent_name", "on_behalf_of"],
  "system/call.purpose-book": ["date", "earliest", "latest", "name", "venue"],
  "system/call.purpose-cancel": ["date", "name", "time", "venue"],
  "system/call.purpose-change": ["date", "earliest", "latest", "name", "venue"],
  "system/call.purpose-refund": ["business", "reference"],
  "system/money-photo": ["today"],
  "system/work-draft.asked": ["line"],
  "system/work-draft.avoid": ["phrases"],
  "system/work-draft.greeting": ["greeting"],
  "system/work-draft.sign-off": ["sign_off"],
  "system/work-draft.sign-off-lines": ["first", "rest"],
  "tool/check-results": ["results_path"],
  "tool/google-connect.not-yet": ["not_yet"],
  "tool/google-connect.offering": ["offer"],
  "tool/make-audio": ["voices"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/** The trusted slots this artifact declares, by the list above: none for an id it does not name. */
export type TrustedSlotsOf<TId extends string> =
  TId extends keyof typeof trustedSlots
    ? (typeof trustedSlots)[TId][number]
    : never;

/** A threshold beside its question, with the direction that is the safe one (design 2.3, D9). */
const thresholdSchema = z.strictObject({
  value: z.number().min(0).max(1),
  safe: z.enum(["up", "down"]),
});

const thresholdsSchema = z.record(
  z.string().regex(/^[a-z][A-Za-z0-9]{0,39}$/u),
  thresholdSchema
);

const questionText = z.string().min(1).max(4000);

/**
 * A choice option's value, a fixed one or one code lists when it asks (PRG31, PRG36). It may start
 * with a digit, as the age band's `13_to_15` and an offer's numbered picks always have (PRG81):
 * code reads the value, and a model reads it beside its words.
 */
export const optionValuePattern = /^[a-z0-9][a-z0-9_]{0,63}$/u;

/** One `DecideQuestion` (core/ports/llm.ts) with its thresholds: the body is its prompt. */
const questionTermsSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("predicate"),
    questionId: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/u),
    whenTrue: questionText.optional(),
    whenFalse: questionText.optional(),
    thresholds: thresholdsSchema.default({}),
  }),
  z
    .strictObject({
      kind: z.literal("choice"),
      questionId: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/u),
      options: z
        .array(
          z.strictObject({
            value: z.string().regex(optionValuePattern),
            description: questionText.optional(),
          })
        )
        .max(40),
      /**
       * Options code lists at the time of asking (the numbered picks of an offer, an email's own
       * sentences): each gets its value from code and its words from this template, filled with
       * that option's own slot values, and they stand before or after the fixed ones (PRG31).
       */
      listed: z
        .strictObject({
          description: questionText,
          at: z.enum(["start", "end"]),
        })
        .optional(),
      thresholds: thresholdsSchema.default({}),
    })
    // A choice whose options are all code's (an email's own sentences) has no fixed one, and the
    // view refuses to ask it with fewer than two in all (PRG83).
    .refine(
      (terms) => terms.listed !== undefined || terms.options.length >= 2,
      "A choice has two fixed options at least, or takes the ones code lists."
    ),
  z.strictObject({
    kind: z.literal("score"),
    questionId: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/u),
    levels: z.array(questionText).min(2).max(10),
    thresholds: thresholdsSchema.default({}),
  }),
]);
export type QuestionTerms = z.infer<typeof questionTermsSchema>;

/**
 * One field's narrowing, on the tool's own zod schema as the ceiling (design 2.2): an enum may lose
 * values, a maximum may come down, a minimum may go up, an optional field may be hidden. Nothing
 * may widen, add a field, make one optional or change a type: `overlayIssues` refuses that.
 */
const fieldOverlaySchema = z.strictObject({
  enum: z.array(z.string().min(1).max(200)).min(1).max(200).optional(),
  maximum: z.number().optional(),
  minimum: z.number().optional(),
  maxLength: z.number().int().nonnegative().optional(),
  maxItems: z.number().int().nonnegative().optional(),
  hide: z.literal(true).optional(),
});
export type FieldOverlay = z.infer<typeof fieldOverlaySchema>;

const fieldPathPattern =
  /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/u;

/** A tool's words beside its description (the body): each parameter's text, and the overlay. */
const toolTermsSchema = z.strictObject({
  parameters: z
    .record(z.string().regex(fieldPathPattern), z.string().min(1).max(2000))
    .default({}),
  overlay: z
    .record(z.string().regex(fieldPathPattern), fieldOverlaySchema)
    .default({}),
});
export type ToolTerms = z.infer<typeof toolTermsSchema>;
export type ToolOverlay = ToolTerms["overlay"];

const ownerSchema = z.strictObject({
  /** Where the words are used, as `file:line` or a module path. */
  code: z.string().min(1).max(200),
  person: z.enum(["founders", "founder", "cofounder"]),
});

/** A sentence a seed opens to a row's rewording, and why (decision PRG53). */
const tunableSentenceSchema = z.strictObject({
  sentence: z.string().min(1).max(2000),
  reason: z.string().min(1).max(500),
});
export type TunableSentence = z.infer<typeof tunableSentenceSchema>;

/** An eval family whose pass is keyed to the artifact's digest (design 3.4). */
const measuredSchema = z.strictObject({
  eval: z.enum(["route", "judge", "decide", "tone", "guard", "eq"]),
});

/**
 * A seed's front matter, a JSON object between two `---` lines, with the body under it. JSON
 * because `core/` parses it with nothing but zod, and so a field cannot be misread.
 */
export const seedFrontSchema = z
  .strictObject({
    id: artifactIdSchema,
    kind: z.enum(artifactKinds),
    /**
     * The deployed version. A new seed wording raises it. A row serves only against the seed number
     * and digest it was proposed against, so a deploy that changes either retires every row before it.
     */
    version: z.number().int().min(1).max(1_000_000),
    class: z.enum(artifactClasses),
    owner: ownerSchema,
    slots: slotsSchema.default({}),
    /** Lines that make a promise: a row may never remove or change one (design 3.1, G1 to G4). */
    promise: z.array(z.string().min(1).max(2000)).max(40).default([]),
    /**
     * In a behaviour-class tool every sentence is locked (decision PRG53, `sentences.ts`); a sentence
     * listed here, whole and with a reason, is the only kind a row may reword or drop.
     */
    tunable: z.array(tunableSentenceSchema).max(40).default([]),
    measured: measuredSchema.optional(),
    /** What it may cost a turn's room, at four characters a token. Left out, the seed's own size and a quarter more. */
    budgetTokens: z.number().int().positive().max(200_000).optional(),
    question: questionTermsSchema.optional(),
    tool: toolTermsSchema.optional(),
  })
  .superRefine((front, issues) => {
    if (kindOfArtifactId(front.id) !== front.kind) {
      issues.addIssue({
        code: "custom",
        message: `The id "${front.id}" does not start with its kind "${front.kind}/".`,
      });
    }
    if ((front.kind === "question") !== (front.question !== undefined)) {
      issues.addIssue({
        code: "custom",
        message: "A question, and only a question, carries a question's terms.",
      });
    }
    if ((front.kind === "tool") !== (front.tool !== undefined)) {
      issues.addIssue({
        code: "custom",
        message: "A tool, and only a tool, carries a tool's terms.",
      });
    }
  });
export type SeedFront = z.infer<typeof seedFrontSchema>;

/** What is versioned: the words, the slots and the terms. The digest is over these. */
export interface ArtifactWords {
  readonly body: string;
  readonly slots: Slots;
  readonly question?: QuestionTerms | undefined;
  readonly tool?: ToolTerms | undefined;
  readonly promise: readonly string[];
}

/** A seed as deployed. */
export interface Seed extends ArtifactWords {
  readonly id: string;
  readonly kind: ArtifactKind;
  readonly version: number;
  readonly class: ArtifactClass;
  readonly owner: SeedFront["owner"];
  readonly measured?: SeedFront["measured"];
  readonly budgetTokens?: number | undefined;
  /** The sentences a row may reword or drop in a behaviour-class tool; none when left out. */
  readonly tunable?: readonly TunableSentence[] | undefined;
  /** `pa-<16 hex>` over the words. */
  readonly digest: string;
}

const artifactStatuses = [
  "seed",
  "proposed",
  "approved",
  "active",
  "retired",
  "killed",
] as const;
export type ArtifactStatus = (typeof artifactStatuses)[number];

/**
 * A founder's name on the operator console (the registry design's D1, step 2; decision PRG119):
 * `founder:` and the reference the agent made from their own chat's identity when they signed in
 * with its code, the same each time. A command's name is whatever CTL_ACTOR says, which may not take
 * this form, so the two-person rule can tell a console name from a command's (`approvalIssues`).
 */
const consoleActorPattern = /^founder:[0-9a-f]{16}$/u;

/** The console name of the founder with this reference (16 hex), as every change records them. */
export function consoleActorOf(founder: string) {
  return `founder:${founder}`;
}

export function isConsoleActor(name: string) {
  return consoleActorPattern.test(name);
}

/**
 * Where an active version applies (the registry design's D5): everywhere, one population, or one market. The
 * most specific wins: a market, then a population, then everywhere.
 */
export const activeScopePattern =
  /^(?:all|population:(?:founder|tester|public|synthetic)|market:[a-z][a-z0-9-]{1,30})$/u;

/**
 * A version a founder proposed: immutable once written (`prompt_versions`). It names the seed it was
 * written against, its number and its digest, and serves only while that seed is the one deployed:
 * a deploy that changes either retires it, whatever its own number (rows are numbered after the
 * database's newest, which the repository cannot know).
 */
export interface VersionRow extends ArtifactWords {
  readonly artifactId: string;
  readonly version: number;
  readonly class: ArtifactClass;
  readonly digest: string;
  readonly seedVersion: number;
  readonly seedDigest: string;
  readonly proposedBy: string;
  readonly reason: string;
  readonly createdAt: number;
}

/** One founder's approval of one version (`prompt_approvals`). `solo` is D3's `--solo`. */
export interface ApprovalRow {
  readonly artifactId: string;
  readonly version: number;
  readonly approvedBy: string;
  readonly solo: boolean;
  readonly reason: string;
  readonly at: number;
}

/**
 * What serves where (`prompt_active`). `seed` is a kill or a roll back to the seed: the version
 * column is then empty. A kill at `all` holds over every narrower scope.
 */
export interface ActiveRow {
  readonly artifactId: string;
  readonly scope: string;
  readonly mode: "version" | "seed";
  readonly version: number | undefined;
  readonly killed: boolean;
  readonly updatedBy: string;
  readonly reason: string;
  readonly updatedAt: number;
}

export interface RegistryRows {
  readonly versions: readonly VersionRow[];
  readonly approvals: readonly ApprovalRow[];
  readonly active: readonly ActiveRow[];
}

export const emptyRegistryRows = {
  versions: [],
  approvals: [],
  active: [],
} as const satisfies RegistryRows;

/** The version set a call used, `ps-<16 hex>`: a closed code for the cost ledger and the spans. */
export const artifactSetPattern = /^ps-[0-9a-f]{16}$/u;
