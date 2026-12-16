/**
 * `pnpm test:e2e-connect --real-google` and `--real-microsoft` (decision RH12): the connect flow on
 * a founder's real test account, with the founder present and agreeing each time, through a
 * public address that stays the same. Everything else is the harness's own: a fake Telegram, a
 * scripted model (no model is paid for), a throwaway Postgres. What it does at the provider, each
 * after a yes the harness taps: read the mail, save one draft to nobody (a draft is never sent),
 * add one calendar event tomorrow and delete it again, then disconnect.
 *
 * It needs, and says so and stops (exit 2, "waiting") without any of them:
 *   --public-origin https://<name>   a stable name routed to this run's ingress, whose callback is
 *                                    registered on the provider's client: whoever owns the client
 *                                    adds `https://<name>/connect/<provider>/callback`
 *   --founder-present                said by the founder, who agrees at the provider and types the
 *                                    code the page shows
 *   GOOGLE_OAUTH_CLIENT_ID and _SECRET, or MICROSOFT_OAUTH_CLIENT_ID and _SECRET (the Entra app)
 *   --tunnel <name>                  optional: a named Cloudflare tunnel to run to the ingress here
 *
 * Nothing it reads is kept by the harness: it counts the provider's answers by status and keeps
 * no body, token or address.
 */
import type { JsonObject } from "../../core/control-plane/types.ts";
import {
  isEphemeralOrigin,
  phoneReachableOrigin,
} from "../../core/net/origin.ts";

export type RealProvider = "google" | "microsoft";

type Environment = Readonly<Record<string, string | undefined>>;

/** The hosts a real run lets through to the internet, for this provider only. */
export const realHosts: Readonly<Record<RealProvider, ReadonlySet<string>>> = {
  google: new Set([
    "oauth2.googleapis.com",
    "gmail.googleapis.com",
    "www.googleapis.com",
    "people.googleapis.com",
  ]),
  microsoft: new Set(["login.microsoftonline.com", "graph.microsoft.com"]),
};

const credentialNames: Readonly<Record<RealProvider, readonly string[]>> = {
  google: ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET"],
  microsoft: ["MICROSOFT_OAUTH_CLIENT_ID", "MICROSOFT_OAUTH_CLIENT_SECRET"],
};

/** Which real run the flags ask for, if any. */
export function realProviderOf(argv: readonly string[]) {
  if (argv.includes("--real-google")) return "google" as const;
  if (argv.includes("--real-microsoft")) return "microsoft" as const;
  return undefined;
}

/**
 * What a real run is waiting on, one line each, or nothing when it can go. Names only: a value
 * is never read out.
 */
export function realRunWaitsOn(input: {
  readonly provider: RealProvider;
  readonly publicOrigin: string | undefined;
  readonly founderPresent: boolean;
  readonly environment: Environment;
}) {
  const waiting: string[] = [];
  const origin = phoneReachableOrigin(input.publicOrigin);
  if (origin === undefined || isEphemeralOrigin(origin)) {
    waiting.push(
      `waiting on the host: --public-origin https://t.<domain>, a name that stays the same and routes to this run, with https://t.<domain>/connect/${input.provider}/callback registered on the ${input.provider === "google" ? "your Google OAuth web client client" : "Entra app"} by the founder`
    );
  }
  for (const name of credentialNames[input.provider]) {
    if (!input.environment[name]?.trim()) {
      waiting.push(
        input.provider === "microsoft"
          ? `waiting on the Entra app (N20): ${name} is not set`
          : `waiting on ${name}, which is not set`
      );
    }
  }
  if (!input.founderPresent) {
    waiting.push(
      "waiting on a founder: they agree at the provider themselves and pass --founder-present"
    );
  }
  return waiting;
}

/** The tools a real run calls, by provider, in the order it calls them. */
export const realTools: Readonly<
  Record<
    RealProvider,
    {
      readonly connect: RegExp;
      readonly connectArgs: JsonObject;
      readonly search: RegExp;
      readonly draft: RegExp;
      readonly create: RegExp;
      readonly remove: RegExp;
      readonly disconnect: RegExp;
      readonly disconnectArgs: JsonObject;
      readonly words: string;
    }
  >
> = {
  google: {
    connect: /^google-connect$/u,
    connectArgs: {
      abilities: ["mail.read", "mail.draft", "calendar.read", "calendar.write"],
    },
    search: /^gmail-search$/u,
    draft: /^gmail-draft$/u,
    create: /^calendar-create-event$/u,
    remove: /^calendar-delete-event$/u,
    disconnect: /^google-disconnect$/u,
    disconnectArgs: {},
    words: "Google",
  },
  microsoft: {
    connect: /^connect-account$/u,
    connectArgs: {
      provider: "microsoft",
      abilities: ["mail.read", "mail.draft", "calendar.read", "calendar.write"],
    },
    search: /^outlook-search$/u,
    draft: /^outlook-draft$/u,
    create: /^outlook-calendar-create-event$/u,
    remove: /^outlook-calendar-delete-event$/u,
    disconnect: /^disconnect-account$/u,
    disconnectArgs: { provider: "microsoft" },
    words: "Microsoft",
  },
};

/** Tomorrow at 10:00 in a zone, as an instant with its offset, and fifteen minutes later. */
export function tomorrowAtTen(zone: string, now: number) {
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now + 24 * 60 * 60 * 1000);
  const offset = (() => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      timeZoneName: "longOffset",
    })
      .formatToParts(now)
      .find((part) => part.type === "timeZoneName")?.value;
    const found = /GMT([+-]\d{2}:\d{2})/u.exec(parts ?? "")?.[1];
    return found ?? "+00:00";
  })();
  return {
    start: `${day}T10:00:00${offset}`,
    end: `${day}T10:15:00${offset}`,
  };
}
