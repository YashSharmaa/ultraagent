/**
 * Which of their own accounts holds each kind of their work (decision OWN8): one fact every feature
 * reads, so an offer, a worker's brief and a line that says what could not be opened all name the
 * account they actually use. An Outlook held through a connection its owner made was once offered
 * Google Drive because each feature guessed Google on its own.
 *
 * What counts, ability by ability:
 * - a grant of ours counts for what its abilities hold (Gmail's mail, a calendar's events, Google
 *   Contacts), and only those our client can ask for, so no account is said to hold what its tools
 *   cannot read (OWN62); our Microsoft grant holds contacts only once it holds Contacts.Read
 *   (OWN68), and its files
 *   only once `fileStores.microsoftFiles` is on and the grant holds `files.write`;
 * - an Outlook the connection service holds, active, with no Microsoft row of ours, holds mail and
 *   the calendar alone, as the relay serves them (`relayedAbilities`, OLK2);
 * - a lapsed account is still theirs, marked lapsed, and is never offered as a place to keep files.
 *
 * Holders are in the order the work desk reads them (`workMailboxOf`): Google first, then
 * Microsoft, then one held for them, and any lapsed one after those that work. Pure.
 */
import type { ConnectorAbility } from "../ports/connector";
import { crmProviders } from "../ports/connector";

/** The kinds of their work an account can hold. */
const abilities = [
  "mail",
  "calendar",
  "contacts",
  "files",
  "crm",
  "team_chat",
  "notes",
  "issues",
] as const;

export type WorkAbility = (typeof abilities)[number];

/** One account that holds an ability: whose it is, how we reach it, and its own product's name. */
export interface Holder {
  readonly provider: string;
  /** `grant`: a connection of ours; `held`: one the connection service holds for them (OLK2). */
  readonly via: "grant" | "held";
  /** The product's own name for this part of their account, as they know it ("Outlook"). */
  readonly name: string;
  /** Connected, but its sign-in needs doing again. */
  readonly lapsed?: true | undefined;
}

export type Providers = Readonly<Record<WorkAbility, readonly Holder[]>>;

/** An account row as `listConnectorAccounts` gives it: no token, no name of the person. */
export interface ProviderAccount {
  readonly provider: string;
  readonly status: string;
  readonly abilities: readonly string[];
}

/** What a grant needs to hold an ability, and the product's name for that part of it. */
interface GrantRule {
  readonly needs: ConnectorAbility;
  readonly name: string;
}

/** What a grant at a provider holds, ability by ability. */
type GrantHolds = Readonly<Partial<Record<WorkAbility, GrantRule>>>;

/** The name of a provider's files store as a person knows it ("Google Drive"), where it has one. */
export function filesStoreName(provider: string) {
  return grantHoldsOf(provider).files?.name;
}

/** What a grant at this provider can hold; nothing for a provider with no work of theirs here. */
function grantHoldsOf(provider: string): GrantHolds {
  switch (provider) {
    case "google": {
      return {
        mail: { needs: "mail.read", name: "Gmail" },
        calendar: { needs: "calendar.read", name: "Google Calendar" },
        contacts: { needs: "contacts.read", name: "Google Contacts" },
        files: { needs: "files.read", name: "Google Drive" },
      };
    }
    case "microsoft": {
      return {
        mail: { needs: "mail.read", name: "Outlook" },
        calendar: { needs: "calendar.read", name: "Outlook calendar" },
        // Once the grant holds Contacts.Read, which the founders add first (OWN68).
        contacts: { needs: "contacts.read", name: "Outlook contacts" },
        files: { needs: "files.write", name: "OneDrive" },
        team_chat: { needs: "chat.read", name: "Teams" },
      };
    }
    case "slack": {
      return { team_chat: { needs: "chat.read", name: "Slack" } };
    }
    case "notion": {
      return { notes: { needs: "notes.read", name: "Notion" } };
    }
    case "linear": {
      return { issues: { needs: "issues.read", name: "Linear" } };
    }
    // What wants them on GitHub, read as issues are (OWN61).
    case "github": {
      return { issues: { needs: "code.read", name: "GitHub" } };
    }
    case "hubspot": {
      return { crm: { needs: "crm.read", name: "HubSpot" } };
    }
    case "attio": {
      return { crm: { needs: "crm.read", name: "Attio" } };
    }
    case "affinity": {
      return { crm: { needs: "crm.read", name: "Affinity" } };
    }
    case "salesforce": {
      return { crm: { needs: "crm.read", name: "Salesforce" } };
    }
    default: {
      return {};
    }
  }
}

/** What an Outlook the connection service holds can serve through the relay (OLK2). */
const heldHolds: Readonly<Partial<Record<WorkAbility, string>>> = {
  mail: "Outlook",
  calendar: "Outlook calendar",
};

/** Where each provider stands in the order: Google, Microsoft, the rest as listed. */
const providerOrder = [
  "google",
  "microsoft",
  "slack",
  "notion",
  "linear",
  "github",
  ...crmProviders,
] as const;

function placeOf(provider: string) {
  const at = providerOrder.findIndex((name) => name === provider);
  return at === -1 ? providerOrder.length : at;
}

/**
 * Each ability's holders. `heldOutlook` is the state of an Outlook the connection service holds,
 * where there is one; `microsoftFiles` is the setting that lets our Microsoft grant hold files.
 */
export function providersFrom(input: {
  readonly accounts: readonly ProviderAccount[];
  readonly heldOutlook?: "active" | "reconnect" | undefined;
  readonly microsoftFiles: boolean;
  /**
   * The abilities our client at a provider cannot ask for yet, by provider (TOOL-OFFER.a): a grant
   * holds none of them here, since every tool behind one is off (OWN62: Teams named as holding
   * their chat while its tools were off). Unknown, or a provider not named, holds what it holds.
   */
  readonly unaskable?:
    | Readonly<Partial<Record<string, ReadonlySet<string>>>>
    | undefined;
}): Providers {
  const found = new Map<WorkAbility, (Holder & { readonly place: number })[]>(
    abilities.map((ability) => [ability, []])
  );
  for (const account of input.accounts) {
    const holds = grantHoldsOf(account.provider);
    for (const ability of abilities) {
      const rule = holds[ability];
      if (rule === undefined || !account.abilities.includes(rule.needs)) {
        continue;
      }
      if (input.unaskable?.[account.provider]?.has(rule.needs) === true) {
        continue;
      }
      if (
        account.provider === "microsoft" &&
        ability === "files" &&
        !input.microsoftFiles
      ) {
        continue;
      }
      const lapsed = account.status !== "active";
      found.get(ability)?.push({
        provider: account.provider,
        via: "grant",
        name: rule.name,
        lapsed: lapsed ? true : undefined,
        place: placeOf(account.provider) * 2 + (lapsed ? 100 : 0),
      });
    }
  }
  // One held for them stands in only where no Microsoft row of ours exists, in any state (OLK2).
  const ourMicrosoft = input.accounts.some(
    (account) => account.provider === "microsoft"
  );
  if (input.heldOutlook !== undefined && !ourMicrosoft) {
    const lapsed = input.heldOutlook !== "active";
    for (const ability of abilities) {
      const name = heldHolds[ability];
      if (name === undefined) continue;
      found.get(ability)?.push({
        provider: "microsoft",
        via: "held",
        name,
        lapsed: lapsed ? true : undefined,
        place: placeOf("microsoft") * 2 + 1 + (lapsed ? 100 : 0),
      });
    }
  }
  const providers: Record<WorkAbility, readonly Holder[]> = {
    mail: [],
    calendar: [],
    contacts: [],
    files: [],
    crm: [],
    team_chat: [],
    notes: [],
    issues: [],
  };
  for (const ability of abilities) {
    providers[ability] = (found.get(ability) ?? [])
      .toSorted((a, b) => a.place - b.place)
      .map(({ place: _place, ...holder }) => holder);
  }
  return providers;
}

/** Whether an ability's first working holder is at this provider. */
export function firstHolderOf(
  providers: Providers,
  ability: WorkAbility
): Holder | undefined {
  return providers[ability].find((holder) => holder.lapsed !== true);
}

/**
 * What a worker is told of their accounts (OWN8, `message/worker.accounts`): every working holder of
 * each kind by its own product's name, in the order they are read, so someone with Gmail and an
 * Outlook is never told their mail is on one alone; whether any of their mail is held through the
 * connection they made, which opens no contacts or files; and which need signing in again, which
 * are never said as nothing connected.
 */
export function accountsOf(providers: Providers) {
  const working = (ability: WorkAbility) => {
    const names = providers[ability]
      .filter((holder) => holder.lapsed !== true)
      .map(({ name }) => name);
    return names.length === 0 ? undefined : [...new Set(names)].join(" and ");
  };
  return {
    mail: working("mail"),
    calendar: working("calendar"),
    contacts: working("contacts"),
    files: working("files"),
    held: providers.mail.some(
      (holder) => holder.via === "held" && holder.lapsed !== true
    ),
    lapsed: [
      ...new Set(
        abilities.flatMap((ability) =>
          providers[ability]
            .filter((holder) => holder.lapsed === true)
            .map(({ name }) => name)
        )
      ),
    ],
  };
}

/**
 * Whether Google holds their mail or their files, working: a Drive offer is made only then (OWN8,
 * amending DFO4 and DFO8). Someone on Microsoft alone is never offered Google's store.
 */
export function googleHoldsWork(providers: Providers) {
  return (["mail", "files"] as const).some((ability) =>
    providers[ability].some(
      (holder) => holder.provider === "google" && holder.lapsed !== true
    )
  );
}

/** The abilities nothing of theirs holds, working, of those a job needs. */
export function unheldOf(
  providers: Providers,
  needs: readonly WorkAbility[]
): readonly WorkAbility[] {
  return needs.filter(
    (ability) => firstHolderOf(providers, ability) === undefined
  );
}

/**
 * Which providers they connected, as the turn's tool counts keep it (OWN8; `turn_tool_counts`):
 * Google, Microsoft (held or ours), both, another app alone, or none. Provider ids alone.
 */
export function connectionStateOf(
  providers: Providers
): "none" | "google" | "microsoft" | "both" | "other" {
  const all = abilities.flatMap((ability) =>
    providers[ability].map(({ provider }) => provider)
  );
  const google = all.includes("google");
  const microsoft = all.includes("microsoft");
  if (google && microsoft) return "both";
  if (google) return "google";
  if (microsoft) return "microsoft";
  return all.length === 0 ? "none" : "other";
}
