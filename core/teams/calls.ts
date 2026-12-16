/**
 * Call digests in the team's Drive folder, and the team's call tracker (field round 2, B10;
 * decisions CDT1 to CDT8). After a call, the member who was on it files it: their meeting note
 * (Granola, Fathom or Fireflies, read through `MeetingNotesPort`) becomes one summary Doc in the
 * team folder, in the 3P or FAQ layout, and one row on the tracker Sheet with the day, the account,
 * the owner, the stage, the next step and the Doc's link. Both are read back before anyone is
 * told, and nothing is said to have been filed that the read-back did not find.
 *
 * Who sees it is B9's rule (`seesTeam`): only a member who said yes in their own chat, and only
 * the items members filed. A member who leaves, disconnects or forgets takes their digests and
 * their tracker rows with them (`forgetCallItems`). Everything stays off until Drive is on (WA2)
 * and the team switch is (CDT1).
 *
 * What a note says was written by other people, so it is data: it goes into the Doc as words,
 * the tracker as typed values (RAW, decision WA4), and never into a log, a telemetry field or a
 * team item's title (CDT7). The shapes are adapted from Anthropic's internal-comms skill
 * (Apache-2.0; `licenses/anthropic-skills-NOTICE.txt`): a 3P update is Progress, Plans and
 * Problems, and an FAQ answers the questions a reader would ask. Pure.
 */
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { ConnectorAccess } from "@core/ports/connector";
import type { FilesPort, WorkFile } from "@core/ports/files";
import type { MeetingNotesPort } from "@core/ports/work-apps";
import { seesTeam } from "./model";
import type { TeamItemKind } from "./model";

const digestLayouts = ["3p", "faq"] as const;
export type DigestLayout = (typeof digestLayouts)[number];

/** The six tracker columns, in order (plan ask 5). */
export const trackerColumns = [
  "Date",
  "Account",
  "Owner",
  "Stage",
  "Next step",
  "Link",
] as const;

/** The providers whose notes can be filed: Granola first, then Fathom and Fireflies (CDT2). */
const callNoteProviders = ["granola", "fathom", "fireflies"] as const;
export type CallNoteProvider = (typeof callNoteProviders)[number];

/**
 * What filing needs of the files port beyond B5's `create` into a folder: the folders a file is
 * in (to read the Doc back into the team folder), moving a file to the bin, and clearing a range
 * of a Sheet (to take a member's tracker row out without moving anyone else's). Requested of B5
 * and the integrator; the Drive calls are `files.get?fields=parents`,
 * `files.update {trashed: true}` and `values:clear`, all within `drive.file`.
 */
export type CallFiles = Pick<FilesPort, "create" | "read" | "appendRows"> & {
  parentsOf(
    request: { readonly access: ConnectorAccess; readonly fileId: string },
    ctl: Ctl
  ): Promise<readonly string[]>;
  trash(
    request: { readonly access: ConnectorAccess; readonly fileId: string },
    ctl: Ctl
  ): Promise<{ readonly trashed: boolean }>;
  clearRange(
    request: {
      readonly access: ConnectorAccess;
      readonly fileId: string;
      readonly range: string;
    },
    ctl: Ctl
  ): Promise<void>;
};

/** A team as filing sees it: B9's team, its folder, its tracker, and who said yes. */
export interface CallTeam {
  readonly teamId: string;
  /** The team folder's id in the store (B9's `folderRef`), where every digest goes. */
  readonly folderId: string;
  /** The tracker Sheet's id (requested of B9 as `trackerRef`). */
  readonly trackerFileId: string;
  readonly members: readonly {
    readonly userId: string;
    readonly yesAt: Date;
  }[];
}

/** A team item filing writes, as a row of B9's `team_items`: a reference, never the words. */
export interface CallItem {
  readonly teamId: string;
  readonly userId: string;
  readonly kind: Extract<TeamItemKind, "call-digest" | "tracker-row">;
  /** A digest's Doc id, or `<tracker id>/<Doc id>` for its row. */
  readonly ref: string;
  /** "Call digest, 12 Nov 2026": a day, never the note's or the account's words. */
  readonly title: string;
}

export type CallGateRefusal =
  | "drive_off"
  | "teams_off"
  | "not_a_member"
  | "no_team_folder";

/** Off until Drive and the team switch are both on, and only for a member who said yes. */
export function callDigestGate(input: {
  readonly driveOn: boolean;
  readonly teamsOn: boolean;
  readonly team: CallTeam | undefined;
  readonly userId: string;
}): CallGateRefusal | undefined {
  if (!input.driveOn) return "drive_off";
  if (!input.teamsOn) return "teams_off";
  if (input.team === undefined) return "not_a_member";
  const member = input.team.members.find(
    (candidate) => candidate.userId === input.userId
  );
  if (!seesTeam(member)) return "not_a_member";
  if (input.team.folderId === "" || input.team.trackerFileId === "") {
    return "no_team_folder";
  }
  return undefined;
}

/**
 * The team's call items one person may see: none unless they are a member who said yes, and then
 * only items filed by members still in the team (a departed member's are deleted with them, and
 * this holds even before that delete lands).
 */
export function visibleCallItems<
  T extends {
    readonly teamId: string;
    readonly userId: string;
    readonly kind: TeamItemKind;
  },
>(viewerUserId: string, team: CallTeam, items: readonly T[]): readonly T[] {
  const viewer = team.members.find((member) => member.userId === viewerUserId);
  if (!seesTeam(viewer)) return [];
  const inTeam = new Set(team.members.map((member) => member.userId));
  return items.filter(
    (item) =>
      item.teamId === team.teamId &&
      inTeam.has(item.userId) &&
      (item.kind === "call-digest" || item.kind === "tracker-row")
  );
}

// The digest's words ------------------------------------------------------------------------------

const planWords =
  /\b(?:action items?|next steps?|to-?dos?|follow[- ]ups?|plans?)\b/iu;
const problemWords =
  /\b(?:risks?|blockers?|concerns?|problems?|issues?|objections?|open questions?)\b/iu;

/** One line of connector words as it may stand in a Doc: no control characters, capped. */
function line(text: string, max = 400) {
  return text
    .normalize("NFKC")
    .replaceAll(/\s+/gu, " ")
    .replaceAll(/[\p{Cc}\p{Cf}]/gu, "")
    .trim()
    .slice(0, max);
}

/**
 * A summary's lines sorted into Progress, Plans and Problems by the heading they sit under: action
 * and next-step headings are plans, risk and blocker headings problems, everything else progress.
 */
function sortSummary(markdown: string) {
  const sorted: Record<"progress" | "plans" | "problems", string[]> = {
    progress: [],
    plans: [],
    problems: [],
  };
  let bucket: keyof typeof sorted = "progress";
  for (const raw of markdown.split(/\r?\n/u)) {
    const trimmed = raw.trim();
    if (trimmed === "") continue;
    const heading = /^#{1,6}\s+(.*)$/u.exec(trimmed);
    if (heading) {
      const words = heading[1] ?? "";
      bucket = problemWords.test(words)
        ? "problems"
        : planWords.test(words)
          ? "plans"
          : "progress";
      continue;
    }
    const text = line(
      trimmed
        .replace(/^(?:[-*+]|\d+[.)])\s+/u, "")
        .replace(/^\[[ xX]\]\s+/u, "")
        .replaceAll(/\*\*/gu, "")
    );
    if (text !== "" && sorted[bucket].length < 20) sorted[bucket].push(text);
  }
  return sorted;
}

/** What the person told us about the call, and what the note said. */
export interface DigestInput {
  readonly title: string;
  /** YYYY-MM-DD. */
  readonly day: string;
  readonly account: string;
  readonly owner: string;
  readonly stage: string;
  readonly nextStep: string;
  readonly attendees: readonly string[];
  readonly noteUrl: string | undefined;
  readonly summary: string;
  readonly actionItems: readonly string[];
}

const bullets = (items: readonly string[], none: string) =>
  items.length === 0
    ? `- ${none}`
    : items.map((item) => `- ${item}`).join("\n");

/** The Doc's words in the layout asked for. Plain text, which Drive converts into a Doc. */
export function digestText(layout: DigestLayout, input: DigestInput) {
  const sorted = sortSummary(input.summary);
  const plans = [
    ...input.actionItems.map((item) => line(item)),
    ...sorted.plans,
  ].filter((item, index, all) => item !== "" && all.indexOf(item) === index);
  const header = [
    `${line(input.title, 200)}: call digest`,
    `Date: ${input.day}   Account: ${line(input.account, 120)}   Owner: ${line(input.owner, 120)}   Stage: ${line(input.stage, 60)}`,
    `Who was there: ${input.attendees.map((name) => line(name, 100)).join(", ") || "Not listed"}`,
    `Next step: ${line(input.nextStep, 300)}`,
    ...(input.noteUrl ? [`Source note: ${input.noteUrl}`] : []),
  ].join("\n");
  const body =
    layout === "3p"
      ? [
          "Progress",
          bullets(sorted.progress, "Nothing recorded."),
          "",
          "Plans",
          bullets(plans, "None agreed."),
          "",
          "Problems",
          bullets(sorted.problems, "None raised."),
        ]
      : [
          "What was the call?",
          `A call with ${line(input.account, 120)} on ${input.day}, at stage ${line(input.stage, 60)}.`,
          "",
          "What did we learn?",
          bullets(sorted.progress, "Nothing recorded."),
          "",
          "What happens next?",
          bullets(plans, "None agreed."),
          "",
          "What could get in the way?",
          bullets(sorted.problems, "None raised."),
        ];
  return `${header}\n\n${body.join("\n")}\n`;
}

/** The tracker row: the six columns, typed values (RAW), the Doc's link last. */
function trackerRow(input: DigestInput, docUrl: string) {
  return [
    input.day,
    line(input.account, 120),
    line(input.owner, 120),
    line(input.stage, 60),
    line(input.nextStep, 300),
    docUrl,
  ] as const;
}

/** RFC 4180 rows, as the files port reads a Sheet's first tab back. */
export function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** The 1-based row on the tracker's first tab whose link names this Doc, if there is one. */
function trackerRowOf(text: string, docFileId: string) {
  const rows = csvRows(text);
  const index = rows.findIndex((row) => (row[5] ?? "").includes(docFileId));
  return index === -1
    ? undefined
    : { number: index + 1, cells: rows[index] ?? [] };
}

const monthNames = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function itemTitle(day: string) {
  const [year, month, date] = day.split("-");
  const monthName = monthNames[Number(month) - 1] ?? "";
  return `Call digest, ${String(Number(date))} ${monthName} ${year ?? ""}`.trim();
}

/** Counts and ids only: never a note's words, a name, an account or a link (CDT7). */
export type CallTelemetry = Readonly<Record<string, string | number | boolean>>;

export type FileOutcome =
  | {
      readonly filed: true;
      readonly docUrl: string;
      readonly docFileId: string;
      readonly trackerRange: string;
      readonly items: readonly CallItem[];
    }
  | {
      readonly filed: false;
      readonly reason:
        | CallGateRefusal
        | "doc_not_in_folder"
        | "doc_read_back"
        | "row_read_back"
        | "cleanup_failed";
    };

/**
 * One call filed: the note read, the Doc made in the team folder and read back (its folder and its
 * words), the tracker row added and read back (all six cells). Only then is it filed, and the two
 * team items are what the caller keeps. Any read-back that fails says so and claims nothing.
 */
export async function fileCallDigest(
  ports: {
    readonly notes: MeetingNotesPort;
    readonly files: CallFiles;
    readonly note?: ((fields: CallTelemetry) => void) | undefined;
  },
  request: {
    readonly gate: { readonly driveOn: boolean; readonly teamsOn: boolean };
    readonly team: CallTeam | undefined;
    readonly userId: string;
    readonly provider: CallNoteProvider;
    readonly notesAccess: ConnectorAccess;
    readonly filesAccess: ConnectorAccess;
    readonly noteId: string;
    readonly account: string;
    readonly owner: string;
    readonly stage: string;
    readonly nextStep: string | undefined;
    readonly layout: DigestLayout;
    /** Today, YYYY-MM-DD in their time zone, when the note has no day of its own. */
    readonly today: string;
  },
  ctl: Ctl
): Promise<FileOutcome> {
  const note = ports.note ?? (() => undefined);
  const refusal = callDigestGate({
    ...request.gate,
    team: request.team,
    userId: request.userId,
  });
  if (refusal !== undefined || request.team === undefined) {
    note({
      provider: request.provider,
      filed: false,
      reason: refusal ?? "not_a_member",
    });
    return { filed: false, reason: refusal ?? "not_a_member" };
  }
  const team = request.team;
  const read = await ports.notes.read(
    { access: request.notesAccess, noteId: request.noteId },
    ctl
  );
  const day =
    /^\d{4}-\d{2}-\d{2}/u.exec(read.note.startedAt ?? "")?.[0] ?? request.today;
  const input: DigestInput = {
    title: read.note.title,
    day,
    account: request.account,
    owner: request.owner,
    stage: request.stage,
    nextStep: request.nextStep ?? read.actionItems[0] ?? "None agreed",
    attendees: read.note.attendees,
    noteUrl: read.note.url,
    summary: read.summary,
    actionItems: read.actionItems,
  };
  const text = digestText(request.layout, input);
  const name = `${day} ${line(request.account, 80)}: ${line(read.note.title, 80)}`;

  const doc: WorkFile = await ports.files.create(
    {
      access: request.filesAccess,
      name,
      kind: "document",
      folder: { kind: "folder", id: team.folderId },
      source: {
        bytes: new TextEncoder().encode(text),
        mediaType: "text/plain",
      },
    },
    ctl
  );
  /**
   * Nothing filed, so nothing made stays: the Doc goes to their bin and a row added is emptied, as
   * the tracker's own maker does (finding 125). A take-back that fails says so, so the person
   * hears the digest may still be in the folder.
   */
  let rowRange: string | undefined;
  const notFiled = async (
    reason: "doc_not_in_folder" | "doc_read_back" | "row_read_back",
    telemetry: CallTelemetry = {}
  ) => {
    const taken = await Promise.all([
      ports.files
        .trash({ access: request.filesAccess, fileId: doc.id }, ctl)
        .then(({ trashed }) => trashed)
        .catch(() => false),
      rowRange === undefined
        ? true
        : ports.files
            .clearRange(
              {
                access: request.filesAccess,
                fileId: team.trackerFileId,
                range: rowRange,
              },
              ctl
            )
            .then(() => true)
            .catch(() => false),
    ]);
    const outcome = taken.every(Boolean) ? reason : "cleanup_failed";
    note({
      provider: request.provider,
      filed: false,
      reason: outcome,
      ...telemetry,
    });
    return { filed: false, reason: outcome } as const;
  };
  const fileMadeDoc = async (): Promise<FileOutcome> => {
    const parents = await ports.files.parentsOf(
      { access: request.filesAccess, fileId: doc.id },
      ctl
    );
    if (!parents.includes(team.folderId)) {
      return notFiled("doc_not_in_folder");
    }
    const back = await ports.files.read(
      { access: request.filesAccess, fileId: doc.id, maxChars: 40_000 },
      ctl
    );
    const docUrl = doc.url ?? back.file.url;
    const firstLine = text.split("\n")[0] ?? "";
    if (
      docUrl === undefined ||
      !back.text.includes(firstLine) ||
      !back.text.includes(input.nextStep.slice(0, 60))
    ) {
      return notFiled("doc_read_back");
    }

    const row = trackerRow(input, docUrl);
    const added = await ports.files.appendRows(
      {
        access: request.filesAccess,
        fileId: team.trackerFileId,
        tab: undefined,
        rows: [row],
      },
      ctl
    );
    rowRange = added.range;
    const sheet = await ports.files.read(
      {
        access: request.filesAccess,
        fileId: team.trackerFileId,
        maxChars: 40_000,
      },
      ctl
    );
    const found = trackerRowOf(sheet.text, doc.id);
    const whole =
      found !== undefined &&
      row.every((cell, index) => (found.cells[index] ?? "") === cell);
    if (!whole) {
      return notFiled("row_read_back", { docRead: true });
    }
    note({
      provider: request.provider,
      filed: true,
      layout: request.layout,
      docRead: true,
      rowRead: true,
      actionItems: read.actionItems.length,
    });
    const title = itemTitle(day);
    return {
      filed: true,
      docUrl,
      docFileId: doc.id,
      trackerRange: added.range,
      items: [
        {
          teamId: team.teamId,
          userId: request.userId,
          kind: "call-digest",
          ref: doc.id,
          title,
        },
        {
          teamId: team.teamId,
          userId: request.userId,
          kind: "tracker-row",
          ref: `${team.trackerFileId}/${doc.id}`,
          title,
        },
      ],
    };
  };
  try {
    return await fileMadeDoc();
  } catch (cause) {
    // A step that threw after the Doc was made takes it back too, then says what went wrong.
    await notFiled("doc_read_back").catch(() => undefined);
    throw cause;
  }
}

/**
 * A member's leave, disconnect or forget, for their call items: each digest Doc to the bin and
 * each tracker row cleared, with their own connection (they made both), each read back. What is
 * returned as removed is what the caller deletes from `team_items`; anything Drive would not take
 * is returned as kept, so the person can be told plainly rather than told it is gone.
 */
export async function forgetCallItems(
  ports: {
    readonly files: CallFiles;
    readonly note?: ((fields: CallTelemetry) => void) | undefined;
  },
  request: {
    readonly access: ConnectorAccess;
    readonly userId: string;
    readonly items: readonly Pick<CallItem, "userId" | "kind" | "ref">[];
  },
  ctl: Ctl
) {
  const own = request.items.filter((item) => item.userId === request.userId);
  const removed: string[] = [];
  const kept: string[] = [];
  for (const item of own) {
    try {
      if (item.kind === "call-digest") {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One file at a time, within the store's rate.
        const done = await ports.files.trash(
          { access: request.access, fileId: item.ref },
          ctl
        );
        (done.trashed ? removed : kept).push(item.ref);
        continue;
      }
      const [trackerId, docId] = item.ref.split("/");
      if (!trackerId || !docId) {
        kept.push(item.ref);
        continue;
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- The row is found where it is now, then cleared.
      const sheet = await ports.files.read(
        { access: request.access, fileId: trackerId, maxChars: 40_000 },
        ctl
      );
      const found = trackerRowOf(sheet.text, docId);
      if (found === undefined) {
        removed.push(item.ref);
        continue;
      }
      // A range with no tab name is the first tab's, the one `read` gave back.
      const range = `A${String(found.number)}:F${String(found.number)}`;
      // oxlint-disable-next-line eslint/no-await-in-loop -- See above.
      await ports.files.clearRange(
        { access: request.access, fileId: trackerId, range },
        ctl
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- Read back before it is called gone.
      const after = await ports.files.read(
        { access: request.access, fileId: trackerId, maxChars: 40_000 },
        ctl
      );
      (trackerRowOf(after.text, docId) === undefined ? removed : kept).push(
        item.ref
      );
    } catch (cause) {
      if (cause instanceof PortError && cause.code === "connector.not_found") {
        removed.push(item.ref);
      } else {
        kept.push(item.ref);
      }
    }
  }
  ports.note?.({ forgotten: removed.length, kept: kept.length });
  return { removed, kept };
}

/**
 * Which of their call digests say what they asked to forget (decision R3Y4). A digest's team item
 * carries only its day (CDT7), so a forget by word read nothing but "Call digest, 15 Nov 2026" and
 * missed the digest of the call it named. Each of their digests is read here, on their own
 * connection, up to `max`, and its words held to theirs; the words are matched and never kept.
 * A Doc that is gone says nothing; one that cannot be read, or lies past `max`, is `unread`, so
 * the forget can say it could not look rather than say it is gone.
 */
export async function digestsSaying(
  files: Pick<CallFiles, "read">,
  request: {
    readonly access: ConnectorAccess;
    readonly userId: string;
    readonly items: readonly Pick<CallItem, "userId" | "kind" | "ref">[];
    readonly says: (text: string) => boolean;
    readonly max: number;
  },
  ctl: Ctl
) {
  const docs = request.items.filter(
    (item) => item.userId === request.userId && item.kind === "call-digest"
  );
  const saying: string[] = [];
  const unread = docs.slice(request.max).map(({ ref }) => ref);
  for (const { ref } of docs.slice(0, request.max)) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One file at a time, within the store's rate.
      const doc = await files.read(
        { access: request.access, fileId: ref, maxChars: 40_000 },
        ctl
      );
      if (request.says(`${doc.file.name}\n${doc.text}`)) saying.push(ref);
    } catch (cause) {
      if (!(cause instanceof PortError && cause.code === "connector.not_found"))
        unread.push(ref);
    }
  }
  return { saying, unread };
}

// The tracker -------------------------------------------------------------------------------------

/** The tracker's first row as a CSV the store turns into a Sheet: the six columns, nothing else. */
function trackerHeaderCsv() {
  return `${trackerColumns.join(",")}\n`;
}

export type TrackerOutcome =
  | {
      readonly made: true;
      readonly fileId: string;
      readonly url: string | undefined;
    }
  | {
      readonly made: false;
      readonly reason: "tracker_not_in_folder" | "tracker_read_back";
    };

/**
 * The team's call tracker, made once in the team folder (B10's item 5; decision RTP3): a Sheet
 * whose first row is the six columns, read back where it sits (its folder) and what it holds (the
 * six headings, in order) before its id is kept as the team's `trackerRef`. A Sheet that did not
 * land in the folder goes to the bin, so nothing half-made is left in their Drive; one that reads
 * back wrong stays where it is, named, and is never kept as the tracker.
 */
export async function makeCallTracker(
  files: CallFiles,
  request: {
    readonly access: ConnectorAccess;
    readonly folderId: string;
    /** The team's name, which the Sheet's name carries: "<team> calls". */
    readonly teamName: string;
  },
  ctl: Ctl
): Promise<TrackerOutcome> {
  const sheet = await files.create(
    {
      access: request.access,
      name: `${line(request.teamName, 60)} calls`,
      kind: "spreadsheet",
      folder: { kind: "folder", id: request.folderId },
      source: {
        bytes: new TextEncoder().encode(trackerHeaderCsv()),
        mediaType: "text/csv",
      },
    },
    ctl
  );
  const parents = await files.parentsOf(
    { access: request.access, fileId: sheet.id },
    ctl
  );
  if (!parents.includes(request.folderId)) {
    await files
      .trash({ access: request.access, fileId: sheet.id }, ctl)
      .catch(() => undefined);
    return { made: false, reason: "tracker_not_in_folder" };
  }
  const back = await files.read(
    { access: request.access, fileId: sheet.id, maxChars: 4_000 },
    ctl
  );
  const [header = []] = csvRows(back.text);
  const whole = trackerColumns.every(
    (column, index) => (header[index] ?? "").trim() === column
  );
  if (!whole) return { made: false, reason: "tracker_read_back" };
  return { made: true, fileId: sheet.id, url: sheet.url ?? back.file.url };
}
