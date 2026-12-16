import type { Metadata } from "next";
import { QueryProvider } from "@app/_providers/query-provider";
import { TRPCProvider } from "@web/trpc/client";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

/**
 * The one place in this app with a client data layer: the vault's forms and nothing else. Each page
 * draws its own frame in the soft daylight (face round, FCS8), since only the page knows whether its
 * code came back: the confirmed vault carries the dock and the menu (WD1, WD2), a page still waiting
 * for its code carries none, and its mark links nowhere.
 */
export default function VaultLayout({ children }: LayoutProps<"/vault">) {
  return (
    <QueryProvider>
      <TRPCProvider>{children}</TRPCProvider>
    </QueryProvider>
  );
}
