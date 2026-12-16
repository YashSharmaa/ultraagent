import { defineDynamic } from "eve/tools";
import { always } from "eve/tools/approval";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { featureOnIn, ownEntry } from "@core/control-plane/decide";
import {
  abilityFeatureOf,
  abilityFeatures,
  connectorAbilities,
  connectorProviders,
  googleAbilities,
} from "@core/ports/connector";
import type {
  ConnectorAbility,
  ConnectorProvider,
} from "@core/ports/connector";
import { appStatesOf } from "@db/services/app-connections";
import {
  listConnectorAccounts,
  preferConnectorAccount,
} from "@db/services/connectors";
import {
  appsOfferedTo,
  notYetThrough,
  withReadyWays,
} from "@agent/lib/apps/connection/connect";
import { accountField } from "@agent/lib/google-workspace/accounts";
import {
  calendarLinkNotYet,
  calendarLinkOffer,
} from "@agent/lib/registry/copy-slots";
import { connectionOwner } from "@agent/lib/google-workspace/client";
import { featureOn } from "@agent/lib/commerce/buyer";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import {
  disconnectFromTurn,
  isConnectorProvider,
  sendConnectLink,
} from "@agent/lib/google-workspace/connect";
import { connectedProviders } from "@agent/lib/tool-scope";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { resolveTurnRouting } from "@agent/lib/turn-routing";
import { requirePort } from "@agent/lib/turn-stack";
import { publicConnectOrigin } from "@shared/environment/origin";
import { registeredTool, toolWords } from "@agent/lib/registry/define";
import type { SlotValuesFor } from "@core/control-plane/registry/fill";

const googleConnectWords = toolWords("tool/google-connect");

/** Once they have the link or the answer, the model has no more to say in this turn. */
const whenSaid = ({ said }: { readonly said: boolean }) => said;

/** google-connect's wordings, each a seed of its own: every condition that picks one stays here. */
type GoogleConnectId =
  | "tool/google-connect"
  | "tool/google-connect.offering"
  | "tool/google-connect.not-yet";

/** google-connect, in one wording's seed: one tool, three wordings (CA4's pattern). */
function googleConnectIn<TId extends GoogleConnectId>(
  id: TId,
  values?: SlotValuesFor<TId>
) {
  return registeredTool(
    id,
    {
      availableInSubagents: false,
      inputSchema: z.object({
        // Google's own abilities only (B2L5): any other is refused before a link is made anyway.
        abilities: z.array(z.enum(googleAbilities)).max(9).default([]),
        account: accountField,
        renew: z
          .boolean()
          .default(false)
          .describe(googleConnectWords.parameter("renew")),
      }),
      endsTurn: whenSaid,
      async execute(input, context) {
        await requirePort(context, "connector", "Connecting a Google account");
        return sendConnectLink(
          context.session.auth,
          input.abilities,
          "google",
          { renew: input.renew, account: input.account }
        );
      },
    },
    values
  );
}

export const googleConnect = googleConnectIn("tool/google-connect");

/**
 * google-connect's second wording (CA4's pattern; FCV2), for someone with no calendar connected at
 * Google or Microsoft on their own turn. With the Google tools off their request (TOOL-OFFER.b),
 * nothing else told the model that setting a time or reaching someone wants a calendar, so it
 * asked how to reach the person. Under the act, ask or hand-off rule (KA2) a draft is a light step,
 * which it takes, and sending stays theirs. Where no connect link can work (no fixed web address,
 * `publicConnectOrigin`), it says linking isn't available yet and offers no link
 * (`google-connect.not-yet`). Every other state keeps the first wording byte for byte. The line it
 * offers or says is the control plane's copy, which each seed takes in its slot.
 */
const googleConnectOffering = googleConnectIn("tool/google-connect.offering", {
  offer: calendarLinkOffer,
});
const googleConnectNotYet = googleConnectIn("tool/google-connect.not-yet", {
  not_yet: calendarLinkNotYet,
});

/** The question before one named account at a provider goes (SAF43), in the rights copy's words. */
function oneAccountAsk(
  provider: keyof typeof controlPlane.copy.connect.providers,
  account: string
) {
  return controlPlane.copy.rights.disconnectOneAccountAsk
    .replaceAll("{{provider}}", controlPlane.copy.connect.providers[provider])
    .replaceAll("{{account}}", account);
}

export const googleDisconnect = registeredTool("tool/google-disconnect", {
  availableInSubagents: false,
  inputSchema: z.object({ account: accountField }),
  endsTurn: whenSaid,
  approval: {
    request: always(),
    // One named account may be one of several, whose copies stay until the last goes (SAF43).
    prompt: ({ input }) =>
      input.account === undefined
        ? "Okay to disconnect your Google account? I'll take back its access and delete what I kept of it."
        : oneAccountAsk("google", input.account),
  },
  execute: (input, context) =>
    disconnectFromTurn(context.session.auth, "google", input.account),
});

/** The accounts after Google, and the market feature each one needs (decision CN2). */
const otherProviders = [
  "microsoft",
  "slack",
  "notion",
  "hubspot",
  "attio",
  "affinity",
  "linkedin",
  "granola",
  "fathom",
  "fireflies",
  "linear",
  "github",
  "stripe",
  "salesforce",
] as const;

const featureOf: Readonly<Record<(typeof otherProviders)[number], string>> = {
  microsoft: "outlookConnector",
  slack: "slackConnector",
  notion: "notionConnector",
  hubspot: "hubspotConnector",
  attio: "attioConnector",
  affinity: "affinityConnector",
  // Off at every status until the founders confirm N21 (8G).
  linkedin: "linkedinConnector",
  granola: "granolaConnector",
  fathom: "fathomConnector",
  fireflies: "firefliesConnector",
  linear: "linearConnector",
  github: "githubConnector",
  stripe: "stripeConnector",
  // On for the founders at `internal` only (B2SF4).
  salesforce: "salesforceConnector",
};

/**
 * Whether this market serves that provider at all, before a link exists, and which of the
 * abilities asked for it keeps off at that provider (`abilityFeatures`, B2BX1): Teams on Outlook's
 * sign-in or marketing on HubSpot's are each a feature of their own, so a link never asks the
 * vendor for scopes no tool here would use.
 */
async function offeredHere(
  context: Parameters<typeof resolveTurnRouting>[0],
  provider: (typeof otherProviders)[number],
  abilities: readonly ConnectorAbility[]
) {
  const { plane } = await productionComposition.source.effective();
  const { market } = await resolveTurnRouting(context);
  return {
    offered:
      ownEntry(plane.markets, market)?.features[featureOf[provider]] === true,
    partsOff: abilities.filter((ability) => {
      const feature = abilityFeatureOf(provider, ability);
      return feature !== undefined && !featureOnIn(plane, market, feature);
    }),
  };
}

/**
 * Where our own app for this provider is not registered on this deployment (its connector cannot
 * be connected), a link of ours would open on a failure page. Where the catalogue stands in for it
 * (CMB10: at `internal`, HubSpot, Salesforce, Slack, Teams and the rest while ours is not
 * registered), the model is pointed at app-connect with the app's own id; where nothing does, it
 * says in a line that this cannot be connected here, and no link is sent (B2BM7). A check that
 * fails sends the link as before.
 */
async function whenOursIsNotHere(
  auth: Parameters<typeof turnAttributes>[0],
  provider: (typeof otherProviders)[number]
) {
  const turn = turnAttributes(auth);
  const userId = connectionOwner(auth);
  if (!turn || !userId) return undefined;
  const ours = await Promise.resolve()
    .then(() =>
      productionComposition.stackFor(turn.market).connectable(provider, {
        market: turn.market,
        signal: AbortSignal.timeout(5000),
        correlationHash: turn.subjectHash,
      })
    )
    .catch(() => true);
  if (ours) return undefined;
  const account = controlPlane.copy.connect.providers[provider];
  // Microsoft stands in twice, as Teams and as Outlook: each is named with the app it is. Only one a
  // link can be made for now is said to connect here (SXSF-13; step F's cold check).
  const person = { userId, market: turn.market, subjectHash: turn.subjectHash };
  const standIns = (
    await withReadyWays(
      person,
      (await appsOfferedTo(person).catch(() => [])).filter(
        (entry) => entry.ours === provider
      )
    )
  ).filter((entry) => entry.connect.length > 0);
  if (standIns.length === 0) {
    return {
      said: false,
      note: `${account} cannot be connected here right now: its sign-in is not set up on this deployment, so nothing was sent. Say so in one line, and offer what works here instead.`,
    };
  }
  // Each one connected already, and what its connection cannot do yet (OLK17): a stand-in that
  // cannot read what they asked for is never linked again and again for it.
  const states = await appStatesOf(userId).catch(
    () => new Map<string, string>()
  );
  const named = await Promise.all(
    standIns.map(async (entry) => {
      const notYet = await notYetThrough(
        turn.market,
        entry.app,
        turn.subjectHash
      );
      const facts = [
        ...(states.get(entry.app) === "active" ? ["connected already"] : []),
        ...(notYet === undefined
          ? []
          : [`nothing here can ${notYet} through it yet`]),
      ];
      return `the app "${entry.app}" for ${entry.name}${facts.length === 0 ? "" : ` (${facts.join("; ")})`}`;
    })
  );
  return {
    said: false,
    note: `${account} connects here through app-connect: ${named.join(", or ")}. Nothing was sent yet: call app-connect with the one they asked for now, and add nothing before it, unless it is connected already or can't do what they asked: then say that in one line instead and send no link, since connecting it again changes neither, unless they asked to connect it again.`,
    // On the list for the next step, which calls it (WT16).
    brings_back: ["app-connect"],
  };
}

const notHere = (provider: ConnectorProvider) => ({
  said: false,
  note: `Connecting ${controlPlane.copy.connect.providers[provider]} is not offered where this person is, so nothing was sent. Say so in a line.`,
});

/** What connect-account's words name of the parts a market may leave out (B2BX1). */
interface ConnectAccountParts {
  readonly teams: boolean;
  readonly marketing: boolean;
  readonly salesforce: boolean;
}

/** connect-account's eight wordings, each a seed of its own, by the parts it names. */
const connectAccountWordings = [
  {
    teams: true,
    marketing: true,
    salesforce: true,
    id: "tool/connect-account",
  },
  {
    teams: true,
    marketing: true,
    salesforce: false,
    id: "tool/connect-account.no-salesforce",
  },
  {
    teams: true,
    marketing: false,
    salesforce: true,
    id: "tool/connect-account.no-marketing",
  },
  {
    teams: true,
    marketing: false,
    salesforce: false,
    id: "tool/connect-account.no-marketing-salesforce",
  },
  {
    teams: false,
    marketing: true,
    salesforce: true,
    id: "tool/connect-account.no-teams",
  },
  {
    teams: false,
    marketing: true,
    salesforce: false,
    id: "tool/connect-account.no-teams-salesforce",
  },
  {
    teams: false,
    marketing: false,
    salesforce: true,
    id: "tool/connect-account.no-teams-marketing",
  },
  {
    teams: false,
    marketing: false,
    salesforce: false,
    id: "tool/connect-account.no-teams-marketing-salesforce",
  },
] as const;

/** The seed of connect-account's wording that names exactly these parts. */
function connectAccountId(here: ConnectAccountParts) {
  const wording = connectAccountWordings.find(
    (each) =>
      each.teams === here.teams &&
      each.marketing === here.marketing &&
      each.salesforce === here.salesforce
  );
  // Eight wordings for eight ways the three can stand: none is missing, so this never throws.
  if (wording === undefined) throw new Error("No connect-account wording.");
  return wording.id;
}

/**
 * connect-account's words for a market (B2BX1): Teams, HubSpot's marketing and Salesforce are
 * named only where that market serves them, so the model never offers a link the tool refuses or
 * a part of an account no tool of this market uses. Where all three are on (the founders'
 * `internal`) the words are the ones before B2BX1 with Salesforce added. Each wording is its own
 * seed (`config/prompts/tool/connect-account*.md`); the choice of one stays here.
 */
export function connectAccountWords(here: ConnectAccountParts) {
  return toolWords(connectAccountId(here)).description;
}

/** What a market serves of the parts connect-account names only where they are on. */
function servedIn(market: string | undefined) {
  const on = (feature: string) =>
    market !== undefined && featureOn(market, feature);
  return {
    teams: on(abilityFeatures.microsoft["chat.post"]),
    marketing: on(abilityFeatures.hubspot["marketing.draft"]),
    salesforce: on(featureOf.salesforce),
  };
}

function connectAccountIn(parts: ConnectAccountParts) {
  return registeredTool(connectAccountId(parts), {
    availableInSubagents: false,
    inputSchema: z.object({
      provider: z.enum(otherProviders),
      abilities: z.array(z.enum(connectorAbilities)).max(9).default([]),
      account: accountField,
    }),
    endsTurn: whenSaid,
    async execute(input, context) {
      await requirePort(context, "connector", "Connecting an account");
      const here = await offeredHere(
        context.session.auth,
        input.provider,
        input.abilities
      );
      if (!here.offered) return notHere(input.provider);
      if (here.partsOff.length > 0) {
        return {
          said: false,
          note: `Connecting ${controlPlane.copy.connect.providers[input.provider]} for ${here.partsOff.join(", ")} is not offered where this person is, so nothing was sent. Say so in a line, and offer what works here instead.`,
        };
      }
      const elsewhere = await whenOursIsNotHere(
        context.session.auth,
        input.provider
      );
      if (elsewhere !== undefined) return elsewhere;
      return sendConnectLink(
        context.session.auth,
        input.abilities,
        input.provider,
        { account: input.account }
      );
    },
  });
}

/** connect-account in every market's words: the ones before B2BX1 where everything is on. */
const connectAccountByParts = new Map(
  [false, true].flatMap((teams) =>
    [false, true].flatMap((marketing) =>
      [false, true].map((salesforce) => {
        const here = { teams, marketing, salesforce };
        return [JSON.stringify(here), connectAccountIn(here)] as const;
      })
    )
  )
);

/** The one a market with all three on has, and the one tests and callers outside a turn take. */
export const connectAccount = connectAccountIn({
  teams: true,
  marketing: true,
  salesforce: true,
});

/** What an Outlook the connection service holds allows through the relay (OLK2). */
const heldOutlookAbilities = [
  "mail.read",
  "mail.draft",
  "mail.send",
  "mail.organize",
  "calendar.read",
  "calendar.write",
];

export const disconnectAccount = registeredTool("tool/disconnect-account", {
  availableInSubagents: false,
  inputSchema: z.object({
    provider: z.enum(otherProviders),
    account: accountField,
  }),
  endsTurn: whenSaid,
  approval: {
    request: always(),
    prompt: ({ input }) =>
      input.account === undefined
        ? `Okay to disconnect your ${controlPlane.copy.connect.providers[input.provider]} account? I'll delete what I kept of it and stop using it.`
        : oneAccountAsk(input.provider, input.account),
  },
  execute: (input, context) =>
    disconnectFromTurn(context.session.auth, input.provider, input.account),
});

/**
 * Their connected accounts, by their own names, and which one a call that names none uses: what
 * is kept of each, never a token or an address. Changing the default changes nothing at the
 * vendor (WA3).
 */
export const accounts = registeredTool("tool/accounts", {
  availableInSubagents: false,
  inputSchema: z.object({
    provider: z.enum(connectorProviders).optional(),
    useByDefault: z.string().trim().min(1).max(40).optional(),
  }),
  async execute(input, context) {
    const userId = connectionOwner(context.session.auth);
    if (!userId) {
      return {
        accounts: [],
        note: "This only works for the person themselves.",
      };
    }
    if (input.useByDefault !== undefined && input.provider !== undefined) {
      const done = await preferConnectorAccount(
        userId,
        input.provider,
        input.useByDefault,
        new Date()
      );
      if (!done) {
        return {
          accounts: [],
          note: `They have no ${controlPlane.copy.connect.providers[input.provider]} account called "${input.useByDefault}" here.`,
        };
      }
    }
    const rows = await listConnectorAccounts(userId, input.provider);
    // An Outlook the connection service holds, where no Microsoft grant of ours stands, is their
    // Microsoft "primary": what the Outlook tools use through the relay (OLK2).
    const held =
      (input.provider === undefined || input.provider === "microsoft") &&
      !rows.some((row) => row.provider === "microsoft")
        ? (
            await appStatesOf(userId).catch(() => new Map<string, string>())
          ).get("outlook")
        : undefined;
    const heldRow =
      held === "active" || held === "reconnect"
        ? [
            {
              provider: "microsoft",
              name: controlPlane.copy.connect.providers.microsoft,
              account: "primary",
              works: held === "active",
              allows: heldOutlookAbilities,
              byDefault: true,
            },
          ]
        : [];
    return {
      accounts: [
        ...rows.map((row, index) => ({
          provider: row.provider,
          name: isConnectorProvider(row.provider)
            ? controlPlane.copy.connect.providers[row.provider]
            : row.provider,
          account: row.account,
          works: row.status === "active",
          allows: row.abilities,
          // The first row of each provider is the one a call that names none uses.
          byDefault:
            rows.findIndex(({ provider }) => provider === row.provider) ===
            index,
        })),
        ...heldRow,
      ],
    };
  },
});

export default defineDynamic(async (context) => {
  // Unknown (a failed or slow read, or anyone's session but the person's own) keeps the first words.
  const connected = await connectedProviders(context);
  const noCalendar =
    connected !== undefined &&
    !connected.has("google") &&
    !connected.has("microsoft") &&
    !connected.has("app:outlook");
  return resolveModeTools(context, {
    interactive: {
      accounts,
      "connect-account":
        connectAccountByParts.get(
          JSON.stringify(servedIn(turnAttributes(context.session.auth)?.market))
        ) ?? connectAccount,
      "disconnect-account": disconnectAccount,
      "google-connect": noCalendar
        ? publicConnectOrigin() === undefined
          ? googleConnectNotYet
          : googleConnectOffering
        : googleConnect,
      "google-disconnect": googleDisconnect,
    },
  });
});
