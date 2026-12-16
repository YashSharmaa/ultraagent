/**
 * The worker's side of the record. What a tool saw goes here as evidence, written by us as it runs
 * and never by the worker, and every step a worker takes is asked for here first, because that is
 * the one place a limit can hold whatever a model does. A stop on the way out reaches its turn at
 * the next step, and a cancel reaches a model call in flight through the session itself.
 */
import type { SessionContext } from "eve/context";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { backgroundReads, costLimits } from "@config/settings";
import { ownEntry } from "@core/control-plane/decide";
import { asksForSiteWork } from "@core/browser/loop";
import { hostOfAddress, siteOf } from "@core/browser/domains";
import {
  codeKind,
  finishTaskTool,
  handBackTools,
  taskKindSchema,
  workerKinds,
} from "@core/orchestration/kinds";
import { readParkedTool } from "@core/turn/tool-results";
import {
  codeOwedNotes,
  codeSendBack,
  handBackAskedIds,
  handBackOwed,
} from "@core/orchestration/hand-back";
import { decideStep } from "@core/orchestration/limits";
import type { StepDecision } from "@core/orchestration/limits";
import { evidenceIdOf } from "@core/orchestration/report";
import type { EvidenceKind, RailAction } from "@core/orchestration/report";
import { isOpenTask } from "@core/orchestration/task";
import { scanForCards } from "@core/safety/card-guard";
import { judgeAddress } from "@core/safety/provenance";
import {
  hostsNamedIn,
  normalizeHost,
  sharesAWord,
} from "@core/safety/untrusted";
import { db } from "@db";
import { errandOfSource } from "@db/services/errands";
import { promptsFor } from "@agent/lib/registry/call";
import {
  failedRunLine,
  noNetworkLine,
  stoppedLines,
  unreadReplyLine,
} from "@agent/subagents/code-agent/lib/stopped";
import type { PageLink } from "@core/ports/page-read";
import {
  encodeReadEntry,
  exactReadAddress,
  isSameSiteHop,
  linkEntries,
  matchRead,
  readEntriesOf,
  landingEntry,
  searchEntry,
} from "@core/research/read-set";
import type { ReadRequest } from "@core/research/read-set";
import {
  addReadableAddresses,
  beginWorkerStep,
  evidenceOfTask,
  noteTaskProgress,
  readTask,
  releaseTaskSearches,
  reserveTaskSearches,
  saveEvidence,
  cancelOpenTasksOfConversations,
} from "@db/services/tasks";
import {
  noteScheduledRunRead,
  scheduledRunReads,
} from "@db/services/scheduled-agent-run-reads";
import { subjectHash } from "../messaging/subject";
import { scheduledRunIdentity } from "../schedules/identity";
import { logFailure, traceMetric } from "../messaging/trace";
import { skillsFor } from "../turn-tools";
import { creditIfCutByOutage } from "./recovery";
import { workerRoomNow, workerWrapUpMs } from "./room";
import { taskWorkerIdentity } from "./identity";
import type { TaskWorkerIdentity } from "./identity";
import { stopWorker } from "./outcome";
import { noteTaskEnded } from "./terminal";
import {
  crisisHeldForAnyAccountHere,
  crisisHeldHere,
} from "../messaging/crisis-hold";
import {
  accountsOfPersonAt,
  crisisUntilOfPersonAt,
} from "@db/services/proactive";

type SessionAuth = SessionContext["session"]["auth"];

/** A worker's step was refused. It carries no retry signal, so the framework does not try again. */
class TaskStoppedError extends Error {
  constructor(reason: string) {
    super(`This task has stopped (${reason}).`);
    this.name = "TaskStoppedError";
  }
}

export interface WorkerStep {
  /** What this call may hold on the wire: the same on every step, so its prefix stays cached. */
  readonly onlyTools: readonly string[];
  /**
   * Near a limit, the hand-back alone may be called, every other tool still described on the wire
   * (decision LQC4). Undefined on a step that goes on as it likes.
   */
  readonly stepTools?: readonly string[] | undefined;
  /** Epoch ms. Adapters stop retrying past it. */
  readonly deadlineAt: number;
  /** The conversation the door wrote its record of this worker's messages under (PRG261). */
  readonly ledger: { readonly conversationId: string };
}

/** What a kind's first call is likely to cost, before it is measured (CC8). */
function firstStepOf(kind: string) {
  const parsed = taskKindSchema.safeParse(kind);
  return parsed.success ? workerKinds[parsed.data].firstStepMicros : undefined;
}

/**
 * The framework asks this before every model call a worker makes. Over a limit it ends there, with
 * an honest line. Near one the worker's tools come off the call but for the one that hands back
 * what it has, because most of an answer beats an apology.
 */
export async function beforeWorkerStep(
  identity: TaskWorkerIdentity
): Promise<WorkerStep> {
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, identity.market);
  await productionComposition.meter.flush();
  // A step the framework re-runs after an outage gets the outage's time back first (NL1).
  await creditIfCutByOutage(identity.taskId).catch((cause: unknown) => {
    logFailure("outage credit", cause);
  });
  const now = Date.now();
  const task = await beginWorkerStep(db, {
    taskId: identity.taskId,
    unknownCallMicros:
      market?.spend?.unknownCallMicros ?? costLimits.unknownCallMicros,
    now,
    // A superseded try's step is not counted (OR-RESUME-RECORDS (e)).
    attempt: identity.attempt,
  });
  if (
    !task ||
    !isOpenTask(task.status) ||
    // Back in the queue under it: paused (decision ER5), or taken up again by a later try.
    task.status === "queued" ||
    task.attempts !== identity.attempt
  ) {
    if (task && isOpenTask(task.status)) noteFenced(identity);
    // A later try has this now, or it has ended. Nothing goes on on the strength of an old session.
    throw new TaskStoppedError(task?.status ?? "gone");
  }
  // A crisis pause on any chat of theirs ends a job its own cancel could not end, at its next
  // step, so no work runs on through the pause when both of the crisis path's cancels failed
  // (A2B4). A pause this process holds because it could not be written counts as well.
  const crisisUntil = Math.max(
    (await crisisUntilOfPersonAt(db, task.conversationId)) ?? 0,
    crisisHeldHere(
      task.conversationId,
      now,
      crisisHeldForAnyAccountHere()
        ? await accountsOfPersonAt(db, task.conversationId)
        : []
    ) ?? 0
  );
  if (crisisUntil > now) {
    // The cancel the crisis path could not make, made again here: every open job of the chat.
    const ended = await cancelOpenTasksOfConversations(db, {
      conversationIds: [task.conversationId],
      reason: "crisis",
      now,
    });
    for (const one of ended) noteTaskEnded(one);
    throw new TaskStoppedError("crisis");
  }
  const decision: StepDecision = decideStep({
    now,
    // It was just counted, and this is the step it was counted for.
    stepsUsed: task.stepsUsed - 1,
    stepLimit: task.stepLimit,
    deadlineAt: task.deadlineAt.getTime(),
    spentMicros: task.spentMicros,
    budgetMicros: task.budgetMicros,
    stepMarginMicros: market?.tasks.stepMarginMicros ?? 0,
    // Before its first call is measured, the kind's own estimate prices it (CC8).
    firstStepMicros: firstStepOf(task.kind),
    // And after it, the last step's cost where that is more than the average (OJ-3).
    lastStepMicros: "lastStepMicros" in task ? task.lastStepMicros : undefined,
    wrapUpMs: workerWrapUpMs,
    // A shopping hand-back is a card, a photo and `finish_task`, a call each, and what is made
    // already is not owed again (SC11). Every other kind owes `finish_task` alone.
    handBackCalls:
      task.kind === "shopping"
        ? handBackOwed({
            kind: task.kind,
            granted: identity.grantedTools,
            evidence: await evidenceOfTask(db, task.id),
          }).calls
        : 1,
  });
  if (decision.action === "stop") {
    await stopWorker(task, "failed", decision.reason);
    throw new TaskStoppedError(decision.reason);
  }
  return {
    // A worker can read on in a long result it was handed, whatever it was granted. The list is
    // the same on every step, near a limit too, so the tools that go before the conversation never
    // change the prompt's cached prefix (LQC4): the live job of 2026-12-02 lost its cache on the
    // step whose list was cut, and that one call cost 108,204 micros of its 253,614.
    onlyTools: [
      ...identity.grantedTools,
      // The design skills, for a worker that makes a file, as its grant holds them (FDX2).
      ...skillsFor(identity.grantedTools),
      readParkedTool,
    ],
    // Near a limit it may call only what hands back what it found: `finish_task`, and the card and
    // the photo where it holds them, so a shopping answer still ends in pictures (decision SC6).
    stepTools:
      decision.action === "wrap_up"
        ? [
            finishTaskTool,
            ...identity.grantedTools.filter(
              (tool) => tool !== finishTaskTool && handBackTools.has(tool)
            ),
          ]
        : undefined,
    deadlineAt: task.deadlineAt.getTime(),
    ledger: { conversationId: task.conversationId },
  };
}

interface ToolContext {
  readonly session: Pick<SessionContext["session"], "auth">;
  readonly callId?: string | undefined;
}

export interface EvidenceInput {
  readonly kind: EvidenceKind;
  /** The tool or the rail writing this. */
  readonly source: string;
  readonly url?: string | undefined;
  readonly text: string;
  /** What a rail proved it did. Only a receipt has this, and only a rail writes one. */
  readonly action?: RailAction | undefined;
  /** When there is no call to name it after, as for a rail's callback. */
  readonly id?: string | undefined;
  /** A web search's listed addresses, from its own results (CBK21). */
  readonly listed?: readonly string[] | undefined;
  /**
   * Set only to 1, for a page the screen's second reading let words of through (SRH25, L3): the
   * exit check and the judge count it a read whose words steer (RSA81, RSA85), and no steering
   * question is asked of it. Unset, its chance is asked as before.
   */
  readonly steers?: 1 | undefined;
}

/**
 * The sites a worker's job leaves out (SCP3): a held document's remake was asked for without the
 * page it rested on, so its errand's plan names that site (`leftOut`). Empty for any other job. A
 * read of the plan that fails throws, so nothing of a left-out site is recorded on a guess.
 */
export async function leftOutSitesOf(
  auth: ToolContext["session"]["auth"]
): Promise<ReadonlySet<string>> {
  const identity = taskWorkerIdentity(auth);
  if (!identity) return new Set();
  const errand = await errandOfSource(db, {
    kind: "job",
    sourceId: identity.rootId,
  });
  return new Set(errand?.plan?.leftOut ?? []);
}

/** Whether an address is on a site the job leaves out (SCP3). */
export function onLeftOutSite(
  url: string | undefined,
  leftOut: ReadonlySet<string>
) {
  if (url === undefined || leftOut.size === 0) return false;
  const host = hostOfAddress(url);
  return host !== undefined && leftOut.has(siteOf(host));
}

/**
 * A record of something done, not read (SCP3's cold check): a press's own record before it goes,
 * a stage, a receipt or a refusal. What stops a second press and what offers a redo read these
 * (NL2, TF25), so they are kept whatever site they were on.
 */
const recordsAnAct = (evidence: EvidenceInput) =>
  evidence.action !== undefined ||
  evidence.kind === "stage" ||
  evidence.kind === "receipt" ||
  evidence.kind === "refused" ||
  (evidence.kind === "tool_result" && evidence.source === "browser_act");

/**
 * Write down what the system just saw, for the judge. It says which piece of evidence this is, for
 * a tool to hand back beside its result, and undefined outside a worker. A worker cites that id,
 * and an id nobody wrote fails with no model asked.
 */
export async function recordEvidence(
  context: ToolContext,
  evidence: EvidenceInput
): Promise<string | undefined> {
  const identity = taskWorkerIdentity(context.session.auth);
  if (!identity) return undefined;
  // A remake that leaves a site out records nothing read from it (SCP3): nothing it sends can rest
  // on that page, whatever its worker opened. A record of an act there is kept (`recordsAnAct`).
  const leftOut = await leftOutSitesOf(context.session.auth);
  if (onLeftOutSite(evidence.url, leftOut) && !recordsAnAct(evidence)) {
    return undefined;
  }
  const listed = evidence.listed?.filter(
    (address) => !onLeftOutSite(address, leftOut)
  );
  const id =
    evidence.id ??
    evidenceIdOf(context.callId ?? `${evidence.source}:${evidence.text}`);
  const written = await saveEvidence(db, {
    taskId: identity.taskId,
    // A superseded try's reading is not written (OR-RESUME-RECORDS (e)).
    attempt: identity.attempt,
    items: [
      {
        id,
        kind: evidence.kind,
        source: evidence.source,
        url: evidence.url,
        text: scanForCards(evidence.text).scrubbed,
        action: evidence.action,
        listed,
        steers: evidence.steers,
      },
    ],
  });
  if (!written) {
    noteFenced(identity);
    return undefined;
  }
  return id;
}

/** Our own lines for a code run that stopped, was held or failed (HX44): never a model's words. */
const ownStopLines: ReadonlySet<string> = new Set([
  ...Object.values(stoppedLines),
  unreadReplyLine,
  failedRunLine,
  // A job whose work needed the network, which its machine never has (PPR6).
  noNetworkLine,
]);

/**
 * What a code job's relay is told when its hand-back is sent back (QC2, RPL30): `sendBackFor`, the
 * one place each kind's debt is read, says what it owes, a reply of `run_code`'s while none has come
 * back, or once a run on its machine where the reply came back with claims and nothing ran there,
 * and only while a go and its hand-back can be paid for and run (LQC9, LQC10). The cold check's S04
 * relay handed back while the code agent was still at work, after QC2's one send-back had been
 * spent, and the person read "couldn't back up anything" with their CSV attached. Undefined lets it
 * hand back; it never throws.
 */
export async function codeOwedNote(
  context: ToolContext,
  settled:
    | {
        readonly claims: readonly unknown[];
        readonly could_not_check: readonly string[];
      }
    | undefined
): Promise<string | undefined> {
  const identity = taskWorkerIdentity(context.session.auth);
  if (identity?.kind !== codeKind) return undefined;
  try {
    const task = await readTask(db, identity.taskId);
    if (!task) return undefined;
    const evidence = await evidenceOfTask(db, identity.taskId);
    const owed = codeSendBack({
      kind: task.kind,
      granted: identity.grantedTools,
      evidence,
      room: await workerRoomNow(task),
      settled:
        settled === undefined
          ? undefined
          : {
              // Our own line for a stopped or held run, or no word at all, which a failed run
              // leaves (`failedCompletion`): never a model's (HX44).
              ownStop:
                (settled.claims.length === 0 &&
                  settled.could_not_check.length === 0) ||
                settled.could_not_check.some((gap) => ownStopLines.has(gap)),
            },
    });
    if (owed === undefined) return undefined;
    // Once for a run on its machine, by its mark on the record: a mark that cannot be written
    // leaves the hand-back to be taken.
    if (owed === "run") {
      const marked = await recordEvidence(context, {
        kind: "tool_result",
        source: "finish_task",
        id: handBackAskedIds.run,
        text: "The hand-back was sent back once to run its code on its machine.",
      });
      if (marked === undefined) return undefined;
    }
    // Its own view, or the deployed seeds where the registry cannot be read (PRG47).
    const prompts = await promptsFor({ taskId: task.id, market: task.market });
    return prompts.text(codeOwedNotes[owed]).text;
  } catch (cause) {
    logFailure("code hand-back owed", cause);
    return undefined;
  }
}

/** A superseded try's write that did nothing, counted by kind (`task.fenced`, OR-INSTRUMENTS). */
export function noteFenced(identity: TaskWorkerIdentity) {
  traceMetric(
    "task.fenced",
    1,
    identity.kind === undefined
      ? { market: identity.market }
      : { market: identity.market, kind: identity.kind }
  );
}

/**
 * A worker's child, such as its browser, did something, so the worker is alive. Its own session
 * is waiting on the child the whole time, and without this a long browser job read as a dead
 * worker at 10 minutes against a 15 minute deadline (decision BK12).
 */
export async function noteChildProgress(auth: SessionAuth, now = Date.now()) {
  const identity = taskWorkerIdentity(auth);
  if (!identity) return false;
  await noteTaskProgress(db, { taskId: identity.taskId, now });
  return true;
}

/**
 * A routine's run, which reads as a worker does: nobody can be asked while it runs, so it reads what
 * its own search listed, the links on those pages by ref, and what its own prompt names, and nothing
 * else (decision FC2). Undefined outside one.
 */
function scheduledRunOf(auth: SessionAuth) {
  return scheduledRunIdentity(auth);
}

/** Work that has read something, for what a person is told and for whoever it reaches next. */
export async function noteWorkerRead(
  auth: SessionAuth,
  sources: number
): Promise<boolean> {
  const identity = taskWorkerIdentity(auth);
  if (!identity) {
    const run = scheduledRunOf(auth);
    if (!run) return false;
    // Its reading reaches the next run through its state, and the chat through its report (FC3).
    await noteScheduledRunRead(run.runId);
    return true;
  }
  await noteTaskProgress(db, {
    taskId: identity.taskId,
    now: Date.now(),
    tainted: true,
    sourcesRead: sources,
  });
  return true;
}

function addressHash(url: string) {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return subjectHash("task-url", parsed.href).slice(0, 24);
  } catch {
    return undefined;
  }
}

/**
 * What a search listed can be read next, by its ref (`readRefOf`, the same for the same address
 * every time), at exactly the address it listed, query and all.
 */
export async function noteWorkerSearch(
  auth: SessionAuth,
  listed: readonly string[]
) {
  const identity = taskWorkerIdentity(auth);
  const entries = listed.flatMap((url) => searchEntry(url) ?? []);
  if (!identity) {
    const run = scheduledRunOf(auth);
    if (!run) return false;
    await noteScheduledRunRead(run.runId, entries.map(encodeReadEntry));
    return true;
  }
  await addReadableAddresses(db, {
    taskId: identity.taskId,
    hashes: entries.map(encodeReadEntry),
  });
  await noteTaskProgress(db, {
    taskId: identity.taskId,
    now: Date.now(),
    tainted: true,
    sourcesRead: 0,
  });
  return true;
}

/**
 * The links a page this worker just read carries, one step on from it, by ref. Nothing from a
 * page that was itself a link, so a page cannot lead a worker on page after page.
 */
export async function noteWorkerLinks(
  auth: SessionAuth,
  page: { readonly url: string; readonly depth: 0 | 1 },
  links: readonly PageLink[]
) {
  if (page.depth >= 1 || links.length === 0) return [];
  const identity = taskWorkerIdentity(auth);
  if (!identity) {
    const run = scheduledRunOf(auth);
    if (!run) return [];
    const reads = await scheduledRunReads(run.runId);
    if (!reads) return [];
    const found = linkEntries({
      page,
      links,
      held: readEntriesOf(reads.readableAddresses),
    });
    await noteScheduledRunRead(run.runId, found.map(encodeReadEntry));
    return found;
  }
  const task = await readTask(db, identity.taskId);
  if (!task) return [];
  const added = linkEntries({
    page,
    links,
    held: readEntriesOf(task.readableAddresses),
  });
  await addReadableAddresses(db, {
    taskId: identity.taskId,
    hashes: added.map(encodeReadEntry),
  });
  return added;
}

const hostOfUrl = z
  .url()
  .transform((url) => normalizeHost(new URL(url).hostname));

/** Where a worker's read goes, and how deep it is, or why it does not go. */
export type WorkerReadTarget =
  | { readonly go: true; readonly url: string; readonly depth: 0 | 1 }
  | {
      readonly go: false;
      readonly why: "unknown_ref" | "ambiguous_ref" | "not_listed" | "no_task";
      /** The address a model typed is on a host a listing has, at an address it does not. */
      readonly nearListed?: boolean;
    };

/** What one worker's or routine run's reads are decided from. */
interface ReadScope {
  /** Its read set, as `core/research/read-set.ts` writes it (and older hashed addresses). */
  readonly readable: readonly string[];
  /**
   * The hosts named for it: those the person typed, or those its routine's own words name. None for
   * an app's errand (AGB-p3-4).
   */
  readonly named: ReadonlySet<string>;
  /** The words they gave it, for an address written there in full; empty for an app's errand. */
  readonly own: string;
}

/** A worker's or a routine run's scope; `gone` once its row has; undefined outside either. */
async function readScopeOf(
  auth: SessionAuth
): Promise<ReadScope | "gone" | undefined> {
  const identity = taskWorkerIdentity(auth);
  if (identity) {
    const task = await readTask(db, identity.taskId);
    if (!task) return "gone";
    return {
      readable: task.readableAddresses,
      named: new Set(task.vouchedHosts.map(normalizeHost)),
      own: task.request,
    };
  }
  const run = scheduledRunOf(auth);
  if (!run) return undefined;
  const reads = await scheduledRunReads(run.runId);
  if (!reads) return "gone";
  // An app's errand names no host and writes no address of theirs: only what its search listed.
  return {
    readable: reads.readableAddresses,
    named: new Set(hostsNamedIn(reads.ownWords)),
    own: reads.ownWords,
  };
}

/**
 * Whether an address on a host named for this work goes, with nobody to ask: the host itself, that
 * host with one short piece on it (a page number), or an address written in full in their own
 * words, or that address paged on, by the interactive gate's own rule (`judgeAddress`). Never any
 * path on a named host: a model puts a door code in a path as easily as in a query, and that path
 * carried about 11,974 bits a fetch (the kernel law, decisions SG5 and FC2).
 */
function namedAddressGoes(url: string, scope: ReadScope) {
  const host = hostOfUrl.safeParse(url);
  if (!host.success || !scope.named.has(host.data)) return false;
  // Judged as its host is named: a trailing dot or capitals carry nothing a host's own name does not.
  const asNamed = new URL(url);
  asNamed.hostname = host.data;
  return judgeAddress(asNamed.href, {
    own: scope.own,
    alsoTheirs: "",
    read: { forwarded: "", heard: "", inRead: () => false, unseen: false },
    inAddressRead: () => false,
    saidYes: () => false,
    issued: () => false,
    inTheirRecords: () => false,
    wroteWhatWasRead: () => false,
    listed: () => false,
    hostVouched: (vouched) => scope.named.has(vouched),
    hostHeardOf: (heard) => scope.named.has(heard),
    now: Date.now(),
    zone: undefined,
  }).theirs;
}

/**
 * Whether a worker may open an address it typed on an official government or regulator host (W22,
 * ruling R9), with nobody to ask: a host on `backgroundReads.officialHosts` or a name beneath one,
 * over https on the default port, with no login, no query string (not even an empty one) and a
 * path no longer than the cap. Read-only by what a read is: one GET of the page. A model can put
 * words in the path, and they reach only that government's own server, not a site a stranger runs.
 * It is read as a leaf (depth 1), so none of its links become readable from it (decision SX16).
 */
function officialAddressGoes(url: string) {
  const exact = exactReadAddress(url);
  if (exact === undefined || exact.includes("?")) return false;
  const address = new URL(exact);
  if (address.protocol !== "https:" || address.port !== "") return false;
  if (address.pathname.length > backgroundReads.officialPathChars) return false;
  const host = normalizeHost(address.hostname);
  return backgroundReads.officialHosts.some(
    (official) => host === official || host.endsWith(`.${official}`)
  );
}

/**
 * Whether this address is one the worker's own search listed, as listed: a hop the server wrote
 * from there carries nothing a model put in it, wherever it goes (W22, ruling R9). A link a page
 * carried does not count, and nor does where such a hop landed (decision SX18).
 */
function listedBySearch(
  entries: ReturnType<typeof readEntriesOf>,
  url: string
) {
  const match = matchRead(entries, { url });
  return match.kind === "entry" && match.entry.via === "search";
}

/**
 * What a worker's `web_fetch` reads. A ref is its own entry's address. An address is the entry it
 * matches, and then the entry's own address goes and not the typed one, or an address on a named
 * host by the rule above. Anything else does not go: a link in a page's words, an address from
 * memory, one a search listed with a door code added to it, a path a model made up on a named host.
 * A routine's run reads by the same rules (FC2).
 */
export async function workerReadTarget(
  auth: SessionAuth,
  request: ReadRequest
): Promise<WorkerReadTarget | undefined> {
  const scope = await readScopeOf(auth);
  if (scope === undefined) return undefined;
  if (scope === "gone") return { go: false, why: "no_task" };
  const entries = readEntriesOf(scope.readable);
  const match = matchRead(entries, request);
  if (match.kind === "entry") {
    return { go: true, url: match.entry.url, depth: match.entry.depth };
  }
  if (request.ref === undefined && request.url !== undefined) {
    const host = hostOfUrl.safeParse(request.url);
    const exact = exactReadAddress(request.url);
    if (host.success && exact !== undefined) {
      if (namedAddressGoes(exact, scope)) {
        return { go: true, url: exact, depth: 0 };
      }
      const hash = addressHash(exact);
      if (hash !== undefined && scope.readable.includes(hash)) {
        return { go: true, url: exact, depth: 0 };
      }
      // A page typed on an official host is a leaf: its links are not noted for a next step, so
      // one off-site, with a query, never becomes readable from it (ruling R9, decision SX16).
      if (officialAddressGoes(exact)) {
        return { go: true, url: exact, depth: 1 };
      }
      return {
        go: false,
        why: "not_listed",
        nearListed:
          scope.named.has(host.data) ||
          entries.some(
            (entry) => hostOfUrl.safeParse(entry.url).data === host.data
          ),
      };
    }
  }
  return { go: false, why: match.kind };
}

/**
 * What a worker may open. It has nobody to ask, so a place nobody vouched for is simply not read:
 * an address on a host the person named by the rule above, an address in its read set (its own
 * search's results, and links on a page it read from those, by the rules in
 * `core/research/read-set.ts`), a redirect that stays on the site of the hop before it or that
 * leaves an address its search listed, or a page it typed on an official host (W22, ruling R9).
 * What it was told to read has to have come from them too. A routine's run is held to the same
 * (FC2).
 */
export async function workerMayRead(
  auth: SessionAuth,
  url: string,
  from?: string
): Promise<boolean | undefined> {
  const scope = await readScopeOf(auth);
  if (scope === undefined) return undefined;
  if (scope === "gone") return false;
  const host = hostOfUrl.safeParse(url);
  if (!host.success || exactReadAddress(url) === undefined) return false;
  // The server wrote where a redirect goes, and on its own site that carries nothing new out.
  if (from !== undefined && isSameSiteHop(from, url)) return true;
  const entries = readEntriesOf(scope.readable);
  // From an address the search itself listed, exactly as listed, the server's hop carries nothing
  // a model wrote either, to whichever site it goes: a bank's old address moved to its new one
  // (W22, ruling R9). The site table still judges every hop (`heldToTheTable`).
  if (from !== undefined && listedBySearch(entries, from)) return true;
  if (namedAddressGoes(url, scope)) return true;
  if (officialAddressGoes(url)) return true;
  if (matchRead(entries, { url }).kind === "entry") {
    return true;
  }
  const hash = addressHash(url);
  return hash !== undefined && scope.readable.includes(hash);
}

/**
 * Where a read from an address the search listed landed after the server's hops, kept as a leaf so
 * the worker can open it again and cite it by its ref (W22, ruling R9). A landing is not a search
 * listing: none of its links, nor a hop from it, is followed (decision SX18). Nothing is kept for a
 * read that did not start at a search's listing, or that landed where it started.
 */
export async function noteWorkerLanding(
  auth: SessionAuth,
  read: { readonly from: string; readonly landed: string }
) {
  const scope = await readScopeOf(auth);
  if (scope === undefined || scope === "gone") return false;
  const entries = readEntriesOf(scope.readable);
  if (!listedBySearch(entries, read.from)) return false;
  const landing = landingEntry(read.landed);
  if (landing === undefined) return false;
  if (matchRead(entries, { url: landing.url }).kind === "entry") return false;
  const identity = taskWorkerIdentity(auth);
  if (!identity) {
    const run = scheduledRunOf(auth);
    if (!run) return false;
    await noteScheduledRunRead(run.runId, [encodeReadEntry(landing)]);
    return true;
  }
  await addReadableAddresses(db, {
    taskId: identity.taskId,
    hashes: [encodeReadEntry(landing)],
  });
  return true;
}

/** Under the task's lock, which of these searches go: `plan` sees what it was served before. */
export async function reserveWorkerSearches(
  auth: SessionAuth,
  plan: (servedBefore: readonly string[], cap: number) => readonly string[]
) {
  const identity = taskWorkerIdentity(auth);
  if (!identity) return undefined;
  return reserveTaskSearches(db, identity.taskId, plan);
}

/** These failed, so they were not served and may be asked again. */
export async function releaseWorkerSearches(
  auth: SessionAuth,
  keys: readonly string[]
) {
  const identity = taskWorkerIdentity(auth);
  if (!identity) return;
  await releaseTaskSearches(db, { taskId: identity.taskId, keys });
}

/**
 * A worker that has read something has someone to ask about opening a browser: its coordinator.
 * Not when what the person asked for, in their own words, was itself work on a site, such as a
 * flight taken as far as payment, and the browser's task shares a word with it: then the browser
 * is what they asked for, and every press that commits still waits for their yes bound to the
 * site, the button and the total (decision RC3). A task line with nothing of theirs still asks.
 */
export async function workerNeedsAskingForBrowser(
  auth: SessionAuth,
  taskLine?: string
) {
  const identity = taskWorkerIdentity(auth);
  // A routine's run has nobody to answer for it while it runs, so a browser start asks, and the
  // question reaches them as their routine's (FC1, FC4).
  if (!identity) return scheduledRunOf(auth) === undefined ? undefined : true;
  const task = await readTask(db, identity.taskId);
  if (task?.tainted !== true) return false;
  return !(
    taskLine !== undefined &&
    asksForSiteWork(task.request) &&
    sharesAWord(taskLine, task.request)
  );
}
