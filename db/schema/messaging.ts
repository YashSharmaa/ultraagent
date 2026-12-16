import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type {
  ButtonRows,
  ChoiceOption,
  HandoffPurpose,
  InboundAttachment,
  SendFailureClass,
  SendLanding,
} from "@core/ports/channel";
import type { OpenOffer } from "@core/turn/offer";
import { sealedJson, sealedJsonParts, sealedText } from "../sealing/columns";
import { user } from "./auth";
import { workspaces } from "./workspaces";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** What is still owed on a send a provider asked us to hold back, and when it can go. */
export interface DeferredSend {
  /** ISO. Nothing goes before this. */
  readonly retryAt: string;
  /** ISO. Past a limit from here, it is given up on and they hear that instead. */
  readonly firstDeferredAt: string;
  /** In order, with what already landed left empty so each keeps its place and its key. */
  readonly bubbles: readonly string[];
  /** The ids of what landed before this was held back. */
  readonly landedIds: readonly string[];
  /** The newest message this answers. Absent for a line nothing can make stale. */
  readonly inboundId?: string | undefined;
  /** A question goes out as itself, with its buttons. */
  readonly choice?:
    | {
        readonly prompt: string;
        readonly options: readonly ChoiceOption[];
      }
    | undefined;
  /** Buttons under the last bubble, which go with it when it goes (LM1). */
  readonly buttons?: ButtonRows | undefined;
  /** The notice this carries, so it is only counted once it has landed. */
  readonly withNotice?: boolean | undefined;
  /** The trace this send belongs to, so it can be walked back after a wait. */
  readonly traceId?: string | undefined;
  /** A link that leaves the chat, which goes out after the words it comes with. */
  readonly handoff?:
    | {
        readonly purpose: HandoffPurpose;
        readonly url: string;
        readonly words?:
          | { readonly prompt: string; readonly button: string }
          | undefined;
      }
    | undefined;
  /** It arrives without a sound (the board, BD2), and still does when it goes later. */
  readonly quiet?: boolean | undefined;
  /** Its one celebration (BD8), kept for when it goes. */
  readonly effect?: "celebrate" | undefined;
  /**
   * The send's own words, before anything rode in it and the notice (EMC16): what a turn's answer
   * by email to a mail they wrote may carry once it goes. Left out, it carries nothing.
   */
  readonly ownWords?: readonly string[] | undefined;
}

/**
 * What each key of a held send is (DAR2): `words`, sealed together at rest (its bubbles, a question
 * with its options, a link's words, the buttons with their labels and what a copy button holds,
 * and the send's own words an answer by email carries, EMC16), or a time, id or code the sweep
 * reads in SQL, kept as it is. Every key of `DeferredSend` is named here, so one added to it does
 * not compile until it is said which it is: `ownWords` came after the sealing was written, and
 * would have been kept in the clear (SXR5).
 */
const deferredKeys = {
  retryAt: "code",
  firstDeferredAt: "code",
  bubbles: "words",
  landedIds: "code",
  inboundId: "code",
  choice: "words",
  buttons: "words",
  withNotice: "code",
  traceId: "code",
  handoff: "words",
  quiet: "code",
  effect: "code",
  ownWords: "words",
} as const satisfies Record<keyof DeferredSend, "words" | "code">;

/** What of a held send is words, sealed together at rest (DAR2, SXR5). */
export const deferredWords = Object.entries(deferredKeys).flatMap(
  ([key, kind]) => (kind === "words" ? [key] : [])
);

/**
 * One part of a bubble of a result as its first try said it (decision OWN39): a run of the row's
 * body, from `from` up to `to`, or text of ours, which is white space or the fixed line that offers
 * what a cut left out. Never a word of the body's.
 */
export type CutPart =
  | { readonly kind: "body"; readonly from: number; readonly to: number }
  | { readonly kind: "ours"; readonly text: string };

/**
 * How a result's first try was cut from its body (decision OWN39), written once, before anything
 * is sent, so every later try says the same bubbles and decides nothing again. No words.
 */
export interface ResultCut {
  /** The body's length when it was cut. At any other length the cuts no longer hold. */
  readonly chars: number;
  /** Its words went whole, not held to the bubbles' cap (FRS1, OWN5). */
  readonly depth: boolean;
  /**
   * A full answer, said as `fullAnswer` sized it: every line, in one message, with no depth page
   * and no "Want the rest?" (OWN5, QCN25). Left out on rows from before, and on any other answer.
   */
  readonly full?: boolean | undefined;
  /** A card, a photo or a file of the job's was given to carry its words. */
  readonly carried: boolean;
  /**
   * Each bubble, in order, as its parts. Left out where a bubble held anything that is neither a
   * run of the body nor ours: a later try then cuts the body again, by `depth`.
   */
  readonly bubbles?: readonly (readonly CutPart[])[] | undefined;
  /** Where in the body the one address is whose preview card showed (WV5, CBK12). */
  readonly preview?: { readonly from: number; readonly to: number } | undefined;
}

/**
 * A job's result, tried again under its key until it lands (OR-RESULTS-ONCE, decision RW1). Codes,
 * counts, places and ids only: its words are the row's own body, so a forget that reaches the body
 * reaches every try after it, and nothing here is a second copy of what anyone said.
 */
export interface SendAttempt {
  /**
   * ISO. Stamped just before the provider is called. A row still `sending` past its lease with none
   * was never tried, so it is sent; one with it may have landed.
   */
  readonly at?: string | undefined;
  /** Tries made, the first included. */
  readonly tries?: number | undefined;
  /** Tries that resent one that may have landed: the founders' one (RW2). */
  readonly resends?: number | undefined;
  /** How its last try failed. */
  readonly failure?:
    | {
        /** A port's failure class, or `blocked` for a refusal a provider answered with. */
        readonly class: SendFailureClass | "blocked";
        readonly landing: SendLanding;
        /** Sending it again under its key cannot say it twice. */
        readonly resendable: boolean;
        /** Another try could go. */
        readonly transient: boolean;
        /** ISO. A provider's wait: nothing goes before this. */
        readonly retryAt?: string | undefined;
        /** ISO. */
        readonly at: string;
      }
    | undefined;
  /** The bubbles that landed, by place, and the ids they landed as. The rest is owed. */
  readonly landedAt?: readonly number[] | undefined;
  readonly landedIds?: readonly string[] | undefined;
  /** Bubbles code settled the shape of (SH1): how many of the body's lines each holds. */
  readonly lines?: readonly number[] | undefined;
  /**
   * How many of the body's first lines tell them of a health need they let us keep (SXR3I-94):
   * every try sends them whole, on a carrier's caption or as plain text.
   */
  readonly pinned?: number | undefined;
  /** Buttons under its last bubble, our fixed words and codes, kept for the try after (LM1). */
  readonly buttons?: ButtonRows | undefined;
  /** How its first try was cut from the body, which every later try keeps to (OWN39). */
  readonly cut?: ResultCut | undefined;
  /**
   * No further try goes, written with the failure that ended it (OWN41): `lost` where every try is
   * used, a resend of one that may have landed having failed the same way among them (RW2), and
   * `refused` where the refusal would hold every time. Left out while a try may still go.
   */
  readonly ended?: "lost" | "refused" | undefined;
}

/**
 * One row per way of reaching a person. The key is what the channel itself gives,
 * because a phone number is not universal: a Telegram user has an id, and a WhatsApp
 * user with a username may have no number at all. A phone is stored when verified.
 */
export const channelIdentities = pgTable(
  "channel_identities",
  {
    channel: text("channel").notNull(),
    externalId: text("external_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // Set once, from verified evidence. People roam, so nothing silently moves them.
    market: text("market").notNull(),
    country: text("country"),
    phoneE164: text("phone_e164"),
    phoneVerifiedAt: instant("phone_verified_at"),
    // How this identity was established, such as `channel_sender`.
    method: text("method").notNull(),
    // An IANA name. Assumed from their number, or stated by them or their channel.
    timezone: text("timezone"),
    // `device` is the zone their phone or browser reported on the sign-up page (decision FI2).
    timezoneSource: text("timezone_source", {
      enum: ["assumed", "device", "stated"],
    }),
    // Past this a stated zone was only for a while, and their number's applies again.
    timezoneUntil: instant("timezone_until"),
    disclosedAt: instant("disclosed_at"),
    // What is established about their age, by what method and when. Never what they said.
    ageStatus: text("age_status", { enum: ["unknown", "adult", "minor"] })
      .default("unknown")
      .notNull(),
    ageMethod: text("age_method"),
    ageCheckedAt: instant("age_checked_at"),
    // When they were asked, so they are asked once.
    ageAskedAt: instant("age_asked_at"),
    // When a sign opened the one further question, so a sign gets one and no more.
    ageAskedAgainAt: instant("age_asked_again_at"),
    // When they corrected a stop in their own words, which they can do once.
    ageCorrectedAt: instant("age_corrected_at"),
    // Another way to reach them if this one goes. A channel's name, and the number is above.
    secondChannel: text("second_channel"),
    // When they were told of one they could use, so they are told once.
    secondChannelOfferedAt: instant("second_channel_offered_at"),
    // Their own say on spoken replies (decision VR1). Unset, a voice note or asking gets one.
    voiceReplies: text("voice_replies", { enum: ["always", "never"] }),
    // Unasked warmth waits until then after grave news in their own life (decision EQ19). A time
    // and nothing else: why is nobody's to read back, and the sweep clears it once it has passed.
    warmthHeldUntil: instant("warmth_held_until"),
    // The conversation the newest grave reading came from, so a forget of that conversation, and
    // only that one, takes the hold with it (finding 270). Null where it was not known.
    warmthHeldFrom: uuid("warmth_held_from"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.channel, table.externalId] }),
    index("channel_identities_user_idx").on(table.userId),
    index("channel_identities_phone_idx")
      .on(table.phoneE164)
      .where(sql`${table.phoneE164} IS NOT NULL`),
    check(
      "channel_identities_age_status_check",
      sql`${table.ageStatus} IN ('unknown', 'adult', 'minor')`
    ),
    check(
      "channel_identities_voice_replies_check",
      sql`${table.voiceReplies} IN ('always', 'never')`
    ),
  ]
);

/** A thread with a person on one channel. Eve sessions come and go. This stays. */
export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    channel: text("channel").notNull(),
    providerConversationId: text("provider_conversation_id").notNull(),
    // What the adapter needs back to reach this thread when no webhook is in hand.
    deliveryHint: text("delivery_hint"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    market: text("market").notNull(),
    // When they were last told they are talking to an AI, on any of the ways that counts.
    lastNoticeAt: instant("last_notice_at"),
    // While a crisis pause is on, nothing starts and nothing of ours reaches out. It says
    // nothing about why, and it is cleared when it has passed.
    crisisUntil: instant("crisis_until"),
    // Written when the purge takes their newest message, so idle time outlives the words.
    lastInboundAt: instant("last_inbound_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("conversations_provider_uidx").on(
      table.channel,
      table.providerConversationId
    ),
    index("conversations_user_idx").on(table.userId),
  ]
);

/**
 * The canonical transcript. One identity sequence covers both directions, so `id`
 * is also the order things happened in. It is what a stale reply is judged against,
 * and an inbound row with no claim is a message nobody has answered yet.
 *
 * Its words are sealed at rest (decision DAR2): `body`, `cut_at`, `offer` and a held send's words
 * in `deferred` are kept only as ciphertext, read back as words through these columns, so no
 * query searches or compares them in SQL.
 */
export const conversationMessages = pgTable(
  "conversation_messages",
  {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    direction: text("direction", { enum: ["in", "out"] }).notNull(),
    body: sealedText("conversation_messages.body")("body").notNull(),
    // Inbound. Which trace this message started, so a turn recovered later keeps it.
    traceId: text("trace_id"),
    // Inbound. When they sent it, by the channel's own clock, which after an outage is hours
    // before we read it (decision NL4). Null where the channel said nothing usable.
    occurredAt: instant("occurred_at"),
    // Inbound. Webhooks are at-least-once, and this is what makes that safe.
    providerEventId: text("provider_event_id"),
    providerMessageId: text("provider_message_id"),
    // Outbound, when one reply went as several bubbles. A person can react to any of them.
    laterProviderMessageIds: text("later_provider_message_ids").array(),
    // It went out as their notice. If a provider later says it never landed, they were not told.
    carriedNotice: boolean("carried_notice").default(false).notNull(),
    claimKey: text("claim_key"),
    claimedAt: instant("claimed_at"),
    dispatchedAt: instant("dispatched_at"),
    // Outbound.
    idempotencyKey: text("idempotency_key"),
    turnKey: text("turn_key"),
    status: text("status", {
      enum: ["received", "sending", "sent", "suppressed", "failed", "deferred"],
    }).notNull(),
    // The end of what the person actually saw, when a reply was too long to send.
    cutAt: sealedText("conversation_messages.cut_at")("cut_at"),
    // Set while the status says `deferred`. Its words are sealed together (`deferredWords`); its
    // times and codes stay, for the sweep's SQL.
    deferred: sealedJsonParts(
      "conversation_messages.deferred",
      deferredWords
    )("deferred").$type<DeferredSend>(),
    // Outbound, a job's result (RW1): when its last try reached for the provider, how it failed,
    // and what of it landed. No words.
    attempt: jsonb("attempt").$type<SendAttempt>(),
    // Outbound. What this message offered to do next, as data, so a yes runs it in code
    // (decision CC1): each pick on the card it followed, with the page it was read on.
    offer: sealedJson("conversation_messages.offer")(
      "offer"
    ).$type<OpenOffer>(),
    // Inbound files, as the adapter names them. Never a link that works on its own.
    attachments: jsonb("attachments")
      .$type<readonly InboundAttachment[]>()
      .default([])
      .notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    check(
      "conversation_messages_direction_check",
      sql`${table.direction} IN ('in', 'out')`
    ),
    check(
      "conversation_messages_status_check",
      sql`${table.status} IN ('received', 'sending', 'sent', 'suppressed', 'failed', 'deferred')`
    ),
    uniqueIndex("conversation_messages_event_uidx")
      .on(table.channel, table.providerEventId)
      .where(sql`${table.providerEventId} IS NOT NULL`),
    uniqueIndex("conversation_messages_outbound_uidx")
      .on(table.conversationId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    index("conversation_messages_conversation_idx").on(
      table.conversationId,
      table.id
    ),
    index("conversation_messages_unclaimed_idx")
      .on(table.conversationId, table.id)
      .where(sql`${table.direction} = 'in' AND ${table.claimKey} IS NULL`),
    index("conversation_messages_deferred_idx")
      .on(table.id)
      .where(sql`${table.status} = 'deferred'`),
    // The cool-off's one line, by when it last went, read with one index on the quiet path
    // (`lastCoolOffLineAt`; registry batch 7b, design 4). Its keys begin with `coolOffKeyPrefix`.
    index("conversation_messages_cool_off_idx")
      .on(table.conversationId, table.createdAt)
      .where(sql`${table.idempotencyKey} LIKE 'cool-off:%'`),
  ]
);

/**
 * Timing and closed-set tags for one turn. Epoch milliseconds, no content, so it can
 * outlive the transcript and answer "how fast are we" for every stage.
 */
export const conversationTurns = pgTable(
  "conversation_turns",
  {
    turnKey: text("turn_key").primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    market: text("market").notNull(),
    stages: jsonb("stages")
      .$type<Record<string, number>>()
      .default({})
      .notNull(),
    tags: jsonb("tags").$type<Record<string, string>>().default({}).notNull(),
    outcome: text("outcome"),
    errorCode: text("error_code"),
    createdAt: instant("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("conversation_turns_conversation_idx").on(
      table.conversationId,
      table.createdAt
    ),
  ]
);

/**
 * How a settled turn handled tools, as counts and closed codes only (TOOL-TURN-COUNTS; decision
 * IN16): the path it took, the families offered and called as bit masks over the usage families,
 * the calls the route model's stream named badly, the results parked, and the largest result's
 * size. No tool's arguments, no result and no word: every column is a number, a flag or a code the
 * database checks itself. It goes with its turn, which goes with the conversation.
 */
export const turnToolCounts = pgTable(
  "turn_tool_counts",
  {
    turnKey: text("turn_key")
      .primaryKey()
      .references(() => conversationTurns.turnKey, { onDelete: "cascade" }),
    path: text("path"),
    modelCalls: integer("model_calls").default(0).notNull(),
    toolCalls: integer("tool_calls").default(0).notNull(),
    familiesOffered: integer("families_offered").default(0).notNull(),
    familiesCalled: integer("families_called").default(0).notNull(),
    invalidInput: integer("invalid_input").default(0).notNull(),
    unknownName: integer("unknown_name").default(0).notNull(),
    notGranted: integer("not_granted").default(0).notNull(),
    parked: integer("parked").default(0).notNull(),
    largestResult: text("largest_result"),
    connections: text("connections"),
    capHit: boolean("cap_hit").default(false).notNull(),
    rerunWithTools: boolean("rerun_with_tools").default(false).notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check(
      "turn_tool_counts_path_check",
      sql`(${table.path} IS NULL OR ${table.path} IN ('reply', 'coordinator', 'trap', 'degrade'))`
    ),
    check(
      "turn_tool_counts_largest_check",
      sql`(${table.largestResult} IS NULL OR ${table.largestResult} IN ('lt_8k', 'lt_32k', 'lt_64k', 'ge_64k'))`
    ),
    check(
      "turn_tool_counts_connections_check",
      sql`(${table.connections} IS NULL OR ${table.connections} IN ('none', 'google', 'microsoft', 'both', 'other'))`
    ),
    check(
      "turn_tool_counts_counts_check",
      sql`${table.modelCalls} >= 0 AND ${table.toolCalls} >= 0 AND ${table.familiesOffered} >= 0 AND ${table.familiesCalled} >= 0 AND ${table.invalidInput} >= 0 AND ${table.unknownName} >= 0 AND ${table.notGranted} >= 0 AND ${table.parked} >= 0`
    ),
  ]
);

/**
 * Someone we declined. A hash and at most a country, nothing else: this is all an off
 * market stores, and it exists so a person is told once and not on every message. Someone
 * from a denied place leaves the hash alone.
 */
export const channelDeclines = pgTable(
  "channel_declines",
  {
    channel: text("channel").notNull(),
    handleHash: text("handle_hash").notNull(),
    country: text("country"),
    declinedAt: instant("declined_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.channel, table.handleHash] })]
);

/**
 * Where someone stands on the way in, on a channel that asks for consent first. A hash
 * and a count until they act, because a declined stranger leaves nothing else. Consent
 * given or withdrawn is also recorded here, with a digest of the wording they saw, and
 * that part stays for as long as they are served.
 */
export const channelOnboarding = pgTable(
  "channel_onboarding",
  {
    channel: text("channel").notNull(),
    handleHash: text("handle_hash").notNull(),
    stage: text("stage", {
      enum: [
        "consent_asked",
        "contact_asked",
        "closed",
        "declined",
        "admitted",
        "revoked",
      ],
    }).notNull(),
    prompts: integer("prompts").default(0).notNull(),
    promptedAt: instant("prompted_at"),
    consentedAt: instant("consented_at"),
    consentWording: text("consent_wording"),
    revokedAt: instant("revoked_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.channel, table.handleHash] }),
    check(
      "channel_onboarding_stage_check",
      sql`${table.stage} IN ('consent_asked', 'contact_asked', 'closed', 'declined', 'admitted', 'revoked')`
    ),
  ]
);

/**
 * Webhook events answered at the door, where no message row exists to dedupe on. A
 * provider's retries stop within a day, so a row is only useful for a few.
 */
export const channelDoorEvents = pgTable(
  "channel_door_events",
  {
    channel: text("channel").notNull(),
    eventId: text("event_id").notNull(),
    seenAt: instant("seen_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.channel, table.eventId] }),
    index("channel_door_events_seen_idx").on(table.seenAt),
  ]
);

/**
 * A person connected their own account so the agent can act for them. Stored from the
 * first connection, and read by nothing until replying on their behalf is built.
 */
export const channelBusinessConnections = pgTable(
  "channel_business_connections",
  {
    channel: text("channel").notNull(),
    connectionId: text("connection_id").notNull(),
    ownerHash: text("owner_hash").notNull(),
    enabled: boolean("enabled").notNull(),
    canReply: boolean("can_reply").notNull(),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.channel, table.connectionId] }),
    index("channel_business_connections_owner_idx").on(table.ownerHash),
  ]
);

/**
 * One memory document per scope, in the cell's own database. A person's memory is
 * theirs to have kept in their region, not in whichever blob store a host offers.
 */
export const memoryDocuments = pgTable(
  "memory_documents",
  {
    key: text("key").primaryKey(),
    // Whose it is, because the key is a digest nobody can work back from. It goes with them.
    workspaceId: text("workspace_id").references(() => workspaces.id, {
      onDelete: "cascade",
    }),
    content: text("content").notNull(),
    version: bigint("version", { mode: "number" }).default(1).notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [index("memory_documents_workspace_idx").on(table.workspaceId)]
);
