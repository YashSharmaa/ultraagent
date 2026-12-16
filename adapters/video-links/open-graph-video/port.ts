/**
 * A short video on a social site, read from the Open Graph tags its own page declares for link
 * previews (decision AC4): its title, its caption, and the film itself where the page names a file of
 * it on the site's own servers. A Reel is the first of these. The request says what it is, as our page
 * reader's does, and a page that shows a reader only a sign-in is turned away and said to be: nothing
 * here claims to be a link-preview robot, signs in, or reads a page's scripts.
 */
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import {
  notHandled,
  videoLinkNotFound,
  videoLinkTurnedAway,
} from "@core/ports/video-links";
import type { VideoLinkPort } from "@core/ports/video-links";

const userAgent = "Mozilla/5.0 (compatible; PageReader/1.0)";
const maxPageBytes = 2 * 1024 * 1024;
const maxDescriptionChars = 1500;

/** Each site this reads, the paths that are one video there, and where its films are served from. */
const sites = [
  {
    name: "Instagram",
    hosts: ["instagram.com", "www.instagram.com"],
    paths: /^\/(?:reel|reels|p|tv)\/[A-Za-z0-9_-]{5,40}\/?$/u,
    filmHosts: [".cdninstagram.com", ".fbcdn.net"],
  },
  {
    name: "Facebook",
    hosts: ["facebook.com", "www.facebook.com", "m.facebook.com"],
    paths: /^\/(?:reel\/\d{5,25}|watch\/?)\/?$/u,
    filmHosts: [".fbcdn.net"],
  },
  {
    name: "TikTok",
    hosts: ["tiktok.com", "www.tiktok.com", "m.tiktok.com"],
    paths: /^\/@[A-Za-z0-9._]{1,40}\/video\/\d{5,25}\/?$/u,
    filmHosts: [".tiktokcdn.com", ".tiktokcdn-us.com"],
  },
] as const;

type Site = (typeof sites)[number];

function siteOf(
  raw: string
): { readonly site: Site; readonly url: URL } | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:") return undefined;
  const host = url.hostname.toLowerCase();
  const site = sites.find(
    (each) =>
      each.hosts.some((name) => name === host) && each.paths.test(url.pathname)
  );
  return site ? { site, url } : undefined;
}

const entities = [
  ["&amp;", "&"],
  ["&quot;", '"'],
  ["&#39;", "'"],
  ["&#x27;", "'"],
  ["&lt;", "<"],
  ["&gt;", ">"],
] as const;

function decoded(value: string) {
  return value.replaceAll(
    /&(?:amp|quot|#39|#x27|lt|gt);/gu,
    (entity) => entities.find(([from]) => from === entity)?.[1] ?? entity
  );
}

/** Each `<meta property="og:…" content="…">` a page declares, by its name, first one winning. */
export function openGraphOf(markup: string) {
  const found = new Map<string, string>();
  for (const tag of markup.match(/<meta\b[^>]*>/giu) ?? []) {
    const name = /\b(?:property|name)\s*=\s*["']([^"']+)["']/iu.exec(tag)?.[1];
    const content = /\bcontent\s*=\s*["']([^"']*)["']/iu.exec(tag)?.[1];
    if (name === undefined || content === undefined) continue;
    const key = name.toLowerCase();
    if (!found.has(key)) found.set(key, decoded(content).trim());
  }
  return found;
}

async function capped(response: Response, maxBytes: number) {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  /* oxlint-disable eslint/no-await-in-loop -- A body is read a chunk at a time, up to a cap. */
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return new Uint8Array(Buffer.concat(chunks));
}

export function createOpenGraphVideoPort(deps: AdapterDeps): VideoLinkPort {
  const get = (url: string, ctl: Ctl, accept: string) =>
    deps.fetch(url, {
      headers: { "user-agent": userAgent, accept, "accept-language": "en" },
      redirect: "manual",
      signal: ctl.signal,
    });

  return {
    handles: (url) => siteOf(url) !== undefined,
    async read(request, ctl) {
      const found = siteOf(request.url);
      if (!found) throw notHandled(request.url);
      const { site } = found;
      // The page alone: a share id in the link (igsh, si) says who shared it, and never goes
      // to the site, as the YouTube reader leaves its query off (finding 191). A Facebook
      // watch link names its video in `v`, which is all of its query that goes.
      const url = new URL(`${found.url.origin}${found.url.pathname}`);
      const watched = found.url.searchParams.get("v");
      if (site.name === "Facebook" && watched !== null) {
        url.searchParams.set("v", watched);
      }
      const page = await get(url.href, ctl, "text/html");
      if (page.status === 404 || page.status === 410) {
        throw new PortError(
          videoLinkNotFound,
          `${site.name} has no such video.`
        );
      }
      if (page.status !== 200) {
        // A redirect from here is to a sign-in or a cookie wall, never to the video.
        throw new PortError(
          videoLinkTurnedAway,
          `${site.name} would not show that video to a reader.`,
          { retryable: page.status >= 500 }
        );
      }
      const markup = await capped(page, maxPageBytes);
      const tags = openGraphOf(
        markup === undefined ? "" : Buffer.from(markup).toString("utf8")
      );
      const title = tags.get("og:title");
      const film = tags.get("og:video:secure_url") ?? tags.get("og:video");
      if (title === undefined && film === undefined) {
        throw new PortError(
          videoLinkTurnedAway,
          `${site.name} shows that video only to someone signed in.`
        );
      }
      const description = tags.get("og:description");
      const duration = Number(tags.get("video:duration") ?? "");
      let video: { bytes: Uint8Array; mediaType: string } | undefined;
      if (film !== undefined && request.maxVideoBytes > 0) {
        const filmUrl = URL.canParse(film) ? new URL(film) : undefined;
        // Only the site's own servers, so a page cannot send this reader anywhere else.
        const ownServer =
          filmUrl?.protocol === "https:" &&
          site.filmHosts.some((suffix) =>
            filmUrl.hostname.toLowerCase().endsWith(suffix)
          );
        if (filmUrl && ownServer) {
          const answer = await get(filmUrl.href, ctl, "video/*").catch(
            () => undefined
          );
          const type = answer?.headers.get("content-type") ?? "";
          if (answer?.status === 200 && type.startsWith("video/")) {
            const bytes = await capped(answer, request.maxVideoBytes);
            if (bytes !== undefined && bytes.byteLength > 0) {
              video = { bytes, mediaType: type.split(";")[0] ?? "video/mp4" };
            }
          }
        }
      }
      return {
        site: site.name,
        url: url.href,
        title,
        durationSeconds:
          Number.isFinite(duration) && duration > 0 ? duration : undefined,
        description:
          description === undefined
            ? undefined
            : description.slice(0, maxDescriptionChars),
        chapters: [],
        noTranscript: "none_offered",
        video,
      };
    },
  };
}
