/**
 * What a stand-in cannot do through its connection here yet (OLK17, OLK13's narrower line):
 * for an app whose main use the reviewed snapshot withholds as files (`appCatalogue.notYetThrough`:
 * Slack's messages, Teams' chat and channel messages, Notion's search and changes), the words of
 * `copy.connect.apps.notYet`, unless every one of its listed actions is offered here. The link, the
 * connected line, the turn that resumes, app-find and connect-account all say it from here, so none
 * of them promises reading what the connection cannot read. Pure: the caller hands over what the
 * catalogue offers, and one it could not read offers nothing, so nothing is promised that was not
 * seen (fails closed).
 */
import controlPlane from "@config/control-plane";
import { appCatalogue } from "@config/settings";
import type { AppAction } from "@core/ports/apps";

const lists: Readonly<Record<string, readonly string[]>> =
  appCatalogue.notYetThrough;

/** Whether this app has a reviewed list of what it may not do yet, so its offer is worth reading. */
export function mayBeNotYet(app: string) {
  return Object.hasOwn(lists, app);
}

/** The words for what this app cannot do here yet, from the actions offered here; or nothing. */
export function notYetWith(
  app: string,
  offered: readonly Pick<AppAction, "action">[]
): string | undefined {
  const words: Readonly<Record<string, string>> =
    controlPlane.copy.connect.apps.notYet;
  const listed = Object.hasOwn(lists, app) ? lists[app] : undefined;
  const said = Object.hasOwn(words, app) ? words[app] : undefined;
  if (listed === undefined || said === undefined) return undefined;
  const here = new Set(offered.map((one) => one.action));
  return listed.every((action) => here.has(action)) ? undefined : said;
}
