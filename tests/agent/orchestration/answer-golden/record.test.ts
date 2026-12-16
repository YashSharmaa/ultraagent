/**
 * The answer golden's record, on its own (plan A, M0; decisions AGL6 to AGL12): what it names as
 * minted and what it leaves as the bytes a person reads. A replay that passed with a changed order
 * number, slug or file name, or failed because a random value took another shape, would judge every
 * later round wrongly. Test code only.
 */
import { describe, expect, it } from "vitest";
import type { JsonValue } from "@core/control-plane/types";
import { goldenText, recordOf, wireBody } from "./record";

function textOf(
  value: JsonValue,
  named: Readonly<Record<string, string>> = {}
) {
  return goldenText(recordOf(value, named));
}

/** A link token as the files route mints one: 43 characters, built here so none is written out. */
function linkToken(unit: string) {
  return unit.repeat(43).slice(0, 43);
}

/** The sixteen hex digits, built up to a 64-character key so none is written out. */
const hexDigits = "0123456789abcdef";

describe("the answer golden's record (plan A, M0)", () => {
  it("keeps every character a person reads: a long code, a product slug, a file name, a hex word", () => {
    const pairs = [
      [
        "Your order ABX-2026-11-7741-QZ09 is placed.",
        "Your order ABX-2026-11-7741-QZ08 is placed.",
      ],
      [
        "https://shop.example/p/sony-wh-1000xm5-wireless-black",
        "https://shop.example/p/sony-wh-1000xm4-wireless-black",
      ],
      [
        "harbour-day-passes-2026-12-01.csv",
        "harbour-day-passes-2026-11-30.csv",
      ],
      [
        "Ref 0123456789abcdef0123456789abcdef today",
        "Ref 0123456789abcdef0123456789abcdee today",
      ],
    ] as const;
    for (const [one, other] of pairs) {
      expect(textOf({ text: one })).not.toBe(textOf({ text: other }));
      expect(textOf({ text: one })).toContain(one);
    }
  });

  it("names a made file's link token and an idempotency key by form and length alone", () => {
    const plain = linkToken("Ab12");
    const dashed = linkToken("Ab1-");
    const record = textOf({
      first: `https://example.com/files/${plain}`,
      second: `See https://example.com/files/${dashed} for the rest.`,
      idempotency_key: hexDigits.repeat(4),
    });
    expect(record).not.toContain(plain);
    expect(record).not.toContain(dashed);
    expect(record).toContain("https://example.com/files/<tok b64url43-1>");
    expect(record).toContain(
      "See https://example.com/files/<tok b64url43-2> for the rest."
    );
    // Numbered across every minted token, in the order each first appears.
    expect(record).toContain('"idempotency_key": "<tok hex64-3>"');
    // The form never hangs on which characters a random token happened to draw (AGC-2).
    expect(textOf({ url: `/files/${plain}` })).toBe(
      textOf({ url: `/files/${dashed}` })
    );
  });

  it("anchors a reply to the message it answers, so a reply to the wrong one shows", () => {
    const named = { asked: "4242" };
    expect(textOf({ reply_parameters: { message_id: 4242 } }, named)).toContain(
      '"message_id": "<asked>"'
    );
    // A form writes it as JSON text: named the same inside it.
    expect(
      textOf(
        {
          reply_parameters:
            '{"message_id":4242,"allow_sending_without_reply":true}',
        },
        named
      )
    ).toContain(String.raw`"{\"message_id\":\"<asked>\",`);
    expect(textOf({ reply_parameters: { message_id: 4242 } }, named)).not.toBe(
      textOf({ reply_parameters: { message_id: 4243 } }, named)
    );
  });

  it("names the chat only where an id sits, and keeps chat_id's own JSON type", () => {
    const named = { chat: "1234567" };
    expect(textOf({ text: "Your code is 1234567." }, named)).toContain(
      "Your code is 1234567."
    );
    expect(textOf({ chat_id: 1_234_567 }, named)).not.toBe(
      textOf({ chat_id: "1234567" }, named)
    );
    expect(textOf({ chat_id: "1234567" }, named)).toContain('"<chat>"');
    expect(
      textOf(
        { path: "/api/partner/v3/chats/chat-1234567/messages" },
        {
          chat: "chat-1234567",
        }
      )
    ).toContain("/chats/<chat>/messages");
  });

  it("hashes a Blob body's bytes, and refuses a body it cannot read", async () => {
    const one = await wireBody({ body: new Blob([new Uint8Array([1, 2, 3])]) });
    const other = await wireBody({
      body: new Blob([new Uint8Array([9, 9, 9, 9, 9])]),
    });
    expect(one).not.toEqual(other);
    expect(one).toEqual(await wireBody({ body: new Uint8Array([1, 2, 3]) }));
    await expect(
      wireBody({ body: new ReadableStream<Uint8Array>() })
    ).rejects.toThrow(/cannot read/u);
  });
});
