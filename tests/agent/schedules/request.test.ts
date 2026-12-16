import type { readFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface TestEnvironment {
  NODE_ENV: "development" | "production" | "test";
}

const mocks = vi.hoisted(() => {
  const env: TestEnvironment = { NODE_ENV: "development" };
  return { env, readFile: vi.fn<typeof readFile>() };
});

vi.mock("node:fs/promises", () => ({ readFile: mocks.readFile }));
vi.mock("@shared/environment", () => ({ env: mocks.env }));
vi.mock("@shared/environment/origin", () => ({
  agentOrigin: () => "https://example.com",
}));

import {
  postScheduledReport,
  postScheduledRunRoute,
} from "@agent/lib/schedules/request";

describe("scheduled run requests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null)));
    mocks.env.NODE_ENV = "development";
    mocks.readFile.mockResolvedValue(
      JSON.stringify({
        appRoot: process.cwd(),
        origin: "http://127.0.0.1:51829",
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows this deployment's own secret", async () => {
    vi.stubEnv("MESSAGING_SWEEP_SECRET", "a-secret-for-this-test");
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 202 }));
    await postScheduledReport("run-1");
    const [, sent] = vi.mocked(fetch).mock.lastCall ?? [];
    expect(new Headers(sent?.headers).get("authorization")).toBe(
      "Bearer a-secret-for-this-test"
    );
    vi.unstubAllEnvs();
  });

  it("accepts only the report handler's asynchronous acknowledgment", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 202 }));
    await expect(postScheduledReport("run-1")).resolves.toBeUndefined();
  });

  it("rejects a successful HTML fallback instead of losing a scheduled report", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response("<!doctype html><h1>404</h1>", {
        status: 200,
        headers: { "content-type": "text/html" },
      })
    );
    await expect(postScheduledReport("run-1")).rejects.toThrow(
      "Scheduled report callback failed (200)"
    );
  });

  it("leaves local callbacks to Eve local development authentication", async () => {
    await postScheduledRunRoute("/internal/scheduled-run/respond", {
      answer: "Logan",
      leaseToken: "lease-1",
      runId: "run-1",
    });

    expect(fetch).toHaveBeenCalledWith(
      new URL("http://127.0.0.1:51829/internal/scheduled-run/respond"),
      expect.objectContaining({ method: "POST", redirect: "error" })
    );
    expect(sentHeaders().get("authorization")).toBeNull();
    expect(sentHeaders().get("content-type")).toBe("application/json");
  });

  it("asks where the agent is, outside Next development", async () => {
    mocks.env.NODE_ENV = "test";

    await postScheduledRunRoute("/internal/scheduled-run/report", {
      runId: "run-1",
    });

    expect(mocks.readFile).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith(
      new URL("https://example.com/internal/scheduled-run/report"),
      expect.objectContaining({ method: "POST", redirect: "error" })
    );
  });

  it("ignores a development registry owned by another checkout", async () => {
    mocks.readFile.mockResolvedValue(
      JSON.stringify({
        appRoot: "/tmp/another-checkout",
        origin: "http://127.0.0.1:51829",
      })
    );

    await postScheduledRunRoute("/internal/scheduled-run/report", {
      runId: "run-1",
    });

    expect(fetch).toHaveBeenCalledWith(
      new URL("https://example.com/internal/scheduled-run/report"),
      expect.objectContaining({ method: "POST", redirect: "error" })
    );
  });
});

function sentHeaders() {
  const call = vi.mocked(fetch).mock.calls[0];
  if (!call) throw new Error("No scheduled run request was sent.");
  return new Headers(call[1]?.headers);
}
