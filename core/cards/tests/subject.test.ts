/**
 * What a search for a picture may carry (decisions PIC2, PIC11, PIC12): only words the person typed,
 * or our replies said, over the chat's last few exchanges, in their spelling or ours, never the
 * model's, split in every script as the gate splits them. Made-up words only where
 * a word stands for something a page could have planted.
 */
import { describe, expect, it } from "vitest";
import { writtenInOwnWords } from "../../safety/untrusted";
import { groundedSubject } from "../subject";

describe("groundedSubject (PIC2)", () => {
  it("keeps their words, in their spelling, where the model's is one letter off", () => {
    expect(
      groundedSubject("Virat Kohli", ["get me an image of virath kohli latest"])
    ).toBe("virath kohli");
  });

  it("drops what neither they nor our last reply said: a model's own additions never go", () => {
    expect(
      groundedSubject("Virat Kohli latest news photo December 2026", [
        "get me an image of virath kohli latest",
      ])
    ).toBe("virath kohli latest");
    expect(
      groundedSubject("Sony WH-1000XM5 headphones", [
        "what does the Sony WH-1000XM5 look like? send a pic",
      ])
    ).toBe("Sony WH-1000XM5");
  });

  it("takes what our last reply named, for a picture asked by pointing back", () => {
    expect(
      groundedSubject("Hyderabadi biryani", [
        "show me how this looks",
        "Hyderabadi biryani is a layered rice dish with spiced meat, cooked dum style.",
      ])
    ).toBe("Hyderabadi biryani");
    expect(
      groundedSubject("Keychron K2 Pro", [
        "can I see the second one?",
        "1. Aula F75\n2. Keychron K2 Pro\n3. Royal Kludge RK84",
      ])
    ).toBe("Keychron K2 Pro");
  });

  it("holds a number, or any word with a digit, to exactly what was written", () => {
    expect(
      groundedSubject("walnut 4821", ["show me a photo of a walnut"])
    ).toBe("walnut");
    expect(groundedSubject("WH-1000XM6", ["the WH-1000XM5 please"])).toBe(
      undefined
    );
  });

  it("matches a short word only exactly, and a long one only from its first letter", () => {
    expect(groundedSubject("cat", ["show me a bat"])).toBe(undefined);
    expect(groundedSubject("Mahal", ["Taj Mahal ki ek photo bhejo"])).toBe(
      "Mahal"
    );
    expect(groundedSubject("Kahal", ["Taj Mahal ki ek photo bhejo"])).toBe(
      undefined
    );
  });

  it("names nothing where no word of three letters or more is theirs or ours", () => {
    expect(groundedSubject("exfil.attacker.example", ["pic?"])).toBe(undefined);
    expect(groundedSubject("a", ["a"])).toBe(undefined);
  });

  it("keeps a script other than Latin, marks and all", () => {
    expect(groundedSubject("ताज महल", ["ताज महल की फोटो भेजो"])).toBe("ताज महल");
  });

  // PIC11: split as the gate splits, so what this keeps the gate counts as theirs.
  it.each([
    ["Devanagari", "कुतुब मीनार", "कुतुब मीनार की फोटो भेजो", "कुतुब मीनार"],
    ["Tamil", "மீனாட்சி கோவில்", "மீனாட்சி கோவில் படம் அனுப்பு", "மீனாட்சி கோவில்"],
    ["Arabic", "برج خليفة دبي", "أرسل لي صورة برج خليفة", "برج خليفة"],
    ["Thai", "หอไอเฟล", "ขอรูปหอไอเฟลหน่อย", "หอไอ เฟล"],
  ])(
    "%s: keeps their words, which the gate then holds to be theirs",
    (_, written, own, kept) => {
      const subject = groundedSubject(written, [own]);
      expect(subject).toBe(kept);
      expect(writtenInOwnWords(subject ?? "", own)).toBe(true);
    }
  );
});
