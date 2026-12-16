/**
 * The values a session has seen, each with its label (decisions PV2 to PV5). What a tool reads,
 * what the person typed and what a partner's API answered are registered as forms (see
 * `forms.ts`), kept only as keyed digests, so nothing here holds their words. A value a model
 * later writes into a call is traced back by its forms: positive evidence first (they typed it,
 * said yes to it, it is in their records, a tool of ours issued it, a trusted partner field
 * carried it), then whether somebody else's words hold it, and otherwise a model made it up.
 *
 * A value can also travel as a handle, `[[pv:12]]`, which a tool's result offers and a call may
 * use instead of the text: the handle carries its label exactly, the way CaMeL's interpreter
 * carries capabilities, with no guessing from forms. The text behind a handle lives only on this
 * instance, in memory, for the turn that registered it; a snapshot keeps digests and labels.
 */
import { z } from "zod";
import type { SlotValue } from "../safety/provenance";
import {
  addressForms,
  currencyFamily,
  formsOfText,
  identifierForms,
  runForms,
  tellingWords,
  timesWritten,
} from "./forms";
import type { Form } from "./forms";
import { whenOnTheirClock } from "../safety/when-said";
import { join, joinAll, label as labelOf, only, principalOf } from "./labels";
import type { Label, Readers, SourceKind, UntrustedVia } from "./labels";

/** A keyed one-way digest, which the composition root supplies (an HMAC under a session key). */
export type Digest = (form: string) => string;

const sourceSchema = z.strictObject({
  kind: z.enum([
    "person",
    "yes",
    "record",
    "issued",
    "partner",
    "untrusted",
    "model",
  ]),
  via: z
    .enum([
      "page",
      "search",
      "mail",
      "calendar",
      "document",
      "forward",
      "voice",
      "image",
      "connector",
      "extracted",
    ])
    .optional(),
});

const readersSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("anyone") }),
  z.strictObject({
    kind: z.literal("only"),
    who: z.array(z.string()).readonly(),
  }),
  z.strictObject({ kind: z.literal("secret") }),
]);

const labelSchema = z.strictObject({
  sources: z.array(sourceSchema).min(1).readonly(),
  readers: readersSchema,
});

export const flowSnapshotSchema = z.strictObject({
  version: z.literal(1),
  read: z.boolean(),
  next: z.number().int().nonnegative(),
  entries: z
    .array(
      z.strictObject({
        handle: z.string().min(1),
        label: labelSchema,
        forms: z.array(z.string()).readonly(),
      })
    )
    .readonly(),
});
export type FlowSnapshot = z.infer<typeof flowSnapshotSchema>;

interface Entry {
  readonly handle: string;
  readonly label: Label;
  readonly forms: ReadonlySet<string>;
}

/** How a value's origin was found. */
export type Traced = "handle" | "vouched" | "read" | "model";

export interface Origin {
  readonly label: Label;
  readonly traced: Traced;
}

const handlePattern = () => /\[\[pv:(?<number>\d+)\]\]/gu;

/** Trusted kinds, strongest first: which one speaks for a form that several hold. */
const vouchOrder: readonly SourceKind[] = [
  "person",
  "yes",
  "partner",
  "issued",
  "record",
];

/** At most this many entries are kept; the oldest go first, and `read` never resets. */
const maxEntries = 4000;

/** Alphanumeric tokens with a digit in them, six or more long: a mail id, a booking reference. */
function tokenForms(text: string): readonly Form[] {
  return (text.match(/[\p{L}\p{N}_-]{6,}/gu) ?? [])
    .filter((token) => /\d/u.test(token))
    .map((token) => `id:${token.toLowerCase()}` as const);
}

function allForms(text: string, runs: boolean) {
  return [...formsOfText(text, { runs }), ...tokenForms(text)];
}

export class ValueFlow {
  private readonly entries: Entry[] = [];
  /** What was registered since `takeAdded` last ran, for keeping on this turn's row. */
  private added: Entry[] = [];
  private readonly index = new Map<string, Entry[]>();
  private readonly plain = new Map<string, string>();
  private next = 0;
  /** Whether anything somebody else wrote has been read on this session. Sticky. */
  private sawUntrusted = false;

  constructor(
    private readonly digest: Digest,
    snapshot?: FlowSnapshot
  ) {
    if (snapshot === undefined) return;
    this.sawUntrusted = snapshot.read;
    this.next = snapshot.next;
    for (const entry of snapshot.entries) {
      this.add({
        handle: entry.handle,
        label: entry.label,
        forms: new Set(entry.forms),
      });
    }
  }

  get hasRead() {
    return this.sawUntrusted;
  }

  /**
   * A session's flow from the parts its turns kept (each `takeAdded`), oldest first. Only the
   * turns still in the session's context are passed, so the flow ends when taint does (V30).
   */
  static fromParts(digest: Digest, parts: readonly FlowSnapshot[]) {
    return new ValueFlow(digest, {
      version: 1,
      read: parts.some((part) => part.read),
      next: Math.max(0, ...parts.map((part) => part.next)),
      entries: parts.flatMap((part) => part.entries),
    });
  }

  /** What this instance registered since the last call, as a part to keep: digests and labels. */
  takeAdded(): FlowSnapshot | undefined {
    if (this.added.length === 0) return undefined;
    const part: FlowSnapshot = {
      version: 1,
      read: this.added.some((entry) =>
        entry.label.sources.some((source) => source.kind === "untrusted")
      ),
      next: this.next,
      entries: this.added.map((entry) => ({
        handle: entry.handle,
        label: entry.label,
        forms: [...entry.forms],
      })),
    };
    this.added = [];
    return part;
  }

  /** Whether this session ever issued the handle, whether or not its text is still here. */
  issuedHandle(handle: string) {
    return this.entries.some((entry) => entry.handle === handle);
  }

  snapshot(): FlowSnapshot {
    return {
      version: 1,
      read: this.sawUntrusted,
      next: this.next,
      entries: this.entries.map((entry) => ({
        handle: entry.handle,
        label: entry.label,
        forms: [...entry.forms],
      })),
    };
  }

  // Registering ------------------------------------------------------------------

  private add(entry: Entry) {
    this.entries.push(entry);
    for (const form of entry.forms) {
      const holding = this.index.get(form) ?? [];
      holding.push(entry);
      this.index.set(form, holding);
    }
    while (this.entries.length > maxEntries) {
      const oldest = this.entries.shift();
      if (oldest === undefined) break;
      this.plain.delete(oldest.handle);
      for (const form of oldest.forms) {
        const holding = (this.index.get(form) ?? []).filter(
          (held) => held !== oldest
        );
        if (holding.length === 0) this.index.delete(form);
        else this.index.set(form, holding);
      }
    }
  }

  private register(text: string, label: Label, forms: readonly Form[]) {
    this.next += 1;
    const handle = `[[pv:${String(this.next)}]]`;
    const entry = {
      handle,
      label,
      forms: new Set(forms.map((form) => this.digest(form))),
    };
    this.add(entry);
    this.added.push(entry);
    this.plain.set(handle, text);
    if (label.sources.some((source) => source.kind === "untrusted")) {
      this.sawUntrusted = true;
    }
    return handle;
  }

  /** What the person typed. Their words are theirs to send anywhere. */
  said(text: string) {
    return this.register(text, labelOf("person"), allForms(text, false));
  }

  /** One of their own records, private to them unless they say otherwise. */
  record(text: string, person: readonly string[]) {
    return this.register(
      text,
      labelOf("record", only(...person)),
      allForms(text, true)
    );
  }

  /** Ids a tool of ours issued, such as the mail ids a search listed. */
  issued(ids: readonly string[], readers: Readers) {
    return ids.map((id) =>
      this.register(id, labelOf("issued", readers), [
        `id:${id.trim().toLowerCase()}`,
      ])
    );
  }

  /**
   * Who wrote what was read, as the connector's own headers say (not the text). Enough to reply
   * to them; never enough to send them something private of anyone else's (PV7).
   */
  senders(addresses: readonly string[], readers: Readers) {
    return addresses.map((address) =>
      this.register(address, labelOf("issued", readers), [
        `id:${principalOf(address)}`,
        ...identifierForms(address),
      ])
    );
  }

  /** A structured field from a partner API a port declares trusted for it (PV4). */
  partner(text: string, readers: Readers) {
    return this.register(
      text,
      labelOf("partner", readers),
      allForms(text, false)
    );
  }

  /** Something somebody else wrote. Private content (mail, calendar) keeps its readers. */
  read(text: string, via: UntrustedVia, readers: Readers) {
    return this.register(
      text,
      labelOf("untrusted", readers, via),
      allForms(text, readers.kind !== "anyone")
    );
  }

  /** A field a quarantined reader took out of something untrusted (see `quarantine.ts`). */
  extracted(text: string, via: UntrustedVia, readers: Readers) {
    return this.register(
      text,
      {
        sources: [
          { kind: "untrusted", via },
          { kind: "untrusted", via: "extracted" },
        ],
        readers,
      },
      allForms(text, false)
    );
  }

  /**
   * They said yes to this value, or picked it out of a list we showed them word for word (PV5).
   * Its readers stay as they were: a yes to a value is not a yes to sending what it came with.
   */
  endorse(handleOrText: string) {
    const entry = this.entries.find((one) => one.handle === handleOrText);
    const text = this.plain.get(handleOrText) ?? handleOrText;
    const readers = entry?.label.readers ?? { kind: "anyone" as const };
    return this.register(text, labelOf("yes", readers), allForms(text, false));
  }

  /**
   * The values of a call they said yes to, so the same values do not ask again (as K4). A time is
   * kept on their clock where their zone is known, as `originOf` then reads it (SXS2-C2-4).
   */
  endorseCall(values: readonly SlotValue[], zone?: string) {
    for (const value of values) {
      if (value.slot === "words") continue;
      const forms = formsOfSlot(value, zone).flat();
      if (forms.length === 0) continue;
      this.register(textOfSlot(value), labelOf("yes"), forms);
    }
  }

  /** Put back the text behind a handle this session issued, kept by the process that issued it. */
  restoreText(handle: string, text: string) {
    if (this.issuedHandle(handle)) this.plain.set(handle, text);
  }

  /** The text behind a handle, while this instance holds it. */
  textOf(handle: string) {
    return this.plain.get(handle);
  }

  // Tracing ----------------------------------------------------------------------

  private holding(form: Form) {
    return this.index.get(this.digest(form)) ?? [];
  }

  private vouching(form: Form): Label | undefined {
    const held = this.holding(form);
    for (const kind of vouchOrder) {
      const found = held.find((entry) =>
        entry.label.sources.every((source) => source.kind === kind)
      );
      if (found) return found.label;
    }
    return undefined;
  }

  private readIn(form: Form): Label | undefined {
    return joinAll(
      this.holding(form)
        .filter((entry) =>
          entry.label.sources.some((source) => source.kind === "untrusted")
        )
        .map((entry) => entry.label)
    );
  }

  /**
   * Replace every handle in a text with what it stands for, and say what labels they carried. A
   * handle this instance does not hold stays as written and is reported, so it cannot vouch.
   */
  resolve(text: string) {
    const labels: Label[] = [];
    const unknown: string[] = [];
    const resolved = text.replaceAll(handlePattern(), (handle) => {
      const entry = this.entries.find((one) => one.handle === handle);
      const plain = this.plain.get(handle);
      if (!entry || plain === undefined) {
        unknown.push(handle);
        return handle;
      }
      labels.push(entry.label);
      return plain;
    });
    const whole = /^\s*\[\[pv:\d+\]\]\s*$/u.test(text);
    return { text: resolved, labels, unknown, whole };
  }

  /**
   * Where one value of a call came from. A value that is exactly a handle has that handle's
   * label. Otherwise every group of forms it needs (one per identifier, address or telling
   * word; one for an amount's two readings) must be vouched for by something trusted; one that
   * is not, but is in what was read, makes it untrusted; one in neither, a model's. A time is read
   * on their clock where `zone` is known (SXS2-C2-4).
   */
  originOf(value: SlotValue, zone?: string): Origin {
    if (value.slot !== "amount" && value.slot !== "date") {
      const handled = this.resolve(value.text);
      if (handled.whole && handled.labels.length === 1 && handled.labels[0]) {
        return { label: handled.labels[0], traced: "handle" };
      }
      if (handled.labels.length > 0) {
        // Handles and text together: the handles' labels joined with the rest as written.
        const rest = this.originOf({
          ...value,
          text: value.text.replaceAll(handlePattern(), " "),
        });
        const handles = joinAll(handled.labels) ?? rest.label;
        return { label: join(handles, rest.label), traced: "handle" };
      }
    }
    if (value.slot === "words") return this.originOfWords(value.text);
    const groups = formsOfSlot(value, zone);
    if (groups.length === 0) {
      return { label: labelOf("model"), traced: "model" };
    }
    const vouched: Label[] = [];
    const read: Label[] = [];
    let unknown = false;
    for (const group of groups) {
      const by = group.map((form) => this.vouching(form)).find(Boolean);
      if (by) {
        vouched.push(by);
        continue;
      }
      const inRead = joinAll(group.flatMap((form) => this.readIn(form) ?? []));
      if (inRead) read.push(inRead);
      else unknown = true;
    }
    // A host they vouched for, with nothing past it, is theirs (as K2's bare host).
    if (value.slot === "url" && read.length + Number(unknown) > 0) {
      const host = hostVouched(value.text, (form) => this.vouching(form));
      if (host) return { label: host, traced: "vouched" };
    }
    if (read.length > 0) {
      const all = joinAll([...vouched, ...read]) ?? labelOf("untrusted");
      return { label: all, traced: "read" };
    }
    if (unknown) {
      return {
        label: joinAll([...vouched, labelOf("model")]) ?? labelOf("model"),
        traced: "model",
      };
    }
    return {
      label: joinAll(vouched) ?? labelOf("model"),
      traced: "vouched",
    };
  }

  /**
   * Free words are data, so only who may read what they carry matters (PV7): the labels of every
   * identifier, address and six-word run in them that a read or a record holds, joined with a
   * model's own label for the rest.
   */
  private originOfWords(text: string): Origin {
    const forms = [
      ...identifierForms(text),
      ...addressForms(text),
      ...tokenForms(text),
      ...runForms(text),
    ];
    const carried = forms.flatMap((form) =>
      this.holding(form)
        .filter((entry) =>
          entry.label.sources.some(
            (source) => source.kind === "untrusted" || source.kind === "record"
          )
        )
        .map((entry) => entry.label)
    );
    const label = joinAll([labelOf("model"), ...carried]) ?? labelOf("model");
    return { label, traced: carried.length > 0 ? "read" : "model" };
  }
}

function hostVouched(
  url: string,
  vouching: (form: Form) => Label | undefined
): Label | undefined {
  const forms = addressForms(url);
  const host = forms.find((form) => form.startsWith("host:"));
  const whole = forms.find((form) => form.startsWith("url:"));
  if (host === undefined || whole === undefined) return undefined;
  const bare = whole.slice("url:".length);
  const hostName = host.slice("host:".length);
  // Nothing past the host but one short piece (a page number), as K2.
  const past = bare.slice(hostName.length);
  if (!/^(?:\/[\p{L}\p{N}]{1,2})?\/?$/u.test(past)) return undefined;
  return vouching(host);
}

function textOfSlot(value: SlotValue) {
  if (value.slot === "amount") return String(value.minor);
  if (value.slot === "date") return value.written;
  return value.text;
}

/**
 * A once-time's clock on their own clock, where their zone is known (SXS2-C2-4): a model writes an
 * instant in whatever offset it likes, so "2026-11-28T05:30:00.000Z" is their 11:00 in Kolkata,
 * and only that is what their "Saturday 11am" can name. Undefined where it is no once-time with a
 * clock, or no zone is known, and the digits it was written in are read as before.
 */
function minutesOnTheirClock(value: SlotValue, zone: string | undefined) {
  if (value.slot !== "date" || zone === undefined) return undefined;
  if (value.when?.kind !== "once" || value.when.minutes === undefined) {
    return undefined;
  }
  const theirs = whenOnTheirClock(value.when, zone);
  return theirs.kind === "once" ? theirs.minutes : undefined;
}

/** The groups of forms a value needs vouched for, one group per thing it names. */
function formsOfSlot(
  value: SlotValue,
  zone?: string
): readonly (readonly Form[])[] {
  switch (value.slot) {
    case "amount": {
      // Minor units as tools take them, and the major amount people write. With a currency, the
      // same digits beside another currency do not count; bare digits do (the market's own).
      const major = value.minor / 100;
      const family = currencyFamily(value.currency);
      if (family === undefined) {
        return [[`num:${String(major)}`, `num:${String(value.minor)}`]];
      }
      return [
        [major, value.minor].flatMap((amount) => [
          `amt:${String(amount)}:${family}` as const,
          `amt:${String(amount)}:` as const,
        ]),
      ];
    }
    case "date": {
      const theirs = minutesOnTheirClock(value, zone);
      if (theirs !== undefined) return [[`time:${String(theirs)}`]];
      const iso = /T(?<hour>\d{2}):(?<minute>\d{2})/u.exec(value.written);
      const local = /"localTime":"(?<hour>\d{2}):(?<minute>\d{2})"/u.exec(
        value.written
      );
      const clock = iso ?? local;
      const minutes = clock?.groups
        ? [Number(clock.groups.hour) * 60 + Number(clock.groups.minute)]
        : timesWritten(value.written);
      return minutes.map((minute) => [`time:${String(minute)}`]);
    }
    case "url":
      return [
        addressForms(value.text).filter((form) => form.startsWith("url:")),
      ].filter((group) => group.length > 0);
    case "id":
      return [[`id:${value.text.trim().toLowerCase()}`]];
    case "words":
      return [];
    default: {
      const ids = [...identifierForms(value.text), ...tokenForms(value.text)];
      if (ids.length > 0) return [...new Set(ids)].map((form) => [form]);
      const addresses = addressForms(value.text).filter((form) =>
        form.startsWith("url:")
      );
      if (addresses.length > 0) return addresses.map((form) => [form]);
      return tellingWords(value.text).map((word) => [`word:${word}` as const]);
    }
  }
}
