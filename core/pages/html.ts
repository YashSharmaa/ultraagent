/**
 * The two things every part of a page does with a word or an address: escape it, and make a link
 * only of an ordinary web address, opened with nothing sent about this page. Pure.
 */

export function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** A word with its line breaks kept, as a page shows a paragraph someone wrote. */
export function escapedLines(text: string) {
  return escaped(text).replaceAll("\n", "<br>");
}

/** The address, when it is an ordinary web address, else undefined. */
export function webAddress(url: string | undefined) {
  if (url === undefined) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed
      : undefined;
  } catch {
    return undefined;
  }
}

/** A site's name as a person reads it: its host, without the www. */
export function siteName(url: URL) {
  return url.hostname.replace(/^www\./u, "");
}

/** A link out, or the words alone when the address is not one to follow. */
export function linkOut(url: string | undefined, label: string) {
  const parsed = webAddress(url);
  if (!parsed) return escaped(label);
  return `<a href="${escaped(parsed.href)}" rel="noopener noreferrer nofollow" target="_blank">${escaped(label)}</a>`;
}
