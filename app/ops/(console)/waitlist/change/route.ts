import { NextResponse } from "next/server";
import { ledgerKeyring } from "@app/_lib/ledger-keyring";
import { cameFromOurOwnPage, readFormPost } from "@app/_lib/public-form";
import { closedBeta, waitlistInvite } from "@config/settings";
import { inviteHours } from "@core/beta/invite";
import { consoleActorOf } from "@core/control-plane/registry/types";
import { domainOfEmail } from "@core/portal/form";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import { getInstallationSecrets } from "@db/services/installation-secrets";
import {
  blockWaitlistDomain,
  blockWaitlistLead,
  inviteWaitlistLead,
  leadHashOfRef,
  leaveWaitlistLead,
  listWaitlistLeads,
  openLeadEmail,
  unblockWaitlistDomain,
  unblockWaitlistLead,
} from "@db/services/waitlist-leads";
import type {
  LeadBlockRefusal,
  LeadInviteRefusal,
} from "@db/services/waitlist-leads";
import {
  isFounderFormToken,
  waitlistChanges,
} from "@shared/identity/founder-access";
import type { WaitlistChange } from "@shared/identity/founder-access";
import { operatorToken } from "@shared/identity/operator-access";
import { readConsoleFounder } from "../../_lib/founder";
import { sealNotice } from "../../_lib/notice";
import type { Notice } from "../../_lib/notice";

/**
 * A founder's change to the landing site's list, from `/ops/waitlist`'s pop-up and its blocked
 * domains panel (WLM35, WLA7 to WLA9): invite a lead, take one off, block or unblock one, or block
 * or unblock an email domain. POST alone, and the console's second route that changes anything but
 * a sign-in, with the prompt registry's own checks in the same order, each failing closed: the
 * console exists; the post came from our own origin; the operator's sitting; the form; a founder
 * signed in to this sitting; the form's token, drawn for this sitting, founder, artifact and change
 * (a lead's, `waitlist-lead/<l-ref>`, or the domains', `waitlist-domains`); the ledger's keys, so the
 * change names the founder on it. Each change is the function `pnpm ctl beta waitlist` calls, with
 * the founder's console name as its actor: `inviteWaitlistLead`, the lead's own single-use link with
 * no market (WLA1); `leaveWaitlistLead`; `blockWaitlistLead` and `unblockWaitlistLead` (WLA8);
 * `blockWaitlistDomain` and `unblockWaitlistDomain` (WLA9). A domain blocked from a lead's row is
 * read here from that lead's own email, never from the form. The answer is always the page again,
 * with what came of it sealed into its address, a refusal and a failure included. Nothing here writes
 * an address, a name, a code, a link or a domain anywhere.
 */

/** The largest form the pop-up sends: a reference or a domain, the hours, a reason and its token. */
const largestChangeBytes = 8 * 1024;

const leadRefPattern = /^l-[a-f0-9]{4,32}$/u;

/** A domain as typed: at most a hostname's length, the service reads whether it is one (WLA9). */
const mostDomain = 253;

/** The artifact a typed domain's change is drawn for: the page's blocked domains together. */
const domainsArtifact = "waitlist-domains";

type Outcome = Omit<Notice, "artifact" | "at">;

/** The rule's own words for each refusal, as the console says them. */
const refusalWords = {
  "lead.unknown": "Nobody on the list is that reference now.",
  "lead.blocked":
    "They are blocked, by their own entry or their email's domain.",
  "lead.not_blocked": "They are not blocked.",
  "lead.invited": "Their invite went already, and its link is still open.",
  "lead.due": "Their invite is already on its way.",
  "lead.spent": "Their link gave them a place: they're in.",
  "beta.hours_out_of_range": `An invite lasts a whole number of hours from 1 to ${String(inviteHours.most)}.`,
  "beta.ceiling_reached": `Every place the file allows is taken or held by an open link: ${String(closedBeta.placesCeiling)} in every market together.`,
  "domain.invalid":
    "That is not a domain: type one like example.com, with no @.",
  "domain.suffix":
    "That is an ending many organisations share, as com.au is: type one organisation's own domain.",
  "domain.personal":
    "That is a personal-mail domain, which is never blocked whole: block the entry instead.",
  "domain.blocked": "That domain is blocked already.",
  "domain.unknown": "That domain is not blocked.",
} as const satisfies Readonly<
  Record<LeadInviteRefusal | LeadBlockRefusal, string>
>;

/** What the console says where a lead's email will not open, so its domain cannot be read (WLA34). */
const unopenedWords =
  "Their email will not open under the server's key, so its domain cannot be read: block the entry instead.";

/** What the console says where the change broke before it was written (WLM38's Low). */
const brokeWords =
  "Something broke on the server before the change was written. Nothing was sent.";

function seeOther(location: string) {
  return new NextResponse(null, { status: 303, headers: { location } });
}

/**
 * Back to the waitlist page, with what came of it, sealed for this sitting alone: a lead's change
 * by its reference, a typed domain's with none, so the address carries no domain.
 */
function backTo(
  ref: string | undefined,
  sitting: string,
  now: number,
  outcome: Outcome
): NextResponse {
  const sealed = sealNotice(
    {
      ...outcome,
      artifact: ref === undefined ? domainsArtifact : `waitlist-lead/${ref}`,
      at: now,
    },
    sitting
  );
  const query =
    sealed === undefined
      ? ""
      : ref === undefined
        ? `?notice=${sealed}`
        : `?lead=${ref}&notice=${sealed}`;
  return seeOther(`/ops/waitlist${query}`);
}

const changeOf = (value: string | null) =>
  waitlistChanges.find((change) => change === value);

/** The hours asked, or the usual ones where none were sent; anything else is refused below. */
const hoursOf = (value: string | null) => {
  if (value === null || value.trim() === "") return waitlistInvite.usualHours;
  // Any whole number reads, so one out of range is refused in the rule's own words.
  return /^\d{1,4}$/u.test(value.trim()) ? Number(value.trim()) : undefined;
};

const refused = (why: LeadInviteRefusal | LeadBlockRefusal): Outcome => ({
  outcome: "refused",
  lines: [refusalWords[why]],
});

/**
 * What a form names: a lead by its reference, for every lead's change and a domain blocked from a
 * lead's row; or a domain typed on the page, for a domain's change with no lead.
 */
function targetOf(change: WaitlistChange, form: URLSearchParams) {
  const ref = form.get("lead");
  if (ref !== null) {
    return leadRefPattern.test(ref) && change !== "unblock-domain"
      ? ({ kind: "lead", ref } as const)
      : undefined;
  }
  const domain =
    form.get("domain")?.trim().toLowerCase().replace(/^@/u, "") ?? "";
  return (change === "block-domain" || change === "unblock-domain") &&
    domain !== "" &&
    domain.length <= mostDomain
    ? ({ kind: "domain", domain } as const)
    : undefined;
}

export async function POST(request: Request) {
  if (!operatorToken()) return new NextResponse(null, { status: 404 });
  if (!cameFromOurOwnPage(request, true)) {
    return new NextResponse(null, { status: 403 });
  }
  const now = Date.now();
  const signedIn = await readConsoleFounder(now);
  if (signedIn === undefined) return seeOther("/ops/login");
  const { sitting, founder } = signedIn;
  const form = await readFormPost(request, largestChangeBytes);
  const change = changeOf(form?.get("intent") ?? null);
  const target =
    form === undefined || change === undefined
      ? undefined
      : targetOf(change, form);
  if (form === undefined || change === undefined || target === undefined) {
    return new NextResponse(null, { status: 400 });
  }
  const ref = target.kind === "lead" ? target.ref : undefined;
  if (founder === undefined) {
    return backTo(ref, sitting.id, now, { outcome: "signin", lines: [] });
  }
  if (
    !isFounderFormToken(form.get("csrf"), {
      sitting: sitting.id,
      founder: founder.founder,
      artifactId: ref === undefined ? domainsArtifact : `waitlist-lead/${ref}`,
      change,
    })
  ) {
    return new NextResponse(null, { status: 403 });
  }
  const keyring = ledgerKeyring();
  if (!keyring) {
    return backTo(ref, sitting.id, now, {
      outcome: "refused",
      lines: [
        "The ledger's keys are not on this server, so no change could name you on it. Nothing was changed.",
      ],
    });
  }
  // Asked of the founder as the command asks it; the ledger keeps the change's own code.
  if ((form.get("reason") ?? "").trim() === "") {
    return new NextResponse(null, { status: 400 });
  }
  const hours = hoursOf(form.get("hours"));
  if (change === "invite" && hours === undefined) {
    return new NextResponse(null, { status: 400 });
  }
  const by = consoleActorOf(founder.founder);
  try {
    if (target.kind === "domain") {
      if (change === "unblock-domain") {
        const done = await unblockWaitlistDomain(db, {
          domain: target.domain,
          by,
          now,
          keyring,
        });
        return backTo(
          undefined,
          sitting.id,
          now,
          done.outcome === "refused"
            ? refused(done.refused)
            : { outcome: "domain_unblocked", lines: [] }
        );
      }
      const { secretEncryptionKey } = await getInstallationSecrets();
      const done = await blockWaitlistDomain(db, {
        domain: target.domain,
        by,
        now,
        keyring,
        secretEncryptionKey,
        personal: waitlistInvite.personalDomains,
      });
      return backTo(
        undefined,
        sitting.id,
        now,
        done.outcome === "refused"
          ? refused(done.refused)
          : { outcome: "domain_blocked", lines: takenBackLines(done.takenBack) }
      );
    }
    // A domain's unblock names a domain, never a lead, as `targetOf` holds; said again for the type.
    if (change === "unblock-domain") {
      return new NextResponse(null, { status: 400 });
    }
    const leadRef = target.ref;
    const leadHash = await leadHashOfRef(db, leadRef);
    if (leadHash === undefined) {
      return backTo(leadRef, sitting.id, now, refused("lead.unknown"));
    }
    const outcome = await leadChange(change, {
      leadHash,
      by,
      now,
      keyring,
      hours: hours ?? waitlistInvite.usualHours,
    });
    return backTo(leadRef, sitting.id, now, outcome);
  } catch (cause) {
    console.error(`[ops] waitlist change: ${errorTagOf(cause)}`);
    // Every change is one transaction, so a throw leaves nothing of it (WLM38's Low).
    return backTo(ref, sitting.id, now, {
      outcome: "refused",
      lines: [brokeWords],
    });
  }
}

/** How many leads a domain's block took an open link or unspent place back from, in words. */
function takenBackLines(takenBack: number) {
  if (takenBack === 0) return [];
  return [
    takenBack === 1
      ? "One lead at it had an open link or a place not yet used, taken back now."
      : `${String(takenBack)} leads at it had an open link or a place not yet used, taken back now.`,
  ];
}

/** One lead's change, by the function the command calls, and what it came to. */
async function leadChange(
  change: Exclude<WaitlistChange, "unblock-domain">,
  input: {
    readonly leadHash: string;
    readonly by: string;
    readonly now: number;
    readonly keyring: NonNullable<ReturnType<typeof ledgerKeyring>>;
    readonly hours: number;
  }
): Promise<Outcome> {
  const { leadHash, by, now, keyring } = input;
  switch (change) {
    case "remove": {
      const removed = await leaveWaitlistLead(db, {
        leadHash,
        now,
        keyring,
        by,
      });
      return removed
        ? { outcome: "removed", lines: [] }
        : refused("lead.unknown");
    }
    case "block": {
      const done = await blockWaitlistLead(db, { leadHash, by, now, keyring });
      return done.outcome === "refused"
        ? refused(done.refused)
        : { outcome: "blocked", lines: [] };
    }
    case "unblock": {
      const done = await unblockWaitlistLead(db, {
        leadHash,
        by,
        now,
        keyring,
      });
      return done.outcome === "refused"
        ? refused(done.refused)
        : { outcome: "unblocked", lines: [] };
    }
    case "block-domain": {
      // The domain is the lead's own email's, read here, never one the row's form carried.
      const { secretEncryptionKey } = await getInstallationSecrets();
      const row = (await listWaitlistLeads(db)).find(
        (lead) => lead.leadHash === leadHash
      );
      if (row === undefined) return refused("lead.unknown");
      // A seal that will not open under this key is a refusal in words, not a break (WLA34).
      let email: string;
      try {
        email = openLeadEmail(row, secretEncryptionKey);
      } catch {
        return { outcome: "refused", lines: [unopenedWords] };
      }
      const domain = domainOfEmail(email);
      if (domain === undefined) return refused("domain.invalid");
      const done = await blockWaitlistDomain(db, {
        domain,
        by,
        now,
        keyring,
        secretEncryptionKey,
        personal: waitlistInvite.personalDomains,
      });
      return done.outcome === "refused"
        ? refused(done.refused)
        : { outcome: "domain_blocked", lines: takenBackLines(done.takenBack) };
    }
    case "invite": {
      // The invite (WLA1), named, so a change added to the list fails the type check below rather
      // than reading as an invite (WLA35).
      const { secretEncryptionKey } = await getInstallationSecrets();
      const done = await inviteWaitlistLead(db, {
        leadHash,
        hours: input.hours,
        by,
        ceiling: closedBeta.placesCeiling,
        now,
        secretEncryptionKey,
        keyring,
      });
      return done.outcome === "refused"
        ? refused(done.refused)
        : { outcome: done.outcome, lines: [] };
    }
    default: {
      const unknown: never = change;
      throw new Error(`No such waitlist change: ${String(unknown)}`);
    }
  }
}
