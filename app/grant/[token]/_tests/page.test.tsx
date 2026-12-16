/**
 * Where a one-time link lands, and the code page after it, say what the link opens: a wallet link
 * (`/api/link?attempt=`, `agent/lib/link-auth.ts`) connects a wallet and does not open the vault
 * (cold audit 253, and its sibling on the code page).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";

const state = vi.hoisted(() => ({ target: "/vault" }));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/web-grants", () => ({
  webGrantOwner: () =>
    Promise.resolve({ userId: "made-up-user", target: state.target }),
}));
vi.mock("@db/services/messaging", () => ({
  chatOfUser: () =>
    Promise.resolve({ channel: "telegram", phoneE164: "+61400000123" }),
}));
vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const { default: GrantPage } = await import("../page");
const { CodeView } = await import("@app/vault/confirm/code-view");
const words = controlPlane.copy.webLink;

const grant = async () =>
  renderToStaticMarkup(
    await GrantPage({
      params: Promise.resolve({ token: "t".repeat(43) }),
      searchParams: Promise.resolve({}),
    })
  );

beforeEach(() => {
  state.target = "/vault";
});

describe("a wallet link's landing and code pages", () => {
  it("say the link connects a wallet, never that it opens the vault", async () => {
    state.target = "/api/link?attempt=made-up";
    const landing = await grant();
    expect(landing).toContain("This link connects your wallet for");
    expect(landing).not.toContain("opens the vault");
    const code = renderToStaticMarkup(
      await CodeView({
        userId: "made-up-user",
        next: "/api/link?attempt=made-up",
      })
    );
    expect(code).toContain("To connect your wallet here");
    expect(code).not.toContain("open the vault");
  });

  it("still say the vault for a vault link", async () => {
    const landing = await grant();
    expect(landing).toContain("This link opens the vault for");
    expect(words.body).toContain("opens the vault");
  });
});
