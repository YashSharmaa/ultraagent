/**
 * A sender's own way off its list, read from a message's headers by code (RFC 2369, RFC 8058;
 * decision FJ3). Every word of a header was written by the sender, so nothing here is ever shown
 * to a model as an instruction: code reads the address, checks it, and either makes the one-click
 * POST, sends the mail the header names, or says there is no way. Pure, and shared by the Gmail
 * and Outlook adapters through the port, as an adapter shares nothing with another.
 */
import type { PinnedEgress, ResolvedAddress } from "./common";
import type { MailUnsubscribeHeaders, OneClickOutcome } from "./mail";

/** What RFC 8058 says the POST carries, exactly, and nothing else. */
export const oneClickBody = "List-Unsubscribe=One-Click";
export const oneClickContentType = "application/x-www-form-urlencoded";

/** The longest header this reads: a real one is a few hundred characters. */
const mostHeaderChars = 4000;

/**
 * The words of every unsubscribe mail, ours and fixed (DZ2): a subject or body the header sets is
 * the sender's, and never goes from their account as theirs.
 */
export const unsubscribeMailWords = "unsubscribe";

export type UnsubscribeWay =
  | { readonly kind: "one_click"; readonly url: string }
  | { readonly kind: "mailto"; readonly to: string }
  | { readonly kind: "none" };

/** The `<...>` entries of a List-Unsubscribe header, in the order the sender gave them. */
function entriesOf(header: string) {
  return [...header.slice(0, mostHeaderChars).matchAll(/<([^<>]*)>/gu)].map(
    (match) => (match[1] ?? "").trim()
  );
}

const plainAddress =
  /^[^\s@<>()",;:\\[\]]+@[a-z\d](?:[a-z\d-]*[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]*[a-z\d])?)+$/iu;

/** A mailto entry as one address. Its subject and body are not kept: ours are fixed (DZ2). */
function mailtoOf(entry: string) {
  if (!/^mailto:/iu.test(entry)) return undefined;
  const rest = entry.slice("mailto:".length);
  const [rawTo = "", rawQuery = ""] = rest.split("?", 2);
  let to: string;
  let query: URLSearchParams;
  try {
    to = decodeURIComponent(rawTo).trim();
    query = new URLSearchParams(rawQuery);
  } catch {
    return undefined;
  }
  // One address only: a list of them, or one hidden in the query, is not a list's own address.
  if (!plainAddress.test(to) || query.has("to") || query.has("cc")) {
    return undefined;
  }
  if (query.has("bcc")) return undefined;
  return { kind: "mailto" as const, to: to.toLowerCase() };
}

/** An https address with no login in it, or undefined. Whether its host is public is the adapter's. */
export function oneClickUrlOf(entry: string) {
  if (!URL.canParse(entry)) return undefined;
  const url = new URL(entry);
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    return undefined;
  }
  return url.href;
}

/**
 * How to leave this sender's list: the one-click POST where the sender says it takes one and gives
 * an https address (RFC 8058 needs both headers), else a mail to the one address it names, else
 * none. An http address is never posted to, and a web page to open is not a way code can take.
 */
export function unsubscribeWayOf(
  headers: Pick<
    MailUnsubscribeHeaders,
    "listUnsubscribe" | "listUnsubscribePost"
  >
): UnsubscribeWay {
  const entries = entriesOf(headers.listUnsubscribe ?? "");
  const oneClick =
    (headers.listUnsubscribePost ?? "").trim().toLowerCase() ===
    oneClickBody.toLowerCase();
  if (oneClick) {
    const url = entries.map(oneClickUrlOf).find((found) => found !== undefined);
    if (url !== undefined) return { kind: "one_click", url };
  }
  const mail = entries.map(mailtoOf).find((found) => found !== undefined);
  return mail ?? { kind: "none" };
}

/** The address in a From header, lower-cased: `Shop <news@shop.example>` is news@shop.example. */
export function senderAddressOf(from: string | undefined) {
  if (from === undefined) return undefined;
  const bracketed = /<([^<>\s]+@[^<>\s]+)>/u.exec(from)?.[1];
  const bare = /[^\s<>"]+@[^\s<>"]+/u.exec(from)?.[0];
  const address = (bracketed ?? bare)?.toLowerCase();
  return address !== undefined && plainAddress.test(address)
    ? address
    : undefined;
}

/** The name a From header shows, or its address: what a question names a sender by. */
export function senderNameOf(from: string | undefined) {
  if (from === undefined) return undefined;
  const name = from
    .replace(/<[^<>]*>/u, "")
    .replaceAll('"', "")
    .trim();
  return name === "" ? senderAddressOf(from) : name.slice(0, 80);
}

/** Ranges of the IPv4 space that are not somewhere on the public internet. */
const notGlobalV4: readonly (readonly [
  number,
  number,
  number,
  number,
  number,
])[] = [
  [0, 0, 0, 0, 8],
  [10, 0, 0, 0, 8],
  [100, 64, 0, 0, 10],
  [127, 0, 0, 0, 8],
  [169, 254, 0, 0, 16],
  [172, 16, 0, 0, 12],
  [192, 0, 0, 0, 24],
  [192, 0, 2, 0, 24],
  [192, 31, 196, 0, 24],
  [192, 52, 193, 0, 24],
  [192, 88, 99, 0, 24],
  [192, 168, 0, 0, 16],
  [192, 175, 48, 0, 24],
  [198, 18, 0, 0, 15],
  [198, 51, 100, 0, 24],
  [203, 0, 113, 0, 24],
  [224, 0, 0, 0, 4],
  [240, 0, 0, 0, 4],
];

function v4Parts(address: string) {
  const parts = address.split(".");
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/u.test(part))) {
    return undefined;
  }
  const numbers = parts.map(Number);
  return numbers.every((part) => part <= 255) ? numbers : undefined;
}

function v4Value([a = 0, b = 0, c = 0, d = 0]: readonly number[]) {
  return a * 2 ** 24 + b * 2 ** 16 + c * 2 ** 8 + d;
}

function v4IsGlobal(parts: readonly number[]) {
  // Azure's wire server: public by number, and a metadata service in practice.
  if (parts.join(".") === "168.63.129.16") return false;
  const value = v4Value(parts);
  return !notGlobalV4.some(([a, b, c, d, bits]) => {
    const start = v4Value([a, b, c, d]);
    return value >= start && value < start + 2 ** (32 - bits);
  });
}

function v6Groups(address: string) {
  let written = address.toLowerCase();
  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/u.exec(written);
  if (dotted) {
    const parts = v4Parts(dotted[2] ?? "");
    if (!parts) return undefined;
    const value = v4Value(parts);
    written = `${dotted[1] ?? ""}${Math.floor(value / 65_536).toString(16)}:${(value % 65_536).toString(16)}`;
  }
  if (!/^[\da-f:]+$/u.test(written) || written.split("::").length > 2) {
    return undefined;
  }
  const [head = "", tail] = written.split("::");
  const front = head === "" ? [] : head.split(":");
  const back = tail === undefined || tail === "" ? [] : tail.split(":");
  const missing = 8 - front.length - back.length;
  if (missing < 0 || (tail === undefined && missing !== 0)) return undefined;
  const groups = [
    ...front,
    ...Array.from({ length: missing }, () => "0"),
    ...back,
  ];
  if (!groups.every((group) => /^[\da-f]{1,4}$/u.test(group))) {
    return undefined;
  }
  return groups.map((group) => Number.parseInt(group, 16));
}

/**
 * Whether an address, as a resolver answers it, is somewhere on the public internet. Anything this
 * cannot read is not. Only 2000::/3 is the public IPv6 internet, and a mapped IPv4 address is
 * judged as that address.
 */
export function isPublicAddress(address: string) {
  const v4 = v4Parts(address);
  if (v4) return v4IsGlobal(v4);
  const groups = v6Groups(address.replace(/^\[|\]$/gu, ""));
  if (!groups) return false;
  const [first = 0, second = 0] = groups;
  if (
    groups.slice(0, 5).every((group) => group === 0) &&
    groups[5] === 0xff_ff
  ) {
    const [, , , , , , high = 0, low = 0] = groups;
    return v4IsGlobal([high >> 8, high & 255, low >> 8, low & 255]);
  }
  if (first < 0x20_00 || first > 0x3f_ff) return false;
  if (first === 0x20_02) return false;
  return !(first === 0x20_01 && (second === 0 || second === 0x0d_b8));
}

/** Whether a host is written as an address rather than a name. */
export function isAddressLiteral(host: string) {
  const bare = host.replace(/^\[|\]$/gu, "");
  return v4Parts(bare) !== undefined || v6Groups(bare) !== undefined;
}

/** A name only a private network answers: one label, or a suffix kept for inside networks. */
export function isPrivateName(host: string) {
  return (
    !host.includes(".") ||
    /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|corp|home|lan|arpa)$/u.test(
      host
    )
  );
}

/** How long a sender gets to answer the POST. */
const oneClickLimitMs = 10_000;
/** The one way the POST names itself. Nothing pretends to be a browser or a person. */
const oneClickAgent = "Unsubscribe/1.0";

/**
 * The one-click POST itself, for a mail adapter, through the deployment's pinned egress (FJ3): an
 * https address whose name resolves to public addresses only, connected to the address that was
 * checked, with RFC 8058's fixed body and nothing else of theirs. No cookie is kept or sent, and a
 * redirect is never followed, so a sender cannot send it on to a private address. Without a pinned
 * egress no name can be checked, and nothing is sent.
 */
export async function postOneClick(
  egress: PinnedEgress | undefined,
  raw: string,
  signal: AbortSignal
): Promise<OneClickOutcome> {
  const href = oneClickUrlOf(raw);
  if (href === undefined || !egress) return "refused";
  const url = new URL(href);
  const host = url.hostname.replace(/\.+$/u, "").toLowerCase();
  if (isAddressLiteral(host) || isPrivateName(host)) return "refused";
  let addresses: readonly ResolvedAddress[];
  try {
    addresses = await egress.resolve(host);
  } catch {
    return "unreachable";
  }
  const [first] = addresses;
  if (!first || !addresses.every(({ address }) => isPublicAddress(address))) {
    return "refused";
  }
  let response: Response;
  try {
    response = await egress.fetch(
      url,
      {
        method: "POST",
        redirect: "manual",
        credentials: "omit",
        headers: {
          "content-type": oneClickContentType,
          "user-agent": oneClickAgent,
        },
        body: oneClickBody,
        signal: AbortSignal.any([signal, AbortSignal.timeout(oneClickLimitMs)]),
      },
      first
    );
  } catch {
    return "unreachable";
  }
  await response.body?.cancel().catch(() => undefined);
  // RFC 8058 asks for no redirect: a sender that answers one has not said it is done.
  return response.status >= 200 && response.status < 300
    ? "accepted"
    : "refused";
}
