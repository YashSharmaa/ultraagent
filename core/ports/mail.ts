import type { InboundWebhook } from "./channel";
import type { Ctl } from "./common";
import type { ConnectorAccess } from "./connector";

/**
 * A mailbox's push, once its sender is proven (decision GPU2): which mailbox changed and its own
 * change counter, and nothing else. No message, no id of one, no word of anyone's.
 */
export interface MailPushPing {
  readonly address: string;
  /** The mailbox's change counter, digits only. */
  readonly historyId: string;
  /** When the vendor published it, epoch ms, for the lag count alone. */
  readonly publishedAt: number | undefined;
}

/** Why a push was refused, as a closed code (GPU11). */
export const mailPushRefusals = [
  "no_token",
  "bad_token",
  "wrong_audience",
  "wrong_signer",
  "wrong_subscription",
  "bad_shape",
  "keys_unavailable",
] as const;

export type MailPushRefusal = (typeof mailPushRefusals)[number];

export type MailPushReceipt =
  | { readonly outcome: "accepted"; readonly ping: MailPushPing }
  | {
      readonly outcome: "rejected";
      readonly status: 400 | 401 | 403 | 503;
      readonly reason: MailPushRefusal;
    };

/** What a mailbox's history says since a counter: whether mail came in, never which. */
export type MailInboxChange =
  | { readonly added: boolean; readonly historyId: string }
  | { readonly expired: true };

/**
 * The headers that say what a reply is and what it answers (ae-r1, AE2), read only where a caller
 * asked for them (`replyHeaders`): an errand watch. Data a sender wrote, read by code alone, and
 * never handed to a model. `authenticationResults` is the topmost such header only, which the
 * receiving mailbox stamps itself; one further down a sender can forge (critic low 17).
 */
export interface MailReplyHeaders {
  /** RFC 3834's Auto-Submitted, as written. */
  readonly autoSubmitted: string | undefined;
  /** X-Autoreply or X-Autorespond, as written. */
  readonly autoReply: string | undefined;
  readonly precedence: string | undefined;
  readonly inReplyTo: string | undefined;
  readonly references: string | undefined;
  readonly authenticationResults: string | undefined;
  /** X-Failed-Recipients, on a bounce (critic low 18). */
  readonly failedRecipients: string | undefined;
  readonly cc: string | undefined;
  /**
   * List-Unsubscribe and List-Id, as written (ae-decouple, AE98): a mail that carries either went
   * to a list, so a domain alone never places it as a reply.
   */
  readonly listUnsubscribe: string | undefined;
  readonly listId: string | undefined;
}

/** One message as a list shows it: who, when, what about. Words other people wrote. */
export interface MailMessageSummary {
  readonly id: string;
  readonly threadId: string;
  readonly from: string | undefined;
  readonly to: string | undefined;
  /** The Cc header, where a read of headers alone asked for it (`headersOnly`, OWN2). */
  readonly cc?: string | undefined;
  readonly subject: string | undefined;
  readonly date: string | undefined;
  /** The RFC 5322 Message-ID, for a reply to thread under. */
  readonly messageId: string | undefined;
  readonly snippet: string;
  readonly labels: readonly string[];
  /**
   * It carries List-Id or List-Unsubscribe, where a read of headers alone asked (`headersOnly`,
   * OWN2): it went to a list, so a count of who they write with leaves it out.
   */
  readonly listed?: boolean | undefined;
  /**
   * Its own headers say a program sent it, where a read of headers alone asked (`headersOnly`,
   * QCN2): RFC 3834's Auto-Submitted other than "no", or a Precedence of bulk, list, junk or
   * auto_reply. A count of whom they owe a reply never counts it as a person's mail.
   */
  readonly automated?: boolean | undefined;
  /**
   * A delivery failure's own addresses, read by form where a read of headers alone asked (OWN80):
   * the recipients a notice of a failure names in its X-Failed-Recipients header. Never a word of
   * its body.
   */
  readonly bounced?: readonly string[] | undefined;
  /**
   * The Message-IDs a delivery failure answers (its In-Reply-To and References), where it names
   * any bounced (sb-fix-1, F15): a bounce counts only where one is a message of their own sent mail
   * to the address it names.
   */
  readonly bounceRefersTo?: readonly string[] | undefined;
  /** Only where the read asked for them (`replyHeaders`). */
  readonly replyHeaders?: MailReplyHeaders | undefined;
  /** When the mailbox received it, epoch ms, where the vendor says (for the latency count). */
  readonly receivedAt?: number | undefined;
  /**
   * The mailbox's change counter of the change that added it, digits only, where a history read
   * handed it over (round 7, R7-2): one read serves every consumer of the mailbox, and a consumer
   * whose own counter is at or past this has had it. Undefined where the vendor gave the change no
   * counter, and then every consumer takes it, its own seen ids deciding.
   */
  readonly addedIn?: string | undefined;
}

/**
 * What a mailbox's history says since a counter, message by message (ae-r1, AE4): each new
 * message's summary with its reply headers, every folder but their own sent mail and drafts, spam
 * included, and the newest counter. A mail they sent themselves came in to them, so it is handed
 * over with its labels (round 7, R7-12), and a consumer that never reads their own mail leaves it
 * out by its `SENT` label. A counter too old to read is `expired`.
 */
export type MailAddedSince =
  | {
      readonly messages: readonly MailMessageSummary[];
      readonly historyId: string;
      /**
       * The mailbox's own word that the read reached its newest change (esc, EX4): every message
       * added since the counter was read. Left out or false, more may be waiting, and a read that
       * must see everything (an escalation's last look) reads it as not read.
       */
      readonly complete?: boolean | undefined;
    }
  | { readonly expired: true };

export interface MailAttachment {
  readonly attachmentId: string;
  readonly filename: string;
  readonly size: number;
}

export interface MailMessage extends MailMessageSummary {
  /** Plain text, or the words of the HTML part with its tags taken out. Unredacted here. */
  readonly body: string;
  readonly attachments: readonly MailAttachment[];
}

export interface MailThread {
  readonly id: string;
  readonly messages: readonly MailMessage[];
}

export const mailOrganizeActions = [
  "archive",
  "move_to_inbox",
  "mark_read",
  "mark_unread",
  "star",
  "unstar",
  // Into their Trash, where it waits 30 days and they can take it back (FJ2): never deleted for
  // good, so it is undoable as an archive is.
  "trash",
] as const;

export type MailOrganizeAction = (typeof mailOrganizeActions)[number];

/**
 * One message's own way off its sender's list, as its headers give it (RFC 2369, RFC 8058;
 * decision FJ3). The sender wrote every word of these: they are data, read by code alone, never
 * shown to a model as an instruction.
 */
export interface MailUnsubscribeHeaders {
  readonly messageId: string;
  /** The From header, as the vendor gives it. */
  readonly from: string | undefined;
  readonly listUnsubscribe: string | undefined;
  readonly listUnsubscribePost: string | undefined;
}

/** What a one-click unsubscribe got back. Anything but `accepted` changed nothing we know of. */
export type OneClickOutcome = "accepted" | "refused" | "unreachable";

/**
 * A file that goes with a mail, such as the invoice a chaser is about (F93, CWK8). Its bytes are
 * read from what we made and kept, never from a model, and its name is shown in the question.
 */
export interface MailOutgoingAttachment {
  readonly filename: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

/** What leaves in the person's name. Plain text, and any files it carries. */
export interface MailOutgoing {
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  readonly body: string;
  /** The vendor's thread, so a reply lands in the conversation it answers. */
  readonly threadId?: string | undefined;
  /** The Message-ID it answers, for In-Reply-To and References. */
  readonly inReplyTo?: string | undefined;
  /** Stable per approved call, so a retry cannot send twice where the vendor dedupes on it. */
  readonly idempotencyId: string;
  /**
   * Files it carries, each named in the question that asked for it. A vendor's own limit is the
   * adapter's: past it, `mail.too_large`, and nothing is sent or saved.
   */
  readonly attachments?: readonly MailOutgoingAttachment[] | undefined;
}

/**
 * Reads on demand, with nothing copied in bulk. Sending is gated as an irreversible action
 * before it reaches here, and every call carries the person's own access.
 */
/**
 * What a search read, newest first. `unreadIds` are messages it found and could not read once its
 * tries again were spent (a rate, the vendor's own fault), so a caller says how many and offers to
 * try the rest rather than losing what was read (GRL6). Absent or empty, it read them all.
 */
export type MailSearchResult = readonly MailMessageSummary[] & {
  readonly unreadIds?: readonly string[] | undefined;
  /**
   * The mailbox's own word on whether more matched than it handed over (SF5): true where it gave
   * a next page, false where it gave none. Absent, it did not say, and nothing reads it as all.
   */
  readonly more?: boolean | undefined;
  /**
   * Where a newest-first read stopped being whole (decision OWN2): how many of what it hands back,
   * from the newest, were read with nothing it listed between them left unread. Every match newer
   * than the last of these was read. Set where it could not read one it listed (`unreadIds`);
   * absent, every one it listed was read, and `more` says whether it listed them all.
   */
  readonly wholeFirst?: number | undefined;
  /**
   * Messages a thread read of headers alone brought back that the listing did not name (QCN30):
   * an older part of a conversation a later listing may name. Each as a read of it alone would
   * hand it back; a caller paging on gives them back as `held`, so none is read twice.
   */
  readonly alsoRead?: readonly MailMessageSummary[] | undefined;
};

export interface MailPort {
  search(
    query: {
      readonly access: ConnectorAccess;
      readonly text: string;
      readonly maxResults: number;
      /**
       * Only their sent mail, newest first, where the mailbox keeps a folder for it: how they
       * write is learnt from it (W-13, for Outlook too since wave 9, 9E, WA10). Left out, the
       * search is as `text` says.
       */
      readonly folder?: "sent" | undefined;
      /**
       * The caller shows what was read and says how many were not (`unreadIds`), as the inbox card
       * does. Left out, a search that could not read every message it found fails whole, so no
       * caller shows part of a list as all of it (GRV4).
       */
      readonly partial?: boolean | undefined;
      /** Each message's reply headers too (ae-r1, AE2): an errand watch's read alone. */
      readonly replyHeaders?: boolean | undefined;
      /**
       * Who and when alone (decision OWN2): From, To, Cc and Date, and whether it went to a list,
       * with no subject and no preview read at all, where the mailbox can ask for headers by name
       * (Gmail). A mailbox that cannot leaves it unread here, and its caller drops those words in
       * code before any row exists.
       */
      readonly headersOnly?: boolean | undefined;
      /**
       * Ids the caller has already judged: listed, and never read again (ae-r1, AE8). Left out of
       * what comes back.
       */
      readonly skipIds?: readonly string[] | undefined;
      /**
       * An errand watch's catch-up read (ae-fix, AE86): every match listed, page after page, and
       * the oldest `maxResults` not in `skipIds` read, oldest first, with `more` true where any
       * listed are left unread (or the listing stopped short of the end). A mailbox that cannot
       * list this way leaves `more` unsaid, and nothing reads that as all.
       */
      readonly oldestFirst?: boolean | undefined;
      /**
       * Only mail received (for the sent folder, sent) before this moment, epoch ms: a records read
       * pages back through its window below where its last listing stopped (decision OWN79).
       */
      readonly before?: number | undefined;
      /**
       * Messages an earlier read of headers alone already holds, by id (`alsoRead`, QCN30): one this
       * listing names is handed back as held, never read again. Only what the listing names comes
       * back, so the listing alone still says what matched. A mailbox that cannot read by thread
       * leaves it unread.
       */
      readonly held?: ReadonlyMap<string, MailMessageSummary> | undefined;
    },
    ctl: Ctl
  ): Promise<MailSearchResult>;
  readThread(
    request: { readonly access: ConnectorAccess; readonly threadId: string },
    ctl: Ctl
  ): Promise<MailThread>;
  organize(
    request: {
      readonly access: ConnectorAccess;
      readonly messageIds: readonly string[];
      readonly action: MailOrganizeAction;
    },
    ctl: Ctl
  ): Promise<{ readonly updated: number }>;
  /**
   * Each message's From and List-Unsubscribe headers, by the ids a search handed over (FJ3). One
   * gone since is left out.
   */
  unsubscribeHeaders?(
    request: {
      readonly access: ConnectorAccess;
      readonly messageIds: readonly string[];
    },
    ctl: Ctl
  ): Promise<readonly MailUnsubscribeHeaders[]>;
  /**
   * RFC 8058's one-click POST, with its fixed body, to an https address on the public internet
   * only, checked before the call and pinned to what was checked. No cookie, no account of theirs
   * and nothing of theirs goes with it; a redirect is never followed (FJ3). `access` only picks
   * the adapter of the provider the mail came from: it never leaves this deployment.
   */
  oneClickUnsubscribe?(
    request: { readonly access: ConnectorAccess; readonly url: string },
    ctl: Ctl
  ): Promise<OneClickOutcome>;
  /** Saved in their own drafts, where they can see it and send it themselves. */
  draft(
    request: { readonly access: ConnectorAccess; readonly mail: MailOutgoing },
    ctl: Ctl
  ): Promise<{
    readonly draftId: string;
    readonly threadId: string | undefined;
  }>;
  send(
    request: { readonly access: ConnectorAccess; readonly mail: MailOutgoing },
    ctl: Ctl
  ): Promise<{ readonly id: string; readonly threadId: string | undefined }>;
  /**
   * Takes out a draft this saved, once the mail it held went with their yes, so it is not sent
   * twice by hand (7G). One already gone counts as taken out.
   */
  discardDraft?(
    request: { readonly access: ConnectorAccess; readonly draftId: string },
    ctl: Ctl
  ): Promise<void>;
  /**
   * One attachment's bytes, by the message and the id a read handed over, for a file they asked
   * to have read whole, such as a deck in their deal flow (8G). At most `maxBytes`: a bigger one
   * is `mail.too_large`, and nothing of it is kept here.
   */
  readAttachment?(
    request: {
      readonly access: ConnectorAccess;
      readonly messageId: string;
      readonly attachmentId: string;
      readonly maxBytes: number;
    },
    ctl: Ctl
  ): Promise<Uint8Array>;
  /**
   * Whether this deployment set the mailbox's push up (GPU3): its topic, the audience its pushes
   * are signed for, and the account that signs them. False, nothing below is offered.
   */
  pushReady?(): boolean;
  /**
   * Ask the mailbox to push a ping on new mail to its inbox (GPU7), and say whose mailbox it is,
   * its counter now and when the watch ends. Idempotent: calling it again renews it.
   */
  watchInbox?(
    request: { readonly access: ConnectorAccess },
    ctl: Ctl
  ): Promise<{
    readonly address: string;
    readonly historyId: string;
    readonly expiresAt: number;
  }>;
  /** End the mailbox's push. One already ended counts as ended. */
  stopWatch?(
    request: { readonly access: ConnectorAccess },
    ctl: Ctl
  ): Promise<void>;
  /**
   * Whether a message reached the inbox since `historyId` (GPU8): a yes or no and the newest
   * counter, never an id or a word. A counter too old to read is `expired`.
   */
  inboxAddedSince?(
    request: { readonly access: ConnectorAccess; readonly historyId: string },
    ctl: Ctl
  ): Promise<MailInboxChange>;
  /**
   * A push as it arrived, verified (GPU2): its signed token, its audience and signer, and its
   * envelope. Fails closed. Reached only through the composition root's door.
   */
  receivePush?(webhook: InboundWebhook, ctl: Ctl): Promise<MailPushReceipt>;
  /**
   * The RFC 5322 Message-ID a sent message really went with, read back after the send (ae-r1,
   * critic medium 12): a vendor may replace the one a client set. Undefined where it has none.
   */
  sentMessageId?(
    request: { readonly access: ConnectorAccess; readonly id: string },
    ctl: Ctl
  ): Promise<string | undefined>;
  /** The mailbox's change counter now, for a history read to start from (ae-r1, AE4). */
  mailboxCounter?(
    request: { readonly access: ConnectorAccess },
    ctl: Ctl
  ): Promise<string>;
  /**
   * Every message added since `historyId` but their own sent mail and drafts, spam included, each
   * with its reply headers, at most `max`, ids in `skipIds` not read (ae-r1, AE4, critic high 4 and
   * low 19). The history read a watch needs to see a reply in a new thread from an address it
   * never named. Oldest first, and the counter it returns is that of the last change wholly read,
   * never newer, so a look that stops at `max` is gone on from by the next and nothing is skipped
   * (ae-fix, AE82).
   */
  messagesAddedSince?(
    request: {
      readonly access: ConnectorAccess;
      readonly historyId: string;
      readonly skipIds: readonly string[];
      readonly max: number;
    },
    ctl: Ctl
  ): Promise<MailAddedSince>;
}
