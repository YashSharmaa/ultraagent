import Link from "next/link";
import type { ReactNode } from "react";
import { readRunningPlane } from "@app/_lib/running-plane";
import { closedBeta, waitlistInvite } from "@config/settings";
import { leadGrantRefusal } from "@core/beta/invite";
import { ownEntry, railsOpenIn } from "@core/control-plane/decide";
import { domainOfEmail, isUnderDomain } from "@core/portal/form";
import { db } from "@db";
import { placesEverywhere } from "@db/services/beta";
import { getInstallationSecrets } from "@db/services/installation-secrets";
import {
  leadBlocked,
  leadInviteState,
  leadRef,
  listBlockedDomains,
  listKeptLeadBlocks,
  listWaitlistLeads,
  maskedLeadEmail,
} from "@db/services/waitlist-leads";
import { Alert, AlertDescription } from "@web/components/ui/alert";
import { buttonVariants } from "@web/components/ui/button";
import { Input } from "@web/components/ui/input";
import { Label } from "@web/components/ui/label";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@web/components/ui/table";
import { founderFormTokenOf } from "@shared/identity/founder-access";
import type { WaitlistChange } from "@shared/identity/founder-access";
import { OperatorFrame } from "../_components/frame";
import { NothingHere } from "../_components/cells";
import { Choices, Filters } from "../_components/filters";
import { queryText } from "../_lib/query";
import { openOperatorView } from "../_lib/view";
import { readConsoleFounder } from "../_lib/founder";
import { openNotice } from "../_lib/notice";
import type { Notice } from "../_lib/notice";

/** The most rows the page shows. */
const shownRows = 200;

/** The page's filters, by the address (WLA11). */
const views = [
  { show: "all", label: "All" },
  { show: "open", label: "Not invited" },
  { show: "invited", label: "Invited" },
  { show: "blocked", label: "Blocked" },
  { show: "work", label: "Work email" },
  { show: "personal", label: "Personal email" },
] as const;

/** The artifact a typed domain's change is drawn for: the page's blocked domains together. */
const domainsArtifact = "waitlist-domains";

type InviteState = ReturnType<typeof leadInviteState>;
type Blocked = ReturnType<typeof leadBlocked>;
/** A change a lead's own pop-up asks for: unblocking a domain is the panel's alone. */
type LeadChange = Exclude<WaitlistChange, "unblock-domain">;

/**
 * Where a lead's link can give a place now, by country name (WLA7), and why no new link can be
 * made, where none can: no country takes testers, or the ceiling has no room.
 */
interface Inviting {
  readonly countries: readonly string[];
  readonly why: string | undefined;
}

const dayOf = (date: Date) => date.toISOString().slice(0, 10);

function Day({ at }: { readonly at: Date }) {
  return (
    <time className="whitespace-nowrap" dateTime={dayOf(at)}>
      {dayOf(at)}
    </time>
  );
}

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

/** A country by its English name, from the plane's own code: "Australia" for `AU`. */
function countryName(code: string) {
  try {
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * Where a lead's link can give a place now (WLA2, WLA7, WLA31): each market of the running plane
 * that takes its own testers (`leadGrantRefusal`: standing at `internal` or `beta` with no hold,
 * its places not stopped, no rail that moves money open), read per market, never folded into its
 * country. A country is named where its own market takes testers, with "except" and the
 * subdivisions by area code that do not ("Canada (except CA-QC by area code)"); where its own market
 * does not, only the subdivisions that do are named ("US-CA (United States, by area code)"). The
 * market of places alone is skipped, since a lead's link seats nobody there.
 */
function placeCountries(world: Awaited<ReturnType<typeof readRunningPlane>>) {
  const { plane } = world;
  const takes = (id: string) =>
    leadGrantRefusal({ world, market: id, railsOn: railsOpenIn(plane, id) }) ===
    undefined;
  const markets = Object.entries(plane.markets).filter(
    ([, market]) => !market.placesOnly
  );
  const lines = new Set<string>();
  for (const [id, market] of markets) {
    const { subdivision } = market;
    if (subdivision !== undefined) {
      // Named alone where its country's own market does not take testers, or is no market at all.
      const base = ownEntry(plane.markets, subdivision.of);
      if (!takes(id) || (base !== undefined && takes(subdivision.of))) continue;
      const country = subdivision.code.slice(0, 2);
      lines.add(`${subdivision.code} (${countryName(country)}, by area code)`);
      continue;
    }
    if (!takes(id)) continue;
    const refusing = markets.flatMap(([subId, sub]) =>
      sub.subdivision?.of === id && !takes(subId) ? [sub.subdivision.code] : []
    );
    for (const code of market.countries) {
      const except = refusing
        .filter((sub) => sub.startsWith(`${code}-`))
        .toSorted();
      lines.add(
        except.length === 0
          ? countryName(code)
          : `${countryName(code)} (except ${except.join(", ")} by area code)`
      );
    }
  }
  return [...lines].toSorted((left, right) => left.localeCompare(right));
}

/** Whether a domain is a personal-mail one, at or under the settings' list (WLA11). */
const personalAt = (domain: string | undefined) =>
  domain !== undefined &&
  waitlistInvite.personalDomains.some((personal) =>
    isUnderDomain(domain, personal)
  );

/**
 * Whether a lead counts as invited: its link sending, sent, or failed while it still holds a place
 * (WLA32), or its place given.
 */
const invited = (invite: InviteState) =>
  invite === "sent" ||
  invite === "sending" ||
  invite === "failed" ||
  invite === "placed";

/** What a change came to, as the route sealed it into this page's address. */
function NoticeLine({ notice }: { readonly notice: Notice }) {
  const words: Partial<Record<Notice["outcome"], string>> = {
    invited:
      "Invited. Their link is made, and the note with it goes out within a few minutes.",
    again: "Their invite goes out again within a few minutes.",
    removed: "Taken off the list, on the record as you.",
    blocked:
      "Blocked, on the record as you. An open link or a place not yet used was taken back.",
    unblocked:
      "Unblocked, on the record as you. Nothing was given back: invite them again to let them in.",
    domain_blocked:
      "That domain is blocked, on the record as you. Nobody at it can be invited while it is.",
    domain_unblocked:
      "That domain is unblocked, on the record as you. Nothing was given back.",
    refused: "Nothing was changed:",
    signin: "A change takes a founder's sign-in first: nothing was changed.",
  };
  const said = words[notice.outcome];
  if (said === undefined) return null;
  return (
    <Alert variant={notice.outcome === "refused" ? "destructive" : "success"}>
      <AlertDescription>
        <p>{said}</p>
        {[...new Set(notice.lines)].map((line) => (
          <p className="whitespace-pre-wrap" key={line}>
            {line}
          </p>
        ))}
      </AlertDescription>
    </Alert>
  );
}

function Reason({ id }: { readonly id: string }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>Why</Label>
      <Input
        autoComplete="off"
        id={id}
        maxLength={1000}
        name="reason"
        required
      />
    </div>
  );
}

/**
 * A founder's form: one change, with the token drawn for exactly that, on one lead by its
 * reference or on the blocked domains.
 */
function ChangeForm({
  lead,
  change,
  token,
  children,
}: {
  readonly lead?: string;
  readonly change: WaitlistChange;
  readonly token: string;
  readonly children: ReactNode;
}) {
  return (
    <form
      action="/ops/waitlist/change"
      className="space-y-3 rounded-lg border p-3"
      method="post"
    >
      <input name="intent" type="hidden" value={change} />
      <input name="csrf" type="hidden" value={token} />
      {lead === undefined ? null : (
        <input name="lead" type="hidden" value={lead} />
      )}
      {children}
    </form>
  );
}

function Submit({
  children,
  quiet = false,
}: {
  readonly children: ReactNode;
  readonly quiet?: boolean;
}) {
  return (
    <button
      className={buttonVariants({
        size: "sm",
        variant: quiet ? "outline" : "default",
      })}
      type="submit"
    >
      {children}
    </button>
  );
}

/** The line above an invite's button: where a place can be given, and where not (WLA7). */
function WherePlaces({ countries }: { readonly countries: readonly string[] }) {
  return (
    <p className="type-supporting-body">
      A place can be given to a mobile number from: {countries.join(", ")}.
      Anywhere else, the sign-up page tells the person so.
    </p>
  );
}

/**
 * The pop-up on one lead, for a founder alone (WLA7): the invite where the lead may be invited (not
 * blocked; never invited, its link ran out or was taken back, or its sends failed), with the hours,
 * a reason and where a place can be given now, and no market; blocking the entry or everyone at its
 * email's domain, or unblocking it; and taking it off the list. A failed link still open goes again
 * as it is, so no hours are asked (WLM40); one that lapsed gets a new link (WLA5).
 */
function LeadPopUp({
  lead,
  state,
  blocked,
  domain,
  inviting,
  tokens,
}: {
  readonly lead: string;
  readonly state: InviteState;
  readonly blocked: Blocked;
  /** The email's domain where it is a work one, so everyone at it can be blocked. */
  readonly domain: string | undefined;
  readonly inviting: Inviting;
  readonly tokens: Readonly<Record<LeadChange, string>> | undefined;
}) {
  const id = `invite-${lead}`;
  const invitable =
    blocked === undefined &&
    (state === "none" || state === "failed" || state === "lapsed");
  return (
    <>
      <button
        className={buttonVariants({ size: "sm", variant: "outline" })}
        popoverTarget={id}
        type="button"
      >
        {invitable ? "Invite" : "Change"}
      </button>
      <div
        className="m-auto max-h-[90dvh] w-full max-w-sm space-y-3 overflow-y-auto rounded-xl border bg-popover p-4 text-popover-foreground shadow-md"
        id={id}
        popover="auto"
      >
        <p className="type-label">
          <span className="type-compact-code">{lead}</span>
        </p>
        {tokens === undefined ? (
          <p className="type-supporting-body">
            Inviting takes a founder&apos;s sign-in. Open any prompt under{" "}
            <Link className="underline" href="/ops/prompts" prefetch={false}>
              Prompts
            </Link>
            , sign in there with the code sent to your own chat, then come back
            here.
          </p>
        ) : (
          <>
            {invitable ? (
              <InviteForm
                id={id}
                inviting={inviting}
                lead={lead}
                state={state}
                token={tokens.invite}
              />
            ) : null}
            {blocked === "entry" ? (
              <ChangeForm change="unblock" lead={lead} token={tokens.unblock}>
                <p className="type-supporting-body">
                  This entry is blocked. Unblocking gives nothing back: invite
                  them again to let them in.
                </p>
                <Reason id={`${id}-unblock-reason`} />
                <Submit quiet>Unblock</Submit>
              </ChangeForm>
            ) : null}
            {blocked === "domain" ? (
              <p className="type-supporting-body">
                Blocked because everyone at their email&apos;s domain is:
                unblock the domain under Blocked domains.
              </p>
            ) : null}
            {blocked === undefined ? (
              <ChangeForm change="block" lead={lead} token={tokens.block}>
                <p className="type-supporting-body">
                  A blocked entry stays on the list and is never invited. An
                  open link or a place not yet used is taken back.
                </p>
                <Reason id={`${id}-block-reason`} />
                <Submit quiet>Block this entry</Submit>
              </ChangeForm>
            ) : null}
            {blocked === undefined && domain !== undefined ? (
              <ChangeForm
                change="block-domain"
                lead={lead}
                token={tokens["block-domain"]}
              >
                <Reason id={`${id}-block-domain-reason`} />
                <Submit quiet>Block everyone at {domain}</Submit>
              </ChangeForm>
            ) : null}
            <ChangeForm change="remove" lead={lead} token={tokens.remove}>
              <Reason id={`${id}-remove-reason`} />
              <Submit quiet>Take off the list</Submit>
            </ChangeForm>
          </>
        )}
      </div>
    </>
  );
}

function InviteForm({
  id,
  lead,
  state,
  inviting,
  token,
}: {
  readonly id: string;
  readonly lead: string;
  readonly state: InviteState;
  readonly inviting: Inviting;
  readonly token: string;
}) {
  // A failed link still open goes again as it is, holding the place it held already, so only a
  // new link needs room under the ceiling; none goes where no country takes testers.
  const resend = state === "failed";
  const closed =
    inviting.countries.length === 0
      ? inviting.why
      : resend
        ? undefined
        : inviting.why;
  if (closed !== undefined) {
    return <p className="type-supporting-body">{closed}</p>;
  }
  return (
    <ChangeForm change="invite" lead={lead} token={token}>
      {resend ? (
        <>
          <p className="type-supporting-body">
            Their last invite was not sent, and its link is still open, so the
            same link goes again.
          </p>
          <input
            name="hours"
            type="hidden"
            value={String(waitlistInvite.usualHours)}
          />
        </>
      ) : (
        <>
          {state === "lapsed" ? (
            <p className="type-supporting-body">
              Their last link ran out or was taken back, so this makes a new
              one.
            </p>
          ) : null}
          <div className="space-y-1">
            <Label htmlFor={`${id}-hours`}>Hours it lasts</Label>
            <Input
              defaultValue={String(waitlistInvite.usualHours)}
              id={`${id}-hours`}
              max={waitlistInvite.mostHours}
              min={1}
              name="hours"
              required
              step={1}
              type="number"
            />
          </div>
        </>
      )}
      <Reason id={`${id}-reason`} />
      <WherePlaces countries={inviting.countries} />
      <Submit>
        {resend
          ? "Send it again"
          : state === "lapsed"
            ? "Invite again"
            : "Invite"}
      </Submit>
    </ChangeForm>
  );
}

/** A lead's invite in words, from the service's state (WLA3, WLA5). */
function InviteWords({
  lead,
  now,
}: {
  readonly lead: {
    readonly invite: InviteState;
    readonly invitedAt: Date | null;
    readonly inviteExpiresAt: Date | null;
    readonly placeAcceptedAt: Date | null;
    readonly placeRevokedAt: Date | null;
    readonly placeExpiresAt: Date | null;
  };
  readonly now: number;
}) {
  const { invite, invitedAt, inviteExpiresAt } = lead;
  switch (invite) {
    case "none": {
      return "Not invited";
    }
    case "sending": {
      return "Sending";
    }
    case "failed": {
      return "Failed";
    }
    case "sent": {
      return invitedAt === null || inviteExpiresAt === null ? (
        "Sent"
      ) : (
        <>
          Sent <Day at={invitedAt} />, open until <Day at={inviteExpiresAt} />
        </>
      );
    }
    case "placed": {
      return lead.placeAcceptedAt === null ? (
        "Place given, not yet taken up"
      ) : (
        <>
          In since <Day at={lead.placeAcceptedAt} />
        </>
      );
    }
  }
  // Lapsed: its place taken back, its link run out, or its link taken back.
  if (lead.placeRevokedAt !== null) return "Place taken back";
  // A place given and never taken up before its end (WLA33).
  if (lead.placeExpiresAt !== null && lead.placeExpiresAt.getTime() <= now) {
    return (
      <>
        Place ran out unused <Day at={lead.placeExpiresAt} />
      </>
    );
  }
  return inviteExpiresAt !== null && inviteExpiresAt.getTime() <= now ? (
    <>
      Ran out <Day at={inviteExpiresAt} />
    </>
  ) : (
    "Link taken back"
  );
}

const blockedWords = {
  entry: "Blocked: this entry",
  domain: "Blocked: their email's domain",
} as const;

/** The blocked email domains, each with Unblock, and a form to block one by typing it (WLA9). */
function BlockedDomains({
  domains,
  kept,
  tokens,
}: {
  readonly domains: readonly string[];
  /** Entries that left the list while blocked, their block kept (WLA17), each with its Unblock token. */
  readonly kept: readonly {
    readonly ref: string;
    readonly blockedAt: Date;
    readonly expiresAt: Date;
    readonly unblock: string | undefined;
  }[];
  readonly tokens:
    | Readonly<Record<"block-domain" | "unblock-domain", string>>
    | undefined;
}) {
  return (
    <section aria-labelledby="blocked-domains" className="space-y-3">
      <h2 className="type-section-title" id="blocked-domains">
        Blocked domains
      </h2>
      <p className="type-supporting-body">
        Nobody whose email is at a blocked domain, or under it, is invited while
        it is. A personal-mail domain is never blocked whole.
      </p>
      {domains.length === 0 ? (
        <p className="type-supporting-body">No domain is blocked.</p>
      ) : (
        <ul className="space-y-2">
          {domains.map((domain) => (
            // A domain is stored once, in lower case, so it keys its own row.
            <li className="space-y-2" key={domain}>
              <span className="type-compact-code">{domain}</span>
              {tokens === undefined ? null : (
                <ChangeForm
                  change="unblock-domain"
                  token={tokens["unblock-domain"]}
                >
                  <input name="domain" type="hidden" value={domain} />
                  <Reason id={`unblock-${domain}-reason`} />
                  <Submit quiet>Unblock</Submit>
                </ChangeForm>
              )}
            </li>
          ))}
        </ul>
      )}
      {kept.length === 0 ? null : (
        <>
          <p className="type-supporting-body">
            Entries that left the list while blocked stay blocked if they join
            again:
          </p>
          <ul className="space-y-2">
            {kept.map((entry) => (
              // A reference is the start of a keyed hash the database holds to hex.
              <li className="space-y-2" key={entry.ref}>
                <span className="type-compact-code">{entry.ref}</span> blocked{" "}
                <Day at={entry.blockedAt} />, kept until{" "}
                <Day at={entry.expiresAt} />
                {entry.unblock === undefined ? null : (
                  <ChangeForm
                    change="unblock"
                    lead={entry.ref}
                    token={entry.unblock}
                  >
                    <Reason id={`unblock-${entry.ref}-reason`} />
                    <Submit quiet>Unblock</Submit>
                  </ChangeForm>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {tokens === undefined ? null : (
        <ChangeForm change="block-domain" token={tokens["block-domain"]}>
          <div className="space-y-1">
            <Label htmlFor="block-domain">Domain</Label>
            <Input
              autoComplete="off"
              id="block-domain"
              maxLength={253}
              name="domain"
              placeholder="example.com"
              required
            />
          </div>
          <Reason id="block-domain-reason" />
          <Submit quiet>Block domain</Submit>
        </ChangeForm>
      )}
    </section>
  );
}

/**
 * The landing site's list (WLM33): who joined, newest first, by reference and an email masked to
 * its first letter and its domain, as `pnpm ctl beta waitlist` shows them, with the welcome note's
 * state, the invite's in words and whether it is blocked. Never a name, and never a whole address.
 * Filtered by the address alone, with no script (WLA11); each lead has a pop-up, a native popover,
 * where a founder signed in to this sitting invites, blocks or takes them off, and the blocked
 * domains a panel of their own, each posted to `/ops/waitlist/change` (WLM35, WLA7 to WLA9).
 */
export default async function OperatorWaitlistPage({
  searchParams,
}: PageProps<"/ops/waitlist">) {
  const now = await openOperatorView("waitlist");
  const params = await searchParams;
  const show =
    views.find((view) => view.show === queryText(params.show))?.show ?? "all";
  const search = queryText(params.q)?.toLowerCase().replace(/^@/u, "");
  const access = await readConsoleFounder(now);
  const noticeLead = queryText(params.lead);
  const notice =
    access === undefined
      ? undefined
      : openNotice(params.notice, {
          sitting: access.sitting.id,
          artifact:
            noticeLead === undefined
              ? domainsArtifact
              : `waitlist-lead/${noticeLead}`,
          now,
        });
  const [leads, secret, blockedDomains, world, placesTaken, keptBlocks] =
    await Promise.all([
      listWaitlistLeads(db, "newest"),
      getInstallationSecrets().then(
        ({ secretEncryptionKey }) => secretEncryptionKey,
        () => undefined
      ),
      listBlockedDomains(db),
      readRunningPlane(now),
      placesEverywhere(db, now),
      listKeptLeadBlocks(db),
    ]);
  const read = leads.map((lead) => {
    // The masked address keeps the whole domain, so the page reads a lead's domain from it alone.
    const email = maskedLeadEmail(lead, secret);
    const domain = domainOfEmail(email);
    return Object.assign(lead, {
      ref: leadRef(lead.leadHash, closedBeta.refLength),
      invite: leadInviteState(lead, now),
      email,
      domain,
      personal: personalAt(domain),
      blocked: leadBlocked(lead, email, blockedDomains),
    });
  });
  // Each link open now, not blocked and with no place yet, holds a place, as the invite counts it.
  const openLinks = read.filter(
    (lead) =>
      lead.holdsLink &&
      lead.blockedAt === null &&
      lead.inviteId === null &&
      lead.inviteExpiresAt !== null &&
      lead.inviteExpiresAt.getTime() > now
  ).length;
  const countries = placeCountries(world);
  const room = placesTaken + openLinks < closedBeta.placesCeiling;
  const inviting: Inviting = {
    countries,
    why:
      countries.length === 0
        ? "No invite can be made now: no country takes testers of its own today, so a link could give nobody a place."
        : room
          ? undefined
          : `No invite can be made now: every place the file allows (${String(closedBeta.placesCeiling)}) is taken or held by an open link.`,
  };
  const listed = read.filter((lead) => {
    if (show === "open") {
      return !invited(lead.invite) && lead.blocked === undefined;
    }
    if (show === "invited") return invited(lead.invite);
    if (show === "blocked") return lead.blocked !== undefined;
    if (show === "work") return lead.domain !== undefined && !lead.personal;
    if (show === "personal") return lead.personal;
    return true;
  });
  const rows = (
    search === undefined
      ? listed
      : listed.filter(
          ({ ref, domain }) =>
            ref.startsWith(search) || domain?.includes(search) === true
        )
  ).slice(0, shownRows);
  const founder = access?.founder;
  const tokenOf = (artifactId: string, change: WaitlistChange) =>
    access === undefined || founder === undefined
      ? undefined
      : founderFormTokenOf({
          sitting: access.sitting.id,
          founder: founder.founder,
          artifactId,
          change,
        });
  const tokensOf = (ref: string) => {
    const of = (change: LeadChange) => tokenOf(`waitlist-lead/${ref}`, change);
    const [invite, remove, block, unblock, blockDomainHere] = [
      of("invite"),
      of("remove"),
      of("block"),
      of("unblock"),
      of("block-domain"),
    ];
    return invite === undefined ||
      remove === undefined ||
      block === undefined ||
      unblock === undefined ||
      blockDomainHere === undefined
      ? undefined
      : { invite, remove, block, unblock, "block-domain": blockDomainHere };
  };
  const blockDomain = tokenOf(domainsArtifact, "block-domain");
  const unblockDomain = tokenOf(domainsArtifact, "unblock-domain");
  const hrefOf = (view: string) => {
    const query = new URLSearchParams();
    if (view !== "all") query.set("show", view);
    if (search !== undefined) query.set("q", search);
    const text = query.toString();
    return text === "" ? "/ops/waitlist" : `/ops/waitlist?${text}`;
  };
  return (
    <OperatorFrame
      current="waitlist"
      note={`Who joined the waitlist on the landing site, newest first, ${String(shownRows)} at most. Each email shows only its first letter and its domain, and no name is shown here. Invite, block or take someone off from their row: an invite goes to them by email from the next minute's sweep, and its link gives them a place once their own chat proves their number.`}
      title="Waitlist"
    >
      {notice === undefined ? null : <NoticeLine notice={notice} />}
      <Choices
        label="Show"
        options={views.map((view) => ({
          label: view.label,
          href: hrefOf(view.show),
          current: show === view.show,
        }))}
      />
      <Filters
        fields={[
          {
            name: "q",
            label: "Reference or domain",
            value: search,
            hint: "l-... or example.com",
          },
        ]}
        kept={show === "all" ? {} : { show }}
      />
      <Table>
        <TableCaption>
          {String(rows.length)} shown. A failed invite was tried three times, or
          ran out before it went; its Invite sends it again.
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Reference</TableHead>
            <TableHead scope="col">Email</TableHead>
            <TableHead scope="col">Joined (UTC)</TableHead>
            <TableHead scope="col">Welcome note</TableHead>
            <TableHead scope="col">Invite</TableHead>
            <TableHead scope="col">Leaves the list</TableHead>
            <TableHead scope="col">
              <span className="sr-only">Change</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <NothingHere columns={7}>Nobody here.</NothingHere>
          ) : null}
          {rows.map((lead) => (
            // A reference is the start of a keyed hash the database holds to hex.
            <TableRow key={lead.ref}>
              <TableCell>
                <span className="type-compact-code">{lead.ref}</span>
              </TableCell>
              <TableCell>
                <span className="type-compact-code">{lead.email}</span>
              </TableCell>
              <TableCell>
                <Day at={lead.consentedAt} />
              </TableCell>
              <TableCell>
                {lead.welcomedAt === null ? (
                  lead.welcomeDueAt === null ? (
                    "none"
                  ) : (
                    "due"
                  )
                ) : (
                  <>
                    sent <Day at={lead.welcomedAt} />
                  </>
                )}
              </TableCell>
              <TableCell>
                <InviteWords lead={lead} now={now} />
                {lead.blocked === undefined ? null : (
                  <span className="block">{blockedWords[lead.blocked]}</span>
                )}
              </TableCell>
              <TableCell>
                <Day at={lead.expiresAt} />
              </TableCell>
              <TableCell>
                <LeadPopUp
                  blocked={lead.blocked}
                  domain={lead.personal ? undefined : lead.domain}
                  inviting={inviting}
                  lead={lead.ref}
                  state={lead.invite}
                  tokens={tokensOf(lead.ref)}
                />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <BlockedDomains
        domains={blockedDomains}
        kept={keptBlocks.map((entry) => {
          const ref = leadRef(entry.leadHash, closedBeta.refLength);
          return {
            ref,
            blockedAt: entry.blockedAt,
            expiresAt: entry.expiresAt,
            unblock: tokenOf(`waitlist-lead/${ref}`, "unblock"),
          };
        })}
        tokens={
          blockDomain === undefined || unblockDomain === undefined
            ? undefined
            : {
                "block-domain": blockDomain,
                "unblock-domain": unblockDomain,
              }
        }
      />
    </OperatorFrame>
  );
}
