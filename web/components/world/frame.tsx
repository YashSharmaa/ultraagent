import type { ReactNode } from "react";
import controlPlane from "@config/control-plane";
import { placesCopy } from "@config/copy";
import {
  dockDrawings,
  dockLinks,
  logOutAction,
  menuLinks,
  moreDots,
  signedInHome,
} from "@core/brand/dock";
import type { DockPlace, DockPiece } from "@core/brand/dock";
import { markDrawing } from "@core/brand/page";
import { publicVaultOrigin } from "@shared/environment/origin";

/**
 * The mark (a U whose last stroke has lifted off as a dot), drawn from the one shape in core: the U
 * in the text's colour and the dot in the world's orange (`.mark-dot` in world-app.css).
 */
function WorldMark({
  className = "world-mark",
}: {
  readonly className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      focusable="false"
      viewBox={markDrawing.viewBox}
    >
      <path
        d={markDrawing.stroke}
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth={markDrawing.strokeWidth}
      />
      <circle
        className="mark-dot"
        cx={markDrawing.dot.cx}
        cy={markDrawing.dot.cy}
        r={markDrawing.dot.r}
      />
    </svg>
  );
}

/** A drawing from `core/brand/dock.ts`, piece by piece, as the server pages draw it. */
function Drawing({
  className,
  pieces,
}: {
  readonly className: string;
  readonly pieces: readonly DockPiece[];
}) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      focusable="false"
      viewBox="0 0 24 24"
    >
      {/* Each piece keyed by its own numbers: a drawing never holds the same piece twice. */}
      {pieces.map((piece) =>
        piece.tag === "rect" ? (
          <rect
            height={piece.height}
            key={JSON.stringify(piece)}
            rx={piece.rx}
            width={piece.width}
            x={piece.x}
            y={piece.y}
          />
        ) : piece.tag === "circle" ? (
          <circle
            cx={piece.cx}
            cy={piece.cy}
            key={JSON.stringify(piece)}
            r={piece.r}
          />
        ) : (
          <path d={piece.d} key={JSON.stringify(piece)} />
        )
      )}
    </svg>
  );
}

/**
 * The menu at the far end of the mark's row (WD2): a disclosure, so it works with no script, holding
 * Memory, their chat and Log out, which posts to the account's own sign-out.
 */
function WorldMenu() {
  const words = placesCopy.dock;
  return (
    <details className="world-menu">
      <summary aria-label={words.more} title={words.more}>
        <Drawing className="world-menu-art" pieces={moreDots} />
      </summary>
      <ul className="world-menu-panel">
        {menuLinks.map((link) => (
          <li key={link.href}>
            <a href={link.href}>{words[link.item]}</a>
          </li>
        ))}
        <li>
          <form action={logOutAction} method="post">
            <button type="submit">{words.logOut}</button>
          </form>
        </li>
      </ul>
    </details>
  );
}

/**
 * The dock at the foot of every signed-in page (WD1): its places, the current one marked, and the
 * vault only where this deployment serves it (`vaultOpen`, LND5).
 */
function WorldDock({
  current,
  vaultOpen,
}: {
  readonly current: DockPlace | undefined;
  readonly vaultOpen: boolean;
}) {
  const words = placesCopy.dock;
  return (
    <nav aria-label={words.label} className="world-dock">
      <ul>
        {dockLinks(words, current, false, vaultOpen).map((link) => (
          <li key={link.href}>
            <a aria-current={link.current} href={link.href} title={link.label}>
              <Drawing
                className="world-dock-art"
                pieces={dockDrawings[link.place]}
              />
              <span className="sr-only">{link.label}</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/**
 * A screen in soft daylight (face round, decisions FCS8 and FCS20): the mark upper left, then the page's
 * own <main>. `read` is for a page people read (the trust pages), which arrives faster and sets
 * its text at a reading size; `home` makes the mark a link to the public record, for public pages
 * only, since a private page (the vault, a one-time link) has nowhere to go. `dock` is for a page
 * of someone signed in (the confirmed vault and memory pages, WD1 and WD2): the dock at the foot
 * with that place marked, the menu at the far end of the mark's row, and the mark going to their
 * account. It took the place of the quiet text nav (WEB-4, WD13).
 */
export function WorldFrame({
  children,
  read = false,
  home,
  dock,
  vaultOpen = publicVaultOrigin() !== undefined,
}: {
  readonly children: ReactNode;
  readonly read?: boolean;
  readonly home?: string;
  /**
   * A signed-in page (WD1): the dock with this place marked (none on a page the menu holds, such
   * as Memory), and the menu in the nav's place.
   */
  readonly dock?: DockPlace | "elsewhere";
  /** Whether this deployment serves the vault, so the dock may draw it (LND5). */
  readonly vaultOpen?: boolean;
}) {
  if (dock !== undefined) {
    return (
      <div className="world world-docked" data-mode={read ? "read" : "operate"}>
        <header className="world-top">
          <a
            aria-label={controlPlane.product.name}
            className="world-home"
            href={signedInHome}
          >
            <WorldMark />
          </a>
          <WorldMenu />
        </header>
        {children}
        <footer className="world-foot">{controlPlane.product.name}</footer>
        <WorldDock
          current={dock === "elsewhere" ? undefined : dock}
          vaultOpen={vaultOpen}
        />
      </div>
    );
  }
  return (
    <div className="world" data-mode={read ? "read" : "operate"}>
      <header className="world-top">
        {home === undefined ? (
          <WorldMark />
        ) : (
          <a
            aria-label={controlPlane.product.name}
            className="world-home"
            href={home}
          >
            <WorldMark />
          </a>
        )}
      </header>
      {children}
    </div>
  );
}
