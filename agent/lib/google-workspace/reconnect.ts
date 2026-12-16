/**
 * The reconnect line, inside the one reply (decisions GPU13 to GPU18; the founder, 2026-11-24). Google
 * gives an app a 7-day sign-in while it is in Testing, after which every read fails until they
 * connect again; once the app is published, `googleTesting.publishedAt` records when (CBT13), so only
 * a grant made before that moment still runs out at its 7 days. Nothing speaks first about it any more: each
 * message of ours costs, so the reply that needs Google says so in one short line with a fresh link,
 * inside that same reply (one outbound per inbound, ONR1). Once a consent window while a pre-publish
 * grant runs out within a day (a grant made after publishing never hears it); on every turn that
 * needs it once a grant has really lapsed, whenever it was made, since nothing works until they
 * reconnect. Never in a group room, which everyone reads (GR4): there the lapsed words stay as they
 * were. With no address a phone can open, no line, and the code fails closed. While an
 * errand of theirs waits on a reply, the same one line says whose answer the lapse would cost them
 * (ae-r2, AE61), and their watches parked meanwhile wake once the account is back (AE60).
 */
import type { SessionContext } from "eve/context";
import controlPlane from "@config/control-plane";
import { googleTesting } from "@config/settings";
import type { ConnectorProvider } from "@core/ports/connector";
import { errandAwaited } from "@core/monitors/errand";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { accountNameOf, listConnectorAccounts } from "@db/services/connectors";
import { reserveOutboundMessage } from "@db/services/messaging";
import { openErrandWatchOf } from "@db/services/monitors";
import { claimReplyTold } from "@db/services/reconnect";
import { turnAttributes } from "../messaging/attributes";
import { sendOwed } from "../messaging/delivery";
import { oneReplyIn } from "../messaging/one-reply";
import { logFailure, traceMetric } from "../messaging/trace";
import { renewLinkFor } from "./connect";

type SessionAuth = SessionContext["session"]["auth"];

const hourMs = 60 * 60_000;

export type ReconnectState = "soon" | "lapsed";

/** How the line went, counted: in the reply, alone as the turn settled, or why not. */
type LineOutcome = "rode" | "alone" | "no_address" | "group" | "already_told";

/** `Google`, or `Google (work)` for a further account (WA3), as the heads-up named it. */
function providerShown(provider: ConnectorProvider, account: string) {
  const name = controlPlane.copy.connect.providers[provider];
  return account === "primary" ? name : `${name} (${account})`;
}

/**
 * Who their oldest open errand in Gmail waits on, for the line to name (ae-r2, AE61): the same one
 * line, saying what a lapse would cost them. Undefined when none is open or it names nobody.
 */
async function awaitedOn(userId: string) {
  const watch = await openErrandWatchOf(db, { userId }).catch(
    (cause: unknown) => {
      logFailure("reconnect line", cause);
      return undefined;
    }
  );
  if (watch === undefined) return undefined;
  const { target } = watch;
  return target.kind === "reply" && target.errand !== undefined
    ? errandAwaited({ ...target, errand: target.errand }, watch.state)
    : undefined;
}

/**
 * The latest consent that runs out within `warnWithinHours` of `now`: inside the window, and given
 * strictly before the app was published, since a grant made after that never ends on day 7 (CBT13).
 */
function soonBefore(now: number) {
  const windowEdge =
    now -
    (googleTesting.grantDays * 24 - googleTesting.warnWithinHours) * hourMs;
  const published =
    googleTesting.publishedAt === undefined
      ? Number.POSITIVE_INFINITY
      : Date.parse(googleTesting.publishedAt);
  // Fails closed: a publish moment that does not read as a time leaves no grant before it.
  const beforePublish = Number.isNaN(published)
    ? Number.NEGATIVE_INFINITY
    : published - 1;
  return new Date(Math.max(0, Math.min(windowEdge, beforePublish)));
}

/**
 * Put the line in this turn's reply, for one of their accounts at `provider`: `soon` after a call
 * that worked, `lapsed` after one that could not run. Undefined where no line is owed at all (not
 * Google, no turn, nothing runs out soon, or a grant made after publishing, which never runs out at
 * day 7); otherwise how it went.
 * Never throws: a line that cannot go leaves the reply as it was.
 */
export async function reconnectLine(input: {
  readonly auth: SessionAuth;
  readonly userId: string;
  readonly provider: ConnectorProvider;
  readonly state: ReconnectState;
  /** The account the call used, by their name for it; left out, the one they prefer. */
  readonly account?: string | undefined;
}): Promise<LineOutcome | undefined> {
  if (input.provider !== "google") return undefined;
  const turn = turnAttributes(input.auth);
  if (!turn) return undefined;
  try {
    const theirs = await listConnectorAccounts(input.userId, input.provider);
    const named =
      input.account === undefined ? undefined : accountNameOf(input.account);
    const row =
      named === undefined
        ? theirs[0]
        : theirs.find(({ account }) => account === named);
    if (!row) return undefined;
    const label = { state: input.state, market: turn.market };
    // A personal link never goes into a room (GR4).
    if (turn.inGroup === true) {
      if (input.state === "lapsed") {
        traceMetric("connect.reconnect_line", 1, {
          ...label,
          outcome: "group",
        });
      }
      return input.state === "lapsed" ? "group" : undefined;
    }
    if (input.state === "soon") {
      if (row.status !== "active") return undefined;
      // Once a consent window, claimed before the link is made, so two turns at once say it once.
      const told = await claimReplyTold({
        userId: input.userId,
        provider: input.provider,
        account: row.account,
        agreedBefore: soonBefore(Date.now()),
        at: new Date(),
      });
      if (!told) return undefined;
    }
    const link = await renewLinkFor({
      userId: input.userId,
      provider: input.provider,
      account: row.account,
      abilities: row.abilities,
      subjectHash: turn.subjectHash,
      market: turn.market,
    });
    if (!link) {
      traceMetric("connect.reconnect_line", 1, {
        ...label,
        outcome: "no_address",
      });
      return "no_address";
    }
    const who = await awaitedOn(input.userId);
    const lines = controlPlane.copy.connect.reconnectLine;
    const words =
      who === undefined
        ? lines[input.state]
        : input.state === "soon"
          ? lines.soonErrand
          : lines.lapsedErrand;
    const line = fillName(controlPlane, words)
      .replaceAll("{{provider}}", providerShown(input.provider, row.account))
      .replaceAll("{{who}}", who ?? "")
      .replaceAll("{{url}}", link.url);
    // With what Google's unverified screen asks, as every link to it says (OB-4).
    const warning = fillName(
      controlPlane,
      controlPlane.copy.connect.googleUnverified
    );
    const text = `${line}\n${warning}`;
    // Once a turn for each account, whatever and however often it calls.
    const key = `${turn.turnKey}:reconnect:${input.provider}:${row.account}`;
    const reserved = await reserveOutboundMessage(db, {
      conversationId: turn.conversationId,
      channel: turn.channel,
      idempotencyKey: key,
      turnKey: turn.turnKey,
      body: text,
    });
    if (reserved === undefined) return "already_told";
    const rides = oneReplyIn(turn.market);
    const sent = await sendOwed({
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      market: turn.market,
      subjectHash: turn.subjectHash,
      turnKey: turn.turnKey,
      key,
      reserved,
      body: text,
      bubbles: [text],
      threadTo: turn.threadTo,
      // In the turn's one answer, after it, and alone as the turn settles if nothing carries it
      // (RBC5); where one reply does not hold, its own message.
      ride: rides ? "turn" : undefined,
      place: "after",
    });
    if (sent !== "landed" && sent !== "deferred") return undefined;
    const outcome = rides ? "rode" : "alone";
    traceMetric("connect.reconnect_line", 1, { ...label, outcome });
    return outcome;
  } catch (cause) {
    logFailure("reconnect line", cause);
    return undefined;
  }
}
