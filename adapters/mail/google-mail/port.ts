/**
 * The Gmail API v1 over REST, read from its reference: `users.messages.list`, `.get`,
 * `.batchModify` and `.send`, `users.threads.get` and `users.drafts.create`. Each call carries
 * the person's own access token and nothing that names them. Nothing read is kept here: what
 * comes back goes to the caller and is gone.
 */
import { z } from "zod";
import {
  PortError,
  PortUnsupportedError,
  VendorStatusError,
} from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import {
  AnswerTooLargeError,
  answerCapOf,
  readAllText,
} from "@core/ports/read-body";
import { boundedWrites } from "@core/ports/acting";
import { postOneClick } from "@core/ports/mail-unsubscribe";
import {
  AccountSlots,
  NotStartedError,
  QuotaWindow,
  boundedAll,
  boundedSettled,
  callPace,
  vendorCallDefaults,
  vendorFailureOf,
  vendorLimitError,
  withVendorRetries,
} from "@core/ports/pacing";
import type {
  CallPace,
  QuotaTurn,
  RepeatSafety,
  VendorFailure,
} from "@core/ports/pacing";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonObject } from "@core/control-plane/types";
import type { ConnectorAccess } from "@core/ports/connector";
import { SharedQuotaWindow } from "@core/ports/quota-shared";
import type { QuotaGate } from "@core/ports/quota-shared";
import type {
  MailAttachment,
  MailMessage,
  MailMessageSummary,
  MailOrganizeAction,
  MailOutgoing,
  MailPort,
  MailReplyHeaders,
  MailSearchResult,
} from "@core/ports/mail";
import { createPushVerifier } from "./push";

const apiRoot = "https://gmail.googleapis.com/gmail/v1/users/me";

/**
 * Gmail's quota a user, as its usage limits page says (read 2026-12-02; the change of 2026-05-01):
 * 6,000 quota units a user a minute for one project, and per request `messages.get` and `drafts.get`
 * 20 (60 with `format` full, raw or html), `messages.list` and `drafts.list` 5, `threads.get` 40 (120
 * full), `threads.list` 10, `history.list` 2, `getProfile` 1, `messages.send` and `drafts.send` 100,
 * `drafts.create` and `messages.delete` 10, `drafts.update` 15, `messages.attachments.get` and
 * `messages.trash` 20, `messages.modify` 5, `messages.batchModify` and `stop` 50, `watch` 100. Past
 * it Google answers 429, or 403 "User rate limit exceeded", which names no wait.
 *
 * A message's headers cost 20, so one minute reads 300 messages at most: a live count read about
 * 270 in its first 28 seconds (about 5,400 units) and was turned away for the rest of that minute,
 * 11 tries again and two failed searches after it (decision LQC2), which is the shape of a window
 * of one minute, not of a rate a second. So every request of one account takes
 * its units from one minute's window first, 90% of Google's: 5,400, the rest room for what our
 * other work on that account asks in the same minute. An inbox card of a few hundred still reads at
 * once; a count of more reads 233 a minute, leaving `reserve` for a person's own (LQC7), and never
 * meets a 429. The window is keyed by the account, not its token (LQC8), and kept with every
 * process of the server through the deployment's own Postgres (GQS1), so two counts or a count and
 * a chat turn in different containers share one minute.
 */
/** The most messages one chat search hands over (the search tools' own `maxResults` bound). */
const chatSearchMost = 25;

const gmailQuota = {
  units: 5400,
  windowMs: 60_000,
  /**
   * What background reads leave for a person's own (LQC7, LQC12): one chat turn's whole minute on
   * their mailbox, priced by this adapter's own table (`gmailUnitsOf`): the most one chat search
   * reads (a listing and 25 messages' headers, the search tools' own bound), the whole thread it
   * opens, the draft and its send, 735 in all. LQC7 kept 600, short of even a search and a send
   * (605): during a count's first burst a chat search then the send they said yes to waited about
   * 50 seconds for the minute to turn, past a chaser's 20 s. A count reads 4,665 a minute, 233
   * messages' headers, and each of those goes at once.
   */
  // Function declarations are hoisted, so the table prices it as the module loads.
  reserve:
    gmailUnitsOf("GET", "/messages") +
    chatSearchMost * gmailUnitsOf("GET", "/messages/m?format=metadata") +
    gmailUnitsOf("GET", "/threads/t?format=full") +
    gmailUnitsOf("POST", "/drafts") +
    gmailUnitsOf("POST", "/drafts/send"),
} as const;

/**
 * Whether a request is a person's own action against their mailbox (LQC7), by its method and path
 * alone: every write (a send, a label change, a draft made, changed or sent, a trash or a delete)
 * but the mailbox's own push wiring (`watch`, `stop`), which a renewal makes on no one's ask.
 */
function gmailPersonsOwn(method: string, path: string) {
  const [route = ""] = path.split("?");
  return (
    method.toUpperCase() !== "GET" && route !== "/watch" && route !== "/stop"
  );
}

/** Where Google's per-minute quota turns over after `now`: its next whole minute (LQC8). */
const nextMinuteOf = (now: number) =>
  Math.floor(now / gmailQuota.windowMs) * gmailQuota.windowMs +
  gmailQuota.windowMs;

/** The account a request's limits are kept by: the account itself, the token only for a caller with none. */
const laneOf = (access: ConnectorAccess) =>
  access.accountRef ?? access.accessToken;

/** What one request to `path` costs in Gmail's quota units (`gmailQuota`'s table). */
export function gmailUnitsOf(method: string, path: string) {
  const [route = "", query = ""] = path.split("?");
  const full = /(?:^|&)format=(?:full|raw|html)(?:&|$)/u.test(query);
  const post = method.toUpperCase() !== "GET";
  if (/^\/messages\/[^/]+\/attachments\//u.test(route)) return 20;
  if (/^\/messages\/[^/]+\/trash$/u.test(route)) return 20;
  if (/^\/messages\/[^/]+\/modify$/u.test(route)) return 5;
  if (route === "/messages/batchModify") return 50;
  if (route === "/messages/send") return 100;
  if (route === "/messages") return 5;
  if (/^\/messages\/[^/]+$/u.test(route)) return post ? 10 : full ? 60 : 20;
  if (route === "/threads") return 10;
  if (/^\/threads\/[^/]+$/u.test(route)) return full ? 120 : 40;
  if (route === "/drafts/send") return 100;
  if (route === "/drafts") return post ? 10 : 5;
  if (/^\/drafts\/[^/]+$/u.test(route))
    return method.toUpperCase() === "DELETE" ? 10 : post ? 15 : full ? 60 : 20;
  if (route === "/history") return 2;
  if (route === "/profile") return 1;
  if (route === "/watch") return 100;
  if (route === "/stop") return 50;
  // A request the table does not name is priced as a message's headers, never as free.
  return 20;
}

/**
 * One account's requests in flight, on the adapter's instance, and its share of Gmail's quota:
 * kept with every process of the server where the composition hands a shared ledger (GQS1), in
 * this process alone where it does not.
 */
interface GmailLanes {
  readonly inFlight: AccountSlots;
  readonly quota: QuotaGate;
}
const callLimitMs = 10_000;
/** An attachment's answer beyond its base64 bytes: its id, its size and the JSON around them. */
const attachmentAnswerRoom = 8 * 1024;
/** A thread can run long. The newest are what anyone is asking about. */
const threadMessages = 20;

interface GmailPart {
  readonly mimeType?: string | undefined;
  readonly filename?: string | undefined;
  readonly headers?: readonly { name?: string; value?: string }[] | undefined;
  readonly body?:
    | { data?: string; attachmentId?: string; size?: number }
    | undefined;
  readonly parts?: readonly GmailPart[] | undefined;
}

const partSchema: z.ZodType<GmailPart> = z.lazy(() =>
  z.looseObject({
    mimeType: z.string().optional(),
    filename: z.string().optional(),
    headers: z
      .array(
        z.looseObject({
          name: z.string().optional(),
          value: z.string().optional(),
        })
      )
      .optional(),
    body: z
      .looseObject({
        data: z.string().optional(),
        attachmentId: z.string().optional(),
        size: z.number().optional(),
      })
      .optional(),
    parts: z.array(partSchema).optional(),
  })
);

const messageSchema = z.looseObject({
  id: z.string(),
  threadId: z.string(),
  labelIds: z.array(z.string()).default([]),
  snippet: z.string().default(""),
  // Epoch ms, as a string of digits: when Gmail received it.
  internalDate: z.union([z.string(), z.number()]).optional(),
  payload: partSchema.optional(),
});

const listSchema = z.looseObject({
  messages: z
    .array(z.looseObject({ id: z.string(), threadId: z.string().optional() }))
    .default([]),
  // Gmail's own word that more matched than this page holds (SF5).
  nextPageToken: z.string().optional(),
});

const threadSchema = z.looseObject({
  id: z.string(),
  messages: z.array(messageSchema).default([]),
});

const sentSchema = z.looseObject({
  id: z.string(),
  threadId: z.string().optional(),
});

const draftSchema = z.looseObject({
  id: z.string(),
  message: z.looseObject({ threadId: z.string().optional() }).optional(),
});

/**
 * What a status means to the caller, in closed codes. A 401 is worth one refresh. A 429, a 403
 * that names a rate or a quota in its body (Gmail's error guide), and a 5xx carry Google's reason
 * as a closed code and the wait it named (`vendorLimitError`). No word of the body is kept (GRL3).
 */
function connectorErrorOf(failure: VendorFailure) {
  const limit = vendorLimitError(failure, "Google");
  if (limit) return limit;
  if (failure.status === 401) {
    return new PortError(
      "connector.unauthorized",
      "The access token was refused."
    );
  }
  if (failure.status === 403) {
    return new PortError(
      "connector.forbidden",
      "The account has not allowed this."
    );
  }
  if (failure.status === 404) {
    return new PortError("connector.not_found", "Nothing by that id.");
  }
  return new PortError(
    "connector.status",
    `Google answered ${String(failure.status)}.`
  );
}

/** What answers a call that has nothing to say, such as a label change. */
const nothingSchema = z.unknown().transform(() => undefined);

/**
 * One request to Gmail, tried again as `safety` allows (GRL2): reads, a label change and a draft's
 * delete land the same however often they run; a send and a draft's create go again only after a
 * limit Google answered before doing anything.
 */
async function call<T>(
  deps: AdapterDeps,
  slots: GmailLanes,
  access: ConnectorAccess,
  path: string,
  ctl: Ctl,
  schema: z.ZodType<T>,
  init: {
    readonly method?: string;
    readonly body?: JsonObject;
    readonly safety?: RepeatSafety;
    readonly pace?: CallPace;
    /** The most this answer may hold, where it is not `vendorCalls.answerBytes` (RLY11). */
    readonly maxBytes?: number;
  } = {}
): Promise<T> {
  const method = init.method ?? "GET";
  const units = gmailUnitsOf(method, path);
  // A person's own action, or a read their chat turn waits on, goes ahead of background work.
  const turn: QuotaTurn =
    gmailPersonsOwn(method, path) || ctl.personWaiting === true
      ? "person"
      : "background";
  const lane = laneOf(access);
  /** Google's own last refusal of this request, which says more than our wait could. */
  let refused: VendorStatusError | undefined;
  return withVendorRetries(
    // Its units from the account's share of Gmail's quota first, every try again too, since Google
    // counts it (LQC2); then one account's requests in flight across every call at once (GRV2),
    // held on the wire only, never through the wait.
    async () => {
      // A caller that stopped while this waited, or whose deadline the wait would pass, sees it
      // as a request that got no answer, as one cut on the wire does: a read keeps what it had
      // (`failsAlone`), and nothing starts past the deadline (GRV1). Where Google turned this very
      // request away already (its quota spent, LQC8), that refusal is the truer failure.
      await slots.quota
        .take(lane, units, ctl.signal, ctl.deadlineAt, turn)
        .catch((cause: unknown) => {
          if (refused !== undefined) throw refused;
          throw new PortError(
            "connector.unreachable",
            "Gmail did not answer.",
            {
              cause,
              retryable: false,
            }
          );
        });
      return slots.inFlight
        .run(
          lane,
          ctl.signal,
          () =>
            callOnce(deps, access, path, ctl, schema, init, () => {
              // Google said the account's minute is spent: nothing more of it goes before the
              // minute turns, while a 429 for requests in flight holds nothing (LQC8).
              slots.quota.refusedUntil(lane, nextMinuteOf(deps.now()));
            }),
          turn
        )
        .catch((cause: unknown) => {
          if (cause instanceof VendorStatusError) refused = cause;
          throw cause;
        });
    },
    {
      ctl,
      now: deps.now,
      safety: init.safety ?? "safe",
      policy: deps.vendorCalls,
      pace: init.pace,
    }
  );
}

async function callOnce<T>(
  deps: AdapterDeps,
  access: ConnectorAccess,
  path: string,
  ctl: Ctl,
  schema: z.ZodType<T>,
  init: {
    readonly method?: string;
    readonly body?: JsonObject;
    readonly maxBytes?: number;
  },
  quotaSpent: () => void
): Promise<T> {
  const response = await deps
    .fetch(`${apiRoot}${path}`, {
      method: init.method ?? "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${access.accessToken}`,
        "content-type": "application/json",
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
    })
    .catch((cause: unknown) => {
      throw new PortError("connector.unreachable", "Gmail did not answer.", {
        cause,
        retryable: true,
      });
    });
  if (!response.ok) {
    const failure = await vendorFailureOf(response, deps.now());
    if (failure.rateQuota === true) quotaSpent();
    throw connectorErrorOf(failure);
  }
  // Read whole or not at all, never past the cap (RLY9).
  const text = await readAllText(
    response,
    init.maxBytes ?? answerCapOf(deps.vendorCalls),
    {
      code: "connector.too_large",
      message: "Gmail's answer was more than one read takes.",
    },
    ctl.noteAnswerBytes
  );
  const result = schema.safeParse(text === "" ? undefined : JSON.parse(text));
  if (!result.success) {
    throw new PortError(
      "connector.unreadable",
      "Gmail's answer did not parse."
    );
  }
  return result.data;
}

/**
 * A message read may fail on its own once its tries are spent and leave the rest standing: a limit,
 * Google's own fault, or no answer. A refused token or access fails the whole read, so the person
 * is asked to reconnect rather than shown part of an inbox with no reason.
 */
function failsAlone(cause: unknown) {
  return (
    (cause instanceof VendorStatusError && cause.retryable) ||
    (cause instanceof PortError && cause.code === "connector.unreachable") ||
    // Never asked, because the caller's time ran out first: unread, and what was read stands
    // (LQC9), as a count cut at its time says how far back it read.
    cause instanceof NotStartedError
  );
}

function header(part: GmailPart | undefined, name: string) {
  return part?.headers?.find(
    (item) => item.name?.toLowerCase() === name.toLowerCase()
  )?.value;
}

function decoded(data: string) {
  return Buffer.from(data, "base64url").toString("utf8");
}

function plainText(part: GmailPart | undefined): string {
  if (!part) return "";
  if (part.mimeType === "text/plain" && part.body?.data) {
    return decoded(part.body.data);
  }
  for (const child of part.parts ?? []) {
    const text = plainText(child);
    if (text) return text;
  }
  if (part.mimeType === "text/html" && part.body?.data) {
    return decoded(part.body.data)
      .replace(/<(?:style|script)[^>]*>[\s\S]*?<\/(?:style|script)>/giu, " ")
      .replace(/<[^>]+>/gu, " ")
      .replace(/\s+/gu, " ")
      .trim();
  }
  return "";
}

function attachmentsOf(part: GmailPart | undefined): MailAttachment[] {
  if (!part) return [];
  const own =
    part.filename && part.body?.attachmentId
      ? [
          {
            attachmentId: part.body.attachmentId,
            filename: part.filename,
            size: part.body.size ?? 0,
          },
        ]
      : [];
  return [...own, ...(part.parts ?? []).flatMap(attachmentsOf)];
}

/**
 * The headers an errand watch reads (ae-r1, AE2), asked for by name in the metadata call. Gmail
 * hands them back in the message's own order, top first, so `header` finds the topmost
 * Authentication-Results, the one Gmail's own servers stamped (critic low 17).
 */
const replyHeaderNames = [
  "Auto-Submitted",
  "X-Autoreply",
  "X-Autorespond",
  "Precedence",
  "In-Reply-To",
  "References",
  "Authentication-Results",
  "X-Failed-Recipients",
  "Cc",
  "List-Unsubscribe",
  "List-Id",
] as const;

function replyHeadersOf(part: GmailPart | undefined): MailReplyHeaders {
  return {
    autoSubmitted: header(part, "Auto-Submitted"),
    autoReply: header(part, "X-Autoreply") ?? header(part, "X-Autorespond"),
    precedence: header(part, "Precedence"),
    inReplyTo: header(part, "In-Reply-To"),
    references: header(part, "References"),
    authenticationResults: header(part, "Authentication-Results"),
    failedRecipients: header(part, "X-Failed-Recipients"),
    cc: header(part, "Cc"),
    listUnsubscribe: header(part, "List-Unsubscribe"),
    listId: header(part, "List-Id"),
  };
}

function receivedAtOf(message: z.infer<typeof messageSchema>) {
  const at = Number(message.internalDate);
  return Number.isFinite(at) && at > 0 ? at : undefined;
}

function summaryOf(
  message: z.infer<typeof messageSchema>,
  withReplyHeaders = false
): MailMessageSummary {
  const summary: MailMessageSummary = {
    id: message.id,
    threadId: message.threadId,
    from: header(message.payload, "From"),
    to: header(message.payload, "To"),
    subject: header(message.payload, "Subject"),
    date: header(message.payload, "Date"),
    messageId: header(message.payload, "Message-ID"),
    snippet: message.snippet,
    labels: message.labelIds,
  };
  if (!withReplyHeaders) return summary;
  return {
    ...summary,
    replyHeaders: replyHeadersOf(message.payload),
    receivedAt: receivedAtOf(message),
  };
}

/**
 * Who, when and about what (OWN2, QCN4): no snippet and no body. The subject is kept since QCN4 for
 * the count's line of a thread, screened as other people's words before anyone sees it. Whether a
 * machine sent it is read from its own headers (QCN2): RFC 3834's Auto-Submitted and the older
 * Precedence.
 */
const headersOnlyNames = [
  "From",
  "To",
  "Cc",
  "Date",
  "Subject",
  "List-Id",
  "List-Unsubscribe",
  "Auto-Submitted",
  "Precedence",
  // A delivery failure (OWN80): the recipients it names, counted only on Gmail's own proof that the
  // notice is its own (OWN97), and that it is about a message of theirs (sb-fix-1, F15): the
  // message it answers, and theirs by its own id.
  "X-Failed-Recipients",
  "Authentication-Results",
  "In-Reply-To",
  "References",
  "Message-ID",
] as const;

/** Gmail's own delivery notices come from this address, signed as its domain. */
const gmailBouncer = "mailer-daemon@googlemail.com";

/** The bare address of a From header, lower case: "Mail Delivery Subsystem <x@y>" gives x@y. */
function bareFrom(from: string | undefined) {
  const address = /<([^<>\s]+)>\s*$/u.exec(from ?? "")?.[1] ?? from?.trim();
  return address?.toLowerCase();
}

/**
 * Whether Gmail itself sent this notice, by its own proof on the message (OWN97): the topmost
 * Authentication-Results, the one Gmail's receiving servers stamp (a sender can write one only
 * further down), is Gmail's (`mx.google.com`) and says DMARC passed for googlemail.com, or DKIM
 * passed signed as googlemail.com, and the From is Gmail's delivery address at that very domain.
 * Any other message, whatever headers it carries, is no notice of Gmail's.
 */
function fromGmailItself(payload: z.infer<typeof messageSchema>["payload"]) {
  if (bareFrom(header(payload, "From")) !== gmailBouncer) return false;
  const results = authenticationResultsOf(
    header(payload, "Authentication-Results")
  );
  if (results?.server !== "mx.google.com") return false;
  return results.clauses.some(
    ({ method, result, properties }) =>
      result === "pass" &&
      ((method === "dmarc" &&
        domainOf(properties.get("header.from")) === gmailDomain) ||
        (method === "dkim" &&
          (domainOf(properties.get("header.d")) === gmailDomain ||
            domainOf(properties.get("header.i")) === gmailDomain)))
  );
}

/** The domain Gmail's own delivery notices are signed as. */
const gmailDomain = "googlemail.com";

/** The domain of an address or a domain as an Authentication-Results property writes it. */
const domainOf = (value: string | undefined) =>
  value?.replace(/^.*@/u, "").toLowerCase();

/**
 * An Authentication-Results header read by its grammar (RFC 8601, sb-fix-1 F15): the server that
 * stamped it, then each method's result and its properties, each value compared whole. Comments in
 * brackets are set aside. "header.i=@googlemail.com.evil-mail.net" is a domain of its own, never
 * googlemail.com.
 */
function authenticationResultsOf(value: string | undefined) {
  if (value === undefined) return undefined;
  let plain = value;
  for (let depth = 0; depth < 4 && /\([^()]*\)/u.test(plain); depth += 1) {
    plain = plain.replaceAll(/\([^()]*\)/gu, " ");
  }
  const [server = "", ...rest] = plain.split(";");
  return {
    server: server.trim().toLowerCase(),
    clauses: rest.flatMap((clause) => {
      const [head = "", ...pairs] = clause.trim().split(/\s+/u);
      const [method, result] = head.toLowerCase().split("=");
      if (method === undefined || result === undefined) return [];
      return [
        {
          method,
          result,
          properties: new Map(
            pairs.flatMap((pair) => {
              const at = pair.indexOf("=");
              return at <= 0
                ? []
                : [
                    [
                      pair.slice(0, at).toLowerCase(),
                      pair.slice(at + 1).toLowerCase(),
                    ] as const,
                  ];
            })
          ),
        },
      ];
    }),
  };
}

/** The message ids a header names: "<a@b> <c@d>" gives both, each with its brackets. */
function messageIdsIn(value: string | undefined) {
  return [...(value ?? "").matchAll(/<[^<>\s]+>/gu)].map(([id]) => id);
}

/**
 * The addresses a delivery failure names (OWN80), only where Gmail itself sent the notice, by its
 * own authentication on that message (`fromGmailItself`, OWN97): the X-Failed-Recipients header
 * any sender can write proves nothing alone, so mail from anyone else carrying it names nobody as
 * bounced. Undefined for any other message.
 */
function bouncedOf(payload: z.infer<typeof messageSchema>["payload"]) {
  const failed = header(payload, "X-Failed-Recipients");
  if (failed === undefined || !fromGmailItself(payload)) return undefined;
  const addresses = failed
    .split(/[,;\s]+/u)
    .map((address) => address.replace(/^<|>$/gu, "").trim().toLowerCase())
    .filter((address) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(address));
  return addresses.length === 0 ? undefined : addresses;
}

/**
 * Whether a message says by its own headers that no person wrote it for them (QCN2): RFC 3834's
 * Auto-Submitted with any value but "no" (an auto-reply, a notice a program generated), or the
 * Precedence a mailing program sets (bulk, list, junk, auto_reply).
 */
function automatedOf(payload: z.infer<typeof messageSchema>["payload"]) {
  const submitted = header(payload, "Auto-Submitted")?.trim().toLowerCase();
  if (submitted !== undefined && submitted !== "" && !/^no\b/u.test(submitted))
    return true;
  const precedence = header(payload, "Precedence")?.trim().toLowerCase();
  return (
    precedence !== undefined &&
    /^(?:bulk|list|junk|auto[-_]reply)\b/u.test(precedence)
  );
}

/**
 * A message as a read of headers alone keeps it (OWN2): who, when, about what, whether it went to a
 * list, and whether a machine sent it (QCN2).
 */
function headersOnlyOf(
  message: z.infer<typeof messageSchema>
): MailMessageSummary {
  return {
    id: message.id,
    threadId: message.threadId,
    from: header(message.payload, "From"),
    to: header(message.payload, "To"),
    cc: header(message.payload, "Cc"),
    subject: header(message.payload, "Subject"),
    automated: automatedOf(message.payload),
    date: header(message.payload, "Date"),
    messageId: header(message.payload, "Message-ID")?.trim(),
    snippet: "",
    labels: message.labelIds,
    listed:
      header(message.payload, "List-Id") !== undefined ||
      header(message.payload, "List-Unsubscribe") !== undefined,
    bounced: bouncedOf(message.payload),
    // The messages a notice answers, which our code holds against their own sent mail (F15).
    bounceRefersTo:
      bouncedOf(message.payload) === undefined
        ? undefined
        : [
            ...new Set([
              ...messageIdsIn(header(message.payload, "In-Reply-To")),
              ...messageIdsIn(header(message.payload, "References")),
            ]),
          ],
    receivedAt: receivedAtOf(message),
  };
}

/** The metadata call's query: the summary's headers, and an errand watch's where it asks. */
function metadataQuery(withReplyHeaders: boolean, headersOnly = false) {
  const metadata = new URLSearchParams({ format: "metadata" });
  if (headersOnly) {
    for (const name of headersOnlyNames) {
      metadata.append("metadataHeaders", name);
    }
    return metadata;
  }
  for (const name of ["From", "To", "Subject", "Date", "Message-ID"]) {
    metadata.append("metadataHeaders", name);
  }
  if (withReplyHeaders) {
    for (const name of replyHeaderNames) {
      metadata.append("metadataHeaders", name);
    }
  }
  return metadata;
}

function fullOf(message: z.infer<typeof messageSchema>): MailMessage {
  return {
    ...summaryOf(message),
    body: plainText(message.payload),
    attachments: attachmentsOf(message.payload),
  };
}

/** A header can carry no line break, or it could carry another header. */
function safeHeader(value: string) {
  return value.replace(/[\r\n]+/gu, " ").trim();
}

/** RFC 2047, so a subject in any script survives. */
function encodedWord(value: string) {
  const safe = safeHeader(value);
  return /^[\x20-\x7e]*$/u.test(safe)
    ? safe
    : `=?UTF-8?B?${Buffer.from(safe, "utf8").toString("base64")}?=`;
}

/**
 * Gmail takes a message of up to 35 MB through `raw`, which base64 makes a third bigger again; the
 * files a mail carries are held well under that (F93, CWK8).
 */
const attachmentsLimitBytes = 20 * 1024 * 1024;

/** A file's name as a header carries it: no quote, no line break, any script by RFC 2231. */
function fileNameParameters(filename: string) {
  const safe = safeHeader(filename).replaceAll(/["\\]/gu, "_") || "file";
  if (/^[\x20-\x7e]*$/u.test(safe)) return { name: `"${safe}"`, star: "" };
  return {
    name: `"${encodedWord(safe)}"`,
    star: `; filename*=UTF-8''${encodeURIComponent(safe)}`,
  };
}

/** Base64 in lines of 76, as RFC 2045 asks. */
function base64Lines(bytes: Uint8Array) {
  const encoded = Buffer.from(bytes).toString("base64");
  const lines: string[] = [];
  for (let at = 0; at < encoded.length; at += 76) {
    lines.push(encoded.slice(at, at + 76));
  }
  return lines.join("\r\n");
}

/** The message as RFC 5322 text, base64url, as `raw` takes it. */
export function rawMessage(mail: MailOutgoing) {
  const list = (values: readonly string[]) => values.map(safeHeader).join(", ");
  const files = mail.attachments ?? [];
  const total = files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
  if (total > attachmentsLimitBytes) {
    throw new PortError("mail.too_large", "Those files are too big to send.");
  }
  const headers = [
    `To: ${list(mail.to)}`,
    ...(mail.cc.length > 0 ? [`Cc: ${list(mail.cc)}`] : []),
    ...(mail.bcc.length > 0 ? [`Bcc: ${list(mail.bcc)}`] : []),
    `Subject: ${encodedWord(mail.subject)}`,
    `Message-ID: <${safeHeader(mail.idempotencyId)}@mail.local>`,
    ...(mail.inReplyTo
      ? [
          `In-Reply-To: ${safeHeader(mail.inReplyTo)}`,
          `References: ${safeHeader(mail.inReplyTo)}`,
        ]
      : []),
    "MIME-Version: 1.0",
  ];
  const text = [
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
  ];
  if (files.length === 0) {
    return Buffer.from(
      `${[...headers, ...text].join("\r\n")}\r\n\r\n${mail.body}`,
      "utf8"
    ).toString("base64url");
  }
  // One boundary per approved call, which base64 and the words cannot hold by chance.
  const boundary = `=_part_${safeHeader(mail.idempotencyId).replaceAll(/[^A-Za-z0-9]/gu, "")}_${String(files.length)}`;
  const parts = [
    `${text.join("\r\n")}\r\n\r\n${mail.body}`,
    ...files.map((file) => {
      const { name, star } = fileNameParameters(file.filename);
      const type = /^[\w.+-]+\/[\w.+-]+$/u.test(file.mediaType)
        ? file.mediaType
        : "application/octet-stream";
      return [
        `Content-Type: ${type}; name=${name}`,
        `Content-Disposition: attachment; filename=${name}${star}`,
        "Content-Transfer-Encoding: base64",
        "",
        base64Lines(file.bytes),
      ].join("\r\n");
    }),
  ];
  return Buffer.from(
    [
      ...headers,
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      "",
      ...parts.flatMap((part) => [`--${boundary}`, part]),
      `--${boundary}--`,
      "",
    ].join("\r\n"),
    "utf8"
  ).toString("base64url");
}

function labelsFor(action: MailOrganizeAction) {
  switch (action) {
    case "archive":
      return { addLabelIds: [], removeLabelIds: ["INBOX"] };
    case "move_to_inbox":
      return { addLabelIds: ["INBOX"], removeLabelIds: [] };
    case "mark_read":
      return { addLabelIds: [], removeLabelIds: ["UNREAD"] };
    case "mark_unread":
      return { addLabelIds: ["UNREAD"], removeLabelIds: [] };
    case "star":
      return { addLabelIds: ["STARRED"], removeLabelIds: [] };
    case "unstar":
      return { addLabelIds: [], removeLabelIds: ["STARRED"] };
    case "trash":
      // Gmail's own `messages.trash`, one message a call (`organize`): not a label change.
      break;
  }
  throw new PortError("mail.unsupported", "No such change.");
}

/** The message as Gmail takes it: in its thread when it answers one. Undefined is left off. */
function rawBody(mail: MailOutgoing): JsonObject {
  return jsonObjectSchema.parse(
    JSON.parse(
      JSON.stringify({ raw: rawMessage(mail), threadId: mail.threadId })
    )
  );
}

const profileSchema = z.looseObject({
  emailAddress: z.string().min(3).max(320),
});

const watchSchema = z.looseObject({
  historyId: z.union([z.string(), z.number()]).transform(String),
  // Epoch ms, as a string of digits.
  expiration: z.union([z.string(), z.number()]).transform(Number),
});

const historySchema = z.looseObject({
  history: z
    .array(
      z.looseObject({
        messagesAdded: z.array(z.unknown()).optional(),
      })
    )
    .default([]),
  historyId: z.union([z.string(), z.number()]).transform(String),
});

const counter = /^\d{1,20}$/u;

const counterSchema = z.looseObject({
  historyId: z.union([z.string(), z.number()]).transform(String),
});

/** `users.history.list` with each added message's id, thread and labels (ae-r1, AE4). */
const addedHistorySchema = z.looseObject({
  history: z
    .array(
      z.looseObject({
        /** This record's own counter: a read that stops here goes on from it (ae-fix, AE82). */
        id: z.union([z.string(), z.number()]).transform(String).optional(),
        messagesAdded: z
          .array(
            z.looseObject({
              message: z.looseObject({
                id: z.string(),
                threadId: z.string().optional(),
                labelIds: z.array(z.string()).default([]),
              }),
            })
          )
          .optional(),
      })
    )
    .default([]),
  historyId: z.union([z.string(), z.number()]).transform(String),
  nextPageToken: z.string().optional(),
});

/** Labels whose mail is the person's own and never a reply to them. */
const ownLabels: ReadonlySet<string> = new Set(["SENT", "DRAFT", "CHAT"]);

/**
 * Mail of their own that never came in to them: what they sent someone else, a draft, a chat. A mail
 * they sent themselves lands in their inbox and is handed over (round 7, R7-12: "tell me when an
 * email with these words in its subject arrives" counts the one they send themselves), labels and
 * all, so a consumer that never reads their own mail leaves it out by its `SENT` label.
 */
function ownOnly(labelIds: readonly string[]) {
  return (
    !labelIds.includes("INBOX") &&
    labelIds.some((label) => ownLabels.has(label))
  );
}

/** The most history pages one read follows. */
const historyPagesMax = 3;

/**
 * An errand watch's catch-up search (ae-fix, AE86): ids only, `catchUpPageSize` a page (Gmail's
 * most), at most `catchUpPagesMax` pages, so a lapse of 5,000 new messages is listed whole.
 */
const catchUpPageSize = 500;
const catchUpPagesMax = 10;

/**
 * Every id a search matches, newest first as Gmail lists them, page after page up to the cap, and
 * whether the listing stopped short of its end.
 */
async function listEveryMatch(
  deps: AdapterDeps,
  slots: GmailLanes,
  access: ConnectorAccess,
  q: string,
  ctl: Ctl,
  pace: CallPace
) {
  const ids: string[] = [];
  let page: string | undefined;
  /* oxlint-disable eslint/no-await-in-loop -- One page after another, as Gmail hands them. */
  for (let pages = 0; pages < catchUpPagesMax; pages += 1) {
    const query = new URLSearchParams({
      q,
      maxResults: String(catchUpPageSize),
    });
    if (page !== undefined) query.set("pageToken", page);
    const listed = await call(
      deps,
      slots,
      access,
      `/messages?${query.toString()}`,
      ctl,
      listSchema,
      { pace }
    );
    ids.push(...listed.messages.map(({ id }) => id));
    page = listed.nextPageToken;
    if (page === undefined || page === "") return { ids, cut: false };
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { ids, cut: true };
}

/**
 * The push's own wiring (GPU4), read from the adapter's env: its topic, the audience its tokens are
 * signed for and the account that signs them, and the one subscription where set. Undefined until
 * the first three are all set, and then push is off.
 */
function pushWiring(deps: AdapterDeps) {
  const topic = deps.env.GMAIL_PUSH_TOPIC?.trim();
  const audience = deps.env.GMAIL_PUSH_AUDIENCE?.trim();
  const serviceAccount = deps.env.GMAIL_PUSH_SERVICE_ACCOUNT?.trim();
  const subscription = deps.env.GMAIL_PUSH_SUBSCRIPTION?.trim();
  if (!topic || !audience || !serviceAccount) return undefined;
  return {
    topic,
    audience,
    serviceAccount,
    subscription: subscription === "" ? undefined : subscription,
  };
}

/** One read a search makes: one message's headers, or one thread's for the listed ids in it. */
interface GmailRead {
  readonly ids: readonly string[];
  /** The thread read whole, where two or more listed messages share it (QCN3). */
  readonly thread?: string | undefined;
}

/**
 * The reads a listing takes, in the order its messages were listed (newest first): by thread for a
 * read of headers alone where a thread holds two or more of them (QCN3), each read placed where its
 * newest listed message stands; otherwise one read a message.
 */
export function readsOf(
  listed: readonly {
    readonly id: string;
    readonly threadId?: string | undefined;
  }[],
  byThread: boolean
): readonly GmailRead[] {
  if (!byThread) return listed.map(({ id }) => ({ ids: [id] }));
  const inThread = new Map<string, string[]>();
  for (const { id, threadId } of listed) {
    if (threadId === undefined || threadId === "") continue;
    inThread.set(threadId, [...(inThread.get(threadId) ?? []), id]);
  }
  const placed = new Set<string>();
  return listed.flatMap(({ id, threadId }) => {
    const ids =
      threadId === undefined || threadId === ""
        ? [id]
        : (inThread.get(threadId) ?? [id]);
    if (threadId !== undefined && threadId !== "") {
      if (placed.has(threadId)) return [];
      placed.add(threadId);
    }
    return ids.length >= 2 ? [{ ids, thread: threadId }] : [{ ids: [id] }];
  });
}

/**
 * Each listed message's read, in the listing's order, from the reads made: a thread's messages
 * found by their ids, and one the thread no longer holds as gone between the list and the read.
 */
function settledByListing<T extends { readonly id: string }>(
  listed: readonly { readonly id: string }[],
  reads: readonly GmailRead[],
  settled: readonly PromiseSettledResult<readonly T[]>[]
): readonly PromiseSettledResult<T>[] {
  const byId = new Map<string, PromiseSettledResult<T>>();
  for (const [at, read] of reads.entries()) {
    const result = settled[at];
    if (result === undefined) continue;
    for (const id of read.ids) {
      if (result.status === "rejected") {
        byId.set(id, result);
        continue;
      }
      const found = result.value.find((message) => message.id === id);
      byId.set(
        id,
        found === undefined
          ? {
              status: "rejected",
              reason: new PortError(
                "connector.not_found",
                "This message is no longer in its thread."
              ),
            }
          : { status: "fulfilled", value: found }
      );
    }
  }
  return listed.map(
    ({ id }) =>
      byId.get(id) ?? {
        status: "rejected",
        reason: new PortError(
          "connector.not_found",
          "This message was not read."
        ),
      }
  );
}

export function createGoogleMailPort(deps: AdapterDeps): MailPort {
  const policy = deps.vendorCalls ?? vendorCallDefaults;
  const slots: GmailLanes = {
    inFlight: new AccountSlots(policy.inFlight),
    quota:
      deps.quotaLedger === undefined
        ? new QuotaWindow(gmailQuota, deps.now)
        : new SharedQuotaWindow(
            "gmail",
            gmailQuota,
            deps.now,
            deps.quotaLedger
          ),
  };
  const verifyPush = createPushVerifier(deps);
  const wiring = () => {
    const wired = pushWiring(deps);
    if (!wired) throw new PortUnsupportedError("google-mail", "push");
    return wired;
  };
  return {
    async search(
      {
        access,
        text,
        maxResults,
        folder,
        partial,
        replyHeaders,
        skipIds,
        oldestFirst,
        headersOnly,
        before,
        held,
      },
      ctl
    ) {
      // Their sent mail is Gmail's own `in:sent`, added where the search does not say it already;
      // a moment to list before is Gmail's own `before:`, in whole seconds (OWN79).
      const sentText =
        folder === "sent" && !/\bin:sent\b/u.test(text)
          ? `in:sent ${text}`.trim()
          : text;
      const q =
        before === undefined
          ? sentText
          : `${sentText} before:${String(Math.floor(before / 1000))}`.trim();
      const pace = callPace(policy);
      // Ids the caller judged already are never read again (ae-r1, AE8).
      const skipped = new Set(skipIds ?? []);
      let toRead: readonly {
        readonly id: string;
        readonly threadId?: string | undefined;
      }[];
      let more: boolean;
      if (oldestFirst === true) {
        // Every match listed, and the oldest not judged read first (ae-fix, AE86): a look that
        // stops at `maxResults` leaves only newer ones, which the next look reads on to.
        const every = await listEveryMatch(deps, slots, access, q, ctl, pace);
        const unread = every.ids
          .filter((id) => !skipped.has(id))
          .toReversed()
          .map((id) => ({ id }));
        toRead = unread.slice(0, maxResults);
        more = every.cut || unread.length > maxResults;
      } else {
        const query = new URLSearchParams({
          q,
          maxResults: String(maxResults),
        });
        const listed = await call(
          deps,
          slots,
          access,
          `/messages?${query.toString()}`,
          ctl,
          listSchema,
          { pace }
        );
        toRead = listed.messages.filter(({ id }) => !skipped.has(id));
        more =
          listed.nextPageToken !== undefined && listed.nextPageToken !== "";
      }
      const metadata = metadataQuery(
        replyHeaders === true,
        headersOnly === true
      );
      // A few at a time for one account (GRL1): Gmail answers 429 to a user with too many in
      // flight, and ten at once failed a first inbox read whole (2026-11-17).
      // A refused token or access ends the batch at once: the rest would be refused the same, and
      // the one refresh after it reads them again (GRV3).
      let fatal: { readonly cause: unknown } | undefined;
      // A read of headers alone goes by thread where that costs less (QCN3): a thread with two or
      // more of the listed messages is one `threads.get` (40 units) for all of them, where each
      // message's own would cost 20; a thread with one is that message's `messages.get` (20). So no
      // read costs more than message by message, and a long conversation costs one call.
      // A message an earlier thread read already brought back is handed back as held (QCN30): a
      // conversation that stands across two listings is read once, not again message by message.
      const heldHere = headersOnly === true ? held : undefined;
      const toFetch =
        heldHere === undefined
          ? toRead
          : toRead.filter(({ id }) => !heldHere.has(id));
      const reads = readsOf(toFetch, headersOnly === true);
      // What the thread reads brought back past what was listed, for the caller's next listing.
      const alsoRead = new Map<string, MailMessageSummary>();
      const readOnce = async (
        read: GmailRead
      ): Promise<readonly z.infer<typeof messageSchema>[]> => {
        if (fatal) throw fatal.cause;
        try {
          if (read.thread === undefined) {
            return [
              await call(
                deps,
                slots,
                access,
                `/messages/${encodeURIComponent(read.ids[0] ?? "")}?${metadata.toString()}`,
                ctl,
                messageSchema,
                { pace }
              ),
            ];
          }
          const thread = await call(
            deps,
            slots,
            access,
            `/threads/${encodeURIComponent(read.thread)}?${metadata.toString()}`,
            ctl,
            threadSchema,
            { pace }
          );
          for (const message of thread.messages) {
            if (!read.ids.includes(message.id)) {
              alsoRead.set(message.id, headersOnlyOf(message));
            }
          }
          return thread.messages;
        } catch (cause) {
          const alone =
            failsAlone(cause) ||
            (cause instanceof PortError &&
              cause.code === "connector.not_found");
          if (!alone) fatal ??= { cause };
          throw cause;
        }
      };
      const settledReads = await boundedSettled(
        reads,
        policy.inFlight,
        readOnce,
        ctl.signal
      );
      // Each listed message's read; one held is handed back as it is held, ahead of any read.
      const settled = settledByListing(toRead, reads, settledReads);
      const read: MailMessageSummary[] = [];
      const unreadIds: string[] = [];
      let firstFailure: { readonly cause: unknown } | undefined;
      // How many, from the newest, were read before the first it could not (OWN2).
      let wholeFirst: number | undefined;
      for (const [at, result] of settled.entries()) {
        const kept = heldHere?.get(toRead[at]?.id ?? "");
        if (kept !== undefined) {
          read.push(kept);
          continue;
        }
        if (result.status === "fulfilled") {
          read.push(
            headersOnly === true
              ? headersOnlyOf(result.value)
              : summaryOf(result.value, replyHeaders === true)
          );
          continue;
        }
        const cause: unknown = result.reason;
        // Gone between the list and the read: there is nothing to read.
        if (cause instanceof PortError && cause.code === "connector.not_found")
          continue;
        if (!failsAlone(cause)) throw cause;
        firstFailure ??= { cause };
        wholeFirst ??= read.length;
        const id = toRead[at]?.id;
        if (id !== undefined) unreadIds.push(id);
      }
      // Nothing read at all is a failure, with Google's reason on it, and not an empty inbox. So is
      // part of one for a caller that did not ask for part, which would show it as the whole (GRV4).
      if (firstFailure && (read.length === 0 || partial !== true))
        throw firstFailure.cause;
      // A message the catch-up could not read leaves the window unread through.
      const found: MailSearchResult = Object.assign(read, {
        unreadIds,
        more: more || (oldestFirst === true && unreadIds.length > 0),
        // A catch-up read goes oldest first, and says what it left as `more` alone.
        wholeFirst: oldestFirst === true ? undefined : wholeFirst,
        alsoRead: alsoRead.size === 0 ? undefined : [...alsoRead.values()],
      });
      return found;
    },
    async readThread({ access, threadId }, ctl) {
      const at = `/threads/${encodeURIComponent(threadId)}`;
      try {
        const thread = await call(
          deps,
          slots,
          access,
          `${at}?format=full`,
          ctl,
          threadSchema
        );
        return {
          id: thread.id,
          messages: thread.messages.slice(-threadMessages).map(fullOf),
        };
      } catch (cause) {
        if (!(cause instanceof AnswerTooLargeError)) throw cause;
      }
      // Too long to read whole in one answer (RLY55): a long reply chain quotes every message
      // before it, so 40 of them can pass the read cap. Its messages' ids alone, then the newest
      // `threadMessages` one at a time, each read whole under the same cap: what a whole read
      // hands back, never a part of one.
      const listed = await call(
        deps,
        slots,
        access,
        `${at}?format=minimal`,
        ctl,
        threadSchema
      );
      const messages = await boundedAll(
        listed.messages.slice(-threadMessages),
        policy.inFlight,
        (message) =>
          call(
            deps,
            slots,
            access,
            `/messages/${encodeURIComponent(message.id)}?format=full`,
            ctl,
            messageSchema
          )
      );
      return { id: listed.id, messages: messages.map(fullOf) };
    },
    async organize({ access, messageIds, action }, ctl) {
      const ids = [...new Set(messageIds)];
      if (action === "trash") {
        // Into Trash, where Gmail keeps it 30 days (FJ2). A few at a time for one account (GRL1),
        // and the same message trashed twice lands the same.
        await boundedWrites(ids, policy.inFlight, (id) =>
          call(
            deps,
            slots,
            access,
            `/messages/${encodeURIComponent(id)}/trash`,
            ctl,
            nothingSchema,
            { method: "POST" }
          )
        );
        return { updated: ids.length };
      }
      await call(
        deps,
        slots,
        access,
        "/messages/batchModify",
        ctl,
        nothingSchema,
        {
          method: "POST",
          body: { ids, ...labelsFor(action) },
        }
      );
      return { updated: ids.length };
    },
    async unsubscribeHeaders({ access, messageIds }, ctl) {
      const metadata = new URLSearchParams({ format: "metadata" });
      for (const name of [
        "From",
        "List-Unsubscribe",
        "List-Unsubscribe-Post",
      ]) {
        metadata.append("metadataHeaders", name);
      }
      const ids = [...new Set(messageIds)];
      const settled = await boundedSettled(
        ids,
        policy.inFlight,
        (id) =>
          call(
            deps,
            slots,
            access,
            `/messages/${encodeURIComponent(id)}?${metadata.toString()}`,
            ctl,
            messageSchema
          ),
        ctl.signal
      );
      return settled.flatMap((result) => {
        if (result.status === "fulfilled") {
          const message = result.value;
          return [
            {
              messageId: message.id,
              from: header(message.payload, "From"),
              listUnsubscribe: header(message.payload, "List-Unsubscribe"),
              listUnsubscribePost: header(
                message.payload,
                "List-Unsubscribe-Post"
              ),
            },
          ];
        }
        const cause: unknown = result.reason;
        // Gone since the search: there is nothing to read.
        if (cause instanceof PortError && cause.code === "connector.not_found")
          return [];
        throw cause;
      });
    },
    oneClickUnsubscribe: ({ url }, ctl) =>
      postOneClick(deps.pinnedEgress, url, ctl.signal),
    async draft({ access, mail }, ctl) {
      const made = await call(
        deps,
        slots,
        access,
        "/drafts",
        ctl,
        draftSchema,
        {
          method: "POST",
          body: { message: rawBody(mail) },
          safety: "refused_only",
        }
      );
      return { draftId: made.id, threadId: made.message?.threadId };
    },
    async send({ access, mail }, ctl) {
      const sent = await call(
        deps,
        slots,
        access,
        "/messages/send",
        ctl,
        sentSchema,
        {
          method: "POST",
          body: rawBody(mail),
          safety: "refused_only",
        }
      );
      return { id: sent.id, threadId: sent.threadId };
    },
    // `users.drafts.delete`: a draft already gone is what was asked for.
    async discardDraft({ access, draftId }, ctl) {
      try {
        await call(
          deps,
          slots,
          access,
          `/drafts/${encodeURIComponent(draftId)}`,
          ctl,
          nothingSchema,
          { method: "DELETE" }
        );
      } catch (cause) {
        if (
          cause instanceof PortError &&
          cause.code === "connector.not_found"
        ) {
          return;
        }
        throw cause;
      }
    },
    // `users.messages.attachments.get`: the body's `data` in base64url, its `size` in bytes. Its
    // answer is read no further than `maxBytes` written in base64 and its JSON (RLY11), so a file
    // past the limit is never held whole before the check, as it was.
    async readAttachment({ access, messageId, attachmentId, maxBytes }, ctl) {
      const part = await call(
        deps,
        slots,
        access,
        `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
        ctl,
        attachmentBodySchema,
        { maxBytes: Math.ceil(maxBytes / 3) * 4 + attachmentAnswerRoom }
      ).catch((cause: unknown) => {
        if (cause instanceof AnswerTooLargeError) {
          throw new PortError("mail.too_large", "That attachment is too big.");
        }
        throw cause;
      });
      if ((part.size ?? 0) > maxBytes) {
        throw new PortError("mail.too_large", "That attachment is too big.");
      }
      const bytes = new Uint8Array(Buffer.from(part.data, "base64url"));
      if (bytes.byteLength > maxBytes) {
        throw new PortError("mail.too_large", "That attachment is too big.");
      }
      return bytes;
    },
    pushReady: () => pushWiring(deps) !== undefined,
    // `users.getProfile`, then `users.watch` on the inbox alone (GPU3). Calling it again renews it.
    async watchInbox({ access }, ctl) {
      const { topic } = wiring();
      const profile = await call(
        deps,
        slots,
        access,
        "/profile",
        ctl,
        profileSchema
      );
      const watched = await call(
        deps,
        slots,
        access,
        "/watch",
        ctl,
        watchSchema,
        {
          method: "POST",
          body: {
            topicName: topic,
            labelIds: ["INBOX"],
            labelFilterBehavior: "include",
          },
        }
      );
      if (
        !counter.test(watched.historyId) ||
        !Number.isFinite(watched.expiration)
      ) {
        throw new PortError(
          "connector.unreadable",
          "Gmail's answer did not parse."
        );
      }
      return {
        address: profile.emailAddress,
        historyId: watched.historyId,
        expiresAt: watched.expiration,
      };
    },
    // `users.stop`: a mailbox with no watch answers the same.
    async stopWatch({ access }, ctl) {
      wiring();
      await call(deps, slots, access, "/stop", ctl, nothingSchema, {
        method: "POST",
      });
    },
    // `users.history.list`, new messages to the inbox only, and only whether there were any.
    async inboxAddedSince({ access, historyId }, ctl) {
      wiring();
      if (!counter.test(historyId)) return { expired: true };
      const query = new URLSearchParams({
        startHistoryId: historyId,
        historyTypes: "messageAdded",
        labelId: "INBOX",
        maxResults: "10",
      });
      try {
        const history = await call(
          deps,
          slots,
          access,
          `/history?${query.toString()}`,
          ctl,
          historySchema
        );
        return {
          added: history.history.some(
            (entry) => (entry.messagesAdded?.length ?? 0) > 0
          ),
          historyId: counter.test(history.historyId)
            ? history.historyId
            : historyId,
        };
      } catch (cause) {
        // Gmail's own word that the counter is too old to read from.
        if (
          cause instanceof PortError &&
          cause.code === "connector.not_found"
        ) {
          return { expired: true };
        }
        throw cause;
      }
    },
    async receivePush(webhook, ctl) {
      const { audience, serviceAccount, subscription } = wiring();
      return verifyPush(
        webhook,
        { audience, serviceAccount, subscription },
        ctl
      );
    },
    // `users.messages.get` with its Message-ID alone: what Gmail sent it as (critic medium 12).
    async sentMessageId({ access, id }, ctl) {
      const metadata = new URLSearchParams({ format: "metadata" });
      metadata.append("metadataHeaders", "Message-ID");
      const message = await call(
        deps,
        slots,
        access,
        `/messages/${encodeURIComponent(id)}?${metadata.toString()}`,
        ctl,
        messageSchema
      );
      const value = header(message.payload, "Message-ID")?.trim();
      return value === undefined || value === "" ? undefined : value;
    },
    // `users.getProfile`'s change counter (ae-r1, AE4).
    async mailboxCounter({ access }, ctl) {
      const profile = await call(
        deps,
        slots,
        access,
        "/profile",
        ctl,
        counterSchema
      );
      if (!counter.test(profile.historyId)) {
        throw new PortError(
          "connector.unreadable",
          "Gmail's answer did not parse."
        );
      }
      return profile.historyId;
    },
    // `users.history.list` over every label, spam included (critic low 19), then one metadata get
    // per new message that is not their own sent mail to others, a draft, or one already judged
    // (a mail they sent themselves came in, R7-12). Oldest
    // first, as Gmail pages them, and at most `max`: the counter it returns is that of the last
    // record wholly read, so the next look goes on from there and nothing is skipped (ae-fix,
    // AE82). Only a read that reached the end returns the mailbox's own newest counter.
    async messagesAddedSince({ access, historyId, skipIds, max }, ctl) {
      if (!counter.test(historyId)) return { expired: true };
      const skipped = new Set(skipIds);
      const ids: string[] = [];
      const taken = new Set<string>();
      // Each id's change, by its record's own counter (round 7, R7-2).
      const addedIn = new Map<string, string>();
      let reached = historyId;
      let full = false;
      // Only a last page Gmail handed over, with room left for all of it, reads as the whole of it.
      let ended = false;
      let page: string | undefined;
      /* oxlint-disable eslint/no-await-in-loop -- One page after another, as Gmail hands them. */
      for (let pages = 0; pages < historyPagesMax; pages += 1) {
        const query = new URLSearchParams({
          startHistoryId: historyId,
          historyTypes: "messageAdded",
          maxResults: "100",
        });
        if (page !== undefined) query.set("pageToken", page);
        let history: z.infer<typeof addedHistorySchema>;
        try {
          history = await call(
            deps,
            slots,
            access,
            `/history?${query.toString()}`,
            ctl,
            addedHistorySchema
          );
        } catch (cause) {
          // Gmail's own word that the counter is too old to read from.
          if (
            cause instanceof PortError &&
            cause.code === "connector.not_found"
          ) {
            return { expired: true };
          }
          throw cause;
        }
        for (const entry of history.history) {
          const fresh = (entry.messagesAdded ?? [])
            .map(({ message }) => message)
            .filter(
              (message) =>
                !skipped.has(message.id) &&
                !taken.has(message.id) &&
                !ownOnly(message.labelIds)
            )
            .map(({ id }) => id);
          if (entry.id !== undefined && counter.test(entry.id)) {
            for (const id of fresh) addedIn.set(id, entry.id);
          }
          const room = max - ids.length;
          if (fresh.length > room) {
            // A record wider than the room left: the first look takes what fits and stays on the
            // counter before it, and the next skips those by their ids.
            if (ids.length === 0) {
              for (const id of fresh.slice(0, room)) {
                ids.push(id);
                taken.add(id);
              }
            }
            full = true;
            break;
          }
          for (const id of fresh) {
            ids.push(id);
            taken.add(id);
          }
          // A record with no counter of its own cannot be gone on from: the counter stays put,
          // and a later look skips what it read by their ids.
          if (entry.id !== undefined && counter.test(entry.id)) {
            reached = entry.id;
          }
        }
        if (full) break;
        page = history.nextPageToken;
        if (page === undefined || page === "") {
          if (counter.test(history.historyId)) reached = history.historyId;
          ended = true;
          break;
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
      const metadata = metadataQuery(true);
      const settled = await boundedSettled(
        ids,
        policy.inFlight,
        (id) =>
          call(
            deps,
            slots,
            access,
            `/messages/${encodeURIComponent(id)}?${metadata.toString()}`,
            ctl,
            messageSchema
          ),
        ctl.signal
      );
      const messages: MailMessageSummary[] = [];
      for (const result of settled) {
        if (result.status === "fulfilled") {
          // A label can come after the add: their own sent mail is still theirs.
          if (ownOnly(result.value.labelIds)) continue;
          const added = addedIn.get(result.value.id);
          messages.push(
            added === undefined
              ? summaryOf(result.value, true)
              : { ...summaryOf(result.value, true), addedIn: added }
          );
          continue;
        }
        const cause: unknown = result.reason;
        // Gone since it was added: there is nothing to read.
        if (cause instanceof PortError && cause.code === "connector.not_found")
          continue;
        throw cause;
      }
      return { messages, historyId: reached, complete: ended && !full };
    },
  };
}

const attachmentBodySchema = z.looseObject({
  data: z.string(),
  size: z.number().optional(),
});
