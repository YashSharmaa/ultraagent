/**
 * Other apps on the web account (the apps round, CMCMPCONN8; since ACW2 rows of the one Connections
 * list): each app by its own name, escaped, the service in the middle never named; a Connect for one
 * offered here or signed out there, a Disconnect for one connected or waiting; and nothing at all
 * when there is nothing to show.
 */
import { describe, expect, it } from "vitest";
import { accountCopy } from "@config/copy";
import { accountScreen, disconnectScreen } from "@agent/lib/account/pages";

const base = {
  chat: "the Telegram chat with the number ending 4567",
  rows: [],
  offered: [],
  closed: undefined,
  note: undefined,
} as const;

describe("More apps on /account", () => {
  it("lists each app by its own name, with the action its state allows", async () => {
    const html = await accountScreen({
      ...base,
      more: [
        { app: "airtable", name: "Airtable", byKey: true, state: "active" },
        { app: "jira", name: "<b>Jira</b>", byKey: true, state: "none" },
        { app: "hubspot", name: "HubSpot", byKey: false, state: "reconnect" },
        { app: "pipedrive", name: "Pipedrive", byKey: true, state: "held" },
      ],
    }).text();
    expect(html).toContain(`>${accountCopy.connectionsLabel}<`);
    expect(html).toContain("&lt;b&gt;Jira&lt;/b&gt;");
    expect(html).not.toContain("<b>Jira</b>");
    expect(html).not.toMatch(/composio/iu);
    expect(html).toContain('href="/account/apps/disconnect?app=airtable"');
    expect(html).toContain('href="/account/apps/disconnect?app=pipedrive"');
    expect(html).toContain('action="/account/apps/connect"');
    expect(html).toContain('name="app" value="jira"');
    expect(html).toContain('name="app" value="hubspot"');
    expect(html).toContain(accountCopy.appHeld);
    expect(html).toContain(accountCopy.appReconnect);
  });

  it("shows no Connections group when there is nothing to show", async () => {
    const html = await accountScreen({ ...base, more: [] }).text();
    expect(html).not.toContain('aria-labelledby="connections"');
  });

  it("asks once before another app's disconnect, and posts the app, not a provider", async () => {
    const html = await disconnectScreen({
      provider: "airtable",
      account: "primary",
      name: "Airtable",
      app: "airtable",
    }).text();
    expect(html).toContain('action="/account/apps/disconnect"');
    expect(html).toContain('name="app" value="airtable"');
    expect(html).not.toContain('name="provider"');
  });
});
