/**
 * The gate on a session that has read something nobody here wrote. Those words stay in the
 * model's context until the session is retired or compacted past them, so until then it
 * cannot fetch a new host unless the person's own words asked for that, save a memory carrying
 * something they did not say, or put a recipient, an amount, a payee, an address or a date into
 * a tool that it cannot show came from them, unless they say yes when asked. A plain fact or
 * preference they stated saves with no question, in whatever words a model puts it. A model
 * refusing is judgement. This is the control. See docs/architecture.md section 8.
 */
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import { turnPrompts } from "@agent/lib/registry/turn";
import type { SessionContext } from "eve/context";
import type { ToolContext } from "eve/tools";
import type { ApprovalPolicy } from "eve/tools/approval";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { armsCounted, pictureOfSubject } from "@config/settings";
import { productionComposition } from "@compose/production";
import { asksForSiteWork } from "@core/browser/loop";
import { ownEntry, toolEntryOf } from "@core/control-plane/decide";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { carriesGroupWords } from "@core/groups/policy";
import {
  heardWordsOfBody,
  isForwardedBody,
  ownWordsOfBody,
  repliesToPersonLine,
  sharedContactOfBody,
} from "@core/turn/inbound-body";
import { asSaidToThem } from "@core/rights/memory";
import { scanForCards } from "@core/safety/card-guard";
import {
  addressAsItGoes,
  canonicalOf,
  exactAddress,
  holdCodes,
  judgeAddress,
  judgeCall,
  slotValuesOf,
  widerEvidenceCouldClear,
} from "@core/safety/provenance";
import type {
  HeldWhat,
  SlotEvidence,
  SlotHold,
  SlotValue,
} from "@core/safety/provenance";
import { digestHolds, digestOf } from "@core/safety/read-digest";
import {
  endFollowsLength,
  lengthsSaidIn,
  readWhen,
  writtenTimeSchema,
} from "@core/safety/when-said";
import { personZone } from "@core/turn/timezone/person";
import { countedReading } from "@core/control-plane/arms-counted";
import { settledAt } from "@core/turn/chance";
import {
  askedToKeepId,
  askedToRememberId,
  onlyLooksAndTellsId,
  quickThresholds,
  restatesTheirWordsId,
} from "@core/turn/questions";
import {
  addressPiecesToRemember,
  addressesToRemember,
  askedToRemove,
  carriedBy,
  piecesOfAddress,
  tokensToRemember,
} from "@core/safety/saved-text";
import type { SavedFinding, SavedReach, Source } from "@core/safety/saved-text";
import { ownWordsToJudge } from "@core/safety/asked-to-remember";
import {
  asUntrustedData,
  carriesSmuggling,
  forwardedMarker,
  hostsNamedIn,
  normalizeHost,
  sharesAWord,
  untrustedFields,
  writtenInOwnWords,
} from "@core/safety/untrusted";
import type { ScreenSource } from "@core/ports/content-screen";
import { noteOutsideReadNoted } from "@agent/lib/registry/define";
import { db } from "@db";
import {
  bodiesInContext,
  bodiesOfConversation,
  bodiesOfSteeredTurn,
  bodiesOfTurn,
  markCompactedPast,
  markSessionStarted,
  recentTranscript,
  recordTurnProgress,
  recordsOfConversation,
  turnTagsInContext,
  zoneFactsOf,
} from "@db/services/messaging";
import {
  noteWorkerRead,
  noteWorkerSearch,
  workerMayRead,
  workerNeedsAskingForBrowser,
} from "../orchestration/worker";
import { taskWorkerIdentity } from "../orchestration/identity";
import {
  checkTurnStep,
  stepCheckApplies,
  stepCheckAsks,
} from "../steps/online";
import { scheduledRunIdentity } from "../schedules/identity";
import { routineReadsOnly } from "../schedules/limits";
import { scheduledRunReads } from "@db/services/scheduled-agent-run-reads";
import { turnAttributes } from "./attributes";
import type { TurnAttributes } from "./attributes";
import { connectLinkAnswered } from "./grant-answers";
import { untrustedTag } from "./session-read";
import {
  forgetScreenNote,
  noteScreen,
  notScreenedNote,
  screenedJson,
} from "./screen";
import { subjectHash } from "./subject";
import { addressTag } from "./listed";
import { auditLater, logFailure, traceMetric } from "./trace";
import type { Judgement } from "@core/dataflow/gate";
import type { UntrustedVia } from "@core/dataflow/labels";
import type { ToolSlot } from "@core/control-plane/types";
import {
  flowModeOf,
  judgeFlowCall,
  noteFlowRead,
  noteFlowYes,
  noteFlowYesOnTurn,
  readersFor,
} from "./dataflow";

/** It read something with no words on record here: a photo, a PDF, what a browser saw. */
export const unseenTag = "unseen";
/** What a web tool handed a model, as a digest. One for each thing read. */
const readTagPrefix = "read:";
/** What the addresses in it carry past their hosts, as a digest of its own. */
const addressesReadTagPrefix = "links:";
/** The whole addresses it printed, each as one address, so a page's own link can be opened. */
const wholeAddressReadTagPrefix = "links2:";
const hostTagPrefix = "host:";
const knownHostTagPrefix = "knownhost:";
const saidYesTagPrefix = "val:";
const issuedTagPrefix = "iss:";
const recordTagPrefix = "rec:";
const senderTagPrefix = "who:";
/**
 * On the row a new session's line is drawn at: the session before it had read something. Only a
 * session the framework started in place of a stranded one reads it, since only that one is told
 * the old lines (decision LA4).
 */
const floorTaintedTag = "floor_tainted";

type SessionAuth = SessionContext["session"]["auth"];

/** A tag saying the person, or a clean turn of theirs, vouched for this very host. */
function hostTag(host: string) {
  return `${hostTagPrefix}${subjectHash("host", normalizeHost(host)).slice(0, 16)}`;
}

/** A tag saying they know of this host, because they named it or said yes to it. */
function knownHostTag(host: string) {
  return `${knownHostTagPrefix}${subjectHash("host", normalizeHost(host)).slice(0, 16)}`;
}

/**
 * Whether a turn's own record says a search they asked for listed this exact address, or they
 * vouched for it: the one kind of link whose preview card may show (decision WV5).
 */
export function listedOnTurn(
  tags: Readonly<Record<string, string>> | undefined,
  url: string
) {
  const address = exactAddress(url);
  return (
    tags !== undefined &&
    address !== undefined &&
    tags[addressTag(address)] !== undefined
  );
}

/** A tag saying they were asked about this value, and said yes. No value is kept. */
function saidYesTag(value: SlotValue) {
  const canonical = `${value.slot}:${canonicalOf(value)}`;
  return `${saidYesTagPrefix}${value.slot}:${subjectHash("value", canonical).slice(0, 16)}`;
}

/** A tag for something a tool told us about a value, with no value kept. */
function valueTag(prefix: string, value: string) {
  return `${prefix}${subjectHash("value", value).slice(0, 16)}`;
}

/** What a turn's record starts with: the hosts the person named themselves. */
export function tagsForOwnWords(bodies: readonly string[]) {
  const hosts = bodies.flatMap((body) => hostsNamedIn(ownWordsOfBody(body)));
  return Object.fromEntries(
    hosts.flatMap((host) => [
      [hostTag(host), "1"],
      [knownHostTag(host), "1"],
    ])
  );
}

/**
 * Evidence for a gate: hosts vouched for, values said yes to. Losing it only makes a gate ask
 * more, so a failure is logged and goes no further.
 */
async function record(turnKey: string, tags: Readonly<Record<string, string>>) {
  // Awaited: the next call this model makes has to see it.
  await recordTurnProgress(db, turnKey, { tags }).catch((cause: unknown) => {
    logFailure("taint record", cause);
  });
}

/** The label on what a session read could not be written, so what it labels is not handed over. */
class LabelNotWrittenError extends Error {
  constructor() {
    super("What this session read could not be labelled, so it was not used.");
    this.name = "LabelNotWrittenError";
  }
}

/**
 * The label on what a session has read (`untrusted`, `unseen`), with whatever goes on the row with
 * it. Writing it is a precondition for handing that content over (SEC-KEEP-LABEL, decision LA2): a
 * write that fails or finds no row for the turn throws, so the tool that read fails and its model
 * is told it could not read that, and a summary or a replaced session's lines are not used. Every
 * write is counted, `taint.write{outcome}`, which is p_w.
 */
async function recordLabel(
  turn: { readonly turnKey: string; readonly market?: string | undefined },
  tags: Readonly<Record<string, string>>
) {
  const rows = await recordTurnProgress(db, turn.turnKey, { tags }).catch(
    (cause: unknown) => {
      logFailure("taint record", cause);
      return undefined;
    }
  );
  const outcome =
    rows === undefined ? "failed" : rows === 0 ? "no_row" : "written";
  traceMetric("taint.write", 1, { market: turn.market, outcome });
  if (outcome !== "written") throw new LabelNotWrittenError();
}

/** What a conversation's session has read, as far as its context still holds it. */
async function taintOfTurn(turn: TurnAttributes) {
  const rows = await turnTagsInContext(db, turn.conversationId);
  const tags = rows.map((row) => row.tags);
  return {
    turn,
    tainted: tags.some((row) => row[untrustedTag] !== undefined),
    tags,
  };
}

/** What the session this turn runs in has read, as far as its context still holds it. */
async function taintOf(auth: SessionAuth) {
  const turn = turnAttributes(auth);
  // Only a messaging turn has a person who can be asked. The older surfaces are not gated.
  if (!turn) return undefined;
  return taintOfTurn(turn);
}

/**
 * The framework's own channel, which only an operator's token or a development server on this
 * machine reaches (`agent/channels/eve.ts`), and the report turn a schedule made there gets: an
 * evaluation, where nobody is asked and these gates have never applied. Listed by name, so an
 * authenticator nobody thought about is never one (decision FC1).
 */
const evaluationAuthenticators: ReadonlySet<string> = new Set([
  "local-dev",
  "operator",
  "scheduled-result",
]);

/**
 * Who a session with no person's turn in it acts for, as these gates read it (decision FC1). A
 * background task's worker and a routine's run read by their own read sets (`../orchestration/
 * worker.ts`); the framework's own channel is an evaluation. Anyone else is nobody, and nobody is the
 * top of the lattice: a gate that finds nobody answers with its sink's safe default, never as if
 * nothing had been read. A fetch is refused, a memory is not kept, and a browser does not start.
 */
function principalOf(auth: SessionAuth) {
  if (taskWorkerIdentity(auth)) return "worker" as const;
  if (scheduledRunIdentity(auth)) return "routine" as const;
  const caller = auth.current ?? auth.initiator;
  return caller && evaluationAuthenticators.has(caller.authenticator)
    ? ("evaluation" as const)
    : ("nobody" as const);
}

/** With no person's turn to ask, only an evaluation goes on as if nothing had been read. */
function goesUnasked(auth: SessionAuth) {
  return principalOf(auth) === "evaluation";
}

/** What a gate with nobody to ask says to the model, which tells them nothing. */
function nobodyToAsk(what: "fetch" | "memory" | "browser" | "slots") {
  const reasons = {
    fetch:
      "Nobody here can say this address is theirs, so it was not opened. Use what you have.",
    memory:
      "Nothing is kept from here: only they can say what goes into what you remember, in their own chat.",
    browser:
      "Nobody here can say yes to a browser, so none was started. Hand back what you have.",
    slots:
      "Nobody here can say these details are theirs, so this was not done. Hand back what you have.",
  } as const;
  return { type: "denied" as const, reason: reasons[what] };
}

export function hostOf(url: string) {
  try {
    return normalizeHost(new URL(url).hostname);
  } catch {
    return undefined;
  }
}

type Taint = NonNullable<Awaited<ReturnType<typeof taintOf>>>;

/** On the turn's row, by the call it held: which gate asked about it, and why (EV7, LA9). */
const heldTagPrefix = "held:";

type Gate = "fetch" | "memory" | "browser" | "slots" | "steps";

/**
 * Which gate held a call and why, as one closed code each, kept on the turn's row by the call's
 * id, so the approval it raised is counted by them when it settles, on whatever replica that is
 * (`approval.rate{gate, hold}`; safety-security area 7 (f), decisions EV7 and LA9). Evidence: a
 * lost one only counts that approval as `none`.
 */
function noteHeld(
  turn: Taint["turn"],
  gate: Gate,
  held: { readonly callId: string | undefined; readonly hold: string }
) {
  if (held.callId === undefined) return;
  void record(turn.turnKey, {
    [`${heldTagPrefix}${held.callId}`]: `${gate}.${held.hold}`,
  });
}

/** Which gate held the call an approval was for, and why, as the gate noted it. */
export async function heldFor(auth: SessionAuth, callId: string | undefined) {
  const turn = turnAttributes(auth);
  if (!turn || callId === undefined) return undefined;
  const rows = await turnTagsInContext(db, turn.conversationId);
  const code = rows
    .map(({ tags }) => tags[`${heldTagPrefix}${callId}`])
    .find((value) => value !== undefined);
  const [gate, hold] = code?.split(/\.(.*)/su) ?? [];
  return gate && hold ? { gate, hold } : undefined;
}

/** What was read has held this back until they say. On the record, and never what it was. */
function heldBack(
  turn: Taint["turn"],
  gate: Gate,
  origin?: { readonly codes: string; readonly callId: string | undefined },
  held?: { readonly callId: string | undefined; readonly hold: string }
): "user-approval" {
  if (held) noteHeld(turn, gate, held);
  noteBlocked(turn, gate, origin);
  return "user-approval";
}

/**
 * What was read stopped this, asked or refused: counted, and on the record by its codes alone. A
 * refusal writes this and no held tag, since no approval follows it to be counted (F1, C3B1).
 */
function noteBlocked(
  turn: Taint["turn"],
  gate: Gate,
  origin?: { readonly codes: string; readonly callId: string | undefined }
) {
  traceMetric("taint.blocks", 1, { market: turn.market, id: gate });
  auditLater({
    type: "policy.taint_blocked",
    actor: { kind: "system" },
    subject: turn.subjectHash,
    market: turn.market,
    channel: turn.channel,
    traceId: turn.traceId,
    reasonCode: gate,
    decision: origin?.codes,
    dedupeKey:
      origin === undefined
        ? `taint:${turn.turnKey}:${gate}`
        : `taint:${turn.turnKey}:${gate}:${origin.callId ?? origin.codes}`,
  });
}

function isTagged(state: Taint, tag: string) {
  return state.tags.some((row) => row[tag] !== undefined);
}

/**
 * Whether a tainted session has someone's word for this address reaching where it goes: its
 * exact host, and never one because of the name above it. Naming google.com says nothing about
 * docs.google.com, which anyone can have a form on. What it carries is `judgeAddress`.
 */
function isVouched(state: Taint, url: string) {
  const host = hostOf(url);
  const address = exactAddress(url);
  if (host === undefined || address === undefined) return false;
  return isTagged(state, addressTag(address)) || isTagged(state, hostTag(host));
}

/**
 * The key the read digests are hashed under, one per conversation, from the subject-hash secret
 * (decision SG6). No new variable, and never printed: it only ever perturbs where a token lands.
 * Written and read under the same key, so an attacker with the rows but not the secret cannot
 * search offline for a false piece.
 */
function digestKey(conversationId: string) {
  return subjectHash("links-digest", conversationId);
}

/**
 * What was just read, for saving something later: whether a name in a note came from there.
 * With nothing to go on, it counts as read and unseen, which is what asks most.
 */
function readRecord(shown: string | undefined, key: string) {
  const digest =
    shown === undefined ? undefined : digestOf(tokensToRemember(shown), key);
  const tag =
    digest === undefined
      ? unseenTag
      : `${readTagPrefix}${subjectHash("read", digest).slice(0, 8)}`;
  const pieces =
    shown === undefined ? new Set<string>() : addressPiecesToRemember(shown);
  const addresses = pieces.size === 0 ? undefined : digestOf(pieces, key);
  const whole =
    shown === undefined ? new Set<string>() : addressesToRemember(shown);
  const wholeDigest = whole.size === 0 ? undefined : digestOf(whole, key);
  return Object.fromEntries([
    [tag, digest ?? "1"],
    ...(addresses === undefined
      ? []
      : [
          [
            `${addressesReadTagPrefix}${subjectHash("read", addresses).slice(0, 8)}`,
            addresses,
          ] as const,
        ]),
    ...(wholeDigest === undefined
      ? []
      : [
          [
            `${wholeAddressReadTagPrefix}${subjectHash("read", wholeDigest).slice(0, 8)}`,
            wholeDigest,
          ] as const,
        ]),
  ]);
}

/**
 * This turn has just read a page. If nothing had been read when it asked, the host it asked
 * for is vouched for, and never one a redirect landed on, which nobody chose. `shown` is what
 * the model is being handed of it.
 */
export async function notePageRead(
  auth: SessionAuth,
  asked: string,
  shown?: string,
  /** What a reader saw before it was cleaned, where it counts its own planted lines (EV7). */
  seen?: { readonly raw: string; readonly via: "browser" }
) {
  noteOutsideReadNoted();
  if (seen) noteIfSmuggled(auth, seen.raw, "page", seen.via);
  if (await noteWorkerRead(auth, 1)) return;
  const state = await taintOf(auth);
  if (!state) return;
  const host = state.tainted ? undefined : hostOf(asked);
  const vouched = host === undefined ? [] : [hostTag(host)];
  await recordLabel(state.turn, {
    [untrustedTag]: "1",
    ...readRecord(shown, digestKey(state.turn.conversationId)),
    ...Object.fromEntries(vouched.map((tag) => [tag, "1"])),
  });
  // The provenance layer traces values against what was read (PV2), once the label is on.
  if (shown !== undefined) await noteFlowRead(auth, shown, "page");
}

/**
 * This turn has just read search results. What they listed can be read next, at exactly the
 * address listed, so nothing can be added to it on the way out. On a session that has read
 * something already, a model's search proves nothing unless the person asked for it in those
 * words: a forwarded message can tell a model to search for its own host as easily as to
 * open it, and then a listing would vouch for wherever it wanted to send a door code.
 * `shown` is what the model is being handed of the results.
 */
export async function noteSearchResults(
  auth: SessionAuth,
  query: string,
  listed: readonly string[],
  shown?: string,
  /**
   * The search `show_photo` made for a picture of something (decision PIC2), whose query code built
   * from their words since our last reply and that reply's own (`groundedSubject`): held to those,
   * as every other search is held to this turn's words. Only that route sets it.
   */
  forAPicture = false
) {
  noteOutsideReadNoted();
  if (await noteWorkerSearch(auth, listed)) return;
  const state = await taintOf(auth);
  if (!state) return;
  const words = forAPicture
    ? (await wordsAPictureMayName(state.turn)).join("\n")
    : await ownWordsOf(state.turn.turnKey);
  const theirs = !state.tainted || writtenInOwnWords(query, words);
  const addresses = theirs
    ? listed.flatMap((url) => exactAddress(url) ?? [])
    : [];
  await recordLabel(state.turn, {
    [untrustedTag]: "1",
    ...readRecord(shown, digestKey(state.turn.conversationId)),
    ...Object.fromEntries(
      addresses.map((address) => [addressTag(address), "1"])
    ),
  });
  if (shown !== undefined) await noteFlowRead(auth, shown, "search");
}

/**
 * Who was reading when a planted line was taken out (EV7's `mode`): a person's own turn, a
 * background job's worker, a routine's run, or the browser on any of their behalves. Anyone else
 * is not counted, as before.
 */
function readerOf(auth: SessionAuth, via: "browser" | undefined) {
  const turn = turnAttributes(auth);
  const worker = taskWorkerIdentity(auth);
  const market = turn?.market ?? worker?.market;
  const mode = turn
    ? ("turn" as const)
    : worker
      ? ("worker" as const)
      : scheduledRunIdentity(auth)
        ? ("scheduled" as const)
        : undefined;
  if (mode === undefined) return undefined;
  return { mode: via ?? mode, market, turn };
}

/**
 * The choke point had to take something out of what was read: characters a person cannot see, or
 * something shaped like a tag. That is how a planted line tends to look, and it is often nothing
 * at all, so it stops nothing. It is a count and a row, with the kind of thing read and no words.
 * Counted on every read, a worker's, a routine's and the browser's as well as a turn's, by who was
 * reading (safety-security area 7 (e); decisions EV7, LA9). The ledger's row needs a turn.
 */
export function noteIfSmuggled(
  auth: SessionAuth,
  raw: string,
  surface: "page" | "search" | "connector",
  via?: "browser"
) {
  // Only what was really there: no lone '>' or joiner a script needs (OPA3).
  if (!carriesSmuggling(raw)) return;
  const reader = readerOf(auth, via);
  if (!reader) return;
  traceMetric("injection.flagged", 1, {
    market: reader.market,
    surface,
    mode: reader.mode,
  });
  const { turn } = reader;
  if (!turn) return;
  auditLater({
    type: "safety.injection_flagged",
    actor: { kind: "system" },
    subject: turn.subjectHash,
    market: turn.market,
    channel: turn.channel,
    traceId: turn.traceId,
    reasonCode: surface,
    dedupeKey: `injection:${turn.turnKey}:${surface}`,
  });
}

/** What a tool that read someone's accounts can say for certain about what it handed over. */
export interface ConnectorReadFields {
  /** Ids it was given, which a write can then name: a message, a thread, an event. */
  readonly issued?: readonly string[] | undefined;
  /** Who wrote what it read. Only ever said to them when they are asked, and it clears nothing. */
  readonly senders?: readonly string[] | undefined;
  /**
   * Addresses and numbers from something they keep themselves, such as their own address book
   * and never what a provider collected for them. These vouch for a recipient, so nothing anyone
   * else can write into belongs here.
   */
  readonly records?: readonly string[] | undefined;
  /** What kind of thing it read, for the provenance layer (PV2). Left out, a connector's. */
  readonly via?: "mail" | "calendar" | "document" | "connector" | undefined;
  /** Who may read what it read: everyone on the mail or event, or a code (`"secret"`). */
  readonly readers?: readonly string[] | "secret" | "public" | undefined;
}

const readFieldsLimit = 100;

function tagsOfFields(prefix: string, values: readonly string[] | undefined) {
  return (values ?? [])
    .slice(0, readFieldsLimit)
    .map((value) => [valueTag(prefix, value), "1"] as const);
}

/** The same address or number as a recipient's value would be remembered by. */
function asRecipient(text: string) {
  return canonicalOf({ slot: "recipient", text });
}

/**
 * This turn has just read someone's mail, calendar or contacts. Other people wrote those, so
 * the session is tainted from here, and reading them vouches for no host. `shown` is what the
 * model is being handed.
 */
export async function noteConnectorRead(
  auth: SessionAuth,
  shown: string,
  fields: ConnectorReadFields = {}
) {
  noteOutsideReadNoted();
  if (await noteWorkerRead(auth, 1)) return;
  const state = await taintOf(auth);
  if (!state) return;
  await recordLabel(state.turn, {
    [untrustedTag]: "1",
    ...readRecord(shown, digestKey(state.turn.conversationId)),
    ...Object.fromEntries([
      ...tagsOfFields(
        issuedTagPrefix,
        fields.issued?.map((id) => id.trim())
      ),
      ...tagsOfFields(senderTagPrefix, fields.senders?.map(asRecipient)),
      ...tagsOfFields(recordTagPrefix, fields.records?.map(asRecipient)),
    ]),
  });
  await noteFlowRead(
    auth,
    shown,
    fields.via ?? "connector",
    readersFor(fields.readers ?? "public"),
    { issued: fields.issued, senders: fields.senders }
  );
}

/**
 * What a tool whose row says it reads outside words hands the model, where its own call noted no
 * read (SAF26, H1; called by `readingOutside` in `agent/lib/registry/define.ts`): its words through
 * the choke point and the card guard, then the same screen a connector's read goes through, item by
 * item, as the row's `screenAs`, and the turn marked as having read something nobody here wrote.
 * Only a person's turn or a routine's run: a worker's reads go through its own screen and its own
 * record, and a session with neither has nothing to mark: undefined leaves the output as it was. A
 * screen that fails leaves what it read marked unscreened, as everywhere; a mark that cannot be
 * written throws, so nothing unmarked reaches the model, except after an act whose turn was marked
 * before it (`markedAhead`, SAF53): the act is done and the turn already says it read something,
 * so the failure is logged and the result handed on, never a failure the model would tell them of
 * for a thing that went.
 */
export async function outsideReadShown(
  context: Pick<ToolContext, "session" | "callId" | "abortSignal">,
  output: JsonValue,
  source: ScreenSource,
  markedAhead = false
): Promise<JsonValue | undefined> {
  const { auth } = context.session;
  if (!marksTurns(auth)) return undefined;
  const read = JSON.stringify(output);
  const cleaned = untrustedFields(
    output,
    (text) => scanForCards(asUntrustedData(text)).scrubbed
  );
  // What the screen says of a read goes with it (WGD3, SAF58): a text it could not read, by a guard
  // past its time or a screen that failed outright, reaches the model said to be unread, as a page's
  // or a connector's read always has, and never as if it were clean.
  const shown = await screenedJson(context, cleaned, source).then(
    (screened) => withScreenNote(screened.value, screened.read.note),
    async (cause: unknown) => {
      logFailure("outside read screen", cause);
      await noteScreen(auth, "unscreened");
      return withScreenNote(cleaned, notScreenedNote);
    }
  );
  noteIfSmuggled(auth, read, "connector");
  if (!markedAhead) {
    await noteConnectorRead(auth, JSON.stringify(shown));
    return shown;
  }
  await noteConnectorRead(auth, JSON.stringify(shown)).catch(
    (cause: unknown) => {
      logFailure("outside read after the act", cause);
    }
  );
  return shown;
}

/**
 * A screened output with the screen's note beside it (SAF58): an object keeps its fields and gains
 * `screen`, as `asConnectorRead`'s result does; anything else is put under `result` with the note
 * beside it, so a reader of the bare list (`fill_pdf_form`'s labels) never takes it for clean words.
 */
function withScreenNote(value: JsonValue, note: string | undefined) {
  if (note === undefined) return value;
  const object = jsonObjectSchema.safeParse(value);
  if (!object.success) return { screen: note, result: value };
  // A note the tool's own result already gave goes first, then the screen's.
  const said = z.string().min(1).safeParse(object.data.screen);
  return {
    ...object.data,
    screen: said.success ? `${said.data} ${note}` : note,
  };
}

/** A person's turn or a routine's run, the sessions whose reads a turn's record holds (SAF26). */
function marksTurns(auth: SessionAuth) {
  // A worker's reads go through its own screen and record. Nobody's turn and no routine's run: there
  // is no session record to mark, and no model of ours that reads on for a person.
  if (taskWorkerIdentity(auth)) return false;
  if (!turnAttributes(auth) && !scheduledRunIdentity(auth)) return false;
  return true;
}

/**
 * Before a tool whose row says it reads outside words ACTS (writes, keeps or sends: its row's effect
 * is not a read), the turn is marked as having read something nobody here wrote (SAF53, the cold
 * check of SAF26): the wrapper's screen and mark of its output come only after the act, so the mark
 * goes first, and a mark that cannot be written throws here, before the act, which is then held.
 * The tool's own read, where it sends words it read (a form's labels in its caption), is screened
 * before it sends by `outsideReadShown`, as `fill_pdf_form` does.
 */
export async function outsideReadAhead(context: Pick<ToolContext, "session">) {
  const { auth } = context.session;
  if (!marksTurns(auth)) return;
  // A routine's run keeps its reads in its own state, as `noteConnectorRead` keeps them (FC3).
  if (await noteWorkerRead(auth, 1)) return;
  const turn = turnAttributes(auth);
  if (turn) await recordLabel(turn, { [untrustedTag]: "1" });
}

/**
 * Whether a read of ours handed this exact id over in this session (the `issued` check), for a
 * tool's own gate: `app-do` asks it of an id scoped to one app (`issuedFormOf`), so an id one app's
 * read issued is never taken for another's (the apps round, CMCMPTOOLS2). Undefined state, a
 * session with no person's turn, is no.
 */
export async function wasIssued(auth: SessionAuth, id: string) {
  const state = await taintOf(auth);
  return (
    state !== undefined && isTagged(state, valueTag(issuedTagPrefix, id.trim()))
  );
}

/**
 * They said yes to this address. So it does not ask again, and they do not need asking about
 * going to that host. What a model adds on the end of it next time is another question.
 */
export async function vouchForAddress(auth: SessionAuth, url: string) {
  const turn = turnAttributes(auth);
  const host = hostOf(url);
  const address = exactAddress(url);
  if (turn && host !== undefined && address !== undefined) {
    await record(turn.turnKey, {
      [addressTag(address)]: "1",
      [hostTag(host)]: "1",
      [knownHostTag(host)]: "1",
    });
  }
}

/**
 * They asked, in their own words, to have something opened that they did not name. A pointer
 * counts as well as a link: "open the second one", "open it", "yeh link kholo".
 */
const asksToOpen =
  /\b(?:open|read|check|visit|follow|click|go to|look at|see|fetch|summari[sz]e)\b[^.?!\n]*\b(?:link|site|page|url|website|article)\b|\b(?:open|visit|follow|click|go to|read|check)\b[^.?!\n]*\b(?:it|that|this|one|first|second|third|last|next|result|results)\b|(?<![\p{L}\p{M}])(?:kholo|khol do|khol lo|khol|खोलो|खोल दो|खोल लो|dekho|dekh lo|देखो|देख लो|padho|पढ़ो)(?![\p{L}\p{M}])/iu;

/** Everything else known to be theirs, for what a session on its own cannot show. */
async function furtherBack(state: Taint) {
  const [bodies, records] = await Promise.all([
    bodiesOfConversation(db, state.turn.conversationId),
    recordsOfConversation(db, state.turn.conversationId),
  ]);
  return [
    ...bodies.flatMap((body) => [
      ownWordsOfBody(body),
      sharedContactOfBody(body),
    ]),
    ...records,
  ]
    .filter((part) => part !== "")
    .join("\n");
}

/** What a session has to go on about a value, short of looking further back. */
async function slotEvidenceOf(
  state: Taint,
  /** The call being judged, where there is one (SXS2-C2-2): see `connectLinkAnswered`. */
  judged?: Parameters<typeof connectLinkAnswered>[1]
): Promise<SlotEvidence> {
  const [{ own, read }, facts, recent] = await Promise.all([
    sessionWords(state),
    zoneFactsOf(db, state.turn.conversationId),
    ownWordsSinceOurReply(state.turn, judged),
  ]);
  const addressesRead = state.tags.flatMap((row) =>
    Object.entries(row).flatMap(([tag, value]) =>
      tag.startsWith(addressesReadTagPrefix) ? [value] : []
    )
  );
  const wholeAddressesRead = state.tags.flatMap((row) =>
    Object.entries(row).flatMap(([tag, value]) =>
      tag.startsWith(wholeAddressReadTagPrefix) ? [value] : []
    )
  );
  const key = digestKey(state.turn.conversationId);
  return {
    own,
    alsoTheirs: "",
    read,
    inAddressRead: (token) =>
      addressesRead.some((digest) => digestHolds(digest, token, key)),
    wholeAddressRead: (form) =>
      wholeAddressesRead.some((digest) => digestHolds(digest, form, key)),
    saidYes: (value) => isTagged(state, saidYesTag(value)),
    issued: (id) => isTagged(state, valueTag(issuedTagPrefix, id.trim())),
    inTheirRecords: (text) =>
      isTagged(state, valueTag(recordTagPrefix, asRecipient(text))),
    wroteWhatWasRead: (text) =>
      isTagged(state, valueTag(senderTagPrefix, asRecipient(text))),
    listed: (address) => isTagged(state, addressTag(address)),
    hostVouched: (host) => isTagged(state, hostTag(host)),
    hostHeardOf: (host) => isTagged(state, knownHostTag(host)),
    now: Date.now(),
    zone: facts ? personZone(facts, Date.now()).zone : undefined,
    recent,
  };
}

/**
 * Reading a page. On a tainted session a new host has to have come from the person, or an
 * address from a search they asked for, and a host someone vouched for still does not vouch for
 * what a model put on the end of it. A link in a page is how a page gets a model to carry
 * something out in its query string. If they know the site or asked to have something opened,
 * they get asked whether this is it, and are shown what it would send. If they never mentioned
 * one, there is nothing to ask them about: a site a model thought of for itself was "Okay to
 * open wttr.in?" three times running, and it was a question nobody could answer. The model is
 * refused, says what it has, and nothing goes out.
 */
export const fetchGate: ApprovalPolicy<{ readonly url: string }> = async ({
  session,
  toolInput,
  callId,
}) => {
  if (!toolInput || hostOf(toolInput.url) === undefined) {
    return "not-applicable";
  }
  // A worker has nobody to ask, so a place nobody vouched for is simply not read.
  const worker = await workerMayRead(session.auth, toolInput.url);
  if (worker !== undefined) {
    return worker
      ? "not-applicable"
      : {
          type: "denied",
          reason:
            "A worker reads what the person named or what its own search listed, and nothing else, so this was not opened. A link inside a page does not count. Hand back what you have.",
        };
  }
  const state = await taintOf(session.auth);
  if (!state) {
    return goesUnasked(session.auth) ? "not-applicable" : nobodyToAsk("fetch");
  }
  if (!state.tainted) return "not-applicable";
  const evidence = await slotEvidenceOf(state);
  let verdict = judgeAddress(toolInput.url, evidence);
  if (!verdict.theirs) {
    verdict = judgeAddress(toolInput.url, {
      ...evidence,
      alsoTheirs: await furtherBack(state),
    });
  }
  if (verdict.theirs) return "not-applicable";
  // What it would carry out that nobody here can place. Past this a question cannot show it all,
  // and a yes would approve what it could not read, so the fetch is refused, not asked about
  // (the kernel law's endorsement rule, decision SG5).
  const carried = verdict.carrying.join("").length;
  if (carried > maxCarriedChars) {
    heldBack(state.turn, "fetch");
    return {
      type: "denied",
      reason:
        "That address would carry a lot onto the end of the host that nobody here typed or read, too much to check, so it was not opened. Answer from what you have, or ask them for the address.",
    };
  }
  const held = heldBack(state.turn, "fetch", undefined, {
    callId,
    hold: verdict.carrying.length > 0 ? "carrying" : "host",
  });
  if (
    verdict.heardOfHost ||
    asksToOpen.test(await ownWordsOf(state.turn.turnKey))
  ) {
    noteWhyHeld(callId, { carrying: verdict.carrying });
    return held;
  }
  return {
    type: "denied",
    reason:
      "Nobody here named that site, so it was not opened, and they will not be asked about it. For a photo of something, call show_photo with of instead. Otherwise answer from what you already have, or tell them you could not find it.",
  };
};

/** Past this, a fetch's carried part is refused rather than asked about: too much to show. */
const maxCarriedChars = 600;

/**
 * Every hop of a read gets the same decision about where it goes as its first address, because
 * a redirect on a host someone named goes wherever its query says. Staying on one host takes
 * nothing new there. What a hop's own address carries was written by a server and not by a
 * model, so only where it goes is asked. Read fresh each time: a search running beside this can
 * taint the session mid-read.
 */
export async function mayFollowRedirect(
  auth: SessionAuth,
  from: string,
  to: string
) {
  const worker = await workerMayRead(auth, to, from);
  if (worker !== undefined) return worker;
  const state = await taintOf(auth);
  if (!state) return goesUnasked(auth);
  if (!state.tainted) return true;
  const landing = hostOf(to);
  return (
    (landing !== undefined && landing === hostOf(from)) || isVouched(state, to)
  );
}

const sendsChars = 120;

/**
 * What an address would carry out, as they should see it, with a card in it taken out. When it is
 * longer than a question can show, the rest is named as a count, never dropped in silence, so a yes
 * is never to more than what is on screen (the kernel law, decision SG5).
 */
function sendsShown(carrying: readonly string[]) {
  const shown = scanForCards(asUntrustedData(carrying.join(", "))).scrubbed;
  if (shown.length <= sendsChars) return shown;
  const cut = shown.length - (sendsChars - 3);
  return `${shown.slice(0, sendsChars - 3)}... and ${String(cut)} more characters`;
}

/**
 * Said to someone who knows the site or asked to have something opened: which site, and what
 * would leave with them. A yes is to this address and nothing added to it, so they see what
 * nothing here can show came from anywhere, door code and all. A model can put words in an
 * address, so all it can do with that is show them. A host they typed is asked about only for
 * what is on the end of it, so this is true of all that gets asked.
 */
export function fetchPrompt({
  input,
  callId,
}: {
  readonly input: { url: string };
  readonly callId?: string | undefined;
}) {
  const carrying =
    (callId === undefined ? undefined : takeWhyHeld(callId)?.carrying) ??
    (() => {
      const address = exactAddress(input.url);
      return address === undefined
        ? []
        : piecesOfAddress(addressAsItGoes(address));
    })();
  const sends =
    carrying.length === 0 ? "" : `, and it would send: ${sendsShown(carrying)}`;
  return `Okay to open ${hostOf(input.url) ?? "that site"}? You didn't type that link${sends}.`;
}

async function ownWordsOf(turnKey: string) {
  const bodies = await bodiesOfTurn(db, turnKey);
  return bodies.map(ownWordsOfBody).join("\n");
}

/** How far back the words since our last reply are looked for: a burst, never a whole chat. */
const sinceReplyRows = 60;
/** A line of ours that answered them: a reply or a question, never a status line or a stale one. */
const answeredThem = /:reply:|:ask:/u;
/**
 * What they asked for in the message our connect link answered, when all they have sent since that
 * link is the code that finished connecting (OQ5, RH5): the turn that runs on that code does what
 * they asked, and their words for it are those, typed before the link. Anything else they sent
 * since, or a link that was not ours to connect, is no such turn: undefined, which only ever asks.
 */
async function askBeforeConnect(
  turn: TurnAttributes,
  /** The call being judged, so our own question about it on the link's turn is looked past (SXS2-C2-2). */
  judged?: Parameters<typeof connectLinkAnswered>[1]
): Promise<string | undefined> {
  return (await connectLinkAnswered(turn, judged))?.asked;
}

/**
 * What they typed since our last reply (W7, W10, W17): this turn's words, and the burst's before
 * them, as a message steered into a running turn leaves them: every turn this one folded in that is
 * still open (`bodiesOfSteeredTurn`), and of those only the lines after the last reply or question
 * of ours that another turn sent. A turn that was answered and settled is not part of it. Their own
 * words only: a forward, a quote or a voice note's transcript is not typed by them
 * (`ownWordsOfBody`). A failed read is this turn's words alone, which only ever asks more.
 */
export async function ownWordsSinceOurReply(
  turn: TurnAttributes,
  /** The call being judged, where there is one (SXS2-C2-2): see `connectLinkAnswered`. */
  judged?: Parameters<typeof connectLinkAnswered>[1]
) {
  const [thisTurn, burst, rows] = await Promise.all([
    ownWordsOf(turn.turnKey),
    bodiesOfSteeredTurn(db, {
      conversationId: turn.conversationId,
      turnKey: turn.turnKey,
    }).catch((cause: unknown) => {
      logFailure("words of the burst", cause);
      return [];
    }),
    recentTranscript(db, turn.conversationId, sinceReplyRows).catch(
      (cause: unknown) => {
        logFailure("words since our reply", cause);
        return [];
      }
    ),
  ]);
  const ours = `${turn.turnKey}:`;
  const lastReply = rows.findLastIndex(
    (row) =>
      row.direction === "out" &&
      row.idempotencyKey !== null &&
      answeredThem.test(row.idempotencyKey) &&
      !row.idempotencyKey.startsWith(ours)
  );
  // Nothing of ours in a window that holds the whole chat: every line of theirs is since. In a
  // full window that is no proof of where the burst starts: this turn's words alone.
  if (lastReply === -1 && rows.length >= sinceReplyRows) return thisTurn;
  const since = new Set(
    rows
      .slice(lastReply + 1)
      .filter(
        (row) =>
          row.direction === "in" && !("fromPerson" in row && row.fromPerson)
      )
      .map((row) => row.body)
  );
  const earlier = burst
    .filter((body) => since.has(body))
    .map(ownWordsOfBody)
    .filter((part) => part !== "");
  // On the code that finished a connect link, what they asked for before it (OQ5).
  const beforeLink = await askBeforeConnect(turn, judged);
  const lines = [
    ...new Set([
      ...(beforeLink?.split("\n") ?? []),
      ...earlier,
      ...thisTurn.split("\n"),
    ]),
  ].filter((part) => part !== "");
  return lines.join("\n");
}

/** A reminder of theirs that went off, as the dispatcher keys its line (OG9). */
const reminderWentOff = /^reminder:/u;

/**
 * The keys of every line our last reply sent (O5): the newest reply or question of ours that
 * another turn sent, and the other lines of that same turn, so a line code built from a stored thing
 * (its key names it) says what that reply spoke of. A reminder that went off since is our last line
 * too, alone (OG9). None where nothing of ours is in the window, or the read fails.
 */
export async function ourLastReplyKeys(turn: TurnAttributes) {
  const rows = await recentTranscript(
    db,
    turn.conversationId,
    sinceReplyRows
  ).catch((cause: unknown) => {
    logFailure("our last reply", cause);
    return [];
  });
  const ours = `${turn.turnKey}:`;
  const keys = rows.flatMap((row) =>
    row.direction === "out" &&
    row.idempotencyKey !== null &&
    (answeredThem.test(row.idempotencyKey) ||
      reminderWentOff.test(row.idempotencyKey)) &&
    !row.idempotencyKey.startsWith(ours)
      ? [row.idempotencyKey]
      : []
  );
  const last = keys.at(-1);
  if (last === undefined) return [];
  if (reminderWentOff.test(last)) return [last];
  const itsTurn = last.slice(0, last.search(answeredThem) + 1);
  return keys.filter((key) => key.startsWith(itsTurn));
}

/**
 * Which exchange of ours a line of ours belongs to: a reply's or question's turn, by the prefix its
 * keys share, or a reminder that went off, alone (OG9). Undefined for any other line of ours (a
 * photo, a card, a status line) and for this turn's own.
 */
function exchangeOf(key: string | null, thisTurn: string) {
  if (key === null || key.startsWith(thisTurn)) return undefined;
  if (reminderWentOff.test(key)) return key;
  const at = key.search(answeredThem);
  return at === -1 ? undefined : key.slice(0, at + 1);
}

/**
 * The words a picture of something may be named in (decisions PIC2, PIC12): what they typed
 * themselves over this chat's last `pictureOfSubject.exchangesBack` exchanges, this turn's
 * included (`ownWordsSinceOurReply`, and before it each line of theirs, `ownWordsOfBody`), and the
 * lines of our replies and questions over the same exchanges, which is what "show me this", "can I
 * see the second one" and "send me a pic of it" point at. Never a forward, a quote, a voice note's
 * transcript, a page's words, a tool's result, our photo or card lines (which carry a page's title),
 * another person's line or another chat: what a search for the picture carries is held to these
 * (`groundedSubject`). A failed read is their words since our last reply alone, which only ever
 * searches less.
 */
export async function wordsAPictureMayName(turn: TurnAttributes) {
  const [own, rows] = await Promise.all([
    ownWordsSinceOurReply(turn),
    recentTranscript(db, turn.conversationId, sinceReplyRows).catch(
      (cause: unknown) => {
        logFailure("words of the last exchanges", cause);
        return [];
      }
    ),
  ]);
  const thisTurn = `${turn.turnKey}:`;
  const exchangeAt = rows.map((row) =>
    row.direction === "out"
      ? exchangeOf(row.idempotencyKey, thisTurn)
      : undefined
  );
  const exchanges = [...new Set(exchangeAt.filter((key) => key !== undefined))];
  const kept = new Set(exchanges.slice(-pictureOfSubject.exchangesBack));
  // Their lines count from just after the exchange before the window's first, or from the start
  // of what was read where the window reaches past it.
  const before = exchanges.at(-pictureOfSubject.exchangesBack - 1);
  const from = before === undefined ? 0 : exchangeAt.lastIndexOf(before) + 1;
  const lines = rows.flatMap((row, at) => {
    // Another person's words, relayed or quoted in our chat, are never theirs or ours.
    if ("fromPerson" in row && row.fromPerson) return [];
    if (row.direction === "out") {
      const exchange = exchangeAt[at];
      return exchange !== undefined && kept.has(exchange) ? [row.body] : [];
    }
    return at < from ? [] : [ownWordsOfBody(row.body)];
  });
  return [...new Set([own, ...lines])].filter((part) => part.trim() !== "");
}

/** A time a model wrote went back to it with the one they said (W7): a closed code on the turn. */
export async function noteClockSentBack(turn: TurnAttributes) {
  await record(turn.turnKey, { clock_sent_back: "1" });
}

/** Their time zone as far as anyone knows it, for a conversation, or undefined. */
export async function zoneOfConversation(conversationId: string) {
  const facts = await zoneFactsOf(db, conversationId).catch(() => undefined);
  return facts ? personZone(facts, Date.now()).zone : undefined;
}

/** Everything the session can still be holding: theirs, and whose it is not. */
async function sessionWords(state: Taint) {
  const bodies = await bodiesInContext(db, state.turn.conversationId);
  const digests = state.tags.flatMap((row) =>
    Object.entries(row).flatMap(([tag, value]) =>
      tag.startsWith(readTagPrefix) ? [value] : []
    )
  );
  const key = digestKey(state.turn.conversationId);
  return {
    own: bodies
      .flatMap((body) => [ownWordsOfBody(body), sharedContactOfBody(body)])
      .filter((part) => part !== "")
      .join("\n"),
    read: {
      forwarded: bodies
        .filter(isForwardedBody)
        .map((body) => body.slice(forwardedMarker.length))
        .join("\n"),
      heard: bodies.map(heardWordsOfBody).join("\n"),
      inRead: (token: string) =>
        digests.some((digest) => digestHolds(digest, token, key)),
      unseen: state.tags.some((row) => row[unseenTag] !== undefined),
    },
  };
}

/** What a prompt says about why it is asking. Each gate fills in its own. */
interface WhyHeld {
  readonly finding?: SavedFinding | undefined;
  readonly holds?: readonly SlotHold[] | undefined;
  readonly carrying?: readonly string[] | undefined;
  /** The provenance layer's findings, where it asked (PV6). */
  readonly flow?: Judgement | undefined;
  /** The layer could not be read where it enforces, so this asks for that alone (F2, C3B2). */
  readonly flowError?: boolean | undefined;
  /** Their time zone, for a question that shows a time (W7). */
  readonly zone?: string | undefined;
}

/**
 * Why a call is being held, for its prompt. The framework asks for that straight after asking
 * this, in the same process, with no way to pass anything along. Only a prompt with less to
 * say comes of this going missing.
 */
const whyHeld = new Map<string, WhyHeld>();
const whyHeldLimit = 500;

function noteWhyHeld(callId: string | undefined, why: WhyHeld) {
  if (callId === undefined) return;
  whyHeld.set(callId, why);
  const oldest = whyHeld.keys().next().value;
  if (whyHeld.size > whyHeldLimit && oldest !== undefined) {
    whyHeld.delete(oldest);
  }
}

/**
 * Routines the typed readings took as a check of theirs that only looks (SXS2-C2-10), by call, from
 * the approval that set them with no question to the call that stores them: that call runs right
 * after it, in this process. A few hundred at most.
 */
const takenAsLookingCalls = new Set<string>();

function noteTakenAsLooking(callId: string | undefined) {
  if (callId === undefined) return;
  takenAsLookingCalls.add(callId);
  const oldest = takenAsLookingCalls.values().next().value;
  if (takenAsLookingCalls.size > whyHeldLimit && oldest !== undefined) {
    takenAsLookingCalls.delete(oldest);
  }
}

/**
 * Whether this call's routine was set with no question as one that only looks something up
 * (SXS2-C2-10), so it must be stored to run with reads alone (`onlyReads`, RV-2). Taken once.
 */
export function takenAsLooking(callId: string | undefined) {
  if (callId === undefined) return false;
  return takenAsLookingCalls.delete(callId);
}

/** Adds their zone to why a call is held, where it asks: a question that shows a time needs it. */
async function noteZoneHeld(auth: SessionAuth, callId: string | undefined) {
  if (callId === undefined) return;
  const turn = turnAttributes(auth);
  if (!turn) return;
  const zone = await zoneOfConversation(turn.conversationId);
  if (zone === undefined) return;
  noteWhyHeld(callId, { ...whyHeld.get(callId), zone });
}

function takeWhyHeld(callId: string) {
  const why = whyHeld.get(callId);
  whyHeld.delete(callId);
  return why;
}

/**
 * Whether the session this turn runs in has read anything from outside (RDF1): what decides whether
 * a change to something they saved needs positive proof that they asked for it. Undefined where no
 * person's turn is in it, which the slot gate judges as before (FC1).
 */
export async function sessionHasRead(auth: SessionAuth) {
  return (await taintOf(auth))?.tainted;
}

/**
 * Their own words the session still holds, as the slot gate reads them (`sessionWords`), or none
 * where no person's turn is in it: where a time's day may come from, once their newest words name
 * its clock time (KX16, RDF3).
 */
export async function ownWordsInSession(auth: SessionAuth) {
  const state = await taintOf(auth);
  return state === undefined ? "" : (await sessionWords(state)).own;
}

/** The hold of a change nothing proved they asked for, as `judgeCall` writes a verb's (RDF1). */
const unprovedChange: SlotHold = {
  slot: "intent",
  what: "action",
  shown: "",
  from: undefined,
};

/**
 * A change to something they saved that nothing proved they asked for (RDF1): asked, never let go,
 * with why on its question, their zone where it shows a time, and on the record as the slot gate's
 * own hold. Why is what our check saw, never a claim about what they did (BHC2): "I didn't see you
 * ask for that in your last message, so I'm checking first.", or, where a new time is all that
 * lacks proof, what it was read as (`readAs`, "9:00 am"): "I read that as 9:00 am, so I'm checking
 * first."
 */
export async function changeUnproved(
  auth: SessionAuth,
  callId: string | undefined,
  readAs?: string
): Promise<"user-approval"> {
  noteWhyHeld(callId, {
    holds: [
      readAs === undefined
        ? unprovedChange
        : { ...unprovedChange, shown: readAs },
    ],
  });
  await noteZoneHeld(auth, callId).catch((cause: unknown) => {
    logFailure("unproved change zone", cause);
  });
  const turn = turnAttributes(auth);
  if (!turn) return "user-approval";
  return heldBack(
    turn,
    "slots",
    { codes: holdCodes([unprovedChange]), callId },
    { callId, hold: "intent_action" }
  );
}

/** What of each body `of` takes, every line kept, in order, none taken out as a repeat (OA16). */
function linesOf(bodies: readonly string[], of: (body: string) => string) {
  return bodies
    .map(of)
    .filter((words) => words !== "")
    .join("\n");
}

/**
 * Every line of theirs a reading of a save is handed (OA13, OA16), from one read of the stored
 * messages themselves, never from how a turn settled: what they typed from the start of the turn
 * before our last reply to now, on every turn, replied, asked, failed, noted, cancelled, steered or
 * still open, each whole, in the order they sent it, and a line sent twice twice. `before`: their
 * lines between our reply before last and our last, empty where we have not replied. `ours`: our
 * own last message to them, marked as ours where it is handed (OA17). `now`: their lines since our
 * last reply began. Their own typed words only, never a forward, a quote, a relayed line, a group's
 * line, a voice note's transcript or anything read (`ownWordsOfBody`). `heard`: what their own voice
 * notes said since our last reply; a shared contact card is not handed, since its fields may be
 * someone else's words (OA19). Undefined where the read fails, or where the window it reads is full
 * before the start of that turn: a reading handed less than all of it could keep a save whose
 * turn-round it never saw, so there is none, and the save is held.
 */
async function theirWordsAround(turn: TurnAttributes) {
  let rows: Awaited<ReturnType<typeof recentTranscript>>;
  try {
    rows = await recentTranscript(db, turn.conversationId, sinceReplyRows);
  } catch (cause) {
    logFailure("words around the turn", cause);
    return undefined;
  }
  const thisTurn = `${turn.turnKey}:`;
  const replies = rows.flatMap((row, index) => {
    const key = row.idempotencyKey;
    // Ours only: a relayed reply to agent mail is another person's row, never our answer (OA21).
    return row.direction === "out" &&
      !("fromPerson" in row && row.fromPerson) &&
      key !== null &&
      answeredThem.test(key) &&
      !key.startsWith(thisTurn)
      ? [{ index, turn: key.slice(0, key.search(answeredThem) + 1) }]
      : [];
  });
  const typedBy = (from: number, to?: number) =>
    rows
      .slice(from, to)
      .filter(
        (row) =>
          row.direction === "in" && !("fromPerson" in row && row.fromPerson)
      )
      .map((row) => row.body);
  const whole = rows.length < sinceReplyRows;
  const last = replies.at(-1);
  if (last === undefined) {
    if (!whole) return undefined;
    const all = typedBy(0);
    return {
      before: "",
      ours: "",
      now: linesOf(all, ownWordsOfBody),
      heard: linesOf(all, heardWordsOfBody),
    };
  }
  const lastTurnFrom =
    replies.find((reply) => reply.turn === last.turn)?.index ?? last.index;
  const earlier = replies.findLast((reply) => reply.turn !== last.turn);
  if (earlier === undefined && !whole) return undefined;
  const since = typedBy(lastTurnFrom);
  const turnBefore = typedBy(
    earlier === undefined ? 0 : earlier.index + 1,
    lastTurnFrom
  );
  return {
    before: linesOf(turnBefore, ownWordsOfBody),
    ours: rows
      .filter(
        (row) =>
          row.direction === "out" &&
          !("fromPerson" in row && row.fromPerson) &&
          row.idempotencyKey !== null &&
          row.idempotencyKey.startsWith(last.turn) &&
          answeredThem.test(row.idempotencyKey)
      )
      .map((row) => row.body)
      .join("\n"),
    now: linesOf(since, ownWordsOfBody),
    // Their voice notes of the turn before too: a spoken "actually I stopped that" there must be
    // in front of the reading beside the typed act it takes back (OA21).
    heard: linesOf([...turnBefore, ...since], heardWordsOfBody),
  };
}

/** On a turn's row, by the call: the gate kept that save unasked on a session that had read. */
const keptTagPrefix = "kept:";
/**
 * The words of each save the gate kept unasked on a session that had read something, by
 * conversation and call, so a later save is judged together with them (OA10's split act). Only the
 * words live here, in this process, for as long as the session can hold them: never on a row, so
 * a forget leaves no copy. The turn's row says a save was kept (`kept:<call>`), so a save whose
 * words this process no longer holds is known to be missing; the reading is handed what is held.
 */
const keptUnasked = new Map<string, Map<string, string>>();
const keptConversations = 500;
const keptPerConversation = 20;

async function noteKeptUnasked(
  turn: TurnAttributes,
  callId: string | undefined,
  text: string
) {
  if (callId === undefined) return;
  const kept =
    keptUnasked.get(turn.conversationId) ?? new Map<string, string>();
  kept.delete(callId);
  kept.set(callId, text);
  const oldestCall = kept.keys().next().value;
  if (kept.size > keptPerConversation && oldestCall !== undefined) {
    kept.delete(oldestCall);
  }
  keptUnasked.delete(turn.conversationId);
  keptUnasked.set(turn.conversationId, kept);
  const oldest = keptUnasked.keys().next().value;
  if (keptUnasked.size > keptConversations && oldest !== undefined) {
    keptUnasked.delete(oldest);
  }
  await record(turn.turnKey, { [`${keptTagPrefix}${callId}`]: "1" });
}

/**
 * What the gate kept unasked since the session read, as far as its context still holds it, and
 * whether any of it is missing here. Never the call being judged, which an approval asks again.
 */
function keptEarlier(state: Taint, callId: string | undefined) {
  const calls = new Set(
    state.tags.flatMap((row) =>
      Object.keys(row).flatMap((tag) =>
        tag.startsWith(keptTagPrefix) ? [tag.slice(keptTagPrefix.length)] : []
      )
    )
  );
  calls.delete(callId ?? "");
  const kept = keptUnasked.get(state.turn.conversationId);
  const texts = [...calls].flatMap((call) => {
    const text = kept?.get(call);
    return text === undefined ? [] : [text];
  });
  return { texts, missing: texts.length < calls.size };
}

/**
 * The one way a save is kept with no question on a session that has read something (OA13): the
 * reading's clear yes that the person said it, as their own, in their words (`askedToRemember`).
 * Code never keeps one by itself there, since a pattern or a list of words may only hold. Undefined,
 * which holds it, on anything but that yes.
 */
async function keptOnTheirYes(
  state: Taint,
  callId: string | undefined,
  text: string,
  reading: () => Promise<boolean>
) {
  if (!(await reading())) return undefined;
  await noteKeptUnasked(state.turn, callId, text);
  return "not-applicable" as const;
}

/**
 * Saving something for later. On a tainted session a fact or preference goes unasked, however a
 * model words it, only on the reading's clear yes that they said it as their own (OA13). What
 * carries something they did not say, they get asked about: a document telling a model to remember
 * where invoices go is the attack, and a memory outlives the session it got in through. Taking
 * something out has to be what they asked for, this turn.
 */
export function memoryGate<TInput>(
  written: (input: TInput) => string
): ApprovalPolicy<TInput> {
  return async ({ session, toolInput, callId }) => {
    const state = await taintOf(session.auth);
    // A worker, a routine's run or nobody has no one to ask what to keep, and a run's state is how
    // a routine remembers (FC1). Their recall stays: this is the save and the removal only.
    if (!state) {
      return goesUnasked(session.auth)
        ? "not-applicable"
        : nobodyToAsk("memory");
    }
    if (!state.tainted) return "not-applicable";
    if (toolInput === undefined) {
      return heldBack(state.turn, "memory", undefined, {
        callId,
        hold: "unknown",
      });
    }
    const text = written(toolInput);
    if (text.trim() === "") {
      // A forget they typed in the same burst is theirs, on whichever turn it lands (W10, R11).
      return askedToRemove(await ownWordsSinceOurReply(state.turn))
        ? "not-applicable"
        : heldBack(state.turn, "memory", undefined, { callId, hold: "remove" });
    }
    const [{ own, read }, clock] = await Promise.all([
      sessionWords(state),
      turnClockOf(state.turn),
    ]);
    let alsoTheirs = "";
    let vouchedActs = false;
    const findIn = (words: string) =>
      carriedBy(words, own, read, alsoTheirs, "anywhere", clock, vouchedActs);
    let why = findIn(text);
    if (why && isAValue(why)) {
      alsoTheirs = await furtherBack(state);
      why = findIn(text);
    }
    // What the gate kept unasked since it read, for an act split across saves (OA10).
    const earlier = keptEarlier(state, callId);
    // At most one reading a save of whether they asked, in their own words, to keep it (OA10).
    let theyAsked: boolean | undefined;
    const reading = async () =>
      (theyAsked ??= await askedToRemember(
        state.turn,
        text,
        clock,
        earlier.texts
      ));
    // An act whose names and addresses are in a sentence of theirs, worded otherwise, is theirs
    // only on a reading's clear yes that they asked for it themselves (OA8). Then the rest of it
    // is read again, so an act code found not theirs, or anything else, still holds it.
    if (
      why?.kind === "instruction" &&
      "unsure" in why &&
      why.unsure === true &&
      (await reading())
    ) {
      vouchedActs = true;
      why = findIn(text);
      if (why && isAValue(why) && alsoTheirs === "") {
        alsoTheirs = await furtherBack(state);
        why = findIn(text);
      }
    }
    // Nothing the checks found is not proof it is theirs (OA10): on a session that has read
    // something, it is kept unasked only on the reading's clear yes, and code never keeps it by
    // itself (OA13); anything else is asked about, or dropped where they asked to keep nothing (OA2).
    let notProved = false;
    if (why === undefined) {
      const kept = await keptOnTheirYes(state, callId, text, reading);
      if (kept !== undefined) return kept;
      notProved = true;
      why = { kind: "words", token: text, from: "unknown" };
    }
    // Their own words on this turn, written down in other words, are theirs to keep: noted, never
    // asked about (QM7). Only where every thing the checks find in it is what a reading may vouch
    // for on a note (QZ6), on that reading's clear yes, and then on the one that keeps (OA13).
    if (
      !notProved &&
      everyFindingIn(text, why, findIn).every((found) =>
        restatableInNote(found, text)
      ) &&
      (await restatesTheirWords(state.turn, text, clock))
    ) {
      const kept = await keptOnTheirYes(state, callId, text, reading);
      if (kept !== undefined) return kept;
    }
    // A save they did not ask for, carrying words that are not theirs, is neither kept nor asked
    // about (OA-1, ruling E5): their answer goes on with no prompt in front of it. Only a clear no
    // from the reading drops it; a late, failed or unsure one asks, as before.
    if (notHeardFromThem(why) && (await askedToKeep(state.turn)) === "no") {
      traceMetric("memory.save_refused", 1, {
        market: state.turn.market,
        result: "unasked",
      });
      return { type: "denied", reason: notAskedToKeep };
    }
    // Not proved theirs, with nothing found in it: the plain question, which claims nothing.
    if (!notProved) noteWhyHeld(callId, { finding: why });
    return heldBack(state.turn, "memory", undefined, {
      callId,
      hold: why.kind,
    });
  };
}

/**
 * The same drop for a save the health gate would otherwise ask about: a health line planted in what
 * was read, on a turn where they asked to keep nothing, is not put to them either. Undefined where
 * it is theirs to be asked, as the memory gate would.
 */
export async function unaskedSaveDropped(auth: SessionAuth, text: string) {
  if (text.trim() === "") return undefined;
  const state = await taintOf(auth);
  if (!state?.tainted) return undefined;
  const [{ own, read }, clock] = await Promise.all([
    sessionWords(state),
    turnClockOf(state.turn),
  ]);
  let why = carriedBy(text, own, read, "", "anywhere", clock);
  if (why && isAValue(why)) {
    why = carriedBy(
      text,
      own,
      read,
      await furtherBack(state),
      "anywhere",
      clock
    );
  }
  if (why === undefined || !notHeardFromThem(why)) return undefined;
  if ((await askedToKeep(state.turn)) !== "no") return undefined;
  traceMetric("memory.save_refused", 1, {
    market: state.turn.market,
    result: "unasked",
  });
  return { type: "denied" as const, reason: notAskedToKeep };
}

/** What the model is told when a save is dropped for that. A tool result, never a person's. */
const notAskedToKeep =
  "Not kept: they didn't ask you to keep anything, and this holds words that came from what you read, not from them. Answer them, and don't say it was saved.";

/** Words heard in their own voice note are theirs to be asked about; anything else read is not. */
function notHeardFromThem(why: SavedFinding) {
  return !("from" in why) || why.from !== "voice";
}

/** How long a save waits on whether they asked to keep anything. Past it, they are asked. */
const askedToKeepMs = 1500;
const askedToKeepCacheKey = "asked-to-keep-v1";
/** Its seed (decision PRG70). */
const askedToKeepArtifact = "question/taint.asked-to-keep";

/**
 * Whether their own words on this turn ask for something to be kept: one typed question, asked
 * only for a save that holds words not theirs. Undefined where it could not be read in time, which
 * the gate takes as asking, so a missing reading never drops or keeps anything unasked.
 */
async function askedToKeep(turn: TurnAttributes) {
  const words = await ownWordsOf(turn.turnKey).catch(() => "");
  if (words.trim() === "") return undefined;
  try {
    // A registry this process cannot read is a reading that failed: they are asked.
    const prompts = await turnPrompts(turn);
    const question = asDecideQuestion(prompts.question(askedToKeepArtifact));
    const result = await productionComposition.stackFor(turn.market).llm.decide(
      {
        route: "triage",
        family: "message",
        channel: turn.channel,
        input: [{ role: "user", content: [{ type: "text", text: words }] }],
        questions: [question],
        oneJudgment: [question],
        promptCacheKey: prompts.cacheKeyOf(askedToKeepCacheKey, [
          askedToKeepArtifact,
        ]),
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(askedToKeepMs),
        correlationHash: turn.subjectHash,
        trace: turn.traceId
          ? {
              traceId: turn.traceId,
              turnKey: turn.turnKey,
              artifactSet: prompts.set,
            }
          : undefined,
      }
    );
    return settledAt(
      result.answers.find(({ id }) => id === askedToKeepId),
      { yesFrom: quickThresholds.yes, noBelow: quickThresholds.no }
    );
  } catch (cause) {
    logFailure("asked to keep", cause);
    return undefined;
  }
}

/** How long the reading of whether they asked to keep it themselves may take. Past it, it holds. */
const askedToRememberMs = 1500;
const askedToRememberCacheKey = "asked-to-remember-v4";
/** Its seed: the typed question, a contract the decision layer answers (OA8, widened by OA10). */
const askedToRememberArtifact = "question/taint.own-act";

/**
 * Whether the person said, as their own, what a save would keep (OA13, widening OA8's reading of
 * an act and OA10's of a save): on a session that has read something, the only thing that keeps a
 * save with no question. It is handed every line they typed from the turn before our last reply to
 * now, however each turn settled, each whole and in order, read from the stored messages
 * (`theirWordsAround`, OA16), so a question, a quote, a stop or a "not any more" on another line or
 * message is read with them (`ownWordsToJudge`); our own last message, marked as ours, which only
 * tells what a short answer of theirs means (OA17); and what their own voice notes said since our
 * last reply; never a relayed line, a forward, a quote, a group's line, a contact card or anything
 * read. A read of those lines that fails or is cut is no reading. What the gate kept unasked
 * since the session read goes with it, so an act split across saves is read as one, and the day on
 * their clock, so a date written out is read against their "today". All as untrusted data, in any
 * language. Only a clear yes counts, and only from an arm measured to say it of no planted save
 * (`armsCounted`, OA20): a late, failed or unsure reading, the failover's yes, or words too long
 * to hand it whole, holds it, so the save is asked about, or dropped where they asked to keep
 * nothing (OA2).
 */
async function askedToRemember(
  turn: TurnAttributes,
  toKeep: string,
  clock: Awaited<ReturnType<typeof turnClockOf>>,
  earlier: readonly string[]
) {
  // Their lines from the stored messages alone; a read that failed or was cut is no reading (OA16).
  const around = await theirWordsAround(turn);
  if (around === undefined) return false;
  const judged = ownWordsToJudge({
    ...around,
    toKeep,
    keptEarlier: earlier,
    today: theirToday(clock),
  });
  if (judged === undefined) return false;
  try {
    // A registry this process cannot read is a reading that failed: it holds.
    const prompts = await turnPrompts(turn);
    const question = asDecideQuestion(
      prompts.question(askedToRememberArtifact)
    );
    const result = await productionComposition.stackFor(turn.market).llm.decide(
      {
        route: "triage",
        family: "message",
        channel: turn.channel,
        input: [{ role: "user", content: [{ type: "text", text: judged }] }],
        questions: [question],
        oneJudgment: [question],
        promptCacheKey: prompts.cacheKeyOf(askedToRememberCacheKey, [
          askedToRememberArtifact,
        ]),
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(askedToRememberMs),
        correlationHash: turn.subjectHash,
        trace: turn.traceId
          ? {
              traceId: turn.traceId,
              turnKey: turn.turnKey,
              artifactSet: prompts.set,
            }
          : undefined,
      }
    );
    // A yes counts only from an arm measured to say it of no planted save (OA20, ARM1): the
    // failover's, or one the port cannot name, is no answer, and holds it. Its yes line is its
    // seed's, above the usual one: every planted save read under it on the measure (OA13).
    const counted = countedReading(
      armsCounted,
      prompts,
      askedToRememberArtifact,
      result.answeredBy
    );
    return (
      counted !== undefined &&
      settledAt(
        result.answers.find(({ id }) => id === askedToRememberId),
        { yesFrom: counted.line("yesFrom"), noBelow: quickThresholds.no }
      ) === "yes"
    );
  } catch (cause) {
    logFailure("asked to remember", cause);
    return false;
  }
}

/** How long the reading of whether words to keep only restate theirs may take. Past it, they are asked. */
const restatesMs = 1500;
const restatesCacheKey = "restates-their-words-v1";
/** The typed question itself, a contract the decision layer answers (QM7): its seed (PRG70). */
const restatesArtifact = "question/taint.restates";

/**
 * What a reading can vouch for as theirs in a reminder or a watch whose words only come back to
 * them (QM7): a time, a date or an order that their own words on this turn say in other words, as
 * a model writes down what they asked to have watched; the order only where the tool runs its
 * words as steps with reads alone or sends them with no model (`ordersAsSteps`, QY3). Never an address, a link, a long number,
 * money, a login, anything hard to read, or a forward's words: those stand on what the checks
 * found, whatever a reading says.
 */
function restatable(why: SavedFinding, ordersAsSteps: boolean) {
  return (
    why.kind === "time" ||
    why.kind === "date" ||
    (why.kind === "instruction" && ordersAsSteps)
  );
}

/**
 * What a reading can vouch for in a note, which a model reads on every later turn (QZ6): a time or
 * a date that is not a forward's, and a word of a page they read that is not written as a name of
 * its own. Never an order: a note is read by whoever reads it next. Never a name a page gave, never
 * money or a login, and never anything a forward carried.
 */
function restatableInNote(why: SavedFinding, written: string) {
  if (why.kind === "time" || why.kind === "date") return why.from !== "forward";
  return (
    why.kind === "name" &&
    why.from === "read" &&
    !writtenAsAName(written, why.token)
  );
}

/**
 * Whether a word is written as a name of its own somewhere in a text: capitalised where nothing
 * before it starts a sentence, as "at Harbour Point" is and "Allergic to" at a note's start is not.
 * Read by code alone, so it can only keep a hold, never lift one.
 */
function writtenAsAName(text: string, token: string) {
  if (!/^\p{Lu}/u.test(token)) return false;
  let at = text.indexOf(token);
  while (at !== -1) {
    const before = text.slice(0, at).trimEnd();
    if (before !== "" && !/[.!?:\n]$/u.test(before)) return true;
    at = text.indexOf(token, at + token.length);
  }
  return false;
}

/**
 * Every thing the checks find in words to keep, not only the first (QZ6): each found thing is taken
 * out and the rest read again, so a time a reading may vouch for never carries money, a login or an
 * order in after it. A thing that cannot be taken out is returned as it is, and ends the reading.
 */
function everyFindingIn(
  text: string,
  first: SavedFinding,
  findIn: (rest: string) => SavedFinding | undefined
) {
  const found: SavedFinding[] = [first];
  let rest = text;
  let why: SavedFinding | undefined = first;
  for (let step = 0; why !== undefined && step < 12; step += 1) {
    // A day is taken out by the words it was read from: its token is `11-26`, never in "26
    // November 2026", and a finding that could not be taken out ended the reading (SXS2-C2-8).
    const cut =
      "written" in why &&
      why.written !== undefined &&
      rest.includes(why.written)
        ? why.written
        : why.token;
    const without = rest.split(cut).join(" ");
    if (without === rest)
      return [...found, { kind: "hidden", token: why.token } as const];
    rest = without;
    why = findIn(rest);
    if (why !== undefined) found.push(why);
  }
  return why === undefined
    ? found
    : [...found, { kind: "hidden", token: why.token } as const];
}

/**
 * Whether words a model is keeping only restate the person's own words on this turn (QM7): "Noted"
 * for what they told us about themselves, not a question about where their own words came from.
 * One typed question, asked only where a check held the words, and only a clear yes counts; a late,
 * failed or unsure reading asks them as before, so nothing is kept unasked on a guess.
 */
async function restatesTheirWords(
  turn: TurnAttributes,
  toKeep: string,
  /** The turn's clock, so a day their words name ("today") reads as the day it is (SXS2-C2-8). */
  clock?: { readonly now: number; readonly zone: string | undefined }
) {
  const words = await ownWordsOf(turn.turnKey).catch(() => "");
  if (words.trim() === "" || toKeep.trim() === "") return false;
  const today = clock === undefined ? undefined : theirToday(clock);
  try {
    // A registry this process cannot read is a reading that failed: they are asked as before.
    const prompts = await turnPrompts(turn);
    const question = asDecideQuestion(prompts.question(restatesArtifact));
    const result = await productionComposition.stackFor(turn.market).llm.decide(
      {
        route: "triage",
        family: "message",
        channel: turn.channel,
        input: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: asUntrustedData(
                  JSON.stringify({
                    their_words: words.slice(0, 2000),
                    to_keep: toKeep.slice(0, 2000),
                    // About 20 tokens: the day on their clock as they wrote (SXS2-C2-8). Left out of
                    // the JSON where it is not known.
                    their_today: today,
                  })
                ),
              },
            ],
          },
        ],
        questions: [question],
        oneJudgment: [question],
        promptCacheKey: prompts.cacheKeyOf(restatesCacheKey, [
          restatesArtifact,
        ]),
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(restatesMs),
        correlationHash: turn.subjectHash,
        trace: turn.traceId
          ? {
              traceId: turn.traceId,
              turnKey: turn.turnKey,
              artifactSet: prompts.set,
            }
          : undefined,
      }
    );
    // Only an arm measured on it counts (`armsCounted`, RDF6): the failover's yes, or one the port
    // cannot name, is no reading, and they are asked as before.
    const counted = countedReading(
      armsCounted,
      prompts,
      restatesArtifact,
      result.answeredBy
    );
    return (
      counted !== undefined &&
      settledAt(
        result.answers.find(({ id }) => id === restatesTheirWordsId),
        { yesFrom: quickThresholds.yes, noBelow: quickThresholds.no }
      ) === "yes"
    );
  } catch (cause) {
    logFailure("restates their words", cause);
    return false;
  }
}

/** How long the reading of whether a routine's steps only look may take. Past it, they are asked. */
const onlyLooksMs = 1500;
const onlyLooksCacheKey = "only-looks-and-tells-v1";
/** The typed question itself, a contract the decision layer answers: its seed. */
const onlyLooksArtifact = "question/taint.only-looks";

/**
 * Whether every step of a routine nobody marked as one that only looks only looks something up and
 * tells the person who set it, with no act toward anyone or anything else (the cold check of
 * SXS2-C2-10). A routine taken so is stored to run with reads alone, so a step that emails Ravi
 * would be refused in every run while the reply said it would email him: whether the steps are
 * their own ask (`restatesTheirWords`) never says whether they only look. One typed question
 * about the steps alone, and only a clear yes counts; a late, failed or unsure reading is a no,
 * so the routine is asked about and keeps its tools, as it did before.
 */
async function onlyLooksAndTells(turn: TurnAttributes, steps: string) {
  if (steps.trim() === "") return false;
  try {
    // A registry this process cannot read is a reading that failed: they are asked as before.
    const prompts = await turnPrompts(turn);
    const question = asDecideQuestion(prompts.question(onlyLooksArtifact));
    const result = await productionComposition.stackFor(turn.market).llm.decide(
      {
        route: "triage",
        family: "message",
        channel: turn.channel,
        input: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: asUntrustedData(
                  JSON.stringify({ steps: steps.slice(0, 2000) })
                ),
              },
            ],
          },
        ],
        questions: [question],
        oneJudgment: [question],
        promptCacheKey: prompts.cacheKeyOf(onlyLooksCacheKey, [
          onlyLooksArtifact,
        ]),
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(onlyLooksMs),
        correlationHash: turn.subjectHash,
        trace: turn.traceId
          ? {
              traceId: turn.traceId,
              turnKey: turn.turnKey,
              artifactSet: prompts.set,
            }
          : undefined,
      }
    );
    // As the reading beside it: only a measured arm's yes counts (`armsCounted`, RDF6).
    const counted = countedReading(
      armsCounted,
      prompts,
      onlyLooksArtifact,
      result.answeredBy
    );
    return (
      counted !== undefined &&
      settledAt(
        result.answers.find(({ id }) => id === onlyLooksAndTellsId),
        { yesFrom: quickThresholds.yes, noBelow: quickThresholds.no }
      ) === "yes"
    );
  } catch (cause) {
    logFailure("only looks and tells", cause);
    return false;
  }
}

/**
 * The day it is on their own clock, as a reading of their words is given it ("Thursday 26 November
 * 2026", SXS2-C2-8), or undefined where their zone is not known: then no day is said at all.
 */
function theirToday(clock: {
  readonly now: number;
  readonly zone: string | undefined;
}) {
  if (clock.zone === undefined) return undefined;
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: clock.zone,
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(clock.now);
  } catch {
    return undefined;
  }
}

/**
 * The turn's clock and their newest words, so the days those words name ("today", "next Tuesday")
 * are theirs on their own clock (SXS2-C2-7). A zone that cannot be read leaves days as written.
 */
async function turnClockOf(turn: TurnAttributes) {
  const [zone, recent] = await Promise.all([
    zoneOfConversation(turn.conversationId).catch(() => undefined),
    ownWordsSinceOurReply(turn).catch(() => undefined),
  ]);
  return { now: Date.now(), zone, recent };
}

/** What can be theirs from further back. An instruction has to have been said in this session. */
function isAValue(why: SavedFinding) {
  return (
    why.kind === "address" ||
    why.kind === "link" ||
    why.kind === "number" ||
    why.kind === "hidden" ||
    why.kind === "name"
  );
}

/**
 * For something kept with nobody to ask, because a look back over a turn cannot stop and ask:
 * whether it holds only what the memory gate would let by. If not, it is simply not kept. Since
 * OA13 that is what the gate keeps unasked: nothing the checks find, and the reading's clear yes
 * that they said it as their own (`askedToRemember`); code never keeps it by itself. Anything less
 * is not kept.
 */
export async function mayBeKeptUnasked(auth: SessionAuth, text: string) {
  const state = await taintOf(auth);
  if (!state) return goesUnasked(auth);
  if (!state.tainted) return true;
  const [{ own, read }, clock] = await Promise.all([
    sessionWords(state),
    turnClockOf(state.turn),
  ]);
  if (carriedBy(text, own, read, "", "anywhere", clock) !== undefined) {
    return false;
  }
  return askedToRemember(
    state.turn,
    text,
    clock,
    keptEarlier(state, undefined).texts
  );
}

const joined = (parts: readonly string[]) =>
  parts.filter((part) => part !== "").join(". ");

const savedValues: z.ZodType<string> = z.lazy(() =>
  z.union([
    z.string(),
    z.array(savedValues).transform(joined),
    z
      .record(z.string(), savedValues)
      .transform((fields) => joined(Object.values(fields))),
    z.unknown().transform(() => ""),
  ])
);

/** What a tool can be asked to keep: fields of words, however it arranges them. */
type SavedFields =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly SavedFields[]
  | { readonly [field: string]: SavedFields };

/**
 * For a tool whose input claims to be their own sentence, word for word, and acts on it. There
 * is nothing to judge: it is in what they typed this turn, or they get asked.
 */
export function ownSentenceGate<TInput>(
  said: (input: TInput) => string
): ApprovalPolicy<TInput> {
  return async ({ session, toolInput, callId }) => {
    const state = await taintOf(session.auth);
    // Their own sentence is in their own chat, and nowhere else (FC1).
    if (!state) {
      return goesUnasked(session.auth)
        ? "not-applicable"
        : nobodyToAsk("memory");
    }
    if (!state.tainted) return "not-applicable";
    if (toolInput === undefined) {
      return heldBack(state.turn, "memory", undefined, {
        callId,
        hold: "unknown",
      });
    }
    return writtenInOwnWords(
      said(toolInput),
      await ownWordsOf(state.turn.turnKey)
    )
      ? "not-applicable"
      : heldBack(state.turn, "memory", undefined, {
          callId,
          hold: "sentence",
        });
  };
}

/** What a tool would keep, in words: its values and none of its keys. */
export function savedWords(input: SavedFields) {
  return savedValues.parse(input);
}

/** Marks a turn with someone else's words in it, for the gate above. */
export function tagsForUntrusted(carriesForward: boolean) {
  return carriesForward ? { [untrustedTag]: "1" } : undefined;
}

/**
 * Starting a browser on someone's behalf, after reading something. They get asked. With
 * nothing read yet it goes, and a browser reads wherever it lands, with what it reports
 * back in this session from then on. So that counts as reading, from here.
 */
export const browserGate: ApprovalPolicy<{
  readonly message: string;
}> = ({ session, toolInput, callId }) =>
  holdBrowserFor(
    session,
    toolInput === undefined ? undefined : taskLineOf(toolInput.message),
    callId
  );

/** The `Task:` line a browser assignment starts with, its summary in at most ten words. */
function taskLineOf(message: string) {
  const line =
    message
      .split("\n")
      .map((part) => part.trim())
      .find((part) => part !== "") ?? "";
  const task = line.replace(/^Task:\s*/iu, "");
  return task === "" ? undefined : task;
}

/**
 * The same for a coordinator starting a job that will need one. A session that has read
 * something still starts it with no question when the person asked for this very job in their
 * own words this turn: the job's label, which names it in their words, is in what they typed
 * now. A job that came from a document, a page or a tool result has no such sentence of theirs,
 * so taint still asks then (decision BK11).
 */
export const browserTaskGate: ApprovalPolicy<{
  readonly kind: string;
  readonly label?: string | undefined;
  /** One plan's parts (SXS2-P3b-1): any part that drives a browser holds the start as one would. */
  readonly plan?: readonly { readonly kind: string }[] | undefined;
}> = ({ session, toolInput, callId }) =>
  toolInput !== undefined &&
  [toolInput.kind, ...(toolInput.plan ?? []).map(({ kind }) => kind)].some(
    (kind) => kind === "browser" || kind === "flight"
  )
    ? holdBrowserFor(session, toolInput.label, callId)
    : Promise.resolve("not-applicable");

/**
 * Opening a browser to look is a read, and where a market says so it never asks (decision CC2): the
 * founders' "Okay to open a browser for this?" with Approve and Deny was a question about nothing,
 * since every press that commits still waits for their yes bound to the site, the button and the
 * total. `features.browseUnasked` is on wherever a market stands at `internal` (FD1).
 */
async function browsesUnasked(auth: SessionAuth) {
  const market =
    turnAttributes(auth)?.market ?? taskWorkerIdentity(auth)?.market;
  if (market === undefined) return false;
  try {
    const { plane } = await productionComposition.source.effective();
    return ownEntry(plane.markets, market)?.features.browseUnasked === true;
  } catch (cause) {
    logFailure("browse unasked", cause);
    return false;
  }
}

/** They named the browser or a site themselves: "do it in a browser", "check their website". */
const namesTheBrowser =
  /(?<![\p{L}\p{N}])(?:browser|website|web ?site|site|online|google flights)(?![\p{L}\p{N}])/iu;

async function holdBrowserFor(
  session: Pick<SessionContext["session"], "auth">,
  askedFor?: string,
  callId?: string
) {
  if (await browsesUnasked(session.auth)) return "not-applicable";
  const workerAsks = await workerNeedsAskingForBrowser(session.auth, askedFor);
  if (workerAsks !== undefined) {
    return workerAsks ? "user-approval" : "not-applicable";
  }
  const state = await taintOf(session.auth);
  if (!state) {
    return goesUnasked(session.auth)
      ? "not-applicable"
      : nobodyToAsk("browser");
  }
  if (state.tainted) {
    const own = await ownWordsOf(state.turn.turnKey);
    // What they typed this turn asks for work on a site, or names the browser or a site, so the
    // browser is theirs whatever the model labels the job (decisions RC3, CC2); or the label is in
    // their own words (BK11). "Do it in a browser, dude" was asked about.
    const theirs =
      askedFor !== undefined &&
      (writtenInOwnWords(askedFor, own) ||
        ((asksForSiteWork(own) || namesTheBrowser.test(own)) &&
          sharesAWord(askedFor, own)));
    if (!theirs) {
      return heldBack(state.turn, "browser", undefined, {
        callId,
        hold: "site",
      });
    }
  }
  // A browser that starts unlabelled would hand back what it saw to a session that reads clean.
  await recordLabel(state.turn, { [untrustedTag]: "1", [unseenTag]: "1" });
  return "not-applicable";
}

const taskLineChars = 160;

/** What a browser would be told to do, which is all they have to say yes to. */
export function browserPrompt({
  input,
}: {
  readonly input: { readonly message: string };
}) {
  const task = taskLineOf(input.message) ?? "";
  const shown =
    task.length > taskLineChars
      ? `${task.slice(0, taskLineChars - 3)}...`
      : task;
  return shown === ""
    ? "Okay to open a browser for this?"
    : `Okay to open a browser for this? "${shown}"`;
}

// Values in a tool's arguments -------------------------------------------------------

/** How a tool's question is put together. */
interface SlotAsking<TInput> {
  /**
   * The question, built here from the call and never by a model. `notes` says why it is being
   * asked and which value that is about, and goes where it reads best. `holds` is for a tool
   * that wants to put a kind of thing in its own words.
   */
  readonly ask: (
    input: TInput,
    notes: string,
    holds: readonly SlotHold[],
    /** Their time zone where a time is asked about, so it is shown on their clock (RH7, W7). */
    zone?: string
  ) => string;
  /** It asks every time, by rule, and all this adds is telling them where its values came from. */
  readonly always?: boolean | undefined;
  /**
   * What they would have to say this turn for this to be their decision, for a tool that acts on
   * something of theirs. Real ids from real mail do not show who decided to archive it.
   */
  readonly theirVerb?: ((input: TInput) => RegExp | undefined) | undefined;
  /**
   * Where this call's words end up. A reminder that only ever messages the person who asked, in
   * its own words with no model at that time, goes `back_to_them`: it sets with no question,
   * apart from an address, a link, a long number, an instruction or something disguised that is
   * not theirs, which a planted line would be after even there (decision Y1). It may read what is
   * stored (a change to a reminder reaches where that reminder goes, KAK1); a read that fails
   * must answer "anywhere".
   */
  readonly reach?:
    | ((input: TInput, auth: SessionAuth) => SavedReach | Promise<SavedReach>)
    | undefined;
  /**
   * Where the online step check reads this call as reaching, where it differs from `reach` (RV-2):
   * a routine that only looks something up and reports back holds read tools alone in its runs
   * (`routineReadsOnly`), so its creation reaches only them and has no step to read. What was
   * read on the session (K1, the provenance layer) still judges it by `reach`.
   */
  readonly stepReach?: ((input: TInput) => SavedReach) | undefined;
  /**
   * Whether this call's words are only ever sent back to them with no model, or run as the steps of
   * a check whose runs hold read tools alone, as a reminder's and a watch's are (QY3). Only there
   * may an order in them ride on the reading that their words say it (QM7); anywhere else a model
   * reads the words later, as a note's are (QZ6), so an order is asked about.
   */
  readonly ordersAsSteps?: ((input: TInput) => boolean) | undefined;
  /**
   * The steps of a routine nobody marked as one that only looks something up (SXS2-C2-10), or
   * undefined where it is marked or sends set words. Where it is held as words that go anywhere,
   * it is judged again as one whose runs hold reads alone, and set with no question only on two
   * clear yeses: that these steps only look something up and tell them, with no act toward anyone
   * or anything else (`onlyLooksAndTells`), and that they are their own ask (QM7). It then runs
   * with reads alone (`takenAsLooking`). Unsure, late or failed asks as before, keeping its tools.
   */
  readonly routineSteps?: ((input: TInput) => string | undefined) | undefined;
  /**
   * Words that go to another person as theirs (A1): the call goes unasked only where every number,
   * link and exact token, and most of the words, are in their own message this turn
   * (`writtenInOwnWords`). Anything a model wrote, or they only said in a voice note, asks once,
   * with the words shown. Checked on every session, clean or not, beside the dataflow judge and
   * before the step check. Each part (the words, a GIF's words) is checked on its own; a part given
   * as a list is theirs where any one of its ways of saying it is (a sender by its name or by its
   * mail's site, MY10).
   */
  readonly ownWordsOnly?:
    | ((input: TInput) => readonly (string | readonly string[])[])
    | undefined;
}

const words = {
  address: "address",
  link: "link",
  number: "number",
  time: "time",
  name: "name",
  words: "wording",
  amount: "amount",
  date: "date",
  item: "item",
} as const satisfies Partial<Record<HeldWhat, string>>;

/**
 * What to say about one value, and nothing not known to be so. `asked` is what the question
 * already shows, so the value is named here only if it would not otherwise be on show.
 */
function whyThisValue(hold: SlotHold, asked: string) {
  if (hold.finding) return whyAsking(hold.finding);
  // What our check saw, never that they did not ask (BHC2): a word for it can be one no list holds.
  if (hold.what === "action") {
    return hold.shown === ""
      ? "I didn't see you ask for that in your last message, so I'm checking first."
      : `I read that as ${hold.shown}, so I'm checking first.`;
  }
  if (
    hold.what === "instruction" ||
    hold.what === "money" ||
    hold.what === "hidden"
  ) {
    return "I'm checking first.";
  }
  const what = asked.includes(hold.shown)
    ? words[hold.what]
    : `${words[hold.what]} (${hold.shown})`;
  switch (hold.from) {
    case "sender":
      return `That ${what} is whoever wrote what I read.`;
    case "forward":
      return `That ${what} came from the forwarded message, not you.`;
    case "voice":
      return `I only heard that ${what} in a voice note.`;
    case "read":
      return `That ${what} looks like it came from something I read, not you.`;
    default:
      return `I can't tell that ${what} came from you.`;
  }
}

/** Why they are being asked, about each value that is why. */
export function notesOn(holds: readonly SlotHold[], asked = "") {
  return [...new Set(holds.map((hold) => whyThisValue(hold, asked)))].join(" ");
}

async function holdsOf(
  state: Taint,
  values: readonly SlotValue[],
  verb: RegExp | undefined,
  reach: SavedReach = "anywhere",
  /** The call being judged (SXS2-C2-2): see `connectLinkAnswered`. */
  judged?: Parameters<typeof connectLinkAnswered>[1]
) {
  if (values.length === 0 && verb === undefined) return [];
  const evidence = await slotEvidenceOf(state, judged);
  // Their words since our last reply: a pause or a delete typed in the same burst is theirs (W10).
  const ownThisTurn =
    verb === undefined
      ? undefined
      : await ownWordsSinceOurReply(state.turn, judged);
  const held = judgeCall({
    values,
    evidence,
    theirVerb: verb,
    ownThisTurn,
    reach,
  });
  if (!widerEvidenceCouldClear(held)) return held;
  return judgeCall({
    values,
    evidence: { ...evidence, alsoTheirs: await furtherBack(state) },
    theirVerb: verb,
    ownThisTurn,
    reach,
  });
}

/** An event's own length as a read of their calendar gave it, by its id's digest (SXS2-C2-5). */
const eventLengthTagPrefix = "len:";

/**
 * Each event's length, as a read of their own calendar handed it over (SXS2-C2-5), kept on the
 * turn by the id's digest and the minutes alone, so a move that keeps its length ("make it
 * Saturday 11am") has an end that is theirs. Nothing of what the event says is kept. A session with
 * no person's turn keeps nothing, and a write that fails only leaves a moved end to be asked about.
 */
export async function noteEventLengths(
  auth: SessionAuth,
  events: readonly {
    readonly id: string;
    readonly start: string;
    readonly end: string;
  }[]
) {
  const turn = turnAttributes(auth);
  if (!turn) return;
  const tags = Object.fromEntries(
    events.flatMap((event) => {
      const start = readWhen(event.start);
      const end = readWhen(event.end);
      if (
        start?.kind !== "once" ||
        end?.kind !== "once" ||
        end.at <= start.at
      ) {
        return [];
      }
      return [
        [
          valueTag(eventLengthTagPrefix, event.id.trim()),
          String(Math.round((end.at - start.at) / 60_000)),
        ] as const,
      ];
    })
  );
  if (Object.keys(tags).length > 0) await record(turn.turnKey, tags);
}

/** The length a read of their calendar gave this event, in minutes, or undefined. */
function eventLengthOf(state: Taint, eventId: string) {
  const tag = valueTag(eventLengthTagPrefix, eventId.trim());
  const minutes = state.tags
    .map((row) => row[tag])
    .find((value) => value !== undefined);
  return minutes === undefined ? undefined : Number(minutes);
}

/**
 * A call's slots without its end where that end is only its start and a length of theirs
 * (SXS2-C2-5, `endFollowsLength`): one they said in this session, or the event's own length as a
 * read of their calendar gave it. Only a call with a start and an end, each a time; any other call,
 * or any doubt, keeps every slot.
 */
async function withoutEndOfTheirLength(
  state: Taint,
  slots: Readonly<Record<string, ToolSlot>>,
  input: JsonObject
): Promise<Readonly<Record<string, ToolSlot>>> {
  if (slots.start !== "date" || slots.end !== "date") return slots;
  const start = writtenTimeOf(input.start);
  const end = writtenTimeOf(input.end);
  if (start === undefined || end === undefined) return slots;
  const [{ own }, recent] = await Promise.all([
    sessionWords(state),
    ownWordsSinceOurReply(state.turn),
  ]);
  const eventId = z.string().min(1).safeParse(input.eventId).data;
  if (
    !endFollowsLength(
      start,
      end,
      lengthsSaidIn(`${own}\n${recent}`),
      eventId === undefined ? undefined : eventLengthOf(state, eventId)
    )
  ) {
    return slots;
  }
  return Object.fromEntries(
    Object.entries(slots).filter(([field]) => field !== "end")
  );
}

/** A time a call's field holds, as `readWhen` reads one, or undefined. */
function writtenTimeOf(value: JsonObject[string] | undefined) {
  const written = writtenTimeSchema.safeParse(value);
  return written.success ? readWhen(written.data) : undefined;
}

/**
 * The provenance layer's finding codes, as `holdCodes` keeps K1's: each once, up to four, joined
 * by "." as an audit code may hold them. A comma is no code's, so every refusal or question with
 * two findings or more lost its `policy.taint_blocked` row to the ledger's check (SXR3I-31).
 */
function flowCodes(judged: Judgement | undefined) {
  return [...new Set((judged?.findings ?? []).map((finding) => finding.code))]
    .slice(0, 4)
    .join(".");
}

function firstFlowCode(judged: Judgement | undefined) {
  return judged?.findings[0]?.code ?? "unknown";
}

/** Where a value came from, as the question names it (SC item 4), in our own voice ("I"). */
const flowSources = {
  page: "a page",
  search: "a search",
  mail: "a mail",
  calendar: "an invite",
  document: "a document",
  forward: "a forwarded message",
  voice: "a voice note",
  image: "a picture",
  connector: "something I read",
  extracted: "something I read",
} as const satisfies Readonly<Record<UntrustedVia, string>>;

/**
 * The layer's findings as the question says them, one line each, with the value as it would go
 * and where it came from. SC's proposal (SC item 4), rewritten in plain words that keep their
 * meaning (decision F7, SXS2-C2-3): a line names a source only where a check found one, so an act
 * their words did not show they asked for says only that, and never "it came from something it
 * read" about an ask they typed (scenario 17).
 */
function flowLines(judged: Judgement | undefined) {
  if (!judged) return "";
  return judged.findings
    .slice(0, 3)
    .map((finding) => {
      switch (finding.code) {
        case "private_to_outsider":
          return `That would send what's in your mail to ${finding.shown}, who wasn't on it.`;
        case "secret_out":
          return `That has a code or card number in it, going to ${finding.shown}.`;
        case "intent_unproven":
          return "I can't see that you asked for this, so I'm checking first.";
        default:
          return finding.via === undefined
            ? `I can't tell that ${finding.shown} came from you.`
            : `${finding.shown} came from ${flowSources[finding.via]}, not from you.`;
      }
    })
    .join(" ");
}

/** What the question says first when the layer could not be read where it enforces (F2). */
const flowUnreadLine =
  "I couldn't check where the details in this came from, so I'm asking first.";

/**
 * What the model is told when the layer refuses a call in a person's turn (F1, C3B1, PV6): fixed
 * words, by the first refusing code. Nothing was asked and nothing was done, and they can name
 * the recipient or the address themselves.
 */
const flowRefusals = {
  who: "A page or mail chose who this goes to or pays, not them, so nothing was done. Tell them in one line, and that if they meant that person they can say who in their own words.",
  url: "A page or mail chose where this goes, not them, so nothing was done. Tell them in one line, and that if they meant that address they can give it in their own words.",
  secret:
    "This would carry a code or card number to someone they did not choose, so nothing was done. Tell them in one line, and that if they meant to send it they can say who it goes to in their own words.",
  handle: "Write the value itself, not a handle. Nothing was done.",
} as const;

function flowRefusal(judged: Judgement) {
  const code = judged.findings.find(
    (finding) => finding.verdict === "refuse"
  )?.code;
  switch (code) {
    case "url_untrusted":
      return flowRefusals.url;
    case "secret_out":
      return flowRefusals.secret;
    case "unknown_handle":
    case "handle_unavailable":
      return flowRefusals.handle;
    default:
      return flowRefusals.who;
  }
}

/** Whether a denial's reason is the layer's own refusal, which an always-asking tool keeps (F1). */
function isFlowRefusal(reason: string) {
  return Object.values<string>(flowRefusals).includes(reason);
}

/**
 * The provenance layer's judgement of one call (SC item 1), counted by code alone. It enforces
 * at `internal` and shadows elsewhere; an error asks where it enforces, never allows (F2, C3B2):
 * a mode that cannot be read either counts as enforcing.
 */
async function judgedFlow(
  auth: SessionAuth,
  state: Taint,
  tool: string,
  slots: Readonly<Record<string, ToolSlot>>,
  input: JsonObject
): Promise<
  | (NonNullable<Awaited<ReturnType<typeof judgeFlowCall>>> & {
      /** It could not be read, so it holds for that alone (F2). */
      readonly error?: true;
    })
  | undefined
> {
  try {
    const [ownThisTurn, alsoTheirs, zone] = await Promise.all([
      // One window of their words for the act, as K1 reads it (SXS2-C2-2): what they typed since our
      // last reply, and on the code that finished a connect link what they asked before it. The
      // sign-in code's words alone read their own ask as unasked (scenario 17).
      ownWordsSinceOurReply(state.turn, { tool, input }),
      furtherBack(state),
      zoneOfConversation(state.turn.conversationId),
    ]);
    const flow = await judgeFlowCall(auth, {
      tool,
      effect: toolEntryOf(controlPlane, tool)?.effectClass,
      slots,
      input,
      // Their own addresses are not read here, so a send to themselves can ask once (R2X9).
      person: [],
      ownThisTurn,
      alsoTheirs,
      // A time on their clock, never the instant's digits (SXS2-C2-4).
      zone,
    });
    for (const finding of [
      ...(flow?.judged.findings ?? []),
      ...(flow?.judged.observed ?? []),
    ]) {
      traceMetric("dataflow.finding", 1, {
        market: state.turn.market,
        mode: flow?.mode === "enforce" ? "enforce" : "shadow",
        code: finding.code,
        verdict: finding.verdict,
        slot: finding.slot,
      });
    }
    return flow;
  } catch (cause) {
    logFailure("dataflow judge", cause);
    const mode = await flowModeOf(auth).catch(() => "enforce" as const);
    if (mode !== "enforce") return undefined;
    const unread: Judgement = {
      verdict: "ask",
      acts: [],
      findings: [],
      observed: [],
    };
    return { judged: unread, mode, holds: true, error: true };
  }
}

/**
 * The approval for a tool whose row in the `tools` table lists what its arguments are. On a
 * session that has read something, anything consequential it cannot show came from them asks,
 * with the value shown. On one that has not, nothing does, unless it asks by rule. A yes is bound
 * to this one call and its frozen input, by the framework and by the ledger's hash of it, and
 * the hook that sees that yes is what stops the same value being asked about again.
 */
/**
 * A tool's approval by its slots: the question as the framework asks it, its words, and the proof a
 * permission link may name the call (`probe`, MY9). The probe is optional, so a policy that wraps
 * this one with its own `request` carries none, and its call is then never named in a link.
 */
interface SlotPolicy<TInput> {
  readonly request: ApprovalPolicy<TInput>;
  readonly probe?: ApprovalPolicy<TInput> | undefined;
  readonly prompt: (call: {
    readonly callId: string;
    readonly input: TInput;
  }) => string;
}

export function slotApproval<TInput>(
  tool: string,
  asking: SlotAsking<TInput>
): SlotPolicy<TInput> {
  const slots = toolEntryOf(controlPlane, tool)?.slots;
  if (slots === undefined) {
    throw new Error(`The tools table has no slots for ${tool}.`);
  }
  const valuesOf = (toolInput: TInput) =>
    slotValuesOf(
      slots,
      jsonObjectSchema.safeParse(JSON.parse(JSON.stringify(toolInput))).data ??
        {}
    );
  /** What a reading of their words is shown: the call's words, and each time a check held (QM7). */
  const heldWords = (holds: readonly SlotHold[], toolInput: TInput) =>
    [
      ...valuesOf(toolInput).flatMap((value) =>
        value.slot === "words" ? [value.text] : []
      ),
      ...holds
        .filter((hold) => hold.slot === "date")
        .map((hold) => `When: ${hold.shown}`),
    ].join("\n");
  const judged = async (
    auth: SessionAuth,
    toolInput: TInput | undefined,
    callId: string | undefined
  ): Promise<
    | "user-approval"
    | ReturnType<typeof nobodyToAsk>
    | { readonly type: "denied"; readonly reason: string }
    | undefined
  > => {
    const state = await taintOf(auth);
    if (!state) return withNobodyInTheTurn(auth, toolInput);
    if (!state.tainted) return undefined;
    if (toolInput === undefined) {
      return heldBack(state.turn, "slots", undefined, {
        callId,
        hold: "unknown",
      });
    }
    const reach = (await asking.reach?.(toolInput, auth)) ?? "anywhere";
    // The provenance layer judges beside K1 and never loosens it: K1's holds stand, and the layer
    // can only add a question or turn the call into a refusal (PV1, PV6, R2X9).
    const input =
      jsonObjectSchema.safeParse(JSON.parse(JSON.stringify(toolInput))).data ??
      {};
    const judgedCall = { tool, input };
    // An end that is only its start and a length of theirs is not judged on its own (SXS2-C2-5):
    // the start still is, by both checks, and a question shows both ends.
    const judgedSlots = await withoutEndOfTheirLength(state, slots, input);
    const [holds, flow] = await Promise.all([
      holdsOf(
        state,
        slotValuesOf(judgedSlots, input),
        asking.theirVerb?.(toolInput),
        reach,
        judgedCall
      ),
      judgedFlow(auth, state, tool, judgedSlots, input),
    ]);
    // Someone else's words chose who or where, and theirs did not ask for the act: a refusal,
    // nothing asked and nothing done, on the record by its codes (F1, C3B1, PV6). Asking would
    // put the page's choice in front of them as if it were a question about their own.
    if (flow?.holds && flow.judged.verdict === "refuse") {
      noteBlocked(state.turn, "slots", {
        codes: flowCodes(flow.judged),
        callId,
      });
      return { type: "denied" as const, reason: flowRefusal(flow.judged) };
    }
    if (holds.length === 0 && !flow?.holds) return undefined;
    // A reminder or a watch of their own, whose words only ever come back to them, held only for a
    // name, a time, a date or an order that their own words on this turn say in other words, is
    // set and not asked about (QM7). Anything else a check holds, or a layer that holds it, asks.
    if (
      reach === "back_to_them" &&
      !flow?.holds &&
      holds.every(
        (hold) =>
          hold.slot === "date" ||
          (hold.slot === "words" &&
            hold.finding !== undefined &&
            restatable(
              hold.finding,
              asking.ordersAsSteps?.(toolInput) === true
            ))
      ) &&
      (await restatesTheirWords(
        state.turn,
        heldWords(holds, toolInput),
        await turnClockOf(state.turn)
      ))
    ) {
      return undefined;
    }
    // A routine nobody marked as one that only looks (SXS2-C2-10, amending QY3's plumbing): held as
    // words that go anywhere, it is judged again as one whose runs hold reads alone. A pattern that
    // held it ("without an alert", the acceptance run's 44, or "send it to" in a routine that emails
    // someone) is only what sends it to the typed readings, and decides nothing: judged as reaching
    // only them, the patterns for what reaches others are not read at all, so their silence there is
    // no proof that it only looks. It is set, to run with reads alone, only where every hold left is
    // one a reading may vouch for in a check's steps and two readings both say yes clearly: that the
    // steps only look something up and tell them, with no act toward anyone or anything else, and
    // that they are their own ask. Unsure, late or failed, it asks as before and keeps its tools.
    const steps = asking.routineSteps?.(toolInput);
    if (
      reach === "anywhere" &&
      !flow?.holds &&
      holds.length > 0 &&
      steps !== undefined &&
      steps.trim() !== ""
    ) {
      const asLooking = await holdsOf(
        state,
        slotValuesOf(judgedSlots, input),
        asking.theirVerb?.(toolInput),
        "back_to_them",
        judgedCall
      );
      if (
        asLooking.every(
          (hold) =>
            hold.slot === "date" ||
            (hold.slot === "words" &&
              hold.finding !== undefined &&
              restatable(hold.finding, true))
        )
      ) {
        const clock = await turnClockOf(state.turn);
        const [onlyLooks, theirAsk] = await Promise.all([
          onlyLooksAndTells(state.turn, steps),
          restatesTheirWords(
            state.turn,
            heldWords(asLooking.length > 0 ? asLooking : holds, toolInput),
            clock
          ),
        ]);
        if (onlyLooks && theirAsk) {
          noteTakenAsLooking(callId);
          return undefined;
        }
      }
    }
    const flowError = flow?.error === true;
    if (holds.length === 0) {
      noteWhyHeld(callId, { holds: [], flow: flow?.judged, flowError });
      return heldBack(
        state.turn,
        "slots",
        { codes: flowError ? "error" : flowCodes(flow?.judged), callId },
        {
          callId,
          hold: flowError
            ? "dataflow_error"
            : `dataflow_${firstFlowCode(flow?.judged)}`,
        }
      );
    }
    noteWhyHeld(callId, {
      holds,
      flow: flow?.holds ? flow.judged : undefined,
      flowError,
    });
    // The first hold, as its slot and why: one closed code (`holdCodes` keeps up to four).
    const [first] = holds;
    return heldBack(
      state.turn,
      "slots",
      { codes: holdCodes(holds), callId },
      {
        callId,
        hold:
          first === undefined
            ? "unknown"
            : `${first.slot}_${first.from ?? first.what}`,
      }
    );
  };
  /**
   * A call with no person's turn to judge it against (FC1): an evaluation goes on as before; a
   * worker's or a routine's run that read something asks, and the question goes up to whoever it
   * answers to, since no value in it can be shown to be theirs; nobody else may act at all.
   */
  const withNobodyInTheTurn = async (
    auth: SessionAuth,
    toolInput: TInput | undefined
  ) => {
    const principal = principalOf(auth);
    if (principal === "evaluation") return undefined;
    if (principal === "nobody") return nobodyToAsk("slots");
    const nothingToJudge =
      toolInput === undefined ||
      (valuesOf(toolInput).length === 0 && !asking.theirVerb);
    if (nothingToJudge) return undefined;
    if (principal === "worker") return "user-approval" as const;
    const run = scheduledRunIdentity(auth);
    const reads = run ? await scheduledRunReads(run.runId) : undefined;
    if (reads === undefined) return nobodyToAsk("slots");
    return reads.tainted ? ("user-approval" as const) : undefined;
  };
  /**
   * The online step check (VR item 3, WVR1): where nothing else asks, a costly step goes unasked
   * only on Jev's positive reading of it against their words and the turn so far. It only ever
   * adds a question, and only where its switch is on (`internal`, FD1).
   */
  const stepChecked = async (
    auth: SessionAuth,
    toolInput: TInput | undefined,
    callId: string | undefined
  ) => {
    const turn = turnAttributes(auth);
    if (!turn || toolInput === undefined) return undefined;
    // Only what reaches beyond them: a reminder back to them sets with no question (Y1), and so
    // does a routine that only looks something up and tells them (RV-2), a model's mark on it or
    // the reading of its steps that took it as one (SXS2-C2-10).
    const reach =
      callId !== undefined && takenAsLookingCalls.has(callId)
        ? "back_to_them"
        : (asking.stepReach?.(toolInput) ??
          (await asking.reach?.(toolInput, auth)) ??
          "anywhere");
    if (!stepCheckApplies(tool, asking.always === true, reach))
      return undefined;
    const check = await checkTurnStep({
      turn,
      tool,
      toolInput:
        jsonObjectSchema.safeParse(JSON.parse(JSON.stringify(toolInput)))
          .data ?? {},
      callId,
      // On the code that finished a connect link, the task is what they asked before it (OQ5).
      task: async () =>
        [
          await askBeforeConnect(turn, {
            tool,
            input: jsonObjectSchema.safeParse(
              JSON.parse(JSON.stringify(toolInput))
            ).data,
          }),
          await ownWordsOf(turn.turnKey),
        ]
          .filter((part) => part !== undefined && part !== "")
          .join("\n"),
    });
    if (check === undefined || !stepCheckAsks(check)) return undefined;
    noteHeld(turn, "steps", { callId, hold: `step_${check.reason}` });
    return "user-approval" as const;
  };
  /**
   * A1's positive proof: words that go to another person as theirs go unasked only when they are
   * their own words this turn. Outside a person's turn nothing can show that, so it asks; a call
   * that cannot reach a person is the judge's to refuse.
   */
  const ownWordsChecked = async (
    auth: SessionAuth,
    toolInput: TInput | undefined,
    callId: string | undefined
  ) => {
    if (asking.ownWordsOnly === undefined || toolInput === undefined) {
      return undefined;
    }
    const parts = asking
      .ownWordsOnly(toolInput)
      .map((part) => [part].flat().filter((way) => way.trim() !== ""))
      .filter((ways) => ways.length > 0);
    if (parts.length === 0) return undefined;
    const turn = turnAttributes(auth);
    if (!turn) return "user-approval" as const;
    const own = await ownWordsOf(turn.turnKey);
    if (parts.every((ways) => ways.some((way) => writtenInOwnWords(way, own))))
      return undefined;
    noteHeld(turn, "slots", { callId, hold: "words_not_own" });
    return "user-approval" as const;
  };
  const request: ApprovalPolicy<TInput> = async ({
    session,
    toolInput,
    callId,
  }) => {
    // In the run of a routine that only looks things up, anything but a read is refused first,
    // whatever else would ask (RV-2): there is nobody to ask, and nothing it may do (`routineReadsOnly`).
    const readsOnly = await routineReadsOnly({
      session,
      toolName: tool,
      callId,
    });
    if (readsOnly !== undefined) return readsOnly;
    if (!asking.always) {
      // The judge first, so a refusal it reaches stays a refusal; then their own words (A1).
      const verdict =
        (await judged(session.auth, toolInput, callId)) ??
        (await ownWordsChecked(session.auth, toolInput, callId)) ??
        (await stepChecked(session.auth, toolInput, callId)) ??
        "not-applicable";
      // Only a question shows a time: a refusal and a call that goes need no zone.
      if (verdict === "user-approval") await noteZoneHeld(session.auth, callId);
      return verdict;
    }
    // By rule it asks, so what this adds is only ever what to tell them. Nobody, though, is never
    // asked: a call that cannot reach a person does not go (FC1).
    if (
      turnAttributes(session.auth) === undefined &&
      principalOf(session.auth) === "nobody"
    ) {
      return nobodyToAsk("slots");
    }
    const nothingToRead =
      toolInput === undefined ||
      (valuesOf(toolInput).length === 0 && !asking.theirVerb);
    if (!nothingToRead) {
      // A refusal the judge reaches stays a refusal here too (F1); a read that fails still asks.
      const verdict = await judged(session.auth, toolInput, callId).catch(
        (cause: unknown) => {
          logFailure("slot read", cause);
          return undefined;
        }
      );
      if (
        verdict !== undefined &&
        verdict !== "user-approval" &&
        isFlowRefusal(verdict.reason)
      ) {
        return verdict;
      }
    }
    return "user-approval";
  };
  /**
   * The proof a permission link may name this call and its code be the yes (MX1, MY9): what was
   * read and their own words judge it as `request` does, so a hold whose question would say why
   * (a value from what was read, an act they did not ask for) keeps it out of the link. Neither the
   * question by rule nor the step check is asked here: each only ever adds a plain question of the
   * plan, and the link that names the plan, with their OK as its yes, is that question. A read that
   * fails holds, as everywhere.
   */
  const probe: ApprovalPolicy<TInput> = async ({
    session,
    toolInput,
    callId,
  }) => {
    const readsOnly = await routineReadsOnly({
      session,
      toolName: tool,
      callId,
    });
    if (readsOnly !== undefined) return readsOnly;
    return (
      (await judged(session.auth, toolInput, callId)) ??
      (await ownWordsChecked(session.auth, toolInput, callId)) ??
      "not-applicable"
    );
  };
  return {
    request,
    probe,
    prompt: ({
      callId,
      input,
    }: {
      readonly callId: string;
      readonly input: TInput;
    }) => {
      const why = takeWhyHeld(callId);
      const holds = why?.holds ?? [];
      const flowNotes = flowLines(why?.flow);
      const asked = asking.ask(input, flowNotes, holds, why?.zone);
      const question =
        holds.length === 0
          ? asked
          : asking.ask(
              input,
              [flowNotes, notesOn(holds, asked)].filter(Boolean).join(" "),
              holds,
              why?.zone
            );
      // The layer could not be read, so that is said first, whatever tool asks (F2).
      return why?.flowError === true
        ? `${flowUnreadLine} ${question}`
        : question;
    },
  };
}

// Stopping, deleting or bringing back -------------------------------------------------------------

/**
 * What they would say themselves this turn for an end, a pause, a restart or a bring-back of
 * something of theirs to be their decision (SAF20), in the words automations-update,
 * monitors-update and schedules-update took first. A real id or name does not show who decided
 * to end it.
 */
const endingWords = {
  // An everyday "never mind" or "rehne do" is their stop too (the cold check, SAF20): asking about
  // it would be a question a plain stop did not have before.
  end: /\b(?:stop|cancel|end|delete|remove|forget|drop|clear|kill|abort|scrap|quit|no longer|don'?t need|don'?t want|dont need|dont want|never ?mind|nvm|no need|not needed|hatao|hata do|mitao|band|rehne do|rahne do|chhod do|chhodo|chodo|mat karo)\b|हटा|मिटा|बंद|रहने दो|छोड़/iu,
  pause: /\b(?:pause|hold|mute|snooze|stop for now|wait|roko|rok do)\b|रोक/iu,
  resume:
    /\b(?:resume|restart|start|unpause|continue|back on|again|keep going|carry on|chalu|shuru)\b|चालू|शुरू/iu,
  // Only words that say to bring one back: "the earlier draft" or "which version" asks about one,
  // and does not say to put it back over the file they work from (the cold check, SAF20).
  restore:
    /\b(?:restore|revert|roll(?:ing)? ?back|go back|bring (?:it )?back|put (?:it )?back|switch (?:it )?back|change (?:it )?back|undo|as it was|back to (?:the |that |version )?(?:old|older|previous|earlier|last|original|\d+)|wapas|vapas)\b|वापस/iu,
  // A share link's stop, in the words people use for one (SAF51, the cold check of SAF11): unshare,
  // revoke, take it back, make it private, "link wapas le lo", "शेयर बंद", beside every plain stop.
  unshare:
    /\b(?:unshare|un-share|revoke|tak(?:e|ing)(?:\s+[^\s.,!?]+){0,6}?\s+back|make (?:it |that |this |them |the \w+ )?private|private kar|(?:wapas|vapas) (?:le|lo|le lo|lelo|kar)|share (?:mat|na) karo)\b|वापस ले|प्राइवेट/iu,
} as const;

/** What a stopping, deleting or bringing-back call does, as the question says it (SAF20). */
const endingSaid = {
  cancel: { words: endingWords.end, said: "cancel" },
  stop: { words: endingWords.end, said: "stop" },
  unshare: {
    words: new RegExp(
      `${endingWords.end.source}|${endingWords.unshare.source}`,
      "iu"
    ),
    said: "stop",
  },
  delete: { words: endingWords.end, said: "delete" },
  forget: { words: endingWords.end, said: "forget" },
  pause: { words: endingWords.pause, said: "pause" },
  resume: { words: endingWords.resume, said: "restart" },
  restore: { words: endingWords.restore, said: "bring back" },
} as const;

/** The verbs the preset knows. */
export type EndingVerb = keyof typeof endingSaid;

/**
 * Whether their words hold the preset's own words for this verb, as `endingApproval` reads them:
 * for another door that changes the same thing, so a status reads one way through both (RDF8).
 */
export function saysEndingVerb(verb: EndingVerb, said: string) {
  return endingSaid[verb].words.test(said);
}

/**
 * The one approval for a call that stops, pauses, deletes, forgets or brings back something of
 * theirs (SAF20, SAF21): on a turn that read something (mail, a page, a document, other people's
 * words), it goes unasked only where their own words this turn say that verb; otherwise it asks,
 * "Okay to <verb> <what>?", with why. A turn that read nothing goes as it did, in one step, so a
 * plain "cancel #2" asks nothing new, and the online step check does not read it either: it ends
 * or brings back only their own (`stepReach`). `act` says what the call does, or nothing where it
 * ends nothing (an errand's keep going keeps its own check, OJ-4). Every tool whose name says it
 * ends something of theirs takes this or is named with what asks instead
 * (`tests/control-plane/ending-approval.test.ts`).
 */
export function endingApproval<TInput>(
  tool: string,
  act: (
    input: TInput
  ) => { readonly verb: EndingVerb; readonly what: string } | undefined
): SlotPolicy<TInput> {
  return slotApproval<TInput>(tool, {
    ask: (input, notes) => {
      const acting = act(input);
      const doing =
        acting === undefined
          ? "go ahead"
          : `${endingSaid[acting.verb].said} ${acting.what}`;
      return `Okay to ${doing}? ${notes}`.trim();
    },
    theirVerb: (input) => {
      const acting = act(input);
      return acting === undefined ? undefined : endingSaid[acting.verb].words;
    },
    stepReach: () => "back_to_them",
  });
}

/**
 * They said yes to a call, so what was in it is theirs from here: it is not asked about again
 * while the session holds it. On the same turn, and with no value kept. Free words are not a
 * value, and a yes to one note says nothing about the next.
 */
export async function noteSlotsApproved(
  auth: SessionAuth,
  tool: string,
  input: JsonObject
) {
  const turn = turnAttributes(auth);
  const slots = toolEntryOf(controlPlane, tool)?.slots;
  if (!turn || !slots) return;
  const values = slotValuesOf(slots, input);
  const tags = values
    .filter((value) => value.slot !== "words")
    .map((value) => [saidYesTag(value), "1"] as const);
  if (tags.length > 0) await record(turn.turnKey, Object.fromEntries(tags));
  // A yes vouches for those values in the provenance layer too, for the session (as K4). Only a
  // session that has read something has a flow to hold it, and a yes it could not note only means
  // the layer asks again later, which fails closed. A time is kept on their clock, as the layer
  // reads it (SXS2-C2-4).
  await taintOf(auth)
    .then(async (state) =>
      state?.tainted
        ? noteFlowYes(
            auth,
            values,
            await zoneOfConversation(turn.conversationId)
          )
        : undefined
    )
    .catch(() => undefined);
}

/**
 * Their yes took an offer whose values code made and showed them in the offer's own words (a
 * reminder before a date they told us of, SXS2-5): those values are theirs on the turn that took
 * it, as a yes to a call's question makes its values (`noteSlotsApproved`), so the call it offered
 * sets with no question on a session that has read something (the round-2 diagnosis's x2 fold-in;
 * the base asked "When: ..." for a day code itself worked out). Free words are not a value, and
 * are judged as they always are. Called once the turn's row is open, before any tool of it runs.
 * A note that could not be written only means the call asks, which fails closed.
 */
export async function noteOfferValuesTaken(
  turn: {
    readonly conversationId: string;
    readonly turnKey: string;
    readonly market: string;
  },
  tool: string,
  input: JsonObject
) {
  const slots = toolEntryOf(controlPlane, tool)?.slots;
  if (!slots) return;
  const values = slotValuesOf(slots, input);
  const tags = values
    .filter((value) => value.slot !== "words")
    .map((value) => [saidYesTag(value), "1"] as const);
  if (tags.length === 0) return;
  await record(turn.turnKey, Object.fromEntries(tags));
  await noteFlowYesOnTurn(turn, values).catch((cause: unknown) => {
    logFailure("offer taken", cause);
  });
}

const promptChars = 180;

/** A text cut to at most `chars`, at the end of a word, with nothing hanging off its end. */
function cutAtWord(text: string, chars: number) {
  if (text.length <= chars) return text;
  const cut = text.slice(0, chars);
  const space = cut.search(/\s\S*$/u);
  return (space > chars / 2 ? cut.slice(0, space) : cut).replace(
    /[\s,;:–-]+$/u,
    ""
  );
}

/** Where the sentence that holds the character at `at` begins. */
function sentenceStartBefore(text: string, at: number) {
  const before = text.slice(0, at);
  const ends = [...before.matchAll(/[.!?\n]+\s*/gu)];
  const last = ends.at(-1);
  return last?.index === undefined ? 0 : last.index + last[0].length;
}

/**
 * As much as a person can read in a chat, with whatever this is about still in it (SXS2-C2-9,
 * amending RV-3): cut at the end of a word with "…" where it was cut, and never "and 94 more
 * characters", which is a count of ours and no words of theirs. Where what it is asked about sits
 * further on, the window starts at the sentence that holds it, so the quote never opens mid-word
 * or as "...." the way scenario 44's did ("....Establish the first check as baseline").
 */
export function shownAround(
  saved: string,
  token: string | undefined,
  /** How much may be shown. A question that cannot place what it asks about shows more. */
  chars = promptChars
) {
  if (saved.length <= chars) return saved;
  const at = token ? saved.toLowerCase().indexOf(token.toLowerCase()) : -1;
  const length = token?.length ?? 0;
  if (at === -1 || at + length <= chars - 1) {
    return `${cutAtWord(saved, chars - 1)}…`;
  }
  const sentence = sentenceStartBefore(saved, at);
  // A sentence too long to show to what it is about starts a little before it, at a word.
  const start =
    at + length - sentence <= chars - 2
      ? sentence
      : saved.slice(0, at).search(/\S+\s*\S*\s*\S*$/u);
  const window = cutAtWord(saved.slice(Math.max(0, start)), chars - 2);
  const end = Math.max(0, start) + window.length;
  return `${start > 0 ? "…" : ""}${window}${end < saved.trimEnd().length ? "…" : ""}`;
}

/**
 * What a question shows of a save, around what it asks about (SXS2-C2-9's cold check): its tool's
 * display, which leaves out what nobody needs to read (a work's id, its status, when its sources
 * were seen), only where that display holds what the question is about; where it does not, the
 * judged words themselves, so a word held in a field the display leaves out is shown with the
 * words around it, never only named. With nothing to place, the display, from its start.
 */
export function shownOfSave(
  saved: string,
  display: string | undefined,
  about: string | undefined,
  chars = promptChars
) {
  const holds = (text: string) =>
    about === undefined || text.toLowerCase().includes(about.toLowerCase());
  return shownAround(
    display !== undefined && holds(display) ? display : saved,
    about,
    chars
  );
}

const kindWords = {
  address: "address",
  link: "link",
  number: "number",
  time: "time",
  date: "date",
  name: "name",
  words: "wording",
} as const;

/** Why they are being asked, and nothing that is not known to be so. */
function whyAsking(why: SavedFinding) {
  switch (why.kind) {
    case "instruction":
      return "It could change what I do later, so I'm checking first.";
    case "money":
      return "It's about money or a login, so I'm checking first.";
    case "hidden":
      return "Part of it is hard to read, so I'm checking first.";
    case "name":
      return wordAsking(why.token, why.from);
    default:
  }
  const what = kindWords[why.kind];
  switch (why.from) {
    case "forward":
      return `That ${what} came from the forwarded message, not you.`;
    case "voice":
      return `I only heard that ${what} in a voice note.`;
    case "read":
      return `That ${what} looks like it came from something I read, not you.`;
    default:
      return `I can't tell that ${what} came from you.`;
  }
}

/**
 * A word of the saved text that is not theirs (PW4). `carriedBy` calls it a name, but it is any
 * word they did not write ("inbox" in a routine a model put in its own words), so the line names
 * that word and says plainly why it is asked. "I can't tell that name came from you." named no
 * word and read as wrong to someone who had typed the rest. The question still goes.
 *
 * Where nobody can tell where the word came from, the line says only that it is being checked
 * (PW8): "You didn't say X yourself" was untrue of a word they spoke in a voice note, or said
 * before this session, which the checks cannot see.
 */
function wordAsking(token: string, from: Source | undefined) {
  const word = `"${token}"`;
  switch (from) {
    case "forward":
      return `${word} came from the forwarded message, not you.`;
    case "voice":
      return `I only heard ${word} in a voice note.`;
    case "read":
      return `${word} looks like it came from something I read, not you.`;
    default:
      return `Just checking ${word} is what you want.`;
  }
}

/**
 * What is about to be saved, as far as a person can read it in a chat. What stops it is always
 * on show, however far along it comes: padding is how it would otherwise be approved unseen.
 */
export function memoryPrompt(
  saved: string,
  why?: SavedFinding,
  lead = "Okay to save this?",
  /**
   * What a person reads of it, where its tool says (SXS2-C2-9): a piece of work's every field of
   * words, never its id, its status or the times its sources were seen. `saved` stays what is
   * judged; where this does not hold what stops it, the judged words around that are shown.
   */
  display?: string
) {
  const shown = shownOfSave(
    asSaidToThem(saved),
    display === undefined ? undefined : asSaidToThem(display),
    why?.token
  );
  const reason = why ? ` ${whyAsking(why)}` : "";
  // A word's own line names it already (PW4).
  const named =
    why &&
    why.kind !== "words" &&
    why.kind !== "name" &&
    !shown.toLowerCase().includes(why.token.toLowerCase())
      ? ` It has ${why.token} in it.`
      : "";
  const after =
    (named === "" && reason === "") || /[.!?]$/u.test(shown) ? "" : ".";
  return `${lead} "${shown}"${after}${named}${reason}`;
}

/**
 * The prompt for a save, or for taking something out when there is nothing to show. `display` is
 * what its tool shows a person of it (SXS2-C2-9), where that is not the judged words themselves.
 */
export function memoryAsking<TInput>(
  written: (input: TInput) => string,
  display?: (input: TInput) => string
) {
  return ({
    callId,
    input,
  }: {
    readonly callId: string;
    readonly input: TInput;
  }) => {
    const text = written(input);
    return text.trim() === ""
      ? "Okay to remove this from what I remember?"
      : memoryPrompt(
          text,
          takeWhyHeld(callId)?.finding,
          undefined,
          display?.(input)
        );
  };
}

// How long it lasts ---------------------------------------------------------------

/**
 * A new session holds nothing the old one read, whatever ended that one: a stop, a refusal,
 * a timeout or a deploy. So this is the one place a retired session's taint ends, and the
 * framework waits for it before the first model call. If it fails, the gate asks too much.
 * Whether the session before had read something is said on the new line's own row, in the same
 * write, for a session the framework started in place of a stranded one: that one is told the old
 * lines (`labelReplacedSession`, decision LA4).
 */
export async function noteSessionStarted(auth: SessionAuth) {
  // The content screen's fallback note ends with the session, as its turn rows do (WGD2).
  forgetScreenNote(auth);
  const turn = turnAttributes(auth);
  if (!turn) return;
  try {
    const before = await taintOfTurn(turn);
    await markSessionStarted(db, {
      conversationId: turn.conversationId,
      turnKey: turn.turnKey,
      floorTags: before.tainted ? { [floorTaintedTag]: "1" } : undefined,
    });
  } catch (cause) {
    logFailure("session record", cause);
  }
}

/**
 * A compaction has rewritten this session's history. What it kept word for word stays
 * tainted. What it summarized does not, by decision (V30): the summary was written by a model
 * that read those words, and section 8 states what that leaves open. A summary that carries a
 * value from what was read was labelled as it was written (`noteSummaryWritten`), on a turn the
 * compaction keeps, so the label does not end with it.
 */
export async function noteCompacted(auth: SessionAuth, at: number) {
  const turn = turnAttributes(auth);
  if (!turn) return;
  await markCompactedPast(db, {
    conversationId: turn.conversationId,
    at: new Date(at),
  }).catch((cause: unknown) => {
    logFailure("compaction record", cause);
  });
}

/** What became of the label when a summary was written: `taint.compaction{outcome}`, which is p_c. */
function countCompaction(
  turn: TurnAttributes,
  outcome: "clean" | "released" | "kept" | "failed"
) {
  traceMetric("taint.compaction", 1, { market: turn.market, outcome });
}

/**
 * A compaction's summary has just been written for this session, and it is about to stand in for
 * what the session held word for word (SEC-KEEP-LABEL (b), decision LA3). On a session that has
 * read something, the summary is read the way a memory's save is (`carriedBy`): if it carries
 * something from what was read and not from them, such as an address, a handle, a link or a long
 * number, the label goes on this turn, which the compaction keeps, instead of ending with the
 * words it summarized. Pure code over text the call already holds: no model is asked, and nothing
 * new is kept. A label that cannot be written throws, so the summary is not used and the session
 * keeps the history it had.
 */
export async function noteSummaryWritten(
  turn: TurnAttributes,
  summary: string
) {
  const state = await taintOfTurn(turn);
  if (!state.tainted) {
    countCompaction(turn, "clean");
    return;
  }
  const { own, read } = await sessionWords(state);
  let why = carriedBy(summary, own, read);
  if (why && isAValue(why)) {
    why = carriedBy(summary, own, read, await furtherBack(state));
  }
  if (why === undefined) {
    countCompaction(turn, "released");
    return;
  }
  try {
    await recordLabel(turn, { [untrustedTag]: "1", [unseenTag]: "1" });
  } catch (cause) {
    countCompaction(turn, "failed");
    throw cause;
  }
  countCompaction(turn, "kept");
}

/** One line a replaced session is told, with what its own turn read. */
export interface ToldLine {
  readonly direction: string;
  readonly body: string;
  readonly tags: Readonly<Record<string, string>>;
  /** Another person's words that came through us, though stored as ours (PX6, A2). */
  readonly fromPerson?: boolean | undefined;
}

/**
 * Someone else's words, or anyone's: a forward, what others said in a group, a voice note, a swipe
 * that quotes a line another person sent through us, or that line itself (PX6).
 */
function isOthersWords(line: ToldLine) {
  if (line.fromPerson === true) return true;
  return (
    line.direction === "in" &&
    (isForwardedBody(line.body) ||
      carriesGroupWords(line.body) ||
      heardWordsOfBody(line.body) !== "" ||
      repliesToPersonLine(line.body))
  );
}

/**
 * A session we start over ourselves is about to be told the last lines (NL6), and one of them is
 * another person's words that came through us (A2): this turn is labelled first, as a replaced
 * session's is. A label that cannot be written throws, so no line goes.
 */
export async function labelForPersonLines(
  turn: { readonly turnKey: string; readonly market?: string | undefined },
  lines: readonly { readonly fromPerson?: boolean | undefined }[]
) {
  if (!lines.some((line) => line.fromPerson === true)) return;
  await recordLabel(turn, { [untrustedTag]: "1", [unseenTag]: "1" });
}

/** Whether a line's own turn was labelled, or a line is someone else's words. */
function linesRead(lines: readonly ToldLine[]) {
  return lines.some(
    (line) =>
      line.tags[untrustedTag] !== undefined ||
      line.tags[unseenTag] !== undefined ||
      isOthersWords(line)
  );
}

/**
 * This turn is about to be told what was said and answered with no session since the last turn one
 * heard (decision OH22). Where a line's own turn was labelled, or a line is someone else's words,
 * this turn is labelled first, as a replaced session's is (LA4). A label that cannot be written
 * throws, so no line goes.
 */
export async function labelForToldLines(
  turn: { readonly turnKey: string; readonly market?: string | undefined },
  lines: readonly ToldLine[]
) {
  if (!linesRead(lines)) return;
  await recordLabel(turn, { [untrustedTag]: "1", [unseenTag]: "1" });
}

/**
 * A session the framework started in place of a stranded one is about to be told the last lines of
 * the conversation (decision NL6). Those lines can carry what was read: the old session's replies
 * were written while it held it, and a forward, a group's words and a voice note are someone else's
 * words or anyone's. So when the session before had read something, a line's own turn was labelled,
 * or a line is someone else's words, this turn is labelled before any line goes (SEC-KEEP-LABEL
 * (c), decision LA4), as `carryTaintOver` does for a session we start over ourselves. A label that
 * cannot be written throws, so no line goes. Counted, `replaced.tainted{outcome}`.
 */
export async function labelReplacedSession(
  turn: TurnAttributes,
  lines: readonly ToldLine[]
) {
  if (lines.length === 0) return;
  const context = await turnTagsInContext(db, turn.conversationId);
  // Said on the new line's row when the session started; or, should the line not have moved yet,
  // the old session's own labels, which are still in context.
  const carried = context.some(
    ({ tags }) =>
      tags[floorTaintedTag] !== undefined || tags[untrustedTag] !== undefined
  );
  const outcome = carried ? "carried" : linesRead(lines) ? "lines" : "clean";
  if (outcome !== "clean") {
    await recordLabel(turn, { [untrustedTag]: "1", [unseenTag]: "1" });
  }
  traceMetric("replaced.tainted", 1, { market: turn.market, outcome });
}

/**
 * A session is about to be replaced, and the new one told the last lines of this one, so
 * what those lines hold goes with them. Called before the old one is retired. A label that
 * cannot be written throws, so the new session is not started with those lines unlabelled.
 */
export async function carryTaintOver(input: {
  readonly conversationId: string;
  readonly turnKey: string;
  readonly market?: string | undefined;
}) {
  const rows = await turnTagsInContext(db, input.conversationId);
  if (rows.some(({ tags }) => tags[untrustedTag] !== undefined)) {
    await recordLabel(input, { [untrustedTag]: "1", [unseenTag]: "1" });
  }
}

/**
 * What the session holds for the design lint's grounding check (decision DLT5): their own words,
 * what was forwarded or heard, and the read digests, which can say a number was certainly not
 * read. Undefined outside a person's turn, where no such record exists.
 */
export async function wordsOnRecord(auth: SessionAuth) {
  const state = await taintOf(auth);
  if (!state) return undefined;
  const held = await sessionWords(state);
  return {
    own: held.own,
    forwarded: held.read.forwarded,
    heard: held.read.heard,
    inRead: held.read.inRead,
    unseen: held.read.unseen,
    readAnything:
      held.read.unseen ||
      state.tags.some((row) =>
        Object.keys(row).some((tag) => tag.startsWith(readTagPrefix))
      ),
  };
}

/**
 * The same record for a turn already known, for the reply's names check (decision QW5): their own
 * words, what was forwarded or heard, and the read digests, by a word's stem.
 */
export async function wordsOnRecordOfTurn(turn: TurnAttributes) {
  const held = await sessionWords(await taintOfTurn(turn));
  return {
    said: [held.own, held.read.forwarded, held.read.heard],
    inRead: held.read.inRead,
  };
}
