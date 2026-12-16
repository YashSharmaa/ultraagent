/**
 * The person's own CRM, such as their HubSpot: contacts, companies and deals found and read on
 * demand, and a note, a task, a changed field or a new contact written only after their yes, which
 * names the record as the CRM names it and shows the exact words (master plan section 9's red
 * line). Nothing is copied in bulk: a read hands back what was asked for and is gone. What a record
 * says was written by whoever wrote it, so it is data and never an instruction.
 *
 * The shapes are the CRM's in our words, so HubSpot now and Attio or Affinity later (8G) sit behind
 * the same calls. A vendor's property names, object type ids and association ids never leave its
 * adapter.
 */
import type { Ctl } from "./common";
import type { ConnectorAccess } from "./connector";

export const crmRecordKinds = ["contact", "company", "deal"] as const;
export type CrmRecordKind = (typeof crmRecordKinds)[number];

/** A record by its id in the CRM. Only an id a read handed over names a record to write to. */
export interface CrmRecordRef {
  readonly kind: CrmRecordKind;
  readonly id: string;
}

export interface CrmContact {
  readonly kind: "contact";
  readonly id: string;
  /** As the CRM shows it. Words someone typed, so data. */
  readonly name: string;
  readonly email: string | undefined;
  readonly company: string | undefined;
  readonly title: string | undefined;
  /** The vendor's own link to it, for the person to open. */
  readonly url: string | undefined;
  /** RFC 3339. */
  readonly updatedAt: string | undefined;
}

export interface CrmCompany {
  readonly kind: "company";
  readonly id: string;
  readonly name: string;
  readonly domain: string | undefined;
  readonly url: string | undefined;
  readonly updatedAt: string | undefined;
}

export interface CrmMoney {
  readonly amount: number;
  /** ISO 4217, where the CRM says. */
  readonly currency: string | undefined;
}

export interface CrmDeal {
  readonly kind: "deal";
  readonly id: string;
  readonly name: string;
  /** The stage as the CRM labels it ("Proposal"), never its internal id. */
  readonly stage: string | undefined;
  readonly amount: CrmMoney | undefined;
  /** YYYY-MM-DD. */
  readonly closeDate: string | undefined;
  /** Neither won nor lost. */
  readonly open: boolean;
  /** The last note, email, call, meeting or task logged on it, as the CRM keeps it. RFC 3339. */
  readonly lastActivityAt: string | undefined;
  readonly url: string | undefined;
  readonly updatedAt: string | undefined;
  /**
   * Other fields the CRM keeps on it, by the label it shows ("Seats": "40"), for the ones a read
   * asked for. Never every field.
   */
  readonly fields: Readonly<Record<string, string>>;
  /** Who owns it, by the name the CRM shows, where the CRM said and the link may read it (DCRM2). */
  readonly owner?: string | undefined;
}

export type CrmRecord = CrmContact | CrmCompany | CrmDeal;

export const crmTouchKinds = [
  "note",
  "email",
  "call",
  "meeting",
  "task",
] as const;
export type CrmTouchKind = (typeof crmTouchKinds)[number];

/** Something logged on a record: what kind, when, and its first words. */
export interface CrmTouch {
  readonly kind: CrmTouchKind;
  /** RFC 3339. */
  readonly at: string;
  /** The subject or the first words of the body. Someone else's words. */
  readonly summary: string;
}

export interface CrmNote {
  readonly id: string;
  readonly at: string;
  readonly body: string;
}

export interface CrmTask {
  readonly id: string;
  readonly subject: string;
  /** RFC 3339. */
  readonly dueAt: string | undefined;
}

/** A field a record of this kind can be given, as the CRM labels it. */
export interface CrmField {
  readonly label: string;
  readonly kind: "text" | "number" | "date" | "choice";
  /** For a choice, what it can be set to, by label. */
  readonly choices?: readonly string[] | undefined;
}

export interface CrmRecordRead {
  readonly record: CrmRecord;
  /** Who and what it is linked to: a deal's contacts and company, a contact's deals. */
  readonly related: readonly CrmRecord[];
  /** Newest first, at most as many as asked for. */
  readonly notes: readonly CrmNote[];
  readonly openTasks: readonly CrmTask[];
  readonly lastTouch: CrmTouch | undefined;
  /** What a change to this record can name, beyond the fields every CRM has. */
  readonly writableFields: readonly CrmField[];
  /**
   * Everything logged on it (notes, emails, calls, meetings, done tasks), newest first, at most as
   * many as asked for (DCRM3). Left out where this CRM's adapter cannot read it, which is not the
   * same as nothing logged.
   */
  readonly timeline?: readonly CrmTouch[] | undefined;
}

/** Which deals a list is of: each filter given narrows it, and none given is every open deal. */
export interface CrmDealFilter {
  readonly status: "open" | "won" | "lost" | "any";
  /** Only the connected person's own. */
  readonly mine: boolean;
  /** By the labels the CRM shows, any of them. */
  readonly stages: readonly string[];
  /** YYYY-MM-DD, both ends kept. */
  readonly closeFrom?: string | undefined;
  readonly closeTo?: string | undefined;
  readonly minAmount?: number | undefined;
  /** RFC 3339: nothing logged on it since then, or ever. */
  readonly quietSince?: string | undefined;
  /** RFC 3339: changed in any way since then. */
  readonly changedSince?: string | undefined;
}

/** An open task of the person's, with the record it is on where it is on one. */
export interface CrmDueTask extends CrmTask {
  readonly on:
    | {
        readonly kind: CrmRecordKind;
        readonly id: string;
        readonly name: string;
      }
    | undefined;
}

/** A Salesforce lead: someone not yet a contact. Words someone typed, so data. */
export interface CrmLead {
  readonly id: string;
  readonly name: string;
  readonly company: string | undefined;
  readonly email: string | undefined;
  readonly title: string | undefined;
  /** As the CRM labels it ("Working"). */
  readonly status: string | undefined;
  readonly source: string | undefined;
  readonly owner: string | undefined;
  /** RFC 3339. */
  readonly createdAt: string | undefined;
  readonly url: string | undefined;
}

/**
 * One change to a record, by what the person called the field: `amount`, `closeDate`, `stage` and
 * `name` mean what they say on every CRM, and anything else is a field's label as the CRM shows it
 * ("Seats"). The value is as they said it ("40", "2026-12-15", "Proposal").
 */
export interface CrmFieldChange {
  readonly field: string;
  readonly value: string;
}

/** Why one change could not be made. Nothing else in the same call is held back by it. */
export interface CrmRefusedChange {
  readonly field: string;
  readonly reason: "no_such_field" | "read_only" | "bad_value";
}

export interface QuietDeal extends CrmDeal {
  readonly lastTouch: CrmTouch | undefined;
}

/** Reads carry the person's own access. A write is gated, and asked about, before it reaches here. */
export interface CrmPort {
  /** Records whose name, email, company or domain match the words, newest first. */
  find(
    request: {
      readonly access: ConnectorAccess;
      readonly text: string;
      readonly kinds: readonly CrmRecordKind[];
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<readonly CrmRecord[]>;
  read(
    request: {
      readonly access: ConnectorAccess;
      readonly record: CrmRecordRef;
      readonly maxNotes: number;
      /** How much of its timeline to read; none when left out. */
      readonly maxActivities?: number | undefined;
    },
    ctl: Ctl
  ): Promise<CrmRecordRead>;
  /**
   * Deals by filter, the vendor's pages followed up to `maxResults` (DCRM1). `total` is how many
   * match in all as the CRM counts them, so an answer can say "the first 500 of 812"; `stages` is
   * every stage the CRM has for deals, by label, in its own order. `me` is the person's own
   * address at this CRM as their link named it, for `mine` where the CRM needs one.
   */
  listDeals(
    request: {
      readonly access: ConnectorAccess;
      readonly filter: CrmDealFilter;
      readonly maxResults: number;
      readonly me?: string | undefined;
    },
    ctl: Ctl
  ): Promise<{
    readonly deals: readonly CrmDeal[];
    readonly total: number;
    readonly stages: readonly string[];
  }>;
  /** The person's own open tasks due by `dueBy` (RFC 3339), overdue ones included, soonest first. */
  dueTasks(
    request: {
      readonly access: ConnectorAccess;
      readonly dueBy: string;
      readonly maxResults: number;
      readonly me?: string | undefined;
    },
    ctl: Ctl
  ): Promise<{ readonly tasks: readonly CrmDueTask[]; readonly total: number }>;
  /** Leads not yet converted, newest first: Salesforce's own kind of record (DCRM4). */
  leads(
    request: {
      readonly access: ConnectorAccess;
      readonly mine: boolean;
      readonly createdSince?: string | undefined;
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<{ readonly leads: readonly CrmLead[]; readonly total: number }>;
  /**
   * Open deals with nothing logged on them since `quietSince` (RFC 3339), or ever, longest quiet
   * first, each with its last touch. `openDeals` is how many open deals there are in all, so a
   * card can say "3 of 12".
   */
  quietDeals(
    request: {
      readonly access: ConnectorAccess;
      readonly quietSince: string;
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<{
    readonly deals: readonly QuietDeal[];
    readonly openDeals: number;
  }>;
  /**
   * Open deals changed since `since` (RFC 3339), newest change first: what a work brief calls the
   * deals that moved (7C). Reads only.
   */
  changedDeals(
    request: {
      readonly access: ConnectorAccess;
      readonly since: string;
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<readonly CrmDeal[]>;
  /** Changes fields. A change that cannot be made is handed back, and the rest are made. */
  update(
    request: {
      readonly access: ConnectorAccess;
      readonly record: CrmRecordRef;
      readonly changes: readonly CrmFieldChange[];
    },
    ctl: Ctl
  ): Promise<{
    readonly record: CrmRecord;
    readonly applied: readonly string[];
    readonly refused: readonly CrmRefusedChange[];
  }>;
  /** A note on each record named, in the exact words, at `at` (RFC 3339) on its timeline. */
  logNote(
    request: {
      readonly access: ConnectorAccess;
      readonly on: readonly CrmRecordRef[];
      readonly body: string;
      readonly at: string;
    },
    ctl: Ctl
  ): Promise<{ readonly id: string }>;
  /** A task on each record named, due at `dueAt` (RFC 3339). */
  addTask(
    request: {
      readonly access: ConnectorAccess;
      readonly on: readonly CrmRecordRef[];
      readonly subject: string;
      readonly body?: string | undefined;
      readonly dueAt: string;
    },
    ctl: Ctl
  ): Promise<{ readonly id: string }>;
  /**
   * A new contact with only the fields given. One the CRM already holds by that email is the
   * answer instead, and `existed` says so.
   */
  createContact(
    request: {
      readonly access: ConnectorAccess;
      readonly contact: {
        readonly firstName: string;
        readonly lastName?: string | undefined;
        readonly email?: string | undefined;
        readonly company?: string | undefined;
        readonly title?: string | undefined;
      };
    },
    ctl: Ctl
  ): Promise<{ readonly contact: CrmContact; readonly existed: boolean }>;
}
