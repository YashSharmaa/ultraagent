import { describe, expect, it } from "vitest";
import { connectorTextShown, loginCodesIn } from "../connector-text";
import { readsAsWorkInbox } from "../work-inbox";
import { replyLink } from "../../turn/reply-link";
import { workInbox } from "../../turn/questions";

describe("what a model reads from someone's mail", () => {
  it("takes a sign-in code out and says one is there", () => {
    const text = "Your verification code is 482 913. It expires in 10 minutes.";
    expect(loginCodesIn(text)).toEqual(["482 913"]);
    const shown = connectorTextShown(text);
    expect(shown).not.toContain("482 913");
    expect(shown).toContain("sign-in code");
  });

  it("leaves numbers alone in mail that is not about a code", () => {
    const text = "Lunch on Friday at 1230? Table for 4, booking ref 99812.";
    expect(loginCodesIn(text)).toEqual([]);
    expect(connectorTextShown(text)).toBe(text);
  });

  it("takes keys and card numbers out", () => {
    const shown = connectorTextShown(
      "key sk-proj-abcdefghijklmnop and card 4242 4242 4242 4242"
    );
    expect(shown).not.toContain("sk-proj-abcdefghijklmnop");
    expect(shown).not.toContain("4242 4242 4242 4242");
  });
});

function answer(organization: number, patients: number) {
  return [
    {
      id: workInbox.organization,
      value: organization > 0.5,
      probability: organization,
    },
    { id: workInbox.patients, value: patients > 0.5, probability: patients },
  ];
}

describe("a connected mailbox read as a work inbox", () => {
  it("takes both, clearly", () => {
    expect(readsAsWorkInbox(answer(0.9, 0.85))).toBe("work_inbox");
    expect(readsAsWorkInbox(answer(0.9, 0.2))).toBe("personal");
    expect(readsAsWorkInbox(answer(0.2, 0.9))).toBe("personal");
    expect(readsAsWorkInbox(answer(0.6, 0.6))).toBe("personal");
  });

  it("reads a missing or refused answer as unread, never as a no", () => {
    expect(readsAsWorkInbox([])).toBe("unread");
    expect(
      readsAsWorkInbox([
        { id: workInbox.organization, value: false, refused: true },
        { id: workInbox.patients, value: true, probability: 0.9 },
      ])
    ).toBe("unread");
  });
});

describe("a reply they send themselves", () => {
  it("opens their own app with the words in", () => {
    expect(
      replyLink({ kind: "text", to: "+1 (202) 555-0101", text: "on my way" })
    ).toBe("sms:+12025550101?&body=on%20my%20way");
    expect(
      replyLink({
        kind: "email",
        to: "ana@example.com",
        subject: "Friday",
        text: "yes",
      })
    ).toBe("mailto:ana@example.com?subject=Friday&body=yes");
  });

  it("makes no link for something that is not a number or an address", () => {
    expect(
      replyLink({ kind: "text", to: "call me", text: "x" })
    ).toBeUndefined();
    expect(
      replyLink({ kind: "email", to: "a@b.example?bcc=c@d.example", text: "x" })
    ).toBeUndefined();
  });
});
