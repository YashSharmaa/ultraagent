/**
 * Whether one of an app's actions is a read, a change, or never run here (the apps round, CMB3;
 * decision CMCMPTOOLS1). A read is a read only on positive proof, and anything short of it is a
 * change, which asks every time.
 *
 * The proof is the catalogue's own metadata as the reviewed snapshot keeps it, never its prose. The
 * adapter calls an action `read` only when all of these hold, and every rule can only make it a
 * change (`adapters/apps/composio/snapshot.ts`):
 * - its pinned version is hinted read-only and carries no create, update or destructive hint; an
 *   action with no hint at all is a change;
 * - no argument is typed or named as a web address, which would send a value outward;
 * - and at run time the read session lets through only read-only-hinted actions, so a hint changed
 *   since the snapshot is refused by the service itself.
 * The plan's typed read-or-change question and its reviewed per-action overrides are not built
 * (decision CML13).
 *
 * Here, on top: an action that takes or returns a file is never run (a file is staged at the
 * connection service outside zero retention; the snapshot withholds them, and this refuses one that
 * slipped through), and on an app whose changes could move money (`appCatalogue.writesOff`) a
 * change is never run, while its reads still are. On an app whose actions run only on the person's
 * own things (`appCatalogue.onlyTheirOwn`, LinkedIn: WT19), an action is run only where the reviewed
 * list names it, a read or a change alike, so what reads other people or reaches them is refused
 * before anything is asked. Pure.
 */
import type { AppAction } from "@core/ports/apps";
import { appCatalogue } from "@config/settings";

export type ActionVerdict =
  | { readonly kind: "read" }
  | { readonly kind: "change" }
  | {
      readonly kind: "never";
      readonly why: "file" | "writes-off" | "not-their-own";
    };

/** Read, change or never, for one action: a read only on positive proof (see the file's head). */
export function classifyAction(
  action: Pick<AppAction, "app" | "action" | "kind" | "returnsFile">,
  writesOff: readonly string[],
  onlyTheirOwn: Readonly<
    Record<string, readonly string[]>
  > = appCatalogue.onlyTheirOwn
): ActionVerdict {
  if (action.returnsFile) return { kind: "never", why: "file" };
  const listed = Object.hasOwn(onlyTheirOwn, action.app)
    ? onlyTheirOwn[action.app]
    : undefined;
  if (listed !== undefined && !listed.includes(action.action)) {
    return { kind: "never", why: "not-their-own" };
  }
  if (action.kind === "read") return { kind: "read" };
  if (writesOff.includes(action.app))
    return { kind: "never", why: "writes-off" };
  return { kind: "change" };
}
