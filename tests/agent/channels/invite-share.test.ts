/**
 * An invite on Telegram goes with one button that opens Telegram's own share sheet holding its
 * link (ON-2, decision KB2): the `?start=` link, or the sign-up page's. Made-up codes.
 */
import { describe, expect, it, vi } from "vitest";
import { buttonIsValid } from "@core/ports/channel";
import { telegramShareLink } from "@adapters/channel/telegram/share";

vi.mock("@db", () => ({ db: {} }));
vi.mock("@compose/production", () => ({
  productionComposition: {},
  ledgerKeyring: () => undefined,
}));

const { inviteShareButtons } = await import("@agent/lib/messaging/invites");

describe("an invite's share button (ON-2)", () => {
  it("carries the ?start= link inside Telegram's share sheet, as one valid button", () => {
    const link = "https://t.me/made_up_bot?start=inv-abcdefgh2345";
    const rows = inviteShareButtons(
      telegramShareLink,
      link,
      "Send this invite",
      "Here's your invite to try Agent."
    );
    expect(rows).toHaveLength(1);
    const [button] = rows?.[0] ?? [];
    expect(button?.kind).toBe("url");
    expect(button?.label).toBe("Send this invite");
    const url = new URL(button?.value ?? "");
    expect(url.origin).toBe("https://t.me");
    expect(url.pathname).toBe("/share/url");
    expect(url.searchParams.get("url")).toBe(link);
    expect(url.searchParams.get("text")).toBe(
      "Here's your invite to try Agent."
    );
    expect(button && buttonIsValid(button)).toBe(true);
  });

  it("gives no button for a link a button could not carry", () => {
    expect(
      inviteShareButtons(
        telegramShareLink,
        "tg://resolve?domain=x",
        "Send",
        "Hi"
      )
    ).toBe(undefined);
    expect(
      inviteShareButtons(
        telegramShareLink,
        `https://x.example/${"a".repeat(3000)}`,
        "Send",
        "Hi"
      )
    ).toBe(undefined);
  });

  it("gives no button on a channel with no share sheet of its own (KX2)", () => {
    expect(
      inviteShareButtons(undefined, "https://x.example/join", "Send", "Hi")
    ).toBe(undefined);
  });
});
