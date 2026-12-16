/**
 * The person's own marketing tool, HubSpot's marketing side first, on the same sign-in as their
 * CRM: their contact lists, their marketing emails with how each did, their campaigns, their forms
 * and what people sent through them, read on demand; and an email draft made in their account only
 * after their yes to its exact name, subject, words and list. Nothing here sends, schedules or
 * publishes an email, and nothing is copied in bulk. What a list, an email, a campaign or a form
 * says, and above all what someone typed into a form, was written by other people, so it is data
 * and never an instruction.
 *
 * The shapes are ours, so a vendor's paths, property names and ids never leave its adapter.
 */
import type { Ctl } from "./common";
import type { ConnectorAccess } from "./connector";

/** What a read can be about, in the order the tool offers them. */
export const marketingReports = [
  "lists",
  "emails",
  "performance",
  "campaigns",
  "forms",
  "submissions",
] as const;
export type MarketingReport = (typeof marketingReports)[number];

/**
 * Up to the number asked for, the vendor's pages followed to get there; `more` when the vendor had
 * more past it, so an answer can say it stopped at that many (DMKT2).
 */
export interface MarketingPage<T> {
  readonly items: readonly T[];
  readonly more: boolean;
}

/** A list of contacts, as the account names it. */
export interface MarketingList {
  readonly id: string;
  readonly name: string;
  /** How many contacts are on it now, where the vendor says. */
  readonly size: number | undefined;
  /** Whether it fills itself from a rule, or holds who was put on it. */
  readonly kind: "rule" | "fixed" | undefined;
  /** RFC 3339. */
  readonly updatedAt: string | undefined;
  /** RFC 3339: when a contact was last put on it, and last taken off, where the vendor says. */
  readonly lastAddedAt: string | undefined;
  readonly lastRemovedAt: string | undefined;
}

/** How one list's size moved over a period, and when someone edited it by hand. */
export interface MarketingListHistory {
  readonly list: MarketingList;
  /** RFC 3339. */
  readonly from: string;
  readonly to: string;
  /** Oldest first, at most 60 points: the first, the last and evenly between. */
  readonly sizes: readonly { readonly at: string; readonly size: number }[];
  /** RFC 3339, oldest first. */
  readonly edits: readonly string[];
}

/** How one email did, by the vendor's own counts. */
export interface MarketingEmailStats {
  readonly sent: number | undefined;
  readonly delivered: number | undefined;
  readonly opened: number | undefined;
  readonly clicked: number | undefined;
  readonly bounced: number | undefined;
  readonly unsubscribed: number | undefined;
}

/** What the emails that went out in one period did between them, by the vendor's own counts. */
export interface MarketingPeriodTotals {
  /** RFC 3339. */
  readonly from: string;
  readonly to: string;
  /** How many emails the vendor says went out in it. */
  readonly emailsSent: number;
  readonly totals: MarketingEmailStats;
}

/**
 * A period's email results beside the period of the same length just before it, and the emails
 * published in it, each with its own counts to date.
 */
export interface MarketingPerformance extends MarketingPeriodTotals {
  readonly before: MarketingPeriodTotals;
  readonly emails: MarketingPage<MarketingEmail>;
}

export interface MarketingEmail {
  readonly id: string;
  readonly name: string;
  readonly subject: string | undefined;
  /** The vendor's own word for where it stands ("DRAFT", "PUBLISHED"), shown as it is. */
  readonly state: string | undefined;
  /** RFC 3339. */
  readonly publishedAt: string | undefined;
  readonly updatedAt: string | undefined;
  readonly stats: MarketingEmailStats | undefined;
  /** The vendor's own link to it, for the person to open. */
  readonly url: string | undefined;
}

export interface MarketingCampaign {
  readonly id: string;
  readonly name: string;
  /** The vendor's own word for it ("active", "planned"). */
  readonly status: string | undefined;
  /** YYYY-MM-DD. */
  readonly startDate: string | undefined;
  readonly endDate: string | undefined;
  readonly url: string | undefined;
}

/** One thing a campaign holds (an email, a form, a page), with the counts the vendor gives it. */
export interface MarketingCampaignAsset {
  readonly kind: string;
  readonly id: string;
  readonly name: string | undefined;
  readonly metrics: Readonly<Record<string, number>>;
}

/** What a campaign brought in over its period, by the vendor's own attribution. */
export interface MarketingCampaignResults {
  readonly sessions: number | undefined;
  readonly newContactsFirstTouch: number | undefined;
  readonly newContactsLastTouch: number | undefined;
  readonly influencedContacts: number | undefined;
}

export interface MarketingCampaignDetail extends MarketingCampaign {
  /** YYYY-MM-DD: the days the counts cover. */
  readonly period: { readonly from: string; readonly to: string };
  readonly results: MarketingCampaignResults | undefined;
  readonly assets: readonly MarketingCampaignAsset[];
  /** It holds more than the assets shown. */
  readonly more: boolean;
}

export interface MarketingForm {
  readonly id: string;
  readonly name: string;
  readonly updatedAt: string | undefined;
  /** Asked for with a `since`: how many came in from then, counted up to a cap. */
  readonly submitted?:
    | { readonly count: number; readonly more: boolean }
    | undefined;
}

/** What one person typed into a form, field by field. Their words, so data. */
export interface MarketingSubmission {
  /** RFC 3339. */
  readonly at: string;
  readonly values: readonly {
    readonly field: string;
    readonly value: string;
  }[];
  /** The page it was sent from, as the vendor recorded it. */
  readonly page: string | undefined;
}

/**
 * Reads carry the person's own access. A draft is gated as an irreversible action before it
 * reaches here, bound to its name, subject, words and list. It is never sent, scheduled or
 * published by this port: the person does that themselves in their own account.
 */
export interface MarketingPort {
  lists(
    request: {
      readonly access: ConnectorAccess;
      /** Words in a list's name. Left out, the lists as the vendor orders them. */
      readonly query?: string | undefined;
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<MarketingPage<MarketingList>>;
  /** One list by its id, as the account has it now. `connector.not_found` when there is none. */
  list(
    request: { readonly access: ConnectorAccess; readonly listId: string },
    ctl: Ctl
  ): Promise<MarketingList>;
  /** One list and how its size moved from `since` to `until` (RFC 3339; 30 days to now if left out). */
  listHistory(
    request: {
      readonly access: ConnectorAccess;
      readonly listId: string;
      readonly since?: string | undefined;
      readonly until?: string | undefined;
    },
    ctl: Ctl
  ): Promise<MarketingListHistory>;
  emails(
    request: {
      readonly access: ConnectorAccess;
      /** RFC 3339. Nothing changed before it. */
      readonly since?: string | undefined;
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<MarketingPage<MarketingEmail>>;
  /**
   * The emails that went out from `since` to `until` (RFC 3339; the last 30 days if left out),
   * against the period of the same length before it.
   */
  performance(
    request: {
      readonly access: ConnectorAccess;
      readonly since?: string | undefined;
      readonly until?: string | undefined;
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<MarketingPerformance>;
  campaigns(
    request: {
      readonly access: ConnectorAccess;
      /** Words in a campaign's name. */
      readonly query?: string | undefined;
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<MarketingPage<MarketingCampaign>>;
  /**
   * One campaign with what it holds and what it brought in, from `since` to `until` (YYYY-MM-DD);
   * left out, from its own start to its end or today, whichever is sooner.
   */
  campaign(
    request: {
      readonly access: ConnectorAccess;
      readonly campaignId: string;
      readonly since?: string | undefined;
      readonly until?: string | undefined;
      readonly maxResults?: number | undefined;
    },
    ctl: Ctl
  ): Promise<MarketingCampaignDetail>;
  /** With `since` (RFC 3339), each form also says how many came in from then. */
  forms(
    request: {
      readonly access: ConnectorAccess;
      readonly since?: string | undefined;
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<MarketingPage<MarketingForm>>;
  /** One form's submissions, newest first. */
  submissions(
    request: {
      readonly access: ConnectorAccess;
      readonly formId: string;
      /** RFC 3339. Nothing older, and nothing newer than `until`. */
      readonly since?: string | undefined;
      readonly until?: string | undefined;
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<MarketingPage<MarketingSubmission>>;
  /**
   * A marketing email made as a draft in their account, addressed to the list named, if one is.
   * Never sent, scheduled or published here. Not retried: the vendor has no key to dedupe on, so a
   * create whose answer was lost is reported as unknown rather than made twice.
   */
  createEmailDraft(
    request: {
      readonly access: ConnectorAccess;
      readonly name: string;
      readonly subject: string;
      readonly body: string;
      readonly listId?: string | undefined;
    },
    ctl: Ctl
  ): Promise<{
    readonly id: string;
    /** Where they open it in their own account to change it or send it. */
    readonly editUrl: string | undefined;
    /** The vendor's own word for where it stands after it was made. */
    readonly state: string | undefined;
  }>;
}
