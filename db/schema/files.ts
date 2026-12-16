/**
 * Files made for someone: a document, a hosted page or a picture. The bytes are in the blob store
 * under a name that says nobody's name, and this row says whose they are, what they are called and
 * when they go. A title is as much what someone said as a message is, so a row goes with its
 * conversation, comes out in an export and is gone at `expiresAt`, bytes and all.
 *
 * A link to one is a token only its owner was sent, of which only a hash is kept. A hosted page
 * can also have one share link its owner made, a different token, which shows a copy without their
 * name and which they can stop.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const madeFileKinds = ["document", "page", "image"] as const;

/** What a hosted page says about itself, beside its words. */
export interface MadePageFacts {
  readonly madeFor?: string | undefined;
  /** Epoch ms of the check behind it, which the page shows. */
  readonly checkedAt: number;
  readonly sources: readonly {
    readonly title?: string | undefined;
    readonly url: string;
    /** On a card of options: its row draws this option's own page photo (CBK9). */
    readonly pictured?: boolean | undefined;
  }[];
  /**
   * On a card of options: the id of the job's `options` record its rows were drawn from (OFC1), so
   * the offer that goes with it is built from that same set, never from a later one.
   */
  readonly drawnFrom?: string | undefined;
}

export const madeFiles = pgTable(
  "made_files",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    market: text("market").notNull(),
    // The background work that made it, which hands it over with its result.
    taskId: uuid("task_id"),
    kind: text("kind", { enum: madeFileKinds }).notNull(),
    format: text("format").notNull(),
    title: text("title").notNull(),
    name: text("name").notNull(),
    mediaType: text("media_type").notNull(),
    bytes: integer("bytes").notNull(),
    blobKey: text("blob_key").notNull(),
    linkTokenHash: text("link_token_hash").unique(),
    linkExpiresAt: instant("link_expires_at"),
    page: jsonb("page").$type<MadePageFacts>(),
    // A hosted page's one share link (wave 4, A, HP6): only its hash, until its owner stops it.
    shareTokenHash: text("share_token_hash").unique(),
    shareExpiresAt: instant("share_expires_at"),
    sharedAt: instant("shared_at"),
    sentAt: instant("sent_at"),
    // "Forget X" under a legal hold keeps the row as it was and only stops its links (PR12). This
    // says so, so nothing lists, shares, draws or opens it for them again (decision XA9).
    forgottenAt: instant("forgotten_at"),
    // Someone else sent it, through people messaging (review A3): a copy in the receiver's own
    // conversation and market store, never theirs to pass on, and untrusted wherever it is read.
    // It goes with the sender too, so erasing them leaves no copy of what they sent.
    receivedFromUserId: text("received_from_user_id").references(
      () => user.id,
      { onDelete: "cascade" }
    ),
    createdAt: instant("created_at").defaultNow().notNull(),
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    index("made_files_conversation_idx").on(table.conversationId),
    index("made_files_task_idx").on(table.taskId),
    index("made_files_expires_idx").on(table.expiresAt),
    check("made_files_bytes_check", sql`${table.bytes} >= 0`),
  ]
);

export const madeFileCopyKinds = ["message", "store", "send"] as const;

/**
 * Every copy of a made thing that left our store, by the id its holder gave it (the forget
 * redesign, FGT8): each chat message that carried it (the file itself, each picture of an album,
 * a page's card, the line with its link, a share link whose preview is its card) and the file our
 * app made in their own store with `drive.file`. Every send of a made thing notes itself here first,
 * as a `send` by our own key for it, before anything goes, and is settled once what it sent is
 * noted (FGT13): a send never settled, or a thing with nothing noted at all, may have a copy out
 * whose id we do not know, so a forget never says it is gone. A forget that ends the thing reaches
 * each copy by its id, whatever its words, and says what happened to each. Ids, the store's name
 * and its own address for the file only, never a word of it; it goes with the thing and with its
 * conversation.
 */
export const madeFileCopies = pgTable(
  "made_file_copies",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    madeFileId: uuid("made_file_id")
      .notNull()
      .references(() => madeFiles.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: madeFileCopyKinds }).notNull(),
    // The channel's id for the message, the store's id for the file, or a send's own key (the
    // idempotency key it went under, which an owed message's row keeps too).
    ref: text("ref").notNull(),
    // A store copy's store (`google` or `microsoft`) and the address it opens at there.
    provider: text("provider"),
    url: text("url"),
    createdAt: instant("created_at").defaultNow().notNull(),
    // When a forget took the message back or moved the store's file to their bin (FGT8).
    endedAt: instant("ended_at"),
    // A send's: when what it put out was noted, or it was known to have put out nothing (FGT13).
    settledAt: instant("settled_at"),
  },
  (table) => [
    uniqueIndex("made_file_copies_ref_uidx").on(
      table.madeFileId,
      table.kind,
      table.ref
    ),
    index("made_file_copies_conversation_idx").on(table.conversationId),
    check(
      "made_file_copies_kind_check",
      sql`${table.kind} IN ('message', 'store', 'send')`
    ),
  ]
);
