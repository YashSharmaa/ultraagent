/**
 * ARC, the seal a mail provider puts on a message it passes on (RFC 8617), as far as it can be
 * read without a key: a raw message split into its header fields and body, its ARC sets found and
 * checked for shape, and the exact text each signature in the chain covers, canonicalized as DKIM
 * says (RFC 6376, section 3.4). Whether each signature holds is the adapter's to say, since it
 * has the keys from DNS and the crypto. Used to trust a Gmail filter's automatic forward, which
 * keeps the shop's From (decision AM10). The same reading gives a message's own DKIM signatures
 * by its From domain (`dkimChecks`), so our side can check for itself who wrote a mail the person
 * sent their agent (EMC13). Pure.
 *
 * The message is a string with one character per byte (latin1), so what is hashed is exactly what
 * arrived, whatever its character set.
 */

/** One header field as it stands in the message: its name, and its whole text with its folds. */
export interface RawHeader {
  /** Lower case, as compared. */
  readonly name: string;
  /** `Name: value`, folds and all, without the line break that ends it. */
  readonly raw: string;
}

export interface ParsedMessage {
  /** Top to bottom, as they arrived. */
  readonly headers: readonly RawHeader[];
  readonly body: string;
}

const fieldName = /^(?<name>[!-9;-~]+)[ \t]*:/u;

/** A message as received, with every line ending made CRLF. */
export function parseMessage(raw: string): ParsedMessage {
  const text = raw.replaceAll(/\r?\n/gu, "\r\n");
  const split = text.indexOf("\r\n\r\n");
  const head = split === -1 ? text : text.slice(0, split);
  const body = split === -1 ? "" : text.slice(split + 4);
  const headers: RawHeader[] = [];
  for (const line of head.split("\r\n")) {
    const last = headers.at(-1);
    if (/^[ \t]/u.test(line) && last !== undefined) {
      headers[headers.length - 1] = { ...last, raw: `${last.raw}\r\n${line}` };
      continue;
    }
    const name = fieldName.exec(line)?.groups?.name;
    // A line that is no header field, such as an mbox "From " line, is not one to sign.
    if (name !== undefined)
      headers.push({ name: name.toLowerCase(), raw: line });
  }
  return { headers, body };
}

/** What follows the colon. */
function valueOf(header: RawHeader) {
  return header.raw.slice(header.raw.indexOf(":") + 1);
}

/** A tag list (`a=rsa-sha256; d=google.com; ...`), each value unfolded and trimmed. */
export function tagsOf(value: string): ReadonlyMap<string, string> {
  const tags = new Map<string, string>();
  for (const part of value.split(";")) {
    const at = part.indexOf("=");
    if (at <= 0) continue;
    const name = part.slice(0, at).replaceAll(/\s+/gu, "");
    if (name === "" || tags.has(name)) continue;
    tags.set(
      name,
      part
        .slice(at + 1)
        .replaceAll(/\r\n(?=[ \t])/gu, "")
        .trim()
    );
  }
  return tags;
}

/** RFC 6376 3.4.2: lower-case name, unfolded, runs of space as one, none at either end. */
function relaxedHeader(header: RawHeader) {
  const value = valueOf(header)
    .replaceAll(/\r\n(?=[ \t])/gu, "")
    .replaceAll(/[ \t]+/gu, " ")
    .trim();
  return `${header.name}:${value}`;
}

function canonicalHeader(header: RawHeader, method: string) {
  return method === "relaxed" ? relaxedHeader(header) : header.raw;
}

/** RFC 6376 3.4.3 and 3.4.4. */
export function canonicalBody(body: string, method: string) {
  if (method !== "relaxed") {
    return `${body.replace(/(?:\r\n)+$/u, "")}\r\n`;
  }
  const lines = body
    .split("\r\n")
    .map((line) => line.replaceAll(/[ \t]+/gu, " ").replace(/ $/u, ""));
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  return lines.length === 0 ? "" : `${lines.join("\r\n")}\r\n`;
}

/** The signature's own header with the value of its b= tag taken out, as it was when signed. */
function withoutSignature(header: RawHeader): RawHeader {
  const colon = header.raw.indexOf(":");
  const value = header.raw
    .slice(colon + 1)
    .replace(/(^|;)([ \t\r\n]*b[ \t\r\n]*=)[^;]*/u, "$1$2");
  return { ...header, raw: `${header.raw.slice(0, colon + 1)}${value}` };
}

/**
 * The fields a signature lists in h=, each the bottom-most not yet taken, as DKIM picks them. A
 * name with none left signs nothing.
 */
function signedFields(headers: readonly RawHeader[], names: readonly string[]) {
  const taken = new Set<number>();
  const picked: RawHeader[] = [];
  for (const name of names) {
    const wanted = name.trim().toLowerCase();
    for (let index = headers.length - 1; index >= 0; index -= 1) {
      const header = headers[index];
      if (header?.name === wanted && !taken.has(index)) {
        taken.add(index);
        picked.push(header);
        break;
      }
    }
  }
  return picked;
}

/** One signature to check: who signed it, with which key, and exactly what it covers. */
export interface SignatureCheck {
  readonly algorithm: string;
  /** d= */
  readonly domain: string;
  /** s= */
  readonly selector: string;
  /** b=, base64 with its spaces taken out. */
  readonly signature: string;
  /** The canonicalized text the signature is over. */
  readonly signed: string;
}

export type ArcPlan =
  | { readonly outcome: "none" }
  | { readonly outcome: "fail"; readonly reason: string }
  | {
      readonly outcome: "check";
      /** Who sealed it last, which is who passed it to us. */
      readonly sealer: string;
      /** The newest ARC-Message-Signature, and its body hash with the body it covers. */
      readonly message: SignatureCheck & {
        readonly bodyHash: string;
        readonly body: string;
      };
      /** Every ARC-Seal, newest first. */
      readonly seals: readonly SignatureCheck[];
    };

type ArcPart = "aar" | "ams" | "as";

const arcNames: ReadonlyMap<string, ArcPart> = new Map([
  ["arc-authentication-results", "aar"],
  ["arc-message-signature", "ams"],
  ["arc-seal", "as"],
]);

/** RFC 8617 caps a chain at 50 hops. */
const maxInstances = 50;

function instanceOf(header: RawHeader, part: ArcPart) {
  const value = valueOf(header);
  const written =
    part === "aar"
      ? /^\s*i\s*=\s*(?<i>\d+)\s*;/u.exec(value)?.groups?.i
      : tagsOf(value).get("i");
  const instance = Number(written);
  return Number.isInteger(instance) && instance >= 1 && instance <= maxInstances
    ? instance
    : undefined;
}

const domainName =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/u;
const selectorName = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/u;

/** The parts of a signature header every check needs, or a reason it cannot be one. */
function signatureOf(header: RawHeader) {
  const tags = tagsOf(valueOf(header));
  const domain = tags.get("d")?.toLowerCase() ?? "";
  const selector = tags.get("s")?.toLowerCase() ?? "";
  const signature = (tags.get("b") ?? "").replaceAll(/\s+/gu, "");
  if (!domainName.test(domain) || !selectorName.test(selector)) {
    return undefined;
  }
  if (!/^[A-Za-z0-9+/]+=*$/u.test(signature)) return undefined;
  return {
    tags,
    algorithm: tags.get("a")?.toLowerCase() ?? "",
    domain,
    selector,
    signature,
  };
}

/**
 * The ARC chain on a message and what each of its signatures covers (RFC 8617, section 5.2). No
 * ARC header at all is `none`. A chain of the wrong shape, or one whose newest seal already says
 * it failed, is `fail`: nothing in it is worth a key. Otherwise the newest message signature and
 * every seal are handed back to check, and the chain holds only if every one of them does.
 */
export function arcPlan(raw: string): ArcPlan {
  const { headers, body } = parseMessage(raw);
  const sets = new Map<number, Partial<Record<ArcPart, RawHeader>>>();
  for (const header of headers) {
    const part = arcNames.get(header.name);
    if (part === undefined) continue;
    const instance = instanceOf(header, part);
    if (instance === undefined) {
      return { outcome: "fail", reason: "bad_instance" };
    }
    const set = sets.get(instance) ?? {};
    if (set[part] !== undefined) {
      return { outcome: "fail", reason: "duplicate_instance" };
    }
    set[part] = header;
    sets.set(instance, set);
  }
  if (sets.size === 0) return { outcome: "none" };
  const newest = Math.max(...sets.keys());
  const chain: { aar: RawHeader; ams: RawHeader; as: RawHeader }[] = [];
  for (let instance = 1; instance <= newest; instance += 1) {
    const set = sets.get(instance);
    if (!set?.aar || !set.ams || !set.as) {
      return { outcome: "fail", reason: "incomplete_set" };
    }
    const cv = tagsOf(valueOf(set.as)).get("cv")?.toLowerCase();
    if (cv === "fail") return { outcome: "fail", reason: "sealed_as_failed" };
    if (cv !== (instance === 1 ? "none" : "pass")) {
      return { outcome: "fail", reason: "bad_chain_value" };
    }
    chain.push({ aar: set.aar, ams: set.ams, as: set.as });
  }
  const last = chain.at(-1);
  if (!last) return { outcome: "none" };

  const message = signatureOf(last.ams);
  if (!message) return { outcome: "fail", reason: "bad_message_signature" };
  const [headerMethod = "simple", bodyMethod = "simple"] = (
    message.tags.get("c") ?? "simple/simple"
  )
    .toLowerCase()
    .split("/");
  const bodyHash = (message.tags.get("bh") ?? "").replaceAll(/\s+/gu, "");
  const names = (message.tags.get("h") ?? "")
    .split(":")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  // A signature that covers no From says nothing about who the mail is from.
  if (bodyHash === "" || !names.some((name) => name.toLowerCase() === "from")) {
    return { outcome: "fail", reason: "bad_message_signature" };
  }
  const signedMessage = [
    ...signedFields(headers, names).map(
      (header) => `${canonicalHeader(header, headerMethod)}\r\n`
    ),
    canonicalHeader(withoutSignature(last.ams), headerMethod),
  ].join("");

  const seals: SignatureCheck[] = [];
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const seal = chain[index];
    const sealSignature = seal ? signatureOf(seal.as) : undefined;
    if (!seal || !sealSignature) {
      return { outcome: "fail", reason: "bad_seal" };
    }
    // An ARC-Seal is always relaxed (RFC 8617, 5.1.1): every set up to its own, oldest first.
    const covered = chain
      .slice(0, index + 1)
      .flatMap((each, at) => [
        `${relaxedHeader(each.aar)}\r\n`,
        `${relaxedHeader(each.ams)}\r\n`,
        at === index
          ? relaxedHeader(withoutSignature(each.as))
          : `${relaxedHeader(each.as)}\r\n`,
      ]);
    seals.push({
      algorithm: sealSignature.algorithm,
      domain: sealSignature.domain,
      selector: sealSignature.selector,
      signature: sealSignature.signature,
      signed: covered.join(""),
    });
  }
  const sealer = seals[0]?.domain;
  if (sealer === undefined) return { outcome: "fail", reason: "bad_seal" };
  return {
    outcome: "check",
    sealer,
    message: {
      algorithm: message.algorithm,
      domain: message.domain,
      selector: message.selector,
      signature: message.signature,
      signed: signedMessage,
      bodyHash,
      body: canonicalBody(body, bodyMethod),
    },
    seals,
  };
}

/** One DKIM signature on a message (RFC 6376): what its key must verify, and what it covers. */
export interface DkimCheck extends SignatureCheck {
  /** bh=, base64, and the body it is a hash of, canonicalized as its c= says. */
  readonly bodyHash: string;
  readonly body: string;
  /** The header names its h= lists, lower case, in its order: what it signed. */
  readonly covers: readonly string[];
  /** t= and x=, in seconds since 1970, where it carries them. */
  readonly signedAt?: number | undefined;
  readonly expiresAt?: number | undefined;
}

/** A t= or an x=: whole seconds, or nothing. */
function secondsOf(value: string | undefined) {
  if (value === undefined || !/^\d{1,12}$/u.test(value)) return undefined;
  return Number(value);
}

/**
 * Every DKIM signature on a message that could speak for `fromDomain`: one by that domain, or by
 * a domain it sits under (DMARC's relaxed alignment, in the one direction that needs no list of
 * public suffixes: whoever holds a parent's DNS holds the domain below it). A signature of the
 * wrong shape, one that is not version 1, one that covers no From, and one with a length limit
 * (l=, which lets anything be added below what was signed) is left out, as is one by any other
 * domain. Whether a signature holds is the adapter's to say, with the key from DNS. Pure.
 */
export function dkimChecks(
  raw: string,
  fromDomain: string
): readonly DkimCheck[] {
  const domain = fromDomain.trim().toLowerCase();
  if (!domainName.test(domain)) return [];
  const { headers, body } = parseMessage(raw);
  const checks: DkimCheck[] = [];
  for (const header of headers) {
    if (header.name !== "dkim-signature") continue;
    const signature = signatureOf(header);
    if (signature === undefined) continue;
    const { tags } = signature;
    const aligned =
      signature.domain === domain || domain.endsWith(`.${signature.domain}`);
    if (tags.get("v") !== "1" || !aligned || tags.has("l")) continue;
    const [headerMethod = "simple", bodyMethod = "simple"] = (
      tags.get("c") ?? "simple/simple"
    )
      .toLowerCase()
      .split("/");
    const bodyHash = (tags.get("bh") ?? "").replaceAll(/\s+/gu, "");
    const covers = (tags.get("h") ?? "")
      .split(":")
      .map((name) => name.trim().toLowerCase())
      .filter((name) => name !== "");
    if (bodyHash === "" || !covers.includes("from")) continue;
    checks.push({
      algorithm: signature.algorithm,
      domain: signature.domain,
      selector: signature.selector,
      signature: signature.signature,
      signed: [
        ...signedFields(headers, covers).map(
          (each) => `${canonicalHeader(each, headerMethod)}\r\n`
        ),
        canonicalHeader(withoutSignature(header), headerMethod),
      ].join(""),
      bodyHash,
      body: canonicalBody(body, bodyMethod),
      covers,
      signedAt: secondsOf(tags.get("t")),
      expiresAt: secondsOf(tags.get("x")),
    });
  }
  return checks;
}

/** A header field's value, unfolded, as an address or a date is read from it. */
export function unfoldedValueOf(header: RawHeader) {
  return valueOf(header)
    .replaceAll(/\r\n(?=[ \t])/gu, "")
    .trim();
}

/** The envelope sender our own server wrote on top, as an address, or empty. */
export function topReturnPath(raw: string) {
  const header = parseMessage(raw).headers.find(
    (each) => each.name === "return-path"
  );
  if (!header) return "";
  const value = valueOf(header).trim();
  return (/<(?<address>[^<>\s]*)>/u.exec(value)?.groups?.address ?? value)
    .trim()
    .toLowerCase();
}
