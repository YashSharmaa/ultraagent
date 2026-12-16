/* oxlint-disable vitest/require-mock-type-parameters -- Session lookup needs a deliberately partial Better Auth fixture. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAuthSession } from "@db/services/auth/session";
import { authSessionFor } from "@tests/helpers/auth-session";

const mocks = vi.hoisted(() => ({ getAuth: vi.fn(), getSession: vi.fn() }));

vi.mock("@db/services/auth", () => ({ getAuth: mocks.getAuth }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAuth.mockResolvedValue({
    api: { getSession: mocks.getSession },
  });
});

describe("auth session", () => {
  it("is whoever a one-time link opened it for, with or without a number on the account", async () => {
    const someone = authSessionFor({ id: "user-1" });
    mocks.getSession.mockResolvedValueOnce(someone);

    await expect(getAuthSession(new Headers())).resolves.toEqual(someone);
  });

  it("is nobody with no session, or one naming no account", async () => {
    mocks.getSession
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ user: { id: "" } });

    await expect(getAuthSession(new Headers())).resolves.toBeNull();
    await expect(getAuthSession(new Headers())).resolves.toBeNull();
  });
});
