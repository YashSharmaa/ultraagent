/**
 * An Outlook mailbox is read for signs of work on patients as Gmail's is (finding 75; decision
 * A2B8): a search or a thread read puts the senders to the same one question, and the
 * check is claimed, read and released against the Microsoft account, not Google's. The mail
 * itself, the account rows and the question are the boundaries faked.
 */
import type { ToolContext } from "eve/tools";
import { describe, expect, it, vi } from "vitest";
import type * as Gmail from "@agent/lib/google-workspace/gmail";
import type * as WorkInbox from "@agent/lib/google-workspace/work-inbox";
import { toolContextFor } from "@tests/helpers/tool-context";

interface Seen {
  readonly checked: string[];
  readonly claimed: string[];
  /** An Outlook the connection service holds, active, and the app rows its check claimed (OLK9). */
  held: boolean;
  readonly appClaimed: string[];
}
const seen = vi.hoisted((): Seen => ({
  checked: [],
  claimed: [],
  held: false,
  appClaimed: [],
}));

const mail = [
  {
    id: "m-1",
    threadId: "t-1",
    from: "front-desk@riverside-clinic.example",
    subject: "Patient intake forms for Monday",
  },
];

vi.mock("@agent/lib/google-workspace/gmail", async (importOriginal) => ({
  ...(await importOriginal<typeof Gmail>()),
  searchGmail: async () => mail,
  readGmailThread: async () => ({ id: "t-1", messages: mail }),
}));
vi.mock("@agent/lib/google-workspace/read", () => ({
  asConnectorRead: async () => "read",
}));
vi.mock("@agent/lib/google-workspace/work-inbox", async (importOriginal) => {
  const real = await importOriginal<typeof WorkInbox>();
  return {
    ...real,
    checkWorkInbox: async (
      _ctx: Pick<ToolContext, "session">,
      _mail: readonly unknown[],
      provider = "google"
    ) => {
      seen.checked.push(provider);
    },
  };
});
vi.mock("@db/services/connectors", () => ({
  claimWorkInboxCheck: async (_userId: string, provider: string) => {
    seen.claimed.push(provider);
    // Checked already: nothing more is read here.
    return false;
  },
  readConnectorAccount: async () => undefined,
  releaseWorkInboxCheck: async () => undefined,
}));
vi.mock("@db/services/app-connections", () => ({
  activeAppAccount: async (_userId: string, app: string) =>
    seen.held && app === "outlook"
      ? { app, ownerRef: `u_${"a".repeat(64)}`, accountId: "ca_1" }
      : undefined,
  claimAppWorkInboxCheck: async (_userId: string, app: string) => {
    seen.appClaimed.push(app);
    // Checked already: nothing more is read here.
    return false;
  },
  releaseAppWorkInboxCheck: async () => undefined,
}));
vi.mock("@agent/lib/messaging/attributes", async (importOriginal) => ({
  ...(await importOriginal<Record<string, never>>()),
  turnAttributes: () => ({ market: "us" }),
}));
vi.mock("@agent/lib/google-workspace/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, never>>()),
  connectionOwner: () => "user-1",
}));

const { outlookSearch, outlookReadThread } =
  await import("@agent/tools/outlook");

describe("an Outlook read (finding 75)", () => {
  it("puts its senders to the work-inbox question, for the Microsoft account", async () => {
    seen.checked.length = 0;
    const ctx = toolContextFor({});
    await outlookSearch.execute({ query: "intake", maxResults: 10 }, ctx);
    await outlookReadThread.execute({ threadId: "t-1" }, ctx);
    expect(seen.checked).toEqual(["microsoft", "microsoft"]);
  });

  it("claims the check against the account it read", async () => {
    seen.claimed.length = 0;
    const { checkWorkInbox } = await vi.importActual<typeof WorkInbox>(
      "@agent/lib/google-workspace/work-inbox"
    );
    await checkWorkInbox(toolContextFor({}), mail, "microsoft");
    expect(seen.claimed).toEqual(["microsoft"]);
  });

  it("claims an Outlook the connection service holds on its own row, once, and not as an account of ours (OLK9)", async () => {
    seen.claimed.length = 0;
    seen.appClaimed.length = 0;
    seen.held = true;
    const { checkWorkInbox } = await vi.importActual<typeof WorkInbox>(
      "@agent/lib/google-workspace/work-inbox"
    );
    await checkWorkInbox(toolContextFor({}), mail, "microsoft");
    expect(seen.appClaimed).toEqual(["outlook"]);
    expect(seen.claimed).toEqual([]);
    seen.held = false;
  });
});
