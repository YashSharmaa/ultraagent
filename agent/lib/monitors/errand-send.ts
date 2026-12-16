/**
 * The watch a send carries, as `gmail-send` takes it (ae-r1, AE1 and critic medium 9): the card's
 * line naming the watch its yes agrees to (or why there is none, with ten watched already), read as
 * the approval is asked, and the watch made once the mail went, from what the send returned. A
 * send that asks nothing, or goes from an account their reply watches do not read (WA3), carries
 * none and its card says nothing of one. A send that asks nothing, in a thread a watch of theirs
 * is live in, still joins that watch silently (core-fix, AE146), so a reply to it is placed. A watch
 * that could not be made never fails the send.
 */
import type { ToolContext } from "eve/tools";
import type { ApprovalPolicy } from "eve/tools/approval";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { asksSomething } from "@core/monitors/errand";
import { errandQuestionOf } from "@core/monitors/resolution";
import { setTimeout as delay } from "node:timers/promises";
import { errandResolution } from "@config/settings";
import type { ErrandProvisional } from "@core/monitors/errand";
import { db } from "@db";
import { listMonitors, mergeErrandWatchLook } from "@db/services/monitors";
import { turnAttributes } from "../messaging/attributes";
import { logFailure } from "../messaging/trace";
import { scheduleOwner } from "../schedules/tools";
import { resolveTurnRouting } from "../turn-routing";
import {
  counterBeforeSend,
  isErrandWatch,
  watchRoomOf,
  watchSentMail,
} from "./errand";
import type { SentWatch } from "./errand";
import { provisionalReading } from "./provisional";
import { monitorCopyOf } from "./switch";

/** What of a send's call this reads: its parties, its words, and the account it goes from. */
export interface OutgoingSend {
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  readonly body: string;
  readonly account?: string | undefined;
}

/** A call's input as an approval may hold it before it is parsed, read at this boundary. */
const sendInputSchema = z.looseObject({
  to: z.array(z.string()).default([]),
  cc: z.array(z.string()).default([]),
  bcc: z.array(z.string()).default([]),
  subject: z.string().default(""),
  body: z.string(),
  account: z.string().optional(),
});

/** Whether a send carries its own watch: it asks something, from the account watches read. */
export function carriesWatch(input: OutgoingSend) {
  return input.account === undefined && asksSomething(input.body);
}

/** The room for one more watch, read as a send's approval is asked, kept by the call's words. */
const roomAsked = new Map<
  string,
  { readonly full: boolean; readonly count: number }
>();
const roomAskedMax = 200;

function roomKey(input: OutgoingSend) {
  return JSON.stringify([
    input.to,
    input.cc,
    input.bcc,
    input.subject,
    input.body,
  ]);
}

async function noteRoom(
  session: Pick<ToolContext["session"], "id" | "auth">,
  input: OutgoingSend | undefined
) {
  if (input === undefined || !carriesWatch(input)) return;
  try {
    const owner = scheduleOwner({ session });
    const room = watchRoomOf(await listMonitors(db, owner.scope));
    roomAsked.delete(roomKey(input));
    roomAsked.set(roomKey(input), room);
    while (roomAsked.size > roomAskedMax) {
      const oldest = roomAsked.keys().next().value;
      if (oldest === undefined) break;
      roomAsked.delete(oldest);
    }
  } catch (cause) {
    logFailure("errand watch", cause);
  }
}

/**
 * The card's line about the watch: the watch its yes agrees to, or why there is none. Empty for a
 * send that carries none.
 */
export function watchLine(input: OutgoingSend) {
  if (!carriesWatch(input)) return "";
  const copy = monitorCopyOf(controlPlane);
  const room = roomAsked.get(roomKey(input));
  return room?.full === true
    ? copy.errandWatchFull.replaceAll("{{count}}", String(room.count))
    : copy.errandWatchLine;
}

/** An approval as a send's tool holds it: its request, probe and question (as keep-out's). */
interface AskingPolicy<TInput> {
  readonly request: ApprovalPolicy<TInput>;
  readonly probe?: ApprovalPolicy<TInput> | undefined;
  readonly prompt: (call: {
    readonly callId: string;
    readonly input: TInput;
  }) => string;
}

/** A send's approval, the room for its watch read first, so the card's line is the truth. */
export function withWatchRoom<
  TInput extends OutgoingSend,
  TPolicy extends AskingPolicy<TInput>,
>(policy: TPolicy & AskingPolicy<TInput>): TPolicy {
  const request: ApprovalPolicy<TInput> = async (call) => {
    const input = sendInputSchema.safeParse(call.toolInput);
    await noteRoom(call.session, input.success ? input.data : undefined);
    return policy.request(call);
  };
  return { ...policy, request };
}

/**
 * The mailbox's counter just before a send that carries a watch (ae-fix, AE87), for the watch's
 * history read to start from, and the time then, which is when they asked (core-build, AE135).
 * For a send from their own mailbox that asks nothing, the time alone, should it join a live watch
 * (AE146); undefined for one from another account. The counter is left out where it cannot be read.
 */
export async function counterForWatch(ctx: ToolContext, input: OutgoingSend) {
  if (input.account !== undefined) return undefined;
  if (!carriesWatch(input)) return { historyFrom: undefined, at: Date.now() };
  const turn = turnAttributes(ctx.session.auth);
  if (!turn || !ctx.session.auth.current) return undefined;
  const at = Date.now();
  try {
    const owner = scheduleOwner(ctx);
    const routing = await resolveTurnRouting(ctx.session.auth);
    const historyFrom = await counterBeforeSend({
      stack: productionComposition.stackFor(routing.market),
      userId: owner.scope.userId.replace(/^better-auth:/u, ""),
      market: routing.market,
      subjectHash: turn.subjectHash,
    });
    return { historyFrom, at };
  } catch (cause) {
    logFailure("errand watch counter", cause);
    return { historyFrom: undefined, at };
  }
}

/**
 * The watch a send that asked something carries, once it went: "watching" until it is answered,
 * "full" with ten watched already, "not_watched" where it could not be made. Undefined for a send
 * that carries none: one that asks nothing still joins the live watch of its thread, if there is
 * one, saying nothing of it (AE146). `before` is what `counterForWatch` read just before the send:
 * the mailbox's counter, and when the mail was about to go, which is when they asked (AE135).
 */
export async function watchAfterSend(
  ctx: ToolContext,
  input: OutgoingSend,
  sent: { readonly id: string; readonly threadId: string | undefined },
  before?: { readonly historyFrom?: string | undefined; readonly at: number }
) {
  const asks = carriesWatch(input);
  if (input.account !== undefined || (!asks && sent.threadId === undefined)) {
    return undefined;
  }
  const turn = turnAttributes(ctx.session.auth);
  if (!turn || !ctx.session.auth.current) return undefined;
  try {
    const owner = scheduleOwner(ctx);
    // A send that asks nothing reads its Message-ID only where a watch of theirs is live in its
    // thread: the join is decided again under the row's lock.
    if (
      !asks &&
      !(await listMonitors(db, owner.scope)).some(
        ({ status, target }) =>
          (status === "active" || status === "paused") &&
          isErrandWatch(target) &&
          target.threadId === sent.threadId
      )
    ) {
      return undefined;
    }
    const routing = await resolveTurnRouting(ctx.session.auth);
    const watched = await watchSentMail({
      stack: productionComposition.stackFor(routing.market),
      scope: owner.scope,
      owner: {
        userId: owner.scope.userId.replace(/^better-auth:/u, ""),
        conversationId: owner.conversation.conversationId,
        conversationChannel: owner.conversation.conversationChannel,
        channel: turn.channel,
        market: routing.market,
        subjectHash: turn.subjectHash,
        traceId: routing.traceId,
      },
      sent,
      mail: { to: input.to, cc: input.cc, subject: input.subject },
      now: Date.now(),
      askedAt: before?.at,
      historyFrom: before?.historyFrom,
      asks,
      question: asks ? errandQuestionOf(input.body) : undefined,
    });
    return asks ? watched : undefined;
  } catch (cause) {
    logFailure("errand watch", cause);
    return asks
      ? ({ outcome: "not_watched", why: "no_message_id" } as const)
      : undefined;
  }
}

/**
 * The provisional reading's leg, started beside a send that asks a question (er-r56, plan round
 * 5): run while the send waits out its 20 s, so its reply can say it. Undefined for a send that
 * asks none, or asks it in other words than a question.
 */
export function provisionalBesideSend(ctx: ToolContext, input: OutgoingSend) {
  if (!carriesWatch(input)) return undefined;
  const question = errandQuestionOf(input.body);
  const turn = turnAttributes(ctx.session.auth);
  if (question === undefined || !turn) return undefined;
  return resolveTurnRouting(ctx.session.auth)
    .then((routing) =>
      provisionalReading({
        market: routing.market,
        subject: turn.subjectHash,
        question,
        now: Date.now(),
      })
    )
    .catch((cause: unknown) => {
      logFailure("errand provisional", cause);
      return undefined;
    });
}

/**
 * The provisional reading for the send's reply: waits up to `replyWaitMs` for its leg, and hands
 * the reading back for the tool's result where it was ready by then, else undefined. Where the
 * send made a watch, the reading is kept on its log (set once): a ready one with `toldAt` set to
 * the moment this hands it to the tool's result, before any reply is written, so it is marked as
 * handed to the reply and not proven said (er-del, EL3; why EK1 never compares with it); a late one
 * when its leg settles, with no `toldAt`, so the next To party's acknowledgement or away notice
 * line carries it. The
 * case card's note shows a kept reading either way until every To party has answered. No watch, or
 * no reading, keeps nothing.
 */
export async function provisionalForReply(
  leg: Promise<ErrandProvisional | undefined> | undefined,
  watched: SentWatch | undefined
) {
  if (leg === undefined) return undefined;
  const id = watched?.outcome === "watching" ? watched.id : undefined;
  const ready = await Promise.race([
    leg.then((reading) => ({ reading })),
    delay(errandResolution.replyWaitMs).then(() => "late" as const),
  ]);
  const keepOn = async (
    reading: ErrandProvisional | undefined,
    shownAt: number | undefined
  ) => {
    if (id === undefined || reading === undefined) return;
    const now = Date.now();
    await mergeErrandWatchLook(db, {
      id,
      look: { provisional: reading, provisionalShownAt: shownAt, now },
      now,
    }).catch((cause: unknown) => {
      logFailure("errand provisional keep", cause);
    });
  };
  if (ready === "late") {
    void leg.then((reading) => keepOn(reading, undefined));
    return undefined;
  }
  const { reading } = ready;
  if (reading === undefined) return undefined;
  await keepOn(reading, Date.now());
  return {
    reading: reading.text,
    source: reading.url,
    note: "Provisional, from a public source and not yet confirmed: say it in your reply as that, with its site, and say you'll confirm with them. Their own answer governs.",
  };
}
