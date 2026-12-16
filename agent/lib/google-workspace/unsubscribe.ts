/**
 * Unsubscribing, for Gmail and Outlook alike, through the mail port (decision FJ3). The person
 * said yes once, to a question that named the senders; this reads each message's own
 * List-Unsubscribe headers by the ids a search handed over, and leaves only the senders that yes
 * named. For each one: the one-click POST where the sender offers it (RFC 8058), else the mail the
 * header names, sent from their account, else nothing, and the fallback they asked for on that
 * sender's mail (into Trash or archived, both undoable). Where they asked for the mail itself to
 * go too, all of it moves whether or not an unsubscribe works, in the same call and under the same
 * yes (MX5). The header's words are the sender's: code reads them, and no model is ever shown one
 * as an instruction.
 */
import { createHash } from "node:crypto";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { ownSiteOf } from "@core/browser/domains";
import {
  senderAddressOf,
  senderNameOf,
  unsubscribeMailWords,
  unsubscribeWayOf,
} from "@core/ports/mail-unsubscribe";
import type { UnsubscribeWay } from "@core/ports/mail-unsubscribe";
import type { MailUnsubscribeHeaders } from "@core/ports/mail";
import type {
  ConnectorAbility,
  ConnectorProvider,
} from "@core/ports/connector";
import { outcomeUnknown } from "@core/ports/acting";
import { PortError } from "@core/ports/common";
import { GMAIL_UPDATE_ACTIONS, mailUpdateWords } from "./gmail";
import {
  connectionLacks,
  connectionWordsOf,
  withConnectedAccount,
} from "./client";

type Ctx = Pick<ToolContext, "session" | "abortSignal" | "callId">;
type MailProvider = Extract<ConnectorProvider, "google" | "microsoft">;

/** What is done, where a sender has no way of its own, to the mail of theirs this was given. */
const unsubscribeFallbacks = ["trash", "archive", "nothing"] as const;
type UnsubscribeFallback = (typeof unsubscribeFallbacks)[number];

/** What is done with all the mail given, whatever the unsubscribe does (MX5). */
const mailMoves = ["leave", "archive", "trash"] as const;
type MailMove = (typeof mailMoves)[number];

/** What the unsubscribe tool takes, beside which mailbox. */
export const unsubscribeFields = {
  messageIds: z.array(z.string().min(1).max(400)).min(1).max(100),
  senders: z.array(z.string().trim().min(1).max(120)).min(1).max(10),
  // Where a sender has no way: what they said, else Trash (OQ2), which the question says.
  otherwise: z.enum(unsubscribeFallbacks).default("trash"),
  // Their ask for the mail itself, so a removal of it is never split off to hang on the unsubscribe
  // working (MX5): what they said, none being "leave", and the question says it.
  mail: z.enum(mailMoves).optional(),
};
type UnsubscribeFields = z.infer<z.ZodObject<typeof unsubscribeFields>>;

export const unsubscribeDescription =
  "Unsubscribe from senders they named, in one call, by searched ids; as they asked, mail moves all of it, otherwise only where that fails.";

/**
 * What they would have said this turn for an unsubscribe to be theirs, and for the move of the
 * mail it carries (MY10): a link may name the batch, and its code be the yes, only where both are
 * in their own words, as gmail-update's move is (`mailUpdateWords`). A pre-filter only: words that
 * are not these never let anything go unasked; they leave the batch out of the link, to be asked
 * its own question once connected.
 */
const unsubscribeSaid =
  /\bunsub|\bopt(?:[\s-]*)out\b|\bdesuscrib|\bdarme de baja|d[ée]sabonn|d[ée]sinscri|\babbestell|\babmeld|अनसब्सक्राइब|配信停止|購読解除|登録解除/iu;

export function unsubscribeVerb(input: Pick<UnsubscribeFields, "mail">) {
  const move =
    input.mail === undefined || input.mail === "leave"
      ? undefined
      : mailUpdateWords[input.mail].said;
  if (move === undefined) return unsubscribeSaid;
  // Both, anywhere in what they said: `judgeCall` tests the one pattern against their words.
  return new RegExp(
    `^(?=[\\s\\S]*(?:${unsubscribeSaid.source}))(?=[\\s\\S]*(?:${move.source}))`,
    "iu"
  );
}

/**
 * A sender as a person names it (MY10): one given by its address or its domain is named by its
 * site's own name ("lumo" for deals@notify.lumo.example), which then has to be a word of theirs;
 * any other is as given. Only what their words are checked against: the call keeps what it gave.
 */
function senderAsSaid(sender: string) {
  const bare = sender.trim();
  const host =
    senderAddressOf(bare)?.split("@")[1] ??
    (/^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+$/u.test(bare) ? bare : undefined);
  if (host === undefined) return sender;
  return ownSiteOf(host).split(".")[0] ?? sender;
}

/**
 * Each sender as the person may have named it (MY10), for the link's proof that it is theirs: as
 * given, or by its address's site, or by the site of the mail of its that code read before asking
 * (`sitesOf`, kept with the plan). Any one of them in their own words makes it theirs.
 */
export function sendersAsNamed(
  input: PlanInput,
  provider: MailProvider
): readonly (readonly string[])[] {
  const plan = plans.get(planKey(input, provider));
  return input.senders.map((sender) => [
    sender,
    senderAsSaid(sender),
    ...(plan?.sitesOf?.[sender] ?? []),
  ]);
}

/** "Kirana Weekly, Tabi and Bazaar Daily". */
function listed(all: readonly string[]) {
  // A name as its mail writes it, on one line and short: it is shown, never followed.
  const names = all.map((name) =>
    name
      .replaceAll(/\p{Cc}+/gu, " ")
      .trim()
      .slice(0, 60)
  );
  return names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

/**
 * What code found before asking (OQ2): each named sender's way off its list, read from its own
 * headers, and what the fallback would move. The question says exactly this.
 */
export interface UnsubscribePlan {
  readonly oneClick: readonly string[];
  /** Of those, the ones whose mail also names an address: an email from them if the link fails. */
  readonly alsoByMail: readonly string[];
  readonly byMail: readonly string[];
  readonly noWay: readonly string[];
  /** Named, and the sender of none of the mail given. */
  readonly notFound: readonly string[];
  /** The mail of the senders with no way, which the fallback moves. */
  readonly noWayIds: readonly string[];
  readonly fallback: UnsubscribeFallback;
  /**
   * Each named sender's own site names, from the From addresses of the mail of theirs code read
   * ("crawlspect" for alerts@notify.crawlspect.example): a sender they typed by its site is theirs
   * (MY10).
   */
  readonly sitesOf?: Readonly<Record<string, readonly string[]>> | undefined;
  /** All the mail given, moved whatever the unsubscribe does, where they asked (MX5). */
  readonly moveAll?:
    | {
        readonly action: Exclude<MailMove, "leave">;
        readonly ids: readonly string[];
        /** Where it came from, by its own From addresses. */
        readonly sites: string;
      }
    | undefined;
}

/** "an email", "8 emails". */
function emailCount(count: number) {
  return count === 1 ? "an email" : `${String(count)} emails`;
}

const fallbackWords: Readonly<
  Record<Exclude<UnsubscribeFallback, "nothing">, string>
> = { trash: "to Trash", archive: "to the archive" };

/** Each sender as the run will try it: an email from them is said wherever one may go. */
function waysShown(plan: UnsubscribePlan) {
  return [
    ...plan.oneClick.map((sender) =>
      plan.alsoByMail.includes(sender)
        ? `${sender} (by its link, or else an email from you)`
        : sender
    ),
    ...plan.byMail.map((sender) => `${sender} (by an email from you)`),
  ];
}

/**
 * What the plan does, after "I'll", for the permission link that names it (MZ1): the same facts as
 * the question, so the link asks what the question would have.
 */
function unsubscribeWords(plan: UnsubscribePlan) {
  const ways = waysShown(plan);
  if (plan.moveAll !== undefined) {
    return [
      `move ${mailCount(plan.moveAll.ids, plan.moveAll.sites)} ${fallbackWords[plan.moveAll.action]}`,
      ways.length === 0
        ? undefined
        : `unsubscribe you from ${listed(ways)}, which can't be undone`,
    ]
      .filter(Boolean)
      .join(", and ");
  }
  const moved =
    plan.fallback === "nothing" ? undefined : fallbackWords[plan.fallback];
  return [
    ways.length === 0
      ? undefined
      : `unsubscribe you from ${listed(ways)}, which can't be undone${moved === undefined ? "" : `, and move the emails of any that doesn't work ${moved}`}`,
    plan.noWay.length === 0 || moved === undefined
      ? undefined
      : `move ${emailCount(plan.noWayIds.length)} from ${listed(plan.noWay)} ${moved}, since ${plan.noWay.length === 1 ? "it has" : "they have"} no way to unsubscribe`,
  ]
    .filter(Boolean)
    .join(", and ");
}

/**
 * The one question for the batch (FJ3), in our words, from what code read before asking (OQ2):
 * who can be unsubscribed and how, that it cannot be undone, who has no way and what happens to
 * their mail instead, and who was not in the mail at all. Code later acts only for these senders.
 */
export function unsubscribeAsk(plan: UnsubscribePlan, notes: string) {
  const ways = waysShown(plan);
  if (plan.moveAll !== undefined) return wholeAsk(plan, plan.moveAll, notes);
  const moved =
    plan.fallback === "nothing" ? undefined : fallbackWords[plan.fallback];
  const parts = [
    ways.length === 0
      ? undefined
      : `Okay to unsubscribe you from ${listed(ways)}? This can't be undone.${moved === undefined ? "" : ` If one doesn't work, I'll move its emails ${moved}.`}`,
    plan.noWay.length === 0
      ? undefined
      : `${listed(plan.noWay)} ${plan.noWay.length === 1 ? "has" : "have"} no way to unsubscribe, so ${moved === undefined ? "I'll leave that mail alone" : `I'll move ${emailCount(plan.noWayIds.length)} ${moved}`}.`,
    plan.notFound.length === 0
      ? undefined
      : `I didn't find ${listed(plan.notFound)} in these emails.`,
    notes,
  ];
  return parts.filter(Boolean).join(" ").trim();
}

/**
 * The one question where all the mail moves too (MX5): how many emails from where go where, who is
 * unsubscribed and how, that the unsubscribe cannot be undone and the move happens either way.
 */
function wholeAsk(
  plan: UnsubscribePlan,
  moveAll: NonNullable<UnsubscribePlan["moveAll"]>,
  notes: string
) {
  const ways = waysShown(plan);
  return [
    `Okay to move ${mailCount(moveAll.ids, moveAll.sites)} ${fallbackWords[moveAll.action]}${ways.length === 0 ? "" : ` and unsubscribe you from ${listed(ways)}`}?`,
    ways.length === 0
      ? undefined
      : "The unsubscribe can't be undone, and the emails move whether or not it works.",
    plan.noWay.length === 0
      ? undefined
      : `${listed(plan.noWay)} ${plan.noWay.length === 1 ? "has" : "have"} no way to unsubscribe, so I'll only move ${plan.noWay.length === 1 ? "its" : "their"} emails.`,
    plan.notFound.length === 0
      ? undefined
      : `I didn't find ${listed(plan.notFound)} in these emails.`,
    notes,
  ]
    .filter(Boolean)
    .join(" ")
    .trim();
}

/** The question when nothing could be read before it: the senders as named, as before OQ2. */
function unreadAsk(input: PlanInput, notes: string) {
  const count = input.senders.length;
  const fallback =
    input.mail !== undefined && input.mail !== "leave"
      ? ` I'll also move all ${mailCount(input.messageIds, "")} ${fallbackWords[input.mail]}, whether or not it works.`
      : input.otherwise === "nothing"
        ? ""
        : ` Where a sender has no way to unsubscribe, I'll move its emails ${fallbackWords[input.otherwise]} instead.`;
  return `Okay to unsubscribe you from ${count === 1 ? "" : `${String(count)} senders: `}${listed(input.senders)}? This can't be undone.${fallback} ${notes}`.trim();
}

/** How it went for one sender. */
export type SenderOutcome =
  | "unsubscribed"
  | "unsubscribed_by_mail"
  | "no_way"
  | "failed"
  /** A way whose answer was lost (ONP10): it may have taken, and no other way is tried. */
  | "unclear";

export interface UnsubscribeResult {
  /** What stopped the batch part-way after a sender was unsubscribed, for the model to say. */
  readonly stoppedBy?: string | undefined;
  /** Each sender their yes named, by the name its mail shows, and how it went. */
  readonly senders: readonly {
    readonly sender: string;
    readonly outcome: SenderOutcome;
    /** Its emails among those given. */
    readonly emails: number;
  }[];
  /** Named, and the sender of none of the mail given. */
  readonly notFound: readonly string[];
  /** Emails moved: by the fallback, of senders with no way or whose way failed, or all (MX5). */
  readonly fallbackMoved: number;
  /** What they were moved by: the fallback, or the move of all of them they asked for. */
  readonly fallback: UnsubscribeFallback;
  /** All the mail given was moved, as they asked, whatever the unsubscribe did (MX5). */
  readonly movedAll: boolean;
  /** Senders of the given mail that their yes did not name: nothing was done for them. */
  readonly notNamed: number;
}

/** The words a name or an address is compared by: lower case, spacing and quotes aside. */
function plain(text: string) {
  return text
    .toLowerCase()
    .replaceAll(/["']/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

/**
 * Which of the names their yes gave matches this sender, by its address, its domain or the name
 * its mail shows, exactly; undefined for none. Nothing looser: a yes to "Shop" is not a yes to
 * "Shop Partners".
 */
function nameGivenFor(
  approved: readonly string[],
  from: string | undefined
): string | undefined {
  const address = senderAddressOf(from);
  const domain = address?.split("@")[1];
  const its = new Set(
    [address, domain, senderNameOf(from)].flatMap((value) =>
      value === undefined ? [] : [plain(value)]
    )
  );
  return approved.find((named) => its.has(plain(named)));
}

function namedBy(approved: readonly string[], from: string | undefined) {
  return nameGivenFor(approved, from) !== undefined;
}

interface SenderGroup {
  readonly sender: string;
  readonly messageIds: string[];
  readonly ways: UnsubscribeWay[];
}

/**
 * A mail way goes only to the sender's own site, as its From address shows it (DZ2): their yes
 * named that sender, so a header that names an address anywhere else is no way of the sender's.
 */
function onSendersSite(way: UnsubscribeWay, from: string | undefined) {
  if (way.kind !== "mailto") return true;
  const fromDomain = senderAddressOf(from)?.split("@")[1];
  const toDomain = way.to.split("@")[1];
  return (
    fromDomain !== undefined &&
    toDomain !== undefined &&
    ownSiteOf(fromDomain) === ownSiteOf(toDomain)
  );
}

/** The given mail by sender, only the senders their yes named, and each one's ways off its list. */
function groupedBySender(
  headers: readonly MailUnsubscribeHeaders[],
  approved: readonly string[]
) {
  const groups = new Map<string, SenderGroup>();
  const others = new Set<string>();
  for (const message of headers) {
    const key = senderAddressOf(message.from) ?? plain(message.from ?? "");
    const given = nameGivenFor(approved, message.from);
    if (given === undefined) {
      others.add(key);
      continue;
    }
    // Named as their yes named it: a mail's own display name is the sender's words, never ours
    // to say back to them or to the model (the cold check of 2026-11-22).
    const group = groups.get(key) ?? {
      sender: given,
      messageIds: [],
      ways: [],
    };
    group.messageIds.push(message.messageId);
    const way = unsubscribeWayOf(message);
    if (way.kind !== "none" && onSendersSite(way, message.from)) {
      group.ways.push(way);
    }
    groups.set(key, group);
  }
  return { groups: [...groups.values()], notNamed: others.size };
}

/** One click first, wherever a message of theirs offers it; then the mail one names. */
function waysInOrder(ways: readonly UnsubscribeWay[]) {
  return [
    ...ways.filter((way) => way.kind === "one_click"),
    ...ways.filter((way) => way.kind === "mailto"),
  ];
}

async function tryWay(
  ctx: Ctx,
  way: UnsubscribeWay,
  provider: MailProvider
): Promise<SenderOutcome | undefined> {
  if (way.kind === "one_click") {
    const outcome = await withConnectedAccount(
      ctx,
      provider,
      "mail",
      "mail.organize",
      (stack, access, ctl) =>
        stack.mail.oneClickUnsubscribe
          ? stack.mail.oneClickUnsubscribe({ access, url: way.url }, ctl)
          : Promise.resolve("unreachable" as const)
    );
    return outcome === "accepted" ? "unsubscribed" : undefined;
  }
  if (way.kind === "mailto") {
    // A mail to the list's own address on the sender's site, in our fixed words: a list robot
    // reads it, and nothing of theirs or of the sender's goes with it (DZ2).
    await withConnectedAccount(
      ctx,
      provider,
      "mail",
      "mail.send",
      (stack, access, ctl) =>
        stack.mail.send(
          {
            access,
            mail: {
              to: [way.to],
              cc: [],
              bcc: [],
              subject: unsubscribeMailWords,
              body: unsubscribeMailWords,
              idempotencyId: createHash("sha256")
                .update(`${ctx.callId}\n${way.to}`)
                .digest("hex")
                .slice(0, 48),
            },
          },
          ctl
        )
    );
    return "unsubscribed_by_mail";
  }
  return undefined;
}

/** What a plan is read from: the move of all the mail is "leave" where none is named. */
type PlanInput = Pick<
  UnsubscribeFields,
  "messageIds" | "senders" | "otherwise" | "mail"
>;

/** Each given message's From and List-Unsubscribe headers, and nothing else of it. */
function headersOf(
  ctx: Ctx,
  messageIds: readonly string[],
  provider: MailProvider
) {
  return withConnectedAccount(
    ctx,
    provider,
    "mail",
    "mail.read",
    async (stack, access, ctl) =>
      (await stack.mail.unsubscribeHeaders?.({ access, messageIds }, ctl)) ?? []
  );
}

/** The sites the given mail came from, by its own From addresses, never a name it shows (MZ1). */
function sitesOf(headers: readonly MailUnsubscribeHeaders[]) {
  const sites = [
    ...new Set(
      headers.flatMap((message) => {
        const domain = senderAddressOf(message.from)?.split("@")[1];
        return domain === undefined ? [] : [ownSiteOf(domain)];
      })
    ),
  ];
  const shown = sites.slice(0, sitesShown);
  const more = sites.length - shown.length;
  return more > 0
    ? `${shown.join(", ")} and ${String(more)} more`
    : listed(shown);
}

const sitesShown = 4;

/** Sites read for a mail move's question, by the move's own ids, for the question that follows. */
const movedFrom = new Map<string, string>();

function moveKey(messageIds: readonly string[], provider: MailProvider) {
  return JSON.stringify([provider, messageIds.toSorted()]);
}

/**
 * "move 4 emails from a.example and b.example to Trash": a mail move in our words, with where the
 * mail came from as code read it (MZ1). Read before the question or the link that names it; a
 * read that fails names no site.
 */
async function mailMoveWords(
  ctx: Ctx,
  messageIds: readonly string[],
  provider: MailProvider,
  asked: (mail: string) => string
) {
  const sites = await Promise.resolve()
    .then(() => headersOf(ctx, messageIds, provider))
    .then(sitesOf)
    .catch(() => "");
  movedFrom.set(moveKey(messageIds, provider), sites);
  if (movedFrom.size > plansKept) {
    const oldest = movedFrom.keys().next().value;
    if (oldest !== undefined) movedFrom.delete(oldest);
  }
  return asked(mailCount(messageIds, sites));
}

/** A mail update call's words for its link or its question (MZ1), from its own input. */
export function movedWords(
  call: Ctx & { readonly toolInput?: unknown },
  provider: MailProvider
) {
  const input = z
    .object({
      messageIds: z.array(z.string()).min(1),
      update: z.enum(GMAIL_UPDATE_ACTIONS),
    })
    .parse(call.toolInput);
  return mailMoveWords(
    call,
    input.messageIds,
    provider,
    mailUpdateWords[input.update].asked
  );
}

/** "4 emails from a.example", with the sites read before it where there were any. */
function mailCount(messageIds: readonly string[], sites: string) {
  const count = `${String(messageIds.length)} ${messageIds.length === 1 ? "email" : "emails"}`;
  return sites === "" ? count : `${count} from ${sites}`;
}

/** The same mail in a question that follows that read, or the count alone. */
export function mailMovedShown(
  messageIds: readonly string[],
  provider: MailProvider
) {
  return mailCount(
    messageIds,
    movedFrom.get(moveKey(messageIds, provider)) ?? ""
  );
}

/** What the question will say, from the headers read (OQ2). Pure. */
export function planOf(
  headers: readonly MailUnsubscribeHeaders[],
  input: PlanInput
): UnsubscribePlan {
  const kinds = groupedBySender(headers, input.senders).groups.map((group) => ({
    sender: group.sender,
    ids: group.messageIds,
    way: waysInOrder(group.ways)[0]?.kind ?? "none",
    mails: group.ways.some((way) => way.kind === "mailto"),
  }));
  const of = (way: UnsubscribeWay["kind"]) =>
    kinds.filter((kind) => kind.way === way);
  return {
    oneClick: of("one_click").map(({ sender }) => sender),
    alsoByMail: of("one_click")
      .filter(({ mails }) => mails)
      .map(({ sender }) => sender),
    byMail: of("mailto").map(({ sender }) => sender),
    noWay: of("none").map(({ sender }) => sender),
    noWayIds: of("none").flatMap(({ ids }) => ids),
    notFound: input.senders.filter(
      (named) => !headers.some((message) => namedBy([named], message.from))
    ),
    fallback: input.otherwise,
    sitesOf: Object.fromEntries(
      input.senders.map((named) => [
        named,
        [
          ...new Set(
            headers.flatMap((message) => {
              const address = senderAddressOf(message.from);
              return address !== undefined && namedBy([named], message.from)
                ? [senderAsSaid(address)]
                : [];
            })
          ),
        ],
      ])
    ),
    moveAll:
      input.mail === undefined || input.mail === "leave"
        ? undefined
        : {
            action: input.mail,
            ids: input.messageIds,
            sites: sitesOf(headers),
          },
  };
}

/** What their connection has to allow for the plan to happen. */
function abilitiesFor(plan: UnsubscribePlan): ConnectorAbility[] {
  const needs = new Set<ConnectorAbility>();
  if (plan.oneClick.length > 0) needs.add("mail.organize");
  // Every way the run may try, the email after a failed link included.
  if (plan.byMail.length + plan.alsoByMail.length > 0) needs.add("mail.send");
  if (plan.fallback !== "nothing" || plan.moveAll !== undefined) {
    needs.add("mail.organize");
  }
  return [...needs];
}

/** Plans read before a question, for the question that follows, by the call's own input. */
const plans = new Map<string, UnsubscribePlan>();
const plansKept = 200;

function planKey(input: PlanInput, provider: MailProvider) {
  return JSON.stringify([
    provider,
    input.messageIds.toSorted(),
    input.senders,
    input.otherwise,
    input.mail ?? "leave",
  ]);
}

/** The question for this call: from what was read before it, else the senders as named. */
export function plannedAsk(
  input: PlanInput,
  provider: MailProvider,
  notes: string
) {
  const plan = plans.get(planKey(input, provider));
  return plan ? unsubscribeAsk(plan, notes) : unreadAsk(input, notes);
}

/** What was found, in one line the model can say with a link or instead of a question. */
function foundLine(plan: UnsubscribePlan) {
  return [
    plan.oneClick.length + plan.byMail.length === 0
      ? undefined
      : `Can be unsubscribed: ${listed([...plan.oneClick, ...plan.byMail])}.`,
    plan.noWay.length === 0
      ? undefined
      : `No way to unsubscribe: ${listed(plan.noWay)} (${emailCount(plan.noWayIds.length)}${plan.fallback === "nothing" ? "" : `, which would go ${fallbackWords[plan.fallback]}`}).`,
    plan.notFound.length === 0
      ? undefined
      : `Not in this mail: ${listed(plan.notFound)}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Before the one question (OQ2, OQ5): each sender's way is read from its own headers and the
 * connection's abilities are checked, so the question says the truth and every promise in it can
 * happen. Undefined asks it; otherwise what the model is told instead, with nothing asked or done:
 * the permission link as the turn's one question, the undoable move alone where no sender can be
 * unsubscribed (it goes by that tool's own check, with no unsubscribe question), or that none of
 * them is in the mail. A read that fails leaves the call to its own question.
 */
export async function beforeUnsubscribeAsk(
  ctx: Ctx,
  input: PlanInput,
  provider: MailProvider
): Promise<
  | {
      readonly reason: string;
      /** Where the reason is a permission the link would grant: what the link names (MZ1). */
      readonly waits?: string | undefined;
      /** And what that link must grant for it (MX2). */
      readonly needs?: readonly ConnectorAbility[] | undefined;
    }
  | undefined
> {
  let plan: UnsubscribePlan;
  try {
    plan = planOf(await headersOf(ctx, input.messageIds, provider), input);
  } catch (cause) {
    const words = connectionWordsOf(cause);
    if (words !== undefined) return { reason: words };
    throw cause;
  }
  plans.set(planKey(input, provider), plan);
  if (plans.size > plansKept) {
    const oldest = plans.keys().next().value;
    if (oldest !== undefined) plans.delete(oldest);
  }
  const found = foundLine(plan);
  if (plan.oneClick.length + plan.byMail.length === 0) {
    const update = provider === "google" ? "gmail-update" : "outlook-update";
    // Nothing to unsubscribe, and all of it to move: the undoable move alone, of all of it (MX5).
    if (plan.moveAll !== undefined && plan.noWay.length > 0) {
      return {
        reason: `${found} Nothing can be unsubscribed, so nothing was asked or done here. To do what they asked, call ${update} with update "${plan.moveAll.action}" and messageIds ${JSON.stringify(plan.moveAll.ids)}, and say in the same message that these senders give no way to unsubscribe.`,
      };
    }
    if (plan.noWay.length === 0) {
      return {
        reason: `None of ${listed(input.senders)} sent any of the mail given, so nothing was asked or done. Search their mail for them first.`,
      };
    }
    if (plan.fallback === "nothing") {
      return {
        reason: `${found} So there is nothing to unsubscribe from, and nothing was asked or done: tell them so in one line.`,
      };
    }
    // The fallback is the unsubscribe's own, and here there is none to fall back from: a move is a
    // new act, theirs only where they asked for it, as the update tool checks too (MY14).
    return {
      reason: `${found} Nothing can be unsubscribed, so nothing was asked or done here. Only where they asked for their mail to go too, call ${update} with update "${plan.fallback}" and messageIds ${JSON.stringify(plan.noWayIds)}, and say in the same message that these senders give no way to unsubscribe; otherwise say in one line that these senders give no way to unsubscribe and nothing was changed.`,
    };
  }
  const needs = abilitiesFor(plan);
  const lacks = await connectionLacks(
    ctx,
    provider,
    needs,
    "unsubscribe them and move their mail"
  );
  return lacks === undefined
    ? undefined
    : { reason: lacks, waits: unsubscribeWords(plan), needs };
}

export async function unsubscribeFrom(
  ctx: Ctx,
  input: PlanInput,
  provider: MailProvider = "google"
): Promise<UnsubscribeResult> {
  const headers = await headersOf(ctx, input.messageIds, provider);
  const { groups, notNamed } = groupedBySender(headers, input.senders);
  const senders: { sender: string; outcome: SenderOutcome; emails: number }[] =
    [];
  const leftIds: string[] = [];
  /** What stopped the batch part-way, once something could not be undone: said, never thrown. */
  let stoppedBy: string | undefined;
  // An unclear one may have unsubscribed too (ONP10): something that may not be undone.
  const anyUnsubscribed = () =>
    senders.some(
      ({ outcome }) =>
        outcome === "unsubscribed" ||
        outcome === "unsubscribed_by_mail" ||
        outcome === "unclear"
    );
  /* oxlint-disable eslint/no-await-in-loop -- One sender after another, ten at most, each said. */
  for (const group of groups) {
    let outcome: SenderOutcome = group.ways.length === 0 ? "no_way" : "failed";
    for (const way of stoppedBy === undefined ? waysInOrder(group.ways) : []) {
      // A vendor's refusal of one way leaves the next to try. A connection that lacks the
      // permission is not swallowed: it says so, with the link to allow it. Once a sender is
      // unsubscribed, though, anything that stops the batch is said with what was done, so the
      // answer and the record keep what can't be undone (the cold check of 2026-11-22).
      const tried = await tryWay(ctx, way, provider).catch((cause: unknown) => {
        // Its answer lost, it may have taken (ONP10): said so, and no other way goes for it.
        if (outcomeUnknown(cause)) return "unclear" as const;
        if (cause instanceof PortError) return undefined;
        if (!anyUnsubscribed()) throw cause;
        stoppedBy =
          connectionWordsOf(cause) ??
          "Something stopped it part-way. Nothing else was tried.";
        return undefined;
      });
      if (tried !== undefined) {
        outcome = tried;
        break;
      }
    }
    senders.push({
      sender: group.sender,
      outcome,
      emails: group.messageIds.length,
    });
    // An unclear one's mail moves as the fallback they asked for, as a refused one's: the move
    // is undone in a tap, and the unsubscribe is never tried again.
    if (outcome === "no_way" || outcome === "failed" || outcome === "unclear") {
      leftIds.push(...group.messageIds);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  let fallbackMoved = 0;
  // All of it where they asked for that (MX5), whatever each unsubscribe did; else the fallback.
  const mail = input.mail ?? "leave";
  const movedAll = mail !== "leave";
  const action = mail === "leave" ? input.otherwise : mail;
  const moving = movedAll ? input.messageIds : leftIds;
  if (stoppedBy === undefined && action !== "nothing" && moving.length > 0) {
    const moved = await withConnectedAccount(
      ctx,
      provider,
      "mail",
      "mail.organize",
      (stack, access, ctl) =>
        stack.mail.organize({ access, messageIds: [...moving], action }, ctl)
    ).catch((cause: unknown) => {
      if (!anyUnsubscribed()) throw cause;
      // A move whose answer was lost may have moved them (ONP10), and is never moved again here.
      stoppedBy =
        connectionWordsOf(cause) ??
        (outcomeUnknown(cause)
          ? "No answer came back to say whether the rest moved, so they may have. Never say they did or did not move, and never move them again unless they ask after hearing this: they can check the folder."
          : "The move of the rest did not go through. Nothing was moved.");
      return { updated: 0 };
    });
    fallbackMoved = moved.updated;
  }
  return {
    stoppedBy,
    senders,
    fallbackMoved,
    fallback: action,
    movedAll,
    notNamed,
    notFound: planOf(headers, input).notFound,
  };
}

/**
 * What the coordinator reads back (FJ4): what was done, with counts, and what is left and why, for
 * one message of plain words. Every line is what code did or found, so none is "couldn't confirm".
 */
export function unsubscribeAnswer(result: UnsubscribeResult) {
  const named = (...outcomes: readonly SenderOutcome[]) =>
    result.senders
      .filter((item) => outcomes.includes(item.outcome))
      .map(({ sender }) => sender);
  const moving = result.fallback !== "nothing" && result.fallbackMoved > 0;
  const unsubscribed = named("unsubscribed", "unsubscribed_by_mail");
  return {
    // Whether anything that can't be undone happened, for the record (OQ6).
    irreversibleDone: unsubscribed.length > 0,
    unsubscribed,
    noWayToUnsubscribe: named("no_way"),
    didNotTakeIt: named("failed"),
    // Its answer lost (ONP10): it may have unsubscribed them, so never said as not taken.
    mayHaveTakenIt: named("unclear"),
    movedToTrash: result.fallback === "trash" ? result.fallbackMoved : 0,
    archived: result.fallback === "archive" ? result.fallbackMoved : 0,
    // Counts by sender, for the one message (OQ4).
    movedBySender: moving
      ? result.senders
          .filter(
            ({ outcome }) =>
              result.movedAll ||
              outcome === "no_way" ||
              outcome === "failed" ||
              outcome === "unclear"
          )
          .map(({ sender, emails }) => ({ sender, emails }))
      : [],
    notInThisMail: result.notFound,
    // Where all of it moved, the mail of senders not unsubscribed moved too (MX5).
    otherSendersLeftAlone: result.movedAll ? 0 : result.notNamed,
    // What stopped it part-way, where something did: said with what was done.
    stoppedPartWay: result.stoppedBy ?? null,
    note: `Say in one message what was done, with these counts by sender, then what is left and why. didNotTakeIt may need the link in their own email. mayHaveTakenIt had no answer back, so it may already be done: say so, and never try it again unless they ask.${result.movedAll ? " Every email given is moved already: move none of them again." : ""}`,
  };
}
