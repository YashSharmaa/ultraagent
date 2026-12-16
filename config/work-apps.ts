/**
 * The work apps' rows in the tools table (wave 9, 9E, decisions WA1 to WA9), kept beside it so
 * `config/control-plane.ts` stays under its cap (IX5). Google's Docs, Sheets, Slides and Tasks are
 * on its grant and need no feature: their ports serve where a grant holds `drive.file` or `tasks`,
 * both on the consent screen since 2026-11-17 (WA2, AF1). Granola, Linear and GitHub are each behind a market feature,
 * off where a market opens and on for the founders at `internal` (FD1).
 */
export const workAppTools = {
  // A file we made, saved into their own Drive as a Google file only they can see (WA1). Its
  // result names the files made here, some after a file they sent, as those files were named
  // (SCX1).
  "drive-make": {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "document",
    port: "files",
    slots: {},
  },
  "drive-find": {
    effectClass: "read",
    reads: "outside",
    screenAs: "document",
    port: "files",
  },
  "drive-read": {
    effectClass: "read",
    reads: "outside",
    screenAs: "document",
    port: "files",
  },
  // Their OneDrive's files, read only, for a job's worker, behind Microsoft's files (OWN68).
  "onedrive-find": {
    effectClass: "read",
    reads: "outside",
    screenAs: "document",
    port: "files",
  },
  "onedrive-read": {
    effectClass: "read",
    reads: "outside",
    screenAs: "document",
    port: "files",
  },
  // Rows or words added to a file others may see: asked every time, the file and words shown.
  // Its result's range names the tab as the Sheet's maker named it, the first tab unless they
  // named one (SCV-PV19), a file's own name as drive-make's are.
  "drive-add-rows": {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "document",
    port: "files",
    slots: { fileId: "id", tab: "words", rows: "words" },
  },
  "drive-add-text": {
    effectClass: "irreversible",
    reads: "own",
    port: "files",
    slots: { fileId: "id", text: "words" },
  },
  // Their own Google file, as Office, sent to them alone for whole-file work: no argument can
  // send anything anywhere else. Its result names the file as their Drive does (SCX1).
  "drive-export": {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "document",
    port: "files",
    slots: {},
  },
  // Their own lists, which only they see: adding and ticking off are theirs to undo (WA6).
  "google-tasks-list": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "tasks",
  },
  "google-tasks-add": {
    effectClass: "reversible",
    reads: "own",
    port: "tasks",
    slots: { title: "words", notes: "words", due: "date", listId: "id" },
  },
  "google-tasks-done": {
    effectClass: "reversible",
    reads: "own",
    port: "tasks",
    slots: { taskId: "id", listId: "id" },
  },
  "google-tasks-delete": {
    effectClass: "irreversible",
    reads: "own",
    port: "tasks",
    slots: { taskId: "id", listId: "id" },
  },
  // Meeting notes from Granola, Fathom or Fireflies, read only (WA7, CDT2). No switch of its own,
  // as the CRM's: each provider's call needs its own, which the gated port checks (AF13).
  "meeting-notes": {
    effectClass: "read",
    reads: "outside",
    screenAs: "document",
    port: "meeting-notes",
  },
  // Linear: read on demand; a comment or an issue notifies a team, so each asks (WA8).
  "linear-search": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "issues",
    feature: "linearConnector",
  },
  "linear-read": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "issues",
    feature: "linearConnector",
  },
  "linear-comment": {
    effectClass: "irreversible",
    reads: "own",
    port: "issues",
    feature: "linearConnector",
    slots: { issueId: "id", text: "words" },
  },
  // Its result's key is the team's own prefix (the team may be named by its name, not its key) and
  // its link carries the workspace's address as the workspace named it (SCV-PV19), as linear-update
  // names a state as the team's workflow does.
  "linear-create": {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    port: "issues",
    feature: "linearConnector",
    slots: { team: "recipient", title: "words", description: "words" },
  },
  // A change to one issue: its state, title or words, each shown in the question (F07, CWK4). Its
  // result names the issue's state as the team's workflow names it (SCX1).
  "linear-update": {
    effectClass: "irreversible",
    reads: "outside",
    screenAs: "tool_result",
    port: "issues",
    feature: "linearConnector",
    slots: {
      issueId: "id",
      title: "words",
      description: "words",
      state: "words",
    },
  },
  // GitHub: what wants them, read on demand; a comment can be public, so it asks (WA9).
  "github-inbox": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "code-host",
    feature: "githubConnector",
  },
  "github-read": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "code-host",
    feature: "githubConnector",
  },
  // A repository's open pull requests or issues, whoever they involve (OWN81).
  "github-list": {
    effectClass: "read",
    reads: "outside",
    screenAs: "tool_result",
    port: "code-host",
    feature: "githubConnector",
  },
  "github-comment": {
    effectClass: "irreversible",
    reads: "own",
    port: "code-host",
    feature: "githubConnector",
    slots: { repository: "recipient", number: "id", text: "words" },
  },
  // A new issue, as Linear's: public on a public repository, so it asks (F07, CWK4).
  "github-create-issue": {
    effectClass: "irreversible",
    reads: "own",
    port: "code-host",
    feature: "githubConnector",
    slots: { repository: "recipient", title: "words", body: "words" },
  },
  // A Notion database they shared, read on demand, and a row added with their yes (F07, CWK5).
  // Others in their workspace may see the row, so it is on the record as a post is. Beside the
  // work apps' rows, so `config/tools.ts` is not touched for them.
  "notion-database-query": {
    effectClass: "read",
    reads: "outside",
    screenAs: "document",
    port: "notes",
    feature: "notionConnector",
  },
  "notion-add-row": {
    effectClass: "irreversible",
    reads: "own",
    port: "notes",
    feature: "notionConnector",
    slots: { databaseId: "id", values: "words" },
  },
  // Several accounts at a provider (WA3): which they have, and which a call that names none uses.
  accounts: { effectClass: "reversible", reads: "own", slots: {} },
} as const;
