import { NextRequest } from "next/server";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { getAuthSession } from "@db/services/auth/session";
import {
  mintOperatorSession,
  operatorCookie,
} from "@shared/identity/operator-access";
import { proxy } from "../proxy";

const auth = vi.hoisted(() => ({ getSession: vi.fn<typeof getAuthSession>() }));
vi.mock("@db/services/auth/session", () => ({
  getAuthSession: auth.getSession,
}));

describe("what a person with no session reaches", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.getSession.mockResolvedValue(null);
  });

  it.each([
    ["GET", "/rights/export/abc"],
    ["POST", "/rights/export/abc"],
    ["GET", "/rights/receipt/6f4e1c9a-1111-4a2b-8c3d-0123456789ab"],
  ])(
    "lets %s %s through with no cookie, since the link is the only thing a person has",
    async (method, path) => {
      const response = await proxy(
        new NextRequest(`https://example.com${path}`, { method })
      );
      expect(response.headers.get("x-middleware-next")).toBe("1");
      expect(auth.getSession).not.toHaveBeenCalled();
    }
  );

  it("lets a provider's webhook through, since the channel verifies its signature", async () => {
    const response = await proxy(
      new NextRequest("https://example.com/webhooks/telegram", {
        method: "POST",
      })
    );
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(auth.getSession).not.toHaveBeenCalled();
  });

  it("opens the page a decline links, to someone with no account", async () => {
    const response = await proxy(
      new NextRequest("https://example.com/waitlist")
    );
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(auth.getSession).not.toHaveBeenCalled();
  });

  it.each(["/chat", "/sign-in", "/link", "/tasks", "/webhooksfoo"])(
    "leaves %s to be a page that does not exist, with nothing asked of a session",
    async (path) => {
      const response = await proxy(
        new NextRequest(`https://example.com${path}`)
      );
      expect(response.headers.get("x-middleware-next")).toBe("1");
      expect(auth.getSession).not.toHaveBeenCalled();
    }
  );

  it.each([
    "/vault",
    "/vault?setup=vault&kind=login",
    "/memory",
    "/memory/export",
    "/memory?done=saved",
  ])(
    "tells someone at %s with no session that the link has run out",
    async (path) => {
      const response = await proxy(
        new NextRequest(`https://example.com${path}`)
      );
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(
        "https://example.com/vault/expired"
      );
    }
  );

  it.each(["/api/link?attempt=a", "/api/trpc/vault.create"])(
    "answers %s with nothing but a refusal",
    async (path) => {
      const response = await proxy(
        new NextRequest(`https://example.com${path}`, { method: "POST" })
      );
      expect(response.status).toBe(401);
      expect(response.headers.get("location")).toBeNull();
    }
  );

  it("lets someone with a session through, and keeps it out of caches and search", async () => {
    auth.getSession.mockResolvedValue({
      user: { id: "someone" },
      session: { id: "session-someone" },
    });
    const response = await proxy(new NextRequest("https://example.com/vault"));
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("cache-control")).toBe(
      "no-store, no-transform"
    );
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("opens a one-time link with no session, and what it lands on keeps its address to itself", async () => {
    const response = await proxy(
      new NextRequest("https://example.com/grant/some-token")
    );
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("cache-control")).toBe(
      "no-store, no-transform"
    );
    expect(response.headers.get("referrer-policy")).toBe("same-origin");
    expect(auth.getSession).not.toHaveBeenCalled();
  });

  it("opens the page that says a link has run out", async () => {
    const response = await proxy(
      new NextRequest("https://example.com/vault/expired")
    );
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(auth.getSession).not.toHaveBeenCalled();
  });
});

function withOperatorCookie(path: string, init?: { readonly method: string }) {
  const session = mintOperatorSession(Date.now());
  if (!session) throw new Error("The console should be on.");
  return new NextRequest(`https://example.com${path}`, {
    ...init,
    headers: { cookie: `${operatorCookie.name}=${session.value}` },
  });
}

describe("the operator console at the proxy", () => {
  const token = "operator-token-for-a-test-0123456789";
  const signedInUser = {
    user: {
      id: "someone",
      phoneNumber: "+12025550100",
      phoneNumberVerified: true as const,
    },
    session: { id: "session-someone" },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("OPS_ACCESS_TOKEN", token);
    auth.getSession.mockResolvedValue(signedInUser);
  });

  afterEach(() => {
    vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
  });

  it.each(["/ops", "/ops/login", "/ops/session", "/ops/markets", "/ops/audit"])(
    "has no %s with no token, whoever asks",
    async (path) => {
      vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
      const response = await proxy(
        new NextRequest(`https://example.com${path}`)
      );
      expect(response.status).toBe(404);
      expect(auth.getSession).not.toHaveBeenCalled();
    }
  );

  it("has none with a token too short to count, whatever cookie comes with it", async () => {
    const request = withOperatorCookie("/ops");
    vi.stubEnv("OPS_ACCESS_TOKEN", "too-short");
    expect((await proxy(request)).status).toBe(404);
  });

  it.each(["/ops", "/ops/markets", "/ops/audit", "/ops/traces/abc"])(
    "sends %s to its own sign-in, and a user's session does not open it",
    async (path) => {
      const response = await proxy(
        new NextRequest(`https://example.com${path}`)
      );
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(
        "https://example.com/ops/login"
      );
      // Not asked at all: a user's account has no part in this.
      expect(auth.getSession).not.toHaveBeenCalled();
    }
  );

  it("opens only with its own cookie", async () => {
    const response = await proxy(withOperatorCookie("/ops/markets"));
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(auth.getSession).not.toHaveBeenCalled();
  });

  it("does not take a cookie that has run out", async () => {
    const stale = withOperatorCookie("/ops");
    vi.useFakeTimers({ now: Date.now() + 31 * 60 * 1000 });
    try {
      expect((await proxy(stale)).status).toBe(307);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a page out of any cache and any search engine", async () => {
    const { headers } = await proxy(withOperatorCookie("/ops/markets"));
    expect(headers.get("cache-control")).toBe("no-store, no-transform");
    expect(headers.get("x-robots-tag")).toBe("noindex");
    // A real browser sends `Origin: null` with a form from a page on `no-referrer`, and signing
    // in refuses that, so this is what keeps the console open to anyone at all.
    expect(headers.get("referrer-policy")).toBe("same-origin");
    expect(headers.get("x-frame-options")).toBe("DENY");
  });

  it("lets anyone reach the sign-in itself, and nothing behind it", async () => {
    const page = await proxy(new NextRequest("https://example.com/ops/login"));
    expect(page.headers.get("x-middleware-next")).toBe("1");
    const signIn = await proxy(
      new NextRequest("https://example.com/ops/session", { method: "POST" })
    );
    expect(signIn.headers.get("x-middleware-next")).toBe("1");
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])(
    "takes no %s on a page, even with its cookie",
    async (method) => {
      for (const path of ["/ops", "/ops/markets", "/ops/login", "/ops/audit"]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One after another, as a request.
        const response = await proxy(withOperatorCookie(path, { method }));
        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("GET, HEAD");
      }
    }
  );

  it("takes only a POST on the one route that is not a read", async () => {
    const response = await proxy(withOperatorCookie("/ops/session"));
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });

  // A founder's change to the prompt registry (decision PRG117): POST alone, on its own route.
  const change = "/ops/prompts/change/question/signs-as-them";

  it("takes a founder's change as a POST on its own route, and nothing else there", async () => {
    const posted = await proxy(withOperatorCookie(change, { method: "POST" }));
    expect(posted.headers.get("x-middleware-next")).toBe("1");
    expect(posted.headers.get("cache-control")).toBe("no-store, no-transform");
    for (const method of ["GET", "HEAD", "PUT", "PATCH", "DELETE"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another, as a request.
      const refused = await proxy(withOperatorCookie(change, { method }));
      expect(refused.status).toBe(405);
      expect(refused.headers.get("allow")).toBe("POST");
    }
    // An artifact's own page is still a page: a read alone.
    const page = await proxy(
      withOperatorCookie("/ops/prompts/question/signs-as-them", {
        method: "POST",
      })
    );
    expect(page.status).toBe(405);
  });

  // A founder's invite or removal of a waitlist lead (WLM35): POST alone, on its own route.
  it("takes a founder's waitlist change as a POST on its own route, and nothing else there", async () => {
    const route = "/ops/waitlist/change";
    const posted = await proxy(withOperatorCookie(route, { method: "POST" }));
    expect(posted.headers.get("x-middleware-next")).toBe("1");
    expect(posted.headers.get("cache-control")).toBe("no-store, no-transform");
    for (const method of ["GET", "HEAD", "PUT", "PATCH", "DELETE"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another, as a request.
      const refused = await proxy(withOperatorCookie(route, { method }));
      expect(refused.status).toBe(405);
      expect(refused.headers.get("allow")).toBe("POST");
    }
    // The page itself, and anything under the route, is a read alone.
    for (const path of ["/ops/waitlist", "/ops/waitlist/change/more"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another, as a request.
      const page = await proxy(withOperatorCookie(path, { method: "POST" }));
      expect(page.status).toBe(405);
    }
    const unsigned = await proxy(
      new NextRequest(`https://example.com${route}`, { method: "POST" })
    );
    expect(unsigned.status).toBe(303);
  });

  it("sends a change with no sitting to sign in as a new page, never posting it on", async () => {
    const response = await proxy(
      new NextRequest(`https://example.com${change}`, { method: "POST" })
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://example.com/ops/login"
    );
  });

  it("does not mistake something else for the console", async () => {
    const response = await proxy(new NextRequest("https://example.com/opsfoo"));
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("x-robots-tag")).toBeNull();
  });
});

describe("what anyone can read with no account", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.getSession.mockResolvedValue(null);
  });

  it.each([
    "/trust",
    "/trust/privacy",
    "/trust/terms",
    "/trust/health",
    "/trust/crisis",
    "/record/statement",
    "/record/crisis-counts",
    "/record/adapters",
    "/waitlist",
    "/waitlist/join",
    "/waitlist/leave",
    "/waitlist/lead",
    "/waitlist/lead/leave",
  ])("opens %s", async (path) => {
    const response = await proxy(new NextRequest(`https://example.com${path}`));
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(auth.getSession).not.toHaveBeenCalled();
  });
});

/** The policy a page is sent with, if any. */
async function policyOf(path: string) {
  const response = await proxy(new NextRequest(`https://example.com${path}`));
  return response.headers.get("content-security-policy");
}

// The site audit of 2026-11-28's first high (LND11): an edge put its analytics script into these
// pages. Whatever is added in front, no script but our own may run on them.
describe("the policy on the pages anyone reads", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.getSession.mockResolvedValue(null);
  });

  it.each(["/trust", "/trust/privacy", "/trust/terms", "/waitlist"])(
    "runs on %s only scripts carrying a nonce drawn for that one answer, and sends nothing elsewhere",
    async (path) => {
      const response = await proxy(
        new NextRequest(`https://example.com${path}`)
      );
      const policy = response.headers.get("content-security-policy") ?? "";
      const nonce = /'nonce-([^']+)'/u.exec(policy)?.[1] ?? "";
      expect(nonce.length).toBeGreaterThan(20);
      expect(policy).toContain(
        `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`
      );
      expect(policy).toContain("connect-src 'self'");
      expect(policy).toContain("frame-ancestors 'none'");
      expect(policy).not.toMatch(/https?:|unsafe-eval/u);
      // Next.js reads the nonce off the request it renders, and puts it on its own scripts.
      expect(
        response.headers.get("x-middleware-request-content-security-policy")
      ).toBe(policy);
      expect(response.headers.get("x-middleware-next")).toBe("1");
    }
  );

  it("draws a new nonce for every answer", async () => {
    expect(await policyOf("/trust")).not.toBe(await policyOf("/trust"));
  });

  it.each(["/trust-me", "/waitlisted", "/chat"])(
    "leaves %s, which is neither, as it was",
    async (path) => {
      expect(await policyOf(path)).toBeNull();
    }
  );
});

/** A page's policy and the nonce in it, and what the framework renders it with. */
function nonceOf(response: Response) {
  const policy = response.headers.get("content-security-policy") ?? "";
  return {
    policy,
    nonce: /'nonce-([^']+)'/u.exec(policy)?.[1] ?? "",
    // Next.js reads the nonce off the request it renders, and puts it on its own scripts.
    rendered: response.headers.get(
      "x-middleware-request-content-security-policy"
    ),
    // A page's own script reads it here (the memory page's, `app/memory/app-confirm.tsx`).
    forNonce: response.headers.get("x-middleware-request-x-nonce"),
  };
}

// Cold review E1: the pages that hold a person's saved sign-ins and memories, and the link that
// opens them, had no policy at all (RAP7).
describe("the policy on a person's own pages", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.getSession.mockResolvedValue({
      user: { id: "someone" },
      session: { id: "session-someone" },
    });
  });

  it.each([
    "/vault",
    "/vault/confirm?next=%2Fmemory",
    "/memory",
    "/grant/some-token",
    "/vault/expired",
    "/status/confirm/some-token",
  ])(
    "runs on %s only scripts carrying this answer's nonce, and sends nothing elsewhere",
    async (path) => {
      const response = await proxy(
        new NextRequest(`https://example.com${path}`)
      );
      const { policy, nonce, rendered, forNonce } = nonceOf(response);
      expect(nonce.length).toBeGreaterThan(20);
      expect(policy).toContain(
        `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`
      );
      expect(policy).toContain("default-src 'self'");
      expect(policy).toContain("connect-src 'self'");
      expect(policy).toContain("object-src 'none'");
      expect(policy).toContain("base-uri 'none'");
      expect(policy).toContain("frame-ancestors 'none'");
      // React's own inline styles still apply.
      expect(policy).toContain("style-src 'self' 'unsafe-inline'");
      expect(policy).not.toMatch(/https?:|unsafe-eval/u);
      expect(rendered).toBe(policy);
      expect(forNonce).toBe(nonce);
      // And the private headers it had before.
      expect(response.headers.get("cache-control")).toBe(
        "no-store, no-transform"
      );
      expect(response.headers.get("referrer-policy")).toBe("same-origin");
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("x-middleware-next")).toBe("1");
    }
  );

  it("draws a new nonce for every answer", async () => {
    expect(await policyOf("/vault")).not.toBe(await policyOf("/vault"));
  });

  it("leaves a call from a page under the private headers alone", async () => {
    const response = await proxy(
      new NextRequest("https://example.com/api/trpc/vault.list")
    );
    expect(response.headers.get("content-security-policy")).toBeNull();
    expect(response.headers.get("cache-control")).toBe(
      "no-store, no-transform"
    );
  });
});

// Cold review E2: the console's policy had no nonce, so the framework's own inline scripts were
// refused and no client component on /ops could hydrate (RAP8).
describe("the policy on the console's pages", () => {
  const token = "operator-token-for-a-test-0123456789";

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("OPS_ACCESS_TOKEN", token);
  });

  afterEach(() => {
    vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
  });

  it.each(["/ops/login", "/ops", "/ops/markets", "/ops/dashboard"])(
    "lets %s's own inline scripts run by this answer's nonce, and its dashboard script by its origin",
    async (path) => {
      const response = await proxy(
        path === "/ops/login"
          ? new NextRequest("https://example.com/ops/login")
          : withOperatorCookie(path)
      );
      const { policy, nonce, rendered } = nonceOf(response);
      expect(nonce.length).toBeGreaterThan(20);
      // No `strict-dynamic`: `/ops/dashboard/live.js`, a file of ours, runs by `'self'`.
      expect(policy).toContain(`script-src 'self' 'nonce-${nonce}';`);
      expect(policy).not.toContain("strict-dynamic");
      expect(policy).toContain("default-src 'self'");
      expect(policy).toContain("connect-src 'self'");
      expect(policy).toContain("frame-ancestors 'none'");
      expect(policy).not.toMatch(/https?:|unsafe-eval/u);
      expect(rendered).toBe(policy);
      expect(response.headers.get("cache-control")).toBe(
        "no-store, no-transform"
      );
      expect(response.headers.get("x-robots-tag")).toBe("noindex");
    }
  );

  // The cold check of RAP8: a nonce for styles as for scripts. The console's pages call `notFound()`
  // (a trace, an adapter, a market or a prompt by an id that is not there), and the framework's own
  // answer styles itself with a `style` attribute, which no nonce can allow, and a `<style>` with
  // no nonce. A nonce-only `style-src` would leave that page unstyled, so styles stay inline.
  it("keeps inline styles, which the framework's own not-found answer on a console page needs", async () => {
    const { default: NotFound } =
      await import("next/dist/client/components/builtin/not-found.js");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const markup = renderToStaticMarkup(createElement(NotFound));
    expect(markup).toMatch(/<div style="[^"]+"/u);
    expect(markup).toMatch(/<style>[^<]+<\/style>/u);
    expect(markup).not.toContain("nonce");
    const { policy } = nonceOf(await proxy(withOperatorCookie("/ops/markets")));
    expect(policy).toContain("style-src 'self' 'unsafe-inline'");
  });

  it("keeps the console's own policy on what renders no page", async () => {
    const policy =
      "default-src 'self'; connect-src 'self'; frame-ancestors 'none'";
    const answers = await Promise.all([
      proxy(withOperatorCookie("/ops/api/v1/overview")),
      proxy(new NextRequest("https://example.com/ops/api/v1/overview")),
      proxy(withOperatorCookie("/ops/session", { method: "POST" })),
      proxy(new NextRequest("https://example.com/ops/markets")),
    ]);
    for (const answer of answers) {
      expect(answer.headers.get("content-security-policy")).toBe(policy);
      expect(
        answer.headers.get("x-middleware-request-content-security-policy")
      ).toBeNull();
    }
  });
});
