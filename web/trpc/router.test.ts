import { beforeEach, describe, expect, it, vi } from "vitest";
import * as Vault from "@db/services/vault";
import type { AccessScope } from "@shared/identity/access-scope";
import { appRouter } from "./router";

const deleteVaultItemMock = vi.spyOn(Vault, "deleteVaultItem");
const saveVaultItemMock = vi.spyOn(Vault, "saveVaultItem");

const scope = {
  userId: "user-1",
  workspaceId: "workspace-1",
} satisfies AccessScope;

describe("appRouter", () => {
  beforeEach(() => vi.clearAllMocks());

  it("is the vault and nothing else", () => {
    expect(Object.keys(appRouter)).toContain("vault");
    expect(Object.keys(appRouter)).not.toContain("chats");
    expect(Object.keys(appRouter)).not.toContain("googleWorkspace");
  });

  it("removes an item in the scope of the session", async () => {
    deleteVaultItemMock.mockResolvedValue(true);

    await appRouter.createCaller({ scope }).vault.remove({ id: "item-1" });

    expect(deleteVaultItemMock).toHaveBeenCalledWith(scope, "item-1");
  });

  it("rejects an invalid item before anything is stored", async () => {
    await expect(
      appRouter.createCaller({ scope }).vault.remove({ id: "" })
    ).rejects.toThrow("Too small");
    expect(saveVaultItemMock).not.toHaveBeenCalled();
    expect(deleteVaultItemMock).not.toHaveBeenCalled();
  });
});
