/**
 * Hands the browser to the person for what only they should do, and waits for it back (decision
 * BW11). The model names a reason and the site;
 * the page has to bear both out. Then, in the approval, the browser is held past its idle reaper
 * and given to the person, so the adapter refuses the agent and `ownedBrowser` refuses it too,
 * and the call waits on its approval, which makes no calls at all: three stops. The link goes
 * from server code when the approval opens (`agent/lib/live/offer.ts`), so no token or address
 * ever reaches this tool or the model. The ending answers the approval: a hand-back approves it
 * and this takes the browser back; any other ending denies it with the fixed note as its reason.
 * What comes back is the fixed template in `core/browser/handoff.ts` (decision BWC4).
 *
 * It is an approval and not a workflow tool's `ctx.ask`, because a workflow step runs in a bundle
 * of its own, which cannot reach a browser held in this process's memory in development.
 */
import { registeredTool } from "../lib/tool-results";
import type { ApprovalPolicy } from "eve/tools/approval";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { hostOfAddress, siteOf } from "@core/browser/domains";
import {
  handoffAllowed,
  handoffSummary,
  handoffTimers,
  reasonShown,
  timersFor,
} from "@core/browser/handoff";
import { handoffReasons } from "@core/ports/browser-live";
import { db } from "@db";
import { browserHeldByPerson, setBrowserHolder } from "@db/services/browsers";
import { latestLiveHandoffOf } from "@db/services/live-handoffs";
import { publicOrigin } from "@shared/environment/origin";
import {
  browserWork,
  handedBrowser,
  resumeAfterAsking,
  updateRun,
} from "../lib/session";
import { viewOf } from "../lib/reading";
import { keepSignIn } from "../lib/signin";

const inputSchema = z.object({
  session_id: z.string().min(1),
  /** The site the page is on, as browser_snapshot showed its address. */
  site: z.string().min(1).max(300),
  /** What only they should do, as the page shows it. */
  reason: z.enum(handoffReasons),
});

type HandInput = z.infer<typeof inputSchema>;

/**
 * Checks the page, the site and the market, then gives it to them and asks. A site or market
 * that does not hand over is refused here with what to tell them instead, and nothing is held.
 */
const handGate: ApprovalPolicy<HandInput> = async (context) => {
  const input = context.toolInput;
  if (!input) return "user-approval";
  try {
    const { port, ctl, scope } = await handedBrowser(context, input.session_id);
    // The framework asks this again while the call waits on its answer. Already handed over,
    // it changes nothing and asks nothing new (the answer decides).
    if (await browserHeldByPerson(scope, input.session_id)) {
      return "user-approval";
    }
    const page = await port.observe(input.session_id, ctl);
    const site = siteOf(hostOfAddress(page.url) ?? "");
    if (siteOf(input.site) !== site) {
      return {
        type: "denied",
        reason: `The page is on ${site}, so say ${site}. Nothing was handed over.`,
      };
    }
    if (!reasonShown(input.reason, page)) {
      return {
        type: "denied",
        reason: `outcome: not_offered. The page does not show that (${input.reason.replace("_", " ")}), so nothing was handed over. Read it again with browser_snapshot.`,
      };
    }
    const { plane } = await productionComposition.source.effective();
    const verdict = handoffAllowed(
      { plane, now: Date.now() },
      ctl.market,
      page.url,
      input.reason
    );
    // The live view's link has to open on their phone, and with no address of ours that does,
    // nothing is handed over: they get the site's own link instead (decision LK6).
    if (verdict.kind !== "live" || publicOrigin() === undefined) {
      return {
        type: "denied",
        reason: `outcome: not_offered. This is not handed over here. Report that this step needs them on the site itself, at ${new URL(page.url).origin}, and stop.`,
      };
    }
    const market = plane.markets[ctl.market];
    const timers = market ? timersFor(market) : handoffTimers;
    await port.hold(
      input.session_id,
      Date.now() + timers.linkMs + timers.sessionMs + timers.extensionMs,
      ctl
    );
    await port.control(input.session_id, "person", ctl);
    // Where the person takes it is theirs: no act of the worker's is in transit past this (BW51).
    updateRun(input.session_id, (run) => ({ ...run, transit: undefined }));
    await setBrowserHolder(input.session_id, "person");
  } catch {
    return {
      type: "denied",
      reason: "The page could not be read, so nothing was handed over.",
    };
  }
  return "user-approval";
};

export default registeredTool("tool/hand-to-person", {
  inputSchema,
  approval: {
    request: handGate,
    // Never shown as words: the question opens a link (`agent/lib/live/offer.ts`).
    prompt: ({ input }) => siteOf(input.site),
  },
  execute: (input, context) =>
    browserWork(async () => {
      const { port, ctl, scope } = await handedBrowser(
        context,
        input.session_id
      );
      await port.control(input.session_id, "agent", ctl);
      await setBrowserHolder(input.session_id, "agent");
      resumeAfterAsking(input.session_id);
      const row = await latestLiveHandoffOf(db, input.session_id);
      // A watch they took over was theirs from the take-over, not from when watching began (SW3).
      const heldFrom = row?.takenAt ?? row?.openedAt;
      const heldMs = heldFrom
        ? (row?.settledAt?.getTime() ?? Date.now()) - heldFrom.getTime()
        : 0;
      if (row?.personCommitted === true) {
        updateRun(input.session_id, (run) => ({
          ...run,
          personCommitted: true,
        }));
      }
      const page = await port
        .observe(input.session_id, ctl)
        .catch(() => undefined);
      const { plane } = await productionComposition.source.effective();
      const verdict = page
        ? handoffAllowed(
            { plane, now: Date.now() },
            ctl.market,
            page.url,
            input.reason
          )
        : undefined;
      if (
        row?.keepSignedIn === true &&
        page &&
        verdict?.kind === "live" &&
        verdict.keepSignedIn
      ) {
        await keepSignIn({
          port,
          ctl,
          scope,
          sessionId: input.session_id,
          pageUrl: page.url,
        });
      }
      // The page's title only as the screen handed it on (BW43): the page they handed back is read
      // through the screen like any other before a word of it reaches the worker.
      const shownTitle =
        page === undefined
          ? undefined
          : (await viewOf(context, page, input.session_id, { read: true }))
              .title.value;
      const summary = handoffSummary({
        outcome: "handed_back",
        reason: input.reason,
        pageUrl: page?.url ?? `https://${siteOf(input.site)}/`,
        heldMs,
        page:
          page === undefined || shownTitle === undefined
            ? undefined
            : { ...page, title: shownTitle },
        filled: row?.fieldsFilled,
        pressed:
          row?.personCommitted === true
            ? { label: "a button that commits", origin: "" }
            : null,
      });
      // Where logged-in steps may not follow, the agent does not carry on signed in (plan 3.15).
      return verdict?.kind === "live" && !verdict.agentContinues
        ? {
            ...summary,
            note: "They are signed in now, and this market does not let you carry on signed in. Report that the rest is theirs to finish, and do nothing more on this site.",
          }
        : summary;
    }),
});
