import { describe, expect, it } from "vitest";
import {
  accountsOf,
  connectionStateOf,
  firstHolderOf,
  googleHoldsWork,
  providersFrom,
  unheldOf,
} from "../providers";

const google = {
  provider: "google",
  status: "active",
  abilities: [
    "mail.read",
    "mail.draft",
    "calendar.read",
    "contacts.read",
    "files.read",
    "files.write",
  ],
};
const microsoft = {
  provider: "microsoft",
  status: "active",
  abilities: ["mail.read", "mail.draft", "calendar.read", "files.write"],
};

describe("which account holds each kind of their work (OWN8)", () => {
  it("an Outlook held for them holds mail and the calendar alone", () => {
    const held = providersFrom({
      accounts: [],
      heldOutlook: "active",
      microsoftFiles: false,
    });
    expect(held.mail).toEqual([
      { provider: "microsoft", via: "held", name: "Outlook" },
    ]);
    expect(held.calendar).toEqual([
      { provider: "microsoft", via: "held", name: "Outlook calendar" },
    ]);
    expect(held.contacts).toEqual([]);
    expect(held.files).toEqual([]);
    expect(googleHoldsWork(held)).toBe(false);
    expect(unheldOf(held, ["mail", "contacts"])).toEqual(["contacts"]);
  });

  it("Google's grant holds what its abilities hold", () => {
    const providers = providersFrom({
      accounts: [google],
      microsoftFiles: false,
    });
    expect(firstHolderOf(providers, "mail")?.name).toBe("Gmail");
    expect(firstHolderOf(providers, "contacts")?.name).toBe("Google Contacts");
    expect(firstHolderOf(providers, "files")?.name).toBe("Google Drive");
    expect(googleHoldsWork(providers)).toBe(true);
  });

  it("our Microsoft grant holds no contacts, and its files only behind the switch", () => {
    const off = providersFrom({ accounts: [microsoft], microsoftFiles: false });
    expect(off.contacts).toEqual([]);
    expect(off.files).toEqual([]);
    expect(firstHolderOf(off, "mail")?.via).toBe("grant");
    const on = providersFrom({ accounts: [microsoft], microsoftFiles: true });
    expect(on.files.map(({ name }) => name)).toEqual(["OneDrive"]);
    // Once the grant holds Contacts.Read (OWN68).
    const read = providersFrom({
      accounts: [
        { ...microsoft, abilities: [...microsoft.abilities, "contacts.read"] },
      ],
      microsoftFiles: false,
    });
    expect(read.contacts.map(({ name }) => name)).toEqual(["Outlook contacts"]);
  });

  it("puts Google first where both are connected, and a held Outlook never beside ours", () => {
    const both = providersFrom({
      accounts: [microsoft, google],
      heldOutlook: "active",
      microsoftFiles: false,
    });
    expect(both.mail.map(({ name, via }) => `${name}:${via}`)).toEqual([
      "Gmail:grant",
      "Outlook:grant",
    ]);
  });

  it("keeps a lapsed account as theirs, after the working ones, and never as the first holder", () => {
    const providers = providersFrom({
      accounts: [{ ...google, status: "lapsed" }],
      heldOutlook: "active",
      microsoftFiles: false,
    });
    expect(providers.mail.map(({ name, lapsed }) => [name, lapsed])).toEqual([
      ["Outlook", undefined],
      ["Gmail", true],
    ]);
    expect(firstHolderOf(providers, "mail")?.name).toBe("Outlook");
    expect(googleHoldsWork(providers)).toBe(false);
  });

  it("names a CRM, a team chat, notes and issues by their own products", () => {
    const providers = providersFrom({
      accounts: [
        { provider: "hubspot", status: "active", abilities: ["crm.read"] },
        { provider: "slack", status: "active", abilities: ["chat.read"] },
        { provider: "notion", status: "active", abilities: ["notes.read"] },
        { provider: "linear", status: "active", abilities: ["issues.read"] },
      ],
      microsoftFiles: false,
    });
    expect(firstHolderOf(providers, "crm")?.name).toBe("HubSpot");
    expect(firstHolderOf(providers, "team_chat")?.name).toBe("Slack");
    expect(firstHolderOf(providers, "notes")?.name).toBe("Notion");
    expect(firstHolderOf(providers, "issues")?.name).toBe("Linear");
  });

  // The held-out check (H06, H09): no GitHub holder, and Teams named as holding their team chat
  // where its chat.read cannot be asked for, so the worker was told of a chat it cannot read.
  it("names GitHub under issues, and Teams only where its chat can be asked for", () => {
    const github = providersFrom({
      accounts: [
        { provider: "linear", status: "active", abilities: ["issues.read"] },
        {
          provider: "github",
          status: "active",
          abilities: ["code.read", "code.write"],
        },
      ],
      microsoftFiles: false,
    });
    expect(github.issues.map(({ name }) => name)).toEqual(["Linear", "GitHub"]);
    const teams = {
      ...microsoft,
      abilities: [...microsoft.abilities, "chat.read"],
    };
    const askable = providersFrom({
      accounts: [teams],
      microsoftFiles: false,
      unaskable: { microsoft: new Set() },
    });
    expect(askable.team_chat.map(({ name }) => name)).toEqual(["Teams"]);
    const waiting = providersFrom({
      accounts: [teams],
      microsoftFiles: false,
      unaskable: { microsoft: new Set(["chat.read", "chat.post"]) },
    });
    expect(waiting.team_chat).toEqual([]);
    expect(waiting.mail.map(({ name }) => name)).toEqual(["Outlook"]);
  });

  it("says which providers they connected as one code, provider ids alone", () => {
    expect(
      connectionStateOf(providersFrom({ accounts: [], microsoftFiles: false }))
    ).toBe("none");
    expect(
      connectionStateOf(
        providersFrom({
          accounts: [],
          heldOutlook: "active",
          microsoftFiles: false,
        })
      )
    ).toBe("microsoft");
    expect(
      connectionStateOf(
        providersFrom({ accounts: [google], microsoftFiles: false })
      )
    ).toBe("google");
    expect(
      connectionStateOf(
        providersFrom({ accounts: [google, microsoft], microsoftFiles: false })
      )
    ).toBe("both");
    expect(
      connectionStateOf(
        providersFrom({
          accounts: [
            { provider: "slack", status: "active", abilities: ["chat.read"] },
          ],
          microsoftFiles: false,
        })
      )
    ).toBe("other");
  });

  // The step's cold check: someone with Gmail and an Outlook was told their mail is on Gmail alone,
  // and a lapsed Outlook as nothing connected.
  it("tells a worker every account that holds each kind, whether any is held, and which need signing in again", () => {
    const both = accountsOf(
      providersFrom({
        accounts: [google],
        heldOutlook: "active",
        microsoftFiles: false,
      })
    );
    expect(both).toMatchObject({
      mail: "Gmail and Outlook",
      calendar: "Google Calendar and Outlook calendar",
      held: true,
      lapsed: [],
    });
    const lapsed = accountsOf(
      providersFrom({
        accounts: [],
        heldOutlook: "reconnect",
        microsoftFiles: false,
      })
    );
    expect(lapsed).toMatchObject({
      mail: undefined,
      calendar: undefined,
      held: false,
      lapsed: ["Outlook", "Outlook calendar"],
    });
  });
});
