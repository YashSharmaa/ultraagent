/**
 * Which adapter serves a provider's grant on each port, and the terms the gate admits a call on
 * (moved here from `connectors.ts` so the apps gate and the connections gate share them without a
 * cycle, OLK2). A call goes to that provider's adapter and no other, so one vendor's token never
 * reaches another vendor, and a failure never falls over to a different vendor's account. An
 * account the app-connection service holds goes to its relay adapter alone, and nothing else ever
 * reaches a relay adapter.
 */
import { PortError } from "@core/ports/common";
import { abilityFeatures } from "@core/ports/connector";
import type { ConnectorAccess, ConnectorProvider } from "@core/ports/connector";

export type ConnectionPort =
  | "mail"
  | "calendar"
  | "contacts"
  | "connector"
  | "team-chat"
  | "notes"
  | "crm"
  | "marketing"
  | "social"
  | "files"
  | "tasks"
  | "meeting-notes"
  | "issues"
  | "code-host"
  | "payouts";

/**
 * Which adapter serves each provider's grant on each port. A call goes to that adapter and no
 * other, so one vendor's token never reaches another vendor, and a failure never falls over to
 * a different vendor's account. A provider with no adapter on a port cannot be called there.
 */
export const adapterOf: Readonly<
  Record<ConnectionPort, Partial<Record<ConnectorProvider, string>>>
> = {
  mail: { google: "google-mail", microsoft: "outlook-mail" },
  calendar: { google: "google-calendar", microsoft: "outlook-calendar" },
  contacts: { google: "google-contacts", microsoft: "outlook-contacts" },
  connector: {
    google: "google-oauth",
    microsoft: "microsoft-oauth",
    slack: "slack-oauth",
    notion: "notion-oauth",
    hubspot: "hubspot-oauth",
    attio: "attio-oauth",
    affinity: "affinity-key",
    linkedin: "linkedin-oauth",
    granola: "granola-key",
    // Field round 2 (B10, CDT2). Granola's MCP route stays unrouted until its redirect URI exists.
    fathom: "fathom-key",
    fireflies: "fireflies-key",
    linear: "linear-key",
    github: "github-key",
    stripe: "stripe-key",
    salesforce: "salesforce-oauth",
  },
  // B2TEAMS1: a Microsoft grant's chats go only to Teams, and a Slack grant's only to Slack.
  "team-chat": { slack: "slack", microsoft: "microsoft-teams" },
  notes: { notion: "notion" },
  crm: {
    hubspot: "hubspot",
    attio: "attio",
    affinity: "affinity",
    salesforce: "salesforce",
  },
  // HubSpot's marketing side, on the same grant as its CRM (B2HSM1).
  marketing: { hubspot: "hubspot-marketing" },
  social: { linkedin: "linkedin" },
  // Wave 9 (9E): Google's files and tasks on the same grant as its mail, and three work apps by key.
  // Field round 2 (B6, B5): a Microsoft grant's files go only to Graph (GRF8, DFO6).
  files: { google: "google-drive", microsoft: "microsoft-graph" },
  tasks: { google: "google-tasks" },
  "meeting-notes": {
    granola: "granola",
    fathom: "fathom",
    fireflies: "fireflies",
  },
  issues: { linear: "linear" },
  "code-host": { github: "github" },
  // Wave 9 (9B): a processor's payouts, on a restricted key read only (MO13).
  payouts: { stripe: "stripe" },
};

/**
 * The market feature each provider after Google needs, deny by default: a market that has not
 * turned it on serves none of that provider's calls, connecting included. Each of those
 * adapters declares the feature, so policy reads it on every call.
 */
const featureOf: Readonly<Partial<Record<ConnectorProvider, string>>> = {
  microsoft: "outlookConnector",
  slack: "slackConnector",
  notion: "notionConnector",
  hubspot: "hubspotConnector",
  attio: "attioConnector",
  affinity: "affinityConnector",
  // Off at every status, the founders' too, until they confirm N21 (8G).
  linkedin: "linkedinConnector",
  granola: "granolaConnector",
  fathom: "fathomConnector",
  fireflies: "firefliesConnector",
  linear: "linearConnector",
  github: "githubConnector",
  stripe: "stripeConnector",
  // On for the founders at `internal` only, until the app is packaged (B2SF4).
  salesforce: "salesforceConnector",
};

/**
 * A feature one provider needs on one port, beside its own (B2TEAMS1, B2L3): Teams calls on a
 * Microsoft grant need `microsoftTeamsConnector` as well as `outlookConnector`, and HubSpot's
 * marketing calls need `hubspotMarketing` as well as `hubspotConnector`, so a market can have
 * Outlook without Teams or HubSpot's CRM without its marketing, each off wherever its own feature
 * is, deny by default.
 */
const portFeatureOf: Readonly<
  Partial<Record<ConnectionPort, Partial<Record<ConnectorProvider, string>>>>
> = {
  // The names are `abilityFeatures`' (core/ports/connector.ts), which connecting reads (B2BX1).
  "team-chat": { microsoft: abilityFeatures.microsoft["chat.post"] },
  marketing: { hubspot: abilityFeatures.hubspot["marketing.draft"] },
};

/**
 * The relay adapters (OLK2): Outlook's own adapters, on an Outlook account the app-connection
 * service holds, by port. They declare `outlookThroughApps` beside `outlookConnector`.
 */
const relayOf: Readonly<
  Partial<Record<ConnectionPort, Partial<Record<ConnectorProvider, string>>>>
> = {
  mail: { microsoft: "outlook-mail-relay" },
  calendar: { microsoft: "outlook-calendar-relay" },
};

/** The feature a relayed call needs beside its provider's own (OLK2), deny by default. */
const relayFeature = "outlookThroughApps";

const relayIds: ReadonlySet<string> = new Set(
  Object.values(relayOf).flatMap((byProvider) => Object.values(byProvider))
);

/**
 * The gate's terms for one provider's call on one port: that provider's own adapter and no
 * other. Google's grant, the one there was before any other provider, may also go to an adapter
 * this table does not name, such as a stand-in in a test, but never to another provider's and
 * never to a relay (OLK2). A token Microsoft access reaches only Outlook's own adapters.
 */
export function pinned(port: ConnectionPort, provider: ConnectorProvider) {
  const own = adapterOf[port][provider];
  if (!own) {
    throw new PortError(
      "connector.unsupported",
      "That account cannot do this."
    );
  }
  const others = new Set([
    ...Object.entries(adapterOf[port]).flatMap(([owner, adapter]) =>
      owner === provider ? [] : [adapter]
    ),
    ...relayIds,
  ]);
  const admits =
    provider === "google"
      ? (adapter: string) => !others.has(adapter)
      : (adapter: string) => adapter === own;
  const features = [
    featureOf[provider],
    portFeatureOf[port]?.[provider],
  ].flatMap((feature) => feature ?? []);
  return features.length === 0 ? { admits } : { admits, features };
}

/**
 * The terms for an account the app-connection service holds (OLK2): its port's relay adapter and
 * nothing else, on the provider's feature and `outlookThroughApps`. A port or a provider with no
 * relay cannot be called so.
 */
export function heldTerms(port: ConnectionPort, provider: ConnectorProvider) {
  const relay = relayOf[port]?.[provider];
  const feature = featureOf[provider];
  if (relay === undefined || feature === undefined) {
    throw new PortError(
      "connector.unsupported",
      "That account cannot do this here."
    );
  }
  return {
    admits: (adapter: string) => adapter === relay,
    features: [feature, relayFeature],
  };
}

/** Whether someone could connect this provider's account here now, asked as its connect would be. */
export function connectorTermsOf(provider: ConnectorProvider) {
  return pinned("connector", provider);
}

export const providerOf = (access: ConnectorAccess) =>
  access.provider ?? "google";
