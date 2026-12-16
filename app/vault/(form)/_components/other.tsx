"use client";

import type { VaultItem } from "@shared/vault/schema";
import { VaultItemList } from "./section";

/**
 * Items of a kind with no form of its own (an identity, a phone, a token), as rows under the
 * section the page puts them in (WD4), each with the same delete. Nothing when there are none.
 */
export function VaultOtherItems({
  items,
}: {
  readonly items: readonly VaultItem[];
}) {
  if (items.length === 0) return null;

  return (
    <div className="border-b border-border/50">
      <VaultItemList items={items} />
    </div>
  );
}
