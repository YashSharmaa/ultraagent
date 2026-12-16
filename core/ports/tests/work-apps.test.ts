/**
 * The work-app ports (decision CN7, made real in wave 9, 9E, WA7 to WA9). This holds what they
 * promise every adapter: reads carry the person's own access, writes are separate calls a gate can
 * ask about, and each is a port id now that an adapter stands behind it.
 */
import { describe, expect, it } from "vitest";
import { portIdSchema } from "../../control-plane/types";
import type {
  CodeHostPort,
  IssueTrackerPort,
  MeetingNotesPort,
} from "../work-apps";

const access = { accessToken: "t" };
const ctl = { market: "us", signal: new AbortController().signal };
const issue = {
  id: "i1",
  key: "ENG-1",
  title: "Fix the login",
  state: "Todo",
  assignee: undefined,
  url: undefined,
  updatedAt: undefined,
};

describe("the work-app port shapes", () => {
  it("are port ids, now that an adapter stands behind each", () => {
    const ids: readonly string[] = portIdSchema.options;
    for (const built of ["issues", "code-host", "meeting-notes"]) {
      expect(ids).toContain(built);
    }
  });

  it("can be met by an adapter, with every write a call of its own", async () => {
    const written: string[] = [];
    const tracker: IssueTrackerPort = {
      teams: () =>
        Promise.resolve([{ id: "t1", key: "ENG", name: "Engineering" }]),
      search: () => Promise.resolve([issue]),
      read: () => Promise.resolve({ issue, description: "", comments: [] }),
      comment: ({ text }) => {
        written.push(text);
        return Promise.resolve({ id: "c1" });
      },
      create: () => Promise.resolve(issue),
      update: ({ state }) => {
        written.push(`state ${state ?? ""}`);
        return Promise.resolve(issue);
      },
    };
    const host: CodeHostPort = {
      list: () => Promise.resolve({ items: [], more: false }),
      standing: () => Promise.resolve("member"),
      inbox: () => Promise.resolve([]),
      read: ({ repository, number }) =>
        Promise.resolve({
          item: {
            id: `${repository}#${String(number)}`,
            kind: "issue",
            repository,
            title: "",
            state: undefined,
            url: undefined,
            updatedAt: undefined,
          },
          body: "",
          comments: [],
        }),
      comment: () => Promise.resolve({ id: "c2" }),
      createIssue: ({ repository, title }) =>
        Promise.resolve({
          item: {
            id: `${repository}#7`,
            kind: "issue",
            repository,
            title,
            state: "open",
            url: undefined,
            updatedAt: undefined,
          },
          number: 7,
        }),
    };
    const notes: MeetingNotesPort = {
      list: () => Promise.resolve([]),
      read: ({ noteId }) =>
        Promise.resolve({
          note: {
            id: noteId,
            title: "Standup",
            startedAt: undefined,
            attendees: [],
            url: undefined,
          },
          summary: "",
          actionItems: [],
        }),
    };
    expect(
      await tracker.search(
        { access, text: "login", mine: true, maxResults: 5 },
        ctl
      )
    ).toHaveLength(1);
    await tracker.comment({ access, issueId: "i1", text: "On it" }, ctl);
    // A change to one issue, and a new GitHub issue, are writes of their own too (F07, CWK4).
    await tracker.update({ access, issueId: "i1", state: "Done" }, ctl);
    expect(written).toEqual(["On it", "state Done"]);
    expect(
      (
        await host.createIssue(
          { access, repository: "a/b", title: "Broken", body: "" },
          ctl
        )
      ).number
    ).toBe(7);
    expect(
      (await host.read({ access, repository: "a/b", number: 7 }, ctl)).item.id
    ).toBe("a/b#7");
    expect((await notes.read({ access, noteId: "n1" }, ctl)).note.title).toBe(
      "Standup"
    );
  });
});
