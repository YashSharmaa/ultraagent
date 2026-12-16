/**
 * Which chat app the sign-up page opens, by device (design 1.5): Messages on an iPhone, Telegram
 * on Android, and on a computer both QR codes for the phone, and Messages or Telegram on the
 * computer itself as the second way. Only the apps this market has on, and only those this
 * deployment can open. Every device asks the number, the name and the email first, and shows
 * these only after them (the founders, 2026-11-25; OBW1, superseding SU13 and critic D3's "no
 * field in front of them"). Pure.
 */
import type { PortalDevice } from "./infer";

export type PortalApp = "imessage" | "telegram";

export interface PortalRoute {
  /** The main button, or `qr` where the phone is the way in. */
  readonly primary: PortalApp | "qr";
  /** The quieter options under it, best first. */
  readonly secondary: readonly PortalApp[];
  /** On a computer, the QR tabs in order. */
  readonly qrOrder: readonly PortalApp[];
}

/**
 * The apps a market has on that this deployment can open, Telegram first, as the page lists them:
 * the market's own channel switch and the deployment's door (its bot link, its iMessage line). The
 * one rule the sign-up page and the acceptance email both read (OB-2), so the email's steps are the
 * page's.
 */
export function appsOpenIn(
  channels: Readonly<
    Partial<Record<PortalApp, { readonly enabled: boolean } | undefined>>
  >,
  doors: Readonly<Record<PortalApp, boolean>>
): readonly PortalApp[] {
  return (["telegram", "imessage"] as const).filter(
    (app) => channels[app]?.enabled === true && doors[app]
  );
}

/** The order a market asks for, where it names one (`portal.channelOrder`), else ours. */
function ordered(
  apps: readonly PortalApp[],
  preference: readonly PortalApp[]
): readonly PortalApp[] {
  return preference.filter((app) => apps.includes(app));
}

export function routeFor(input: {
  readonly device: PortalDevice;
  /** The apps open for this market and this deployment. */
  readonly apps: readonly PortalApp[];
  /** A market's own order, where counsel's answer on SIM binding asks for one (design 1.5). */
  readonly channelOrder?: readonly PortalApp[] | undefined;
}): PortalRoute | undefined {
  const { device, apps } = input;
  if (apps.length === 0) return undefined;
  const preference = (base: readonly PortalApp[]) =>
    ordered(apps, input.channelOrder ?? base);
  switch (device) {
    case "ios": {
      const [primary, ...secondary] = preference(["imessage", "telegram"]);
      if (primary === undefined) return undefined;
      return { primary, secondary, qrOrder: [] };
    }
    case "android": {
      const [primary, ...secondary] = preference(["telegram"]);
      if (primary === undefined) return undefined;
      return { primary, secondary, qrOrder: [] };
    }
    case "mac":
      return {
        primary: "qr",
        secondary: preference(["imessage", "telegram"]),
        qrOrder: preference(["imessage", "telegram"]),
      };
    default:
      return {
        primary: "qr",
        secondary: preference(["telegram"]),
        qrOrder: preference(["telegram", "imessage"]),
      };
  }
}

/** iOS reads `&body=` after an `sms:` number, Android `?body=` (design 1.5). */
export function smsLink(line: string, body: string, device: PortalDevice) {
  const separator = device === "android" ? "?" : "&";
  return `sms:${line}${separator}body=${encodeURIComponent(body)}`;
}

/** What an iPhone's camera opens from a QR code: Messages, already filled (design 1.5). */
export function smsQrText(line: string, body: string) {
  return `SMSTO:${line}:${body}`;
}

/** Telegram's own link, which opens the bot and sends `/start <token>` on one tap. */
export function telegramStartLink(botLink: string, token: string) {
  return `${botLink}?start=${token}`;
}
