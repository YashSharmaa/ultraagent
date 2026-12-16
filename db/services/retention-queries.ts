/**
 * What the retention job asks of the database, bound to one handle, so whoever runs it holds a
 * plain object and never has to name the driver. Each is the same function a test calls.
 */
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { AuditDatabase } from "./audit/ledger";
import {
  deleteOrphanJobs,
  deleteRunTrees,
  listFinishedRunTrees,
  listOpenSessions,
  listRunTreesOlderThan,
  runTreesStillOpen,
} from "./erasure";
import {
  heldAccounts,
  standingHolds,
  marketsWithConversations,
  markSessionRetired,
  purgeEndedHolds,
  clearWordsOfEndedJobs,
  deleteBrowserImageRows,
  listOldBrowserImages,
  purgeEndedMemory,
  purgeIdleMemory,
  purgeMessagesBatch,
  purgeTurnsBatch,
  purgeUnownedMemory,
  purgeWorkBatch,
  purgeEndedConnectAttempts,
  purgeEndedLinkAttempts,
} from "./retention";
import {
  closeLapsedBreakGlass,
  closeUnusedExports,
  countOpenRightsRequests,
  expireAskedErasures,
  forgetErasedSubjects,
  purgeEndedConsent,
  purgeEndedExportLinks,
  purgeEndedReceipts,
  purgeEndedRequests,
  settleConsentEnds,
} from "./rights";
import { purgeEndedLiveHandoffs } from "./live-handoffs";
import { purgeEndedWebGrants } from "./web-grants";
import { purgeEndedSignIns } from "./web-sign-in";
import { purgeEndedSignUpCodes } from "./sign-up-code";
import { purgeEndedOAuth } from "./oauth-grants";
import { purgeEndedAgentPeers } from "./agent-peers";
import { purgeEndedFeedback } from "./feedback";
import { purgeEndedApp } from "./app";
import { purgeEndedConfirmations } from "./confirmations";
import { purgeExpiredMadeFiles } from "./files";
import { purgeExpiredPayLinks } from "./pay-links";
import { purgeUsageDays } from "./usage";
import { purgeRecipes } from "./code-recipes";
import { purgeSessionWords } from "./session-words";
import { clearKeptWordsTheirTextLeft } from "./forgetting";
import { usageDaysKeptDays } from "@core/telemetry/usage";

type Tail<T extends readonly unknown[]> = T extends readonly [
  unknown,
  ...infer Rest,
]
  ? Rest
  : never;

export function retentionQueries<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  return {
    heldAccounts: () => heldAccounts(database),
    standingHolds: () => standingHolds(database),
    marketsWithConversations: () => marketsWithConversations(database),
    purgeMessagesBatch: (
      ...args: Tail<Parameters<typeof purgeMessagesBatch>>
    ) => purgeMessagesBatch(database, ...args),
    purgeTurnsBatch: (...args: Tail<Parameters<typeof purgeTurnsBatch>>) =>
      purgeTurnsBatch(database, ...args),
    purgeWorkBatch: (...args: Tail<Parameters<typeof purgeWorkBatch>>) =>
      purgeWorkBatch(database, ...args),
    purgeEndedHolds: (now: Date) => purgeEndedHolds(database, now),
    clearWordsOfEndedJobs: () => clearWordsOfEndedJobs(database),
    clearKeptWordsTheirTextLeft: (now: Date, heldUsers: readonly string[]) =>
      clearKeptWordsTheirTextLeft(database, { now, heldUsers }),
    purgeEndedMemory: (...args: Tail<Parameters<typeof purgeEndedMemory>>) =>
      purgeEndedMemory(database, ...args),
    listOldBrowserImages: (
      ...args: Tail<Parameters<typeof listOldBrowserImages>>
    ) => listOldBrowserImages(database, ...args),
    deleteBrowserImageRows: (ids: readonly string[]) =>
      deleteBrowserImageRows(database, ids),
    countOpenRightsRequests: () => countOpenRightsRequests(database),
    purgeIdleMemory: (...args: Tail<Parameters<typeof purgeIdleMemory>>) =>
      purgeIdleMemory(database, ...args),
    purgeUnownedMemory: (before: Date) => purgeUnownedMemory(database, before),
    markSessionRetired: (conversationId: string) =>
      markSessionRetired(database, conversationId),
    listOpenSessions: () => listOpenSessions(database),
    runTreesStillOpen: (roots: readonly string[]) =>
      runTreesStillOpen(database, roots),
    listFinishedRunTrees: (
      ...args: Tail<Parameters<typeof listFinishedRunTrees>>
    ) => listFinishedRunTrees(database, ...args),
    listRunTreesOlderThan: (
      ...args: Tail<Parameters<typeof listRunTreesOlderThan>>
    ) => listRunTreesOlderThan(database, ...args),
    deleteRunTrees: (roots: readonly string[]) =>
      deleteRunTrees(database, roots),
    deleteOrphanJobs: (olderThan: Date) =>
      deleteOrphanJobs(database, olderThan),
    settleConsentEnds: (...args: Tail<Parameters<typeof settleConsentEnds>>) =>
      settleConsentEnds(database, ...args),
    purgeEndedConsent: (now: Date) => purgeEndedConsent(database, now),
    closeUnusedExports: (now: Date) => closeUnusedExports(database, now),
    purgeEndedExportLinks: (now: Date) => purgeEndedExportLinks(database, now),
    // A live link (BW12) goes on the same clock as the other one-time links.
    purgeEndedWebGrants: async (now: Date) =>
      (await purgeEndedWebGrants(database, now)) +
      (await purgeEndedLiveHandoffs(database, now)) +
      // A UPI payment's page lasts a day, then its row goes (FN6).
      (await purgeExpiredPayLinks(database, now)) +
      // The Mini App's links and sessions at their end, its deletions after 24 months (9D).
      (await purgeEndedApp(database, now)) +
      // A web sign-in's code at its end, 10 minutes after it was asked for (FCO3).
      (await purgeEndedSignIns(database, now)) +
      // The sign-up page's codes and the proofs its chat links carry, at their end (SMS6).
      (await purgeEndedSignUpCodes(database, now)) +
      // A Link sign-in nobody finished, at its end (finding 317).
      (await purgeEndedLinkAttempts(database, now)) +
      // Our MCP server's sign-ins, codes, tokens and grants at their end (AGB-p3-2).
      (await purgeEndedOAuth(database, now)) +
      // A2A's requests, spent token ids, handles and pins at their end (AGB-p4-p5-1).
      (await purgeEndedAgentPeers(database, now)) +
      // Notes to our team past their kept days, and the limits' marks after two days (FBK9).
      (await purgeEndedFeedback(database, now)),
    purgeExpiredMadeFiles: (now: Date, heldUsers: readonly string[]) =>
      purgeExpiredMadeFiles(database, now, heldUsers),
    // Attempts and what a link opened that nobody confirmed go on the same clock.
    purgeEndedConnectAttempts: async (now: Date) =>
      (await purgeEndedConnectAttempts(database, now)) +
      (await purgeEndedConfirmations(database, now)),
    purgeEndedReceipts: (now: Date) => purgeEndedReceipts(database, now),
    purgeEndedRequests: (now: Date) => purgeEndedRequests(database, now),
    expireAskedErasures: (before: Date) =>
      expireAskedErasures(database, { before }),
    forgetErasedSubjects: (now: Date) => forgetErasedSubjects(database, now),
    closeLapsedBreakGlass: (now: Date) => closeLapsedBreakGlass(database, now),
    // A person's counts by their own day go after 35 days; their lifetime totals stay while the
    // account is open (OV43).
    purgeUsageDays: (now: Date) =>
      purgeUsageDays(database, {
        before: new Date(now.getTime() - usageDaysKeptDays * 86_400_000)
          .toISOString()
          .slice(0, 10),
      }),
    // A draft a day after nobody said yes, runs after 30 days, a recipe 180 days after its last
    // use, except a person's under a legal hold (HX81).
    purgeRecipes: (now: Date, heldUsers: readonly string[]) =>
      purgeRecipes(database, { now: now.getTime(), heldUsers }),
    // The registry's ledger at the model's door: digests alone, gone after their days (PRG246).
    purgeSessionWords: (before: Date) => purgeSessionWords(database, before),
  };
}

export type RetentionQueries = ReturnType<typeof retentionQueries>;
