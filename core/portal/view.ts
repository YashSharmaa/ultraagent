/**
 * What the sign-up page shows for one person (design 1.2 and 1.5; decision TV1): the device, from
 * its user agent and touch points; the country, from the typed number where there is one, else the
 * one the page shows, else the one the device's zone and languages suggest, with no IP lookup
 * (critic D4); the gate's state there with their invite; its line in the page's words; whether the
 * typed number ends on the waitlist, behind its box (OBW2, SMS16); which app the buttons open on this device; and what the
 * consent line says. The page asks our server for this on load and as they type, so the reading
 * lives once, here, and the page carries no numbering library, zone table or gate of its own (P5).
 * Pure.
 */
import type { PortalCopy } from "./copy";
import type { SignUpField } from "./form";
import { offersWaitlist, pageStateOf } from "./gate";
import type { InviteCheck, PageState, PublicMarketState } from "./gate";
import { preselectedCountry } from "./infer";
import type { PortalDevice } from "./infer";
import { readTypedNumber } from "./number";
import type { QrPicture } from "./qr";
import { routeFor } from "./routing";
import type { PortalApp, PortalRoute } from "./routing";

/** One market's public face on the page, by country, as `/portal/markets` gives it (design 6.2). */
export interface MarketView {
  readonly market: string;
  readonly state: PublicMarketState;
  readonly apps: readonly PortalApp[];
  /** Accepted and open invites already fill its cap. */
  readonly capFull: boolean;
  /** Its tap attests the age (critic D6). */
  readonly attest: boolean;
  /** Its data policy says nothing it runs on trains (critic L9). */
  readonly noTraining: boolean;
  /**
   * A code by text proves the number on the page here: `smsSignUp` is on and a code sender can
   * serve the market (SMS1, SMS4). Absent or false, the page keeps the chat's own proof.
   */
  readonly codes?: boolean | undefined;
}

/**
 * The tags `prepare` hands the page before anything is typed (design 1.3): the visit's own, and no
 * way into a chat. The links come only with `start`'s answer, once the number, the name and the
 * email are given and the number's market is open to them (OBW1).
 */
export interface PreparedVisit {
  readonly start: string;
  readonly ref: string;
  readonly watch: string;
  readonly expiresAt: number;
}

/**
 * The ways into the chat for one visit, minted from its own start tag, and on a computer each
 * app's code for the phone's camera (TV2). Handed over only by `start`, for an open market (OBW1).
 */
export interface VisitLinks {
  readonly telegram?: string | undefined;
  readonly imessage?:
    | {
        readonly line: string;
        readonly ios: string;
        readonly android: string;
        readonly qr: string;
      }
    | undefined;
  readonly qr: {
    readonly imessage?: QrPicture | undefined;
    readonly telegram?: QrPicture | undefined;
  };
}

/**
 * What `start` answers the page (OBW1, OBW2): the links where the number's market is open to them;
 * on the waitlist, by email, where it keeps a list; what is missing; or the gate's own state, in
 * which case nothing was kept.
 */
export type StartAnswer =
  | { readonly state: "open"; readonly links: VisitLinks }
  | { readonly state: "joined" }
  | { readonly state: "needs_consent" }
  | {
      readonly state: "missing";
      readonly missing: readonly SignUpField[];
    }
  | { readonly state: "held" | "denied" | "expired" | "busy" };

/**
 * What `/portal/code` answers the page (SMS1, SMS5): the code went, said the same way for every
 * number of that kind whoever holds it; wait, since this page asked for one moments ago; no code,
 * so the page goes on as before, by `start`, to the chat's own proof (SMS4, SMS14), wherever none
 * can be sent: no code sender here, the waitlist's path, a number no text reaches, or a limit
 * reached; or the form's and the gate's own states, in which case nothing was sent.
 */
export type CodeAnswer =
  | {
      readonly state: "sent";
      /** How long the code works, and the shortest gap before another, as the page says them. */
      readonly minutes: number;
      readonly resendSeconds: number;
    }
  | { readonly state: "wait"; readonly seconds: number }
  | { readonly state: "no_text" }
  | { readonly state: "missing"; readonly missing: readonly SignUpField[] }
  | {
      readonly state: "needs_consent" | "held" | "denied" | "expired" | "busy";
    };

/**
 * What `/portal/verify` answers (SMS1): with the right code, the ways into the chat, whose link is
 * claimed by the chat that opens it first and whose number that chat's yes under words naming it
 * takes (SMS10), with the fresh start tag the proved visit is kept under, which the page's tap names
 * (OBW6); or the waitlist where the market is not open; a wrong code and the tries left; a code
 * that is gone, run out, used or past its last try; or the gate's own states.
 */
export type VerifyAnswer =
  | {
      readonly state: "open";
      readonly links: VisitLinks;
      readonly start: string;
    }
  | { readonly state: "joined" }
  | { readonly state: "wrong"; readonly left: number }
  | { readonly state: "locked" | "gone" }
  | {
      readonly state: "needs_consent" | "held" | "denied" | "expired" | "busy";
    };

/**
 * The ways in a tap names to `/portal/tap` (OBW6): the iPhone's iMessage button, the one under the
 * consent line; a computer's Messages button; and any Telegram one.
 */
export const portalTapButtons = [
  "imessage",
  "messages-mac",
  "telegram",
] as const;
export type PortalTapButton = (typeof portalTapButtons)[number];

/** What the page asks about: what was typed, the country it shows, and the device's own hints. */
export interface ViewAsk {
  readonly device: PortalDevice;
  readonly number?: string | undefined;
  readonly country?: string | undefined;
  readonly zone?: string | undefined;
  readonly languages?: readonly string[] | undefined;
}

/** What the page shows, and nothing it does not: no market's name, no count. */
export interface PortalAnswer {
  readonly device: PortalDevice;
  /** A browser inside another app, where a chat app's link may not open (design 1.5). */
  readonly inApp: boolean;
  /** The country the list should show: the number's, the one chosen, or the device's guess. */
  readonly country: string | undefined;
  readonly kind: PageState["kind"];
  /**
   * The line above the buttons, in the page's words, or none. The waitlist's, invite-only's and
   * full's only once a number is typed (OB-1); held, denied and an invite's own always.
   */
  readonly line: string | undefined;
  /**
   * The typed number's market is not open to them, so it ends on the waitlist, behind its box with
   * an optional email (OBW2, SMS1), not in a chat. Never before a number is typed: the device's
   * own guess preselects the country, and brings no box (SMS16) and no not-yet line (OB-1).
   */
  readonly waitlist: boolean;
  /** Which app the buttons open here, or none where this market opens none. */
  readonly route: PortalRoute | undefined;
  readonly attest: boolean;
  readonly noTraining: boolean;
  /** The number is proved by a code by text here, so the page says a text will be sent (SMS1). */
  readonly codes: boolean;
  readonly teamPass: boolean;
}

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

function countryName(code: string) {
  try {
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

function fill(text: string, values: Readonly<Record<string, string>>) {
  return Object.entries(values).reduce(
    (filled, [key, value]) => filled.replaceAll(`{{${key}}}`, value),
    text
  );
}

/** The line above the buttons for a state, as the page has said it since FI1. */
function stateLine(
  words: PortalCopy,
  state: PageState,
  input: {
    readonly country: string | undefined;
    readonly typed: boolean;
    readonly invite: InviteCheck;
  }
) {
  const where = input.country === undefined ? "" : countryName(input.country);
  switch (state.kind) {
    case "open":
      if (state.inviter !== undefined) {
        return fill(words.invited, { inviter: state.inviter });
      }
      return input.invite.state === "valid" ? words.invitedPlain : undefined;
    // The not-yet lines wait for a number (OB-1): the device's guess alone tells nobody about the
    // waitlist before they have given any detail, and an accepted tester coming back from their
    // email is never told on arrival that their country isn't open.
    case "invite_only":
      return input.typed
        ? fill(words.inviteOnly, { country: where })
        : undefined;
    case "full":
      return input.typed ? words.full : undefined;
    case "waitlist":
      return input.typed ? fill(words.waitlist, { country: where }) : undefined;
    case "held":
      return words.held;
    case "denied":
      return words.denied;
    case "invite_used":
      return words.inviteUsed;
    case "invite_expired":
      return words.inviteExpired;
    case "invite_revoked":
      return words.inviteRevoked;
    case "invite_wrong_market":
      return fill(words.inviteWrongMarket, {
        inviteCountry: (state.inviteMarket ?? "").toUpperCase(),
        country: where,
      });
    default:
      return input.typed ? words.invalid : undefined;
  }
}

/**
 * The page's answer for what it asked. The market comes from the country's own view, as the page
 * read it before (FI1); the tap's form is read again on our server when it comes, and the chat's
 * own gate decides in the end.
 */
export function portalAnswer(input: {
  /** The page's words with the product's name in them. */
  readonly words: PortalCopy;
  /** Each country's view (`/portal/markets`). */
  readonly views: Readonly<Record<string, MarketView>>;
  readonly invite: InviteCheck;
  readonly teamPass: boolean;
  readonly inApp: boolean;
  readonly ask: ViewAsk;
}): PortalAnswer {
  const { ask, invite } = input;
  const shown =
    ask.country ??
    preselectedCountry({ zone: ask.zone, languages: ask.languages });
  const typed = readTypedNumber(ask.number, shown);
  const country = typed?.valid === true ? typed.country : shown;
  const view =
    country !== undefined && Object.hasOwn(input.views, country)
      ? input.views[country]
      : undefined;
  const state: PageState =
    typed?.valid === false
      ? { kind: "invalid" }
      : pageStateOf({
          market: view?.market,
          state: view?.state,
          invite,
          capFull: view?.capFull ?? false,
        });
  return {
    device: ask.device,
    inApp: input.inApp,
    country,
    kind: state.kind,
    line: stateLine(input.words, state, {
      country,
      typed: typed !== undefined,
      invite,
    }),
    // Only for the number typed, never the device's guess, so the page asks the number alone
    // until it has one whose market is not open to them (SMS1, SMS16).
    waitlist: typed?.valid === true && offersWaitlist(state),
    route:
      view === undefined
        ? undefined
        : routeFor({ device: ask.device, apps: view.apps }),
    attest: view?.attest ?? false,
    noTraining: view?.noTraining ?? false,
    codes: view?.codes === true,
    teamPass: input.teamPass,
  };
}
