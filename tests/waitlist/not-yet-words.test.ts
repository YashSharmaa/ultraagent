/**
 * What someone who is not let in yet is told, wherever they land after giving their details (the
 * UI round, rulings R1 and R6): the sign-up page's lines for a place not open to them, its list by
 * email since OBW2 (the box and what it says once joined), what the page says once a chat has held
 * a place, the chat's own first reply, and the /waitlist page. Prepared and true: access is opening gradually, a place held in a chat
 * is on the list and gets its message in that chat when it is their turn, and a number typed into
 * a page is on the list but is never promised a message (nothing in the tree can text a number,
 * `pnpm ctl waitlist notify` sends only on the chat a place was held from). No "soon": no code
 * knows when. Where the service is held or refused, nothing promises a list or a rollout.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { accountCopy } from "@config/copy";
import { portalCopySchema } from "@core/portal/copy";
import { fillName } from "@core/turn/entry";

const named = (text: string) => fillName(controlPlane, text);
const portal = portalCopySchema.parse(controlPlane.copy.portal);
const { decline, onboarding, waitlistPage } = controlPlane.copy;

/** Words that promise the person will be contacted. */
const promisesAMessage =
  /\b(?:message|tell|text|notify|let) you\b|\bnotified\b|\bhear from\b|\bget a message\b|\bbe told\b/iu;
const opensGradually = /\bopening gradually\b/iu;
const soon = /\bsoon\b/iu;

describe("the sign-up page, for someone not let in yet (R1, R6)", () => {
  // A beta market with no invite, a beta market whose places are all taken, a place on the list.
  const notYet = {
    inviteOnly: portal.inviteOnly,
    full: portal.full,
    waitlist: portal.waitlist,
  };

  it("says access is opening gradually, and never soon", () => {
    for (const [key, line] of Object.entries(notYet)) {
      expect({ key, gradually: opensGradually.test(line) }).toEqual({
        key,
        gradually: true,
      });
      expect({ key, soon: soon.test(line) }).toEqual({ key, soon: false });
    }
  });

  // The state's line shows whether or not a hold can be offered on this device, so it promises
  // nothing: the promise is the hold's, under its own button.
  it("promises no message in a state's own line", () => {
    for (const [key, line] of Object.entries(notYet)) {
      expect({ key, promises: promisesAMessage.test(line) }).toEqual({
        key,
        promises: false,
      });
    }
  });

  // Since OBW2 the page ends on the list by the form's own email, behind its box, and offers no
  // hold by message: the founders write to that email when they give a place (`beta accept`
  // prints it, CBT20). So it says an email will come, once, and never a chat message or soon.
  it("ends on the list by email: the box agrees to one email, and the line says we'll write when the place is ready", () => {
    expect("holdPlace" in portal).toBe(false);
    expect(portal.waitlistConsent).toMatch(
      /may email me once when my place is ready\.$/u
    );
    expect(portal.waitlistConsent).toMatch(/I'm 18 or older/u);
    expect(portal.joinedList).toMatch(
      /^You're on the waitlist, \{\{person\}\}\./u
    );
    expect(portal.joinedList).toMatch(opensGradually);
    expect(portal.joinedList).toMatch(
      /we'll email you when your place is ready\.$/u
    );
    expect(portal.joinedList).not.toMatch(/\bchat\b|\bmessage\b/iu);
    expect(portal.emailHint).toMatch(
      /^Only so we can write to you when your place is ready\.$/u
    );
    for (const line of [
      portal.waitlistConsent,
      portal.joinedList,
      portal.emailHint,
    ]) {
      expect(soon.test(line)).toBe(false);
    }
  });

  // Said only once the chat has held the place (`outcome: "waitlisted"` is written only when
  // `holdAPlace` kept it); a hold that was not kept ends at `declined`.
  it("says they are on the list once the place is held, and where the message will come", () => {
    expect(portal.waitlisted).toMatch(/^You're on the list\./u);
    expect(portal.waitlisted).toMatch(opensGradually);
    expect(portal.waitlisted).toMatch(/in that chat when it's your turn/u);
    expect(soon.test(portal.waitlisted)).toBe(false);
  });

  it("promises a chat message only where a place is held in a chat, and an email only on the form's list", () => {
    // Every line of the page: its one list (the examples) is no promise, and is read as words.
    const promising = Object.entries(portal)
      .filter(([, line]) => promisesAMessage.test([line].flat().join(" ")))
      .map(([key]) => key)
      .toSorted();
    expect(promising).toEqual(["waitlisted"]);
    const emailing = Object.entries(portal)
      .filter(([, line]) =>
        /\b(?:email|write to) you\b/iu.test([line].flat().join(" "))
      )
      .map(([key]) => key)
      .toSorted();
    // `joinedListEmail` is the form's list line shown only where they added an email (SMS1).
    expect(emailing).toEqual(["emailHint", "joinedList", "joinedListEmail"]);
  });

  // The page shows the state on a computer too (its QR codes are for the phone), where "this
  // phone" points at nothing. The invite link works on the phone they will text from.
  it("says where to open an invite link on any device, never 'this phone'", () => {
    expect(portal.inviteOnly).not.toMatch(/\bthis phone\b/u);
    expect(portal.inviteOnly).toMatch(
      /Got an invite link\? Open it on your phone\.$/u
    );
  });

  it("leaves a held or refused place's line as it was: no list, no rollout", () => {
    expect(portal.held).toBe("{{name}} isn't available where you are.");
    expect(portal.denied).toBe("Sorry, this service isn't available here.");
  });
});

describe("the chat's own first reply, for someone not let in yet (R6)", () => {
  const notYet = { waitlist: decline.waitlist, beta: decline.beta };

  // The decline asks nothing in the thread and offers no reply (decision 24, the gate's own test):
  // nothing is held from it, so it promises no message.
  it("says access is opening gradually, asks nothing and promises no message", () => {
    for (const [key, line] of Object.entries(notYet)) {
      expect({
        key,
        gradually: opensGradually.test(line),
        soon: soon.test(line),
        asks: line.includes("?") || /\breply\b/iu.test(line),
        promises: promisesAMessage.test(line),
        anAI: line.startsWith("{{name}} is an AI agent."),
      }).toEqual({
        key,
        gradually: true,
        soon: false,
        asks: false,
        promises: false,
        anAI: true,
      });
    }
  });

  it("says beta is by invite, and never that this number is on a list", () => {
    expect(decline.beta).toMatch(/\bby invite\b/u);
    expect(decline.beta).not.toMatch(/on the list/u);
  });

  it("leaves a held, refused or switched-off place's line as it was", () => {
    expect(decline.hold).toBe(
      "{{name}} is an AI agent and isn't available where you are. I won't message you again."
    );
    expect(decline.deny).toBe("Sorry, this service isn't available here.");
    expect(decline.off).toBe(
      "{{name}} is an AI agent and isn't available where you are yet."
    );
  });

  // Said only when `holdAPlace` kept the place (`heldPlace` in agent/lib/messaging/inbound.ts).
  it("says, once a place is held, that they are on the list and will hear right here when it's their turn", () => {
    expect(onboarding.placeHeld).toMatch(/^Done, you're on the list\./u);
    expect(onboarding.placeHeld).toMatch(opensGradually);
    expect(onboarding.placeHeld).toMatch(/right here when it's your turn/u);
    expect(onboarding.placeHeld).toContain(
      "Say stop any time and I'll forget your number."
    );
    expect(soon.test(onboarding.placeHeld)).toBe(false);
  });
});

// `askForCode` in agent/channels/account.ts shows two screens for a number whose country is not
// open (the fix stage, UIV3): the list's, only where `numberMarketOf` says its market keeps one, and
// a plain "not available" for a held, refused or switched-off market and a number it cannot place.
// Which screen shows is held by tests/agent/account/routes.test.ts; the words are held here (R6).
describe("the web sign-in, for a number whose country is not open (R6)", () => {
  const noList = {
    heading: accountCopy.notOpenHeading,
    body: named(accountCopy.notOpenBody),
    link: accountCopy.otherNumber,
  };
  const list = {
    heading: accountCopy.notOpenListHeading,
    body: named(accountCopy.notOpenListBody),
    link: accountCopy.waitlist,
  };

  it("promises no list, no rollout and no place where the country keeps no list", () => {
    for (const [key, line] of Object.entries(noList)) {
      expect({
        key,
        yet: /\byet\b/iu.test(line),
        gradually: opensGradually.test(line),
        soon: soon.test(line),
        list: /\blist\b/iu.test(line),
        holds: /\bhold\b/iu.test(line),
        promises: promisesAMessage.test(line),
      }).toEqual({
        key,
        yet: false,
        gradually: false,
        soon: false,
        list: false,
        holds: false,
        promises: false,
      });
    }
  });

  it("says access is opening gradually and offers the list where one is kept, promising no message", () => {
    expect(list.body).toMatch(opensGradually);
    expect(list.body).toMatch(/You can join the list\.$/u);
    expect(list.link).toBe("Join the list");
    for (const line of Object.values(list)) {
      expect(promisesAMessage.test(line)).toBe(false);
      expect(soon.test(line)).toBe(false);
    }
  });
});

describe("the /waitlist page, where a typed number is never told (R6)", () => {
  const body = waitlistPage.body.map(named);
  const joined = named(waitlistPage.results.joined);

  it("never promises that a number left there will be told", () => {
    expect(body[1]).not.toMatch(/if you want to be told/u);
    expect(named(waitlistPage.heading)).toMatch(opensGradually);
    expect(soon.test([...body, joined, waitlistPage.heading].join(" "))).toBe(
      false
    );
  });

  it("says an email is how we write, and that nothing texts a number left there", () => {
    // An email left on the page is how we write when a place is given (CBT20); since OBW2 the
    // sign-up page has no hold by message to point to.
    expect(body[1]).toMatch(
      /Add an email and we'll write to you there when your place is ready\. Nothing texts a number left here\.$/u
    );
    expect(body[1]).not.toMatch(/Hold my place/u);
  });

  it("says on joining that they are on the list, and that an email added is how they hear", () => {
    expect(joined).toMatch(/^You're on the list\./u);
    expect(joined).toMatch(opensGradually);
    expect(joined).toMatch(
      /if you added an email we'll write to you there when your place is ready\./u
    );
    expect(joined).not.toMatch(/Hold my place/u);
    for (const line of [joined, ...body]) {
      expect(line).not.toMatch(
        /\bask .+ in a chat to hold\b|\bwhen you ask it to there\b/u
      );
    }
  });
});
