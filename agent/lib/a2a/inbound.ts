/**
 * What our A2A server does for another agent calling one of our people (agent protocols, P4;
 * decisions AGP5, AGB-p4-p5-1 to AGB-p4-p5-3). A handle reaches its person only while they have it
 * on, in a market whose gate allows `a2aInbound`, from an agent that proved its own https origin
 * with a token it signed (once), that they have not blocked, within its rate. Its words are
 * screened as outside words before anything keeps them; then they become one message in the
 * person's own chat, quoted and named by the agent's web address, which does nothing by itself and
 * taints the turn that hears it. The task waits there for their answer, which only their own chat
 * gives (`agent-request-answer`, with their yes to its exact words).
 */
import { productionComposition } from "@compose/production";
import { agentPeersCopy } from "@config/copy";
import { agentProtocols } from "@config/settings";
import { offeredSkills, personAddressOf } from "@core/agent-protocols/a2a";
import type { InboundRequest, TaskRecord } from "@core/agent-protocols/a2a";
import { answeredWithTimes } from "@core/agent-protocols/find-time";
import { peerLabelOf } from "@core/agent-protocols/telegram-bots";
import { priceText } from "@core/turn/disclosure";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  keepRequest,
  noteRequestTold,
  ownerOfHandle,
  spendTokenId,
} from "@db/services/agent-peers";
import { latestDirectChatOf } from "@db/services/proactive-help";
import { takeRequestSlot } from "@db/services/request-windows";
import { firstIdentityOf } from "@db/services/web-sign-in";
import { throughTheDoor } from "../app/session";
import { readThroughScreen } from "../messaging/screen";
import { deliverWorkResult } from "../messaging/proactive";
import { subjectHash } from "../messaging/subject";
import { logFailure } from "../messaging/trace";
import { personStack } from "../person-stack";

const { a2a } = agentProtocols;

export const inboundFeature = "a2aInbound";

/** Whose handle this is, where they can be reached here now: on, through the door, served. */
export async function handleOwnerOf(handle: string, now: Date) {
  const owner = await ownerOfHandle(db, handle, now);
  if (!owner) return undefined;
  const identity = await firstIdentityOf(db, owner.userId);
  if (!identity || (await throughTheDoor(identity)) !== undefined) {
    return undefined;
  }
  // Asked as them: at `internal` the gate opens only to a founder or an accepted tester, by their
  // subject (FD2, CBT1), so a question with no subject is refused there (AGB-gate-1, AGB-gate-5).
  const subject = subjectHash(identity.channel, identity.externalId);
  const asThem = personStack({ market: identity.market, subject });
  if (!(await asThem.serves(inboundFeature))) return undefined;
  return {
    userId: owner.userId,
    market: identity.market,
    subjectHash: subject,
    blocked: owner.blocked,
    bots: owner.bots,
    handle,
  };
}

export type HandleOwner = NonNullable<
  Awaited<ReturnType<typeof handleOwnerOf>>
>;

/**
 * The calling agent, proved: its own origin from a token it signed with a key in that origin's key
 * set, for this person's address, used once. Nothing for any token that does not hold, and nothing
 * for an agent they blocked.
 */
export async function callerOf(
  owner: HandleOwner,
  origin: string,
  token: string
) {
  const now = Date.now();
  const asThem = personStack({
    market: owner.market,
    subject: owner.subjectHash,
  });
  const caller = await asThem.stack.agentPeers
    .verifyCaller(
      {
        token,
        audience: personAddressOf(origin, owner.handle),
        nowSeconds: Math.floor(now / 1000),
        limits: { maxBytes: a2a.documentBytes, timeoutMs: a2a.documentReadMs },
      },
      asThem.ctl(AbortSignal.timeout(a2a.documentReadMs + 1000))
    )
    .catch(() => undefined);
  if (!caller) return { outcome: "refused" as const };
  if (owner.blocked.includes(caller.origin))
    return { outcome: "blocked" as const };
  const first = await spendTokenId(db, {
    origin: caller.origin,
    jti: caller.jti,
    expiresAt: new Date((caller.expiresAt + 60) * 1000),
    now: new Date(now),
  });
  return first
    ? { outcome: "caller" as const, origin: caller.origin }
    : { outcome: "refused" as const };
}

/** Each agent's rate on one handle, and the handle's own, at every status: they cap programs. */
export async function withinRates(owner: HandleOwner, peerOrigin: string) {
  const now = Date.now();
  const hour = 3_600_000;
  const [peer, handle] = await Promise.all([
    takeRequestSlot(db, {
      door: "a2a_peer",
      source: `${owner.handle} ${peerOrigin}`,
      windowMs: hour,
      perSource: a2a.perPeerPerHour,
      perEveryone: 1_000_000,
      now,
    }).catch(() => false),
    takeRequestSlot(db, {
      door: "a2a_handle",
      source: owner.handle,
      windowMs: 24 * hour,
      perSource: a2a.perHandlePerDay,
      perEveryone: 1_000_000,
      now,
    }).catch(() => false),
  ]);
  return peer && handle;
}

const quoted = (text: string) => {
  const flat = text.replaceAll(/\s+/gu, " ").trim();
  return flat.length > a2a.quotedChars
    ? `${flat.slice(0, a2a.quotedChars - 1)}…`
    : flat;
};

/**
 * One request, taken: screened first (an attack, or words that could not be read, keep nothing),
 * kept once per message id, and told in their chat. What the caller is answered: its task, or why
 * not.
 */
export async function takeRequest(
  owner: HandleOwner,
  peerOrigin: string,
  request: InboundRequest,
  /** Where a sender with no task reads the answer: a bot's chat (AGR-s3-1). */
  via?: Parameters<typeof keepRequest>[1]["via"]
): Promise<
  | { readonly outcome: "task"; readonly task: TaskRecord }
  | { readonly outcome: "injected" | "unscreened" | "unavailable" }
> {
  const asThem = personStack({
    market: owner.market,
    subject: owner.subjectHash,
  });
  // An offer's payee and purpose are its words too: screened with the rest, as one text.
  const { read } = await readThroughScreen(
    asThem.stack.contentScreen,
    {
      text: [request.text, request.offer?.payee, request.offer?.purpose]
        .filter((part) => part !== undefined)
        .join("\n"),
      source: "tool_result",
    },
    asThem.ctl(AbortSignal.timeout(20_000)),
    Date.now,
    undefined,
    true,
    false,
    undefined,
    // Inside its 20 s, read once more where the guard did not answer (TKC13).
    true,
    true
  );
  if (read.status === "injected") return { outcome: "injected" };
  if (read.status === "unscreened") return { outcome: "unscreened" };
  const now = new Date();
  const kept = await keepRequest(db, {
    userId: owner.userId,
    handle: owner.handle,
    peerOrigin,
    messageId: request.messageId,
    skill: request.skill,
    text: request.text,
    contextId: request.contextId,
    offer: request.offer,
    via,
    now,
    days: a2a.requestDays,
  });
  if (!kept) return { outcome: "unavailable" };
  const task: TaskRecord = {
    taskId: kept.taskId,
    contextId: request.contextId ?? kept.taskId,
    state: "submitted",
    updatedAt: now,
  };
  if (!kept.fresh) return { outcome: "task", task };
  // Their chat hears what came in and from where. A failure to tell them keeps the request for
  // `agent-requests`, and the caller still has its task.
  const chat = await latestDirectChatOf(db, owner.userId);
  if (chat) {
    const { plane } = await productionComposition.source.effective();
    const skill = offeredSkills.find((each) => each === request.skill);
    // A meeting request is answered with a few free times at most, never the calendar (AGR-s1-1).
    // An offer names its amount and payee as the agent's, and that nothing is paid without a yes
    // to exactly those (AGR-s2-4).
    const { offer } = request;
    const text = fillName(
      plane,
      offer === undefined
        ? answeredWithTimes(skill)
          ? agentPeersCopy.meetingArrived
          : agentPeersCopy.requestArrived
        : agentPeersCopy.offerArrived
    )
      // The sender as their chat names it: an agent by its host, a bot by its username, never
      // anything it said of itself.
      .replaceAll("{{peer}}", peerLabelOf(peerOrigin))
      .replaceAll("{{kind}}", agentPeersCopy.kinds[skill ?? "other"])
      .replaceAll(
        "{{amount}}",
        offer === undefined
          ? ""
          : priceText({
              amountMinor: offer.amount_minor,
              currency: offer.currency,
            })
      )
      .replaceAll("{{payee}}", quoted(offer?.payee ?? ""))
      .replaceAll("{{purpose}}", quoted(offer?.purpose ?? ""))
      .replaceAll("{{words}}", quoted(request.text));
    await noteRequestTold(db, {
      taskId: kept.taskId,
      conversationId: chat.id,
      now,
    });
    void deliverWorkResult({
      conversationId: chat.id,
      key: `a2a-request:${kept.taskId}`,
      text,
      requestedAt: now.getTime(),
      // Whole, never cut behind "Want the rest?": the words after the quote say that nothing
      // happens unless they say so, and a long request put them in the part left out (WHN1).
      full: true,
    }).catch((cause: unknown) => {
      logFailure("a2a request notice", cause);
    });
  }
  return { outcome: "task", task };
}
