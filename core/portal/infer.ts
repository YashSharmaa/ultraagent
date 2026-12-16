/**
 * What the sign-up page can tell without asking (design section 2, SU5): the country to preselect
 * from the device's own zone and languages, with no IP lookup; the zone and languages to keep for
 * a visit; the kind of device, which picks the chat app; and the name they typed, read as a name or
 * not at all. Pure, so the page and the server read the same way.
 */
import { zoneTab } from "./zones";

/** Each zone's country, read once from the table. */
const countryByZone: ReadonlyMap<string, string> = new Map(
  zoneTab
    .trim()
    .split("\n")
    .flatMap((line) => {
      const [country = "", ...zones] = line.split(" ");
      return zones.map((zone): [string, string] => [zone, country]);
    })
);

/**
 * Old names a browser can still report for a zone (tzdata's `backward` links). Chrome and Safari
 * report `Asia/Calcutta` where Firefox says `Asia/Kolkata` (critic D4), and the table holds only
 * the current names, so the largest group of visitors would get no flag without this.
 */
const legacyZones: ReadonlyMap<string, string> = new Map([
  ["Asia/Calcutta", "Asia/Kolkata"],
  ["Asia/Katmandu", "Asia/Kathmandu"],
  ["Asia/Dacca", "Asia/Dhaka"],
  ["Asia/Thimbu", "Asia/Thimphu"],
  ["Asia/Rangoon", "Asia/Yangon"],
  ["Asia/Saigon", "Asia/Ho_Chi_Minh"],
  ["Asia/Ujung_Pandang", "Asia/Makassar"],
  ["Asia/Ulan_Bator", "Asia/Ulaanbaatar"],
  ["Asia/Chongqing", "Asia/Shanghai"],
  ["Asia/Chungking", "Asia/Shanghai"],
  ["Asia/Harbin", "Asia/Shanghai"],
  ["Asia/Macao", "Asia/Macau"],
  ["Asia/Tel_Aviv", "Asia/Jerusalem"],
  ["Asia/Istanbul", "Europe/Istanbul"],
  ["Australia/ACT", "Australia/Sydney"],
  ["Australia/Canberra", "Australia/Sydney"],
  ["Australia/NSW", "Australia/Sydney"],
  ["Australia/North", "Australia/Darwin"],
  ["Australia/Queensland", "Australia/Brisbane"],
  ["Australia/South", "Australia/Adelaide"],
  ["Australia/Tasmania", "Australia/Hobart"],
  ["Australia/Currie", "Australia/Hobart"],
  ["Australia/Victoria", "Australia/Melbourne"],
  ["Australia/West", "Australia/Perth"],
  ["Australia/Yancowinna", "Australia/Broken_Hill"],
  ["Australia/LHI", "Australia/Lord_Howe"],
  ["US/Eastern", "America/New_York"],
  ["US/Central", "America/Chicago"],
  ["US/Mountain", "America/Denver"],
  ["US/Pacific", "America/Los_Angeles"],
  ["US/Alaska", "America/Anchorage"],
  ["US/Arizona", "America/Phoenix"],
  ["US/Hawaii", "Pacific/Honolulu"],
  ["US/Michigan", "America/Detroit"],
  ["US/East-Indiana", "America/Indiana/Indianapolis"],
  ["America/Indianapolis", "America/Indiana/Indianapolis"],
  ["America/Fort_Wayne", "America/Indiana/Indianapolis"],
  ["America/Louisville", "America/Kentucky/Louisville"],
  ["America/Buenos_Aires", "America/Argentina/Buenos_Aires"],
  ["America/Godthab", "America/Nuuk"],
  ["Canada/Eastern", "America/Toronto"],
  ["Canada/Pacific", "America/Vancouver"],
  ["Canada/Central", "America/Winnipeg"],
  ["Canada/Mountain", "America/Edmonton"],
  ["Canada/Atlantic", "America/Halifax"],
  ["Canada/Newfoundland", "America/St_Johns"],
  ["Europe/Kiev", "Europe/Kyiv"],
  ["Europe/Uzhgorod", "Europe/Kyiv"],
  ["Europe/Zaporozhye", "Europe/Kyiv"],
  ["Europe/Belfast", "Europe/London"],
  ["GB", "Europe/London"],
  ["Pacific/Truk", "Pacific/Chuuk"],
  ["Pacific/Ponape", "Pacific/Pohnpei"],
  ["Pacific/Enderbury", "Pacific/Kanton"],
  ["NZ", "Pacific/Auckland"],
  ["Singapore", "Asia/Singapore"],
  ["Japan", "Asia/Tokyo"],
  ["Hongkong", "Asia/Hong_Kong"],
  ["PRC", "Asia/Shanghai"],
  ["ROK", "Asia/Seoul"],
  ["Israel", "Asia/Jerusalem"],
  ["Turkey", "Europe/Istanbul"],
  ["Egypt", "Africa/Cairo"],
  ["Brazil/East", "America/Sao_Paulo"],
  ["Mexico/General", "America/Mexico_City"],
]);

const zonePattern = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){0,2}$/u;

/** The current name of a zone a device reported, or undefined for anything that is not one. */
export function canonicalZone(zone: string | undefined) {
  if (zone === undefined) return undefined;
  const trimmed = zone.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return undefined;
  if (!zonePattern.test(trimmed)) return undefined;
  return legacyZones.get(trimmed) ?? trimmed;
}

/** The country a zone is in, where the table names one. UTC and its kind are nowhere. */
export function countryOfZone(zone: string | undefined) {
  const current = canonicalZone(zone);
  return current === undefined ? undefined : countryByZone.get(current);
}

/** A language tag as a browser gives one, `en-AU`, kept to the shape of one. */
const tagPattern = /^[a-z]{2,3}(?:-[A-Za-z]{4})?(?:-(?:[A-Z]{2}|\d{3}))?$/u;

/** The device's languages, most preferred first, at most three, each a plain tag. */
export function languageTags(raw: readonly string[] | undefined) {
  const seen = new Set<string>();
  for (const tag of raw ?? []) {
    const trimmed = tag.trim();
    if (tagPattern.test(trimmed)) seen.add(trimmed);
    if (seen.size >= 3) break;
  }
  return [...seen];
}

/** `en-AU` is Australia. A tag with no region says nothing about where they are. */
function regionOfTag(tag: string) {
  const region = /-([A-Z]{2})$/u.exec(tag)?.[1];
  return region;
}

/**
 * The flag to preselect: the device's zone first, then the region of its first language that
 * has one, else none. A typed `+` code always wins on the page, and the list stays editable.
 */
export function preselectedCountry(input: {
  readonly zone?: string | undefined;
  readonly languages?: readonly string[] | undefined;
}) {
  const fromZone = countryOfZone(input.zone);
  if (fromZone !== undefined) return fromZone;
  for (const tag of languageTags(input.languages)) {
    const region = regionOfTag(tag);
    if (region !== undefined) return region;
  }
  return undefined;
}

export const portalDevices = [
  "ios",
  "android",
  "mac",
  "windows",
  "linux",
  "other",
] as const;
export type PortalDevice = (typeof portalDevices)[number];

/**
 * The kind of device, from its user agent and touch points. Safari on an iPad sends a Mac user
 * agent, and its touch points tell them apart (design 1.5). An iPad is `ios`: it has Messages.
 */
export function deviceOf(input: {
  readonly userAgent: string;
  readonly maxTouchPoints?: number | undefined;
}): PortalDevice {
  const agent = input.userAgent;
  if (/\b(?:iPhone|iPod|iPad)\b/u.test(agent)) return "ios";
  if (/\bAndroid\b/u.test(agent)) return "android";
  if (/\bMacintosh\b|\bMac OS X\b/u.test(agent)) {
    return (input.maxTouchPoints ?? 0) > 1 ? "ios" : "mac";
  }
  if (/\bWindows\b/u.test(agent)) return "windows";
  if (/\bLinux\b|\bCrOS\b|\bX11\b/u.test(agent)) return "linux";
  return "other";
}

/**
 * A browser inside another app, where an `sms:` link may not open (design 1.5): Instagram,
 * Facebook, LinkedIn, X, TikTok and Snapchat each mark their own.
 */
export function inAppBrowser(userAgent: string) {
  return /\b(?:Instagram|FBAN|FBAV|FB_IAB|LinkedInApp|Twitter|TwitterAndroid|musical_ly|TikTok|Snapchat|Line\/)/u.test(
    userAgent
  );
}

/** What someone typed to be called: letters in any script, spaces, apostrophes, hyphens, dots. */
const callNamePattern = /^\p{L}[\p{L}\p{M}' ’.-]*$/u;
const callNameMax = 40;

/**
 * The name they typed, read as a name or not at all (design 1.4 and 4.1). Digits, a link or
 * anything else that is not a name is no name, so the chat asks for one, in fixed words. It is a
 * label and never an order: a model only ever sees it quoted, as what they asked to be called.
 */
export function callNameOf(raw: string | undefined) {
  if (raw === undefined) return undefined;
  const name = raw.normalize("NFKC").replaceAll(/\s+/gu, " ").trim();
  if (name.length === 0 || name.length > callNameMax) return undefined;
  return callNamePattern.test(name) ? name : undefined;
}
