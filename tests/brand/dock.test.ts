/**
 * The dock and the menu of every signed-in page (the founder, 2026-11-26; WD1, WD2): the short pages
 * and the React frame draw the same four places in the same order with the same names for a screen
 * reader, mark the place they are on, hold Log out as a form posting to the account's own sign-out,
 * keep room under the last row so the bar never covers it, and give every target 48 px. The
 * confirmed vault carries it, a page still waiting for its code carries none, and a private page's
 * mark still links nowhere.
 */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { placesCopy } from "@config/copy";
import { dockHtml, dockPlaces, dockRules, menuHtml } from "@core/brand/dock";
import { worldShortPage } from "@core/brand/page";
import { WorldFrame } from "@web/components/world/frame";

const words = placesCopy.dock;

/** The dock's links, in order: where each goes, its name for a screen reader, and its mark. */
const dockLinksOf = (page: string) =>
  [
    ...(
      /<nav[^>]*class="(?:world-)?dock"[^>]*>(?<links>.*?)<\/nav>/u.exec(page)
        ?.groups?.links ?? ""
    ).matchAll(
      /<a(?<attributes>[^>]*)>.*?<span[^>]*>(?<label>[^<]+)<\/span>/gu
    ),
  ].map(({ groups }) => ({
    href: /href="(?<href>[^"]+)"/u.exec(groups?.attributes ?? "")?.groups?.href,
    label: groups?.label,
    current: /aria-current="(?<current>[a-z]+)"/u.exec(groups?.attributes ?? "")
      ?.groups?.current,
  }));

const short = (place: (typeof dockPlaces)[number]["place"] | undefined) =>
  worldShortPage({
    title: "t",
    heading: "h",
    body: "<p>b</p>",
    productName: controlPlane.product.name,
    chrome: {
      home: "/account",
      menu: menuHtml(words),
      dock: dockHtml(words, place, false, true),
    },
  });

const expected = (current: string | undefined) =>
  dockPlaces.map(({ place, href }) => ({
    href,
    label: words.places[place],
    current: place === current ? "page" : undefined,
  }));

describe("the dock (WD1)", () => {
  it("names four places, in order, each on our own origin, the same in the short page and the React frame", () => {
    const frame = renderToStaticMarkup(
      WorldFrame({ children: undefined, dock: "vault", vaultOpen: true })
    );
    expect(dockLinksOf(short("vault"))).toEqual(expected("vault"));
    expect(dockLinksOf(frame)).toEqual(expected("vault"));
    expect(dockPlaces.map(({ place }) => place)).toEqual([
      "vault",
      "people",
      "invites",
      "settings",
    ]);
  });

  // The site audit of 2026-11-28: behind a vendor's edge /vault answers 404, so the dock draws the
  // vault only on positive proof that it is served (LND5), and always on the vault's own page.
  it("draws the vault only where this deployment serves it, in both", () => {
    const shut = dockHtml(words, "people", false, false);
    expect(shut).not.toContain('href="/vault"');
    expect(dockLinksOf(shut).map((link) => link.href)).toEqual([
      "/account/people",
      "/account/invites",
      "/account",
    ]);
    const frame = renderToStaticMarkup(
      WorldFrame({ children: undefined, dock: "elsewhere", vaultOpen: false })
    );
    expect(frame).toContain("world-dock");
    expect(frame).not.toContain('href="/vault"');
    expect(dockHtml(words, "vault", false, false)).toContain('href="/vault"');
    expect(dockHtml(words, "people", false, true)).toContain('href="/vault"');
  });

  it("marks only the place they are on, and none on a page the menu holds", () => {
    for (const { place } of dockPlaces) {
      expect(
        dockLinksOf(short(place)).filter((link) => link.current !== undefined)
      ).toHaveLength(1);
    }
    expect(
      dockLinksOf(
        renderToStaticMarkup(
          WorldFrame({ children: undefined, dock: "elsewhere" })
        )
      ).filter((link) => link.current !== undefined)
    ).toEqual([]);
  });

  it("is called something a screen reader says, and draws only pictures it skips", () => {
    const page = short("people");
    expect(page).toContain(`<nav class="dock" aria-label="${words.label}">`);
    for (const drawing of page.matchAll(/<svg class="dock-art"[^>]*>/gu)) {
      expect(drawing[0]).toContain('aria-hidden="true"');
    }
  });

  it("keeps room under the last row, floats clear of the home indicator, and gives each place 48 px", () => {
    const rules = dockRules.join("");
    expect(rules).toMatch(/\.frame\.docked\{padding-bottom:calc\(7rem/u);
    expect(rules).toMatch(/safe-area-inset-bottom/u);
    expect(rules).toMatch(/\.dock a\{[^}]*width:3rem;height:3rem/u);
    const app = readFileSync("app/styles/brand/world-app.css", "utf8");
    expect(app).toMatch(/\.world-docked \{\s*padding-bottom: calc\(7rem/u);
    expect(app).toMatch(
      /\.world \.world-dock a \{[^}]*width: 3rem;\s*height: 3rem/u
    );
    expect(short("vault")).toContain('<div class="frame docked">');
  });

  it("is on the confirmed vault, and not while the vault waits for its code", () => {
    const page = readFileSync("app/vault/(form)/page.tsx", "utf8");
    const layout = readFileSync("app/vault/layout.tsx", "utf8");
    expect(layout).not.toContain("<WorldFrame");
    const waiting = page.slice(
      page.indexOf("if (scope instanceof UnconfirmedError)"),
      page.indexOf("const items = await readVaultItems")
    );
    expect(waiting).toContain("<WorldFrame>");
    expect(waiting).not.toContain("dock=");
    expect(page).toContain('<WorldFrame dock="vault">');
  });

  it("is on no React page that does not ask for it: a private page's mark still links nowhere", () => {
    const frame = renderToStaticMarkup(WorldFrame({ children: undefined }));
    expect(frame).not.toContain("world-dock");
    expect(frame).not.toContain("<details");
    expect(frame).not.toContain("<a ");
  });
});

describe("the menu (WD2)", () => {
  it("holds Memory, their chat and Log out, which posts to the account's own sign-out, in both", () => {
    const frame = renderToStaticMarkup(
      WorldFrame({ children: undefined, dock: "vault" })
    );
    for (const page of [short("vault"), frame]) {
      const menu = /<details class="(?:world-)?menu">.*?<\/details>/u.exec(
        page
      )?.[0];
      expect(menu).toBeDefined();
      expect(menu).toContain('href="/memory"');
      expect(menu).toContain('href="/account/chat"');
      expect(menu).toMatch(
        /<form (?:method="post" action="\/account\/signout"|action="\/account\/signout" method="post")>/u
      );
      expect(menu).toContain(words.logOut);
      expect(menu).toContain(`aria-label="${words.more}"`);
    }
  });

  it("is its three dots alone in the React frame: the frame's disclosure chevron is not drawn on it", () => {
    // Every `<details>` in the frame draws a chevron after its summary (`.world details >
    // summary::after`); on the menu's round button it fell under the dots (WD14's screenshots).
    const app = readFileSync("app/styles/brand/world-app.css", "utf8");
    expect(app).toMatch(/\.world details > summary::after \{/u);
    expect(app).toMatch(
      /\.world \.world-menu > summary::after \{\s*content: none;\s*\}/u
    );
  });
});
