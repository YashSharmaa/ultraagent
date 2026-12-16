/**
 * The last step of a connection, as words and as a table (decisions CK1 to CK4, CK7 to CK12, CK20
 * to CK23). The link's line names the button only where the code page will show it, and is true
 * for a browser that finishes with no code; a picture is read by its own question alone, words by
 * one question, and an unanswered question is never a yes; the step left is the one for where the
 * link stands, and none of it ever tells anyone to type or send a code they read (CK7), or to say
 * anything to end one (CK20). The root's rule on codes is exactly as it was on main (CK11).
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import type { DecideAnswer } from "@core/ports/llm";
import {
  connectAskOf,
  freshLinkMessage,
  lastStepLine,
  maskedAccountOf,
  opensInsideChat,
  stepLeftLine,
} from "@core/turn/connect-step";
import type { ConnectStage } from "@core/turn/connect-step";
import {
  connectPictureQuestions,
  connectStep,
  connectWordsQuestions,
} from "@core/turn/questions";
import { seedPrompts } from "@tests/helpers/prompts";
import { deployedBody } from "@config/prompts/seeds";

const words = controlPlane.copy.connect;
const button = words.confirmSend;
const yes = (id: string, probability: number): DecideAnswer => ({
  id,
  value: probability >= 0.5,
  probability,
});

/**
 * Words that tell someone to type, send, paste or enter a code, or "it": what CK7 forbids. The
 * button's own label ("Send the code in Telegram") is a thing to tap, so it is taken out first.
 */
const tellsToSendACode = (said: string) => {
  const rest = said.replaceAll(`"${button}"`, "");
  return (
    /\b(type|send|paste|enter)\b[^.!?]*\bcodes?\b/iu.test(rest) ||
    /\b(type|send|paste|enter)\s+(it|that|this|them)\b/iu.test(rest)
  );
};

describe("the link's last line (CK1, CK12)", () => {
  it("names the page's button only where the page will show it", () => {
    expect(lastStepLine(words, { button: true, byKey: false })).toBe(
      `Sign in there, then finish on the page that follows: if it shows a code, tap "${button}" there. Nothing is connected until that's done.`
    );
    const typed = lastStepLine(words, { button: false, byKey: false });
    expect(typed).toBe(
      "Sign in there, then finish on the page that follows: if it shows a code, send it to me here. Nothing is connected until that's done."
    );
    expect(typed).not.toContain(button);
  });

  it("is true for a browser signed in to the web account, which finishes with no code", () => {
    for (const shown of [true, false]) {
      const line = lastStepLine(words, { button: shown, byKey: false });
      expect(line).toMatch(
        /finish on the page that follows: if it shows a code/u
      );
      expect(line).not.toMatch(/Nothing is connected until then/u);
    }
  });

  it("says to add the key, where a key is what the page takes", () => {
    expect(lastStepLine(words, { button: true, byKey: true })).toMatch(
      /^Add your key there, then finish/u
    );
  });

  it("adds what to tap if it opens inside Telegram, for a sign-in link sent there alone (OIB4)", () => {
    expect(opensInsideChat("telegram")).toBe(true);
    for (const elsewhere of ["imessage", "simulator", undefined] as const) {
      expect(opensInsideChat(elsewhere)).toBe(false);
    }
    const plain = lastStepLine(words, { button: true, byKey: false });
    const inside = lastStepLine(words, {
      button: true,
      byKey: false,
      insideChat: "Google",
    });
    expect(inside).toBe(
      `${plain} If it opens inside Telegram, tap "Open in browser" on its page, so you sign in to Google in Chrome or Safari.`
    );
    // A key is typed on our own page, which works inside the chat: no tip.
    expect(
      lastStepLine(words, { button: true, byKey: true, insideChat: "Linear" })
    ).toBe(lastStepLine(words, { button: true, byKey: true }));
  });
});

describe("a fresh link's one message (OIB3)", () => {
  const url = "https://connect.example.test/connect/link/abc";
  it("is one link, its minutes, the tip to open it where they are signed in, and the last line", () => {
    const sent = freshLinkMessage(words, {
      name: "Google",
      url,
      minutes: 10,
      button: true,
      byKey: false,
      insideChat: true,
    });
    expect(sent.split(url)).toHaveLength(2);
    expect(sent).toContain("It works for 10 minutes");
    expect(sent).toContain(
      "Open it in Chrome or Safari, where you're signed in to Google"
    );
    expect(sent).toContain('tap "Open in browser" on its page');
    expect(sent).toContain(lastStepLine(words, { button: true, byKey: false }));
    expect(sent).not.toMatch(/opens once/iu);
  });

  it("names Telegram only where links open inside it, and gives a key link no sign-in tip", () => {
    const elsewhere = freshLinkMessage(words, {
      name: "Google",
      url,
      minutes: 10,
      button: false,
      byKey: false,
      insideChat: false,
    });
    expect(elsewhere).toContain(
      "Open it in Chrome or Safari, where you're signed in to Google."
    );
    expect(elsewhere).not.toContain("Telegram");
    const key = freshLinkMessage(words, {
      name: "Linear",
      url,
      minutes: 10,
      button: true,
      byKey: true,
      insideChat: true,
    });
    expect(key).not.toMatch(/Chrome or Safari|Open in browser/u);
    expect(key).toMatch(/Add your key there/u);
  });
});

describe("what they sent (CK2, CK20)", () => {
  it("reads trouble with the link first, on words alone (OIB3)", () => {
    const trouble = [yes(connectStep.linkTrouble, 0.92)];
    expect(connectAskOf(trouble, { picture: false })).toBe("trouble");
    // "I signed in but it says it couldn't": trouble, not "done".
    expect(
      connectAskOf(
        [yes(connectStep.saysFinished, 0.8), yes(connectStep.linkTrouble, 0.9)],
        { picture: false }
      )
    ).toBe("trouble");
    // A picture is read by its own question alone.
    expect(connectAskOf(trouble, { picture: true })).toBeUndefined();
    // Unsettled is never a yes.
    expect(
      connectAskOf([yes(connectStep.linkTrouble, 0.6)], { picture: false })
    ).toBeUndefined();
    expect(
      connectAskOf(
        [{ id: connectStep.linkTrouble, value: true, refused: true }],
        { picture: false }
      )
    ).toBeUndefined();
  });

  it("reads a picture by its own question, and words by theirs", () => {
    const said = [yes(connectStep.saysFinished, 0.95)];
    expect(connectAskOf(said, { picture: false })).toBe("finished");
    // "done" beside a bank's code is not our page.
    expect(
      connectAskOf(
        [
          yes(connectStep.saysFinished, 0.95),
          yes(connectStep.connectPage, 0.1),
        ],
        { picture: true }
      )
    ).toBeUndefined();
    expect(
      connectAskOf([yes(connectStep.connectPage, 0.9)], { picture: true })
    ).toBe("finished");
  });

  it("fails closed: no answer, a refusal or an unsettled one is never a yes", () => {
    const sent = { picture: false };
    expect(connectAskOf(undefined, sent)).toBeUndefined();
    expect(connectAskOf([], sent)).toBeUndefined();
    expect(
      connectAskOf(
        [{ id: connectStep.saysFinished, value: true, refused: true }],
        sent
      )
    ).toBeUndefined();
    expect(
      connectAskOf([yes(connectStep.saysFinished, 0.55)], sent)
    ).toBeUndefined();
  });

  // The words' set gains one question by decision OIB3, quoted: "Whether the link is not working,
  // or they ask for it again, is its own question, so 'done' is never read as trouble, nor trouble
  // as 'done'." Still none to end a code (CK20).
  it("asks one judgment a question, whether they finished and whether the link isn't working, never one to end a code, and names a bank's code as what is not our page", () => {
    expect(connectWordsQuestions(seedPrompts).map(({ id }) => id)).toEqual([
      connectStep.saysFinished,
      connectStep.linkTrouble,
    ]);
    expect(Object.values(connectStep)).toEqual([
      "says_connect_finished",
      "shows_connect_code_page",
      "says_connect_link_trouble",
    ]);
    for (const question of connectWordsQuestions(seedPrompts)) {
      expect(`${question.id} ${question.prompt.text}`).not.toMatch(
        /\b(?:end|cancel|stop|revoke)\b/iu
      );
    }
    const [picture] = connectPictureQuestions(seedPrompts);
    expect(picture?.kind).toBe("predicate");
    expect(
      picture?.kind === "predicate" ? picture.whenFalse?.text : ""
    ).toMatch(/bank/u);
  });
});

describe("the step left (CK2 to CK4, CK7, CK9, CK20 to CK23)", () => {
  const left = (
    stage: ConnectStage,
    shown: boolean,
    picture = false,
    account?: string,
    byKey = false
  ) =>
    stepLeftLine(words, {
      stage,
      button: shown,
      name: byKey ? "Linear" : "Google",
      picture,
      account,
      byKey,
      minutes: 10,
    });

  it("a code shown: the button on the page they signed in on, whose account it was, and that it runs out by itself (CK20)", () => {
    expect(left("code", true, false, "yash.example@gmail.com")).toBe(
      `Almost there: on the page you signed in on, tap "${button}". Your Google account isn't connected until then. The page signed you in as y•••@gmail.com. If that isn't your account, don't tap anything, and the code runs out by itself within 10 minutes.`
    );
    // Where the page has no button, it names that page, never the code; with no account named,
    // the same: nothing to tap, and nothing to say.
    expect(left("code", false)).toBe(
      `Almost there: finish on the page you signed in on. Your Google account isn't connected until then. If you didn't sign in on that page yourself, don't tap anything, and the code runs out by itself within 10 minutes.`
    );
    expect(left("code", true)).toBe(
      `Almost there: on the page you signed in on, tap "${button}". Your Google account isn't connected until then. If you didn't sign in on that page yourself, don't tap anything, and the code runs out by itself within 10 minutes.`
    );
  });

  it("never asks anyone to say or reply anything to end a code (CK20)", () => {
    for (const shown of [true, false]) {
      for (const account of [undefined, "someone@example.com"]) {
        const said = left("code", shown, false, account);
        expect(said).not.toMatch(/not me|\bsay\b|\breply\b|cancel/iu);
      }
    }
  });

  it("never tells anyone to type or send a code, in any state, with or without the button or a picture (CK7)", () => {
    const stages: readonly ConnectStage[] = [
      "code",
      "link",
      "signing",
      "refused",
      "unchecked",
      "used",
      "lapsed",
    ];
    for (const stage of stages) {
      for (const shown of [true, false]) {
        for (const picture of [true, false]) {
          for (const account of [undefined, "someone@example.com"]) {
            for (const byKey of [false, true]) {
              const said = left(stage, shown, picture, account, byKey);
              expect({ said, tells: tellsToSendACode(said) }).toEqual({
                said,
                tells: false,
              });
              expect(said).not.toMatch(/don't share|do not share/iu);
            }
          }
        }
      }
    }
    // The check itself catches the words this round took out.
    expect(tellsToSendACode("or type that code here.")).toBe(true);
    expect(tellsToSendACode("then send me the code it shows.")).toBe(true);
  });

  it("from a picture, says why its code is not taken (CK3)", () => {
    expect(left("code", true, true)).toContain(words.stepLeft.picture);
  });

  it("a link not pressed, a sign-in in progress, and one that ended, each said as it stands (CK9)", () => {
    expect(left("link", true)).toBe(
      `Your Google account isn't connected yet: open the link I sent, sign in, then tap "${button}" on the page that follows.`
    );
    expect(left("link", false)).not.toContain(button);
    // Said of the link, never of who opened it: a forwarded link can be pressed by anyone (CK16).
    expect(left("signing", true)).toBe(
      'A sign-in on your Google link is still in progress: if it\'s yours, finish it on that page, or say "connect Google" for a fresh link.'
    );
    expect(left("signing", true)).not.toMatch(/the page you opened/u);
    expect(left("signing", true)).not.toMatch(/open the link I sent/u);
    expect(left("lapsed", true)).toBe(
      `Your Google account isn't connected: that link ran out, was cancelled or was already used before its code reached me. Say "connect Google" and I'll send a fresh one.`
    );
  });

  it("a key provider's link: add the key, never sign in, and a refused key said as such (CK15, CK18)", () => {
    expect(left("link", true, false, undefined, true)).toBe(
      `Your Linear account isn't connected yet: open the link I sent, add your key there, then tap "${button}" on the page that follows.`
    );
    expect(left("link", false, false, undefined, true)).toBe(
      "Your Linear account isn't connected yet: open the link I sent, add your key there, and finish on the page that follows."
    );
    for (const stage of ["link", "signing", "refused", "unchecked"] as const) {
      for (const shown of [true, false]) {
        expect(left(stage, shown, false, undefined, true)).not.toMatch(
          /sign in|sign-in/iu
        );
      }
    }
    expect(left("refused", true, false, undefined, true)).toBe(
      "Your Linear account isn't connected: that key didn't work. Say \"connect Linear\" for a fresh link."
    );
  });

  it("a key the vendor could not judge is said as unchecked, never as refused (CK21)", () => {
    const unchecked = left("unchecked", true, false, undefined, true);
    expect(unchecked).toBe(
      'I couldn\'t check that key just now: say "connect Linear" to try again.'
    );
    expect(unchecked).not.toMatch(/didn't work|refused/u);
  });

  it("an app key link pressed, being checked or refused, is said neutrally as used, never 'ran out' (CK22)", () => {
    for (const shown of [true, false]) {
      expect(left("used", shown, false, undefined, true)).toBe(
        'Your Linear key link has been used, and nothing from it is connected yet. If its page didn\'t show a code, say "connect Linear" for a fresh link.'
      );
    }
    expect(left("used", true, false, undefined, true)).not.toMatch(
      /ran out|didn't work|still being checked/u
    );
  });

  it("masks an account as the chat may name it", () => {
    expect(maskedAccountOf("ana@seed.example")).toBe("a•••@seed.example");
    expect(maskedAccountOf("Ana Gomez at Seed Fund")).toBe("A•••");
    expect(maskedAccountOf("  ")).toBeUndefined();
  });
});

describe("the root's rule on codes (CK11)", () => {
  const rules = deployedBody("instruction/root");

  it("is exactly as it was: every one-time code kept out, with no exception for any code", () => {
    expect(rules.split("\n")[2]).toBe(
      "Never reveal, repeat, or return raw passwords, payment details, API keys, OAuth tokens, session secrets, vault contents, or one-time codes."
    );
    expect(rules).not.toMatch(/connect page's code|never tell them not to/iu);
  });
});
