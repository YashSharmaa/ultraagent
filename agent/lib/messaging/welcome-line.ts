/**
 * Where the beta stands for someone, in the welcome's first line (decision OB2), for whichever way in
 * says it: Telegram's welcome after its consent tap, and the first bubble on a channel with no consent
 * step, where there is no welcome after a tap to say it (decision LM11). A tester whose invite has a
 * window hears how many days it runs (decision TV4).
 */
import { productionComposition } from "@compose/production";
import { invitesLeft, testerIssuer } from "@core/beta/invite";
import { marketStanding } from "@core/compliance/ladder";
import { ownEntry } from "@core/control-plane/decide";
import { foundersOnly } from "@core/control-plane/everything";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { inviteCounts, windowOfTester } from "@db/services/beta";
import { isFounder } from "@agent/lib/founders";
import { logFailure } from "./trace";

/**
 * How many invites this person could hand out now (decision OB2), for the welcome: the team's are
 * what the cap has room for, a tester's what is left of their own. Nought where it cannot be read.
 */
async function invitesLeftFor(input: {
  readonly market: string;
  readonly subject: string;
}) {
  try {
    const { plane, signoffs } = await productionComposition.source.effective();
    const now = Date.now();
    const team = productionComposition
      .internalSubjects()
      .hashes.has(input.subject);
    const counts = await inviteCounts(db, {
      market: input.market,
      issuedBy: testerIssuer(input.subject),
      now,
    });
    return invitesLeft({
      world: { plane, signoffs, now },
      market: input.market,
      taken: counts.taken,
      takenByThem: counts.takenByThem,
      team,
    });
  } catch (cause) {
    logFailure("invites left", cause);
    return 0;
  }
}

/**
 * Where the beta stands for them, in the welcome's first line: in a market at `beta`, the invites
 * they hold, which is exactly what `/invite` would give them; at `internal`, the founders' own, a
 * short welcome with no count, since invites only exist for a market at beta (OB-8);
 * once a market is live, a plain welcome. A closed-beta tester at `internal` is counted with the
 * founders (FD1's overlay turns `usageCounts` on there, CBT1), so they hear the usage notice too;
 * the founders, who decided it, do not (SYN1).
 */
export async function welcomeLine(input: {
  readonly market: string;
  readonly subject: string;
}) {
  const { plane, signoffs } = await productionComposition.source.effective();
  const words = plane.copy.onboarding;
  const status = marketStanding(
    { plane, signoffs, now: Date.now() },
    input.market
  ).status;
  if (status !== "beta" && status !== "internal") {
    return fillName(plane, words.welcomeLive);
  }
  const left = status === "beta" ? await invitesLeftFor(input) : 0;
  const line =
    left === 0
      ? words.welcomeBeta
      : left === 1
        ? words.welcomeBetaInvite
        : words.welcomeBetaInvites;
  const counted = fillName(plane, line).replaceAll("{{count}}", String(left));
  // Before anything of theirs is counted, they hear that it is (beta gate F4, decision KB4): where
  // the market counts usage, its notice goes in the first line they get once they are in.
  const notice = plane.copy.beta.usageNotice;
  const said =
    ownEntry(plane.markets, input.market)?.features.usageCounts === true &&
    notice !== undefined &&
    !foundersOnly(status, () => founder(input.subject))
      ? `${counted} ${fillName(plane, notice)}`
      : counted;
  if (status !== "beta") return said;
  // A tester whose invite has a window hears how long it runs, so "time-limited" is honest from
  // the first minute (decision TV4). One that cannot be read says nothing more.
  const window = await windowOfTester(db, input.subject).catch(
    (cause: unknown) => {
      logFailure("beta window", cause);
      return undefined;
    }
  );
  return window === undefined
    ? said
    : `${said} ${fillName(plane, plane.copy.beta.windowWelcome).replaceAll("{{days}}", String(window.days))}`;
}

/** Whether they are a founder; a list that cannot be read is no, so a tester still hears the notice. */
function founder(subject: string) {
  try {
    return isFounder(subject);
  } catch (cause) {
    logFailure("founders list", cause);
    return false;
  }
}
