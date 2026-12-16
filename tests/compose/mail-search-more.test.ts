/**
 * A mail search says, on the mailbox's own word, whether more matched than it handed over
 * (decision SF5): Gmail by a next page token, Outlook by a next link. Absent, it says nothing, and
 * nothing downstream reads that as "all of them". On fake vendor answers, with made-up mail only;
 * no request leaves the process.
 */
import { describe, expect, it } from "vitest";
import { mailGoogleDefinition } from "@adapters/mail/google-mail/definition";
import { outlookMailDefinition } from "@adapters/mail/outlook-mail/definition";
import type { MailPort } from "@core/ports/mail";
import type { JsonObject } from "@core/control-plane/types";
import { mailListedWhole } from "@agent/lib/messaging/mail-listed";
import { withEveryMatch } from "@agent/lib/google-workspace/gmail";

const access = { accessToken: "fake-token" };
const ctl = { market: "us", signal: AbortSignal.timeout(10_000) };

function json(body: JsonObject) {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  );
}

function gmailWith(count: number, nextPageToken: string | undefined): MailPort {
  const ids = Array.from(
    { length: count },
    (_unused, index) => `m${String(index)}`
  );
  return mailGoogleDefinition.create({
    env: {},
    now: () => Date.now(),
    routeFor: () => ({ model: "none" }),
    fetch: (input) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      const id = /\/messages\/([^/?]+)$/u.exec(url.pathname)?.[1];
      if (id !== undefined) {
        return json({
          id,
          threadId: `t-${id}`,
          labelIds: ["UNREAD"],
          snippet: "A made-up note.",
          payload: {
            headers: [
              { name: "From", value: "Site Alerts <alerts@site.example>" },
              { name: "Subject", value: `Alert ${id}` },
              { name: "Date", value: "Mon, 23 Nov 2026 09:00:00 +0530" },
            ],
          },
        });
      }
      const listed: JsonObject = {
        messages: ids.map((each) => ({ id: each, threadId: `t-${each}` })),
      };
      if (nextPageToken !== undefined) listed.nextPageToken = nextPageToken;
      return json(listed);
    },
  });
}

function outlookWith(count: number, nextLink: string | undefined): MailPort {
  return outlookMailDefinition.create({
    env: {},
    now: () => Date.now(),
    routeFor: () => ({ model: "none" }),
    fetch: () => {
      const listed: JsonObject = {
        value: Array.from({ length: count }, (_unused, index) => ({
          id: `o${String(index)}`,
          conversationId: `c${String(index)}`,
          subject: `Update ${String(index)}`,
          from: {
            emailAddress: { address: "news@shop.example", name: "Shop" },
          },
          receivedDateTime: "2026-11-23T03:30:00Z",
          bodyPreview: "A made-up update.",
        })),
      };
      if (nextLink !== undefined) listed["@odata.nextLink"] = nextLink;
      return json(listed);
    },
  });
}

describe("a mail search says whether more matched (SF5)", () => {
  it("Gmail: asked for at most 25, found 25 and no next page is all there is", async () => {
    const found = await gmailWith(25, undefined).search(
      { access, text: "is:unread", maxResults: 25 },
      ctl
    );
    expect(found).toHaveLength(25);
    expect(found.more).toBe(false);
  });

  it("Gmail: a next page means more matched than were handed over", async () => {
    const found = await gmailWith(25, "page-2").search(
      { access, text: "is:unread", maxResults: 25 },
      ctl
    );
    expect(found.more).toBe(true);
  });

  it("Gmail: fewer than asked and no next page is all there is too", async () => {
    const found = await gmailWith(7, undefined).search(
      { access, text: "is:unread", maxResults: 25 },
      ctl
    );
    expect(found).toHaveLength(7);
    expect(found.more).toBe(false);
  });

  it("Outlook: a next link or none, the same way", async () => {
    const all = await outlookWith(10, undefined).search(
      { access, text: "", maxResults: 10 },
      ctl
    );
    const more = await outlookWith(10, "https://graph.example/next").search(
      { access, text: "", maxResults: 10 },
      ctl
    );
    expect(all.more).toBe(false);
    expect(more.more).toBe(true);
  });
});

describe("a turn's mail listing reads as all of it only on the mailbox's word (SF5)", () => {
  it("is whole only where every search of the turn handed over all that matched", () => {
    expect(mailListedWhole({ mail_whole: "1" })).toBe(true);
    // A search that left more, before or after a whole one, keeps the turn from reading as whole.
    expect(mailListedWhole({ mail_whole: "1", mail_more: "1" })).toBe(false);
    expect(mailListedWhole({ mail_more: "1" })).toBe(false);
    // No search said anything: never all.
    expect(mailListedWhole({})).toBe(false);
    expect(mailListedWhole(undefined)).toBe(false);
  });
});

describe("the model is told a whole listing is all of it (SF5)", () => {
  it("adds our own line beside the read only where the mailbox handed over all that matched", () => {
    const read = { messages: [], evidence_id: "e1" };
    const whole = withEveryMatch(read, { whole: true });
    expect(whole).toMatchObject({ messages: [], evidence_id: "e1" });
    expect(JSON.stringify(whole)).toContain("all the emails that matched");
    expect(withEveryMatch(read, { whole: false })).toBe(read);
  });
});
