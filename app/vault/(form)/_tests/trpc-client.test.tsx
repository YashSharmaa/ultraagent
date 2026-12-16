/**
 * The vault's client data layer is on tRPC's supported TanStack Query integration, and a vault
 * mutation still reaches the vault's own route the way it did on the classic one: the same batch
 * request, the same cache key, the same guard and the same error (decision DEP11).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  type QueryClient,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { QueryProvider } from "@app/_providers/query-provider";
import type { AccessScope } from "@shared/identity/access-scope";
import type * as RequestScope from "@web/auth/request-scope";

const scope = {
  userId: "user-1",
  workspaceId: "workspace-1",
} satisfies AccessScope;

const vault = vi.hoisted(() => ({
  deleteVaultItem: vi.fn<() => Promise<boolean>>(),
  saveVaultItem: vi.fn<() => Promise<void>>(),
}));
vi.mock("@db/services/vault", () => vault);
vi.mock("@web/auth/request-scope", async (original) => ({
  ...(await original<typeof RequestScope>()),
  requireRequestScope: () => Promise.resolve(scope),
}));

const { TRPCProvider, useTRPC } = await import("@web/trpc/client");
const route = await import("@app/api/trpc/[trpc]/route");

const root = join(import.meta.dirname, "..", "..", "..", "..");

function sourcesUnder(folder: string): string[] {
  return readdirSync(join(root, folder), {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile() && /\.(?:ts|tsx)$/u.test(entry.name))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)));
}

/**
 * Every request the client sends goes to the vault's real route handler at this address, as a
 * browser would send it, with the page's origin.
 */
function serveAt(address: string, sent: Request[], pageOrigin: string) {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    headers.set("origin", pageOrigin);
    const request = new Request(new URL(url, address), { ...init, headers });
    sent.push(request.clone());
    return route.POST(request);
  });
}

function useRemove(onSuccess: () => void) {
  const trpc = useTRPC();
  return useMutation(trpc.vault.remove.mutationOptions({ onSuccess }));
}

interface Mounted {
  readonly mutation: ReturnType<typeof useRemove>;
  readonly queryClient: QueryClient;
}

function Probe({
  onMount,
  onSuccess,
}: {
  readonly onMount: (mounted: Mounted) => void;
  readonly onSuccess: () => void;
}) {
  onMount({ mutation: useRemove(onSuccess), queryClient: useQueryClient() });
  return null;
}

/** Mounts the vault's providers, as its layout does, and hands back one remove mutation. */
function mountRemove(onSuccess: () => void): Mounted {
  const mounted: Mounted[] = [];
  renderToStaticMarkup(
    <QueryProvider>
      <TRPCProvider>
        <Probe onMount={(one) => mounted.push(one)} onSuccess={onSuccess} />
      </TRPCProvider>
    </QueryProvider>
  );
  const [one] = mounted;
  if (!one) throw new Error("the probe did not render");
  return one;
}

async function settled(queryClient: QueryClient) {
  await vi.waitFor(() => {
    const [mutation] = queryClient.getMutationCache().getAll();
    expect(mutation?.state.status).toMatch(/^(?:success|error)$/u);
  });
  const [mutation] = queryClient.getMutationCache().getAll();
  if (!mutation) throw new Error("no mutation ran");
  return mutation;
}

describe("the vault's tRPC client", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vault.deleteVaultItem.mockReset().mockResolvedValue(true);
  });

  it("is on the supported integration, and nothing uses the classic one", () => {
    const classic = [...sourcesUnder("app"), ...sourcesUnder("web")].filter(
      (file) => {
        if (file === relative(root, import.meta.filename)) return false;
        const source = readFileSync(join(root, file), "utf8");
        return (
          /["']@trpc\/react-query["'/]/u.test(source) ||
          /\bcreateTRPCReact\b/u.test(source)
        );
      }
    );
    expect(classic, "these still use the deprecated classic client").toEqual(
      []
    );

    const { dependencies } = z
      .object({ dependencies: z.record(z.string(), z.string()) })
      .parse(JSON.parse(readFileSync(join(root, "package.json"), "utf8")));
    const trpc = Object.entries(dependencies).filter(([name]) =>
      name.startsWith("@trpc/")
    );
    expect(trpc.map(([name]) => name).toSorted()).toEqual([
      "@trpc/client",
      "@trpc/server",
      "@trpc/tanstack-react-query",
    ]);
    expect(
      new Set(trpc.map(([, version]) => version)).size,
      "the tRPC packages must move together, at one exact release"
    ).toBe(1);
    expect(trpc[0]?.[1]).toMatch(/^\d+\.\d+\.\d+$/u);
  });

  it("removes an item through the vault's route, as one batched POST", async () => {
    const sent: Request[] = [];
    serveAt("https://vault.example", sent, "https://vault.example");
    const onSuccess = vi.fn<() => void>();
    const { mutation, queryClient } = mountRemove(onSuccess);

    mutation.mutate({ id: "item-1" });
    const ran = await settled(queryClient);

    expect(ran.state.status).toBe("success");
    expect(onSuccess).toHaveBeenCalledOnce();
    expect(vault.deleteVaultItem).toHaveBeenCalledWith(scope, "item-1");
    expect(ran.options.mutationKey).toEqual([["vault", "remove"]]);
    expect(sent).toHaveLength(1);
    const [request] = sent;
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe(
      "https://vault.example/api/trpc/vault.remove?batch=1"
    );
    expect(await request?.json()).toEqual({ "0": { id: "item-1" } });
  });

  it("keeps the vault's same-origin guard, and says so as a tRPC error", async () => {
    const sent: Request[] = [];
    serveAt("https://vault.example", sent, "https://attacker.example");
    const onSuccess = vi.fn<() => void>();
    const { mutation, queryClient } = mountRemove(onSuccess);

    mutation.mutate({ id: "item-1" });
    const ran = await settled(queryClient);

    expect(ran.state.status).toBe("error");
    const { error } = ran.state;
    if (!(error instanceof TRPCClientError)) {
      throw new Error("the guard's refusal did not arrive as a tRPC error");
    }
    expect(error.data).toMatchObject({ code: "FORBIDDEN", httpStatus: 403 });
    expect(onSuccess).not.toHaveBeenCalled();
    expect(vault.deleteVaultItem).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
  });
});
