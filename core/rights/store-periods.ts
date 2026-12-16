/**
 * How long each store the published schedule lists beside the config's own periods is kept, in
 * one place (the public truth round, PT13): the code that keeps each store reads its period from
 * here, and so does its row in `retentionSchedule`, so the row and the code cannot differ.
 * `tests/trust/schedule-stores.test.ts` checks each reader takes it from here.
 */
export const storePeriods = {
  /** Anything made for someone, a page or a file, and the longest a link to it can last. */
  madeFileDays: 7,
  /** A link sent in place of a file a channel could not carry. */
  madeFileLinkHours: 24,
  /** An email's card on the work desk, and a draft's yes (`workKeepMs`, finding 145). */
  workCardHours: 48,
  /** A deletion's signed receipt, or longer while a floor it names holds. */
  receiptMonths: 24,
  /** A link to an export. */
  exportLinkMinutes: 60,
  /** A kept sign-in, at most, and never past its site's own longest cookie (BW14, C3F15). */
  keptSignInDays: 30,
  /**
   * How often the retention job's attachments pass runs (`agent/schedules/ledger-retention.ts`,
   * nightly): a file goes at the first pass after its hours, so it can last this much longer.
   */
  attachmentPassEveryHours: 24,
  /**
   * How long a closed deletion's request keeps a keyed hash of who asked, so a provider's late
   * retry is not taken for someone new (`forgetErasedSubjects` in db/services/rights.ts, PT20).
   */
  erasedRequesterDays: 30,
} as const;
