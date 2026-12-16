/**
 * The web account's screens (the face round, FCO9 to FCO12): the headers every one is sent with,
 * nothing from another origin and no script, one action a screen, what a person types escaped,
 * fields a phone and a screen reader understand, and nothing personal on a screen before sign-in.
 */
import { describe, expect, it } from "vitest";
import { accountCopy, agentAppsCopy, placesCopy } from "@config/copy";
import {
  accountScreen,
  codeScreen,
  deleteCodeScreen,
  deleteScreen,
  detailScreen,
  disconnectAllScreen,
  disconnectScreen,
  endScreen,
  signInScreen,
  welcomeScreen,
} from "@agent/lib/account/pages";

const html = (response: Response) => response.text();

/** A line as the page writes it: escaped, apostrophes included. */
const shown = (text: string) => text.replaceAll("'", "&#39;");

/** The near-black pills a screen shows: its one action, and nothing more. */
const pills = (page: string) =>
  [...page.matchAll(/<button type="submit">|<a class="button"/gu)].length;

/** Every screen once, freshly made: a body can be read only once. */
const screens = () => [
  signInScreen({}),
  codeScreen({ minutes: 10 }),
  welcomeScreen(),
  endScreen({
    title: "t",
    heading: "h",
    body: "b",
    link: { href: "/account/signin", label: "l" },
  }),
  disconnectScreen({ provider: "google", account: "primary", name: "Google" }),
  accountScreen({
    chat: "the Telegram chat with the number ending 4567",
    reach: [{ channel: "telegram", name: "Telegram" }],
    mail: "dhruv.ua@mail.example.test",
    details: { name: "Dhruv", phone: "+61 4•• ••• 678", email: undefined },
    rows: [],
    offered: [
      {
        provider: "google",
        name: "Google",
        allows: "read your email when you ask",
        byKey: false,
      },
      {
        provider: "linear",
        name: "Linear",
        allows: "look up your issues when you ask",
        byKey: true,
      },
    ],
    closed: undefined,
    note: undefined,
  }),
  detailScreen({ kind: "name", value: "Dhruv" }),
  detailScreen({ kind: "email", value: undefined }),
  disconnectAllScreen({ names: "Google and Slack" }),
  deleteScreen(),
  deleteCodeScreen({ minutes: 10 }),
];

/** The dock's places, in order, from a screen: where each goes, its name, and its mark (WD1). */
const dockOf = (page: string) =>
  [
    ...(
      /<nav class="dock"[^>]*>(?<links>.*?)<\/nav>/u.exec(page)?.groups
        ?.links ?? ""
    ).matchAll(
      /<a href="(?<href>[^"]+)" title="[^"]+"(?: aria-current="(?<current>[a-z]+)")?>.*?<span class="sr">(?<label>[^<]+)<\/span><\/a>/gu
    ),
  ].map(({ groups }) => ({
    href: groups?.href,
    label: groups?.label,
    current: groups?.current,
  }));

describe("every account screen", () => {
  it("keeps the security headers: no store, no frame, no script, forms to our own origin", () => {
    for (const response of screens()) {
      const policy = response.headers.get("content-security-policy") ?? "";
      expect(policy).toContain("default-src 'none'");
      expect(policy).toContain("form-action 'self'");
      expect(policy).toContain("frame-ancestors 'none'");
      expect(policy).not.toContain("script-src");
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("cache-control")).toBe(
        "no-store, no-transform"
      );
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      // `no-referrer` makes a browser send `Origin: null` on a form, which the check refuses.
      expect(response.headers.get("referrer-policy")).toBe("same-origin");
    }
  });

  it("loads nothing from another origin and runs no script", async () => {
    for (const response of screens()) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each screen's body.
      const page = await html(response);
      expect(page).not.toMatch(/<script/iu);
      expect(page).not.toMatch(/(?:src|href|action)="(?:https?:)?\/\//iu);
    }
  });

  it("has one action a screen", async () => {
    for (const response of screens()) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each screen's body.
      expect(pills(await html(response))).toBeLessThanOrEqual(1);
    }
  });
});

describe("signing in", () => {
  it("asks for the number alone, as a phone fills it", async () => {
    const page = await html(signInScreen({}));
    expect(page).toContain('autocomplete="tel"');
    expect(page).toContain('type="tel"');
    expect(page.match(/<input /gu)).toHaveLength(1);
    expect(page).toContain(accountCopy.sendCode);
  });

  it("gives what was typed back escaped, with the error said to a screen reader", async () => {
    const page = await html(
      signInScreen({
        typed: '"><img src=x onerror=alert(1)>',
        error: accountCopy.invalidNumber,
        status: 400,
      })
    );
    expect(page).not.toContain("<img src=x");
    expect(page).toContain("&quot;&gt;&lt;img");
    expect(page).toContain('role="alert"');
    expect(page).toContain('aria-invalid="true"');
  });

  it("takes the code in one field a phone can fill from the message", async () => {
    const page = await html(codeScreen({ minutes: 10 }));
    expect(page).toContain('autocomplete="one-time-code"');
    expect(page).toContain('inputmode="numeric"');
    expect(page).toContain('href="/account/signin"');
  });

  it("says nothing about whose number it was before sign-in", async () => {
    const page = await html(codeScreen({ minutes: 10 }));
    expect(page).not.toMatch(/ending \d{4}|Telegram|iMessage|\+\d/u);
  });
});

/** The screens of someone signed in, freshly made. */
const signedIn = () => [
  welcomeScreen(),
  disconnectScreen({
    provider: "google",
    account: "primary",
    name: "Google",
  }),
  accountScreen({
    chat: "c",
    rows: [],
    offered: [],
    closed: undefined,
    note: undefined,
  }),
  detailScreen({ kind: "name", value: undefined }),
  disconnectAllScreen({ names: "Google" }),
  deleteScreen(),
  deleteCodeScreen({ minutes: 10 }),
];

describe("the dock and the menu (WD1, WD2)", () => {
  const places = placesCopy.dock.places;

  it("names the Vault, People, Invites and Settings in that order on every signed-in screen, each on our own origin", async () => {
    for (const response of signedIn()) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each screen's body.
      const page = await html(response);
      expect(dockOf(page).map(({ href, label }) => ({ href, label }))).toEqual([
        { href: "/vault", label: places.vault },
        { href: "/account/people", label: places.people },
        { href: "/account/invites", label: places.invites },
        { href: "/account", label: places.settings },
      ]);
      // The page keeps room under its last row, so the dock covers nothing.
      expect(page).toContain('<div class="frame docked">');
      // The mark goes to their account.
      expect(page).toMatch(
        /<a class="home" href="\/account" aria-label="[^"]+"><svg class="mark"/u
      );
    }
  });

  it("marks Settings as the page they are on, on the account", async () => {
    const page = await html(signedIn()[2] ?? new Response());
    expect(dockOf(page).filter(({ current }) => current !== undefined)).toEqual(
      [{ href: "/account", label: places.settings, current: "page" }]
    );
  });

  it("marks Settings as where they are, not as the page itself, on every screen under it", async () => {
    // Their URL is not /account there, so "page" would tell a screen reader something false.
    for (const response of signedIn().filter((_, at) => at !== 2)) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each screen's body.
      const page = await html(response);
      expect(
        dockOf(page).filter(({ current }) => current !== undefined)
      ).toEqual([
        { href: "/account", label: places.settings, current: "true" },
      ]);
    }
  });

  it("holds Log out in the menu, a form posting to the account's own sign-out", async () => {
    for (const response of signedIn()) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each screen's body.
      const page = await html(response);
      const menu =
        /<details class="menu">.*?<\/details>/u.exec(page)?.[0] ?? "";
      expect(menu).toContain(
        `<form method="post" action="/account/signout"><button class="menu-item" type="submit">${placesCopy.dock.logOut}</button></form>`
      );
      expect(menu).toContain('href="/memory"');
      expect(menu).toContain('href="/account/chat"');
      expect(menu).toMatch(/<summary aria-label="[^"]+"/u);
    }
  });

  it("is on no screen before sign-in, nor on an end", async () => {
    for (const response of [
      signInScreen({}),
      codeScreen({ minutes: 10 }),
      endScreen({
        title: "t",
        heading: "h",
        body: "b",
        link: { href: "/account/signin", label: "l" },
      }),
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each screen's body.
      const page = await html(response);
      expect(page).not.toContain('<nav class="dock"');
      expect(page).not.toContain('<details class="menu"');
      expect(page).not.toContain('class="home"');
    }
  });
});

/** The account with one lapsed Slack, with or without proof it can reconnect (UIV2). */
const lapsed = (reconnect: boolean) =>
  accountScreen({
    chat: "c",
    rows: [
      {
        provider: "slack",
        account: "primary",
        name: "Slack",
        allows: "",
        lapsed: true,
        reconnect,
      },
    ],
    offered: [],
    closed: undefined,
    note: undefined,
  });

describe("the account", () => {
  it("lists what is connected, each with a disconnect that asks first, and says disconnecting deletes", async () => {
    const page = await html(
      accountScreen({
        chat: "the Telegram chat with the number ending 4567",
        rows: [
          {
            provider: "google",
            account: "primary",
            name: "Google",
            allows: "read your email",
            lapsed: false,
            reconnect: true,
          },
        ],
        offered: [],
        closed: undefined,
        note: "Google is connected.",
      })
    );
    expect(page).toContain(
      'href="/account/disconnect?provider=google&amp;account=primary"'
    );
    expect(page).toContain("Lets me read your email.");
    expect(page).toContain(shown(accountCopy.trustLine));
    expect(page).toContain('href="/memory"');
    expect(page).toContain('href="/account/chat"');
    expect(page).toContain('action="/account/signout"');
    expect(page).toContain('role="status"');
    expect(pills(page)).toBe(0);
  });

  // The founder, 2026-11-26 (ACW2): one list, Google first, each app one button; the near-black
  // pill is on no row, so the page has none.
  it("offers Google as the list's first row, with one Connect like every other, and no pill", async () => {
    const page = await html(
      accountScreen({
        chat: "c",
        rows: [],
        offered: [
          {
            provider: "google",
            name: "Google",
            allows: "read your email when you ask",
            byKey: false,
          },
          {
            provider: "slack",
            name: "Slack",
            allows: "read your channels and messages when you ask",
            byKey: false,
          },
        ],
        closed: undefined,
        note: undefined,
      })
    );
    expect(page).toContain(`>${accountCopy.connectionsLabel}<`);
    expect(
      [
        ...page.matchAll(
          /name="provider" value="([a-z]+)"><button class="quiet"/gu
        ),
      ].map(([, provider]) => provider)
    ).toEqual(["google", "slack"]);
    // Its accessible name is "Connect Google", as the welcome's button and the lane ask for it.
    expect(page).toContain(
      `>${accountCopy.connect}<span class="sr"> Google</span></button>`
    );
    expect(pills(page)).toBe(0);
  });

  // With nothing connected there is no empty Connected group: what they hold and what they may
  // connect are one list, in the connectors' order (ACW2; design finding 5 still holds).
  it("shows what is held and what is offered in one list, in the connectors' order", async () => {
    const page = await html(
      accountScreen({
        chat: "c",
        rows: [
          {
            provider: "slack",
            account: "primary",
            name: "Slack",
            allows: "read your channels",
            lapsed: false,
            reconnect: true,
          },
        ],
        offered: [
          {
            provider: "google",
            name: "Google",
            allows: "read your email when you ask",
            byKey: false,
          },
          {
            provider: "linear",
            name: "Linear",
            allows: "look up your issues when you ask",
            byKey: true,
          },
        ],
        closed: undefined,
        note: undefined,
      })
    );
    // No group of its own for what is connected: one list holds both.
    expect(page).not.toContain('id="connected"');
    expect(page).not.toContain("Nothing is connected yet.");
    expect(
      [
        ...page.matchAll(
          /data-state="(offered|connected)"[^>]*><div class="lead"><span class="icon letter" aria-hidden="true">([A-Z])</gu
        ),
      ].map(([, state, letter]) => `${letter ?? ""}:${state ?? ""}`)
    ).toEqual(["G:offered", "S:connected", "L:offered"]);
  });

  it("offers a lapsed account Reconnect only with proof, and otherwise says so and offers the disconnect (UIV2)", async () => {
    const can = await html(lapsed(true));
    expect(can).toContain(`>${accountCopy.reconnect}<`);
    const cannot = await html(lapsed(false));
    expect(cannot).not.toContain(`>${accountCopy.reconnect}<`);
    expect(cannot).not.toContain('action="/account/connect"');
    expect(cannot).toContain(
      "Signed out at Slack, and it can&#39;t be reconnected here right now."
    );
    expect(cannot).toContain(
      'href="/account/disconnect?provider=slack&amp;account=primary"'
    );
  });

  it("says when a market can connect nothing, and offers nothing", async () => {
    const page = await html(
      accountScreen({
        chat: "c",
        rows: [],
        offered: [],
        closed: "notHere",
        note: undefined,
      })
    );
    expect(page).toContain(shown(accountCopy.notHere));
    expect(page).not.toContain('action="/account/connect"');
    expect(pills(page)).toBe(0);
    // One line, not two empty statements stacked (the fix stage, design finding 7).
    // No empty Connections group, nor a trust line about disconnecting what nothing connects.
    expect(page).not.toContain('aria-labelledby="connections"');
    expect(page).not.toContain(shown(accountCopy.trustLine));
    expect(page).not.toContain("Nothing is connected yet.");
  });

  it("offers each service as a quiet row that posts its provider, with no pill (WEB-2, ACW2)", async () => {
    const page = await html(
      accountScreen({
        chat: "c",
        rows: [],
        offered: [
          {
            provider: "slack",
            name: "Slack",
            allows: "read your channels and messages when you ask",
            byKey: false,
          },
          {
            provider: "linear",
            name: "Linear",
            allows: "look up your issues when you ask",
            byKey: true,
          },
        ],
        closed: undefined,
        note: undefined,
      })
    );
    expect(
      [
        ...page.matchAll(
          /name="provider" value="([a-z]+)"><button class="quiet"/gu
        ),
      ].map(([, provider]) => provider)
    ).toEqual(["slack", "linear"]);
    expect(page).toContain(
      "Lets me read your channels and messages when you ask."
    );
    expect(pills(page)).toBe(0);
  });

  it("names a key row's action for the key, and only a key row's (WEB-2; design finding 6)", async () => {
    const page = await html(
      accountScreen({
        chat: "c",
        rows: [],
        offered: [
          {
            provider: "slack",
            name: "Slack",
            allows: "read your channels and messages when you ask",
            byKey: false,
          },
          {
            provider: "linear",
            name: "Linear",
            allows: "look up your issues when you ask",
            byKey: true,
          },
        ],
        closed: undefined,
        note: undefined,
      })
    );
    const actions = [
      ...page.matchAll(
        /value="([a-z]+)"><button class="quiet" type="submit">([^<]+)<span/gu
      ),
    ].map(([, provider, label]) => [provider, label]);
    expect(actions).toEqual([
      ["slack", accountCopy.connect],
      ["linear", accountCopy.connectByKey],
    ]);
    // The action says it, so no row repeats a line about the key.
    expect(page).not.toContain("Connects with a key");
  });

  it("asks before a disconnect, saying it deletes, with the way to keep it", async () => {
    const page = await html(
      disconnectScreen({
        provider: "google",
        account: "primary",
        name: "Google",
      })
    );
    expect(page).toContain("Disconnect Google?");
    expect(page).toContain(shown(accountCopy.disconnectBody));
    expect(page).toContain('action="/account/disconnect"');
    expect(page).toContain(accountCopy.keep);
  });
});

/** The one account page with every group in it (the founder, 2026-11-26; ACW1 to ACW9). */
const whole = () =>
  accountScreen({
    chat: "the Telegram chat with the number ending 4567",
    reach: [
      { channel: "telegram", name: "Telegram" },
      { channel: "imessage", name: "iMessage" },
    ],
    mail: "dhruv.ua@mail.example.test",
    details: { name: "Dhruv <b>", phone: "+61 4•• ••• 678", email: undefined },
    rows: [
      {
        provider: "google",
        account: "primary",
        name: "Google",
        allows: "read your email when you ask",
        lapsed: false,
        reconnect: true,
      },
    ],
    offered: [
      {
        provider: "slack",
        name: "Slack",
        allows: "read your channels and messages when you ask",
        byKey: false,
      },
    ],
    closed: undefined,
    more: [
      { app: "salesforce_x", name: "Salesforce", byKey: false, state: "none" },
    ],
    note: undefined,
  });

/** Each group's heading, in the page's order. */
const groupsOf = (page: string) =>
  [...page.matchAll(/<h2 class="label" id="([a-z]+)">/gu)].map(([, id]) => id);

describe("the one account page (ACW1 to ACW9)", () => {
  it("is five quiet groups in one column, in the reference's order: reach, details, connections, privacy, data", async () => {
    expect(groupsOf(await html(whole()))).toEqual([
      "reach",
      "details",
      "connections",
      "privacy",
      "manage",
    ]);
  });

  it("opens each chat of theirs through /account/chat, never a link of another origin (ACW1)", async () => {
    const page = await html(whole());
    expect(page).toContain('href="/account/chat?via=telegram"');
    expect(page).toContain('href="/account/chat?via=imessage"');
    expect(page).not.toMatch(/href="(?:https?:|tg:|sms:)/u);
  });

  it("shows my own address where they have one, whole on one tap, with what it is for (ACW1)", async () => {
    const page = await html(whole());
    expect(page).toContain(
      '<p class="address-line">dhruv.ua@mail.example.test</p>'
    );
    expect(page).toContain("user-select:all");
    expect(page).toContain(shown(accountCopy.mailLine));
    const none = await html(
      accountScreen({
        chat: "c",
        rows: [],
        offered: [],
        closed: undefined,
        note: undefined,
      })
    );
    expect(none).not.toContain('class="address-line"');
    expect(none).not.toContain(shown(accountCopy.mailName));
  });

  it("shows their details escaped, the number masked and never changeable here, and a Change for name and email (ACW3)", async () => {
    const page = await html(whole());
    expect(page).toContain("Dhruv &lt;b&gt;");
    expect(page).not.toContain("Dhruv <b>");
    expect(page).toContain("+61 4•• ••• 678");
    expect(page).toContain(shown(accountCopy.phoneLine));
    expect(page).toContain('href="/account/name"');
    expect(page).toContain('href="/account/email"');
    // No form, link or field changes the number: an unproven number is never bound here.
    expect(page).not.toMatch(/\/account\/(?:phone|number)/u);
    expect(page).not.toContain('type="tel"');
    // An email not added yet is offered as Add, not Change.
    expect(page).toMatch(
      /class="step" href="\/account\/email">Add<span class="sr"> Email</u
    );
  });

  it("says plainly that nothing is trained on or sold, links what I remember, and offers no training switch (ACW6)", async () => {
    const page = await html(whole());
    expect(page).toContain(shown(accountCopy.privacyLine));
    expect(page).toContain(shown(accountCopy.forgetLine));
    expect(page).toMatch(/<a href="\/memory">/u);
    expect(page).not.toContain('type="checkbox"');
    expect(page).not.toMatch(/improve .* for everyone/iu);
  });

  it("offers disconnecting every app while something is theirs, and deleting the account always, each as a quiet way out (ACW4, ACW5)", async () => {
    const page = await html(whole());
    expect(page).toContain('href="/account/disconnect-all"');
    expect(page).toContain('href="/account/delete"');
    expect(pills(page)).toBe(0);
    const nothing = await html(
      accountScreen({
        chat: "c",
        rows: [],
        offered: [],
        closed: undefined,
        more: [{ app: "x", name: "X", byKey: false, state: "none" }],
        note: undefined,
      })
    );
    expect(nothing).not.toContain('href="/account/disconnect-all"');
    expect(nothing).toContain('href="/account/delete"');
  });

  it("puts the other apps in the same list as ours, by their own name, after them (ACW2)", async () => {
    const page = await html(whole());
    const list =
      /<ul class="list" aria-labelledby="connections">(.*?)<\/ul>/u.exec(
        page
      )?.[1] ?? "";
    expect(list.indexOf(">Google<")).toBeLessThan(list.indexOf(">Slack<"));
    expect(list.indexOf(">Slack<")).toBeLessThan(list.indexOf(">Salesforce<"));
    expect(list).toContain('action="/account/apps/connect"');
  });
});

describe("a detail changed (ACW3)", () => {
  it("asks the name in one field, filled with what is held, escaped", async () => {
    const page = await html(detailScreen({ kind: "name", value: '"><x>' }));
    expect(page).toContain('action="/account/name"');
    expect(page).toContain('autocomplete="name"');
    expect(page).toContain("&quot;&gt;&lt;x&gt;");
    expect(page.match(/<input /gu)).toHaveLength(1);
    expect(pills(page)).toBe(1);
  });

  it("asks the email in one email field, and says an error to a screen reader", async () => {
    const page = await html(
      detailScreen({
        kind: "email",
        value: "nope",
        error: accountCopy.emailInvalid,
        status: 400,
      })
    );
    expect(page).toContain('action="/account/email"');
    expect(page).toContain('type="email"');
    expect(page).toContain('role="alert"');
    expect(page).toContain('aria-invalid="true"');
  });
});

describe("deleting the account (ACW5)", () => {
  it("names what goes, that it can't be undone, and that a code from their chat is the yes", async () => {
    const page = await html(deleteScreen());
    expect(page).toContain(shown(accountCopy.deleteBody));
    expect(page).toContain("can&#39;t be undone");
    expect(page).toContain('action="/account/delete"');
    expect(page).toContain(accountCopy.deleteSendCode);
    expect(page).toContain(accountCopy.keepAccount);
    expect(pills(page)).toBe(1);
  });

  it("takes the code in the one field a phone fills, posting to the confirm alone", async () => {
    const page = await html(deleteCodeScreen({ minutes: 10 }));
    expect(page).toContain('action="/account/delete/code"');
    expect(page).toContain('autocomplete="one-time-code"');
    expect(page).toContain(accountCopy.deleteButton);
  });

  it("asks before disconnecting every app, naming them and saying it deletes", async () => {
    const page = await html(
      disconnectAllScreen({ names: "Google and <Slack>" })
    );
    expect(page).toContain("Google and &lt;Slack&gt;");
    expect(page).toContain('action="/account/disconnect-all"');
    expect(page).toContain(accountCopy.keep);
  });
});

// Scenario 36: "Can my ChatGPT send you tasks? How would I set that up?" had nowhere to point.
describe("connecting their own AI app (SXS2-C2-13)", () => {
  const page = (mcpAddress: string | undefined) =>
    html(
      accountScreen({
        chat: "c",
        rows: [],
        offered: [],
        closed: undefined,
        mcpAddress,
        note: undefined,
      })
    );

  it("shows our MCP server's address on a line that selects whole, with how to connect", async () => {
    const shownPage = await page("https://app.example/mcp");
    expect(shownPage).toContain(
      '<p class="address-line">https://app.example/mcp</p>'
    );
    expect(shownPage).toContain(shown(agentAppsCopy.connectName));
    expect(shownPage).toContain(shown(agentAppsCopy.connectLine));
    expect(shownPage).toContain(shown(agentAppsCopy.connectSelect));
    expect(shownPage).toContain('data-state="agent-connect"');
  });

  it("shows none where the gate does not serve it to them", async () => {
    const hidden = await page(undefined);
    expect(hidden).not.toContain("/mcp");
    expect(hidden).not.toContain('data-state="agent-connect"');
  });
});
