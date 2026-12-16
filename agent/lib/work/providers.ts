/**
 * Which of their accounts holds each kind of their work, read from their rows (decision OWN8;
 * `core/work/providers.ts`): our own grants, an Outlook the connection service holds for them, and
 * whether our Microsoft grant may hold files. One fact every offer, brief and line reads, so none of
 * them guesses Google. Never throws: undefined where a read fails, and then nothing is offered.
 */
import { fileStores } from "@config/settings";
import { connectorProviders } from "@core/ports/connector";
import type { ConnectorProvider } from "@core/ports/connector";
import { accountsOf, providersFrom } from "@core/work/providers";
import type { Providers } from "@core/work/providers";
import { appStatesOf } from "@db/services/app-connections";
import { listConnectorAccounts } from "@db/services/connectors";
import { unaskableAt } from "@agent/lib/tool-scope";

const knownProviders: ReadonlySet<string> = new Set(connectorProviders);

function isProvider(provider: string): provider is ConnectorProvider {
  return knownProviders.has(provider);
}

/**
 * Each of their providers' abilities our client cannot ask for yet, in their market (OWN62): an
 * account is never said to hold what its tools are kept off for. Unknown reads as none.
 */
async function unaskableOf(
  market: string | undefined,
  providers: readonly string[]
) {
  if (market === undefined) return undefined;
  const read = await Promise.all(
    [...new Set(providers)]
      .filter(isProvider)
      .map(
        async (provider) =>
          [
            provider,
            await unaskableAt(market, provider).catch(() => undefined),
          ] as const
      )
  );
  return Object.fromEntries(
    read.flatMap(([provider, abilities]) =>
      abilities === undefined ? [] : [[provider, abilities] as const]
    )
  );
}

export async function providersOf(
  userId: string,
  /** Their market, where known: an ability our client cannot ask for there is held by none. */
  market?: string
): Promise<Providers | undefined> {
  try {
    const [accounts, apps] = await Promise.all([
      listConnectorAccounts(userId),
      appStatesOf(userId),
    ]);
    const held = apps.get("outlook");
    return providersFrom({
      accounts,
      heldOutlook:
        held === "active"
          ? "active"
          : held === "reconnect"
            ? "reconnect"
            : undefined,
      microsoftFiles: fileStores.microsoftFiles,
      unaskable: await unaskableOf(
        market,
        accounts.map(({ provider }) => provider)
      ),
    });
  } catch {
    return undefined;
  }
}

/**
 * Their accounts whose sign-in needs doing again, by our own products' names, read from their rows
 * (OWN8, OWN37): only those names come out, joined. Undefined where none lapsed, or where the rows
 * could not be read. Never throws.
 */
export async function lapsedAccountsOf(
  userId: string
): Promise<string | undefined> {
  const providers = await providersOf(userId);
  if (providers === undefined) return undefined;
  const { lapsed } = accountsOf(providers);
  return lapsed.length === 0 ? undefined : lapsed.join(", ");
}
