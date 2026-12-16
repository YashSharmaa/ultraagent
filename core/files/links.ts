/**
 * A link to a file store the person shared, read for where a made file should go (field round 2,
 * B5; decisions DFO1 to DFO4): Google Drive and its Docs, Sheets and Slides, a shared drive,
 * SharePoint, and OneDrive in both its forms. The destination follows the link: a folder is where
 * the file goes, and a file's own link says only which store.
 *
 * Only the exact hosts count, over `https:`, with no user name or password in front of the host
 * and no port of its own, so a lookalike (`docs.google.com.example.net`, `drive-google.com`,
 * `sharepoint.com.example.io`, `onedrive.live.com@example.org`) is not one. Pure: nothing here
 * reaches the store, and a link is never trusted for more than which store and which id it names.
 */

const storeKinds = ["google-drive", "sharepoint", "onedrive"] as const;
export type StoreKind = (typeof storeKinds)[number];

const storeLinkKinds = [
  "file",
  "folder",
  "shared-drive",
  "document",
  "spreadsheet",
  "presentation",
] as const;
export type StoreLinkKind = (typeof storeLinkKinds)[number];

export interface StoreLink {
  readonly store: StoreKind;
  readonly kind: StoreLinkKind;
  /** Google's own id for it. Undefined for a Microsoft link, which Graph redeems as it is. */
  readonly id: string | undefined;
  /** The link as shared, with nothing after `#`. */
  readonly url: string;
}

/** A Google id: letters, digits, `-` and `_`, as Drive mints them. */
const googleId = /^[\w-]{10,200}$/u;
/** A shared drive's own id starts `0A` and is 19 characters (Drive API, `drives` resource). */
const sharedDriveId = /^0A[\w-]{17}$/u;
/** A SharePoint tenant's host, or its OneDrive for work (`<tenant>-my`). One label, no more. */
const sharePointHost =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.sharepoint\.com$/u;
/** SharePoint's short link kinds: `:w:` Word, `:x:` Excel, `:p:` PowerPoint, `:f:` folder... */
const sharePointMark = /^\/:([a-z]):\//u;

const docsKinds: ReadonlyMap<string, StoreLinkKind> = new Map([
  ["document", "document"],
  ["spreadsheets", "spreadsheet"],
  ["presentation", "presentation"],
]);

const markKinds: ReadonlyMap<string, StoreLinkKind> = new Map([
  ["w", "document"],
  ["x", "spreadsheet"],
  ["p", "presentation"],
  ["f", "folder"],
  ["b", "file"],
  ["t", "file"],
  ["u", "file"],
  ["v", "file"],
  ["i", "file"],
]);

function parsed(text: string) {
  const trimmed = text.trim();
  if (!URL.canParse(trimmed)) return undefined;
  const url = new URL(trimmed);
  if (url.protocol !== "https:") return undefined;
  // A user name or password in front of the host is how a lookalike hides the real one.
  if (url.username !== "" || url.password !== "") return undefined;
  if (url.port !== "") return undefined;
  url.hash = "";
  return url;
}

/** `/d/<id>` or `/folders/<id>` in a path, after any `/u/<n>` account part. */
function idAfter(segments: readonly string[], marker: string) {
  const at = segments.indexOf(marker);
  const id = at === -1 ? undefined : segments[at + 1];
  return id !== undefined && googleId.test(id) ? id : undefined;
}

function googleLink(url: URL): StoreLink | undefined {
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter((part) => part !== "");
  const link = (kind: StoreLinkKind, id: string | undefined) =>
    id === undefined
      ? undefined
      : { store: "google-drive" as const, kind, id, url: url.toString() };
  if (host === "docs.google.com") {
    const [first] = segments;
    const kind = first === undefined ? undefined : docsKinds.get(first);
    return kind === undefined ? undefined : link(kind, idAfter(segments, "d"));
  }
  if (host !== "drive.google.com") return undefined;
  const folder = idAfter(segments, "folders");
  if (folder !== undefined) {
    return link(sharedDriveId.test(folder) ? "shared-drive" : "folder", folder);
  }
  if (segments[0] === "file") return link("file", idAfter(segments, "d"));
  // The older forms: `/open?id=`, `/uc?id=` and `/drive/folders/...` handled above.
  if (segments[0] === "open" || segments[0] === "uc") {
    const id = url.searchParams.get("id") ?? undefined;
    return link("file", id !== undefined && googleId.test(id) ? id : undefined);
  }
  return undefined;
}

function microsoftLink(url: URL): StoreLink | undefined {
  const host = url.hostname.toLowerCase();
  const shown = url.toString();
  if (sharePointHost.test(host)) {
    const store = host.endsWith("-my.sharepoint.com")
      ? "onedrive"
      : "sharepoint";
    const mark = sharePointMark.exec(url.pathname)?.[1];
    if (mark !== undefined) {
      const kind = markKinds.get(mark);
      return kind === undefined
        ? undefined
        : { store, kind, id: undefined, url: shown };
    }
    // A plain path into a site's library or a person's OneDrive: a folder unless it names a file.
    let path: string;
    try {
      path = decodeURIComponent(url.pathname).toLowerCase();
    } catch {
      return undefined;
    }
    if (!/^\/(?:sites|teams|personal)\//u.test(path)) return undefined;
    const kind: StoreLinkKind = /\.(?:docx?|xlsx?|pptx?|pdf|csv|txt)$/u.test(
      path
    )
      ? "file"
      : "folder";
    return { store, kind, id: undefined, url: shown };
  }
  if (host === "1drv.ms") {
    const mark = url.pathname.split("/").find((part) => part !== "");
    if (mark === undefined || url.pathname.length < 4) return undefined;
    const kind = markKinds.get(mark) ?? "file";
    return { store: "onedrive", kind, id: undefined, url: shown };
  }
  if (host === "onedrive.live.com") {
    const has = (name: string) => url.searchParams.has(name);
    if (!(has("id") || has("resid") || has("cid") || has("redeem"))) {
      return undefined;
    }
    const path = url.pathname.toLowerCase();
    const kind: StoreLinkKind =
      path.includes("edit") || path.includes("view") ? "file" : "folder";
    return { store: "onedrive", kind, id: undefined, url: shown };
  }
  return undefined;
}

/** What a link is in a store we know, or undefined for anything else, lookalikes included. */
export function storeLinkOf(text: string): StoreLink | undefined {
  const url = parsed(text);
  if (url === undefined) return undefined;
  return googleLink(url) ?? microsoftLink(url);
}

/** Every store link in some words, in the order they were written. */
export function storeLinksIn(text: string): readonly StoreLink[] {
  return [...text.matchAll(/https:\/\/[^\s<>"')\]]+/gu)].flatMap(([found]) => {
    const link = storeLinkOf(found.replace(/[.,;:!?]+$/u, ""));
    return link === undefined ? [] : [link];
  });
}

/** Whether a link is a place to put a file, rather than a file of its own. */
export function isFolderLink(link: StoreLink) {
  return link.kind === "folder" || link.kind === "shared-drive";
}

/** The provider whose grant reaches a store. */
export function providerOfStore(store: StoreKind) {
  return store === "google-drive"
    ? ("google" as const)
    : ("microsoft" as const);
}
