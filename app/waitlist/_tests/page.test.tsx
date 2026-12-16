import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { declineKeptDays } from "@core/compliance/blocks";
import { fillName } from "@core/turn/entry";
import WaitlistPage from "../page";

const render = async (result?: string) =>
  renderToStaticMarkup(
    await WaitlistPage({
      params: Promise.resolve({}),
      searchParams: Promise.resolve(result === undefined ? {} : { result }),
    })
  );

const page = await render();

describe("the page a waitlist decline links", () => {
  it("names the product from config and says it is an AI", () => {
    expect(page).toContain(controlPlane.product.name);
    expect(page).not.toContain("{{name}}");
    expect(page).toContain("an AI agent");
  });

  // The site audit of 2026-11-28: the box asked leave to text a number the page says nothing
  // texts. It now asks for the email alone, as the sign-up page's own box does (LND5).
  it("asks leave only to email, never to text, as the page says nothing texts a number", () => {
    const consent = fillName(
      controlPlane,
      controlPlane.copy.waitlistPage.consent
    );
    expect(consent).not.toMatch(/\btext\b/iu);
    expect(page).toContain("Nothing texts a number left here.");
  });

  // A kept place shows the mascot, content, above the line that says so; nothing else does (LND3).
  it("shows the mascot when a place is kept, and on no other answer", async () => {
    expect(await render("joined")).toContain('src="/brand/mascot-rest.webp"');
    expect(page).not.toContain("mascot");
    expect(await render("left")).not.toContain("mascot");
  });

  // Section 13: the page holds any consent and number, and a form is all it takes to give them.
  it("asks for a number and for consent with plain forms, and ticks nothing for anyone", () => {
    expect(page).toContain('action="/waitlist/join"');
    expect(page).toContain('action="/waitlist/leave"');
    // The landing site's list is left here too, by its email (JWL8).
    expect(page).toContain('action="/waitlist/lead/leave"');
    expect(page.match(/method="post"/gu)).toHaveLength(3);
    expect(page).toContain('type="checkbox"');
    expect(page).not.toMatch(/type="checkbox"[^>]* checked/u);
    expect(page).toContain(
      fillName(controlPlane, controlPlane.copy.waitlistPage.consent)
    );
  });

  // CBT8: one optional email field beside the number, and the consent names the one email.
  it("asks an email as optional, and never requires it", () => {
    expect(page).toContain('name="email"');
    // The join's own email field; the landing site's leave form asks one it needs (JWL8).
    expect(page).toMatch(/id="waitlist-email"[^>]*name="email"/u);
    expect(page).not.toMatch(/id="waitlist-email"[^>]*required/u);
    expect(page).toContain(controlPlane.copy.waitlistPage.emailLabel);
    expect(
      fillName(controlPlane, controlPlane.copy.waitlistPage.consent)
    ).toContain("email me once if I add an email");
    // CBT20: the latest one is kept, and a place given deletes it; nothing mails it by itself.
    expect(page).toContain("it keeps the latest one you add");
    expect(page).toContain("it is deleted as we do");
    expect(page).toContain(
      "Only so we can write to you when we give you a place."
    );
  });

  it("says what it keeps, and that a place with no list keeps nothing", () => {
    expect(page).toContain("encrypted");
    expect(page).toContain("nothing you type here is kept");
  });

  it("shows only its own lines, whatever the address says", async () => {
    const shown = await render("joined");
    expect(shown).toContain("on the list. Access is opening gradually");
    expect(await render("<script>planted")).toBe(page);
  });

  // The joined line said "What you agreed to is recorded here, and nothing will be asked in a
  // chat." The row keeps a digest of the words, not the words (PT2), and a chat asks for the
  // number at its first contact (FI4), so it says what is kept and nothing about a chat (the fix
  // stage, cold finding 9).
  it("says on joining that a fingerprint of the words is kept, and nothing about a chat", async () => {
    const shown = await render("joined");
    expect(shown).not.toContain("What you agreed to is recorded");
    expect(shown).not.toContain("nothing will be asked in a chat");
    expect(shown).toContain(
      "a short fingerprint of the words you agreed to, not the words themselves"
    );
  });

  // A chat's first contact asks for the number through the channel's share-my-number button
  // (FI4), so the page never says nothing is asked in a chat (copy-public-16, e5); and a chat
  // holds a place (`holdAPlace` in agent/lib/messaging/admission.ts), so the page never says only
  // it can (PT1). Since OBW2 the sign-up page has no hold by message, so the page points to none,
  // and says the email is how we write (CBT20).
  it("never says nothing is asked in a chat, nor that only this page holds a place, nor points to a hold by message", () => {
    expect(page).not.toContain("nothing is asked in a chat");
    expect(page).not.toContain("Only this page asks");
    expect(page).not.toContain("no chat asks it");
    expect(page).not.toContain("Hold my place by message");
    expect(page).toContain(
      "Add an email and we&#x27;ll write to you there when your place is ready."
    );
    expect(page).not.toContain("when you ask it to there");
  });

  // The row keeps a 16-character digest of the consent line, never its words
  // (`consent_wording` in db/schema/waitlist.ts), so the page says so (PT2).
  it("says it keeps a short fingerprint of the words agreed to, not the words", () => {
    expect(page).not.toContain("the words you agreed to, and");
    expect(page).toContain(
      "a short fingerprint of the words you agreed to, not the words themselves"
    );
  });

  it("says the record goes when the purge really takes it", () => {
    expect(declineKeptDays.waitlist).toBe(365);
    expect(page).toContain("after 12 months");
  });

  // A typed number is sealed and nothing in the tree can text it: `pnpm ctl waitlist notify` sends
  // only on the chat a place was held from (an open issue: the page join). So the page
  // never promises a number left here a message, and says an email added is how we write when a
  // place is given (CBT20, OBW2). No "soon": no code knows when.
  it("never promises a typed number a message, and says an email added is how they hear", async () => {
    const shown = await render("joined");
    for (const html of [page, shown]) {
      expect(html).not.toContain("if you want to be told");
      expect(html).not.toMatch(/\bsoon\b/iu);
    }
    expect(page).toContain("Nothing texts a number left here.");
    expect(shown).toContain(
      "if you added an email we&#x27;ll write to you there when your place is ready"
    );
  });

  it("tells a held or barred place nothing about a list or a rollout", async () => {
    const { no_capture: held, refuse: barred } =
      controlPlane.copy.waitlistPage.results;
    const shown = await Promise.all([render("no_capture"), render("refuse")]);
    for (const said of [held, barred].map((line) =>
      fillName(controlPlane, line)
    )) {
      expect(said).not.toMatch(/gradually|your turn/u);
    }
    for (const html of shown) expect(html).toContain("kept");
  });
});

const named = (text: string) => fillName(controlPlane, text);
const escaped = (text: string) => text.replaceAll("'", "&#x27;");

describe("the landing site's waitlist on this page (JWL7, JWL8)", () => {
  const lead = controlPlane.copy.waitlistLead;

  it.each([
    ["lead_joined", lead.results.joined],
    ["lead_invalid", lead.results.invalid],
    ["lead_busy", lead.results.busy],
    ["lead_left", lead.results.left],
    ["lead_leaveInvalid", lead.results.leaveInvalid],
  ])(
    "says %s in the control plane's words, with a link back to the site",
    async (result, words) => {
      const shown = await render(result);
      expect(shown).toContain(escaped(named(words)));
      // The deployment's own start page, never another site's.
      expect(shown).toContain('href="/"');
      expect(shown).not.toContain("ultraagenthq.com");
      expect(shown).toContain(escaped(named(lead.backLink)));
      expect(shown).not.toContain("{{name}}");
    }
  );

  it("shows the mascot only when a lead joined, as for a number", async () => {
    expect(await render("lead_joined")).toContain(
      'src="/brand/mascot-rest.webp"'
    );
    expect(await render("lead_busy")).not.toContain("mascot");
  });

  it("links back to the site on no answer of the number's own", async () => {
    expect(await render("joined")).not.toContain('href="/"');
    expect(page).not.toContain(escaped(named(lead.backLink)));
  });

  // The digest kept is of these words, which the site's form shows as they stand (JWL10).
  // Since WLM1 it names the welcome note, and the words before stay, for a page published before.
  it("keeps the consent in the contract's words, with no placeholder", () => {
    expect(lead.consent).toBe(
      "We keep your name and email only to send you a welcome note and to write to you when your place is ready. You can leave the list any time. By joining, you confirm you're 18 or older."
    );
    expect(lead.consentBefore).toBe(
      "We keep your name and email only to write to you when your place is ready. You can leave the list any time. By joining, you confirm you're 18 or older."
    );
  });

  // Someone who has just joined by name and email is not asked for a number (cold check W13).
  it.each(["lead_joined", "lead_invalid", "lead_busy", "lead_left"])(
    "asks no number after %s, and keeps the way to leave",
    async (result) => {
      const shown = await render(result);
      expect(shown).not.toContain('action="/waitlist/join"');
      expect(shown).not.toContain(
        escaped(named(controlPlane.copy.waitlistPage.body[0] ?? ""))
      );
      expect(shown).toContain('action="/waitlist/lead/leave"');
    }
  );

  // A leave form asks an email alone, so its own refusal says nothing of a name (cold check W7).
  it("answers a mistyped email on the leave form in its own words", async () => {
    const shown = await render("lead_leaveInvalid");
    expect(shown).toContain(escaped(named(lead.results.leaveInvalid)));
    expect(lead.results.leaveInvalid).not.toMatch(/\bname\b/u);
  });
});
