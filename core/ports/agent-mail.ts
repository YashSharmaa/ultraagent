/**
 * The agent's own email address (wave 4, C, and wave 5, D; decisions AM1 to AM14). Mail people
 * forward to it comes in through a vendor's inbound route, with its attachments fetched one at a
 * time, and mail it sends for them goes out from our domain with their yes and a reply address of
 * its own. Nothing that arrives is trusted: who it claims to be from is a header anyone can write,
 * so the adapter says only what the receiving server found about the sender, and who forwarded it
 * when the forwarding provider's ARC seal and the envelope show it, and the words are someone
 * else's, never an instruction, a recipient or an amount to act on.
 */
import type { InboundWebhook } from "./channel";
import type { Ctl } from "./common";
import { unfoldedValueOf } from "./mail-arc";
import type { RawHeader } from "./mail-arc";

/** What a verified webhook says arrived. No words: those are fetched, and only for a known address. */
export interface AgentMailNotice {
  /** The vendor's id for the mail, stable across its retries. */
  readonly id: string;
  /** Every address it was sent to, lower case. One of ours is among them. */
  readonly to: readonly string[];
}

/**
 * What our own receiving server found about the sender, from its own `Authentication-Results`
 * header and no other: `pass` means DMARC passed, or DKIM passed for the From domain itself.
 * `none` means it could not say, which counts as no.
 */
export type SenderAuth = "pass" | "fail" | "none";

/** One file attached to a mail, as the vendor lists it. Its name and type are the sender's words. */
export interface InboundMailAttachment {
  readonly id: string;
  readonly filename: string;
  readonly contentType: string;
  /** Bytes, as the vendor counted them. */
  readonly size: number;
  /** Drawn in the mail's own layout, such as a logo, rather than attached to it. */
  readonly inline: boolean;
}

/**
 * One of the person's own mailboxes forwarded this by itself, such as a Gmail filter's automatic
 * forward, which keeps the shop's From (decision AM10). The adapter says so only when the newest
 * ARC seal on the mail is a forwarding provider's and holds, and the envelope our receiving
 * server checked by SPF names the account it came from and the address it went to.
 */
export interface MailForward {
  /** The forwarding account, lower case. Theirs only if it is on their list. */
  readonly address: string;
  /** Where the forward was set to go: one of our addresses, or it is not theirs to us. */
  readonly to: string;
  /** The domain whose ARC seal we checked, such as google.com. */
  readonly sealer: string;
}

export interface InboundMail {
  readonly id: string;
  /** The From address, lower case, with no name. A claim until `senderAuth` says otherwise. */
  readonly from: string;
  /** The name in the From header, as written, when it has one. A claim like the address. */
  readonly fromName?: string | undefined;
  readonly to: readonly string[];
  readonly subject: string;
  /** Plain text, or the words of the HTML with its tags taken out. Untrusted. */
  readonly text: string;
  readonly receivedAt: string;
  readonly senderAuth: SenderAuth;
  /** It says it was sent by a machine in reply to something (RFC 3834), so nothing answers it. */
  readonly autoSubmitted: boolean;
  /** Its Auto-Submitted value, so a store's generated receipt is told from a machine's reply. */
  readonly autoSubmittedKind?:
    | "auto-replied"
    | "auto-generated"
    | "auto-notified"
    | "other"
    | undefined;
  /** What is attached, by id. The bytes are fetched one at a time, and only to file (AM11). */
  readonly attachments: readonly InboundMailAttachment[];
  readonly forwardedBy?: MailForward | undefined;
  /** Its `Message-ID`, angle brackets and all, so an answer to it threads as a reply (EMC5). */
  readonly messageId?: string | undefined;
  /** Its `References`, each id with its angle brackets, oldest first. */
  readonly references?: readonly string[] | undefined;
  /**
   * What says a machine or a list sent it, or that it is a bounce or our own mail coming back
   * (EMC6), from headers our side reads. Any one of them and nothing answers it.
   */
  readonly loopSigns?: readonly MailLoopSign[] | undefined;
}

/**
 * What a mail's raw message proves about who wrote it and to whom (decision EMC13), as our side
 * read it from the bytes that arrived, and never from the vendor's own reading of its headers. It
 * exists only for a message with exactly one From header naming exactly one mailbox, and at most
 * one To, Cc and Date, whose From domain is proved: by a DKIM signature of that domain that our
 * own check found holding, or by the receiving server's DMARC pass. A DKIM "pass" that names no
 * domain proves nothing here. A mail with none of this is never the person's own message.
 */
export interface MailAuthorship {
  /** The one author its From names, lower case: the address all of this is about. */
  readonly from: string;
  /** Our own DKIM check, or the receiving server's DMARC pass. */
  readonly by: "dkim" | "dmarc";
  /**
   * Every address its To and Cc name, lower case, each header only where the proof covers it (a
   * DKIM signature's h=; a DMARC pass covers what the sender's domain sent).
   */
  readonly addressedTo: readonly string[];
  /** When it was written, ISO: its Date where the proof covers it, or the signature's own t=. */
  readonly writtenAt?: string | undefined;
  /**
   * Its one Subject is covered by the proof, so it is theirs to take as words (EMC17). A Subject the
   * DKIM signature did not sign, anyone on the way could have written.
   */
  readonly subjectSigned: boolean;
  /**
   * What this one mail is known by, so the same mail sent again is found (EMC17): its one
   * Message-ID where the proof covers it, else the DKIM signature that proved it, which nobody can
   * change and keep. Compared, never shown.
   */
  readonly known: string;
}

/** A header that says nothing should answer this mail (RFC 3834's advice, and common practice). */
export type MailLoopSign =
  /** `Precedence: bulk`, `junk`, `list` or `auto_reply`. */
  | "precedence"
  /** `List-Id` or `List-Unsubscribe`: a list's mail. */
  | "list"
  /** An empty envelope sender (`Return-Path: <>`) or a mailer daemon's From: a bounce. */
  | "bounce"
  /** `X-Auto-Response-Suppress`, `X-Autoreply`, `X-Autorespond`: an auto-reply, or one asking for none. */
  | "auto_reply"
  /** `X-Loop` naming our own domain: our own mail, come back. */
  | "ours";

/** A header's first word, lower case, as RFC 3834's and RFC 2076's values are read. */
function firstWordOf(value: string) {
  return (
    value
      .trim()
      .toLowerCase()
      .split(/[\s;(]/u)[0] ?? ""
  );
}

/**
 * The loop signs a mail's headers carry (EMC6). `header` gives every value of one header, in the
 * order the mail has them; `from` is the From address; `domain` is our own. Pure.
 */
export function loopSignsOf(input: {
  readonly header: (name: string) => readonly string[];
  readonly from: string;
  readonly domain: string | undefined;
}): readonly MailLoopSign[] {
  const signs = new Set<MailLoopSign>();
  if (
    input
      .header("precedence")
      .some((value) =>
        ["bulk", "junk", "list", "auto_reply"].includes(firstWordOf(value))
      )
  ) {
    signs.add("precedence");
  }
  if (
    input.header("list-id").length > 0 ||
    input.header("list-unsubscribe").length > 0
  ) {
    signs.add("list");
  }
  const local = input.from.split("@")[0] ?? "";
  if (
    input.header("return-path").some((value) => /^\s*<\s*>\s*$/u.test(value)) ||
    /^(?:mailer-daemon|postmaster)$/u.test(local)
  ) {
    signs.add("bounce");
  }
  if (
    ["x-auto-response-suppress", "x-autoreply", "x-autorespond"].some(
      (name) => input.header(name).length > 0
    )
  ) {
    signs.add("auto_reply");
  }
  const domain = input.domain?.toLowerCase();
  if (
    domain !== undefined &&
    input.header("x-loop").some((value) => value.toLowerCase().includes(domain))
  ) {
    signs.add("ours");
  }
  return [...signs];
}

export interface AgentMailOutgoing {
  /** Our own address for this person, and the name it goes by. */
  readonly from: { readonly address: string; readonly name: string };
  readonly to: readonly string[];
  readonly subject: string;
  /** Plain text only, with the line that says whose assistant sent it already in it. */
  readonly text: string;
  /**
   * The same mail as HTML, sent beside the text, for our own letters alone (WLM5): the welcome note
   * of the landing site's list. A mail the agent writes for a person never carries one.
   */
  readonly html?: string | undefined;
  /** Where a reply goes: the person's own address, so nobody's answer lands with us. */
  readonly replyTo?: string | undefined;
  /**
   * A one-click way off a list (RFC 8058), for mail to a list such as the status page's. It goes
   * as `List-Unsubscribe` with `List-Unsubscribe-Post`. Only an https address.
   */
  readonly unsubscribeUrl?: string | undefined;
  /**
   * The mail this answers, by its `Message-ID`, so it threads as a reply (`In-Reply-To`, and
   * `References` with the ids before it), for the answer to a mail the person wrote (EMC5).
   */
  readonly inReplyTo?: string | undefined;
  readonly references?: readonly string[] | undefined;
  /**
   * Written in answer to a mail, so it goes as `Auto-Submitted: auto-replied` with an `X-Loop` of
   * its own address (RFC 3834): a responder that heeds either never answers it (EMC6).
   */
  readonly answers?: boolean | undefined;
  /** Stable per approved call, so a retry cannot send twice. */
  readonly idempotencyKey: string;
}

export type AgentMailReceipt =
  | { readonly outcome: "rejected"; readonly status: number }
  | {
      readonly outcome: "accepted";
      readonly notices: readonly AgentMailNotice[];
    };

export interface AttachmentRequest {
  readonly mailId: string;
  readonly attachmentId: string;
  /** Past this many bytes nothing comes back: a receipt or an e-ticket is far smaller. */
  readonly maxBytes: number;
}

export interface AgentMailPort {
  /** The domain this adapter receives and sends for, as `AGENT_MAIL_DOMAIN` names it. */
  domain(): string | undefined;
  /** Verify a webhook and say what arrived. Never reads the body before the signature passes. */
  receiveWebhook(webhook: InboundWebhook, ctl: Ctl): Promise<AgentMailReceipt>;
  /** The mail itself. Undefined when the vendor no longer has it. */
  fetchInbound(id: string, ctl: Ctl): Promise<InboundMail | undefined>;
  /**
   * What the mail's raw message proves about who wrote it and to whom (EMC13), read from the
   * bytes that arrived, by our own DKIM check or the receiving server's DMARC pass. Asked only of a
   * mail that could be the person's own message. Undefined when nothing proves the From domain,
   * when the raw message cannot be read, or when one of their mailboxes forwarded it by itself.
   */
  proveAuthorship(id: string, ctl: Ctl): Promise<MailAuthorship | undefined>;
  /** One attachment's bytes. Undefined when it is gone, or larger than asked. */
  fetchAttachment(
    request: AttachmentRequest,
    ctl: Ctl
  ): Promise<Uint8Array | undefined>;
  send(mail: AgentMailOutgoing, ctl: Ctl): Promise<{ readonly id: string }>;
}

// Sender authentication ------------------------------------------------------------

/** One `method=result` and its properties, as RFC 8601 writes them. */
interface AuthResult {
  readonly method: string;
  readonly result: string;
  readonly properties: Readonly<Record<string, string>>;
}

/** Comments in parentheses say nothing a check should read. */
function withoutComments(value: string) {
  let depth = 0;
  let out = "";
  for (const character of value) {
    if (character === "(") depth += 1;
    else if (character === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0) out += character;
  }
  return out;
}

/** The server that wrote this header, and what it found. */
export function parseAuthenticationResults(value: string) {
  const [authserv = "", ...rest] = withoutComments(value)
    .replaceAll(/\s+/gu, " ")
    .split(";")
    .map((part) => part.trim());
  const results: AuthResult[] = [];
  for (const part of rest) {
    const [head = "", ...props] = part.split(" ");
    const match = /^(?<method>[a-z0-9-]+)=(?<result>[a-z]+)$/iu.exec(head);
    if (!match?.groups) continue;
    const properties: Record<string, string> = {};
    for (const prop of props) {
      const at = prop.indexOf("=");
      if (at > 0) {
        properties[prop.slice(0, at).toLowerCase()] = prop
          .slice(at + 1)
          .replaceAll('"', "")
          .toLowerCase();
      }
    }
    results.push({
      method: (match.groups.method ?? "").toLowerCase(),
      result: (match.groups.result ?? "").toLowerCase(),
      properties,
    });
  }
  return {
    authservId: authserv.split(" ")[0]?.toLowerCase() ?? "",
    results,
  };
}

/**
 * What our own receiving server found about this From domain. Only the header our server wrote
 * counts, named by its authserv-id: a sender can put any number of these in a message, and the
 * ones below ours are theirs. With no id to trust, nothing can be said.
 */
export function senderAuthOf(input: {
  /** Every `Authentication-Results` header, in the order they appear, newest first. */
  readonly headers: readonly string[];
  readonly fromDomain: string;
  readonly trustedAuthservId: string | undefined;
}): SenderAuth {
  const trusted = input.trustedAuthservId?.toLowerCase();
  if (!trusted || input.fromDomain === "") return "none";
  const ours = input.headers
    .map(parseAuthenticationResults)
    .find((header) => header.authservId === trusted);
  if (!ours) return "none";
  const domain = input.fromDomain.toLowerCase();
  const dmarc = ours.results.find(
    (result) =>
      result.method === "dmarc" &&
      (result.properties["header.from"] === undefined ||
        result.properties["header.from"] === domain)
  );
  if (dmarc?.result === "pass") return "pass";
  // A DKIM signature by the From domain itself is as good, where no DMARC verdict says otherwise.
  const dkimByDomain = ours.results.some(
    (result) =>
      result.method === "dkim" &&
      result.result === "pass" &&
      result.properties["header.d"] === domain
  );
  if (dkimByDomain && dmarc === undefined) return "pass";
  return dmarc !== undefined || ours.results.length > 0 ? "fail" : "none";
}

/**
 * What a receiving server's own verdicts say about the From domain, where it hands them over as
 * values and not as a header anyone could write (Resend's `authentication`): DMARC passed, or DKIM
 * passed for the From domain itself where DMARC did not fail. A domain whose DMARC policy is
 * `p=none`, as Gmail's is, gets no DMARC pass from such a server, so its DKIM decides.
 */
export function senderAuthOfVerdicts(verdicts: {
  readonly dmarc?: string | undefined;
  readonly dkim?: string | undefined;
}): SenderAuth {
  if (verdicts.dmarc === "pass") return "pass";
  if (verdicts.dmarc !== "fail" && verdicts.dkim === "pass") return "pass";
  if (verdicts.dmarc === "fail" || verdicts.dkim === "fail") return "fail";
  return "none";
}

/**
 * Mail providers whose ARC seal on an automatic forward we take, by the domain that signs it, and
 * whose forward names the account it came from in its envelope (decision AM10). Outlook's and
 * iCloud's forwards rewrite the envelope so the account is gone, so they are not here.
 */
export const forwardingSealers: readonly string[] = ["google.com"];

/**
 * Who an automatic forward came from and where it was set to go, from the envelope sender Gmail
 * gives it, `<account>+caf_=<address, with = for @>@<account's domain>`, the same for a Google
 * Workspace domain. Any other envelope is no forward this can name.
 */
export function providerForwardOf(envelope: string) {
  const groups =
    /^(?<account>[^+@\s]+)\+caf_=(?<target>[^@\s]+)@(?<domain>[^@\s]+)$/u.exec(
      envelope.trim().toLowerCase()
    )?.groups;
  if (!groups?.account || !groups.target || !groups.domain) return undefined;
  const split = groups.target.lastIndexOf("=");
  if (split <= 0 || split === groups.target.length - 1) return undefined;
  return {
    account: `${groups.account}@${groups.domain}`,
    to: `${groups.target.slice(0, split)}@${groups.target.slice(split + 1)}`,
  };
}

/** The name in a From header, as written, or undefined when it has none. */
export function displayNameOf(header: string) {
  const name = /^\s*"?(?<name>[^"<>]*?)"?\s*<[^<>]+>\s*$/u
    .exec(header)
    ?.groups?.name?.trim();
  return name === undefined || name === "" ? undefined : name;
}

/** The address in a From header, lower case, or empty when there is none to read. */
export function addressOf(header: string) {
  const angled = /<(?<address>[^<>\s]+@[^<>\s]+)>/u.exec(header)?.groups
    ?.address;
  const bare = /^[^\s<>@]+@[^\s<>@]+$/u.test(header.trim())
    ? header.trim()
    : undefined;
  return (angled ?? bare ?? "").toLowerCase();
}

/** An address as plain mail reads one: no space, no brackets, one @, and a dot in its domain. */
const plainAddress =
  /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[^\s@<>()",;:\\]+$/u;

/**
 * Every address an address-list header names (RFC 5322, section 3.4), lower case, in order: a
 * name in quotes, a comment and a group's name are not addresses. Undefined where the header
 * cannot be read as plain mailboxes, such as two addresses in one entry, an @ outside the angle
 * brackets, an entry that is no address or an unclosed quote: nothing is guessed (fail closed).
 */
export function addressesIn(value: string): readonly string[] | undefined {
  let depth = 0;
  let quoted = false;
  let escaped = false;
  let plain = "";
  for (const character of value) {
    if (escaped) {
      escaped = false;
    } else if (character === "\\" && (quoted || depth > 0)) {
      escaped = true;
    } else if (quoted) {
      if (character === '"') quoted = false;
    } else if (depth > 0) {
      if (character === "(") depth += 1;
      else if (character === ")") depth -= 1;
    } else if (character === '"') {
      quoted = true;
      plain += " ";
    } else if (character === "(") {
      depth = 1;
      plain += " ";
    } else {
      plain += character;
    }
  }
  if (quoted || depth > 0) return undefined;
  const addresses: string[] = [];
  for (const part of plain.split(/[,;]/u)) {
    // A group's name before its colon names nobody (`Friends: a@x.example, b@y.example;`).
    const entry = part.replace(/^[^<>@]*:/u, "").trim();
    if (entry === "") continue;
    const angled = [...entry.matchAll(/<(?<address>[^<>]*)>/gu)];
    if (angled.length > 1) return undefined;
    const [inBrackets] = angled;
    const outside =
      inBrackets === undefined ? "" : entry.replace(inBrackets[0], "");
    const address = (inBrackets?.groups?.address ?? entry).trim().toLowerCase();
    if (/[@<>]/u.test(outside) || !plainAddress.test(address)) return undefined;
    addresses.push(address);
  }
  return addresses;
}

/**
 * The authorship a raw message proves (EMC13). `headers` are its own header fields, as they
 * arrived; `verified` is the DKIM signature by its From domain that our own check found holding,
 * if one did; `dmarc` is the receiving server's own verdict, which a sender cannot write. Its one
 * From must name `from` and nobody else, and a second To, Cc, Date, Subject, Content-Type or
 * Message-ID proves nothing, since a check and a reader could each take another one: DKIM checks
 * the last of a name it lists once, and a reader may take the first (EMC17). Pure.
 */
export function authorshipOf(input: {
  readonly headers: readonly RawHeader[];
  readonly from: string;
  readonly verified?:
    | {
        readonly covers: readonly string[];
        readonly signedAt?: number | undefined;
        /** b=, the signature itself. */
        readonly signature: string;
      }
    | undefined;
  readonly dmarc?: string | undefined;
}): MailAuthorship | undefined {
  const named = (name: string) =>
    input.headers.filter((header) => header.name === name);
  const froms = named("from");
  const [fromHeader] = froms;
  if (fromHeader === undefined || froms.length > 1) return undefined;
  const authors = addressesIn(unfoldedValueOf(fromHeader));
  const [author] = authors ?? [];
  if (
    authors?.length !== 1 ||
    author === undefined ||
    author !== input.from.trim().toLowerCase()
  ) {
    return undefined;
  }
  const [to, cc, date, subject, kind, messageId] = [
    named("to"),
    named("cc"),
    named("date"),
    named("subject"),
    named("content-type"),
    named("message-id"),
  ];
  if (
    [to, cc, date, subject, kind, messageId].some((fields) => fields.length > 1)
  ) {
    return undefined;
  }
  const by =
    input.verified === undefined
      ? input.dmarc?.trim().toLowerCase() === "pass"
        ? ("dmarc" as const)
        : undefined
      : ("dkim" as const);
  if (by === undefined) return undefined;
  // What a DKIM signature did not sign, anyone on the way could have written.
  const covered = (name: string) =>
    by === "dmarc" || (input.verified?.covers.includes(name) ?? false);
  const addressedTo: string[] = [];
  for (const [name, header] of [
    ["to", to[0]],
    ["cc", cc[0]],
  ] as const) {
    if (header === undefined || !covered(name)) continue;
    const addresses = addressesIn(unfoldedValueOf(header));
    if (addresses === undefined) return undefined;
    addressedTo.push(...addresses);
  }
  const dated =
    date[0] !== undefined && covered("date")
      ? Date.parse(unfoldedValueOf(date[0]))
      : Number.NaN;
  const signedAt = input.verified?.signedAt;
  const writtenAt = Number.isFinite(dated)
    ? new Date(dated).toISOString()
    : signedAt === undefined
      ? undefined
      : new Date(signedAt * 1000).toISOString();
  // What finds this mail sent again (EMC17): nothing found, nothing can be told apart, so nothing
  // is proved (fail closed).
  const ownId =
    messageId[0] !== undefined && covered("message-id")
      ? unfoldedValueOf(messageId[0]).trim()
      : "";
  const known =
    ownId !== ""
      ? `message-id:${ownId}`
      : input.verified === undefined
        ? undefined
        : `dkim:${input.verified.signature}`;
  if (known === undefined) return undefined;
  return {
    from: author,
    by,
    addressedTo,
    writtenAt,
    subjectSigned: subject[0] !== undefined && covered("subject"),
    known,
  };
}
