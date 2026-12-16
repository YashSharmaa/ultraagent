/**
 * What a turn knows about itself. It travels in the auth attributes of each message,
 * because the code that handles a turn's events can run in a different process from
 * the code that received the webhook, and this is the one thing both are handed.
 */
import type { SessionContext } from "eve/context";
import { z } from "zod";
import { channelIdSchema } from "@core/control-plane/types";
import type { ChannelId } from "@core/control-plane/types";
import type { ConversationRef } from "@core/ports/channel";
import { eqModeSchema } from "@core/turn/eq/modes";
import type { EqMode } from "@core/turn/eq/modes";
import { parseTurnRoute } from "@core/turn/triage";
import type { TurnRoute } from "@core/turn/triage";
import { accessScopeForUser } from "@shared/identity/access-scope";

export const messagingAuthenticator = "messaging";

const turnAttributesSchema = z.object({
  conversationChannel: channelIdSchema,
  conversationKey: z.string().min(1),
  providerConversationId: z.string().min(1),
  deliveryHint: z.string().optional(),
  market: z.string().min(1),
  route: z.string().min(1),
  turnKey: z.string().min(1),
  inboundId: z.string().regex(/^\d+$/u),
  subjectHash: z.string().min(1),
  workspaceId: z.string().min(1),
  // Stated on each message, because a memory slot's scope has nothing else to read it from.
  personalMemory: z.enum(["on", "off"]).optional(),
  // Which inbound message this is, so everything it causes can be traced back to it.
  traceId: z.string().optional(),
  // Near a spend ceiling this turn runs on a cheaper route. See `degradedRoute`.
  spend: z.enum(["ok", "degrade"]).optional(),
  // A crisis pause is on: no tools, and a guard's rewrite cannot weaken a referral.
  crisis: z.enum(["on", "off"]).optional(),
  // A crisis referral was made on this turn, or earlier and still stands, though tools stay on: `yes`,
  // `no`, or empty where the turn read none, such as an answer to a question of ours. Read where
  // something must never be offered near a crisis (FBK17): only `no` lets it.
  referred: z.enum(["yes", "no", ""]).optional(),
  // A reading of this message found no danger, so what a model says about it starts no pause.
  dangerRead: z.enum(["clear", "unread"]).optional(),
  // They plainly asked for more than a text. See `asksForDepth`.
  replyLength: z.enum(["text", "depth"]).optional(),
  // They asked for words to send on as their own. See `asksForWordsToSend`.
  wordsToSend: z.enum(["on", "off"]).optional(),
  // Typing waits for the first words or tool call, because words may not come. `mightBeWaiting`.
  typing: z.enum(["shown", "held"]).optional(),
  // The provider's id for the message this answers in a thread, where it answers one in particular.
  threadTo: z.string().optional(),
  // The topic inside the chat it was said in (BD5), so the answer goes back there.
  topicId: z.string().optional(),
  // A group chat: the whole room reads the reply, so its tools and memory are a group's (GR4).
  surface: z.enum(["direct", "group"]).optional(),
  // A reply that started before its burst window closed is not let go before this, in epoch ms.
  sendAfter: z.string().regex(/^\d*$/u).optional(),
  // The reply's shape for this turn (the EQ round, section 2.2), as a closed code, or empty for
  // none. `held` is a crisis turn's, whatever else is on, so nothing touches its words.
  eqMode: z.union([eqModeSchema, z.literal("")]).optional(),
  // They asked something on this turn, or nobody read whether they did, so a goodbye keeps its
  // one question or offer (section 2.4).
  eqAsks: z.enum(["yes", "no"]).optional(),
  // Unasked warmth waits for 7 days after a referral or grave news in their life (EQ19).
  warmth: z.enum(["held", "open"]).optional(),
  // A reaction of ours already went on their message, so the words carry no emoji to say it again.
  reacted: z.enum(["yes", "no"]).optional(),
  // They went incognito: nothing from this conversation is kept until they end it (B4). Memory
  // still reads back and still forgets, and saves nothing (`gatedMemoryTools`).
  incognito: z.enum(["on", "off"]).optional(),
  // What their message read for health in triage (MEM-HEALTH-TYPED): a yes asks before any save on
  // this turn; `unread` is nobody having answered in time, which the consent gate never takes as no;
  // empty is a turn whose path reads no message of theirs, which has the list alone, as before.
  health: z.enum(["yes", "no", "unread", ""]).optional(),
  // R1 as the founder amended it (PSA3): `light` where the EQ read proved a plain turn light, and
  // `asked` where they asked for a GIF in their own words. Anything else, or missing, is no.
  read: z.literal("light").optional().catch(undefined),
  gif: z.literal("asked").optional().catch(undefined),
});

export interface TurnAttributes {
  readonly channel: ChannelId;
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly route: TurnRoute;
  readonly turnKey: string;
  readonly inboundId: bigint;
  readonly subjectHash: string;
  /** Absent on a session from before traces were carried. */
  readonly traceId?: string | undefined;
  readonly spend?: "ok" | "degrade" | undefined;
  /** They plainly asked for more than a text, so a longer page goes out. */
  readonly depth?: boolean | undefined;
  /** A crisis pause is on for this turn. */
  readonly crisis?: boolean | undefined;
  /** A crisis referral stands on this turn; undefined where the turn read none (FBK17). */
  readonly referred?: boolean | undefined;
  /** A reading of this message found no danger, or a referral it asked for has gone out. */
  readonly dangerRead?: boolean | undefined;
  /** This market runs without a persona until someone's age is established. */
  readonly personaOff?: boolean | undefined;
  /** What comes back is theirs to send, so a feeling in it is not this claiming one. */
  readonly wordsToSend?: boolean | undefined;
  /** Nothing has promised words yet, so typing waits until some exist. */
  readonly typingHeld?: boolean | undefined;
  /** The provider's id for the message this answers in a thread, where it answers one. */
  readonly threadTo?: string | undefined;
  /** This reply started before its burst window closed, which ends at this time. */
  readonly sendAfter?: number | undefined;
  /** A group chat, where everyone in it reads what comes back. */
  readonly inGroup?: boolean | undefined;
  /**
   * The reply's shape (`core/turn/eq/modes.ts`): for the send-time layer, the warm fallback and
   * the voice delivery. `held` on any crisis turn; undefined is no mode, as in a group.
   */
  readonly eqMode?: EqMode | undefined;
  /** They asked something, or it is not known, so a goodbye keeps its question or offer. */
  readonly eqAsks?: boolean | undefined;
  /** Unasked warmth waits (EQ19): no emoji on a celebration, and no play. */
  readonly warmthHeld?: boolean | undefined;
  /** A reaction of ours is on their message already: a celebration's words carry no emoji (EQ79). */
  readonly reacted?: boolean | undefined;
  /**
   * What their message read for health (MEM-HEALTH-TYPED, decision TQ3): `unread` where nobody
   * answered in time, so the consent gate reads the line itself. Undefined is a turn whose path
   * reads no message of theirs, or one from before this was carried: the list alone, as before.
   */
  readonly health?: "yes" | "no" | "unread" | undefined;
  /** The turn ran in incognito (RR13): its reply goes only while the window is still open (F48). */
  readonly incognito?: boolean | undefined;
  /** The EQ read proved a plain turn light (`lightRead`, PSA3). Missing is not proven. */
  readonly light?: boolean | undefined;
  /** They asked for a GIF in their own words on this turn (`asksForGif`, PSA3). Missing is no. */
  readonly gifAsked?: boolean | undefined;
}

type SessionAuth = SessionContext["session"]["auth"];

/**
 * Positive proof that this turn is not a serious moment (persona plan section 3; decisions PSV2 and
 * PSV7): no crisis pause, no warmth hold, no health yes, and a read of `play`, `celebrate`,
 * `repair`, `farewell`, or a `plain` the read proved light. No mode, and a late or missing read,
 * are no proof. The character and our unasked offers go only where this holds.
 */
export function provenLight(
  turn: Pick<
    TurnAttributes,
    "crisis" | "warmthHeld" | "health" | "eqMode" | "light"
  >
) {
  if (turn.crisis === true || turn.warmthHeld === true) return false;
  if (turn.health === "yes") return false;
  switch (turn.eqMode) {
    case "play":
    case "celebrate":
    case "repair":
    case "farewell":
      return true;
    case "plain":
      return turn.light === true;
    default:
      return false;
  }
}

/**
 * The attributes of the message driving this turn, when it came through our channel.
 * A worker session runs as the runtime and only its initiator is the person, so both
 * are read: a worker has to serve the same market as the turn that started it.
 */
export function turnAttributes(auth: SessionAuth): TurnAttributes | undefined {
  const caller = [auth.current, auth.initiator].find(
    (candidate) => candidate?.authenticator === messagingAuthenticator
  );
  if (!caller) return undefined;
  const parsed = turnAttributesSchema.safeParse(caller.attributes);
  if (!parsed.success) return undefined;
  const { data } = parsed;
  const conversation: ConversationRef = {
    channel: data.conversationChannel,
    conversationId: data.providerConversationId,
    deliveryHint: data.deliveryHint === "" ? undefined : data.deliveryHint,
  };
  return {
    channel: data.conversationChannel,
    conversationId: data.conversationKey,
    // The topic it was said in, where it was in one, so the answer goes back there (BD5).
    conversation:
      data.topicId === undefined || data.topicId === ""
        ? conversation
        : { ...conversation, threadId: data.topicId },
    market: data.market,
    route: parseTurnRoute(data.route),
    turnKey: data.turnKey,
    inboundId: BigInt(data.inboundId),
    subjectHash: data.subjectHash,
    traceId: data.traceId === "" ? undefined : data.traceId,
    spend: data.spend,
    depth: data.replyLength === "depth",
    threadTo: data.threadTo === "" ? undefined : data.threadTo,
    crisis: data.crisis === "on",
    referred:
      data.referred === "yes"
        ? true
        : data.referred === "no"
          ? false
          : undefined,
    dangerRead: data.dangerRead === "clear",
    personaOff: data.personalMemory === "off",
    wordsToSend: data.wordsToSend === "on",
    typingHeld: data.typing === "held",
    sendAfter: data.sendAfter ? Number(data.sendAfter) : undefined,
    inGroup: data.surface === "group",
    eqMode:
      data.eqMode === undefined || data.eqMode === "" ? undefined : data.eqMode,
    // Unread is a yes, so nothing is cut that they may have asked for.
    eqAsks: data.eqAsks !== "no",
    warmthHeld: data.warmth === "held",
    reacted: data.reacted === "yes",
    health:
      data.health === undefined || data.health === "" ? undefined : data.health,
    incognito: data.incognito === "on",
    light: data.read === "light",
    gifAsked: data.gif === "asked",
  };
}

/** Whether this turn is in a group, where the room reads the reply. A worker's is its parent's. */
export function inGroupChat(auth: SessionAuth) {
  return [auth.current, auth.initiator].some(
    (candidate) =>
      candidate?.authenticator === messagingAuthenticator &&
      candidate.attributes.surface === "group"
  );
}

/**
 * Whether this person's market runs without what we know about them. Each memory slot asks
 * through its scope, and a slot with no scope is off, tools and all. Every message through
 * our channel says which it is, so only a turn that says off is off.
 */
export function personalMemoryOff(auth: SessionAuth) {
  return [auth.current, auth.initiator].some(
    (candidate) =>
      candidate?.authenticator === messagingAuthenticator &&
      candidate.attributes.personalMemory === "off"
  );
}

/**
 * Whether they are incognito on this turn (B4): no memory line, health fact or correction is kept
 * from it. Only a turn whose message says on is, so one from before the attribute was carried saves
 * as it always did, and a worker's is its parent's.
 */
export function incognitoOn(auth: SessionAuth) {
  return [auth.current, auth.initiator].some(
    (candidate) =>
      candidate?.authenticator === messagingAuthenticator &&
      candidate.attributes.incognito === "on"
  );
}

/** The caller a message is sent as. Steering only needs the principal to match. */
export function messagingAuth(input: {
  readonly userId: string;
  readonly channel: ChannelId;
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly route: TurnRoute;
  readonly turnKey: string;
  readonly inboundId: bigint;
  readonly subjectHash: string;
  /** Left out, memory is on: a turn that asks for it off has to say so. */
  readonly personalMemory?: "on" | "off" | undefined;
  readonly traceId?: string | undefined;
  readonly spend?: "ok" | "degrade" | undefined;
  readonly depth?: boolean | undefined;
  readonly crisis?: boolean | undefined;
  /** A crisis referral stands: left out where the turn read none, which offers nothing (FBK17). */
  readonly referred?: boolean | undefined;
  readonly dangerRead?: boolean | undefined;
  readonly wordsToSend?: boolean | undefined;
  readonly typingHeld?: boolean | undefined;
  readonly threadTo?: string | undefined;
  readonly sendAfter?: number | undefined;
  readonly inGroup?: boolean | undefined;
  readonly eqMode?: EqMode | undefined;
  readonly eqAsks?: boolean | undefined;
  readonly warmthHeld?: boolean | undefined;
  readonly reacted?: boolean | undefined;
  /** They are incognito (B4): left out, they are not. */
  readonly incognito?: boolean | undefined;
  /** What their message read for health; left out, nothing on this path read one (MEM-HEALTH-TYPED). */
  readonly health?: "yes" | "no" | "unread" | undefined;
  /**
   * The EQ read proved a `plain` turn light (`lightRead`, R1 as amended, decision PSA3): what lets
   * the ordinary reaction GIF reach a plain turn. Left out, it is not proven.
   */
  readonly lightRead?: boolean | undefined;
  /** They asked for a GIF in their own words on this turn (`asksForGif`, PSA3). Left out, no. */
  readonly gifAsked?: boolean | undefined;
}) {
  const principalId = `better-auth:${input.userId}`;
  const attributes = {
    conversationChannel: input.channel,
    conversationKey: input.conversationId,
    providerConversationId: input.conversation.conversationId,
    market: input.market,
    route: input.route,
    turnKey: input.turnKey,
    inboundId: input.inboundId.toString(),
    subjectHash: input.subjectHash,
    personalMemory: input.personalMemory ?? "on",
    // Attributes hold strings only, and an empty one means there was none.
    traceId: input.traceId ?? "",
    spend: input.spend ?? "ok",
    crisis: input.crisis ? "on" : "off",
    referred: input.referred === undefined ? "" : input.referred ? "yes" : "no",
    dangerRead: input.dangerRead ? "clear" : "unread",
    replyLength: input.depth ? "depth" : "text",
    wordsToSend: input.wordsToSend ? "on" : "off",
    typing: input.typingHeld ? "held" : "shown",
    threadTo: input.threadTo ?? "",
    topicId: input.conversation.threadId ?? "",
    sendAfter: input.sendAfter === undefined ? "" : String(input.sendAfter),
    surface: input.inGroup ? "group" : "direct",
    eqMode: input.eqMode ?? "",
    eqAsks: input.eqAsks === false ? "no" : "yes",
    warmth: input.warmthHeld ? "held" : "open",
    reacted: input.reacted ? "yes" : "no",
    incognito: input.incognito ? "on" : "off",
    health: input.health ?? "",
    // Read by `send_reaction_gif` as `read` and `gif` (PSA3); empty is no.
    read: input.lightRead === true ? "light" : "",
    gif: input.gifAsked === true ? "asked" : "",
    workspaceId: accessScopeForUser(principalId).workspaceId,
    // Empty when a channel needs none. Attributes hold strings only.
    deliveryHint: input.conversation.deliveryHint ?? "",
  };
  return {
    attributes,
    authenticator: messagingAuthenticator,
    principalId,
    principalType: "user",
  };
}
