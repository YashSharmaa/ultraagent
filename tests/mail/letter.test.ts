/**
 * The letter layout (WLM20): the director's words come out whole and in order in both forms, every
 * value is escaped where it goes, only an https address is ever linked, nothing is fetched, the
 * preheader stays out of sight, and no colour outside the design's list is written.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { waitlistReadyEmail } from "@core/beta/waitlist-welcome";
import { letterEmail, type Letter, type LetterLink } from "@core/mail/letter";

const words = {
  preheader: "A short note from us.",
  greeting: "Hello,",
  thanks:
    "Thank you for joining the waitlist. It means a lot to us that you’re here this early.",
  origin:
    "UltraAgent began as something we needed ourselves: we kept losing time to the work around our work, so we built an agent to take it off our hands.",
  opening:
    "Now we’re opening it to everyone, a few people at a time, and we’ll write to you when your place is ready.",
  aim: "Our aim is simple: the most capable AI, made as easy as sending a message, inside the apps you already use every day.",
  signoff: "With thanks,",
  signature: "The team",
  role: "Makers of UltraAgent",
  footerWhy:
    "You’re getting this note because you joined the waitlist for UltraAgent.",
  footerLeave: "Take your email off the list",
  footerNoReply: "This address can’t receive replies.",
  readyLine: "Here is your invite to UltraAgent.",
  readyButton: "Open your invite",
};
const leaveUrl = "https://app.example.com/waitlist";
const inviteUrl = "https://app.example.com/i/example";
const invite: LetterLink = { label: words.readyButton, url: inviteUrl };

const joined: Letter = {
  brand: "UltraAgent",
  preheader: words.preheader,
  greeting: words.greeting,
  paragraphs: [words.thanks, words.origin, words.opening],
  highlight: words.aim,
  signoff: words.signoff,
  signature: words.signature,
  role: words.role,
  footer: [
    { text: words.footerWhy },
    { text: "", link: { label: words.footerLeave, url: leaveUrl } },
    { text: words.footerNoReply },
  ],
};
const ready: Letter = {
  ...joined,
  paragraphs: [words.thanks, words.origin, words.readyLine],
  action: invite,
};

/** The design's colours, light and dark. */
const specColours = new Set([
  "#faf2e1",
  "#181512",
  "#58514a",
  "#fb7c01",
  "#fcf6e9",
  "#ded7c7",
  "#151311",
  "#f5eee0",
  "#b8b0a3",
  "#fd8722",
  "#302d29",
]);

/** What a reader sees in the body: the head and the hidden preheader gone, tags gone, entities read. */
function seen(html: string) {
  return html
    .replace(/<head>[\s\S]*<\/head>/, "")
    .replace(/<div style="display:none[\s\S]*?<\/div>/, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&rarr;/g, "→")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

/** Every tag with its attributes' names and values blanked: the letter's shape alone. */
function tagsOf(html: string) {
  return [...html.replace(/="[^"]*"/g, '=""').matchAll(/<[^>]*>/g)].map(
    ([tag]) => tag
  );
}

function occurrences(haystack: string, needle: string) {
  return haystack.split(needle).length - 1;
}

/** Each sentence once, each after the one before it. */
function inOrder(haystack: string, sentences: readonly string[]) {
  let from = 0;
  return sentences.map((sentence) => {
    const at = haystack.indexOf(sentence, from);
    const once = occurrences(haystack, sentence) === 1;
    if (at >= 0) from = at + sentence.length;
    return { sentence, found: at >= 0 && once };
  });
}

const sentencesOf = (letter: Letter) => [
  letter.greeting,
  ...letter.paragraphs,
  ...(letter.action ? [letter.action.label] : []),
  ...(letter.highlight ? [letter.highlight] : []),
  letter.signoff,
  letter.signature,
  letter.role,
  ...letter.footer.flatMap((item) => [
    ...(item.text ? [item.text] : []),
    ...(item.link ? [item.link.label] : []),
  ]),
];

describe("the letter layout (WLM20)", () => {
  it.each([
    ["joined", joined],
    ["ready", ready],
  ] as const)(
    "writes every sentence of the %s note once, in order, in the html and the text",
    (_, letter) => {
      const { html, text } = letterEmail(letter);
      const sentences = sentencesOf(letter);
      expect(
        inOrder(seen(html), sentences).filter(({ found }) => !found)
      ).toEqual([]);
      expect(inOrder(text, sentences).filter(({ found }) => !found)).toEqual(
        []
      );
    }
  );

  it("writes the plain text as blocks, with the action and each link as label then address", () => {
    expect(letterEmail(ready).text).toBe(
      [
        words.greeting,
        words.thanks,
        words.origin,
        words.readyLine,
        `${words.readyButton}:\n${inviteUrl}`,
        words.aim,
        `${words.signoff}\n${words.signature}\n${words.role}`,
        `--\n${words.footerWhy}\n${words.footerLeave}: ${leaveUrl}\n${words.footerNoReply}`,
      ].join("\n\n") + "\n"
    );
  });

  it("escapes a hostile value everywhere it stands, and no tag or attribute is born from it", () => {
    const hostile = `<script>alert("x")</script> & 'y' "><img src=x>`;
    const hostileLetter: Letter = {
      brand: hostile,
      preheader: hostile,
      greeting: hostile,
      paragraphs: [hostile, hostile],
      highlight: hostile,
      action: {
        label: hostile,
        url: `https://example.com/a?b="><script>x</script>&c='d'`,
      },
      signoff: hostile,
      signature: hostile,
      role: hostile,
      footer: [
        { text: hostile },
        {
          text: hostile,
          link: { label: hostile, url: `https://example.com/"onmouseover="x` },
        },
      ],
    };
    const plain: Letter = {
      brand: "Brand",
      preheader: "Note",
      greeting: "Hello",
      paragraphs: ["One", "Two"],
      highlight: "Aim",
      action: { label: "Go", url: "https://example.com/go" },
      signoff: "Thanks",
      signature: "Us",
      role: "Role",
      footer: [
        { text: "Why" },
        { text: "Leave", link: { label: "Off", url: "https://example.com/x" } },
      ],
    };
    const { html } = letterEmail(hostileLetter);
    expect(html).not.toMatch(/<script|<img|onmouseover="/i);
    expect(tagsOf(html)).toEqual(tagsOf(letterEmail(plain).html));
    // And every place it stands still says it, escaped.
    const escapedHostile =
      "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39; &quot;&gt;&lt;img src=x&gt;";
    expect(occurrences(html.replace(/&nbsp;/g, " "), escapedHostile)).toBe(
      // title, wordmark's letters aside, preheader, greeting, two paragraphs, button, highlight,
      // signoff, signature, role, two footer texts and one footer label
      13
    );
  });

  it.each([
    ["javascript:", "javascript:alert(1)"],
    ["http:", "http://example.com/i/plain"],
    ["no address at all", "not a url"],
  ])(
    "writes no href for a %s address, and keeps its label as plain text",
    (_, url) => {
      const letter: Letter = {
        ...ready,
        action: { label: words.readyButton, url },
        footer: [{ text: "", link: { label: words.footerLeave, url } }],
      };
      const { html, text } = letterEmail(letter);
      expect(html).not.toContain("href=");
      expect(seen(html)).toContain(words.readyButton);
      expect(seen(html)).toContain(words.footerLeave);
      expect(text).not.toContain(url);
      expect(text).toContain(words.footerLeave);
    }
  );

  it("fetches nothing: no picture, script, stylesheet, vector, background address or import", () => {
    for (const letter of [joined, ready]) {
      const { html } = letterEmail(letter);
      for (const banned of [
        "<img",
        "<script",
        "<link",
        "<svg",
        "url(",
        "@import",
      ])
        expect(html.toLowerCase()).not.toContain(banned);
    }
  });

  it("draws a button only for an action, and then exactly one link to it", () => {
    const without = letterEmail(joined).html;
    expect(without).not.toContain('class="btn"');
    expect(without).not.toContain("&rarr;");
    const withAction = letterEmail(ready).html;
    expect(occurrences(withAction, 'class="btn"')).toBe(1);
    expect(occurrences(withAction, `href="${inviteUrl}"`)).toBe(1);
    expect(
      [...withAction.matchAll(/href="([^"]*)"/g)].map(([, u]) => u)
    ).toEqual([inviteUrl, leaveUrl]);
  });

  it("puts the preheader first in the body, styled to stay out of sight", () => {
    const { html } = letterEmail(joined);
    const hidden = /<body[^>]*>\s*<div style="([^"]*)">([^<]*)<\/div>/.exec(
      html
    );
    expect(hidden?.[2]).toMatch(
      new RegExp(`^${words.preheader.replace(/\./g, "\\.")}`)
    );
    for (const rule of [
      "display:none",
      "max-height:0",
      "max-width:0",
      "overflow:hidden",
      "opacity:0",
      "mso-hide:all",
    ])
      expect(hidden?.[1]).toContain(rule);
    expect(seen(html)).not.toContain(words.preheader);
  });

  it("marks every table as presentation, so a reader does not read it as data", () => {
    const { html } = letterEmail(ready);
    const tables = html.match(/<table\b[^>]*>/g) ?? [];
    expect(tables.length).toBeGreaterThan(3);
    expect(tables.filter((t) => !t.includes('role="presentation"'))).toEqual(
      []
    );
  });

  it("writes no colour outside the design's list", () => {
    for (const letter of [joined, ready]) {
      const { html } = letterEmail(letter);
      const hexes = [...html.matchAll(/(?<![&\w])#[0-9a-f]{3,8}\b/gi)].map(
        ([hex]) => hex.toLowerCase()
      );
      expect(hexes.length).toBeGreaterThan(10);
      expect(hexes.filter((hex) => !specColours.has(hex))).toEqual([]);
      // Every colour written is one of those hexes, never a name, rgb() or hsl().
      const values = [
        ...html.matchAll(/(?:color|bgcolor)\s*[:=]\s*"?([^;"!}]+)/gi),
      ].map(([, value = ""]) => value.trim().toLowerCase());
      expect(values.filter((value) => !specColours.has(value))).toEqual([]);
    }
  });

  it("reads the same for the same words: no clock or randomness in it", () => {
    expect(letterEmail(ready)).toEqual(letterEmail(ready));
  });
});

/** The plain day a 'ready' note names, where it names one (WLA36). */
const plainDay = (text: string) =>
  /good until (\d{1,2}) December\./u.exec(text)?.[1];

// The 'ready' note a founder's invite goes in (WLM34), built from the control plane's own words.
describe("the 'ready' note", () => {
  const link = "https://app.example.com/i/inv-abcdefgh2345";
  const product = controlPlane.product.name;
  const said = controlPlane.copy.welcomeLetter;
  const typeset = (text: string) =>
    text.replaceAll("{{name}}", product).replaceAll("'", "\u2019");
  const until = Date.parse("2026-12-19T12:00:00Z");
  const hourMs = 60 * 60 * 1000;
  // Sent with less than two days left, so the line names the hour (WLA36).
  const note = waitlistReadyEmail({
    copy: controlPlane.copy,
    name: product,
    link,
    leaveUrl,
    until,
    sentAt: until - 30 * hourMs,
  });

  it("thanks them, says where it began and that this is their invite, in that order", () => {
    expect(note.subject).toBe("Your invite is here");
    const paragraphs = [said.thanks, said.origin, said.readyLine].map(typeset);
    expect(
      inOrder(note.text, [
        typeset(said.greeting),
        ...paragraphs,
        typeset(said.readyButton),
        typeset(said.aim),
        typeset(said.signoff),
      ]).filter(({ found }) => !found)
    ).toEqual([]);
    // The page holds its last two words together, as every paragraph of the layout does.
    expect(note.html).toContain(`Here is your invite to&nbsp;${product}.`);
    expect(note.html).toContain(
      typeset("Your invite, with a short note from us.")
    );
  });

  it("has one button, to the invite, and never says a place is still to come", () => {
    expect(occurrences(note.html, 'class="btn"')).toBe(1);
    expect(occurrences(note.html, `href="${link}"`)).toBe(1);
    expect(
      [...note.html.matchAll(/href="([^"]*)"/g)].map(([, url]) => url)
    ).toEqual([link, leaveUrl]);
    expect(note.text).toContain(`${typeset(said.readyButton)}:\n${link}`);
    for (const body of [note.html, note.text]) {
      expect(body).not.toContain(
        "we\u2019ll write to you when your place is ready"
      );
      expect(body).not.toContain("we'll write to you when your place is ready");
    }
    expect(note.text).not.toContain(typeset(said.opening));
  });

  // D1 (WLA15): no place exists when the note is sent, and a country we don't serve gives none, so
  // neither its subject, its inbox line nor its body says a place is ready, or that it has no end.
  it("never says a place is ready, or that it waits whenever they are", () => {
    for (const body of [
      note.subject,
      note.text,
      note.html,
      typeset(said.readyPreheader),
    ]) {
      expect(body.toLowerCase()).not.toMatch(/place is ready|whenever/u);
    }
  });

  it("says under its button until when the invite is good, how they sign in, and what a country we're not in sees (WLA6)", () => {
    const line =
      "Your invite is good until 12:00 UTC on 19 December. You\u2019ll sign in with your mobile number, and if we aren\u2019t in your country yet, the page will say so.";
    expect(note.text).toContain(
      `${typeset(said.readyButton)}:\n${link}\n\n${line}`
    );
    expect(note.html).toContain(line);
    // The button first, then the line, then the aim.
    expect(note.html.indexOf('class="btn"')).toBeLessThan(
      note.html.indexOf(line)
    );
    expect(note.html.indexOf(line)).toBeLessThan(
      note.html.indexOf(typeset(said.aim).slice(0, 20))
    );
    // A link that runs out at midnight UTC is named by that hour, in UTC.
    const atMidnight = waitlistReadyEmail({
      copy: controlPlane.copy,
      name: product,
      link,
      leaveUrl,
      until: Date.parse("2026-12-20T00:00:00Z"),
      sentAt: Date.parse("2026-12-19T00:00:00Z"),
    });
    expect(atMidnight.text).toContain("good until 00:00 UTC on 20 December.");
    expect(atMidnight.text).not.toContain("{{day}}");
  });

  // M1 (WLA16): a day named alone was read as the whole of it, and a link sent at 08:30 in India
  // for 168 hours ran out at 22:00 the evening before in New York. The hour it ends, in UTC, is true
  // in every zone, rounded down so it never names a moment after the link ends.
  it("names the hour its link runs out, in UTC, never a day alone that outlasts the link", () => {
    const early = waitlistReadyEmail({
      copy: controlPlane.copy,
      name: product,
      link,
      leaveUrl,
      until: Date.parse("2026-12-19T03:30:00Z"),
      sentAt: Date.parse("2026-12-17T21:30:00Z"),
    });
    expect(early.text).toContain("good until 03:00 UTC on 19 December.");
    expect(early.text).not.toMatch(/good until \d{1,2} December/u);
  });

  // WLA36, the ruling: a letter from two founders names a plain day where it can. With
  // two days or more left at the send, the UTC day of the end less 36 hours, whole before the link
  // ends in every zone (UTC-12 included); with less, the hour form above.
  const sentFor = (sentAt: number, hours: number) =>
    waitlistReadyEmail({
      copy: controlPlane.copy,
      name: product,
      link,
      leaveUrl,
      until: sentAt + hours * hourMs,
      sentAt,
    }).text;

  it("names a plain day for a 168-hour link sent at once, a full day or more before its end and never today", () => {
    expect(sentFor(Date.parse("2026-12-12T03:00:00Z"), 168)).toContain(
      "Your invite is good until 17 December. You\u2019ll sign in with your mobile number"
    );
    // Every hour of a day's sends: the named day is a full calendar day or more before the day
    // the link ends, it ends, even at UTC-12, no later than the link does, and it is never the day
    // it was sent in any zone.
    for (let hour = 0; hour < 24; hour += 1) {
      const sentAt = Date.parse("2026-12-01T00:00:00Z") + hour * hourMs;
      const ends = sentAt + 168 * hourMs;
      const day = Number(plainDay(sentFor(sentAt, 168)));
      expect(day).toBeLessThanOrEqual(new Date(ends).getUTCDate() - 1);
      const endsWestmost = Date.UTC(2026, 11, day + 1) + 12 * hourMs;
      expect(endsWestmost).toBeLessThanOrEqual(ends);
      // Not the 30 November, 1 or 2 December, the days the send falls in from UTC-12 to UTC+14.
      expect(day).toBeGreaterThan(2);
    }
  });

  it("names the hour for a 30-hour link", () => {
    const text = sentFor(Date.parse("2026-12-12T03:00:00Z"), 30);
    expect(text).toContain("good until 09:00 UTC on 13 December.");
    expect(plainDay(text)).toBeUndefined();
  });

  it("names a day from 48 hours left, whole before the end even at UTC-12, and the hour below it", () => {
    const sentAt = Date.parse("2026-12-12T00:00:00Z");
    const atBoundary = sentFor(sentAt, 48);
    expect(atBoundary).toContain("good until 12 December.");
    // 12 December ends at UTC-12 at 12:00 UTC on the 13th, before the link's end at 00:00 on the 14th.
    expect(Date.UTC(2026, 11, 13, 12)).toBeLessThanOrEqual(
      sentAt + 48 * hourMs
    );
    const justUnder = waitlistReadyEmail({
      copy: controlPlane.copy,
      name: product,
      link,
      leaveUrl,
      until: sentAt + 48 * hourMs,
      sentAt: sentAt + 1,
    }).text;
    expect(justUnder).toContain("good until 00:00 UTC on 14 December.");
  });
});
