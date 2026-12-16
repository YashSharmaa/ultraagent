/**
 * How a workspace entry reads to a model (decision HX164): metadata only. Its ref, its place, its
 * name (ours for a file they sent, which never carries their own file name, HX14), what it is, its
 * size, the day it came and through which chat, until when it is kept, a made file's version, and
 * a long job's state and progress as numbers. Never a word from inside a file.
 */
import { dayWords, placeFolder, progressStage } from "@core/compute/workspace";
import { originalKindWords, sizeWords } from "@core/media/originals";
import type { OriginalKind } from "@core/media/originals";
import { channelNameOf } from "@core/rights/copy";
import type { WorkspaceEntry } from "./places";

const otherKindWords = {
  folder: "a code job's working folder, inside their project",
  job: "a long job's record",
} as const;

function whatOf(entry: WorkspaceEntry) {
  return entry.kind === "folder" || entry.kind === "job"
    ? otherKindWords[entry.kind]
    : originalKindWords(entry.kind satisfies OriginalKind);
}

export function entryView(entry: WorkspaceEntry, timeZone: string | undefined) {
  const base = {
    ref: entry.ref,
    place: placeFolder(
      entry.place,
      entry.place === "projects" ? entry.name : undefined
    ),
    name: entry.name,
    what: whatOf(entry),
    came: dayWords(entry.createdAt, timeZone, true),
    via: entry.channel === "" ? undefined : channelNameOf(entry.channel),
    kept_until: dayWords(entry.keptUntil, timeZone),
  };
  switch (entry.place) {
    case "in":
      return {
        ...base,
        size: sizeWords(entry.bytes),
        how:
          entry.original.source === "link"
            ? "by their upload link"
            : "in the chat",
      };
    case "out":
      return {
        ...base,
        size: sizeWords(entry.bytes),
        version: `${String(entry.version)} of ${String(entry.of)}`,
      };
    case "projects":
      return {
        ...base,
        project_size:
          entry.projectBytes > 0 ? sizeWords(entry.projectBytes) : undefined,
      };
    case "jobs":
      return {
        ...base,
        state: entry.state,
        progress:
          entry.progress === undefined
            ? undefined
            : progressStage(entry.progress),
      };
    default:
      return base;
  }
}
