"use client";

import { PlusIcon } from "lucide-react";
import type { VaultItem } from "@shared/vault/schema";
import { Button } from "@web/components/ui/button";
import {
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@web/components/ui/dialog";
import { AuthenticatorForm } from "./form";
import {
  useVaultSection,
  VaultItemBrowser,
  VaultSection,
  VaultSectionBackButton,
  VaultSectionContent,
  VaultSectionTrigger,
} from "../section";
import { useVaultSetup } from "../setup";

/** Authenticator codes for the sites they sign in to (founder ruling N6, decision FN1). */
export function VaultAuthenticators({
  items,
}: {
  readonly items: readonly VaultItem[];
}) {
  const setup = useVaultSetup();
  const initialAdd = setup?.kind === "totp";
  const section = useVaultSection(initialAdd ? "add" : "list");

  return (
    <VaultSection
      onOpenChange={section.onOpenChange}
      open={section.open}
      title="Authenticator codes"
    >
      <VaultSectionTrigger items={items} title="Authenticator codes" />
      <VaultSectionContent view={section.view}>
        {section.view === "list" ? (
          <>
            <DialogHeader className="pr-10 sm:pr-6">
              <DialogTitle>Authenticator codes</DialogTitle>
              <DialogDescription>
                {items.length > 0
                  ? `${items.length.toLocaleString()} saved. Each makes codes for its own site only.`
                  : "Save a site's authenticator setup key, and the agent can put in its code when that site asks."}
              </DialogDescription>
            </DialogHeader>
            <VaultItemBrowser
              items={items}
              searchId="vault-search-authenticators"
              title="Authenticator codes"
            />
            <div className="flex justify-end gap-2">
              <Button
                onClick={() => {
                  section.setView("add");
                }}
                type="button"
              >
                <PlusIcon />
                Add authenticator
              </Button>
            </div>
          </>
        ) : (
          <>
            <VaultSectionBackButton
              onClick={() => {
                section.setView("list");
              }}
              title="Authenticator codes"
            />
            <DialogHeader className="pr-10 sm:pr-6">
              <DialogTitle>Add authenticator</DialogTitle>
              <DialogDescription>
                The setup key is encrypted before database storage and is never
                shown again after saving, to you or to the agent.
              </DialogDescription>
            </DialogHeader>
            <AuthenticatorForm
              initialLabel={initialAdd ? setup.label : undefined}
              initialOrigin={setup?.kind === "totp" ? setup.origin : undefined}
              onSaved={() => {
                section.setView("list");
              }}
            />
          </>
        )}
      </VaultSectionContent>
    </VaultSection>
  );
}
