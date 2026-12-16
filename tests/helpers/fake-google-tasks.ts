/**
 * Google Tasks API v1 in its own wire format, in memory, so the real adapter parses real bytes
 * (wave 9, 9E): `tasklists.list`, and `tasks.list` (with `showCompleted` and `showHidden`),
 * `.insert`, `.patch` and `.delete`, on a list's id or `@default`. A due day keeps no time, as
 * Tasks keeps none. A token is accepted when `accepts` says so, and one without the `tasks` scope
 * gets Google's 403 `insufficientPermissions`. Nothing here reaches Google. Shapes from the Tasks
 * API reference (retrieved 2026-11-11).
 */
import { z } from "zod";

const insertSchema = z.looseObject({
  title: z.string().optional(),
  notes: z.string().optional(),
  due: z.string().optional(),
});
const patchSchema = z.looseObject({
  status: z.string().optional(),
  completed: z.string().nullish(),
});

export interface FakeTask {
  readonly id: string;
  title: string;
  notes?: string | undefined;
  status: "needsAction" | "completed";
  due?: string | undefined;
  completed?: string | undefined;
  hidden: boolean;
  deleted: boolean;
}

export interface FakeTaskList {
  readonly id: string;
  readonly title: string;
  readonly tasks: FakeTask[];
}

export interface FakeTasksWrite {
  readonly method: string;
  readonly path: string;
  readonly body: string;
}

function google(status: number, reason: string, message: string) {
  return Response.json(
    {
      error: {
        code: status,
        message,
        errors: [{ domain: "global", reason, message }],
      },
    },
    { status }
  );
}

export class FakeGoogleTasks {
  readonly hits: string[] = [];
  readonly writes: FakeTasksWrite[] = [];
  readonly lists: FakeTaskList[];
  readonly #accepts: (token: string) => boolean;
  readonly #withoutScope: (token: string) => boolean;
  #next = 1;

  constructor(options: {
    readonly accepts: (token: string) => boolean;
    readonly withoutScope?: (token: string) => boolean;
    readonly lists?: readonly {
      readonly id: string;
      readonly title: string;
      readonly tasks?: readonly Partial<FakeTask>[];
    }[];
    /** Where its ids start: a harness that keeps a run's tasks across restarts starts each past the last. */
    readonly firstId?: number;
  }) {
    this.#accepts = options.accepts;
    this.#next = options.firstId ?? 1;
    this.#withoutScope = options.withoutScope ?? (() => false);
    this.lists = (
      options.lists ?? [{ id: "MTAwMDAwMDA", title: "My Tasks" }]
    ).map((list) => ({
      id: list.id,
      title: list.title,
      tasks: (list.tasks ?? []).map((task, index) => ({
        id: task.id ?? `task-${list.id}-${String(index + 1)}`,
        title: task.title ?? "",
        notes: task.notes,
        status: task.status ?? "needsAction",
        due: task.due,
        completed: task.completed,
        hidden: task.hidden ?? false,
        deleted: task.deleted ?? false,
      })),
    }));
  }

  #resource(task: FakeTask) {
    const resource = new Map<string, string>([
      ["kind", "tasks#task"],
      ["id", task.id],
      ["title", task.title],
      ["status", task.status],
      ["updated", "2026-11-11T09:00:00.000Z"],
      ["webViewLink", `https://tasks.google.com/task/${task.id}`],
    ]);
    // Google leaves a field out when it has nothing in it.
    if (task.notes !== undefined) resource.set("notes", task.notes);
    if (task.due !== undefined) resource.set("due", task.due);
    if (task.completed !== undefined) resource.set("completed", task.completed);
    return Object.fromEntries(resource);
  }

  #list(id: string) {
    return id === "@default"
      ? this.lists[0]
      : this.lists.find((list) => list.id === id);
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    this.hits.push(`${method} ${url.pathname}`);
    const token = (request.headers.get("authorization") ?? "").replace(
      /^Bearer /u,
      ""
    );
    if (!this.#accepts(token))
      return google(401, "authError", "Invalid Credentials");
    if (this.#withoutScope(token)) {
      return google(
        403,
        "insufficientPermissions",
        "Request had insufficient authentication scopes."
      );
    }
    const body =
      method === "GET" || method === "DELETE" ? "" : await request.text();
    if (method !== "GET")
      this.writes.push({ method, path: url.pathname, body });

    if (url.pathname === "/tasks/v1/users/@me/lists" && method === "GET") {
      return Response.json({
        kind: "tasks#taskLists",
        items: this.lists.map((list) => ({
          kind: "tasks#taskList",
          id: list.id,
          title: list.title,
          updated: "2026-11-11T09:00:00.000Z",
        })),
      });
    }
    const tasksPath =
      /^\/tasks\/v1\/lists\/([^/]+)\/tasks(?:\/([^/]+))?$/u.exec(url.pathname);
    if (tasksPath) {
      const list = this.#list(decodeURIComponent(tasksPath[1] ?? ""));
      if (list === undefined)
        return google(404, "notFound", "Task list not found.");
      const taskId =
        tasksPath[2] === undefined
          ? undefined
          : decodeURIComponent(tasksPath[2]);
      if (taskId === undefined && method === "GET") {
        const completed = url.searchParams.get("showCompleted") !== "false";
        const hidden = url.searchParams.get("showHidden") === "true";
        const max = Number(url.searchParams.get("maxResults") ?? "20");
        return Response.json({
          kind: "tasks#tasks",
          items: list.tasks
            .filter((task) => !task.deleted)
            .filter((task) => completed || task.status !== "completed")
            .filter((task) => hidden || !task.hidden)
            .slice(0, max)
            .map((task) => this.#resource(task)),
        });
      }
      if (taskId === undefined && method === "POST") {
        const said = insertSchema.parse(JSON.parse(body));
        const task: FakeTask = {
          id: `fake-task-${String(this.#next)}`,
          title: said.title ?? "",
          notes: said.notes,
          status: "needsAction",
          // Tasks keeps the day and drops the time.
          due:
            said.due === undefined
              ? undefined
              : `${said.due.slice(0, 10)}T00:00:00.000Z`,
          hidden: false,
          deleted: false,
        };
        this.#next += 1;
        list.tasks.unshift(task);
        return Response.json(this.#resource(task));
      }
      const task = list.tasks.find(
        (candidate) => candidate.id === taskId && !candidate.deleted
      );
      if (task === undefined) return google(404, "notFound", "Task not found.");
      if (method === "PATCH") {
        const said = patchSchema.parse(JSON.parse(body));
        if (said.status === "completed") {
          task.status = "completed";
          task.completed = "2026-11-11T09:30:00.000Z";
        } else if (said.status === "needsAction") {
          task.status = "needsAction";
          task.completed = undefined;
        }
        return Response.json(this.#resource(task));
      }
      if (method === "DELETE") {
        task.deleted = true;
        return new Response(null, { status: 204 });
      }
    }
    return google(404, "notFound", `No fake for ${method} ${url.pathname}.`);
  }
}
