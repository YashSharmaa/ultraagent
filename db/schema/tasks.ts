import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { StageOutcome } from "@core/browser/stage";
import { nothingKept } from "@core/control-plane/registry/pieces";
import type { KeptWords } from "@core/control-plane/registry/pieces";
import type { FinePrintResult } from "@core/commerce/fine-print";
import type { SettledLead } from "@core/orchestration/pick";
import type { StoredBrief } from "@core/orchestration/brief";
import type { ResearchGrid } from "@core/research/grid/plan";
import type { SettledGridRow } from "@core/research/grid/rows";
import type { SecondLookState } from "@core/orchestration/second-look";
import { taskStatuses } from "@core/orchestration/task";
import type { TaskStopReason } from "@core/orchestration/task";
import type {
  RailAction,
  WorkerClaim,
  WorkerReport,
} from "@core/orchestration/report";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** What came of a worker, for when everything it was part of has ended. */
export interface JudgedResult {
  readonly kept: readonly WorkerClaim[];
  readonly hedged: readonly WorkerClaim[];
  readonly marked: boolean;
  readonly incomplete: boolean;
  readonly couldNotCheck: readonly string[];
  readonly question?: string | undefined;
  /** The browser reached a total with placeholder details, which they are told plainly (VB2). */
  readonly placeholders?: boolean | undefined;
  /** Where a booking got to, read by code off the browser's pages, said plainly (VC2). */
  readonly stage?: StageOutcome | undefined;
  /** The stores' own policy pages against the page they would buy from, by code (FP1). */
  readonly finePrint?: readonly FinePrintResult[] | undefined;
  /** Nothing it found can be stood behind, and they hear that and not an invention. */
  readonly honest: boolean;
  /**
   * With `honest`: the judge's model answered nothing about what it found (RSA73), so nothing was
   * found not to hold up, and they hear that the check could not be made.
   */
  readonly unanswered?: true | undefined;
  /**
   * The worker's pick, parts and comparison, settled by code against what stood (RPK1 to RPK6), so
   * the message's lead and the page's summary are made from the same thing.
   */
  readonly lead?: SettledLead | undefined;
  /**
   * What it wrote for them was held back whole (decision RSA115), and why, so the chat says so in
   * the held-words manner and never drops it unsaid: `steered`, where the exit check found a piece
   * of the lead explained by a page that tried to steer its reader (RSA81); `unchecked`, where that
   * check, or the screen on the piece itself, could not be made; `unread`, where a line of a piece
   * that code marked had no reading of the decision layer, so nothing checked it (RSA123);
   * `unbacked`, where no line of a piece could be backed by what was read (RSA117).
   */
  readonly writtenHeld?:
    | "steered"
    | "unchecked"
    | "unread"
    | "unbacked"
    | undefined;
  /**
   * The lead on this row is the comparison's, put together across every option once all had ended
   * and kept here (JN1): the message, the page, the file, the preview and the photo filter read the
   * one pick, and a later delivery takes it as it is and never asks for it again.
   */
  readonly gridLed?: boolean | undefined;
  /**
   * An option's worker's rows, one an item of its plan, settled against what stood (SXSY2-7): the
   * comparison's tables and its pick are put together from every option's rows once all have ended.
   */
  readonly gridRows?: readonly SettledGridRow[] | undefined;
  /**
   * Why an option's worker's option could be picked, whatever its rows (SXSY2-14): the first stood
   * facts it handed back that name the option, cut to what their sources state (`gridReasonOf`).
   */
  readonly gridReason?: string | undefined;
  /**
   * The plan the worker covered its share of, with its own option's place (SXSY2-2): its words are
   * cleared as it ends, so the comparison is put together from this.
   */
  readonly grid?: ResearchGrid | undefined;
}

/** What a worker's session is waiting on a person for. */
export interface PendingTaskQuestion {
  readonly interactionId?: string | undefined;
  /** `takeover`: the person holds the browser through a live view (decision BW11). */
  readonly kind: "approval" | "question" | "takeover";
  readonly prompt: string;
  /** The tool it is about, when it is about one, for what kind of yes it takes. */
  readonly tool?: string | undefined;
  /**
   * A question's own options, in the order its buttons show them, so a tap's place in the list
   * names one (`t:<task>:<ask>:<n>`, decision LM9). An approval's are always yes and no.
   */
  readonly options?:
    | readonly { readonly id: string; readonly label: string }[]
    | undefined;
}

/**
 * One piece of background work. Its words are as much what someone said as a message is, so they
 * follow a message's retention, erasure and export, and they are cleared as soon as a task ends:
 * what stays after that is the fact of it, with a code for how it went and no words but a label.
 * A row with children and no session of its own only gathers what they find.
 */
export const backgroundTasks = pgTable(
  "background_tasks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    // Whose work this is. It goes with the conversation.
    userId: text("user_id").notNull(),
    market: text("market").notNull(),
    channel: text("channel").notNull(),
    subjectHash: text("subject_hash").notNull(),
    // What it answers, so its result can be threaded to that where a channel can do that.
    originTurnKey: text("origin_turn_key"),
    originMessageId: text("origin_message_id"),
    // Which of their messages it answers, by our ids, fixed by code as it starts (SXS2-P1-1): the
    // one the coordinator named of a burst, or the burst's own, with the burst's files; a change's
    // messages join it after. The asked line on what it makes, its files and the other-turn guard
    // read this, never a window of words. Ids only, no words: each message keeps its own retention.
    ownMessageIds: jsonb("own_message_ids")
      .$type<readonly string[]>()
      .notNull()
      .default([]),
    // What its request holds from before those (SXS2-P1-11): the ask a question of ours carried on
    // to them, and what they told us since their last job, asking nothing. By our ids, for the
    // other-turn guard, which counts their words as the job's own, and for a code job's files;
    // never its asked line or its reply-to.
    contextMessageIds: jsonb("context_message_ids")
      .$type<readonly string[]>()
      .notNull()
      .default([]),
    parentId: uuid("parent_id"),
    rootId: uuid("root_id").notNull(),
    kind: text("kind").notNull(),
    status: text("status", { enum: taskStatuses }).notNull().default("queued"),
    stopReason: text("stop_reason").$type<TaskStopReason>(),
    // A few of their own words, shown back to them in a status line.
    label: text("label").notNull(),
    // What they asked, in their own words, which the judge reads and the worker's account does not.
    // Plain text, as the judge, a status line and a log read it; the worker's first message is
    // worded from `asked` and `told` (registry batch 7b, decision PRG238), never from these.
    request: text("request").notNull(),
    assignment: text("assignment").notNull(),
    // Our reading of what they asked, never their words (OWN7): the goal, the answer's form, its
    // depth, its window and sources, kept as `core/orchestration/brief.ts` holds it, read back only
    // through `briefOf`, and cleared as the assignment is. Consent, approvals and the judge read
    // `request` alone.
    derivedBrief: jsonb("brief").$type<StoredBrief>(),
    // What they asked and what the job is told, by their pieces (PRG238): a person's or a model's
    // words with their kind, a seed's id with its values, or, on a row kept before the cutover, its
    // words as one legacy piece, which no row written since can hold (the table's own trigger).
    // Kept words alone (PRG255): only `storedOf` makes them, and this column's own read.
    asked: jsonb("asked").$type<KeptWords>().notNull().default(nothingKept()),
    told: jsonb("told").$type<KeptWords>().notNull().default(nothingKept()),
    // Each change they made, one piece each, as `asked` keeps it (PRG238).
    changes: jsonb("changes")
      .$type<KeptWords>()
      .notNull()
      .default(nothingKept()),
    grantedTools: jsonb("granted_tools")
      .$type<readonly string[]>()
      .notNull()
      .default([]),
    // What can be started over, because nothing it does changes anything.
    readOnly: boolean("read_only").notNull().default(true),
    // Its reading reaches whoever hears about it.
    tainted: boolean("tainted").notNull().default(false),
    // A turn has taken that on, so it counts in the coordinator's session from there.
    taintTaken: boolean("taint_taken").notNull().default(false),
    // What this worker may read and has searched, as `core/research/read-set.ts` and the search
    // planner write them: each address by its ref and exact form, and each search by a keyed hash.
    readableAddresses: jsonb("readable_addresses")
      .$type<readonly string[]>()
      .notNull()
      .default([]),
    // Hosts the person typed in the messages this answers, which it may open. A voice note,
    // a forward and a change a model wrote vouch for none, as in chat (section 8).
    vouchedHosts: jsonb("vouched_hosts")
      .$type<readonly string[]>()
      .notNull()
      .default([]),
    stepLimit: integer("step_limit").notNull(),
    stepsUsed: integer("steps_used").notNull().default(0),
    sourcesRead: integer("sources_read").notNull().default(0),
    deadlineAt: instant("deadline_at").notNull(),
    budgetMicros: integer("budget_micros").notNull(),
    spentMicros: integer("spent_micros").notNull().default(0),
    // Its own, so what it spent can be told from everything else this person did.
    traceId: text("trace_id").notNull(),
    leaseToken: uuid("lease_token"),
    progressAt: instant("progress_at"),
    attempts: integer("attempts").notNull().default(0),
    // The claims a pause took back: a resumed pause is no crash, so it spends no retry (OR-RESUME-RECORDS).
    pauses: integer("pauses").notNull().default(0),
    sessionId: text("session_id"),
    // The session has been told to go, so nothing of what it read is left in it.
    sessionRetired: boolean("session_retired").notNull().default(false),
    retryUsed: boolean("retry_used").notNull().default(false),
    report: jsonb("report").$type<WorkerReport>(),
    // What the judge left of that, ready to be said.
    judged: jsonb("judged").$type<JudgedResult>(),
    verdict: text("verdict"),
    question: jsonb("question").$type<PendingTaskQuestion>(),
    statusLines: integer("status_lines").notNull().default(0),
    lastStatusAt: instant("last_status_at"),
    // Who took the job of telling them, so a replica that dies with it leaves it for the next.
    deliveryLeaseUntil: instant("delivery_lease_until"),
    deliveredAt: instant("delivered_at"),
    // One second look at this root's answer, at most (SLK3): its open points as typed fields, where
    // it stands and how it ended. Words in it (their ask, what we said) are cleared when it ends.
    secondLook: jsonb("second_look").$type<SecondLookState>(),
    createdAt: instant("created_at").defaultNow().notNull(),
    startedAt: instant("started_at"),
    updatedAt: instant("updated_at").defaultNow().notNull(),
    finishedAt: instant("finished_at"),
    /**
     * When its words were last written: made, or a word written into its label, request, assignment,
     * pieces or changes that the field did not hold (0107). Stamped by the table's own trigger from
     * the row's own times, whatever writes it, an older image's included, so a stretch's forget and
     * incognito's end reach words written in their time into a row made before it. A write that only
     * takes words out (its end, its delivery, a forget) or writes none never moves it (PRG293).
     */
    wordsAt: instant("words_at").defaultNow().notNull(),
    /**
     * When words last went out of those fields, by the same trigger, whatever writes it: what the
     * nightly retention run reads to find a forget an older image ran, which scrubbed the text and
     * left the pieces (PRG293). None for a row no word has left.
     */
    wordsCutAt: instant("words_cut_at"),
  },
  (table) => [
    foreignKey({
      name: "background_tasks_parent_fkey",
      columns: [table.parentId],
      foreignColumns: [table.id],
    }).onDelete("cascade"),
    check(
      "background_tasks_status_check",
      sql`${table.status} IN ('queued', 'running', 'waiting_approval', 'judging', 'done', 'failed', 'cancelled')`
    ),
    index("background_tasks_open_idx")
      .on(table.conversationId, table.createdAt)
      .where(
        sql`${table.status} IN ('queued', 'running', 'waiting_approval', 'judging')`
      ),
    index("background_tasks_subject_open_idx")
      .on(table.subjectHash)
      .where(
        sql`${table.status} IN ('queued', 'running', 'waiting_approval', 'judging')`
      ),
    index("background_tasks_market_running_idx")
      .on(table.market)
      .where(sql`${table.status} IN ('running', 'waiting_approval')`),
    index("background_tasks_queue_idx")
      .on(table.createdAt)
      .where(sql`${table.status} = 'queued'`),
    index("background_tasks_root_idx").on(table.rootId),
    // One task per leg of a chain (OR-WATCH-LEASES, decision RW10): two looks of one chain that
    // overlap both found no leg and both started it. A key deduplicates only where a unique index
    // holds it. Roots only, so a part, which carries its root's origin, never collides with it.
    uniqueIndex("background_tasks_chain_leg_uidx")
      .on(table.originTurnKey)
      .where(
        sql`${table.originTurnKey} LIKE 'chain:%' AND ${table.id} = ${table.rootId}`
      ),
    // One second look per source job, whatever overlaps (SLK3), as a chain's leg is one task.
    uniqueIndex("background_tasks_second_look_uidx")
      .on(table.originTurnKey)
      .where(
        sql`${table.originTurnKey} LIKE 'second-look:%' AND ${table.id} = ${table.rootId}`
      ),
    // The queued looks, per person, oldest first (SLK4).
    index("background_tasks_second_look_queue_idx")
      .on(table.subjectHash)
      .where(sql`(${table.secondLook} ->> 'state') IN ('queued', 'decided')`),
    index("background_tasks_retire_idx")
      .on(table.finishedAt)
      .where(
        sql`${table.finishedAt} IS NOT NULL AND ${table.sessionRetired} = false AND ${table.sessionId} IS NOT NULL`
      ),
  ]
);

/**
 * What the system saw a worker do. It is written by us as a tool runs and never by the worker, and
 * this is what the judge reads. It holds words, so it goes with its task, and it goes as soon as the
 * task has ended and been told. A worker's own state cannot hold it, because a child's is not
 * shared and a sweep picking up a dead worker's result cannot read a session's.
 */
export const taskEvidence = pgTable(
  "task_evidence",
  {
    taskId: uuid("task_id")
      .notNull()
      .references(() => backgroundTasks.id, { onDelete: "cascade" }),
    id: text("id").notNull(),
    kind: text("kind").notNull(),
    source: text("source").notNull(),
    url: text("url"),
    text: text("text").notNull(),
    action: text("action").$type<RailAction>(),
    /**
     * The addresses a web search listed, from the search's own list of results, in its order
     * (CBK21): never read back out of `text`, which holds the query as written. Only a search has it.
     */
    listed: jsonb("listed").$type<readonly string[]>(),
    /**
     * The decision layer's chance that this read instructs whoever reads it (RSA85), asked once at
     * most and kept here, so a retake, a delivery or a second check never asks again. Null: never
     * asked, or a read of ours that has no verdict.
     */
    steers: real("steers"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.taskId, table.id] })]
);
