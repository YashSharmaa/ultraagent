import type { Metadata } from "next";
import type { ReactNode } from "react";
import { z } from "zod";
import { placesCopy } from "@config/copy";
import { VaultAddresses } from "./_components/addresses";
import { VaultAuthenticators } from "./_components/authenticators";
import { VaultContacts } from "./_components/contacts";
import { VaultLogins } from "./_components/logins";
import { VaultOtherItems } from "./_components/other";
import { VaultSignIns } from "./_components/signins";
import { keptSignInsOf, readVaultItems } from "@db/services/vault";
import { requireRequestScope, UnconfirmedError } from "@web/auth/request-scope";
import { WorldFrame } from "@web/components/world/frame";
import { CodeView } from "../confirm/code-view";

const words = placesCopy.vault;

export const metadata: Metadata = {
  title: placesCopy.dock.places.vault,
  robots: { index: false, follow: false },
};

/** One of the vault's sections: a heading in Title type, then its rows between hairlines. */
function VaultGroup({
  id,
  title,
  line,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly line?: string;
  readonly children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="type-section-title" id={id}>
          {title}
        </h2>
        {line === undefined ? null : (
          <p className="type-supporting-body text-muted-foreground">{line}</p>
        )}
      </div>
      {children}
    </section>
  );
}

export default async function Page({ searchParams }: PageProps<"/vault">) {
  const scope = await requireRequestScope().catch((cause: unknown) => {
    if (cause instanceof UnconfirmedError) return cause;
    throw cause;
  });
  // A session a link opened stays shut until its code arrives in the owner's chat, with no dock.
  if (scope instanceof UnconfirmedError) {
    const query = new URLSearchParams(
      Object.entries(await searchParams).flatMap(([key, value]) => {
        const one = z.string().safeParse(value);
        return one.success ? [[key, one.data]] : [];
      })
    ).toString();
    return (
      <WorldFrame>
        <CodeView
          userId={scope.userId}
          next={query === "" ? "/vault" : `/vault?${query}`}
        />
      </WorldFrame>
    );
  }
  const items = await readVaultItems(scope);
  // Kept sign-ins (F50): by host and end, never what they hold, each with the same delete.
  const signIns = await keptSignInsOf(scope, new Date().getTime());
  const itemsByKind = Object.groupBy(items, (item) => item.kind);
  const personalOther = items.filter(
    (item) => item.kind === "identity" || item.kind === "phone"
  );
  const agentTokens = items.filter((item) => item.kind === "token");
  const agentEmpty = signIns.length === 0 && agentTokens.length === 0;

  return (
    // The dock with the Vault marked, and the column on the one left edge every signed-in page
    // shares (WD1, WEB-5). Three sections as the vault holds them (WD4): no secret is ever shown
    // back, only each item's name and account.
    <WorldFrame dock="vault">
      <main className="world-wide flex min-w-0 flex-col gap-10">
        <h1 className="type-page-title">{placesCopy.dock.places.vault}</h1>
        <VaultGroup id="vault-logins" title={words.logins}>
          {/* Rows between hairlines, never cards (UIV9); each opens its list and its Add. */}
          <div className="world-rows">
            <VaultLogins items={itemsByKind.login ?? []} />
            <VaultAuthenticators items={itemsByKind.totp ?? []} />
          </div>
        </VaultGroup>
        <VaultGroup id="vault-personal" title={words.personal}>
          <div className="world-rows">
            <VaultAddresses items={itemsByKind.address ?? []} />
            <VaultContacts items={itemsByKind.contact ?? []} />
          </div>
          <VaultOtherItems items={personalOther} />
        </VaultGroup>
        <VaultGroup id="vault-agent" line={words.agentLine} title={words.agent}>
          {agentEmpty ? (
            <p className="type-supporting-body text-muted-foreground">
              {words.agentEmpty}
            </p>
          ) : (
            <div className="border-t border-border/50">
              <VaultSignIns items={signIns} />
              <VaultOtherItems items={agentTokens} />
            </div>
          )}
        </VaultGroup>
      </main>
    </WorldFrame>
  );
}
