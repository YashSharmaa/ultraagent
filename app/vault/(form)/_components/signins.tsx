"use client";

import type { VaultItem } from "@shared/vault/schema";
import { VaultItemList } from "./section";

/**
 * The sign-ins kept for them (F50, "keep me signed in"): each by its site's host and when it
 * ends, with the same delete every vault item has. What a sign-in holds is never shown.
 */
export function VaultSignIns({
  items,
}: {
  readonly items: readonly {
    readonly id: string;
    readonly host: string;
    readonly expiresAt: number;
  }[];
}) {
  if (items.length === 0) return null;
  const shown: readonly VaultItem[] = items.map((item) => {
    const at = new Date(item.expiresAt).toISOString();
    return {
      account: `Kept signed in until ${new Date(
        item.expiresAt
      ).toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
      })}`,
      createdAt: at,
      hasSecret: true,
      id: item.id,
      kind: "signin_session",
      label: item.host,
      updatedAt: at,
    };
  });

  // Under the page's Agent items (WD4), which says what these are.
  return (
    <div className="border-b border-border/50">
      <VaultItemList items={shown} />
    </div>
  );
}
