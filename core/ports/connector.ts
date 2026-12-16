/**
 * An account a person connects themselves, such as their own mail, calendar and contacts, their
 * Slack, their Notion or their HubSpot. Our own OAuth client per vendor: this port builds where the person is
 * sent to agree, trades what comes back for a grant, renews it and takes it back. Nothing here
 * keeps a token: the caller seals what it gets and hands the mail, calendar, contacts, team-chat,
 * notes and crm ports a short-lived access token per call.
 */
import type { JsonObject } from "../control-plane/types";
import type { AppSpendHold } from "./apps";
import type { Ctl } from "./common";

/**
 * What a person can allow, in our words. The adapter maps each to its vendor's scopes, so a
 * vendor's scope names never leave it. Reading is what a connection starts with, and anything
 * more is asked for when a tool first needs it.
 */
export const connectorAbilities = [
  "mail.read",
  "mail.draft",
  "mail.send",
  "mail.organize",
  "calendar.read",
  "calendar.write",
  "contacts.read",
  // A workspace's channels and direct messages, and a reply posted in the person's name.
  "chat.read",
  "chat.post",
  // Pages the person chose to share, and words added to the end of one.
  "notes.read",
  "notes.write",
  // A CRM's contacts, companies and deals read on demand; a note or a task logged on one; and a
  // field changed or a contact made, each only after a yes that names the record and the words.
  "crm.read",
  "crm.log",
  "crm.update",
  // Who they are on a social network, and a post in their name after a yes on its exact words,
  // through that network's own official API and nothing else (N21, wave 8, 8G).
  "social.read",
  "social.post",
  // Wave 9 (9E, decisions WA1 to WA12). Google Docs, Sheets and Slides through `drive.file`: the
  // files we made in their Drive or they opened with us, read, and made or added to after a yes.
  "files.read",
  "files.write",
  // Google Tasks: their lists read, and a task added, ticked off or deleted on their word.
  "tasks.read",
  "tasks.write",
  // Meeting notes (Granola), read only: summaries and action items of their own meetings.
  "meetings.read",
  // An issue tracker (Linear): issues read, and a comment or a new issue after a yes.
  "issues.read",
  "issues.write",
  // A code host (GitHub): what wants them read, and a comment after a yes. Code is never run.
  "code.read",
  "code.write",
  // A payments processor's payouts to their bank, read only (9B, Stripe by a restricted key).
  "payouts.read",
  // A marketing tool's lists, emails, campaigns, forms and submissions read on demand, and an
  // email draft made after a yes on its exact words and list, never sent (B2B round, B2HSM1).
  "marketing.read",
  "marketing.draft",
] as const;

export type ConnectorAbility = (typeof connectorAbilities)[number];

/**
 * Whose account it is. One grant per person per provider, and a call on a grant goes to that
 * provider's adapters and no other, so a token can never reach a vendor that did not issue it.
 */
export const connectorProviders = [
  "google",
  "microsoft",
  "slack",
  "notion",
  "hubspot",
  // Wave 8 (8G): Attio and Affinity behind the same CRM calls, and LinkedIn's official API.
  "attio",
  "affinity",
  "linkedin",
  // Wave 9 (9E): Granola, Linear and GitHub, each by a key typed on our own page (WA5).
  "granola",
  // Field round 2 (B10, CDT2): Fathom and Fireflies, each by a key typed on our own page.
  "fathom",
  "fireflies",
  "linear",
  "github",
  // Wave 9 (9B): Stripe's payouts, by a restricted key typed on our own page (MO13).
  "stripe",
  // B2B round (B2SF1): Salesforce behind the same CRM calls, each org at its own address.
  "salesforce",
] as const;

export type ConnectorProvider = (typeof connectorProviders)[number];

/**
 * How a provider's grant is made (the `key` kind only): `oauth`,
 * where the person agrees at the vendor and it sends them back to us, or `key`, where the vendor
 * has no such step and the person makes a key there and types it on our own page. A key is typed
 * nowhere else: never in chat, never into a model, and it is sealed as a vault value is.
 */
export const connectorCredentialKinds = ["oauth", "key"] as const;
export type ConnectorCredentialKind = (typeof connectorCredentialKinds)[number];

export const credentialKindOf: Readonly<
  Record<ConnectorProvider, ConnectorCredentialKind>
> = {
  google: "oauth",
  microsoft: "oauth",
  slack: "oauth",
  notion: "oauth",
  hubspot: "oauth",
  attio: "oauth",
  affinity: "key",
  linkedin: "oauth",
  granola: "key",
  fathom: "key",
  fireflies: "key",
  linear: "key",
  github: "key",
  stripe: "key",
  salesforce: "oauth",
};

/** The providers that hold a person's CRM, in the order a choice between them is offered. */
export const crmProviders = [
  "hubspot",
  "attio",
  "affinity",
  "salesforce",
] as const satisfies readonly ConnectorProvider[];
export type CrmProvider = (typeof crmProviders)[number];

/**
 * What Google can be asked for, as a list of its own so google-connect's schema names only these
 * (decision B2L5).
 */
export const googleAbilities = [
  "mail.read",
  "mail.draft",
  "mail.send",
  "mail.organize",
  "calendar.read",
  "calendar.write",
  "contacts.read",
  // Behind scopes the founders add to the client themselves (`drive.file`, `tasks`): never
  // asked for until they have (decision WA2).
  "files.read",
  "files.write",
  "tasks.read",
  "tasks.write",
] as const satisfies readonly ConnectorAbility[];

/** What each provider can be asked for. Anything else is refused before a link is made. */
export const providerAbilities: Readonly<
  Record<ConnectorProvider, readonly ConnectorAbility[]>
> = {
  google: googleAbilities,
  microsoft: [
    "mail.read",
    "mail.draft",
    "mail.send",
    "mail.organize",
    "calendar.read",
    "calendar.write",
    // Their Outlook contacts, read only, behind `Contacts.Read`, which the founders add to the
    // Entra app and name in `MICROSOFT_OAUTH_ADDED_SCOPES` first (OWN68).
    "contacts.read",
    // Behind `Files.ReadWrite`, which the founders add to the Entra app and name in
    // `MICROSOFT_OAUTH_ADDED_SCOPES` first (GRF6); wired in field round 2 (DFO6).
    "files.read",
    "files.write",
    // Teams chats read, and a message posted in a chat or a channel (B2TEAMS1). Behind scopes the
    // founders add to the Entra app and name in `MICROSOFT_OAUTH_ADDED_SCOPES` first, and never
    // on the first link (`askedLater`).
    "chat.read",
    "chat.post",
  ],
  slack: ["chat.read", "chat.post"],
  notion: ["notes.read", "notes.write"],
  // Marketing behind scopes the founders add to the HubSpot app and name in
  // `HUBSPOT_OAUTH_ADDED_SCOPES` first, and never on the first link: neither is in `readAbilities`
  // (B2HSM2). No scope that sends or publishes an email is ever asked for.
  hubspot: [
    "crm.read",
    "crm.log",
    "crm.update",
    "marketing.read",
    "marketing.draft",
  ],
  attio: ["crm.read", "crm.log", "crm.update"],
  // A key reaches everything its user can see, so Affinity reads, and writes a note only after a
  // yes naming the record and the words; it changes no field and makes no record (decision IV3).
  affinity: ["crm.read", "crm.log"],
  linkedin: ["social.read", "social.post"],
  granola: ["meetings.read"],
  fathom: ["meetings.read"],
  fireflies: ["meetings.read"],
  linear: ["issues.read", "issues.write"],
  github: ["code.read", "code.write"],
  // A restricted key that reads payouts and their balance lines, and nothing that moves money.
  stripe: ["payouts.read"],
  // The `api` scope reaches the REST API as the person: reading, and a note, a task, a change or
  // a new contact, each only after a yes naming the record and the words (B2SF3).
  salesforce: ["crm.read", "crm.log", "crm.update"],
};

/**
 * Abilities a market serves by a feature of their own, beside their provider's (B2L2, B2L3):
 * Teams on a Microsoft sign-in and marketing on a HubSpot one. The gate holds the same names by
 * port (`portFeatureOf` in compose/gated-ports/connectors.ts, read from here), and connecting asks
 * the market for them before a link asks the vendor for their scopes, so no link grants what that
 * market will not use (B2BX1).
 */
export const abilityFeatures = {
  microsoft: {
    "chat.read": "microsoftTeamsConnector",
    "chat.post": "microsoftTeamsConnector",
  },
  hubspot: {
    "marketing.read": "hubspotMarketing",
    "marketing.draft": "hubspotMarketing",
  },
} as const satisfies Partial<
  Record<ConnectorProvider, Partial<Record<ConnectorAbility, string>>>
>;

/** The feature, beside the provider's own, that this ability there needs; undefined for none. */
export function abilityFeatureOf(
  provider: ConnectorProvider,
  ability: ConnectorAbility
): string | undefined {
  const features: Partial<Record<ConnectorAbility, string>> | undefined =
    provider === "microsoft" || provider === "hubspot"
      ? abilityFeatures[provider]
      : undefined;
  return features?.[ability];
}

/**
 * What a connection starts with: reading only. Google's files and tasks are left out, so a first
 * Google link asks only for the scopes its client has always had: they are asked for when a tool
 * first needs them, and only once the founders have added them (decision WA2).
 */
export const readAbilities: readonly ConnectorAbility[] = [
  "mail.read",
  "calendar.read",
  "contacts.read",
  "chat.read",
  "notes.read",
  "crm.read",
  "social.read",
  "meetings.read",
  "issues.read",
  "code.read",
  "payouts.read",
];

/**
 * Reading a provider's first link leaves for later, asked for only when a tool first needs it:
 * Microsoft's Teams chats, so a company that blocks Teams consent cannot also block its Outlook
 * (B2TEAMS2).
 */
const askedLater: Readonly<
  Partial<Record<ConnectorProvider, readonly ConnectorAbility[]>>
> = Object.freeze({
  // Teams, and Outlook contacts (OWN68): each asked for when it is needed, never on the first link.
  microsoft: ["chat.read", "contacts.read"],
});

/** What a first connection to this provider asks for: its reading and nothing more. */
export function firstAbilitiesOf(provider: ConnectorProvider) {
  return providerAbilities[provider].filter(
    (ability) =>
      readAbilities.includes(ability) &&
      !(askedLater[provider] ?? []).includes(ability)
  );
}

export interface ConnectorGrant {
  readonly accessToken: string;
  /** Absent on a renewal that kept the one already held. */
  readonly refreshToken?: string | undefined;
  /** Epoch ms. */
  readonly expiresAt: number;
  /** What the person actually allowed, which can be less than was asked. */
  readonly abilities: readonly ConnectorAbility[];
  /**
   * The domain of the account, where the vendor says it is an organization's, and never the
   * address. Read once, for the sign of a clinic's or a health plan's inbox (decision 25).
   */
  readonly organizationDomain?: string | undefined;
  /**
   * The account's address, from the vendor's identity token, for the page that finishes connecting
   * to show whoever pressed the link which account they connected, and for nothing else. Never
   * kept, logged, put on a span or sent in a chat.
   */
  readonly accountShown?: string | undefined;
  /**
   * The vendor's own lasting id for the account (Google's `sub`), so connecting the same account
   * again renews it rather than adding a second (decision WA3). Kept only as a keyed hash.
   */
  readonly accountId?: string | undefined;
}

/**
 * Where the app-connection service holds a person's account for us, in place of a grant of ours
 * (OLK2): their Outlook connected through it while our own Microsoft app is not registered. Plain
 * data the caller sets; the gate makes the relay from it and nothing else does.
 */
export interface ConnectorHeldAt {
  /** The service's id for the app, `outlook`: the only one the gate serves so. */
  readonly app: string;
  /** The opaque owner ref the service knows them by. */
  readonly owner: string;
  readonly accountId: string;
  /** Money and the month's relayed calls, reserved per request before it is sent (OLK5). */
  readonly hold?: AppSpendHold | undefined;
}

/** One request an adapter would have sent with a token, carried for it instead (OLK3). */
export interface ConnectorRelayRequest {
  readonly method: string;
  readonly url: string;
  /** Never `authorization`: the service adds the account's own sign-in. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: JsonObject | undefined;
}

/**
 * The way an adapter's request reaches an account the service holds (OLK3). Set by the gate
 * alone, on a `heldAt` access; a relay a caller set is refused there before anything runs.
 */
export interface ConnectorRelay {
  send(request: ConnectorRelayRequest, signal: AbortSignal): Promise<Response>;
}

/** What a call to the person's own data carries. Never logged, never put on a span. */
export interface ConnectorAccess {
  readonly accessToken: string;
  /**
   * The account the token is for, as a lasting keyed reference (decision LQC8): the same across a
   * refresh, never the token and never sent to a vendor. An adapter that keeps a vendor's per-account
   * limits keys them by it. Left out, the token stands in.
   */
  readonly accountRef?: string | undefined;
  /**
   * Who issued the token. The gate sends the call to that provider's adapter and nowhere else.
   * Left out it is Google's, the one provider there was before this field.
   */
  readonly provider?: ConnectorProvider | undefined;
  /** An account the app-connection service holds, with no token of ours (OLK2). */
  readonly heldAt?: ConnectorHeldAt | undefined;
  /** Set by the gate on a `heldAt` access, never by a caller (OLK3). */
  readonly relay?: ConnectorRelay | undefined;
}

export interface ConnectorPort {
  /** Where the person goes to agree. `state` and the PKCE challenge are ours, made per attempt. */
  authorizeUrl(
    request: {
      readonly state: string;
      readonly codeChallenge: string;
      readonly redirectUri: string;
      readonly abilities: readonly ConnectorAbility[];
    },
    ctl: Ctl
  ): Promise<string>;
  /** What came back to the fixed redirect, traded for a grant with the verifier. */
  exchange(
    request: {
      readonly code: string;
      readonly codeVerifier: string;
      readonly redirectUri: string;
    },
    ctl: Ctl
  ): Promise<ConnectorGrant>;
  /**
   * A fresh access token. A `connector.revoked` error means the person took it back or it
   * lapsed, so they have to connect again: nothing else will make it work.
   */
  refresh(
    request: { readonly refreshToken: string },
    ctl: Ctl
  ): Promise<ConnectorGrant>;
  /** Takes the grant back at the vendor. A grant already gone counts as taken back. */
  revoke(request: { readonly token: string }, ctl: Ctl): Promise<void>;
  /**
   * A provider of the `key` kind: a key the person typed on our own page, checked with one call
   * to the vendor before anything is kept. What it can reach comes back as abilities, kept to the
   * provider's own list, and whose it is as `accountShown` ("Ana Gomez at Seed Fund"), for that
   * page alone. A key the vendor refuses is `connector.unauthorized`, and nothing is kept.
   */
  acceptKey?(
    request: { readonly key: string },
    ctl: Ctl
  ): Promise<ConnectorGrant>;
  /**
   * The abilities this deployment's own client cannot ask the vendor for yet, because the scope
   * behind each has not been added to the client there (Google's console, decision WA2). A link
   * never asks for one, and a tool that needs one says so plainly and sends no link.
   */
  unaskable?(ctl: Ctl): Promise<readonly ConnectorAbility[]>;
  /**
   * A one-tap link to the vendor's own file picker, pre-set to the files or folders named, so a
   * folder they pasted can be granted to our app by their own tap (Google's Picker for a pasted
   * Drive folder under `drive.file`; field round 2, DFO3). Undefined where this deployment has no
   * picker client. The vendor sends them back to `redirectUri` with `state`.
   */
  pickerUrl?(
    request: {
      readonly fileIds: readonly string[];
      readonly redirectUri: string;
      readonly state: string;
    },
    ctl: Ctl
  ): Promise<string | undefined>;
}
