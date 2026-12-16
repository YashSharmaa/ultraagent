/**
 * The dock and the menu on a signed-in page the agent's server writes (WD1, WD2): the place marked
 * as the page itself, or with `under` as the section of a page under it (the welcome and the
 * disconnect confirm sit under Settings), drawn by `core/brand/dock.ts` from `placesCopy.dock`.
 */
import { placesCopy } from "@config/copy";
import { dockHtml, menuHtml, signedInHome } from "@core/brand/dock";
import type { DockPlace } from "@core/brand/dock";
import { publicVaultOrigin } from "@shared/environment/origin";

/** The dock draws the vault only where this deployment serves it (LND5). */
export function signedInChrome(current: DockPlace | undefined, under = false) {
  return {
    home: signedInHome,
    menu: menuHtml(placesCopy.dock),
    dock: dockHtml(
      placesCopy.dock,
      current,
      under,
      publicVaultOrigin() !== undefined
    ),
  };
}
