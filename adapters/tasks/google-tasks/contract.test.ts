import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeGoogleTasks } from "@tests/helpers/fake-google-tasks";
import { PortError } from "@core/ports/common";
import { googleTasksDefinition } from "./definition";

const token = "ya29.tasks-contract";
const access = { accessToken: token, provider: "google" as const };
const ctl = { market: "us", signal: new AbortController().signal };

function portOn(fake: FakeGoogleTasks) {
  return googleTasksDefinition.create({
    env: {},
    now: () => 1_000,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) => fake.handle(new Request(input, init)),
  });
}

describeAdapterContract("google-tasks", {
  definition: googleTasksDefinition,
  env: {},
  expectedHost: "tasks.googleapis.com",
  market: "us",
  respond: (() => {
    const fake = new FakeGoogleTasks({ accepts: () => true });
    return (wire) =>
      fake.handle(
        new Request(wire.url, {
          method: wire.method,
          headers: wire.headers,
          body:
            wire.method === "GET" || wire.method === "DELETE"
              ? undefined
              : wire.body,
        })
      );
  })(),
  exercise: async (port, contractCtl) => {
    await port.lists({ access }, contractCtl);
    const added = await port.add(
      {
        access,
        listId: undefined,
        title: "Call the bank",
        notes: undefined,
        due: "2026-11-12",
      },
      contractCtl
    );
    await port.tasks(
      { access, listId: undefined, includeDone: false, maxResults: 10 },
      contractCtl
    );
    await port.setDone(
      { access, listId: undefined, taskId: added.id, done: true },
      contractCtl
    );
  },
});

describe("google-tasks on the wire", () => {
  it("adds a task to their default list with its day and no time, then ticks it off", async () => {
    const fake = new FakeGoogleTasks({ accepts: (seen) => seen === token });
    const port = portOn(fake);
    const added = await port.add(
      {
        access,
        listId: undefined,
        title: "Send Ana the term sheet",
        notes: "From Tuesday's call",
        due: "2026-11-13",
      },
      ctl
    );
    expect(added).toEqual(
      expect.objectContaining({
        listId: "@default",
        title: "Send Ana the term sheet",
        due: "2026-11-13",
        status: "open",
      })
    );
    expect(JSON.parse(fake.writes[0]?.body ?? "{}")).toEqual({
      title: "Send Ana the term sheet",
      notes: "From Tuesday's call",
      due: "2026-11-13T00:00:00.000Z",
    });
    const done = await port.setDone(
      { access, listId: undefined, taskId: added.id, done: true },
      ctl
    );
    expect(done.status).toBe("done");
    const open = await port.tasks(
      { access, listId: undefined, includeDone: false, maxResults: 20 },
      ctl
    );
    expect(open).toEqual([]);
    const all = await port.tasks(
      { access, listId: undefined, includeDone: true, maxResults: 20 },
      ctl
    );
    expect(all.map(({ title }) => title)).toEqual(["Send Ana the term sheet"]);
  });

  it("reads every list, and deletes only the task it names", async () => {
    const fake = new FakeGoogleTasks({
      accepts: () => true,
      lists: [
        {
          id: "list-a",
          title: "Groceries",
          tasks: [
            { id: "t1", title: "Milk" },
            { id: "t2", title: "Eggs" },
          ],
        },
        { id: "list-b", title: "Work" },
      ],
    });
    const port = portOn(fake);
    expect(
      (await port.lists({ access }, ctl)).map(({ title }) => title)
    ).toEqual(["Groceries", "Work"]);
    await port.remove({ access, listId: "list-a", taskId: "t1" }, ctl);
    const left = await port.tasks(
      { access, listId: "list-a", includeDone: true, maxResults: 20 },
      ctl
    );
    expect(left.map(({ id }) => id)).toEqual(["t2"]);
  });

  it("says a token without the tasks scope needs more, and refuses a due that is not a day", async () => {
    const port = portOn(
      new FakeGoogleTasks({ accepts: () => true, withoutScope: () => true })
    );
    await expect(port.lists({ access }, ctl)).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.forbidden"
    );
    await expect(
      port.add(
        {
          access,
          listId: undefined,
          title: "x",
          notes: undefined,
          due: "tomorrow",
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.invalid"
    );
  });
});
