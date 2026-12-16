/**
 * Finding 255 (cold audit, 2026-11-18): an operator opening a trace wrote `operator.trace_read`
 * with no subject, so the person whose trace it was could not see it in their own record. The row
 * now names the trace owner's subject, read before the trace itself.
 */
import { describe, expect, it, vi } from "vitest";
import type { db } from "@db";

interface Appended {
  readonly type: string;
  readonly subject?: string | undefined;
}
interface State {
  appended: Appended[];
}
const state = vi.hoisted((): State => ({ appended: [] }));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "session" }) }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));
vi.mock("@shared/identity/operator-access", () => ({
  operatorCookie: { name: "ops" },
  operatorToken: () => "token",
  readOperatorSession: () => ({ id: "sitting-1" }),
}));
vi.mock("@app/_lib/ledger-keyring", () => ({ ledgerKeyring: () => undefined }));
vi.mock("../_lib/banner", () => ({
  primeFiringBanner: async () => undefined,
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/audit/ledger", () => ({
  appendAuditEvent: async (_database: typeof db, event: Appended) => {
    state.appended.push(event);
  },
}));

const { openOperatorView } = await import("../_lib/view");

describe("an operator opening a trace", () => {
  it("names the trace owner on the row it writes", async () => {
    const subject = "b".repeat(32);
    await openOperatorView("trace", "a".repeat(32), { subject });
    expect(state.appended).toEqual([
      expect.objectContaining({ type: "operator.trace_read", subject }),
    ]);
  });
});
