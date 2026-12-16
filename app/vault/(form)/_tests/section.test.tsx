/**
 * The vault's list of saved logins draws each with our own icon, and asks no site for anything:
 * a favicon fetched from each saved site told every one of them the vault was opened (finding 258
 * of the cold audit).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}));

// The vault's own providers, as its layout mounts them: rendering asks the server for nothing.
const { QueryProvider } = await import("@app/_providers/query-provider");
const { TRPCProvider } = await import("@web/trpc/client");
const { VaultItemList } = await import("../_components/section");

describe("the vault's saved logins", () => {
  it("load no picture from any saved site", () => {
    const html = renderToStaticMarkup(
      <QueryProvider>
        <TRPCProvider>
          <VaultItemList
            items={[
              {
                account: "shop.example · ana@example.com",
                createdAt: "2026-11-18T00:00:00.000Z",
                hasSecret: true,
                id: "item-1",
                kind: "login",
                label: "Shop",
                updatedAt: "2026-11-18T00:00:00.000Z",
              },
            ]}
          />
        </TRPCProvider>
      </QueryProvider>
    );
    expect(html, "a saved site was asked for its favicon").not.toMatch(
      /<img[^>]+src="https?:/u
    );
    expect(html).toContain("Shop");
  });
});
