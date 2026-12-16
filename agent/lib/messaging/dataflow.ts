/**
 * The provenance layer on a messaging session (decisions PV1 to PV12, `core/dataflow/`). What a
 * turn registers is kept on that turn's row as a tag, `pv.flow.<n>`: digests under the
 * conversation's own key and labels, never words. A session's flow is the parts of the turns its
 * context still holds, so it ends when taint does (V30). The text behind a handle stays in this
 * process for the turn that issued it and nowhere else.
 *
 * The hooks that feed it (`noteFlow*`) and the judgement (`judgeFlowCall`) are called from
 * `taint.ts` and the tools.
 */
import { z } from "zod";
import { dataflow as settings } from "@config/settings";
import { actsOf, intentFromWords } from "@core/dataflow/acts";
import type { Intent } from "@core/dataflow/acts";
import { judgeCall } from "@core/dataflow/gate";
import type { Judgement } from "@core/dataflow/gate";
import { anyone, only, secret } from "@core/dataflow/labels";
import type { Readers, UntrustedVia } from "@core/dataflow/labels";
import { ValueFlow, flowSnapshotSchema } from "@core/dataflow/values";
import type { FlowSnapshot } from "@core/dataflow/values";
import type {
  EffectClass,
  JsonObject,
  ToolSlot,
} from "@core/control-plane/types";
import { db } from "@db";
import { recordTurnProgress, turnTagsInContext } from "@db/services/messaging";
import type { SessionContext } from "eve/context";
import { ownEntry } from "@core/control-plane/decide";
import { productionComposition } from "@compose/production";
import { turnAttributes } from "./attributes";
import { subjectHash } from "./subject";
import { logFailure } from "./trace";

type SessionAuth = SessionContext["session"]["auth"];

const partTagPrefix = "pv.flow.";
const digestChars = 22;

/** One conversation's digest, keyed from the subject-hash secret, as the read digests are (SG6). */
function digestFor(conversationId: string) {
  return (form: string) =>
    subjectHash("dataflow", `${conversationId}\u0000${form}`).slice(
      0,
      digestChars
    );
}

/** The text behind handles this process issued, by turn. Bounded; a miss only means no handle. */
const handleTexts = new Map<string, Map<string, string>>();
const turnsHeld = 200;

function rememberTexts(
  turnKey: string,
  flow: ValueFlow,
  handles: readonly string[]
) {
  const held = handleTexts.get(turnKey) ?? new Map<string, string>();
  for (const handle of handles) {
    const text = flow.textOf(handle);
    if (text !== undefined) held.set(handle, text);
  }
  handleTexts.set(turnKey, held);
  while (handleTexts.size > turnsHeld) {
    const oldest = handleTexts.keys().next().value;
    if (oldest === undefined) break;
    handleTexts.delete(oldest);
  }
}

const partSchema = z.string().transform((text, context) => {
  try {
    return flowSnapshotSchema.parse(JSON.parse(text));
  } catch {
    context.addIssue({ code: "custom", message: "not a flow part" });
    return z.NEVER;
  }
});

/** The session's flow, from the parts its context still holds, oldest first. */
async function flowOf(turn: {
  readonly conversationId: string;
  readonly turnKey: string;
}) {
  const rows = await turnTagsInContext(db, turn.conversationId);
  const parts: FlowSnapshot[] = [];
  let unreadable = false;
  for (const row of rows) {
    const tags =
      z.record(z.string(), z.string()).safeParse(row.tags).data ?? {};
    for (const [key, value] of Object.entries(tags)
      .filter(([name]) => name.startsWith(partTagPrefix))
      .toSorted(
        ([a], [b]) =>
          Number(a.slice(partTagPrefix.length)) -
          Number(b.slice(partTagPrefix.length))
      )) {
      const part = partSchema.safeParse(value);
      if (part.success) parts.push(part.data);
      else unreadable = unreadable || key !== "";
    }
  }
  const flow = ValueFlow.fromParts(digestFor(turn.conversationId), parts);
  for (const [handle, text] of handleTexts.get(turn.turnKey) ?? []) {
    flow.restoreText(handle, text);
  }
  // A part nobody can read could have been somebody else's words: count it as read (fail closed).
  if (unreadable) flow.read("", "connector", anyone);
  return flow;
}

async function keep(
  turn: { readonly turnKey: string },
  flow: ValueFlow,
  handles: readonly string[]
) {
  rememberTexts(turn.turnKey, flow, handles);
  const part = flow.takeAdded();
  if (!part) return;
  await recordTurnProgress(db, turn.turnKey, {
    tags: { [`${partTagPrefix}${String(part.next)}`]: JSON.stringify(part) },
  }).catch((cause: unknown) => {
    logFailure("dataflow record", cause);
  });
}

type Register = (flow: ValueFlow) => readonly string[];

async function noteWith(auth: SessionAuth, register: Register) {
  const turn = turnAttributes(auth);
  if (!turn) return [];
  return noteOnTurn(turn, register);
}

/** The same, for a turn known by its keys before any tool of it runs. */
async function noteOnTurn(
  turn: {
    readonly conversationId: string;
    readonly turnKey: string;
    readonly market: string;
  },
  register: Register
) {
  if ((await modeFor(turn.market)) === "off") return [];
  const flow = await flowOf(turn);
  const handles = register(flow);
  await keep(turn, flow, handles);
  return handles;
}

/** Who may read what a connector read: them and everyone on it, or a secret. */
export function readersFor(people: readonly string[] | "secret" | "public") {
  if (people === "public") return anyone;
  return people === "secret" ? secret : only(...people);
}

/** Something somebody else wrote, that a tool is about to hand the model. */
export function noteFlowRead(
  auth: SessionAuth,
  text: string,
  via: UntrustedVia,
  readers: Readers = anyone,
  fields: {
    readonly issued?: readonly string[];
    readonly senders?: readonly string[];
    readonly records?: readonly string[];
    readonly person?: readonly string[];
  } = {}
) {
  return noteWith(auth, (flow) => [
    flow.read(text, via, readers),
    ...flow.issued(fields.issued ?? [], readers),
    ...flow.senders(fields.senders ?? [], anyone),
    ...(fields.records ?? []).map((record) =>
      flow.record(record, fields.person ?? [])
    ),
  ]);
}

/** Structured fields a partner API answered, on a port that declares them trusted (PV4). */
export function noteFlowPartner(
  auth: SessionAuth,
  fields: readonly string[],
  readers: Readers = anyone
) {
  return noteWith(auth, (flow) =>
    fields.map((field) => flow.partner(field, readers))
  );
}

/**
 * They said yes to a call: its values are theirs from here (as K4), a time on their clock where
 * their zone is known, as the judge reads it (SXS2-C2-4).
 */
export function noteFlowYes(
  auth: SessionAuth,
  values: Parameters<ValueFlow["endorseCall"]>[0],
  zone?: string
) {
  return noteWith(auth, (flow) => {
    flow.endorseCall(values, zone);
    return [];
  });
}

/**
 * Their yes took an offer of ours whose values code made and showed them: those values are theirs
 * from here (as K4), on the turn that took it, before any tool of it runs (the round-2
 * diagnosis's x2 fold-in).
 */
export function noteFlowYesOnTurn(
  turn: {
    readonly conversationId: string;
    readonly turnKey: string;
    readonly market: string;
  },
  values: Parameters<ValueFlow["endorseCall"]>[0]
) {
  return noteOnTurn(turn, (flow) => {
    flow.endorseCall(values);
    return [];
  });
}

type Mode = "enforce" | "shadow" | "off";

/** The layer's mode in this market: `internal` has its own (FD1), every other status shadows. */
async function modeFor(market: string): Promise<Mode> {
  const { plane } = await productionComposition.source.effective();
  return ownEntry(plane.markets, market)?.status === "internal"
    ? settings.mode.internal
    : settings.mode.otherwise;
}

/**
 * The layer's mode for this turn's market, for a caller whose judgement failed and must still
 * know whether to ask (F2, C3B2). With no person's turn nothing is judged, so it is `off`. A read
 * of the plane that throws is the caller's to treat as `enforce`.
 */
export async function flowModeOf(auth: SessionAuth): Promise<Mode> {
  const turn = turnAttributes(auth);
  if (!turn) return "off";
  return modeFor(turn.market);
}

/**
 * The layer's judgement on a call, with its mode. In `shadow` `holds` is false and the caller
 * only counts the finding codes (never values); in `enforce` an `ask` or `refuse` holds the call.
 */
export async function judgeFlowCall(
  auth: SessionAuth,
  call: {
    readonly tool: string;
    readonly effect: EffectClass | undefined;
    readonly slots: Readonly<Record<string, ToolSlot>>;
    readonly input: JsonObject;
    readonly person: readonly string[];
    /** Their own words this turn, or the request a pick answers (PV5). */
    readonly ownThisTurn: string;
    /**
     * What else is theirs: their own words earlier in the session, and what their records say
     * (taint's `furtherBack`). Registered on this judgement only, never kept: their words are
     * already on their rows, so the flow need not hold them.
     */
    readonly alsoTheirs?: string | undefined;
    /** A yes or a standing instruction the caller already knows of. */
    readonly intent?: Intent | undefined;
    /** Their time zone, so a time is traced and shown on their clock (SXS2-C2-4). */
    readonly zone?: string | undefined;
  }
): Promise<
  | { readonly judged: Judgement; readonly mode: Mode; readonly holds: boolean }
  | undefined
> {
  const turn = turnAttributes(auth);
  if (!turn) return undefined;
  const mode = await modeFor(turn.market);
  if (mode === "off") return undefined;
  const flow = await flowOf(turn);
  if (call.ownThisTurn.trim() !== "") flow.said(call.ownThisTurn);
  if (call.alsoTheirs && call.alsoTheirs.trim() !== "")
    flow.said(call.alsoTheirs);
  const judged = judgeCall({
    flow,
    tool: call.tool,
    effect: call.effect,
    slots: call.slots,
    input: call.input,
    person: call.person,
    intent:
      call.intent ??
      intentFromWords(actsOf(call.tool, call.effect), call.ownThisTurn),
    zone: call.zone,
  });
  return {
    judged,
    mode,
    holds: mode === "enforce" && judged.verdict !== "allow",
  };
}
