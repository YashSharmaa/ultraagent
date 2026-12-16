/**
 * The file behind an export link, made when the link is used, from where everything lives. No
 * copy of it waits anywhere, and a vault's values are not in it, because nothing but the vault
 * ever reads those. What the record says is in it in plain words beside the codes, so it can be
 * read as well as parsed.
 */
import { ledgerKeyring } from "@compose/production";
import controlPlane from "@config/control-plane";
import { ownEntry } from "@core/control-plane/decide";
import { recordLine } from "@core/rights/record-words";
import { retentionSchedule } from "@core/rights/retention";
import { db } from "@db";
import { presenceForExport } from "@db/services/presence";
import { circlesForExport } from "@db/services/circles";
import { peopleForExport } from "@db/services/people";
import { payLinksOf } from "@db/services/pay-links";
import {
  listAuditEventsForSubject,
  readSubjectDetails,
} from "@db/services/audit/ledger";
import { chainsForExport } from "@db/services/chains";
import { errandsForExport } from "@db/services/errands";
import { automationsForExport } from "@db/services/automations";
import { recipesForExport } from "@db/services/code-recipes";
import { groupsForExport } from "@db/services/groups";
import { actionCardsForExport } from "@db/services/action-cards";
import { tripsForExport } from "@db/services/trips";
import { teamsForExport } from "@db/services/teams";
import { followedOrdersOf } from "@db/services/after-sale";
import { monitorsForExport } from "@db/services/monitors";
import { madeFilesOfConversations } from "@db/services/files";
import { profilesOf } from "@db/services/portal";
import { purchasesForExport } from "@db/services/purchases";
import { keepingLessForExport } from "@db/services/privacy-choices";
import { readExportRows, readWhatWeHold } from "@db/services/rights";
import { workDeskForExport } from "@db/services/work";
import { investorDeskForExport } from "@db/services/investors";
import { moneyDeskForExport } from "@db/services/money";
import { memoryEntries } from "@core/rights/memory";
import { usageOfPerson } from "@db/services/usage";
import { subjectHash as hashOfIdentity } from "@shared/identity/subject-hash";
import { usageIdentityRef, usagePersonRef } from "@shared/identity/usage-ref";

/**
 * A made file still kept: never forgotten, or forgotten under a legal hold that keeps it past the
 * forget. One whose forget also ended its time is on its way out (findings 66 and 322).
 */
function beingKept(file: {
  readonly forgottenAt: Date | null;
  readonly expiresAt: Date;
}) {
  return (
    file.forgottenAt === null ||
    file.expiresAt.getTime() > file.forgottenAt.getTime()
  );
}

export async function buildExport(input: {
  readonly userId: string;
  readonly workspaceId: string;
  readonly subjectHash: string;
  readonly market: string;
}) {
  const { userId, workspaceId, subjectHash, market } = input;
  const held = await readWhatWeHold(db, { userId, workspaceId, subjectHash });
  const rows = await readExportRows(db, {
    workspaceId,
    threadIds: held.threads.map((thread) => thread.id),
  });
  // The ledger under every chat of theirs, as one record, newest first (finding 65).
  const subjects = [
    ...new Set([
      subjectHash,
      ...held.identities.map((identity) =>
        hashOfIdentity(identity.channel, identity.externalId)
      ),
    ]),
  ];
  const record = (
    await Promise.all(
      subjects.map((each) =>
        listAuditEventsForSubject(db, { subjectHash: each, limit: 100_000 })
      )
    )
  )
    .flat()
    .toSorted((one, other) => other.at.getTime() - one.at.getTime());
  const keyring = ledgerKeyring();
  const details = keyring
    ? (
        await Promise.all(
          subjects.map((each) =>
            readSubjectDetails(db, { subjectHash: each, keyring })
          )
        )
      ).flat()
    : [];
  const detailOf = new Map(details.map((row) => [row.eventId, row.detail]));
  const made = await madeFilesOfConversations(
    db,
    held.threads.map((thread) => thread.id)
  );
  const config = ownEntry(controlPlane.markets, market);
  // What they go by, beside each identity. A read that fails leaves the rest of the file whole.
  const profiles = await profilesOf(db, held.identities).catch(() => []);
  return {
    product: controlPlane.product.name,
    generatedAt: new Date().toISOString(),
    market,
    howLongThingsAreKept: config ? retentionSchedule(config) : [],
    reachedAt: held.identities.map((identity) => {
      // What they go by and how they came in, kept beside the identity (decisions FI1 to FI3).
      const profile = profiles.find(
        (row) =>
          row.channel === identity.channel &&
          row.externalId === identity.externalId
      );
      return {
        channel: identity.channel,
        id: identity.externalId,
        number: identity.phoneE164,
        country: identity.country,
        timezone: identity.timezone,
        timezoneFrom: identity.timezoneSource,
        goesBy: profile?.callName ?? null,
        language: profile?.language ?? null,
        signedUp: profile?.signup ?? null,
        since: identity.createdAt,
      };
    }),
    messages: rows.messages,
    memory: held.memoryDocuments.flatMap(memoryEntries),
    profile: held.profile ?? null,
    ongoingWork: held.work.map((row) => row.content),
    schedules: rows.schedules,
    /** A location they are sharing live right now, its newest point only, while the share lasts. */
    liveLocation: rows.liveLocation,
    /**
     * Where they are while a live share runs, the pin of where they parked, and the day of history
     * they turned on, each only while it is kept (8F, LOC5).
     */
    presence: await presenceForExport(db, userId),
    /**
     * Their circles (9A, CR12): who, what each line shares and both yeses, their care reminders,
     * spends and times asked, and simple mode.
     */
    circles: await circlesForExport(db, userId),
    /**
     * People messaging: the name people find them by (and any held for them), the requests they
     * made and those that reached them, their own blocks, mutes and Not nows, and their groups.
     */
    people: await peopleForExport(db, userId),
    browserWork: rows.browserWork,
    savedChats: rows.savedChats,
    /** Files, pages and pictures made for them, while they are kept. What each was and when it goes. */
    // One forgotten under a legal hold is still here, said to be kept for the hold and not used
    // (finding 322): an access export shows what is held.
    // One forgotten and past its time at once, an incognito window's whose bytes are still going
    // (finding 66), is being deleted, not kept: it is left out, never marked as held.
    madeForYou: made.filter(beingKept).map((file) => ({
      kind: file.kind,
      format: file.format,
      title: file.title,
      name: file.name,
      bytes: file.bytes,
      page: file.page,
      createdAt: file.createdAt,
      expiresAt: file.expiresAt,
      keptForALegalHold: file.forgottenAt === null ? undefined : true,
    })),
    /** What we carry for them by its #n, what finished jobs kept, and what we offered (ER10). */
    errands: await errandsForExport(
      db,
      held.threads.map((thread) => thread.id)
    ),
    /**
     * Their chains (8A, CH11): each plan as they said yes to it, where each step got to and what it
     * found, the grants their yes made, and what happened, as codes.
     */
    chains: (
      await Promise.all(
        held.threads.map((thread) => chainsForExport(db, thread.id))
      )
    ).flat(),
    /**
     * What they watch, chase and are briefed on (MN1, WT1 to WT15): each as they set it, how it
     * stands, its last reading, and a chaser's draft while it waits for their [Send].
     */
    watches: await monitorsForExport(db, workspaceId),
    /**
     * Their automations and countdowns (8B, AT13): each as they set it, how it stands, its runs'
     * lines, and whether they want the Sunday recap.
     */
    automations: await automationsForExport(
      db,
      held.threads.map((thread) => thread.id)
    ),
    /**
     * Their kept code (HX80, HX81): each recipe as they said yes to it, its files and how it
     * stands, with its recent runs' times, outcomes and figures.
     */
    recipes: await recipesForExport(
      db,
      held.threads.map((thread) => thread.id)
    ),
    vaultLabels: rows.vault,
    /** What they bought or booked here, with the limits they set. Never a card or a token. */
    purchases: await purchasesForExport(db, userId),
    /** UPI payments handed to their UPI app while kept (a day): who, how much, from where (FN6). */
    upiPaymentsHandedOver: await payLinksOf(db, userId),
    /**
     * What they carry in groups (GR16): the groups by name, polls with their counts (never who
     * voted), splits with each share, reminders, and their pay details for splits, masked.
     */
    groups: await groupsForExport(db, userId),
    /**
     * The work desk (7G): its cards while their buttons last, drafts saved for them while their
     * yes lasts (two days each), and how they write, as the note they can change or forget.
     */
    workDesk: await workDeskForExport(userId),
    /**
     * The investor desk (8G): their thesis and portfolio as they told us, deal flow cards with the
     * facts that stood against each deck, and portfolio chases with the numbers that stood.
     */
    investorDesk: await investorDeskForExport(userId),
    /**
     * The money desk (9B): whether it is on and the details their invoices carry, every money row
     * with where it came from, and their invoices with their figures and chasers.
     */
    moneyDesk: await moneyDeskForExport(userId),
    /**
     * Cards of next steps for what they forwarded, photographed or shared, and voice notes' lists
     * (8C), while their buttons last: what each showed and how each row stands.
     */
    actionCards: await actionCardsForExport(db, userId),
    /**
     * Their trips (9C): each one's flights, how its status was watched, and its receipts' facts
     * (their pictures are made files, listed with the rest).
     */
    trips: await tripsForExport(db, userId),
    /**
     * Field round 2: the teams they said yes to, what they added to each and the kits they set
     * (TMK9), and the orders they follow from their mail with each one's facts and next look (C3).
     */
    teams: await teamsForExport(db, userId),
    followedOrders: await followedOrdersOf(db, { userId }),
    /**
     * Their usage counts, where these are on (OV8): totals since they joined and each of their
     * days while kept, by kind and family, with dates and durations and no words.
     */
    usageCounts: await (async () =>
      usageOfPerson(db, {
        identityRefs: held.identities.map((identity) =>
          // The subject hash its counts were keyed under, from its channel and its own id.
          usageIdentityRef(
            hashOfIdentity(identity.channel, identity.externalId)
          )
        ),
        personRef: usagePersonRef(userId),
      }))().catch(() => ({ accounts: [], days: [] })),
    /**
     * What they chose to keep less of (RR13, RR14): whether their voice notes' sound is kept, and
     * when a chat of theirs went incognito, while it is on. Codes and times, never a word.
     */
    keepingLess: await keepingLessForExport(db, userId).catch(() => null),
    /** Every consent and withdrawal, oldest first. */
    consent: held.consent,
    requests: rows.requests,
    /** What the audit ledger says happened, newest first. */
    record: record.map((row) => ({
      at: row.at,
      what: recordLine(row),
      type: row.type,
      market: row.market,
      channel: row.channel,
      decision: row.decision,
      reason: row.reasonCode,
      detail: detailOf.get(row.id),
    })),
  };
}
