/**
 * Every connector of ours reads an answer whole or not at all (RLY9): on our own Microsoft and
 * Google grants, mail, calendar and files each fail an answer past the deployment's cap as
 * `connector.too_large`, never retried, and pull no more than a chunk past the cap off the wire.
 * Before, each read a whole body with `response.text()` or `json()` and only then looked at it.
 */
import { describe, expect, it } from "vitest";
import { calendarGoogleDefinition } from "@adapters/calendar/google-calendar/definition";
import { outlookCalendarDefinition } from "@adapters/calendar/outlook-calendar/definition";
import { googleDriveDefinition } from "@adapters/files/google-drive/definition";
import { microsoftGraphFilesDefinition } from "@adapters/files/microsoft-graph/definition";
import { mailGoogleDefinition } from "@adapters/mail/google-mail/definition";
import { outlookMailDefinition } from "@adapters/mail/outlook-mail/definition";
import { outlookContactsDefinition } from "@adapters/contacts/outlook-contacts/definition";
import { contactsGoogleDefinition } from "@adapters/contacts/google-contacts/definition";
import { affinityCrmDefinition } from "@adapters/crm/affinity/definition";
import { attioCrmDefinition } from "@adapters/crm/attio/definition";
import { hubspotCrmDefinition } from "@adapters/crm/hubspot/definition";
import { salesforceCrmDefinition } from "@adapters/crm/salesforce/definition";
import { linearDefinition } from "@adapters/issues/linear/definition";
import { microsoftTeamsDefinition } from "@adapters/team-chat/microsoft-teams/definition";
import { slackTeamChatDefinition } from "@adapters/team-chat/slack/definition";
import { PortError } from "@core/ports/common";

const cap = 256 * 1024;
const chunk = 64 * 1024;

/** Deps whose every answer is an endless JSON-looking body, counting what was pulled. */
function endless() {
  const state = { pulled: 0, calls: 0 };
  const deps = {
    env: {},
    now: () => 0,
    routeFor: () => ({ model: "none" as const }),
    vendorCalls: {
      inFlight: 4,
      attempts: 4,
      firstWaitMs: 1,
      longestWaitMs: 1,
      answerBytes: cap,
    },
    fetch: () => {
      state.calls += 1;
      let opened = false;
      return Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              state.pulled += chunk;
              const text = opened
                ? " ".repeat(chunk)
                : `{"value":[${" ".repeat(chunk - 10)}`;
              opened = true;
              controller.enqueue(new TextEncoder().encode(text));
            },
          }),
          { headers: { "content-type": "application/json" } }
        )
      );
    },
  };
  return { deps, state };
}

const ctl = () => ({ market: "us", signal: new AbortController().signal });

const reads: readonly {
  readonly name: string;
  readonly read: (deps: ReturnType<typeof endless>["deps"]) => Promise<object>;
}[] = [
  {
    name: "Outlook mail, a listing",
    read: (deps) =>
      outlookMailDefinition.create(deps).search(
        {
          access: { accessToken: "t", provider: "microsoft" },
          text: "",
          maxResults: 1000,
        },
        ctl()
      ),
  },
  {
    name: "Gmail, a search",
    read: (deps) =>
      mailGoogleDefinition
        .create(deps)
        .search(
          { access: { accessToken: "t" }, text: "", maxResults: 500 },
          ctl()
        ),
  },
  {
    name: "Outlook calendar, a week of events",
    read: (deps) =>
      outlookCalendarDefinition.create(deps).listEvents(
        {
          access: { accessToken: "t", provider: "microsoft" },
          calendarId: "primary",
          timeMin: "2026-12-01T00:00:00Z",
          timeMax: "2026-12-08T00:00:00Z",
          maxResults: 250,
        },
        ctl()
      ),
  },
  {
    name: "Google Calendar, a week of events",
    read: (deps) =>
      calendarGoogleDefinition.create(deps).listEvents(
        {
          access: { accessToken: "t" },
          calendarId: "primary",
          timeMin: "2026-12-01T00:00:00Z",
          timeMax: "2026-12-08T00:00:00Z",
          maxResults: 250,
        },
        ctl()
      ),
  },
  {
    name: "Google Drive, a listing",
    read: (deps) =>
      googleDriveDefinition
        .create(deps)
        .list(
          { access: { accessToken: "t" }, text: "", maxResults: 50 },
          ctl()
        ),
  },
  {
    name: "OneDrive and SharePoint, a listing",
    read: (deps) =>
      microsoftGraphFilesDefinition.create(deps).list(
        {
          access: { accessToken: "t", provider: "microsoft" },
          text: "",
          maxResults: 50,
        },
        ctl()
      ),
  },
  // The CRMs, team chats, issues and contacts read the same way (RLY53).
  ...(
    [
      ["HubSpot", hubspotCrmDefinition, "t"],
      ["Attio", attioCrmDefinition, "t"],
      [
        "Salesforce",
        salesforceCrmDefinition,
        "https://acme.my.salesforce.com t",
      ],
      ["Affinity", affinityCrmDefinition, "t"],
    ] as const
  ).map(([name, definition, accessToken]) => ({
    name: `${name}, a find`,
    read: (deps: ReturnType<typeof endless>["deps"]) =>
      definition.create(deps).find(
        {
          access: { accessToken },
          text: "harbour",
          kinds: ["company"],
          maxResults: 25,
        },
        ctl()
      ),
  })),
  {
    name: "Slack, its conversations",
    read: (deps) =>
      slackTeamChatDefinition
        .create(deps)
        .listConversations(
          { access: { accessToken: "t" }, kinds: ["channel"], maxResults: 50 },
          ctl()
        ),
  },
  {
    name: "Microsoft Teams, its conversations",
    read: (deps) =>
      microsoftTeamsDefinition.create(deps).listConversations(
        {
          access: { accessToken: "t", provider: "microsoft" },
          kinds: ["channel"],
          maxResults: 50,
        },
        ctl()
      ),
  },
  {
    name: "Linear, its teams",
    read: (deps) =>
      linearDefinition
        .create(deps)
        .teams({ access: { accessToken: "t" } }, ctl()),
  },
  {
    name: "Google contacts, a search",
    read: (deps) =>
      contactsGoogleDefinition
        .create(deps)
        .search(
          { access: { accessToken: "t" }, text: "pat", pageSize: 10 },
          ctl()
        ),
  },
  {
    name: "Outlook contacts, a search",
    read: (deps) =>
      outlookContactsDefinition.create(deps).search(
        {
          access: { accessToken: "t", provider: "microsoft" },
          text: "pat",
          pageSize: 10,
        },
        ctl()
      ),
  },
];

describe("every connector of ours reads an answer whole or not at all (RLY9)", () => {
  it.each(reads)(
    "$name fails past the cap as too large, once, and reads no further",
    async ({ read }) => {
      const { deps, state } = endless();
      const failure = read(deps);
      await expect(failure).rejects.toBeInstanceOf(PortError);
      await expect(failure).rejects.toMatchObject({
        code: "connector.too_large",
        retryable: false,
      });
      expect(state.calls).toBe(1);
      expect(state.pulled).toBeLessThanOrEqual(cap + 2 * chunk);
    }
  );
});
