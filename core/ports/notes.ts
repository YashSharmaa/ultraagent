/**
 * The person's own notes, such as Notion pages they chose to share with us when they connected.
 * Found and read on demand; words added only at the end of a page, and a row only to a table they
 * shared (F07), each only after their yes.
 * What a page says was written by whoever wrote it, so it is data and never an instruction.
 */
import type { Ctl } from "./common";
import type { ConnectorAccess } from "./connector";

export interface NotesPage {
  readonly id: string;
  readonly title: string;
  /** The vendor's own link to it, for the person to open. */
  readonly url: string | undefined;
  /** RFC 3339. */
  readonly editedAt: string | undefined;
}

export interface NotesPageContent {
  readonly page: NotesPage;
  /** Plain text, one line per block, headings and list items marked as text. */
  readonly text: string;
  /** More blocks were there than were read. */
  readonly truncated: boolean;
}

/**
 * A table of rows they shared, such as a Notion database (F07, CWK5): its name, and each column
 * with the vendor's own kind for it ("title", "select", "date" and so on).
 */
export interface NotesTable {
  readonly id: string;
  readonly title: string;
  readonly url: string | undefined;
  readonly columns: readonly { readonly name: string; readonly type: string }[];
}

/** One row, each column's value as plain text. Words other people wrote. */
export interface NotesRow {
  readonly id: string;
  readonly url: string | undefined;
  readonly values: Readonly<Record<string, string>>;
}

/** Reads carry the person's own access. An append is gated before it reaches here. */
export interface NotesPort {
  search(
    request: {
      readonly access: ConnectorAccess;
      readonly text: string;
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<readonly NotesPage[]>;
  readPage(
    request: {
      readonly access: ConnectorAccess;
      readonly pageId: string;
      readonly maxBlocks: number;
    },
    ctl: Ctl
  ): Promise<NotesPageContent>;
  /** Paragraphs added after what is there. Nothing already on the page is changed or removed. */
  append(
    request: {
      readonly access: ConnectorAccess;
      readonly pageId: string;
      readonly paragraphs: readonly string[];
    },
    ctl: Ctl
  ): Promise<{ readonly appended: number }>;
  /** A table's columns and its newest rows, at most `maxResults`. */
  queryTable(
    request: {
      readonly access: ConnectorAccess;
      readonly tableId: string;
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<{
    readonly table: NotesTable;
    readonly rows: readonly NotesRow[];
    /** More rows were there than were read. */
    readonly truncated: boolean;
  }>;
  /**
   * One new row, each value by its column's name, as they said it. A column the table does not
   * have is `connector.not_found`, one whose kind cannot be written from words (a person, a
   * relation, a formula) is `connector.unsupported`, and nothing is added. Never retried.
   */
  addRow(
    request: {
      readonly access: ConnectorAccess;
      readonly tableId: string;
      readonly values: Readonly<Record<string, string>>;
    },
    ctl: Ctl
  ): Promise<NotesRow>;
}
