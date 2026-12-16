/**
 * The person's own work files at a vendor: Google Docs, Sheets and Slides first, through
 * `drive.file` (wave 9, 9E, decisions WA1 and WA2). That scope reaches only the files we made in
 * their Drive or they opened with us, never the rest of it, and nothing here lists their Drive.
 *
 * A file is made from one we already made for them (a workbook, a Word file, a deck), as the
 * vendor's own kind, and only they can see it until they share it themselves. What a file says
 * was written by whoever wrote it, so it reaches a model as data. Rows and words are added only
 * after their yes to exactly what is added, and a row is always typed values, never a formula.
 */
import type { Ctl } from "./common";
import type { ConnectorAccess } from "./connector";

export const workFileKinds = [
  "document",
  "spreadsheet",
  "presentation",
] as const;
export type WorkFileKind = (typeof workFileKinds)[number];

export interface WorkFile {
  readonly id: string;
  /** "other" is a file the vendor keeps that is none of the three, such as a PDF. */
  readonly kind: WorkFileKind | "other";
  /** As they named it, or as we did when we made it. Words a person wrote. */
  readonly name: string;
  /** Where it opens, the vendor's own address. Absent where the vendor gave none. */
  readonly url: string | undefined;
  /** RFC 3339. */
  readonly modifiedAt: string | undefined;
}

/**
 * Where a made file goes in their store (field round 2, decision DFO1): the folder our app makes
 * there for itself, by the product's name from config (a store that names it after the app, as
 * OneDrive does, keeps its own), or a folder they shared with us by its link, by the port's own id
 * for it. Never the root of their store.
 */
export type WorkFileFolder =
  | { readonly kind: "app"; readonly name: string }
  | { readonly kind: "folder"; readonly id: string };

/** What a link they shared opened onto, once the store has said so. */
export interface LocatedFile {
  readonly file: WorkFile;
  /** Set when it is a folder a file can go in, by the id `create` takes. */
  readonly folder: WorkFileFolder | undefined;
}

/** One cell of a row added: a word or a number, never a formula. */
export type WorkFileCell = string | number | boolean | null;

export interface FilesPort {
  /**
   * A file we made, put in their own Drive as the vendor's own kind: a workbook or a CSV becomes
   * a spreadsheet, a Word file a document, a deck a presentation. Only they can see it. It goes in
   * `folder`, our app's own or one they shared, never their root (DFO1), and always as a new file: a name
   * already there is never written over (DFO5).
   */
  create(
    request: {
      readonly access: ConnectorAccess;
      readonly name: string;
      readonly kind: WorkFileKind;
      readonly folder: WorkFileFolder;
      readonly source: {
        readonly bytes: Uint8Array;
        readonly mediaType: string;
      };
    },
    ctl: Ctl
  ): Promise<WorkFile>;
  /**
   * A file we made put in their store exactly as it is, never converted: a PDF, a picture, a
   * filled form, an edited copy of one of theirs (field round 3a, F2Y7a). It goes in `folder` as
   * `name` (its extension kept) and always as a new file: a name already there gets a new one, so
   * nothing of theirs is ever written over. Optional: a store without it takes only `create`.
   */
  putAsIs?(
    request: {
      readonly access: ConnectorAccess;
      readonly name: string;
      readonly folder: WorkFileFolder;
      readonly source: {
        readonly bytes: Uint8Array;
        readonly mediaType: string;
      };
    },
    ctl: Ctl
  ): Promise<WorkFile>;
  /**
   * A file's own bytes as the store holds them, read no further than `maxBytes` (past it,
   * `connector.too_large`): the read-back of `putAsIs`, held byte for byte to what was sent.
   */
  bytesOf?(
    request: {
      readonly access: ConnectorAccess;
      readonly fileId: string;
      readonly maxBytes: number;
    },
    ctl: Ctl
  ): Promise<{ readonly file: WorkFile; readonly bytes: Uint8Array }>;
  /**
   * What a link they shared opens onto, as this connection reaches it: `fileId` is the store's own
   * id where the link names one (Google's), and the link itself goes where the store redeems links
   * (Microsoft's). A file or folder this connection cannot reach is `connector.not_found`.
   */
  locate?(
    request: {
      readonly access: ConnectorAccess;
      readonly url: string;
      readonly fileId: string | undefined;
    },
    ctl: Ctl
  ): Promise<LocatedFile>;
  /**
   * The folders a file sits in, by the store's ids, for a check that a file went where it was
   * sent (field round 2, B10's call digests). Optional: Google's only for now.
   */
  parentsOf?(
    request: { readonly access: ConnectorAccess; readonly fileId: string },
    ctl: Ctl
  ): Promise<readonly string[]>;
  /**
   * A file we made, moved to their bin, where they can still take it back, for forgetting
   * (B10, B9's TMK9). Never a file of theirs: `drive.file` reaches only what we made or they
   * picked for us. Optional: Google's only for now.
   */
  trash?(
    request: { readonly access: ConnectorAccess; readonly fileId: string },
    ctl: Ctl
  ): Promise<{ readonly trashed: boolean }>;
  /** A range of a spreadsheet's cells emptied, for a row being forgotten (B10). Optional. */
  clearRange?(
    request: {
      readonly access: ConnectorAccess;
      readonly fileId: string;
      readonly range: string;
    },
    ctl: Ctl
  ): Promise<void>;
  /** The files this connection can reach, newest first, optionally by words in their names. */
  list(
    request: {
      readonly access: ConnectorAccess;
      readonly text: string;
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<readonly WorkFile[]>;
  /**
   * One file's words: a document's text, a spreadsheet's first tab as comma-separated rows, a
   * presentation's text slide by slide. `truncated` says it ran longer than `maxChars`.
   */
  read(
    request: {
      readonly access: ConnectorAccess;
      readonly fileId: string;
      readonly maxChars: number;
    },
    ctl: Ctl
  ): Promise<{
    readonly file: WorkFile;
    readonly text: string;
    readonly truncated: boolean;
  }>;
  /**
   * Rows added after the last row of a spreadsheet's tab (its first, unless named), as typed
   * values: a value that looks like a formula goes in as the words it is (decision WA4).
   */
  appendRows(
    request: {
      readonly access: ConnectorAccess;
      readonly fileId: string;
      readonly tab: string | undefined;
      readonly rows: readonly (readonly WorkFileCell[])[];
    },
    ctl: Ctl
  ): Promise<{ readonly range: string; readonly rows: number }>;
  /** Words added at the end of a document. Nothing already in it changes. */
  appendText(
    request: {
      readonly access: ConnectorAccess;
      readonly fileId: string;
      readonly text: string;
    },
    ctl: Ctl
  ): Promise<void>;
  /**
   * The whole file in an Office format (a spreadsheet as a workbook, a document as Word, a
   * presentation as a deck), for whole-file work in the coding workspace.
   */
  exportFile(
    request: { readonly access: ConnectorAccess; readonly fileId: string },
    ctl: Ctl
  ): Promise<{
    readonly file: WorkFile;
    readonly bytes: Uint8Array;
    readonly mediaType: string;
    /** The file's name with the Office format's extension. */
    readonly name: string;
  }>;
}
