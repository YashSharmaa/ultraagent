/**
 * An appointment booked, moved or cancelled in the person's own account on a provider's site
 * (decision APT9), through round 2's site driver (`core/bookings/sites/driver.ts`, BKR4): the
 * recipe replays with no model in the loop and stops before each press that commits, which goes
 * through `press`, the commit gate bound to this appointment in production (integration request
 * AP-4). Before it runs, the same rules as the partner route: the policy was shown before the yes,
 * and a late cancel or move needs a yes to its fee. After it, the page must prove it. Pure apart
 * from the ports it is given.
 */
import type { Money } from "../ports/booking/offers";
import type { BookingPolicy } from "../ports/booking-partner";
import { proofOfCancelPage } from "../bookings/proof";
import type { Proof } from "../bookings/proof";
import { runSiteFlow } from "../bookings/sites/driver";
import type { SiteOutcome, SiteRun } from "../bookings/sites/driver";
import type { SiteFlowName } from "../bookings/sites/profile";
import { cancelVerdict } from "./policy";
import type { CancelVerdict } from "./policy";
import { proofOfAppointmentPage } from "./proof";
import type { AppointmentAsk } from "./proof";

export interface AppointmentSiteRun extends Omit<SiteRun, "flow" | "binding"> {
  readonly flow: SiteFlowName;
  readonly ask: AppointmentAsk;
  readonly approvalId: string;
  /** The policy lines they were shown before the yes. A book or a move without them never runs. */
  readonly policyShown: readonly string[];
  /** The booking's policy as it stands, for a cancel or a move. */
  readonly policy?: BookingPolicy | undefined;
  readonly now: number;
  readonly acceptedFee?: Money | undefined;
  readonly deposit?: Money | undefined;
  /** The booking's code, for a cancel's proof. */
  readonly code?: string | undefined;
  readonly currency: string;
}

export type AppointmentSiteOutcome =
  | { readonly kind: "proved"; readonly code: string }
  | { readonly kind: "mismatch"; readonly proof: Proof }
  | { readonly kind: "unclear"; readonly reason: string }
  | { readonly kind: "policy_not_shown" }
  | { readonly kind: "fee_needs_yes"; readonly verdict: CancelVerdict }
  /** The site's own outcome when nothing was pressed or it stopped: slot gone, a deposit, a handover. */
  | {
      readonly kind: "stopped";
      readonly site: Exclude<SiteOutcome, { kind: "pressed" }>;
    };

export async function runAppointmentSite(
  run: AppointmentSiteRun
): Promise<AppointmentSiteOutcome> {
  if (run.flow !== "cancel" && run.policyShown.length === 0) {
    return { kind: "policy_not_shown" };
  }
  if (run.flow !== "book" && run.policy) {
    const verdict = cancelVerdict(
      run.policy,
      run.now,
      run.flow === "change" ? "change" : "cancel"
    );
    const covered =
      verdict.kind === "free" ||
      (verdict.kind === "fee" &&
        run.acceptedFee !== undefined &&
        run.acceptedFee.currency === verdict.fee.currency &&
        verdict.fee.amountMinor <= run.acceptedFee.amountMinor);
    if (!covered) return { kind: "fee_needs_yes", verdict };
  }
  const site = await runSiteFlow(
    {
      ...run,
      binding: {
        action: run.flow,
        venueName: run.ask.placeName,
        at: run.ask.at,
        partySize: 1,
        deposit: run.deposit,
        approvalId: run.approvalId,
      },
    },
    run.currency
  );
  if (site.kind === "press_lost")
    return { kind: "unclear", reason: "press_lost" };
  if (site.kind !== "pressed") return { kind: "stopped", site };
  const proof =
    run.flow === "cancel"
      ? run.code === undefined
        ? ({ kind: "unproved", reason: "no_code" } as const)
        : proofOfCancelPage(run.code, site.page.text)
      : proofOfAppointmentPage(run.ask, site.page.text, run.profile.proof);
  switch (proof.kind) {
    case "proved":
      return { kind: "proved", code: proof.code };
    case "mismatch":
      return { kind: "mismatch", proof };
    default:
      return {
        kind: "unclear",
        reason: proof.reason,
      };
  }
}
