/* oxlint-disable vitest/require-mock-type-parameters -- Auth initialization needs a deliberately partial Better Auth fixture. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const handler = vi.fn<(request: Request) => Promise<Response>>();
const mocks = vi.hoisted(() => ({
  getAuth: vi.fn(),
  toNextJsHandler: vi.fn(),
}));

vi.mock("@db/services/auth", () => ({ getAuth: mocks.getAuth }));
vi.mock("better-auth/next-js", () => ({
  toNextJsHandler: mocks.toNextJsHandler,
}));

const callback = "https://agent.example/api/auth/callback/link?code=a&state=b";

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  handler.mockResolvedValue(Response.json({ ok: true }));
  mocks.toNextJsHandler.mockReturnValue({ GET: handler, POST: handler });
});

describe("auth route initialization", () => {
  it("retries after transient installation-secret failures", async () => {
    mocks.getAuth
      .mockRejectedValueOnce(new Error("Secrets temporarily unavailable"))
      .mockResolvedValueOnce({});
    const { GET } = await import("@app/api/auth/[...all]/route");

    await expect(GET(new Request(callback))).rejects.toThrow(
      "Secrets temporarily unavailable"
    );
    await expect(GET(new Request(callback))).resolves.toMatchObject({
      status: 200,
    });
    expect(mocks.getAuth).toHaveBeenCalledTimes(2);
    expect(handler).toHaveBeenCalledOnce();
  });
});

describe("what a browser can reach", () => {
  it.each([
    ["GET", "/api/auth/get-session"],
    ["GET", "/api/auth/list-sessions"],
    ["POST", "/api/auth/update-user"],
    ["POST", "/api/auth/sign-out"],
    ["POST", "/api/auth/phone-number/send-otp"],
    ["POST", "/api/auth/phone-number/verify"],
    ["POST", "/api/auth/web-grant/open"],
    ["POST", "/api/auth/link/connect"],
    ["GET", "/api/auth/callback/other"],
  ])("is not %s %s", async (method, path) => {
    const route = await import("@app/api/auth/[...all]/route");
    const send = method === "GET" ? route.GET : route.POST;

    const response = await send(
      new Request(`https://agent.example${path}`, { method })
    );

    expect(response.status).toBe(404);
    expect(mocks.getAuth).not.toHaveBeenCalled();
  });

  it("is where the wallet's OAuth comes back to", async () => {
    mocks.getAuth.mockResolvedValue({});
    const { GET } = await import("@app/api/auth/[...all]/route");

    await expect(GET(new Request(callback))).resolves.toMatchObject({
      status: 200,
    });
    expect(handler).toHaveBeenCalledOnce();
  });
});
