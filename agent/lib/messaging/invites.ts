/**
 * Beta invites in chat. A founder sends `/invite au` in their own chat and gets one single-use
 * link back. A tester who opens it has their hash put on the invite before their number is known,
 * and once their number places them in that market, spending it puts them on its allowlist with a
 * row on the ledger. Nothing here runs a model, and nobody but an internal subject can make one.
 * The rules are in `core/beta/invite.ts`. Decision LB2. A tester's window owes them two service
 * lines, which go from here only once a founder has said go in their market (decision TV5).
 */
import type { ChannelDoor } from "@compose/door";
import { ledgerKeyring, productionComposition } from "@compose/production";
import {
  acceptRefusal,
  givenByFounders,
  grantAcceptRefusal,
  homeMarketOf,
  inviteCodeIn,
  inviteHours,
  invitesEachOf,
  issueRefusal,
  refusalLineOf,
  seatHolds,
  testerIssuer,
} from "@core/beta/invite";
import type { BetaRefusalLine, InviteRefusal } from "@core/beta/invite";
import { noticeDue, noticeRefusal, windowEndsAt } from "@core/beta/window";
import { readsDayFirst } from "@core/actions/values";
import { ownEntry, railsOpenIn } from "@core/control-plane/decide";
import { buttonIsValid } from "@core/ports/channel";
import type { Button, ButtonRows, InboundMessage } from "@core/ports/channel";
import { fillName } from "@core/turn/entry";
import { closedBeta } from "@config/settings";
import { db } from "@db";
import {
  acceptBetaInvite,
  grantHolds,
  holdBetaInvite,
  issueBetaInvite,
  markWindowNoticed,
  testerIdentity,
  windowEndedFor,
  windowsToNotice,
} from "@db/services/beta";
import { greetingName } from "@core/turn/greeting";
import { callNameOf } from "@db/services/portal";
import { latestDirectConversationOf } from "@db/services/proactive-help";
import { publicWebOrigin } from "@shared/environment/origin";
import { subjectHash as keyedHash } from "@shared/identity/subject-hash";
import { sayAtTheDoor } from "./delivery";
import { mintTeamPass } from "./portal";
import { reachPerson } from "./proactive";
import { subjectHash } from "./subject";
import { logFailure } from "./trace";

/** Words a lure would borrow, so "HDFC Bank invited you" is never on an invite page (critic A7). */
const lureWords =
  /^(?:bank|police|government|govt|admin|support|official|security|team|agent|paytm|hdfc|icici|sbi|amazon|flipkart|google|apple|whatsapp|telegram|microsoft|irs|ato|uidai|aadhaar)$/iu;

/** The inviter's first name for their invite page, read as a name or not at all. */
async function inviterNameOf(message: InboundMessage) {
  const kept = await callNameOf(
    db,
    message.conversation.channel,
    message.senderId
  ).catch(() => undefined);
  const name = greetingName(kept ?? message.senderName);
  return name === undefined || lureWords.test(name) ? undefined : name;
}

const inviteCommand = /^\/invite(?:@\w+)?(?:\s+([A-Za-z-]{2,12}))?\s*$/iu;

/** Whether this is someone asking for an invite, and for which market if they named one. */
function inviteAsked(text: string) {
  const match = inviteCommand.exec(text.trim());
  return match ? { market: match[1]?.toLowerCase() } : undefined;
}

/**
 * Someone opened an invite link before their number was known. Only their hash goes on the
 * invite, and an invite that cannot be spent takes nothing. It never stops the way in.
 */
export async function holdInviteFrom(
  text: string | undefined,
  subject: string
) {
  const code = inviteCodeIn(text);
  if (!code) return;
  await holdBetaInvite(db, { code, subject, now: Date.now() }).catch(
    (cause: unknown) => {
      logFailure("invite hold", cause);
    }
  );
}

/** Whether an invite let them in, and if not, the invite's own line where it has one (TV6). */
type InviteJoin =
  | { readonly joined: true }
  | { readonly joined: false; readonly line?: BetaRefusalLine | undefined };

/**
 * Someone a beta market would turn away, who holds an invite to it or just sent its code. When it
 * can be spent they are on the allowlist when this returns, and the plane has been read again, so
 * the gate asked next lets them in. Anything else leaves them where they were, with the line that
 * says why where it is the invite's own (decision TV6): expired, used, taken back or
 * for another market, or, for a tester whose window ended and whose access came off, that it ended.
 */
export async function joinWithInvite(input: {
  readonly subject: string;
  readonly market: string;
  readonly channel: string;
  readonly text: string | undefined;
}): Promise<InviteJoin> {
  try {
    return await spendInvite(input);
  } catch (cause) {
    // Whatever went wrong, they stay where they were and hear the beta decline.
    logFailure("invite accept", cause);
    return { joined: false };
  }
}

async function spendInvite(
  input: Parameters<typeof joinWithInvite>[0]
): Promise<InviteJoin> {
  const { plane, signoffs } = await productionComposition.source.effective();
  const now = Date.now();
  const world = { plane, signoffs, now };
  const joined = await acceptBetaInvite(db, {
    subject: input.subject,
    market: input.market,
    channel: input.channel,
    code: inviteCodeIn(input.text),
    now,
    keyring: ledgerKeyring(),
    running: ownEntry(plane.markets, input.market)?.beta.allowlist ?? [],
    ceiling: closedBeta.placesCeiling,
    refusal: (invite, accepted) =>
      acceptRefusal({
        world,
        invite,
        market: input.market,
        accepted,
        railsOn: railsOpenIn(plane, input.market),
      }),
  });
  if (joined === undefined) {
    return (await windowEndedFor(db, input.subject))
      ? { joined: false, line: "ended" }
      : { joined: false };
  }
  if ("refused" in joined) {
    return {
      joined: false,
      line:
        joined.refused === undefined
          ? undefined
          : refusalLineOf(joined.refused),
    };
  }
  await productionComposition.source.refresh();
  return { joined: true };
}

/**
 * Someone the gate would turn away whose own message just proved a number the founders gave a
 * place from the waitlist (FD2, CBT3 and CBT10): spending it puts them on the market's allowlist,
 * as an invite does, which lets them in where the founders stand, at `internal` (answer (a)), and
 * takes their waitlist row off in the same transaction. The number reaches this only as
 * `senderIsProven` checked it, and only its keyed hash is looked up. Anything else leaves them
 * where they were, so an unaccepted number hears today's line and its waitlist offer.
 */
export async function joinWithGrant(input: {
  readonly subject: string;
  readonly market: string;
  readonly channel: string;
  readonly verifiedPhone: string;
}): Promise<boolean> {
  try {
    const { plane, signoffs } = await productionComposition.source.effective();
    const now = Date.now();
    const world = { plane, signoffs, now };
    const joined = await acceptBetaInvite(db, {
      subject: input.subject,
      market: input.market,
      channel: input.channel,
      numberHash: keyedHash("waitlist", input.verifiedPhone),
      now,
      keyring: ledgerKeyring(),
      running: ownEntry(plane.markets, input.market)?.beta.allowlist ?? [],
      runningSeats: ownEntry(plane.markets, input.market)?.beta.seats ?? {},
      runningTerms: ownEntry(plane.markets, input.market)?.beta.terms ?? {},
      ceiling: closedBeta.placesCeiling,
      // A founders' place is bounded by the file's one ceiling on every place (CBA8); a link's by
      // its market's cap, as before (WD6).
      refusal: (invite, accepted, everywhere) =>
        grantAcceptRefusal({
          world,
          invite,
          market: input.market,
          accepted,
          everywhere: givenByFounders(invite)
            ? { taken: everywhere, ceiling: closedBeta.placesCeiling }
            : undefined,
          railsOn: railsOpenIn(plane, input.market),
        }),
    });
    if (joined === undefined || "refused" in joined) return false;
    await productionComposition.source.refresh();
    return true;
  } catch (cause) {
    logFailure("grant accept", cause);
    return false;
  }
}

/**
 * The market of places alone, where someone new whose own market takes no testers holds a place
 * there the founders gave their proven number (CBA4): their country is still on its list and stands
 * with no hold, and the place is not yet spent, taken back or out of date. Read only: spending it
 * is `joinWithGrant`'s, in that market. Anything else, or a failure to read, is nothing.
 */
export async function seatHomeFor(input: {
  readonly market: string;
  readonly verifiedPhone: string;
}): Promise<string | undefined> {
  try {
    const { plane } = await productionComposition.source.effective();
    const home = homeMarketOf(plane);
    if (home === undefined || !seatHolds(plane, home, input.market)) {
      return undefined;
    }
    const holds = await grantHolds(db, {
      numberHash: keyedHash("waitlist", input.verifiedPhone),
      market: home,
      now: Date.now(),
    });
    return holds ? home : undefined;
  } catch (cause) {
    logFailure("seat lookup", cause);
    return undefined;
  }
}

function fill(text: string, values: Readonly<Record<string, string>>) {
  return Object.entries(values).reduce(
    (filled, [key, value]) => filled.replaceAll(`{{${key}}}`, value),
    text
  );
}

const refusalCopy = {
  "beta.market_not_beta": "marketNotBeta",
  "beta.no_invites_here": "noInvites",
  "beta.cap_reached": "capReached",
  "beta.none_left": "noneLeft",
  "beta.hours_out_of_range": "usage",
  // Only a place from the waitlist is refused this way, and `/invite` never makes one (CBT3).
  "beta.market_closed_to_testers": "marketNotBeta",
  // Only `beta accept`'s placing is refused these ways, and `/invite` never places anyone (CBA4).
  "beta.no_home": "marketNotBeta",
  "beta.not_seatable": "marketNotBeta",
  "beta.no_number_market": "marketNotBeta",
  // A code now counts against the one ceiling on every place too (OBR3).
  "beta.ceiling_reached": "capReached",
  "beta.places_stopped": "marketNotBeta",
  "beta.rails_on": "marketNotBeta",
  "beta.file_refuses": "marketNotBeta",
} as const satisfies Readonly<Record<InviteRefusal, string>>;

/**
 * `/invite` from someone admitted. A founder gets an invite or the reason there is none, a tester
 * whose market hands its testers invites gets one of their own (decision OB2), anyone else one
 * line saying it is for the team, and every other message passes through untouched.
 */
export async function answerInviteCommand(input: {
  readonly door: ChannelDoor;
  readonly message: InboundMessage;
  readonly market: string;
  readonly subject: string;
}) {
  const { door, message, subject } = input;
  const asked = inviteAsked(message.text);
  if (!asked) return undefined;
  const { plane, signoffs } = await productionComposition.source.effective();
  const copy = plane.copy.invites;
  const ctl = {
    market: input.market,
    signal: new AbortController().signal,
    correlationHash: subject,
  };
  const say = (text: string, buttons?: ButtonRows) => async () => {
    await sayAtTheDoor({
      door,
      conversation: message.conversation,
      text,
      key: `invite:${message.eventId}`,
      ctl,
      as: "line",
      buttons,
    });
  };
  // On Telegram the link goes under its own button too, which opens Telegram's own share sheet
  // with the link in it, so it goes to the person it is for in one tap (ON-2, decision KB2). Its
  // words still carry the link, for anywhere else. Opening it themselves would put their own hash on
  // it, so the button shares it rather than opening it.
  const shareable = (link: string) =>
    inviteShareButtons(
      door.shareLink,
      link,
      copy.shareButton,
      fillName(plane, copy.shareText)
    );
  const team = productionComposition.internalSubjects().hashes.has(subject);
  // The founders' team pass for the sign-up page, which opens nothing but its wording (FI6).
  if (team && asked.market === "portal") {
    const origin = publicWebOrigin();
    if (origin === undefined) return say(copy.noPage);
    const pass = await mintTeamPass(Date.now());
    return say(
      fill(copy.teamPass, {
        link: `${origin}/?pass=${encodeURIComponent(pass)}`,
      })
    );
  }
  // A tester in a market that hands its testers invites makes one of their own, for their own
  // market, whatever they named (decision OB2). Anyone else hears that it is for the team.
  const own = !team && invitesEachOf(plane, input.market) > 0;
  if (!team && !own) return say(copy.notFounder);
  const market = own ? input.market : asked.market;
  if (!market || !ownEntry(plane.markets, market)) return say(copy.usage);
  const now = Date.now();
  const hours = inviteHours.usual;
  const world = { plane, signoffs, now };
  const each = invitesEachOf(plane, market);
  const result = await issueBetaInvite(db, {
    market,
    issuedBy: own ? testerIssuer(subject) : `founder:${subject.slice(0, 16)}`,
    hours,
    now,
    keyring: ledgerKeyring(),
    actor: { kind: "user" },
    subject,
    inviterName: await inviterNameOf(message),
    ceiling: closedBeta.placesCeiling,
    refusal: (taken, takenByThem) =>
      issueRefusal({ world, market, taken, hours }) ??
      (own && takenByThem >= each ? "beta.none_left" : undefined),
  });
  if (result.invite === undefined) {
    if (result.refused === "beta.none_left") return say(copy.noneLeft);
    return say(
      fill(copy.refused, {
        market: market.toUpperCase(),
        why: copy[refusalCopy[result.refused]],
      })
    );
  }
  const { code, expiresAt } = result.invite;
  const until = new Date(expiresAt)
    .toISOString()
    .slice(0, 16)
    .replace("T", " ");
  // The sign-up page's own link on every channel where there is a page to open (design 1.10).
  // Without one, a Telegram link opens the bot with the code, and elsewhere the code is sent.
  const page = publicWebOrigin();
  if (page !== undefined) {
    const pageLink = `${page}/i/${code}`;
    return say(
      fill(copy.issuedPortal, {
        market: market.toUpperCase(),
        until,
        link: pageLink,
      }),
      shareable(pageLink)
    );
  }
  const link =
    message.conversation.channel === "telegram"
      ? await door.reachLink?.(ctl).catch(() => undefined)
      : undefined;
  if (link) {
    const startLink = `${link}?start=${code}`;
    return say(
      fill(copy.issuedLink, {
        market: market.toUpperCase(),
        until,
        link: startLink,
      }),
      shareable(startLink)
    );
  }
  return say(
    fill(copy.issuedCode, { market: market.toUpperCase(), until, code })
  );
}

/**
 * An invite's link as one button that opens the channel's own share sheet with it (ON-2): the
 * `?start=` link, or the sign-up page's. The share address is the channel's, from its port (on
 * Telegram, `t.me/share/url`; decision KX2). Undefined where the channel has no share sheet, or the
 * link is not one a button could carry, so the words alone go.
 */
export function inviteShareButtons(
  share: ((link: string, text: string) => string) | undefined,
  link: string,
  label: string,
  text: string
): ButtonRows | undefined {
  if (!share || !link.startsWith("https://")) return undefined;
  const button: Button = { kind: "url", label, value: share(link, text) };
  return buttonIsValid(button) ? [[button]] : undefined;
}

/** At most this many a run: a window's line is never urgent, and the next run takes the rest. */
const noticesPerRun = 50;

/** The day a window ends, on the tester's own clock, in their market's own order. */
function endDay(at: number, zone: string | undefined, market: string) {
  try {
    return new Intl.DateTimeFormat(readsDayFirst(market) ? "en-GB" : "en-US", {
      weekday: "long",
      day: "numeric",
      month: "long",
      timeZone: zone ?? "UTC",
    }).format(at);
  } catch {
    return new Date(at).toISOString().slice(0, 10);
  }
}

/**
 * The beta window's two service lines (decision TV5): a week before a tester's window
 * ends and on its last day, each once, as a report on what they joined, so quiet hours and every
 * other rule for speaking first still hold. This is the only path on which the beta says anything
 * to a tester unasked, and it is shut until a founder opens it: the market must stand at `beta`
 * with `features.betaNotices` on (`noticeRefusal`), so every line it finds due elsewhere is counted
 * as refused and nothing goes. Nothing sends an invite: the founders pass every link on (LB2).
 */
export async function sendBetaNotices(now = Date.now()) {
  const { plane, signoffs } = await productionComposition.source.effective();
  const world = { plane, signoffs, now };
  const rows = await windowsToNotice(db, { now, limit: noticesPerRun });
  const counts = { due: 0, refused: 0, unreached: 0, held: 0, sent: 0 };
  for (const row of rows) {
    const notice = noticeDue(row.window, now);
    if (notice === undefined) continue;
    counts.due += 1;
    if (noticeRefusal({ world, market: row.market }) !== undefined) {
      counts.refused += 1;
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- A run's handful, one at a time.
    const tester = await testerIdentity(db, {
      market: row.market,
      tester: row.tester,
      hashOf: subjectHash,
    });
    const conversationId =
      tester === undefined
        ? undefined
        : // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
          await latestDirectConversationOf(db, tester.userId);
    if (tester === undefined || conversationId === undefined) {
      counts.unreached += 1;
      continue;
    }
    const words = plane.copy.beta;
    const text = fillName(
      plane,
      notice === "soon"
        ? fill(words.windowSoon, {
            date: endDay(windowEndsAt(row.window), tester.timezone, row.market),
          })
        : words.windowLast
    );
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const reached = await reachPerson({
      kind: "report",
      conversationId,
      // Once a window and a line, wherever and however often this runs.
      key: `beta-window:${row.id}:${notice}`,
      text,
      askedForThisTime: false,
    }).catch((cause: unknown) => {
      logFailure("beta notice", cause);
      return undefined;
    });
    // Not now (quiet hours, a busy day): the next run tries again before the window ends.
    if (
      reached === undefined ||
      ("action" in reached && reached.action === "hold")
    ) {
      counts.held += 1;
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    await markWindowNoticed(db, { id: row.id, notice, at: now }).catch(
      (cause: unknown) => {
        logFailure("beta notice mark", cause);
      }
    );
    if ("outcome" in reached && reached.outcome === "sent") counts.sent += 1;
  }
  return counts;
}
