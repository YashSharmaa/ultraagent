/**
 * The ledger and the trace, from what the framework records about a turn. This runs for every
 * tool on every agent, because a hook sees every call, so a new tool cannot forget: what it
 * does comes from the `tools` table and nothing it has to say for itself. What stopped an
 * irreversible call from running with no row is `admitToolCall`, ahead of this. A hook cannot
 * stop a tool. It can only say what happened.
 *
 * A hook's input holds what a model wrote, so nothing here keeps any of it: tool names, ids,
 * effect classes and a keyed hash of the input, for an approval to be bound to.
 */
import { call, interaction } from "eve/events";
import type { CallObservation } from "eve/events";
import { defineHook } from "eve/hooks";
import type { HookContext } from "eve/hooks";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { toolEntryOf } from "@core/control-plane/decide";
import { irreversibleEndingOf } from "@core/audit/events";
import { toolStopReasonOf } from "@core/browser/step-records";
import type { AuditEventInput, AuditEventType } from "@core/audit/events";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { SpanName } from "@core/ports/telemetry";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import {
  noteConsentOpened,
  noteConsentSettled,
  savedWordsOf,
} from "@agent/lib/memory/capture";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { heldFor, noteSlotsApproved } from "@agent/lib/messaging/taint";
import { countToolCall, countUsage } from "@agent/lib/usage/count";
import {
  auditLater,
  logFailure,
  toolSpanId,
  traceMetric,
  traceSpan,
} from "@agent/lib/messaging/trace";

function listed<TValue extends string>(
  table: Readonly<Record<string, TValue>>,
  key: string
) {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/**
 * What a send tool answers when nothing left: taken back inside its 20 s (BD3), or with nothing it
 * could still send. The ledger then says a send was stopped, never that one went (decision XA5).
 */
/**
 * A call that ran to the end and says nothing irreversible happened (an unsubscribe where no
 * sender took it): its intent ends stopped, not done, whatever its call's status (OQ6).
 */
const didNothingIrreversible = z.looseObject({
  irreversibleDone: z.literal(false),
});

const sentNothing = z.looseObject({
  sent: z.union([z.literal(false), z.literal(0)]),
  undone: z.boolean().optional(),
  /** The last fence stopped it: a detail they asked to keep out (AE45). */
  reason: z.literal("kept_out").optional(),
});

/**
 * How many went, from a send that sends several at once (`mail-send-drafts`' `sent`), so the
 * week's brief counts emails and not sends (F63, CWK9). A send that says no number is one.
 */
const sentSeveral = z.looseObject({ sent: z.number().int().min(2) });

/**
 * The event a calendar write made or changed, as its result gives it. Everyone on it but its
 * organiser hears of the change from the calendar itself (an invitation, an update), so how many
 * that is goes on the call's ending row: "did you send it?" may then answer no for a hold that
 * reached nobody, and only for one (SXS2-C2-15's cold check). A result with no event, as a
 * delete's, says nothing of who heard, and its row says nothing either.
 */
const eventWritten = z.looseObject({
  event: z.looseObject({
    attendees: z.array(z.string()),
    organizer: z.string().nullable().optional(),
  }),
});

/** How many people besides them a call's result shows it reached, where it shows that at all. */
function othersToldBy(output: CallObservation["output"]) {
  const written = eventWritten.safeParse(output);
  if (!written.success) return undefined;
  const organizer = written.data.event.organizer?.trim().toLowerCase();
  return new Set(
    written.data.event.attendees
      .map((guest) => guest.trim().toLowerCase())
      .filter((guest) => guest !== "" && guest !== organizer)
  ).size;
}

/** What each named tool is on the ledger. Everything else goes by its effect class. */
const toolEvents = {
  "gmail-send": "send.third_party",
  "gmail-update": "connector.write",
  "gmail-draft": "connector.write",
  "calendar-create-event": "connector.write",
  "calendar-update-event": "connector.write",
  "calendar-delete-event": "connector.write",
  "outlook-send": "send.third_party",
  "outlook-update": "connector.write",
  "outlook-draft": "connector.write",
  "outlook-calendar-create-event": "connector.write",
  "outlook-calendar-update-event": "connector.write",
  "outlook-calendar-delete-event": "connector.write",
  "slack-post": "send.third_party",
  "teams-post": "send.third_party",
  // A change in one of their other apps through the catalogue (the apps round, CMCMPTOOLS3).
  "app-do": "connector.write",
  "notion-append": "connector.write",
  // Field round 3c (F07, CWK4 and CWK5): a new GitHub issue, a Linear change, a Notion row.
  "notion-add-row": "connector.write",
  "linear-update": "connector.write",
  "github-create-issue": "connector.write",
  "crm-update": "connector.write",
  "crm-create-contact": "connector.write",
  // A marketing email draft in their HubSpot, never sent (B2HSM).
  "marketing-email-draft": "connector.write",
  "inbox-act": "connector.write",
  // It reaches the sender: a POST to its address, or a mail from their account (FJ3).
  "mail-unsubscribe": "send.third_party",
  "mail-draft-reply": "connector.write",
  "mail-send-drafts": "send.third_party",
  "on-behalf-reply": "send.third_party",
  fill_from_vault: "vault.item_used",
  fill_code_from_vault: "vault.item_used",
  upload_file: "send.third_party",
  fill_from_link: "purchase.credential_issued",
  share_page: "page.shared",
  "agent-email-send": "send.third_party",
  // A2A: a message to another agent, and an answer to one that asked them (P4, P5).
  agent_ask: "send.third_party",
  "agent-request-answer": "send.third_party",
  // A post in their name on LinkedIn, through its own API, after a yes on its exact words (8G).
  "linkedin-post": "send.third_party",
  // Field round 2. An order, a ride or a cancel on a provider, after a yes on its exact total or
  // fee (C1, ORT2), and a report to it.
  order_place: "purchase.submitted",
  order_cancel: "purchase.submitted",
  order_issue: "send.third_party",
  // Tickets bought on one yes to the seats, fees and total; a cancel and the appointment writes
  // on the seller's or the provider's record (C2, TX-7).
  buy_tickets: "purchase.submitted",
  // A partner flight or stay paid, changed or cancelled (BT item 5; WTP3).
  manage_trip: "purchase.submitted",
  cancel_tickets: "connector.write",
  book_appointment: "connector.write",
  change_appointment: "connector.write",
  cancel_appointment: "connector.write",
  // A cancel or a return asked of the store itself (C3, AST1); the ledger has no follow-up type.
  after_sale_cancel: "send.third_party",
  after_sale_return: "send.third_party",
  // A call filed to their team's Drive folder: one Doc and one tracker row (B10-7, RTP4).
  "meeting-digest": "connector.write",
  // Their words to another person through us (PX3, AF14): the name and subject's hash, never words.
  "people-say": "send.third_party",
} as const satisfies Readonly<Record<string, AuditEventType>>;

/** One input field, and nothing else a model wrote. It is the action's own closed list. */
const browserAction = z.object({ action: z.string() });
const browserCommit = z.object({ commit: z.object({ site: z.string() }) });

/**
 * What a row says it did has to be what happened. Listing or looking at a session opens nothing,
 * closing one does not delete their profile, and a worker that was started can stop before it
 * opens anything, so only a create says a browser was opened.
 */
function namedEventOf(
  name: string,
  input: CallObservation["input"]
): AuditEventType | undefined {
  // A browser press that commits them is asked about, bound and pressed once: it is on record.
  if (name === "browser_act") {
    return browserCommit.safeParse(input).success
      ? "purchase.submitted"
      : undefined;
  }
  if (name === "manage_browsers") {
    const asked = browserAction.safeParse(input);
    return asked.success && asked.data.action === "create"
      ? "browser.session_opened"
      : undefined;
  }
  return listed(toolEvents, name);
}

/** A read from a connection someone made, one row per turn per connector. */
const connectorReads: ReadonlySet<string> = new Set([
  "mail",
  "calendar",
  "contacts",
]);

/** What a tool is in a trace beyond being a tool call, for those section 7.2 of the research names. */
function namedSpanOf(name: string): SpanName | undefined {
  if (name === "fill_from_vault") return "vault.fill";
  if (name === "manage_browsers") return "browser.session";
  if (!/^(?:personal_info|profile|workstreams)__/u.test(name)) return undefined;
  return /__(?:find|read|list|search|get)/u.test(name)
    ? "memory.search"
    : "memory.write";
}

function whoAndWhere(ctx: Pick<HookContext, "session">) {
  const turn = turnAttributes(ctx.session.auth);
  if (turn) {
    return {
      subject: turn.subjectHash,
      market: turn.market,
      channel: turn.channel,
      traceId: turn.traceId,
      turnKey: turn.turnKey,
      // What triage decided the turn needs: chat, tools or work. Never read from their words here.
      route: turn.route,
    };
  }
  // A background worker, or a browser run under one, has no turn. It is on the ledger all the
  // same, under the person and trace of the job it serves.
  const worker = taskWorkerIdentity(ctx.session.auth);
  return worker
    ? {
        subject: worker.subjectHash,
        market: worker.market,
        channel: worker.channel,
        traceId: worker.traceId,
        turnKey: `task:${worker.taskId}`,
        route: undefined,
      }
    : undefined;
}

/**
 * Compactions whose start this process saw, by the framework's change id, so the span can say how
 * long one took and what started it: a threshold, with the history's size then, or a turn's end
 * asking (CX-COUNT). Bounded, since a start whose end lands on another replica is never collected.
 */
const compactionsOpen = new Map<
  string,
  { readonly at: number; readonly inputTokens: number | undefined }
>();
const mostCompactionsOpen = 500;

function compactionStarted(
  changeId: string,
  at: number,
  inputTokens: number | undefined
) {
  if (compactionsOpen.size >= mostCompactionsOpen) {
    const oldest = compactionsOpen.keys().next();
    if (!oldest.done) compactionsOpen.delete(oldest.value);
  }
  compactionsOpen.set(changeId, { at, inputTokens });
}

function compactionSettled(changeId: string) {
  const started = compactionsOpen.get(changeId);
  compactionsOpen.delete(changeId);
  return started;
}

/** A compaction stopped or cut short did not fail: it is skipped, and only a failure is failed. */
function compactionOutcomeOf(outcome: string) {
  if (outcome === "completed") return "ok" as const;
  if (outcome === "failed") return "failed" as const;
  return "skipped" as const;
}

type Where = NonNullable<ReturnType<typeof whoAndWhere>>;

function record(
  where: Where,
  event: Omit<AuditEventInput, "subject" | "market" | "channel" | "traceId">
) {
  auditLater({
    ...event,
    subject: where.subject,
    market: where.market,
    channel: where.channel,
    traceId: where.traceId,
  });
}

/** Which row a finished tool leaves, if it leaves one. */
function settledEvent(
  name: string,
  callId: string,
  entry:
    | { readonly effectClass: string; readonly port?: string | undefined }
    | undefined,
  outcome: string | undefined,
  context: {
    readonly traceId: string | undefined;
    readonly input: CallObservation["input"];
    readonly output: CallObservation["output"];
  }
):
  | Omit<AuditEventInput, "subject" | "market" | "channel" | "traceId">
  | undefined {
  if (!entry) return undefined;
  const { traceId, input } = context;
  const ranToTheEnd = outcome === "completed";
  const named = namedEventOf(name, input);
  const stopped =
    named === "send.third_party" && ranToTheEnd
      ? sentNothing.safeParse(context.output)
      : undefined;
  if (stopped?.success) {
    return {
      type: "send.blocked",
      actor: { kind: stopped.data.undone === true ? "user" : "agent" },
      effectClass: "irreversible",
      target: { kind: "tool_call", id: callId },
      reasonCode:
        stopped.data.undone === true ? "undone" : (stopped.data.reason ?? name),
      dedupeKey: `tool:${callId}:send.blocked`,
    };
  }
  if (named && ranToTheEnd) {
    const several =
      named === "send.third_party"
        ? sentSeveral.safeParse(context.output).data?.sent
        : undefined;
    return {
      type: named,
      itemCount: several,
      actor: { kind: "agent" },
      effectClass:
        entry.effectClass === "irreversible" ? "irreversible" : "reversible",
      target: { kind: "tool_call", id: callId },
      reasonCode: name,
      // A worker's browser under a turn's `run_browser` is one browser to the person asking.
      dedupeKey:
        named === "browser.session_opened" && traceId
          ? `browser:${traceId}`
          : `tool:${callId}:${named}`,
    };
  }
  if (name === "fill_from_vault") {
    // Said no to, or stopped by something: nothing of theirs went anywhere, and that is on record.
    return {
      type: "vault.use_refused",
      actor: { kind: "agent" },
      effectClass: "irreversible",
      target: { kind: "tool_call", id: callId },
      reasonCode: outcome ?? "unknown",
      dedupeKey: `tool:${callId}:vault.use_refused`,
    };
  }
  if (
    entry.effectClass === "read" &&
    entry.port !== undefined &&
    connectorReads.has(entry.port) &&
    ranToTheEnd
  ) {
    return {
      type: "connector.read",
      actor: { kind: "agent" },
      effectClass: "read",
      target: { kind: "connector", id: entry.port },
      reasonCode: name,
      // The same key the gate uses, so a read seen from both sides is one row.
      dedupeKey: traceId
        ? `connector.read:${traceId}:${entry.port}`
        : undefined,
    };
  }
  return undefined;
}

/**
 * It was given an intent row before it ran, so it gets an ending too, however it went: done only
 * when it ran to the end, and otherwise stopped, with how (OQ6). A finished call whose result
 * shows how many people besides them it reached (a calendar write's guests) keeps that count,
 * and nothing of who they are (SXS2-C2-15's cold check).
 */
function intentEnding(
  name: string,
  callId: string,
  outcome: string | undefined,
  othersTold?: number
) {
  return {
    type: irreversibleEndingOf(outcome),
    actor: { kind: "agent" as const },
    effectClass: "irreversible" as const,
    target: { kind: "tool_call", id: callId },
    decision: outcome ?? "unknown",
    reasonCode: name,
    itemCount: outcome === "completed" ? othersTold : undefined,
    dedupeKey: `done:${callId}`,
  };
}

function durationOf(observed: CallObservation | undefined, now: number) {
  const started = observed?.startedAt
    ? Date.parse(observed.startedAt)
    : undefined;
  return { startedAt: started ?? now, durationMs: started ? now - started : 0 };
}

/** Tools whose refused or failed call says why on its span (BW23): the browser's, a fetch. */
function saysWhyStopped(name: string, port: string | undefined) {
  return port === "browser" || name === "web_fetch";
}

async function onCallSettled(
  callId: string,
  outcome: string | undefined,
  ctx: HookContext,
  settled: {
    /** The thrown error's class name, as eve keeps it: our own stops carry their code there. */
    readonly errorName?: string | undefined;
    readonly refusedBy?: "policy" | "person" | undefined;
  } = {}
) {
  const where = whoAndWhere(ctx);
  if (!where) return;
  const observed = call(ctx.view, callId);
  const name = observed?.name;
  if (!name) return;
  const { plane } = await productionComposition.source.effective();
  const entry = toolEntryOf(plane, name);
  const now = ctx.now.getTime();
  const { startedAt, durationMs } = durationOf(observed, now);
  const spanned = {
    trace: where.traceId
      ? { traceId: where.traceId, turnKey: where.turnKey }
      : undefined,
    startedAt,
    endedAt: startedAt + durationMs,
    outcome:
      outcome === "completed"
        ? ("ok" as const)
        : outcome === "rejected"
          ? ("denied" as const)
          : ("failed" as const),
    errorTag: outcome === "completed" ? undefined : outcome,
    attributes: {
      market: where.market,
      channel: where.channel,
      tool_name: name,
      tool_call_id: callId,
      effect_class: entry?.effectClass,
      port: entry?.port,
      // Why a browser step or a fetch did not go through, as a code from a closed list, where the
      // span said only "rejected" or "failed" (BW23). Never the error's words.
      reason_code: saysWhyStopped(name, entry?.port)
        ? toolStopReasonOf({
            tool: name,
            outcome,
            errorName: settled.errorName,
            refusedBy: settled.refusedBy,
          })
        : undefined,
    },
  };
  traceSpan(observed.kind === "agent" ? "subagent.run" : "tool.execute", {
    ...spanned,
    spanId: toolSpanId(callId),
  });
  const namedSpan = namedSpanOf(name);
  if (namedSpan) {
    // The stop's code is the call's span's alone (BW26): on a named span it is not allowed, and
    // would be counted as an unknown attribute, which pages (AL8).
    traceSpan(namedSpan, {
      ...spanned,
      attributes: { ...spanned.attributes, reason_code: undefined },
      parentSpanId: toolSpanId(callId),
    });
  }
  const event = settledEvent(name, callId, entry, outcome, {
    traceId: where.traceId,
    input: observed.input,
    output: observed.output,
  });
  if (entry?.effectClass === "irreversible") {
    // A send taken back in its window ran to the end and did nothing, and says so.
    const undone =
      event?.type === "send.blocked" && event.reasonCode === "undone";
    const nothingDone =
      outcome === "completed" &&
      didNothingIrreversible.safeParse(observed.output).success;
    record(
      where,
      intentEnding(
        name,
        callId,
        undone ? "undone" : nothingDone ? "nothing_done" : outcome,
        othersToldBy(observed.output)
      )
    );
  }
  if (event) record(where, event);
  // Counted per family for their own card, never by what the tool was given (OV8).
  countToolCall({
    subject: where.subject,
    market: where.market,
    tool: name,
    outcome,
    at: now,
  });
}

function onInteractionOpened(
  interactionId: string,
  kind: string,
  callId: string | undefined,
  ctx: HookContext
) {
  if (kind !== "approval") return;
  const where = whoAndWhere(ctx);
  if (!where) return;
  const observed = callId ? call(ctx.view, callId) : undefined;
  record(where, {
    type: "approval.requested",
    actor: { kind: "agent" },
    approvalId: interactionId,
    // Bound to the exact action, by a hash of it under this person's own key.
    target: {
      kind: "action",
      id: JSON.stringify([
        observed?.name ?? "unknown",
        observed?.input ?? null,
      ]),
    },
    reasonCode: observed?.name,
    dedupeKey: `approval:${interactionId}:requested`,
  });
  countUsage(where.subject, where.market, {
    type: "approval",
    at: ctx.now.getTime(),
    outcome: "asked",
  });
  // The health question is the consent funnel's: asked, or asked again (memory/I6).
  const turn = turnAttributes(ctx.session.auth);
  if (turn) {
    void noteConsentOpened({
      turn,
      interactionId,
      toolName: observed?.name,
      saved: savedWordsOf.parse(observed?.input),
    });
  }
}

const approvalEndings = {
  accepted: "approval.granted",
  declined: "approval.denied",
  expired: "approval.expired",
  withdrawn: "approval.expired",
  abandoned: "approval.expired",
  interrupted: "approval.expired",
} as const satisfies Readonly<Record<string, AuditEventType>>;

function onInteractionSettled(
  interactionId: string,
  kind: string | undefined,
  outcome: string,
  openedAt: string | undefined,
  ctx: HookContext,
  held?: { readonly gate: string; readonly hold: string }
) {
  if (kind !== "approval") return;
  const where = whoAndWhere(ctx);
  if (!where) return;
  const type: AuditEventType | undefined = listed(approvalEndings, outcome);
  if (!type) return;
  record(where, {
    type,
    actor: { kind: "user" },
    approvalId: interactionId,
    decision: outcome,
    dedupeKey: `approval:${interactionId}:settled`,
  });
  // By the gate that raised it and why, or `none` for a tool's own question (EV7, LA9).
  traceMetric("approval.rate", 1, {
    market: where.market,
    result: outcome,
    gate: held?.gate ?? "none",
    hold: held?.hold ?? "none",
  });
  // How the health question ended, where this was it (memory/I6).
  const turn = turnAttributes(ctx.session.auth);
  if (turn) void noteConsentSettled({ turn, interactionId, outcome });
  if (outcome === "accepted" || outcome === "declined") {
    countUsage(where.subject, where.market, {
      type: "approval",
      at: ctx.now.getTime(),
      outcome: outcome === "accepted" ? "granted" : "denied",
    });
  }
  if (openedAt) {
    const startedAt = Date.parse(openedAt);
    traceMetric("approval.latency", ctx.now.getTime() - startedAt, {
      market: where.market,
      result: outcome,
    });
    traceSpan("approval.wait", {
      trace: where.traceId
        ? { traceId: where.traceId, turnKey: where.turnKey }
        : undefined,
      startedAt,
      endedAt: ctx.now.getTime(),
      outcome: outcome === "accepted" ? "ok" : "denied",
      attributes: { approval_id: interactionId, market: where.market },
    });
  }
}

/** Each of these runs on the framework's own path, so none of them may throw or wait long. */
function guarded(where: string, work: () => void | Promise<void>) {
  return (async () => {
    try {
      await work();
    } catch (cause) {
      logFailure(`capture ${where}`, cause);
    }
  })();
}

/** The same hook for the root agent and for every worker, so nothing runs unseen. */
export function captureHook() {
  return defineHook({
    events: {
      "call.settled": (event, ctx) =>
        guarded("call", () =>
          onCallSettled(event.data.callId, event.data.outcome, ctx, {
            errorName: event.data.error?.name,
            refusedBy:
              event.data.cause === undefined
                ? undefined
                : "policy" in event.data.cause
                  ? "policy"
                  : "person",
          })
        ),
      "interaction.opened": (event, ctx) =>
        guarded("interaction", () => {
          const { interactionId, request, subject, origin } = event.data;
          const callId =
            "callId" in subject ? subject.callId : origin?.call?.callId;
          onInteractionOpened(interactionId, request.kind, callId, ctx);
        }),
      "interaction.settled": (event, ctx) =>
        guarded("interaction", async () => {
          const { interactionId, outcome } = event.data;
          // From the session, because this can land on another replica from where it opened.
          const asked = interaction(ctx.view, interactionId);
          const askedCall = asked?.call?.callId
            ? call(ctx.view, asked.call.callId)
            : undefined;
          const held =
            asked?.request.kind === "approval"
              ? await heldFor(ctx.session.auth, asked.call?.callId).catch(
                  () => undefined
                )
              : undefined;
          onInteractionSettled(
            interactionId,
            asked?.request.kind,
            outcome,
            askedCall?.startedAt,
            ctx,
            held
          );
          // A yes to a value is why it is not asked about again. This sees every tool, a workflow
          // tool included, and is awaited ahead of the call it was a yes to.
          const approvedInput = jsonObjectSchema.safeParse(askedCall?.input);
          if (
            asked?.request.kind === "approval" &&
            outcome === "accepted" &&
            askedCall?.name &&
            approvedInput.success
          ) {
            await noteSlotsApproved(
              ctx.session.auth,
              askedCall.name,
              approvedInput.data
            );
          }
        }),
      "context.started": (event, ctx) =>
        guarded("compaction", () => {
          const { changeId, kind, trigger } = event.data;
          if (kind !== "compaction") return;
          compactionStarted(changeId, ctx.now.getTime(), trigger?.inputTokens);
        }),
      "context.settled": (event, ctx) =>
        guarded("compaction", () => {
          const where = whoAndWhere(ctx);
          if (!where || event.data.kind !== "compaction") return;
          const settledAt = ctx.now.getTime();
          const started = compactionSettled(event.data.changeId);
          // By outcome and by the route of the turn it followed, with how big the history was when
          // a threshold started it, and how long it took when its start was seen here (CX-COUNT,
          // decision IN13). A summary's own tokens are on its `model.call` span (work `compaction`).
          traceSpan("compaction.run", {
            trace: where.traceId
              ? { traceId: where.traceId, turnKey: where.turnKey }
              : undefined,
            startedAt: started?.at ?? settledAt,
            endedAt: settledAt,
            outcome: compactionOutcomeOf(event.data.outcome),
            attributes: {
              market: where.market,
              route: where.route,
              trigger:
                started === undefined
                  ? undefined
                  : started.inputTokens === undefined
                    ? "manual"
                    : "threshold",
              input_tokens: started?.inputTokens,
            },
          });
        }),
      "task.ended": (event, ctx) =>
        guarded("task", () => {
          const where = whoAndWhere(ctx);
          if (!where) return;
          traceSpan("job.background", {
            trace: where.traceId
              ? { traceId: where.traceId, turnKey: where.turnKey }
              : undefined,
            startedAt: ctx.now.getTime(),
            outcome: event.data.outcome === "completed" ? "ok" : "failed",
            attributes: {
              market: where.market,
              // The task's own id, so the job can be told from another one on this trace.
              schedule_id: event.data.taskId,
            },
          });
        }),
    },
  });
}
