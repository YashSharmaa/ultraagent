/**
 * The published schedule's rows for the stores it left out, and for attachments' real life (the
 * public truth round, PT2, PT8, PT12, PT13). Each row's number is the value the code that keeps
 * the store reads (`storePeriods` in core/rights/store-periods.ts, `presenceLimits`, the market's
 * `retention`), and each reader is checked here to read it from there, so the row and the code
 * cannot differ. A row's words are read against their fact in `tests/trust/statement-map.ts`.
 */
import { readFileSync } from "node:fs";
import { getTableColumns } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { agentMailRetiredAddresses } from "@db/schema/agent-mail";
import controlPlane from "@config/control-plane";
import { publicPages } from "@config/public-pages";
import { declineKeptDays } from "@core/compliance/blocks";
import { presenceLimits } from "@core/presence/latest";
import { retentionSchedule } from "@core/rights/retention";
import { storePeriods } from "@core/rights/store-periods";
import { publishedSchedule } from "@core/compliance/public-record";
import { waitlistKeptDays } from "@db/services/waitlist";

const us = controlPlane.markets.us;
if (us === undefined) throw new Error("No US market.");
const rows = retentionSchedule(us);
const published = publishedSchedule(controlPlane).schedule;
const rowOf = (retentionClass: string) => {
  const row = published.find((each) => each.class === retentionClass);
  if (row === undefined) throw new Error(`No row "${retentionClass}".`);
  return row;
};
const source = (file: string) => readFileSync(file, "utf8");
const hourMs = 3_600_000;

describe("the waitlist's row (PT2)", () => {
  // `consent_wording` in db/schema/waitlist.ts holds a 16-character digest, never the words.
  it("says it keeps a short fingerprint of the words agreed to, not the words", () => {
    const { kept } = rowOf("waitlist");
    expect(kept).not.toContain("which words were agreed to");
    expect(kept).toContain("a short fingerprint of the words agreed to");
    expect(kept).toContain(`${String(declineKeptDays.waitlist)} days`);
    // A place held in a chat keeps that chat's address too (C3A1), and goes on a stop there.
    expect(kept).toContain("that chat's address");
  });

  // The optional email (CBT8), sealed like the number, the latest one kept, and deleted in the
  // transaction that gives the place (`acceptFromWaitlist`, CBT20) or with the row.
  it("names the optional sealed email, and when it goes", () => {
    const { kept } = rowOf("waitlist");
    expect(kept).toContain("an email only if one is added, sealed too");
    expect(kept).toContain("until a place is given");
  });
});

// The landing site's list (JWL1 to JWL14): the privacy page says the full schedule is on the
// record, so the store has its row there, at the days the join writes (cold check W1).
describe("the website waitlist's row", () => {
  it("names the sealed name and email, the fingerprint and the join's own days", () => {
    const row = rowOf("waitlist_site");
    expect(row.kept).toContain("A name and an email, each sealed");
    expect(row.kept).toContain("a short fingerprint of the words agreed to");
    expect(row.kept).toContain(`${String(waitlistKeptDays)} days`);
    expect(row.onErasure).toBe("purged_at_once");
    expect(row.enforcedBy).toBe("purge_job");
    expect(source("db/services/waitlist-leads.ts")).toContain(
      "expiresAt: new Date(join.now + waitlistKeptDays * dayMs)"
    );
  });
});

describe("the details kept for forms (PT8)", () => {
  // `personal_info`'s update tool (agent/memory/personal_info.ts) is the one writer of
  // `user_profiles`, its date of birth included, and the idle purge takes it with memory.
  it("has a row of its own, which names a date of birth and goes with memory", () => {
    const { kept } = rowOf("form_details");
    expect(kept).toContain("date of birth");
    expect(kept).toContain(`${String(us.retention.memoryIdleMonths)} months`);
    expect(source("db/services/retention.ts")).toContain(
      ".delete(userProfiles)"
    );
  });

  it("is never written by the age question, whose answer is read and not kept", () => {
    const writers = [
      "agent/lib/messaging/age.ts",
      "db/services/age.ts",
      "core/safety/age.ts",
    ].filter((file) => /user-profile|userProfiles/u.test(source(file)));
    expect(writers).toEqual([]);
  });
});

describe("an attachment's real life (PT12)", () => {
  // The nightly retention job (agent/schedules/ledger-retention.ts) deletes a file once it is past
  // the market's hours, so one can last a day more than that.
  it("is said as the nightly pass's cadence makes it, within a day of the market's hours", () => {
    expect(source("agent/schedules/ledger-retention.ts")).toMatch(
      /cron: "\d{1,2} \d{1,2} \* \* \*"/u
    );
    expect(storePeriods.attachmentPassEveryHours).toBe(24);
    const hours = us.retention.attachmentHours;
    const { kept } = rowOf("attachments");
    expect(kept).toContain(`${String(hours)} hours`);
    expect(kept).toContain(
      `within ${String(hours + storePeriods.attachmentPassEveryHours)} hours`
    );
  });

  // A store that is down "gets its turn tomorrow", and a night the machine sleeps through 03:41 is
  // missed (compose/retention-schedule.ts), so the bound is said for the nights the pass runs
  // (the fix stage, cold finding 2).
  it("says the bound holds on the nights the pass runs, and what a missed one adds", () => {
    expect(source("compose/retention-schedule.ts")).toContain(
      "One that is down gets its turn tomorrow."
    );
    const { kept } = rowOf("attachments");
    expect(kept).not.toMatch(/of arriving\.$/u);
    expect(kept).toContain("on nights the pass runs");
    expect(kept).toContain("adds a day");
  });
});

describe("what a closed deletion's request keeps (PT20)", () => {
  // `forgetErasedSubjects` in db/services/rights.ts takes the last link to who asked off a closed
  // deletion only once its window is over (tests/rights/requests-rows.test.ts › can tell a stale
  // webhook from someone new for 30 days, and then forgets who asked), so the row says when.
  it("says it keeps a keyed hash of who asked for that window, and only then no way back", () => {
    const { basis } = rowOf("rights_requests");
    expect(basis).not.toContain(
      "A closed deletion keeps no way back to the person who asked."
    );
    expect(basis).toContain(
      `a keyed hash of who asked for ${String(storePeriods.erasedRequesterDays)} days`
    );
    expect(basis).toContain("and then no way back to them");
    expect(source("db/services/rights.ts")).toContain(
      "storePeriods.erasedRequesterDays"
    );
  });
});

describe("the stores the schedule left out (PT13)", () => {
  it("lists each, by the value the code that keeps it reads", () => {
    const pageDays = Math.min(us.retention.pageDays, storePeriods.madeFileDays);
    expect(rowOf("made_files").kept).toContain(
      `${String(storePeriods.madeFileDays)} days`
    );
    expect(rowOf("made_files").kept).toContain(`${String(pageDays)} days`);
    expect(rowOf("made_files").kept).toContain(
      `${String(storePeriods.madeFileLinkHours)} hours`
    );
    expect(rowOf("work_desk").kept).toContain(
      `${String(storePeriods.workCardHours)} hours`
    );
    expect(rowOf("live_location").kept).toContain(
      `${String(presenceLimits.historyKeepsMs / hourMs)} hours`
    );
    expect(rowOf("live_location").kept).toContain(
      `${String(presenceLimits.parkedKeepsMs / hourMs)} hours`
    );
    expect(rowOf("receipts").kept).toContain(
      `${String(storePeriods.receiptMonths)} months`
    );
    expect(rowOf("export_links").kept).toContain(
      `${String(storePeriods.exportLinkMinutes)} minutes`
    );
    expect(rowOf("kept_sign_ins").kept).toContain(
      `${String(storePeriods.keptSignInDays)} days`
    );
    expect(rowOf("vault").kept).toContain("until you delete it");
  });

  // A made file stops opening at its end (`gt(madeFiles.expiresAt, now)` on every read), while
  // its row and bytes go at the next nightly pass (cold finding 3), so the row says both.
  it("says a made file stops opening at its end, and the nightly pass deletes it after", () => {
    expect(source("db/services/files.ts")).toContain(
      "gt(madeFiles.expiresAt, now)"
    );
    expect(source("db/services/files.ts")).toContain(
      "lte(madeFiles.expiresAt, now)"
    );
    const { kept } = rowOf("made_files");
    expect(kept).toContain("After that they no longer open");
    expect(kept).toContain("the next nightly pass deletes them");
  });

  // Nothing here ends a vault item on a clock (cold finding 4): its "Who ends it" says the person.
  it("names the person, not a job, as who ends a vault item", () => {
    const vault = rowOf("vault");
    expect(vault.enforcedBy).toBe("person");
    expect(publicPages.enforcementWords[vault.enforcedBy]).toBe(
      "You, when you delete it"
    );
    const byJob = published.filter(
      (each) => each.enforcedBy === "purge_job" && each.class === "vault"
    );
    expect(byJob).toEqual([]);
  });

  // A handle once given is never given to anyone else (am-close, AMH8): the list that holds that is
  // kept past a deletion, so the schedule says so and why, and that nothing on it names anyone.
  it("says each assistant address given out is kept for good as a keyed check that names nobody", () => {
    const retired = rowOf("retired_mail_addresses");
    expect(retired.onErasure).toBe("kept_to_its_end");
    expect(retired.enforcedBy).toBe("kept_for_good");
    expect(publicPages.enforcementWords[retired.enforcedBy]).toBe(
      "Nothing: it is kept for good, on purpose"
    );
    expect(retired.kept).toContain("a keyed check of the part before the @");
    expect(retired.kept).toContain("with no name, number, account or date");
    expect(retired.basis).toContain("never given to anyone else");
    // One column, the keyed hash: no user to tie it to and no time (db/schema/agent-mail.ts).
    expect(Object.keys(getTableColumns(agentMailRetiredAddresses))).toEqual([
      "localPartHash",
    ]);
    expect(source("db/services/agent-mail.ts")).toContain(
      'subjectHash("agent-mail-retired-address", localPart)'
    );
  });

  // Every reader takes its period from `storePeriods`, so a new number moves both at once.
  it("is read by the code that keeps each store, from the one place", () => {
    const readers = {
      "agent/lib/documents/files.ts": [
        "storePeriods.madeFileDays",
        "storePeriods.madeFileLinkHours",
      ],
      "db/services/work.ts": ["storePeriods.workCardHours"],
      "agent/lib/rights/erasure.ts": ["storePeriods.receiptMonths"],
      "agent/lib/rights/desk.ts": ["storePeriods.exportLinkMinutes"],
      "db/services/vault.ts": ["storePeriods.keptSignInDays"],
    };
    const unread = Object.entries(readers).flatMap(([file, names]) =>
      names.filter((name) => !source(file).includes(name))
    );
    expect(unread).toEqual([]);
  });

  // The same numbers as before the round: moving them changes no store's life (rows kept).
  it("keeps every store's life as it was", () => {
    expect(storePeriods).toEqual({
      madeFileDays: 7,
      madeFileLinkHours: 24,
      workCardHours: 48,
      receiptMonths: 24,
      exportLinkMinutes: 60,
      keptSignInDays: 30,
      attachmentPassEveryHours: 24,
      erasedRequesterDays: 30,
    });
  });

  it("is a job's to end only where the code ends it", () => {
    expect(source("compose/retention-schedule.ts")).toContain(
      "purgeExpiredMadeFiles("
    );
    expect(source("compose/retention-schedule.ts")).toContain(
      "purgeEndedReceipts("
    );
    expect(source("compose/retention-schedule.ts")).toContain(
      "purgeEndedExportLinks("
    );
    expect(source("agent/lib/messaging/channel-sweep.ts")).toContain(
      "purgePresence("
    );
    expect(source("agent/lib/messaging/sweep.ts")).toContain(
      "purgeExpiredWork("
    );
    expect(rows.map((row) => row.class)).toEqual(
      expect.arrayContaining([
        "made_files",
        "work_desk",
        "live_location",
        "receipts",
        "export_links",
        "kept_sign_ins",
        "vault",
        "form_details",
      ])
    );
  });
});
