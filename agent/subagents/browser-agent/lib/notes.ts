/**
 * The browser worker's own notes to the model, in the registry's words (BW27, BW30): why a field
 * took nothing and what to try next, the suggestions a field drew, and where a job may go on from
 * its site. Read through the worker's task's pinned view, as `capture_browser_image` reads its
 * notes; where that view cannot be read (a process that has never read the registry, a failed
 * read), the seed's own words as deployed, as `feedbackNoteText` falls back, so an error that
 * already happened is never lost to a second one.
 */
import type { ArtifactId } from "@config/prompts/manifest";
import { promptSeeds } from "@config/prompts/seeds";
import { fillTemplate } from "@core/control-plane/registry/fill";
import type { SlotValuesFor } from "@core/control-plane/registry/fill";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { turnPrompts } from "@agent/lib/registry/turn";

type BrowserNoteId = Extract<ArtifactId, `note/browser.${string}`>;

/** What a note needs of a tool's context: whose task it is, for the task's pinned view. */
interface NoteContext {
  readonly session: {
    readonly auth: Parameters<typeof taskWorkerIdentity>[0];
  };
}

const deployed = new Map(promptSeeds.map((seed) => [seed.id, seed]));

/** A browser note's words, its slots filled with code's own values. */
export async function browserNote<const TId extends BrowserNoteId>(
  context: NoteContext | undefined,
  id: TId,
  filled?: SlotValuesFor<TId>
): Promise<string> {
  if (context !== undefined) {
    try {
      const identity = taskWorkerIdentity(context.session.auth);
      const prompts = await turnPrompts({
        taskId: identity?.taskId,
        market: identity?.market ?? "",
      });
      return prompts.text(id, filled).text;
    } catch {
      // The seed's own words below.
    }
  }
  const seed = deployed.get(id);
  if (seed === undefined) throw new Error(`The registry has no "${id}".`);
  return fillTemplate(seed.body, seed.slots, filled, id).trim();
}
