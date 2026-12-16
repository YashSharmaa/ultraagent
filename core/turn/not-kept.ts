/**
 * Their files did not fit their workspace, so none was kept for code (HX171): the turn is told in
 * `note/media.not-kept`'s words with why in a seed of its own (no workspace where they are, or the
 * quota it stopped at, its figures in number slots), or in `note/media.not-kept-full`'s where
 * nothing says why (registry batch 5, decision PRG163). Why is the quota's own figures, never words:
 * the sentences that once filled the line's trusted slot were code's (the workspace's quota words,
 * PRG166), and are seeds since the registry release (PRG210), byte for byte. Here, beside the
 * turn's other note builders, so the golden capture of the code before the move is checked against
 * what the turn's sender builds (decision PRG166). Pure.
 */
import type { WorkspaceQuota } from "../compute/workspace";
import { joinRegistered } from "../control-plane/registry/join";
import type { RegistryView } from "../control-plane/registry/snapshot";

/** Why nothing was kept: no workspace where they are, or the limit their quota stopped at. */
export type NotKeptWhy =
  | { readonly over: "none" }
  | {
      readonly over: "bytes" | "files" | "jobs";
      readonly quota: WorkspaceQuota;
    };

const mebibyte = 1024 * 1024;

/**
 * A quota's size as the line says it, in whole megabytes, as `sizeWords` writes every quota there
 * is (all of 100 MB or more). A smaller one has no seed to say it in, so it is refused.
 */
function megabytesOf(quota: WorkspaceQuota) {
  if (quota.bytes < 100 * mebibyte) {
    throw new RangeError("A quota under 100 MB has no words for the line.");
  }
  return Math.round(quota.bytes / mebibyte);
}

function reasonOf(prompts: RegistryView, why: NotKeptWhy) {
  if (why.over === "none") {
    return prompts.text("note/media.not-kept.no-workspace");
  }
  if (why.over === "bytes") {
    return prompts.text("note/media.not-kept.bytes", {
      megabytes: megabytesOf(why.quota),
    });
  }
  if (why.over === "files") {
    return prompts.text("note/media.not-kept.files", {
      count: why.quota.files,
    });
  }
  return prompts.text("note/media.not-kept.jobs", {
    count: why.quota.jobsAtOnce,
    unit: why.quota.jobsAtOnce === 1 ? "job" : "jobs",
  });
}

export function notKeptNote(
  prompts: RegistryView,
  why: NotKeptWhy | undefined
) {
  return why === undefined
    ? prompts.text("note/media.not-kept-full")
    : joinRegistered(
        [prompts.text("note/media.not-kept"), reasonOf(prompts, why)],
        " "
      );
}
