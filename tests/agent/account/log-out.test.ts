/**
 * Log out, from the menu on every signed-in page (WD2): it posts to the account's own sign-out,
 * which clears this browser's cookie the way it was set, ends every web session of the person, and
 * lands on the signed-out screen; from another origin it is refused and nothing ends. The session
 * store is faked at its owning modules.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { logOutAction } from "@core/brand/dock";
import type * as Origin from "@shared/environment/origin";
import type * as WebSignIn from "@db/services/web-sign-in";
import type * as AccountWeb from "@agent/lib/account/web";

interface State {
  ended: string[];
  cleared: number;
}

const state = vi.hoisted((): State => ({ ended: [], cleared: 0 }));
const appOrigin = "https://app.example.test";

vi.mock("@db", () => ({ db: {} }));

vi.mock("@shared/environment/origin", async (original) => ({
  ...(await original<typeof Origin>()),
  applicationOrigin: () => appOrigin,
  publicWebOrigin: () => undefined,
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
  },
}));

vi.mock("@db/services/web-sign-in", async (original) => ({
  ...(await original<typeof WebSignIn>()),
  endWebSessionsOf: (
    _db: Parameters<typeof WebSignIn.endWebSessionsOf>[0],
    userId: string
  ) => {
    state.ended.push(userId);
    return Promise.resolve();
  },
  dropSignInAttempt: () => Promise.resolve(),
}));

vi.mock("@db/services/auth", () => ({
  getAuth: () =>
    Promise.resolve({
      api: {
        signOut: () => {
          state.cleared += 1;
          return Promise.resolve({
            headers: new Headers({
              "set-cookie": "session_token=; Max-Age=0; Path=/; HttpOnly",
            }),
          });
        },
      },
    }),
}));

vi.mock("@agent/lib/account/web", async (original) => ({
  ...(await original<typeof AccountWeb>()),
  webSessionOf: () => Promise.resolve({ userId: "u1", token: "t1" }),
}));

interface Route {
  readonly method: string;
  readonly path: string;
  handler(
    request: Request,
    args: Readonly<Record<string, never>>
  ): Promise<Response>;
}

const { default: account } = await import("@agent/channels/account");
// SAFETY: a channel's definition carries its routes as the framework reads them.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const routes = (account as unknown as { readonly routes: readonly Route[] })
  .routes;

const logOut = (from: string) => {
  const route = routes.find(
    (each) => each.method === "POST" && each.path === logOutAction
  );
  if (!route) throw new Error("No sign-out route");
  return route.handler(
    new Request(`${appOrigin}${logOutAction}`, {
      method: "POST",
      headers: {
        origin: from,
        "sec-fetch-site": from === appOrigin ? "same-origin" : "cross-site",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "",
    }),
    {}
  );
};

beforeEach(() => {
  state.ended = [];
  state.cleared = 0;
});

describe("Log out (WD2)", () => {
  it("posts where the account's sign-out is served", () => {
    expect(
      routes.some(
        (route) => route.method === "POST" && route.path === logOutAction
      )
    ).toBe(true);
  });

  it("ends every web session of theirs, clears this browser's cookie, and says they're out", async () => {
    const response = await logOut(appOrigin);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/account/signin?out=1");
    expect(state.ended).toEqual(["u1"]);
    expect(state.cleared).toBe(1);
    expect(response.headers.getSetCookie().join("\n")).toContain(
      "session_token=; Max-Age=0"
    );
  });

  it("is refused from another origin, and nothing ends", async () => {
    const response = await logOut("https://evil.example");
    expect(response.status).toBe(403);
    expect(state.ended).toEqual([]);
    expect(state.cleared).toBe(0);
  });
});
