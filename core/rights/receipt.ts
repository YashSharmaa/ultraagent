/**
 * The receipt for a deletion: what went, what stayed and until when, and what we cannot reach.
 * It names nobody, so it can outlive what it describes, and it is signed so the person holding
 * it can show it was not rewritten later. A plain reading of what it says goes to them in chat.
 * Its wording is careful about the residue, which research 3.4 says must not be called
 * something it may not be: it is a record, with the key that tied it to someone destroyed.
 */
import { phoneReachableOrigin } from "../net/origin";
import { escaped } from "../pages/html";
import { z } from "zod";
import { formats } from "../ports/formats";
import { channelNameOf } from "./copy";
import type { RightsCopy } from "./copy";

const receiptClasses = [
  "messages",
  "memory",
  "profile",
  "work",
  "sessions",
  "attachments",
  "vault",
  "traces",
  "spend",
  // Their usage counts: totals by kind and family, days and durations (observability OV8).
  "usage",
  "account",
] as const;
type ReceiptClass = (typeof receiptClasses)[number];

const heldSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("ledger"),
    until: formats.isoDate(),
    linkedUntil: formats.isoDate(),
  }),
  z.strictObject({ kind: z.literal("consent"), until: formats.isoDate() }),
  z.strictObject({
    kind: z.literal("floor"),
    class: z.enum(["messages", "traces"]),
    until: formats.isoDate(),
    obligation: z.string(),
    why: z.string(),
  }),
]);
export type ReceiptHeld = z.infer<typeof heldSchema>;

export const receiptSchema = z.strictObject({
  version: z.literal(1),
  id: formats.uuid(),
  requestedAt: formats.isoDatetime(),
  completedAt: formats.isoDatetime(),
  market: z.string(),
  deleted: z.array(
    z.strictObject({
      class: z.enum(receiptClasses),
      count: z.number().int().nonnegative(),
    })
  ),
  held: z.array(heldSchema),
  outside: z.array(
    z.strictObject({
      /**
       * Kept on receipts signed before the founders' ask of 2026-11-21, which still verify as they
       * were signed. Nothing a person reads says it (decision LPW1).
       */
      vendor: z.string().optional(),
      /**
       * "connected" for a service they connected themselves, whose copy is what is already in
       * their own account there. Absent, as on every earlier receipt, it is a service provider.
       */
      kind: z.enum(["provider", "connected"]).optional(),
      /** Null when the vendor states no period. */
      days: z.number().nonnegative().nullable(),
    })
  ),
  /** The app someone's messages stay in, which only they can clear. */
  channel: z.string(),
  /** What could not be finished, by a code, so a partial deletion cannot read as a whole one. */
  incomplete: z.array(z.string()),
  /**
   * Other channels with an account on this verified number. They are separate accounts,
   * because a number can change hands (decision V10), so they are named and not touched.
   */
  elsewhere: z.array(z.string()),
});
export type ErasureReceipt = z.infer<typeof receiptSchema>;

/**
 * The exact text a signature covers. Parsing puts every field in the schema's order, whatever
 * order a database hands them back in, so the same receipt is always the same bytes. The prefix
 * means a receipt can never be taken for a checkpoint signed by the same key, or the reverse.
 */
export function receiptSignedText(receipt: ErasureReceipt) {
  return `erasure-receipt-v1\n${JSON.stringify(receiptSchema.parse(receipt))}`;
}

/** Several classes read as one thing to a person, so they share a phrase (decision LPW1). */
const classWords = {
  messages: "classMessages",
  memory: "classMemory",
  profile: "classProfile",
  work: "classWork",
  sessions: "classMessages",
  attachments: "classAttachments",
  vault: "classVault",
  traces: "classUsage",
  spend: "classUsage",
  usage: "classUsage",
  account: "classAccount",
} as const satisfies Readonly<Record<ReceiptClass, keyof RightsCopy>>;

/** What went, each phrase once, in the receipt's order. */
function deletedWords(copy: RightsCopy, receipt: ErasureReceipt) {
  return [
    ...new Set(
      receipt.deleted
        .filter(({ count }) => count > 0)
        .map(({ class: kind }) => copy[classWords[kind]])
    ),
  ];
}

/**
 * Who else still has a copy, naming nobody: the service providers that handled something of
 * theirs, with the longest period any of them states, and whether some state none; then a service
 * they connected, whose copy is their own account there. Nothing is said of a provider when the
 * receipt lists none, so it never claims one holds nothing.
 */
function outsideWords(copy: RightsCopy, receipt: ErasureReceipt) {
  const providers = receipt.outside.filter(({ kind }) => kind !== "connected");
  const stated = providers.flatMap(({ days }) => (days === null ? [] : [days]));
  const longest = stated.length === 0 ? undefined : Math.max(...stated);
  const providerLine =
    providers.length === 0
      ? []
      : longest === undefined
        ? [copy.outsideUnstated]
        : [
            fill(
              stated.length === providers.length
                ? copy.outsideWithin
                : copy.outsideSomeUnstated,
              { days: String(longest) }
            ),
          ];
  return [
    ...providerLine,
    ...(receipt.outside.some(({ kind }) => kind === "connected")
      ? [copy.outsideConnected]
      : []),
  ];
}

function fill(template: string, values: Readonly<Record<string, string>>) {
  return Object.entries(values).reduce(
    (text, [key, value]) => text.replaceAll(`{{${key}}}`, value),
    template
  );
}

function heldLine(copy: RightsCopy, held: ReceiptHeld) {
  switch (held.kind) {
    case "ledger":
      return fill(copy.heldLedger, {
        until: held.until,
        linkedUntil: held.linkedUntil,
      });
    case "consent":
      return fill(copy.heldConsent, { until: held.until });
    default:
      return fill(copy.heldFloor, {
        what:
          held.class === "messages"
            ? copy.heldFloorMessages
            : copy.heldFloorTraces,
        until: held.until,
        why: held.why,
      });
  }
}

/** What they read. Everything in it is also in what was signed, or follows from it. */
export function receiptLines(input: {
  readonly copy: RightsCopy;
  readonly receipt: ErasureReceipt;
  readonly channelName: string;
  readonly url: string | undefined;
  readonly keyId: string;
}): readonly string[] {
  const { copy, receipt, channelName, url, keyId } = input;
  const deleted = deletedWords(copy, receipt).join(", ");
  return [
    fill(copy.receiptDeleted, { deleted: deleted || copy.classAccount }),
    ...(receipt.held.length === 0
      ? [copy.receiptNothingHeld]
      : [
          copy.receiptHeldHeading,
          ...receipt.held.map((held) => heldLine(copy, held)),
        ]),
    ...(receipt.incomplete.length === 0
      ? []
      : [
          fill(copy.receiptIncomplete, {
            what: receipt.incomplete.join(", "),
          }),
        ]),
    ...receipt.elsewhere.map((channel) =>
      fill(copy.receiptElsewhere, {
        channel: channelNameOf(channel),
      })
    ),
    ...outsideWords(copy, receipt),
    fill(copy.channelTail, { channel: channelName }),
    url
      ? fill(copy.receiptLink, { url })
      : fill(copy.receiptId, { id: receipt.id, keyId }),
  ];
}

/** Things in a row as a person says them: "a", "a and b", "a, b and c". */
function inARow(items: readonly string[], and: string) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} ${and} ${items.at(-1) ?? ""}`;
}

function heldShort(copy: RightsCopy, held: ReceiptHeld) {
  switch (held.kind) {
    case "ledger":
      return copy.shortHeldLedger;
    case "consent":
      return copy.shortHeldConsent;
    default:
      return held.class === "messages"
        ? copy.shortHeldMessages
        : copy.shortHeldTraces;
  }
}

/**
 * What they read in chat: four short lines at most, as a person would say it (decision Y2).
 * What went, and what could not be finished; what has to stay and until when; what others
 * still hold, from only those who really handled something of theirs and naming none of them
 * (LPW1); and their own chat app, with where the whole receipt is. Everything here is in the
 * signed receipt, and `receiptLines` says all of it.
 */
export function receiptSummary(input: {
  readonly copy: RightsCopy;
  readonly receipt: ErasureReceipt;
  readonly channelName: string;
  readonly url: string | undefined;
}): readonly string[] {
  const { copy, receipt, channelName, url } = input;
  const deleted = inARow(deletedWords(copy, receipt), copy.shortAnd);
  const done = [
    fill(copy.shortDeleted, { deleted: deleted || copy.classAccount }),
    receipt.incomplete.length === 0
      ? ""
      : fill(copy.shortIncomplete, {
          what: inARow(receipt.incomplete, copy.shortAnd),
        }),
  ]
    .filter(Boolean)
    .join(" ");
  const latest = receipt.held
    .map(({ until }) => until)
    .toSorted()
    .at(-1);
  const kept =
    receipt.held.length === 0 || latest === undefined
      ? copy.receiptNothingHeld
      : fill(copy.shortHeld, {
          what: inARow(
            [...new Set(receipt.held.map((held) => heldShort(copy, held)))],
            copy.shortAnd
          ),
          until: latest,
        });
  const outside = outsideWords(copy, receipt).join(" ");
  const last = [
    fill(copy.channelTail, { channel: channelName }),
    ...receipt.elsewhere.map((channel) =>
      fill(copy.shortElsewhere, { channel: channelNameOf(channel) })
    ),
    url
      ? fill(copy.receiptLink, { url })
      : fill(copy.shortReceiptSaved, { id: receipt.id }),
  ].join(" ");
  return [done, kept, outside, last].filter(Boolean);
}

/**
 * The receipt's address, if a phone can open it. One on this machine or a private network would
 * be a dead link in their chat, so there is none, and they are told to ask for it instead (LK1).
 */
export function receiptAddress(origin: string | undefined, id: string) {
  const reachable = phoneReachableOrigin(origin);
  return reachable === undefined
    ? undefined
    : `${reachable}/rights/receipt/${id}`;
}

/**
 * The receipt's own page, as `/rights/receipt/<id>` serves it to a browser: its heading, what it
 * says line by line, how to check it, and the signed receipt itself. The landing site's still of a
 * receipt is drawn from this same page (`pnpm site:outputs`, LND10), so the two cannot differ.
 */
export function receiptPageHtml(input: {
  readonly heading: string;
  readonly check: string;
  readonly lines: readonly string[];
  readonly signed: string;
  readonly name: string;
}) {
  const { heading, check, lines, signed, name } = input;
  const items = lines.map((line) => `<li>${escaped(line)}</li>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escaped(heading)}</title><style>body{font:16px/1.5 system-ui;max-width:36rem;margin:8vh auto;padding:0 1rem;background:#fff;color:#111}ul{padding-left:1.2rem}li{margin:.4rem 0}pre{white-space:pre-wrap;word-break:break-all;font-size:12px;background:#f4f4f4;padding:.8rem;border-radius:6px}@media (prefers-color-scheme:dark){body{background:#111;color:#eee}pre{background:#222}}footer{margin-top:3rem;color:#888;font-size:.8rem}</style></head><body><h1>${escaped(heading)}</h1><ul>${items}</ul><p>${escaped(check)}</p><pre>${escaped(signed)}</pre><footer>${escaped(name)}</footer></body></html>`;
}
