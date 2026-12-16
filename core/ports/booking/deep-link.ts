/**
 * The deep-link builder every on-demand provider shares (decision ODC4). A provider's adapter
 * owns its template, host and all, since only an adapter may name a host; this fills it in.
 *
 * Links are https universal links or app links only: on a phone with the app they open it, and
 * without it they open the provider's site, so one tap works either way. A custom app scheme
 * (`provider://`) is refused, because a phone without the app shows an error for it. A value
 * goes in encoded, so a person's words can never add a parameter or change the host.
 */

export interface LinkTemplate {
  /** An https origin: the scheme and the host, nothing after the host. */
  readonly origin: string;
  /** A path whose `{name}` parts are filled in, each encoded as one segment. */
  readonly path: string;
  /** Query parameters; a `{name}` value is filled in, any other is literal. Empty ones are left out. */
  readonly query?: Readonly<Record<string, string>> | undefined;
}

export type LinkValues = Readonly<Record<string, string | number | undefined>>;

function fill(
  text: string,
  values: LinkValues,
  encode: (value: string) => string
) {
  let missing = false;
  const out = text.replace(
    /\{([a-z][a-z0-9_]*)\}/giu,
    (_match, name: string) => {
      const value = values[name];
      if (value === undefined || String(value).trim() === "") {
        missing = true;
        return "";
      }
      return encode(String(value));
    }
  );
  return { out, missing };
}

/**
 * The link, or null when a path value is missing or the template is not a plain https origin.
 * A missing query value only drops that parameter.
 */
export function buildDeepLink(
  template: LinkTemplate,
  values: LinkValues
): string | null {
  let origin: URL;
  try {
    origin = new URL(template.origin);
  } catch {
    return null;
  }
  if (
    origin.protocol !== "https:" ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  ) {
    return null;
  }
  if (origin.username || origin.password) return null;
  const path = fill(template.path, values, encodeURIComponent);
  if (path.missing) return null;
  const url = new URL(
    path.out.startsWith("/") ? path.out : `/${path.out}`,
    origin
  );
  if (url.origin !== origin.origin) return null;
  for (const [key, raw] of Object.entries(template.query ?? {})) {
    const value = fill(raw, values, (v) => v);
    if (value.missing || value.out === "") continue;
    url.searchParams.set(key, value.out);
  }
  return url.href;
}

/** Whether a link a provider handed back may be shown: https, and on one of its own hosts. */
export function isProviderLink(link: string, hosts: readonly string[]) {
  try {
    const url = new URL(link);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    return hosts.some(
      (host) => url.hostname === host || url.hostname.endsWith(`.${host}`)
    );
  } catch {
    return false;
  }
}
