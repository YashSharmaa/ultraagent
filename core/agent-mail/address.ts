/**
 * The agent's own address for one person, and who may write to it (decisions AM4, AM5, AM10, AM12
 * and AMH1 to AMH6). The part before the @ is their handle and `.ua` (`handle.ts`), so the address
 * is professional, and guessable: it keeps nobody out by itself. The sender list does: only
 * addresses the person said in their own words are theirs, and only mail our own receiving server
 * confirms came from one of them, or that one of their mailboxes forwarded by itself, is read at
 * all. A mail sent for them carries a reply address with a tag of its own, so an answer from
 * someone it went to comes back to them too. An address made before (AM1's `<name>.<10 random
 * characters>`) is still read as theirs. Pure.
 */
import { handleOfLocalPart } from "./handle";

/** Letters a person can read back without mixing up: no 0, 1, l or o. */
const tailAlphabet = "abcdefghijkmnpqrstuvwxyz23456789";

/** An address as compared: trimmed and lower case. Gmail's dots are its own business. */
export function normalizeAddress(address: string) {
  return address.trim().toLowerCase();
}

const addressPattern =
  /^[a-z0-9._%+-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/u;

export function isAddress(address: string) {
  return addressPattern.test(normalizeAddress(address));
}

/** An address of ours: a person's local part, and the tag a reply address carries after a +. */
function partsOn(address: string, domain: string) {
  const normalized = normalizeAddress(address);
  const suffix = `@${domain.toLowerCase()}`;
  if (!normalized.endsWith(suffix)) return undefined;
  const match = /^(?<local>[a-z0-9.]{1,40})(?:\+(?<tag>[a-z2-9]{8}))?$/u.exec(
    normalized.slice(0, -suffix.length)
  );
  const local = match?.groups?.local;
  if (local === undefined) return undefined;
  // A handle's address (AMH1), or one made before with a random tail (AM1, kept: AMH6).
  const ours =
    handleOfLocalPart(local) !== undefined ||
    /^[a-z0-9]{1,12}\.[a-z2-9]{10}$/u.test(local);
  return ours ? { local, tag: match?.groups?.tag } : undefined;
}

/**
 * Which local part of ours an address is, on our own domain, or undefined. A reply address
 * (`<local>+<tag>@`) is the same person's.
 */
export function localPartOn(address: string, domain: string) {
  return partsOn(address, domain)?.local;
}

/** The tag of a reply address of ours, which names the one mail it answers (decision AM12). */
export function replyTagOn(address: string, domain: string) {
  return partsOn(address, domain)?.tag;
}

const replyTagLength = 8;

/** A tag for one sent mail's reply address, from random bytes the caller supplies. */
export function newReplyTag(random: Uint8Array) {
  if (random.length < replyTagLength) {
    throw new Error("Not enough random bytes for a reply tag.");
  }
  return Array.from(
    random.slice(0, replyTagLength),
    (byte) => tailAlphabet[byte % tailAlphabet.length] ?? "a"
  ).join("");
}

/**
 * Whether these words say this exact address (AMH19): the whole of it, in any case, with nothing
 * an address could go on with joined to either side. So `ayash.ua@x.com`, `yash.ua@x.com.au` and
 * a reply address (`yash.ua+tag@`) do not say `yash.ua@x.com`, and any punctuation or a dash after
 * it that cannot go on with a domain (a full stop, a bracket, `_`, `+`, `%`, a dash before a space)
 * still does (AMH26). Only a letter, a digit, an @, or a dot or dash with a letter or digit after
 * it go on with one (`example.com-mail.net`). The proof that someone was told their address.
 */
export function saysAddress(words: string, address: string) {
  const text = words.toLowerCase();
  const target = normalizeAddress(address);
  if (!isAddress(target)) return false;
  for (
    let at = text.indexOf(target);
    at !== -1;
    at = text.indexOf(target, at + 1)
  ) {
    const before = text.slice(Math.max(0, at - 1), at);
    const after = text.slice(at + target.length, at + target.length + 2);
    const joinedBefore = /[a-z0-9._%+-]$/u.test(before);
    // A letter, a digit or an @ right after it, or a dot or dash that goes on into more of a
    // domain, makes it a longer address, not this one. `_`, `%` and `+` belong to the part before
    // the @ alone, so after a domain they are punctuation (AMH26).
    const joinedAfter =
      /^[a-z0-9@]/u.test(after) || /^[.-][a-z0-9]/u.test(after);
    if (!joinedBefore && !joinedAfter) return true;
  }
  return false;
}

/** Where replies to one mail go: the person's own address here, with that mail's tag. */
export function replyAddress(local: string, tag: string, domain: string) {
  return `${local}+${tag}@${domain.toLowerCase()}`;
}

/**
 * An address as one mailbox, for the sender list: Gmail ignores dots and anything after a +, and
 * googlemail.com is gmail.com, so each spelling of one Gmail account is the same key. Any other
 * provider's address is only trimmed and lower-cased, since what it ignores is its own business.
 */
export function mailboxOf(address: string) {
  const normalized = normalizeAddress(address);
  const at = normalized.lastIndexOf("@");
  if (at <= 0) return normalized;
  const domain = normalized.slice(at + 1);
  if (domain !== "gmail.com" && domain !== "googlemail.com") return normalized;
  const local = normalized.slice(0, at).split("+")[0]?.replaceAll(".", "");
  return `${local ?? ""}@gmail.com`;
}

/** As shown back to them: enough to recognise, not enough to copy. */
export function maskAddress(address: string) {
  const [local = "", domain = ""] = normalizeAddress(address).split("@");
  const shown = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${shown}***@${domain}`;
}

export type InboundVerdict =
  /** Theirs: from an address on their list, or forwarded by a mailbox of theirs by itself. */
  | { readonly action: "file"; readonly via: "listed" | "forward" }
  /** A reply to a mail we sent for them, from someone it went to (decision AM12). */
  | { readonly action: "reply" }
  /**
   * A machine's acknowledgement of a mail we sent for them (ae-r1, AE7): it came to that mail's own
   * reply address, so it answers our mail whoever's machine sent it. Filed as a fact (kind, window
   * and reference only), never relayed and never read for action (finding 92 holds).
   */
  | { readonly action: "acknowledgement" }
  | {
      readonly action: "turn_away";
      readonly reason:
        | "not_listed"
        | "unconfirmed_sender"
        | "automatic"
        | "feature_off"
        /** From our own domain: mail of ours come back, never read (EMC6). */
        | "own_mail";
    };

/**
 * What to do with one mail to someone's address. Deny by default: it is read only when it is
 * from an address on their list and our own server confirms that; or when one of their own
 * mailboxes forwarded it by itself, which the forwarding provider's ARC seal and the envelope it
 * came in show (decision AM10); or when it answers a mail we sent for them, from an address that
 * mail went to, confirmed the same way (AM12). A machine's mail in reply to something is never
 * read, whichever way it came.
 */
/** RFC 3834's values of Auto-Submitted other than "no". */
export type AutoSubmittedKind =
  | "auto-replied"
  | "auto-generated"
  | "auto-notified"
  | "other";

export function decideInbound(input: {
  readonly listed: boolean;
  readonly senderAuth: "pass" | "fail" | "none";
  readonly autoSubmitted: boolean;
  /** The header's own value, where the adapter read one (RFC 3834). */
  readonly autoSubmittedKind?: AutoSubmittedKind | undefined;
  readonly featureOn: boolean;
  /** A mailbox on their list forwarded it, as the forwarding provider's seal shows. */
  readonly forwardedByThem?: boolean | undefined;
  /** It came to the reply address of a mail we sent for them, from someone that mail went to. */
  readonly replyFromRecipient?: boolean | undefined;
  /**
   * It came to the reply address of a mail we sent for them, from anyone: a ticket system's
   * `noreply@` answers there too (ae-r1, critic high 1). Proof it answers our mail, never that a
   * person wrote it.
   */
  readonly answersOurMail?: boolean | undefined;
  /** Its From is on our own domain: one of our addresses, so our own mail come back (EMC6). */
  readonly fromOurDomain?: boolean | undefined;
}): InboundVerdict {
  if (!input.featureOn) return { action: "turn_away", reason: "feature_off" };
  // Our own mail, back by a forward or a bounce, whoever listed what: never read, never answered.
  if (input.fromOurDomain === true) {
    return { action: "turn_away", reason: "own_mail" };
  }
  const confirmed = input.senderAuth === "pass";
  // A machine's acknowledgement of our mail, from a confirmed sender our mail never went to (a
  // ticket system's `noreply@`), is a fact to file: before the list's check, which such an address
  // is never on (critic high 1). The machine of someone it went to (their away notice) keeps the
  // rule below: never read.
  if (
    input.autoSubmitted &&
    input.answersOurMail === true &&
    input.replyFromRecipient !== true &&
    confirmed &&
    (input.autoSubmittedKind === "auto-replied" ||
      input.autoSubmittedKind === "auto-generated")
  ) {
    return { action: "acknowledgement" };
  }
  const own = input.listed && confirmed;
  const reply = input.replyFromRecipient === true && confirmed;
  const forwarded = input.forwardedByThem === true;
  if (!own && !reply && !forwarded) {
    return {
      action: "turn_away",
      reason: input.listed ? "unconfirmed_sender" : "not_listed",
    };
  }
  // A machine's mail in reply to something is never read (the rule above). A receipt a store's
  // machine generated is mail to file, on their list or forwarded by their own mailbox; only a
  // value we could not read is held to the stricter rule (finding 92).
  if (input.autoSubmitted) {
    const kind = input.autoSubmittedKind;
    const machineReply =
      kind === undefined || kind === "auto-replied" || kind === "other";
    if (reply || machineReply) {
      return { action: "turn_away", reason: "automatic" };
    }
  }
  if (own) return { action: "file", via: "listed" };
  if (reply) return { action: "reply" };
  return { action: "file", via: "forward" };
}
