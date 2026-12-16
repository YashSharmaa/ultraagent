/**
 * Call digests as the agent runs them (field round 2, B10; round 3a, decisions RTP1 to RTP5): the
 * files port as filing needs it, the team's tracker Sheet made once in the team folder, and a
 * member's call items taken out of the team's store when they leave or forget them. The filing
 * and its read-backs are `core/teams/calls.ts`; this file only reaches the person's own Google
 * connection for it. Everything here is behind `features.callDigests` and the team switch.
 */
import type { Ctl } from "@core/ports/common";
import type { ConnectorAccess } from "@core/ports/connector";
import type { FilesPort } from "@core/ports/files";
import type { MeetingNotesPort } from "@core/ports/work-apps";
import {
  digestsSaying,
  fileCallDigest,
  forgetCallItems,
  makeCallTracker,
} from "@core/teams/calls";
import type {
  CallFiles,
  CallItem,
  CallNoteProvider,
  CallTelemetry,
  DigestLayout,
  FileOutcome,
} from "@core/teams/calls";
import type { TeamRole } from "@core/teams/model";
import { productionComposition } from "@compose/production";
import { db } from "@db";
import {
  addTeamItem,
  callDigestItemsOf,
  claimTeamTracker,
  teamForFiling,
} from "@db/services/teams";
import { teams as teamSettings } from "@config/settings";
import { featureOn } from "@agent/lib/commerce/buyer";
import { onGoogleAccount } from "@agent/lib/google-workspace/client";
import { logFailure } from "@agent/lib/messaging/trace";
import { teamsOn } from "@agent/lib/teams/kits";

/** Whether call digests run in this market: the team switch and `callDigests`, both (CDT1). */
export function callDigestsOn(market: string) {
  return teamsOn(market) && featureOn(market, "callDigests");
}

/**
 * The files port as filing uses it, or nothing where the store lacks the three calls filing needs
 * (`parentsOf`, `trash`, `clearRange`): then nothing is filed, rather than filed unchecked.
 */
function callFilesOf(files: FilesPort): CallFiles | undefined {
  if (!files.parentsOf || !files.trash || !files.clearRange) return undefined;
  // Each falls to the safe side should the call be gone: in no folder, not binned, not cleared,
  // which every read-back then reports as not done.
  return {
    create: (request, ctl) => files.create(request, ctl),
    read: (request, ctl) => files.read(request, ctl),
    appendRows: (request, ctl) => files.appendRows(request, ctl),
    parentsOf: (request, ctl) =>
      files.parentsOf?.(request, ctl) ?? Promise.resolve([]),
    trash: (request, ctl) =>
      files.trash?.(request, ctl) ?? Promise.resolve({ trashed: false }),
    clearRange: (request, ctl) =>
      files.clearRange?.(request, ctl) ?? Promise.resolve(),
  };
}

/**
 * Their call digests whose Docs say what a forget by word names (decision R3Y4), read on their
 * own Google connection: the item's title says only the day (CDT7), so the Doc is the one place
 * the call's words are. Nothing is read where they filed no digest. What could not be read, the
 * connection gone included, comes back as `unread`, to be said plainly.
 */
export async function callDigestsSaying(input: {
  readonly userId: string;
  readonly market: string;
  readonly from?: Date | undefined;
  readonly says: (text: string) => boolean;
}): Promise<{
  readonly saying: readonly string[];
  readonly unread: readonly string[];
}> {
  const items = await callDigestItemsOf(db, {
    userId: input.userId,
    from: input.from,
  });
  if (items.length === 0) return { saying: [], unread: [] };
  const stack = productionComposition.stackFor(input.market, {
    asDeployment: true,
  });
  const ctl = (): Ctl => ({
    market: input.market,
    signal: AbortSignal.timeout(20_000),
  });
  try {
    return await onGoogleAccount({
      userId: input.userId,
      stack,
      ability: "files.read",
      ctl,
      execute: (gated, access, callCtl) =>
        digestsSaying(
          gated.files,
          {
            access,
            userId: input.userId,
            items,
            says: input.says,
            max: teamSettings.forgetReadsDigests,
          },
          callCtl
        ),
    });
  } catch (cause) {
    logFailure("call digests read", cause);
    return { saying: [], unread: items.map(({ ref }) => ref) };
  }
}

/**
 * A member's call items out of the team's store, on their own Google connection (they made the
 * Doc and the row): each digest to the bin and each tracker row cleared, each read back. Their
 * rows in `team_items` are already gone, so the team no longer lists them; what the store would not
 * take comes back as `kept`, to be said plainly. With nothing to take, nothing is reached.
 */
export async function callItemsOutOfStore(input: {
  readonly userId: string;
  readonly market: string;
  readonly items: readonly Pick<CallItem, "userId" | "kind" | "ref">[];
}): Promise<{
  readonly removed: readonly string[];
  readonly kept: readonly string[];
}> {
  const own = input.items.filter((item) => item.userId === input.userId);
  if (own.length === 0) return { removed: [], kept: [] };
  const stack = productionComposition.stackFor(input.market, {
    asDeployment: true,
  });
  const ctl = (): Ctl => ({
    market: input.market,
    signal: AbortSignal.timeout(20_000),
  });
  try {
    return await onGoogleAccount({
      userId: input.userId,
      stack,
      ability: "files.write",
      ctl,
      execute: async (gated, access, callCtl) => {
        const files = callFilesOf(gated.files);
        if (!files) return { removed: [], kept: own.map(({ ref }) => ref) };
        return forgetCallItems(
          { files },
          { access, userId: input.userId, items: own },
          callCtl
        );
      },
    });
  } catch (cause) {
    logFailure("call items out of store", cause);
    return { removed: [], kept: own.map(({ ref }) => ref) };
  }
}

export type FileToTeamOutcome =
  | (FileOutcome & { readonly trackerMade?: boolean | undefined })
  | {
      readonly filed: false;
      readonly reason:
        | "tracker_needs_admin"
        | "tracker_not_in_folder"
        | "tracker_read_back"
        | "store_lacks_calls"
        | "left_team";
    };

/**
 * One call filed to one of their teams (B10's item 7, decisions RTP3 and RTP4): the team as filing
 * reads it, through their own member row; its tracker made first if the team has none, by an
 * admin, read back and kept once; then the Doc and the row, each read back (`fileCallDigest`);
 * and only then the two team items, in the store's name so a disconnect finds them. Nothing is
 * said to be filed that a read-back did not find.
 */
export async function fileCallToTeam(input: {
  readonly userId: string;
  readonly teamId: string;
  readonly teamName: string;
  readonly role: TeamRole;
  readonly market: string;
  /** Whether a link could ask for Drive's write at Google now (WA2, AF1), read before the grant. */
  readonly driveOn: boolean;
  readonly notes: {
    readonly port: MeetingNotesPort;
    readonly access: ConnectorAccess;
  };
  readonly files: {
    readonly port: FilesPort;
    readonly access: ConnectorAccess;
  };
  readonly provider: CallNoteProvider;
  readonly noteId: string;
  readonly account: string;
  readonly owner: string;
  readonly stage: string;
  readonly nextStep: string | undefined;
  readonly layout: DigestLayout;
  readonly today: string;
  readonly ctl: Ctl;
  readonly note?: ((fields: CallTelemetry) => void) | undefined;
  /** The chat it was filed from, kept on its two items (WCF8). */
  readonly conversationId?: string | undefined;
}): Promise<FileToTeamOutcome> {
  // Before anything is made in their Drive, a tracker included.
  if (!input.driveOn) return { filed: false, reason: "drive_off" };
  const files = callFilesOf(input.files.port);
  if (!files) return { filed: false, reason: "store_lacks_calls" };
  let team = await teamForFiling(db, input.teamId, input.userId);
  let trackerMade = false;
  if (team && team.folderId !== "" && team.trackerFileId === "") {
    if (input.role !== "admin") {
      return { filed: false, reason: "tracker_needs_admin" };
    }
    const made = await makeCallTracker(
      files,
      {
        access: input.files.access,
        folderId: team.folderId,
        teamName: input.teamName,
      },
      input.ctl
    );
    if (!made.made) return { filed: false, reason: made.reason };
    const kept = await claimTeamTracker(db, {
      teamId: input.teamId,
      userId: input.userId,
      trackerRef: made.fileId,
    });
    if (!kept.ok) {
      await files
        .trash({ access: input.files.access, fileId: made.fileId }, input.ctl)
        .catch(() => undefined);
      return { filed: false, reason: "tracker_needs_admin" };
    }
    // Another admin's landed first: theirs is the tracker, and ours goes to the bin.
    if (!kept.ours) {
      await files
        .trash({ access: input.files.access, fileId: made.fileId }, input.ctl)
        .catch(() => undefined);
    }
    trackerMade = kept.ours;
    team = { ...team, trackerFileId: kept.trackerRef };
  }
  const out = await fileCallDigest(
    { notes: input.notes.port, files, note: input.note },
    {
      gate: { driveOn: input.driveOn, teamsOn: callDigestsOn(input.market) },
      team,
      userId: input.userId,
      provider: input.provider,
      notesAccess: input.notes.access,
      filesAccess: input.files.access,
      noteId: input.noteId,
      account: input.account,
      owner: input.owner,
      stage: input.stage,
      nextStep: input.nextStep,
      layout: input.layout,
      today: input.today,
    },
    input.ctl
  );
  if (!out.filed) return out;
  /* oxlint-disable eslint/no-await-in-loop -- The Doc's item, then its row's. */
  for (const item of out.items) {
    const added = await addTeamItem(db, {
      ...item,
      store: "google",
      conversationId: input.conversationId,
    });
    if (!added.ok) {
      // They left the team while it was filing: what was just made goes with them, as a leave.
      await forgetCallItems(
        { files },
        { access: input.files.access, userId: input.userId, items: out.items },
        input.ctl
      ).catch(() => undefined);
      return { filed: false, reason: "left_team" };
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { ...out, trackerMade };
}
