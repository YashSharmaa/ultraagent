/**
 * A key pasted in chat (8G, IV3; section 9's red line: a key is typed only on our page). Here and
 * not beside the guard in `core/`, because the reply it gives is the control plane's copy.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { guardKeyText, holdsKey } from "@core/safety/key-guard";

const key = "aff_Zq83kLm2Pq9XvT4bN7wRs1Yd6HcE0uJg5FiKoA";

describe("a key pasted in chat", () => {
  it("is found standing alone, in quotes, or beside a word that names it", () => {
    for (const text of [
      key,
      `"${key}"`,
      `here's my affinity key ${key}`,
      `API_KEY=${key}`,
      `token: ${key}`,
    ]) {
      expect({ text, holds: holdsKey(text) }).toEqual({ text, holds: true });
    }
  });

  it("is not found in a link, a sentence with no key word, a booking code or plain words", () => {
    for (const text of [
      `https://docsend.com/view/${key}`,
      `see the deck at www.example.com/decks/${key}`,
      "my tracking number is 1Z999AA10123456784, can you check it",
      "booking reference ABC123, flight on Friday",
      `I loved the essay ${key.toLowerCase()} you sent, thanks`,
      "supercalifragilisticexpialidocious-and-more-words",
      "a".repeat(40),
    ]) {
      expect({ text, holds: holdsKey(text) }).toEqual({ text, holds: false });
    }
  });

  it("is deleted before it is stored, and the person is told where a key goes", () => {
    const verdict = guardKeyText(`my affinity key is ${key}`, controlPlane);
    expect(verdict).toMatchObject({
      outcome: "refuse",
      storedBody: "[Message deleted: it held an API key.]",
      findings: [],
    });
    expect(verdict.outcome === "refuse" ? verdict.reply : "").toContain(
      'say "connect Affinity"'
    );
    expect(JSON.stringify(verdict)).not.toContain(key);
    expect(guardKeyText("what's on my calendar?", controlPlane)).toEqual({
      outcome: "pass",
      text: "what's on my calendar?",
    });
  });
});
