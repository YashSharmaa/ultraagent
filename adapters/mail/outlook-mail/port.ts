/**
 * Outlook mail through Microsoft Graph v1.0, read from its reference: `list messages` with
 * `$search` and `$filter`, `get message`, `list attachments`, `move`, `update`, `createReply`,
 * `create message`, `add attachment` (a file of up to 3 MB, F93) and `send` (retrieved 2026-11-08).
 * Each call carries the person's own access token and nothing that names them. Nothing read is
 * kept here.
 *
 * A thread is Graph's `conversationId`. Bodies are asked for as text (`Prefer:
 * outlook.body-content-type="text"`), so no HTML reaches anyone. Graph has no idempotency key on
 * a send, so a message carries ours in a single-value extended property, and a send that finds
 * one already sent under it says so instead of sending again.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import {
  boundedAll,
  vendorCallDefaults,
  vendorFailureOf,
  vendorLimitError,
  withVendorRetries,
} from "@core/ports/pacing";
import type { RepeatSafety } from "@core/ports/pacing";
import { answerCapOf, readAllBytes, readAllText } from "@core/ports/read-body";
import { boundedWrites } from "@core/ports/acting";
import { postOneClick } from "@core/ports/mail-unsubscribe";
import type { JsonObject } from "@core/control-plane/types";
import type { ConnectorAccess } from "@core/ports/connector";
import type {
  MailMessage,
  MailMessageSummary,
  MailOrganizeAction,
  MailOutgoing,
  MailPort,
  MailSearchResult,
} from "@core/ports/mail";

const apiRoot = "https://graph.microsoft.com/v1.0/me";
const callLimitMs = 10_000;
/** A thread can run long. The newest are what anyone is asking about. */
const threadMessages = 20;

/** Ours, in a namespace of our own, so a retry of the same approved send finds the first one. */
const idempotencyProperty =
  "String {6a1f3c2e-8b4d-4e7a-9f05-2c7d1b8e3a46} Name idempotency";

const summaryFields =
  "id,conversationId,from,toRecipients,subject,receivedDateTime,internetMessageId,bodyPreview,categories,isRead,flag";

/**
 * Who and when alone (decision OWN2, OWN60): a records read's listing asks for no subject and no
 * preview, and gives whom they copied, which the summary's fields leave out.
 */
const headersFields =
  "id,conversationId,from,toRecipients,ccRecipients,receivedDateTime";
/** The same for their sent mail, with when each was sent, the field its listing pages by (OWN99). */
const sentHeadersFields = `${headersFields},sentDateTime`;

const addressSchema = z.looseObject({
  emailAddress: z
    .looseObject({
      name: z.string().nullish(),
      address: z.string().nullish(),
    })
    .nullish(),
});

/** A message's sender and its internet headers, which Graph gives only when asked by name. */
const headersSchema = z.looseObject({
  id: z.string(),
  from: addressSchema.nullish(),
  internetMessageHeaders: z
    .array(
      z.looseObject({
        name: z.string().nullish(),
        value: z.string().nullish(),
      })
    )
    .nullish(),
});

const messageSchema = z.looseObject({
  id: z.string(),
  conversationId: z.string().nullish(),
  from: addressSchema.nullish(),
  toRecipients: z.array(addressSchema).nullish(),
  ccRecipients: z.array(addressSchema).nullish(),
  subject: z.string().nullish(),
  receivedDateTime: z.string().nullish(),
  sentDateTime: z.string().nullish(),
  internetMessageId: z.string().nullish(),
  bodyPreview: z.string().nullish(),
  categories: z.array(z.string()).nullish(),
  isRead: z.boolean().nullish(),
  isDraft: z.boolean().nullish(),
  flag: z.looseObject({ flagStatus: z.string().nullish() }).nullish(),
  hasAttachments: z.boolean().nullish(),
  body: z
    .looseObject({
      contentType: z.string().nullish(),
      content: z.string().nullish(),
    })
    .nullish(),
});

type GraphMessage = z.infer<typeof messageSchema>;

const listSchema = z.looseObject({
  value: z.array(messageSchema).default([]),
  // Graph's own word that more matched than this page holds (SF5).
  "@odata.nextLink": z.string().optional(),
});

const attachmentsSchema = z.looseObject({
  value: z
    .array(
      z.looseObject({
        id: z.string(),
        name: z.string().nullish(),
        size: z.number().nullish(),
      })
    )
    .default([]),
});

/**
 * What a status means to the caller, in closed codes. A 401 is worth one refresh. A 429 and a 5xx
 * carry Graph's reason as a closed code (`error.code`) and its `Retry-After`, and no word (GRL3).
 */
async function connectorErrorOf(response: Response, now: number) {
  const failure = await vendorFailureOf(response, now);
  const limit = vendorLimitError(failure, "Microsoft Graph");
  if (limit) return limit;
  const { status } = failure;
  if (status === 401) {
    return new PortError(
      "connector.unauthorized",
      "The access token was refused."
    );
  }
  if (status === 403) {
    return new PortError(
      "connector.forbidden",
      "The account has not allowed this."
    );
  }
  if (status === 404) {
    return new PortError("connector.not_found", "Nothing by that id.");
  }
  return new PortError(
    "connector.status",
    `Microsoft Graph answered ${String(status)}.`
  );
}

const nothingSchema = z.unknown().transform(() => undefined);

/**
 * One request, tried again as `safety` allows (GRL2): a read, a change of fields and a delete land
 * once however often they run; a send, a move or a new draft goes again only after a 429, which
 * Graph answers before doing anything.
 */
async function call<T>(
  deps: AdapterDeps,
  access: ConnectorAccess,
  path: string,
  ctl: Ctl,
  schema: z.ZodType<T>,
  init: {
    readonly method?: string;
    readonly body?: JsonObject;
    readonly safety?: RepeatSafety;
  } = {}
): Promise<T> {
  const method = init.method ?? "GET";
  return withVendorRetries(
    () => callOnce(deps, access, path, ctl, schema, init),
    {
      ctl,
      now: deps.now,
      safety:
        init.safety ??
        (method === "GET" || method === "PATCH" || method === "DELETE"
          ? "safe"
          : "refused_only"),
      policy: deps.vendorCalls,
    }
  );
}

/** One request, sent once: its answer when Graph said yes, its closed code when not. */
async function sendOnce(
  deps: AdapterDeps,
  access: ConnectorAccess,
  path: string,
  ctl: Ctl,
  init: {
    readonly method?: string;
    readonly body?: JsonObject;
    readonly accept?: string;
  }
): Promise<Response> {
  const method = init.method ?? "GET";
  const accept = init.accept ?? "application/json";
  const prefer = 'outlook.body-content-type="text"';
  const signal = AbortSignal.any([
    ctl.signal,
    AbortSignal.timeout(callLimitMs),
  ]);
  // On an account the app-connection service holds, the same request goes through the gate's
  // relay, with no token of ours (OLK3): its own refusal is a closed code, passed on as it is.
  const sent = access.relay
    ? access.relay.send(
        {
          method,
          url: `${apiRoot}${path}`,
          headers: { accept, prefer },
          body: init.body,
        },
        signal
      )
    : deps.fetch(`${apiRoot}${path}`, {
        method,
        headers: {
          accept,
          authorization: `Bearer ${access.accessToken}`,
          "content-type": "application/json",
          prefer,
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal,
      });
  const response = await sent.catch((cause: unknown) => {
    // The relay's own refusal keeps its code and is not retried; a bearer call is as before.
    if (access.relay && cause instanceof PortError) throw cause;
    throw new PortError("connector.unreachable", "Outlook did not answer.", {
      cause,
      retryable: true,
    });
  });
  if (!response.ok) throw await connectorErrorOf(response, deps.now());
  return response;
}

/** Graph's answer past what one read takes (RLY9): the call fails, and nothing of it is kept. */
const tooLargeAnswer = {
  code: "connector.too_large",
  message: "Outlook's answer was more than one read takes.",
} as const;

async function callOnce<T>(
  deps: AdapterDeps,
  access: ConnectorAccess,
  path: string,
  ctl: Ctl,
  schema: z.ZodType<T>,
  init: { readonly method?: string; readonly body?: JsonObject }
): Promise<T> {
  const response = await sendOnce(deps, access, path, ctl, init);
  // Read whole or not at all, never past the cap (RLY9).
  const text = await readAllText(
    response,
    answerCapOf(deps.vendorCalls),
    tooLargeAnswer,
    ctl.noteAnswerBytes
  );
  const result = schema.safeParse(text === "" ? undefined : JSON.parse(text));
  if (!result.success) {
    throw new PortError(
      "connector.unreadable",
      "Outlook's answer did not parse."
    );
  }
  return result.data;
}

function shownAddress(entry: z.infer<typeof addressSchema> | null | undefined) {
  const address = entry?.emailAddress?.address ?? undefined;
  const name = entry?.emailAddress?.name ?? undefined;
  if (!address) return name;
  return name && name !== address ? `${name} <${address}>` : address;
}

/** Outlook's flags, said the way a label list says them. */
function labelsOf(message: GraphMessage) {
  return [
    ...(message.isRead === false ? ["UNREAD"] : []),
    ...(message.flag?.flagStatus === "flagged" ? ["STARRED"] : []),
    ...(message.categories ?? []),
  ];
}

function summaryOf(message: GraphMessage): MailMessageSummary {
  const to = (message.toRecipients ?? []).flatMap(
    (entry) => shownAddress(entry) ?? []
  );
  return {
    id: message.id,
    threadId: message.conversationId ?? message.id,
    from: shownAddress(message.from),
    to: to.length > 0 ? to.join(", ") : undefined,
    subject: message.subject ?? undefined,
    date: message.receivedDateTime ?? undefined,
    messageId: message.internetMessageId ?? undefined,
    snippet: message.bodyPreview ?? "",
    labels: labelsOf(message),
  };
}

/**
 * A message as a headers-only read keeps it (OWN60): who it went between and when, and none of its
 * words, whatever else a server sent back. A sent message's when is when it was sent, the field its
 * listing is filtered and ordered by, so a read paging back below it keeps its place (OWN99): one
 * kept by when it arrived could re-read or skip a message at a page's edge.
 */
function headersOf(message: GraphMessage, sent: boolean): MailMessageSummary {
  const listed = (entries: GraphMessage["toRecipients"]) => {
    const shown = (entries ?? []).flatMap((entry) => shownAddress(entry) ?? []);
    return shown.length > 0 ? shown.join(", ") : undefined;
  };
  return {
    id: message.id,
    threadId: message.conversationId ?? message.id,
    from: shownAddress(message.from),
    to: listed(message.toRecipients),
    cc: listed(message.ccRecipients),
    subject: undefined,
    // A server that sent no sentDateTime is read as before, by when it arrived.
    date:
      (sent
        ? (message.sentDateTime ?? message.receivedDateTime)
        : message.receivedDateTime) ?? undefined,
    messageId: undefined,
    snippet: "",
    labels: [],
  };
}

/** Graph's text, or HTML with its tags taken out where a server ignored the preference. */
function plainBody(message: GraphMessage) {
  const content = message.body?.content ?? "";
  if (message.body?.contentType?.toLowerCase() !== "html") return content;
  return content
    .replace(/<(?:style|script)[^>]*>[\s\S]*?<\/(?:style|script)>/giu, " ")
    .replace(/<[^>]+>/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

/** A literal in an OData filter, with its quotes doubled. */
function odataString(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

/** `$search` takes a phrase in double quotes, so none can be inside it. */
function searchPhrase(text: string) {
  return `"${text.replaceAll('"', " ").replaceAll("\\", " ").trim()}"`;
}

/**
 * Graph takes a file attachment of up to 3 MB on the message in one request; a bigger one needs an
 * upload session, which this does not open (F93, CWK8). Past it, nothing is written.
 */
const attachmentLimitBytes = 3 * 1024 * 1024;

function tooBig(mail: MailOutgoing) {
  return (mail.attachments ?? []).some(
    (file) => file.bytes.byteLength > attachmentLimitBytes
  );
}

function recipients(values: readonly string[]) {
  return values.map((address) => ({
    emailAddress: { address: address.replace(/[\r\n]+/gu, " ").trim() },
  }));
}

/** The message as Graph takes it, our key on it, plain text only. */
function messageBody(mail: MailOutgoing): JsonObject {
  return {
    subject: mail.subject.replace(/[\r\n]+/gu, " ").trim(),
    body: { contentType: "Text", content: mail.body },
    toRecipients: recipients(mail.to),
    ccRecipients: recipients(mail.cc),
    bccRecipients: recipients(mail.bcc),
    singleValueExtendedProperties: [
      { id: idempotencyProperty, value: mail.idempotencyId },
    ],
  };
}

function changeFor(
  action: MailOrganizeAction
):
  | { readonly kind: "move"; readonly destinationId: string }
  | { readonly kind: "patch"; readonly body: JsonObject } {
  switch (action) {
    case "archive":
      return { kind: "move", destinationId: "archive" };
    case "move_to_inbox":
      return { kind: "move", destinationId: "inbox" };
    // Deleted Items, where they can take it back (FJ2): never a delete for good.
    case "trash":
      return { kind: "move", destinationId: "deleteditems" };
    case "mark_read":
      return { kind: "patch", body: { isRead: true } };
    case "mark_unread":
      return { kind: "patch", body: { isRead: false } };
    case "star":
      return { kind: "patch", body: { flag: { flagStatus: "flagged" } } };
    case "unstar":
      return { kind: "patch", body: { flag: { flagStatus: "notFlagged" } } };
  }
  throw new PortError("mail.unsupported", "No such change.");
}

export function createOutlookMailPort(deps: AdapterDeps): MailPort {
  const messagesOf = async (
    access: ConnectorAccess,
    conversationId: string,
    select: string,
    ctl: Ctl
  ) => {
    const query = new URLSearchParams({
      $filter: `conversationId eq ${odataString(conversationId)}`,
      $select: select,
      $top: "50",
    });
    const listed = await call(
      deps,
      access,
      `/messages?${query.toString()}`,
      ctl,
      listSchema
    );
    // Graph will not sort a conversation filter by date, so the order is made here.
    return listed.value.toSorted((a, b) =>
      (a.receivedDateTime ?? "").localeCompare(b.receivedDateTime ?? "")
    );
  };

  /**
   * The files a mail carries, each added once to its draft by `POST /messages/{id}/attachments`:
   * one already there by its name (a retry under the same key) is not added again.
   */
  const attachTo = async (
    access: ConnectorAccess,
    draftId: string,
    mail: MailOutgoing,
    ctl: Ctl
  ) => {
    const files = mail.attachments ?? [];
    if (files.length === 0) return;
    const path = `/messages/${encodeURIComponent(draftId)}/attachments`;
    const there = new Set(
      (
        await call(
          deps,
          access,
          `${path}?$select=id,name`,
          ctl,
          attachmentsSchema
        )
      ).value.flatMap(({ name }) => name ?? [])
    );
    /* oxlint-disable eslint/no-await-in-loop -- Each file once, in order. */
    for (const file of files) {
      const name = file.filename.replace(/[\r\n]+/gu, " ").trim() || "file";
      if (there.has(name)) continue;
      await call(deps, access, path, ctl, z.looseObject({ id: z.string() }), {
        method: "POST",
        body: {
          "@odata.type": "#microsoft.graph.fileAttachment",
          name,
          contentType: file.mediaType,
          contentBytes: Buffer.from(file.bytes).toString("base64"),
        },
      });
      there.add(name);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  };

  /** A draft, in its conversation when it answers one, with our key on it and its files. */
  const writeDraft = async (
    access: ConnectorAccess,
    mail: MailOutgoing,
    ctl: Ctl
  ) => {
    const made = await writeText(access, mail, ctl);
    await attachTo(access, made.id, mail, ctl);
    return made;
  };

  /** The draft's words, in its conversation when it answers one, with our key on it. */
  const writeText = async (
    access: ConnectorAccess,
    mail: MailOutgoing,
    ctl: Ctl
  ) => {
    const latest = mail.threadId
      ? (
          await messagesOf(
            access,
            mail.threadId,
            "id,receivedDateTime,isDraft",
            ctl
          )
        ).findLast((message) => message.isDraft !== true)
      : undefined;
    if (!latest) {
      return call(deps, access, "/messages", ctl, messageSchema, {
        method: "POST",
        body: messageBody(mail),
      });
    }
    const reply = await call(
      deps,
      access,
      `/messages/${encodeURIComponent(latest.id)}/createReply`,
      ctl,
      messageSchema,
      { method: "POST", body: {} }
    );
    return call(
      deps,
      access,
      `/messages/${encodeURIComponent(reply.id)}`,
      ctl,
      messageSchema,
      { method: "PATCH", body: messageBody(mail) }
    );
  };

  /** What was already written under this approval's key: a draft, or a message sent. */
  const underKey = async (
    access: ConnectorAccess,
    mail: MailOutgoing,
    ctl: Ctl
  ) => {
    const query = new URLSearchParams({
      $filter: `singleValueExtendedProperties/Any(ep: ep/id eq ${odataString(idempotencyProperty)} and ep/value eq ${odataString(mail.idempotencyId)})`,
      $select: "id,conversationId,isDraft",
    });
    const found = await call(
      deps,
      access,
      `/messages?${query.toString()}`,
      ctl,
      listSchema
    );
    return found.value;
  };

  return {
    async search(
      { access, text, maxResults, folder, headersOnly, before },
      ctl
    ) {
      const trimmed = text.trim();
      // Who and when alone, with whom they copied, only on a listing asked for nothing in
      // particular (OWN60): a phrase search keeps the summary's fields.
      const headers = headersOnly === true && trimmed === "";
      // Their sent mail is the well-known `sentitems` folder, newest sent first (WA10).
      const sent = folder === "sent";
      const query = new URLSearchParams({
        $top: String(maxResults),
        $select: headers
          ? sent
            ? sentHeadersFields
            : headersFields
          : summaryFields,
      });
      if (trimmed === "") {
        const at = sent ? "sentDateTime" : "receivedDateTime";
        // Below a moment, by the same field it is ordered by, as Graph asks (OWN79).
        if (before !== undefined) {
          query.set("$filter", `${at} lt ${new Date(before).toISOString()}`);
        }
        query.set("$orderby", `${at} desc`);
      } else {
        if (before !== undefined) {
          throw new PortError(
            "connector.invalid",
            "A phrase search takes no moment to list before."
          );
        }
        query.set("$search", searchPhrase(trimmed));
      }
      const path = sent
        ? `/mailFolders/sentitems/messages?${query.toString()}`
        : trimmed === ""
          ? `/mailFolders/inbox/messages?${query.toString()}`
          : `/messages?${query.toString()}`;
      const listed = await call(deps, access, path, ctl, listSchema);
      const found: MailSearchResult = Object.assign(
        listed.value.map((message) =>
          headers ? headersOf(message, sent) : summaryOf(message)
        ),
        { more: listed["@odata.nextLink"] !== undefined }
      );
      return found;
    },
    async readThread({ access, threadId }, ctl) {
      const messages = (
        await messagesOf(
          access,
          threadId,
          `${summaryFields},body,hasAttachments,isDraft`,
          ctl
        )
      )
        .filter((message) => message.isDraft !== true)
        .slice(-threadMessages);
      if (messages.length === 0) {
        throw new PortError("connector.not_found", "Nothing by that id.");
      }
      // Graph takes a few requests in flight for one mailbox (GRL1).
      const read = await boundedAll(
        messages,
        (deps.vendorCalls ?? vendorCallDefaults).inFlight,
        async (message): Promise<MailMessage> => {
          const attachments = message.hasAttachments
            ? await call(
                deps,
                access,
                `/messages/${encodeURIComponent(message.id)}/attachments?$select=id,name,size`,
                ctl,
                attachmentsSchema
              )
            : { value: [] };
          return Object.assign(summaryOf(message), {
            body: plainBody(message),
            attachments: attachments.value.map((attachment) => ({
              attachmentId: attachment.id,
              filename: attachment.name ?? "attachment",
              size: attachment.size ?? 0,
            })),
          });
        }
      );
      return { id: threadId, messages: read };
    },
    async organize({ access, messageIds, action }, ctl) {
      const ids = [...new Set(messageIds)];
      const change = changeFor(action);
      // A few at a time for one mailbox (GRL1): their ids, however many they named.
      await boundedWrites(
        ids,
        (deps.vendorCalls ?? vendorCallDefaults).inFlight,
        (id) =>
          change.kind === "move"
            ? call(
                deps,
                access,
                `/messages/${encodeURIComponent(id)}/move`,
                ctl,
                nothingSchema,
                {
                  method: "POST",
                  body: { destinationId: change.destinationId },
                }
              )
            : call(
                deps,
                access,
                `/messages/${encodeURIComponent(id)}`,
                ctl,
                nothingSchema,
                { method: "PATCH", body: change.body }
              )
      );
      return { updated: ids.length };
    },
    async unsubscribeHeaders({ access, messageIds }, ctl) {
      const ids = [...new Set(messageIds)];
      const read = await boundedAll(
        ids,
        (deps.vendorCalls ?? vendorCallDefaults).inFlight,
        async (id) => {
          try {
            return await call(
              deps,
              access,
              `/messages/${encodeURIComponent(id)}?$select=from,internetMessageHeaders`,
              ctl,
              headersSchema
            );
          } catch (cause) {
            // Gone since the search: there is nothing to read.
            if (
              cause instanceof PortError &&
              cause.code === "connector.not_found"
            )
              return undefined;
            throw cause;
          }
        }
      );
      return read.flatMap((message) => {
        if (!message) return [];
        const named = (name: string) =>
          (message.internetMessageHeaders ?? []).find(
            (item) => item.name?.toLowerCase() === name.toLowerCase()
          )?.value ?? undefined;
        return [
          {
            messageId: message.id,
            from: shownAddress(message.from),
            listUnsubscribe: named("List-Unsubscribe"),
            listUnsubscribePost: named("List-Unsubscribe-Post"),
          },
        ];
      });
    },
    oneClickUnsubscribe: ({ url }, ctl) =>
      postOneClick(deps.pinnedEgress, url, ctl.signal),
    async draft({ access, mail }, ctl) {
      if (tooBig(mail)) {
        throw new PortError("mail.too_large", "That file is too big to send.");
      }
      const earlier = (await underKey(access, mail, ctl)).at(0);
      if (earlier?.isDraft === true) {
        await attachTo(access, earlier.id, mail, ctl);
      }
      const made = earlier ?? (await writeDraft(access, mail, ctl));
      return {
        draftId: made.id,
        threadId: made.conversationId ?? undefined,
      };
    },
    async send({ access, mail }, ctl) {
      if (tooBig(mail)) {
        throw new PortError("mail.too_large", "That file is too big to send.");
      }
      const earlier = await underKey(access, mail, ctl);
      const sent = earlier.find((message) => message.isDraft === false);
      // Already gone out under this approval: saying so is the whole of a retry.
      if (sent) {
        return { id: sent.id, threadId: sent.conversationId ?? undefined };
      }
      const waiting = earlier.find((message) => message.isDraft === true);
      // A draft an earlier try left under this key gets whatever files it is missing first.
      if (waiting) await attachTo(access, waiting.id, mail, ctl);
      const draft = waiting ?? (await writeDraft(access, mail, ctl));
      await call(
        deps,
        access,
        `/messages/${encodeURIComponent(draft.id)}/send`,
        ctl,
        nothingSchema,
        { method: "POST" }
      );
      return { id: draft.id, threadId: draft.conversationId ?? undefined };
    },
    // A draft is a message in Drafts: deleting it moves it to Deleted Items, as Outlook does.
    async discardDraft({ access, draftId }, ctl) {
      try {
        await call(
          deps,
          access,
          `/messages/${encodeURIComponent(draftId)}`,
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
    // `get attachment` with `$select`, so its size is known before a byte of it is read, then its
    // raw bytes from `/$value`, read no further than `maxBytes` (RLY11). Graph allows an attachment
    // of about 150 MB, and read whole as base64 first it was held in memory before any check.
    async readAttachment({ access, messageId, attachmentId, maxBytes }, ctl) {
      const at = `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`;
      const part = await call(
        deps,
        access,
        `${at}?$select=id,name,size,contentType`,
        ctl,
        fileAttachmentSchema
      );
      const kind = part["@odata.type"];
      if (kind !== undefined && kind !== null && kind !== fileAttachmentType) {
        throw new PortError(
          "mail.not_a_file",
          "That attachment is not a file."
        );
      }
      if ((part.size ?? 0) > maxBytes) {
        throw new PortError("mail.too_large", "That attachment is too big.");
      }
      return withVendorRetries(
        async () =>
          readAllBytes(
            await sendOnce(deps, access, `${at}/$value`, ctl, {
              accept: "*/*",
            }),
            maxBytes,
            { code: "mail.too_large", message: "That attachment is too big." },
            ctl.noteAnswerBytes
          ),
        {
          ctl,
          now: deps.now,
          safety: "safe",
          policy: deps.vendorCalls,
        }
      );
    },
  };
}

/** Graph's type for an attachment that is a file, as against a message or a link. */
const fileAttachmentType = "#microsoft.graph.fileAttachment";

const fileAttachmentSchema = z.looseObject({
  "@odata.type": z.string().nullish(),
  size: z.number().nullish(),
});
