/**
 * Work apps reached by a key the person makes at the vendor and types on our own page (wave 9,
 * 9E, decisions WA5 and WA7 to WA9): an issue tracker (Linear, `issues`), a code host (GitHub,
 * `code-host`) and meeting notes (Granola, `meeting-notes`). The rules are the same as for every
 * connector: reading first, writes asked about and bound to exactly what they do, and everything
 * read treated as data. A key reaches whatever its owner can see, so each adapter calls only the
 * reads and the writes named here, and nothing else on the vendor's API.
 */
import type { Ctl } from "./common";
import type { ConnectorAccess } from "./connector";

// Issue tracker (Linear) ----------------------------------------------------------------------

export interface TrackedIssue {
  readonly id: string;
  /** The tracker's own short name for it, such as ENG-123. */
  readonly key: string;
  readonly title: string;
  readonly state: string | undefined;
  readonly assignee: string | undefined;
  readonly url: string | undefined;
  readonly updatedAt: string | undefined;
}

/**
 * Issues as one search hands them over (nx-figures, OWN219): `more`, the tracker's own word on
 * whether more matched than this page, true where its page info said a next page follows and false
 * where it said none. Absent, it did not say, and nothing reads the issues as all of them.
 */
export type TrackedIssuesListed = readonly TrackedIssue[] & {
  readonly more?: boolean | undefined;
};

export interface IssueTrackerTeam {
  readonly id: string;
  /** The team's short key, such as ENG, which starts its issues' keys. */
  readonly key: string;
  readonly name: string;
}

export interface IssueTrackerPort {
  /** The teams their key can see, for creating an issue in one. */
  teams(
    request: { readonly access: ConnectorAccess },
    ctl: Ctl
  ): Promise<readonly IssueTrackerTeam[]>;
  search(
    request: {
      readonly access: ConnectorAccess;
      readonly text: string;
      /** Only theirs: assigned to them or made by them. */
      readonly mine: boolean;
      readonly maxResults: number;
      /** Only open issues of this cycle of their teams (OWN81). */
      readonly cycle?: "current" | "next" | "previous" | undefined;
      /** Only open issues of the project by this name, case aside (OWN81). */
      readonly project?: string | undefined;
    },
    ctl: Ctl
  ): Promise<TrackedIssuesListed>;
  read(
    request: { readonly access: ConnectorAccess; readonly issueId: string },
    ctl: Ctl
  ): Promise<{
    readonly issue: TrackedIssue;
    /** Words other people wrote. */
    readonly description: string;
    readonly comments: readonly {
      readonly author: string | undefined;
      readonly text: string;
      readonly at: string;
    }[];
  }>;
  /** Irreversible: other people see it. Asked about with the exact words. */
  comment(
    request: {
      readonly access: ConnectorAccess;
      readonly issueId: string;
      readonly text: string;
    },
    ctl: Ctl
  ): Promise<{ readonly id: string }>;
  /** Irreversible: it notifies a team. Asked about with the title, team and words. */
  create(
    request: {
      readonly access: ConnectorAccess;
      readonly teamId: string;
      readonly title: string;
      readonly description: string;
    },
    ctl: Ctl
  ): Promise<TrackedIssue>;
  /**
   * Irreversible: whoever follows the issue is told (F07, CWK4). Only what is named changes: its
   * title, its words, or its state by the name the issue's own team gives it ("In Progress"). A
   * state the team has no such name for is `connector.not_found`, and nothing changes.
   */
  update(
    request: {
      readonly access: ConnectorAccess;
      readonly issueId: string;
      readonly title?: string | undefined;
      readonly description?: string | undefined;
      readonly state?: string | undefined;
    },
    ctl: Ctl
  ): Promise<TrackedIssue>;
}

// Code host (GitHub) --------------------------------------------------------------------------

export interface CodeHostItem {
  readonly id: string;
  readonly kind: "issue" | "pull_request" | "notification";
  /** owner/name. */
  readonly repository: string;
  readonly title: string;
  readonly state: string | undefined;
  readonly url: string | undefined;
  readonly updatedAt: string | undefined;
}

/**
 * One open item of a repository as a list shows it (decision OWN81): its number, labels, author and
 * when it was opened, and for a pull request how its checks ended on its newest commit, where the
 * token reaches them (undefined where it does not).
 */
export interface CodeHostListed extends CodeHostItem {
  readonly number: number;
  readonly labels: readonly string[];
  readonly milestone: string | undefined;
  readonly author: string | undefined;
  readonly createdAt: string | undefined;
  readonly checks: "passing" | "failing" | "pending" | "none" | undefined;
}

export interface CodeHostPort {
  /**
   * A repository's open pull requests or issues, whoever they involve, newest first, filtered by a
   * label or a milestone by its exact name (OWN81). Read only. `more` where the list went past
   * what one read reaches.
   */
  list(
    request: {
      readonly access: ConnectorAccess;
      readonly repository: string;
      readonly kind: "pull_request" | "issue";
      readonly label?: string | undefined;
      readonly milestone?: string | undefined;
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<{
    readonly items: readonly CodeHostListed[];
    readonly more: boolean;
    /**
     * GitHub's own word that `items` is every open one there (nx-figures, OWN218): its answer gave
     * no next page (no `rel="next"` in its Link header), and every one kept is handed over. Absent
     * or false, nothing reads the list as all of them.
     */
    readonly whole?: boolean | undefined;
  }>;
  /**
   * Whether the person belongs to a repository, by the provider's own word on it (decision OWN96):
   * `member` where their account may do more there than read it (it owns it, or works on it as a
   * collaborator or a member of its organisation), or it is private and their token reaches it;
   * `outsider` for a public repository anyone may read. Read only.
   */
  standing(
    request: { readonly access: ConnectorAccess; readonly repository: string },
    ctl: Ctl
  ): Promise<"member" | "outsider">;
  /** What wants them: review requests, mentions, assigned issues. */
  inbox(
    request: { readonly access: ConnectorAccess; readonly maxResults: number },
    ctl: Ctl
  ): Promise<readonly CodeHostItem[]>;
  read(
    request: {
      readonly access: ConnectorAccess;
      readonly repository: string;
      readonly number: number;
    },
    ctl: Ctl
  ): Promise<{
    readonly item: CodeHostItem;
    /** Words other people wrote. Code is never run, only read. */
    readonly body: string;
    readonly comments: readonly {
      readonly author: string | undefined;
      readonly text: string;
      readonly at: string;
    }[];
  }>;
  /** Irreversible: public on a public repository. Asked about with the exact words. */
  comment(
    request: {
      readonly access: ConnectorAccess;
      readonly repository: string;
      readonly number: number;
      readonly text: string;
    },
    ctl: Ctl
  ): Promise<{ readonly id: string }>;
  /**
   * Irreversible: a new issue, public on a public repository, and whoever watches it is told (F07,
   * CWK4). Asked about with the repository, the title and the exact words. Never retried.
   */
  createIssue(
    request: {
      readonly access: ConnectorAccess;
      readonly repository: string;
      readonly title: string;
      readonly body: string;
    },
    ctl: Ctl
  ): Promise<{ readonly item: CodeHostItem; readonly number: number }>;
}

// Meeting notes (Granola) ---------------------------------------------------------------------

export interface MeetingNote {
  readonly id: string;
  readonly title: string;
  readonly startedAt: string | undefined;
  /** Display names, never addresses. */
  readonly attendees: readonly string[];
  /** Where it opens, the vendor's own address. */
  readonly url: string | undefined;
}

/** Read only. Notes hold what other people said, so all of it is data. */
export interface MeetingNotesPort {
  list(
    request: {
      readonly access: ConnectorAccess;
      /** RFC 3339. */
      readonly since: string;
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<readonly MeetingNote[]>;
  read(
    request: { readonly access: ConnectorAccess; readonly noteId: string },
    ctl: Ctl
  ): Promise<{
    readonly note: MeetingNote;
    readonly summary: string;
    readonly actionItems: readonly string[];
  }>;
}
