import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("BETTER_AUTH_SECRET", "");
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@example.com/database");
  vi.stubEnv("SECRET_ENCRYPTION_KEY", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function secrets() {
  const { getInstallationSecrets } =
    await import("@db/services/installation-secrets");
  return getInstallationSecrets();
}

describe("installation secrets", () => {
  it("are what the deployment was given", async () => {
    vi.stubEnv(
      "BETTER_AUTH_SECRET",
      "explicit-auth-secret-0123456789abcdefghijkl"
    );
    vi.stubEnv("SECRET_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));

    await expect(secrets()).resolves.toEqual({
      betterAuthSecret: "explicit-auth-secret-0123456789abcdefghijkl",
      secretEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
    });
  });

  it("are never made up for a deployment, because a vault sealed with one is lost with it", async () => {
    await expect(secrets()).rejects.toThrow(
      "Set both BETTER_AUTH_SECRET and SECRET_ENCRYPTION_KEY"
    );
  });

  it("are not half given", async () => {
    vi.stubEnv(
      "BETTER_AUTH_SECRET",
      "explicit-auth-secret-0123456789abcdefghijkl"
    );

    await expect(secrets()).rejects.toThrow(
      "Set both BETTER_AUTH_SECRET and SECRET_ENCRYPTION_KEY"
    );
  });

  it("have local defaults in development, so `pnpm dev` needs nothing set", async () => {
    vi.stubEnv("NODE_ENV", "development");

    const { betterAuthSecret } = await secrets();

    expect(betterAuthSecret).toContain("not-for-production");
  });
});
