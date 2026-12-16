"use client";

import { useQueryClient } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import { createTRPCContext } from "@trpc/tanstack-react-query";
import { useState, type ReactNode } from "react";
import type { AppRouter } from "./router";

const { TRPCProvider: Provider, useTRPC } = createTRPCContext<AppRouter>();

export { useTRPC };

export function TRPCProvider({ children }: { readonly children: ReactNode }) {
  const queryClient = useQueryClient();
  const [trpcClient] = useState(() =>
    createTRPCClient<AppRouter>({
      links: [httpBatchLink({ url: "/api/trpc" })],
    })
  );

  return (
    <Provider queryClient={queryClient} trpcClient={trpcClient}>
      {children}
    </Provider>
  );
}
