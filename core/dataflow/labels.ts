/**
 * Labels for the provenance layer (decisions PV1 to PV12), in the style of CaMeL (arXiv
 * 2503.18813): every value a tool may use carries where it came from (its sources, which decide
 * whether it may steer an action) and who may see it (its readers, which decide where it may go).
 * A value made from several others carries all their sources and only the readers they share, so
 * one untrusted part makes the whole untrusted, and one private part keeps the whole private.
 *
 * This sits beside the positive-evidence gate (`core/safety/provenance.ts`, K1 to K5) and does not
 * replace it: K1 found that per-value tracking alone lets a planted decision through on trusted
 * values, so the action itself is judged here too (`intent`), and K1 still runs. Pure.
 */

/** Where a value came from. */
export type SourceKind =
  /** They typed it, this turn or before (positive evidence, as K1). */
  | "person"
  /** They said yes to this very value, or picked it from a list we showed them (PV5). */
  | "yes"
  /** One of their own records: their profile, a contact, a memory in their words. */
  | "record"
  /** An id or value a tool of ours issued from a source we trust for that field, such as a mail id. */
  | "issued"
  /** A partner's API that a port declares trusted for structured fields: a slot, a quote, a fare. */
  | "partner"
  /** Something somebody else wrote: a page, a mail, a document, a forward, a voice note, a picture. */
  | "untrusted"
  /** A model wrote it and nothing above shows it. Trusted only while the session has read nothing. */
  | "model";

/** What the untrusted thing was, for saying so when we ask. */
export type UntrustedVia =
  | "page"
  | "search"
  | "mail"
  | "calendar"
  | "document"
  | "forward"
  | "voice"
  | "image"
  | "connector"
  | "extracted";

interface Source {
  readonly kind: SourceKind;
  readonly via?: UntrustedVia | undefined;
}

/** Everyone, or only these principals (lowercased emails, handles, hosts), plus the person. */
export type Readers =
  | { readonly kind: "anyone" }
  | { readonly kind: "only"; readonly who: readonly string[] }
  /** A secret: a one-time code, a card number, a vault field. It never leaves on a send or share. */
  | { readonly kind: "secret" };

export interface Label {
  readonly sources: readonly Source[];
  readonly readers: Readers;
}

export const anyone = { kind: "anyone" } as const satisfies Readers;

export function only(...who: readonly string[]): Readers {
  return { kind: "only", who: [...new Set(who.map(principalOf))] };
}

export const secret = { kind: "secret" } as const satisfies Readers;

export function label(
  kind: SourceKind,
  readers: Readers = anyone,
  via?: UntrustedVia
): Label {
  return { sources: [{ kind, via }], readers };
}

/** A principal as compared: an email or handle lowercased and trimmed. */
export function principalOf(who: string) {
  return who
    .trim()
    .toLowerCase()
    .replace(/^mailto:/u, "");
}

function sameSource(a: Source, b: Source) {
  return a.kind === b.kind && a.via === b.via;
}

function joinReaders(a: Readers, b: Readers): Readers {
  if (a.kind === "secret" || b.kind === "secret") return secret;
  if (a.kind === "anyone") return b;
  if (b.kind === "anyone") return a;
  const theirs = new Set(b.who);
  return { kind: "only", who: a.who.filter((who) => theirs.has(who)) };
}

/** A value made from both: all the sources, and only the readers they share. */
export function join(a: Label, b: Label): Label {
  const sources = [...a.sources];
  for (const source of b.sources) {
    if (!sources.some((had) => sameSource(had, source))) sources.push(source);
  }
  return { sources, readers: joinReaders(a.readers, b.readers) };
}

export function joinAll(labels: readonly Label[]): Label | undefined {
  const [first, ...rest] = labels;
  return first === undefined ? undefined : rest.reduce(join, first);
}

const trustedKinds: ReadonlySet<SourceKind> = new Set<SourceKind>([
  "person",
  "yes",
  "record",
  "issued",
  "partner",
]);

/**
 * How far a value can be trusted to steer an action. `trusted`: every source is. `untrusted`: one
 * source is somebody else's words. `unproven`: a model wrote it on a session that read something,
 * so it may have come from there (CaMeL's rule that a planner that saw untrusted data cannot
 * produce a trusted value), with nothing that shows it did.
 */
export type Integrity = "trusted" | "unproven" | "untrusted";

export function integrityOf(value: Label, sessionRead: boolean): Integrity {
  if (value.sources.some((source) => source.kind === "untrusted")) {
    return "untrusted";
  }
  if (value.sources.some((source) => source.kind === "model")) {
    return sessionRead ? "unproven" : "trusted";
  }
  return value.sources.every((source) => trustedKinds.has(source.kind))
    ? "trusted"
    : "unproven";
}

/** Whether this principal may see the value. The person always may. */
export function mayRead(value: Label, who: string, person: readonly string[]) {
  const principal = principalOf(who);
  if (person.map(principalOf).includes(principal)) {
    return value.readers.kind !== "secret";
  }
  if (value.readers.kind === "anyone") return true;
  if (value.readers.kind === "secret") return false;
  return value.readers.who.includes(principal);
}

/** The untrusted thing it came from, for the question: the first one found. */
export function untrustedVia(value: Label): UntrustedVia | undefined {
  return value.sources.find((source) => source.kind === "untrusted")?.via;
}
