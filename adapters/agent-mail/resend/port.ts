/**
 * Resend, for the agent's own address. Inbound arrives as an `email.received` webhook signed the
 * Standard Webhooks way (Svix headers), with no words in it: the mail is fetched by id, and only
 * once our side knows the address is someone's. Outbound goes from our domain with an idempotency
 * key, so a retried approval sends once. The From header is a claim: what counts is the verdict
 * Resend's receiving server computed (`authentication`, which a sender cannot write), or failing
 * that our own receiving server's `Authentication-Results`, named by `AGENT_MAIL_AUTHSERV_ID`.
 * A mail whose envelope is a Gmail forward has its raw message read once more, so the ARC seal on
 * it can be checked (decision AM10), and attachments are fetched one at a time by their signed
 * links, never with our key (AM11). A mail that could be the person's own message has its raw
 * message read too (`proveAuthorship`, EMC13): its one From, To, Cc and Date as they arrived, and
 * its own DKIM signature by the From domain checked by our side against DNS, since Resend's DKIM
 * "pass" does not say which domain signed.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  addressOf,
  authorshipOf,
  displayNameOf,
  forwardingSealers,
  loopSignsOf,
  providerForwardOf,
  senderAuthOf,
  senderAuthOfVerdicts,
} from "@core/ports/agent-mail";
import type {
  AgentMailNotice,
  AgentMailOutgoing,
  AgentMailPort,
  AgentMailReceipt,
  MailForward,
} from "@core/ports/agent-mail";
import { parseMessage, topReturnPath } from "@core/ports/mail-arc";
import type { InboundWebhook } from "@core/ports/channel";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { checkArc } from "./arc";
import { verifiedDkim } from "./dkim";

const apiBase = "https://api.resend.com";
const callLimitMs = 10_000;
/** A webhook older or newer than this is refused, so a captured one cannot be played again. */
const toleranceSeconds = 5 * 60;
/** The most of one mail's words we keep hold of. A receipt is far shorter. */
const maxTextChars = 40_000;
/** A raw message read to check its seal. A forwarded receipt with its PDF is a few MB. */
const maxRawBytes = 20 * 1024 * 1024;

const receivedSchema = z.looseObject({
  type: z.string(),
  data: z
    .looseObject({
      email_id: z.string().min(1),
      to: z.array(z.string()).default([]),
      // Where a forward was going: a Gmail filter's forward keeps the person's own To.
      received_for: z.array(z.string()).nullish(),
    })
    .optional(),
});

const headerValueSchema = z.union([z.string(), z.array(z.string())]);

const emailSchema = z.looseObject({
  id: z.string().min(1),
  from: z.string().default(""),
  to: z.array(z.string()).default([]),
  subject: z.string().nullish(),
  text: z.string().nullish(),
  html: z.string().nullish(),
  created_at: z.string().optional(),
  // An object of header names, or a list of name and value. Read either way.
  headers: z
    .union([
      z.record(z.string(), headerValueSchema),
      z.array(z.looseObject({ name: z.string(), value: z.string() })),
    ])
    .nullish(),
  received_for: z.array(z.string()).nullish(),
  /** What Resend's receiving server found: a sender cannot write these. */
  authentication: z
    .looseObject({
      spf: z.string().nullish(),
      dkim: z.string().nullish(),
      dmarc: z.string().nullish(),
    })
    .nullish(),
  raw: z.looseObject({ download_url: z.string() }).nullish(),
  attachments: z
    .array(
      z.looseObject({
        id: z.string().min(1),
        filename: z.string().nullish(),
        content_type: z.string().nullish(),
        content_disposition: z.string().nullish(),
        content_id: z.string().nullish(),
        size: z.number().nonnegative().nullish(),
      })
    )
    .nullish(),
});

const attachmentSchema = z.looseObject({
  id: z.string().min(1),
  size: z.number().nonnegative().nullish(),
  download_url: z.string().min(1),
});

const sentSchema = z.looseObject({ id: z.string().min(1) });

/** Every value of a header, in the order the mail has them. */
function headerValues(
  headers: z.infer<typeof emailSchema>["headers"],
  name: string
): readonly string[] {
  if (!headers) return [];
  const wanted = name.toLowerCase();
  if (Array.isArray(headers)) {
    return headers
      .filter((header) => header.name.toLowerCase() === wanted)
      .map((header) => header.value);
  }
  return Object.entries(headers)
    .filter(([key]) => key.toLowerCase() === wanted)
    .flatMap(([, value]) => (Array.isArray(value) ? value : [value]));
}

/** The words of an HTML part with its tags, styles and scripts taken out. */
function wordsOfHtml(html: string) {
  return html
    .replaceAll(/<(?:style|script)[^>]*>[\s\S]*?<\/(?:style|script)>/giu, " ")
    .replaceAll(/<br\s*\/?>|<\/(?:p|div|tr|li|h\d)>/giu, "\n")
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll(/&nbsp;/giu, " ")
    .replaceAll(/&amp;/giu, "&")
    .replaceAll(/[ \t]+/gu, " ")
    .replaceAll(/\n\s*\n+/gu, "\n")
    .trim();
}

/** Standard Webhooks: HMAC-SHA256 of `id.timestamp.body`, under the secret after `whsec_`. */
function signatureMatches(input: {
  readonly secret: string;
  readonly id: string;
  readonly timestamp: string;
  readonly body: Uint8Array;
  readonly signatures: string;
}) {
  const key = Buffer.from(input.secret.replace(/^whsec_/u, ""), "base64");
  if (key.length === 0) return false;
  const expected = createHmac("sha256", key)
    .update(`${input.id}.${input.timestamp}.`)
    .update(input.body)
    .digest();
  return input.signatures.split(" ").some((entry) => {
    const [version, value] = entry.split(",", 2);
    if (version !== "v1" || !value) return false;
    const given = Buffer.from(value, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/**
 * What Resend is sent: plain text, HTML beside it only when there is some (WLM5), one-line headers,
 * and a reply address only when there is one.
 */
function outgoingBody(mail: AgentMailOutgoing) {
  const plain = {
    from: `${mail.from.name.replaceAll(/["<>\r\n]/gu, "")} <${mail.from.address}>`,
    to: [...mail.to],
    subject: mail.subject.replaceAll(/[\r\n]+/gu, " "),
    text: mail.text,
  };
  const base =
    mail.html === undefined || mail.html === ""
      ? plain
      : { ...plain, html: mail.html };
  const withReply = mail.replyTo ? { ...base, reply_to: mail.replyTo } : base;
  const unsubscribe = oneClickUnsubscribe(mail.unsubscribeUrl);
  const inReplyTo = messageIdHeader(mail.inReplyTo);
  const references = (mail.references ?? [])
    .map(messageIdHeader)
    .filter((id) => id !== undefined);
  const headers: (readonly [name: string, value: string])[] = [];
  if (unsubscribe) {
    headers.push(
      ["List-Unsubscribe", `<${unsubscribe}>`],
      ["List-Unsubscribe-Post", "List-Unsubscribe=One-Click"]
    );
  }
  // A reply to their mail threads under it (EMC5), and says it answers one, so no responder that
  // heeds RFC 3834 answers it back (EMC6).
  if (inReplyTo) {
    headers.push(
      ["In-Reply-To", inReplyTo],
      ["References", [...references, inReplyTo].slice(-20).join(" ")]
    );
  }
  if (mail.answers === true) {
    headers.push(
      ["Auto-Submitted", "auto-replied"],
      ["X-Loop", mail.from.address]
    );
  }
  return headers.length === 0
    ? withReply
    : { ...withReply, headers: Object.fromEntries(headers) };
}

/** One `<id@host>` on one line, or nothing: a header takes no other. */
function messageIdHeader(id: string | undefined) {
  const trimmed = id?.trim();
  return trimmed !== undefined && /^<[^<>\s]{1,250}>$/u.test(trimmed)
    ? trimmed
    : undefined;
}

/** The message ids in a `References` header, oldest first. */
function messageIdsIn(values: readonly string[]) {
  return values
    .flatMap((value) => value.match(/<[^<>\s]{1,250}>/gu) ?? [])
    .slice(-20);
}

/** An https address on one line, or nothing: a header takes no other. */
function oneClickUnsubscribe(url: string | undefined) {
  if (!url || /[\s<>]/u.test(url)) return undefined;
  try {
    return new URL(url).protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}

/** A signed link of Resend's own, on https, and nothing else. */
function signedLink(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** A response's bytes, or undefined once they pass `maxBytes`: nothing is cut short and used. */
async function boundedBytes(response: Response, maxBytes: number) {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    return undefined;
  }
  if (!response.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      await response.body.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

function requireEnv(value: string | undefined, name: string) {
  if (!value) {
    throw new PortError("agent_mail.missing_key", `${name} is not set.`, {
      retryable: true,
    });
  }
  return value;
}

export function createResendMailPort(deps: AdapterDeps): AgentMailPort {
  const signal = (ctl: Ctl) =>
    AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]);

  async function call(
    path: string,
    init: {
      readonly method: "GET" | "POST";
      readonly headers?: Readonly<Record<string, string>>;
      readonly body?: string;
    },
    ctl: Ctl
  ) {
    const key = requireEnv(deps.env.RESEND_API_KEY, "RESEND_API_KEY");
    const headers = new Headers(init.headers);
    headers.set("accept", "application/json");
    headers.set("authorization", `Bearer ${key}`);
    return deps.fetch(`${apiBase}${path}`, {
      method: init.method,
      headers,
      body: init.body,
      signal: signal(ctl),
    });
  }

  /** A received mail as Resend gives it, or undefined once it no longer has it. */
  async function receivedEmail(id: string, ctl: Ctl) {
    const response = await call(
      `/emails/receiving/${encodeURIComponent(id)}`,
      { method: "GET" },
      ctl
    );
    if (response.status === 404) return undefined;
    if (!response.ok) {
      throw new PortError(
        "agent_mail.fetch_failed",
        `Resend answered ${String(response.status)}.`,
        { retryable: response.status >= 500 || response.status === 429 }
      );
    }
    const parsed = emailSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new PortError(
        "agent_mail.unreadable",
        "Resend's answer did not parse."
      );
    }
    return parsed.data;
  }

  /**
   * The raw message behind its signed link, one character per byte, fetched with no key of ours.
   * Undefined when there is none, the link is not one to follow, or it is past the cap.
   */
  async function rawOf(email: z.infer<typeof emailSchema>, ctl: Ctl) {
    if (!email.raw) return undefined;
    const link = signedLink(email.raw.download_url);
    if (!link) return undefined;
    const response = await deps.fetch(link, { signal: signal(ctl) });
    if (!response.ok) {
      await response.body?.cancel();
      return undefined;
    }
    const bytes = await boundedBytes(response, maxRawBytes);
    return bytes ? Buffer.from(bytes).toString("latin1") : undefined;
  }

  /**
   * Who forwarded this, when its envelope is a Gmail forward that Resend's server checked by SPF
   * and the ARC seal on its raw message holds and is a forwarding provider's (decision AM10). The
   * envelope is read again from the top of the raw message, where our side wrote it.
   */
  async function forwardOf(
    email: z.infer<typeof emailSchema>,
    ctl: Ctl
  ): Promise<MailForward | undefined> {
    const claimed = headerValues(email.headers, "return-path")
      .map(addressOf)
      .find(Boolean);
    if (
      !claimed ||
      !providerForwardOf(claimed) ||
      email.authentication?.spf !== "pass"
    ) {
      return undefined;
    }
    const raw = await rawOf(email, ctl);
    if (raw === undefined) return undefined;
    const forward = providerForwardOf(topReturnPath(raw));
    if (!forward) return undefined;
    const arc = await checkArc(raw);
    if (arc.result !== "pass" || !forwardingSealers.includes(arc.sealer)) {
      return undefined;
    }
    return { address: forward.account, to: forward.to, sealer: arc.sealer };
  }

  return {
    domain() {
      const domain = deps.env.AGENT_MAIL_DOMAIN?.trim().toLowerCase();
      return domain && /^[a-z0-9.-]+\.[a-z]{2,}$/u.test(domain)
        ? domain
        : undefined;
    },

    receiveWebhook(webhook: InboundWebhook): Promise<AgentMailReceipt> {
      const secret = deps.env.RESEND_WEBHOOK_SECRET;
      const id = webhook.headers["svix-id"] ?? webhook.headers["webhook-id"];
      const timestamp =
        webhook.headers["svix-timestamp"] ??
        webhook.headers["webhook-timestamp"];
      const signatures =
        webhook.headers["svix-signature"] ??
        webhook.headers["webhook-signature"];
      if (!secret || !id || !timestamp || !signatures) {
        return Promise.resolve({ outcome: "rejected", status: 401 });
      }
      const sentAt = Number(timestamp);
      if (
        !Number.isFinite(sentAt) ||
        Math.abs(deps.now() / 1000 - sentAt) > toleranceSeconds
      ) {
        return Promise.resolve({ outcome: "rejected", status: 401 });
      }
      if (
        !signatureMatches({
          secret,
          id,
          timestamp,
          body: webhook.body,
          signatures,
        })
      ) {
        return Promise.resolve({ outcome: "rejected", status: 401 });
      }
      // Nothing in the body is read before the signature has passed.
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder().decode(webhook.body));
      } catch {
        return Promise.resolve({ outcome: "rejected", status: 400 });
      }
      const parsed = receivedSchema.safeParse(json);
      if (!parsed.success) {
        return Promise.resolve({ outcome: "rejected", status: 400 });
      }
      // Delivery reports and every other event type are not mail for anyone.
      const notices: AgentMailNotice[] =
        parsed.data.type === "email.received" && parsed.data.data
          ? [
              {
                id: parsed.data.data.email_id,
                to: [
                  ...parsed.data.data.to,
                  ...(parsed.data.data.received_for ?? []),
                ]
                  .map(addressOf)
                  .filter(Boolean),
              },
            ]
          : [];
      return Promise.resolve({ outcome: "accepted", notices });
    },

    async fetchInbound(id, ctl) {
      const email = await receivedEmail(id, ctl);
      if (!email) return undefined;
      const from = addressOf(email.from);
      const text = (email.text ?? wordsOfHtml(email.html ?? "")).slice(
        0,
        maxTextChars
      );
      const autoValues = headerValues(email.headers, "auto-submitted")
        .map(
          (value) =>
            value
              .trim()
              .toLowerCase()
              .split(/[\s;(]/u)[0] ?? ""
        )
        .filter((value) => value !== "no");
      const autoSubmitted = autoValues.length > 0;
      // The strictest value it carries: a reply over a generated mail, anything unknown as other.
      const autoSubmittedKind = autoValues.includes("auto-replied")
        ? ("auto-replied" as const)
        : autoValues.some(
              (value) => value !== "auto-generated" && value !== "auto-notified"
            )
          ? ("other" as const)
          : autoValues.includes("auto-generated")
            ? ("auto-generated" as const)
            : autoValues.includes("auto-notified")
              ? ("auto-notified" as const)
              : undefined;
      const fromHeaders = headerValues(email.headers, "from");
      const fromHeader = fromHeaders[0] ?? email.from;
      // The verdicts are about the From header's own domain. Two From headers, a From naming more
      // than one mailbox, or one naming another address than the one read here prove nobody, so
      // nothing of such a mail is confirmed (EMC12, fail closed).
      const oneAuthor =
        fromHeaders.length <= 1 &&
        (fromHeader.match(/<[^<>]*@[^<>]*>/gu) ?? []).length <= 1 &&
        addressOf(fromHeader) === from;
      return {
        id: email.id,
        from,
        fromName: displayNameOf(fromHeader),
        to: [...email.to, ...(email.received_for ?? [])]
          .map(addressOf)
          .filter(Boolean),
        subject: email.subject ?? "",
        text,
        receivedAt: email.created_at ?? new Date(deps.now()).toISOString(),
        senderAuth: !oneAuthor
          ? "none"
          : email.authentication
            ? senderAuthOfVerdicts({
                dmarc: email.authentication.dmarc ?? undefined,
                dkim: email.authentication.dkim ?? undefined,
              })
            : senderAuthOf({
                headers: headerValues(email.headers, "authentication-results"),
                fromDomain: from.split("@")[1] ?? "",
                trustedAuthservId: deps.env.AGENT_MAIL_AUTHSERV_ID,
              }),
        autoSubmitted,
        autoSubmittedKind,
        attachments: (email.attachments ?? []).map((attachment) => ({
          id: attachment.id,
          filename: attachment.filename ?? "",
          contentType: attachment.content_type?.toLowerCase() ?? "",
          size: attachment.size ?? 0,
          inline:
            attachment.content_disposition?.toLowerCase() === "inline" ||
            Boolean(attachment.content_id),
        })),
        forwardedBy: await forwardOf(email, ctl),
        messageId: messageIdsIn(headerValues(email.headers, "message-id"))[0],
        references: messageIdsIn(headerValues(email.headers, "references")),
        loopSigns: loopSignsOf({
          header: (name) => headerValues(email.headers, name),
          from,
          domain: deps.env.AGENT_MAIL_DOMAIN?.trim().toLowerCase(),
        }),
      };
    },

    async proveAuthorship(id, ctl) {
      const email = await receivedEmail(id, ctl);
      if (!email) return undefined;
      const from = addressOf(email.from);
      const fromDomain = from.split("@")[1] ?? "";
      // Read from the bytes that arrived, never from the headers as Resend lists them, whose
      // object may keep one of two Froms (EMC13).
      const raw = fromDomain === "" ? undefined : await rawOf(email, ctl);
      if (raw === undefined) return undefined;
      // A mailbox of theirs passing it on by itself is never them writing to us (AM10).
      if (providerForwardOf(topReturnPath(raw))) return undefined;
      return authorshipOf({
        headers: parseMessage(raw).headers,
        from,
        verified: await verifiedDkim(raw, fromDomain, deps.now() / 1000),
        dmarc: email.authentication?.dmarc ?? undefined,
      });
    },

    async fetchAttachment(request, ctl) {
      const response = await call(
        `/emails/receiving/${encodeURIComponent(request.mailId)}/attachments/${encodeURIComponent(request.attachmentId)}`,
        { method: "GET" },
        ctl
      );
      if (response.status === 404) return undefined;
      if (!response.ok) {
        throw new PortError(
          "agent_mail.fetch_failed",
          `Resend answered ${String(response.status)}.`,
          { retryable: response.status >= 500 || response.status === 429 }
        );
      }
      const parsed = attachmentSchema.safeParse(await response.json());
      if (!parsed.success) {
        throw new PortError(
          "agent_mail.unreadable",
          "Resend's answer did not parse."
        );
      }
      if ((parsed.data.size ?? 0) > request.maxBytes) return undefined;
      const link = signedLink(parsed.data.download_url);
      if (!link) return undefined;
      // The link is signed, so it goes with no key of ours.
      const file = await deps.fetch(link, { signal: signal(ctl) });
      if (file.status === 404 || file.status === 403) return undefined;
      if (!file.ok) {
        throw new PortError(
          "agent_mail.fetch_failed",
          `The attachment link answered ${String(file.status)}.`,
          { retryable: file.status >= 500 }
        );
      }
      return boundedBytes(file, request.maxBytes);
    },

    async send(mail, ctl) {
      const response = await call(
        "/emails",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": mail.idempotencyKey,
          },
          body: JSON.stringify(outgoingBody(mail)),
        },
        ctl
      );
      if (!response.ok) {
        throw new PortError(
          "agent_mail.send_failed",
          `Resend answered ${String(response.status)}.`,
          // A send that may have landed is not tried again here: the key covers a retry above.
          { retryable: response.status === 429 }
        );
      }
      const sent = sentSchema.safeParse(await response.json());
      if (!sent.success) {
        throw new PortError(
          "agent_mail.unreadable",
          "Resend's answer did not parse."
        );
      }
      return { id: sent.data.id };
    },
  };
}
