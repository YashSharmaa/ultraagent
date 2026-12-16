/**
 * Google Tasks API v1 over REST, read from its reference (wave 9, 9E, decision WA6): `tasklists`
 * and `tasks` list, insert, patch and delete. A list left unnamed is the person's default list
 * (`@default`). Tasks keeps a due day and no time of day: it drops whatever time is sent, so a
 * day goes as midnight UTC and comes back as the day. Each call carries the person's own access
 * token. Nothing read is kept here.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import {
  vendorFailureOf,
  vendorLimitError,
  withVendorRetries,
} from "@core/ports/pacing";
import type { RepeatSafety } from "@core/ports/pacing";
import type { ConnectorAccess } from "@core/ports/connector";
import type { TaskItem, TasksPort } from "@core/ports/tasks";

const apiRoot = "https://tasks.googleapis.com/tasks/v1";
const callLimitMs = 10_000;
const defaultList = "@default";

const listSchema = z.looseObject({
  id: z.string().min(1),
  title: z.string().default(""),
  updated: z.string().optional(),
});

const taskSchema = z.looseObject({
  id: z.string().min(1),
  title: z.string().default(""),
  notes: z.string().optional(),
  status: z.string().default("needsAction"),
  due: z.string().optional(),
  completed: z.string().optional(),
  webViewLink: z.string().optional(),
  deleted: z.boolean().optional(),
});

/** A 429, a rate's 403 and a 5xx carry Google's reason as a closed code, and no word (GRL3). */
async function errorOf(response: Response, now: number) {
  const { status } = response;
  const failure = await vendorFailureOf(response, now);
  if (status === 401) {
    return new PortError(
      "connector.unauthorized",
      "The access token was refused."
    );
  }
  const limit = vendorLimitError(failure, "Google");
  if (limit) return limit;
  if (status === 403) {
    return new PortError(
      "connector.forbidden",
      "The account has not allowed this."
    );
  }
  if (status === 404 || status === 410) {
    return new PortError("connector.not_found", "Nothing by that id.");
  }
  return new PortError(
    "connector.status",
    `Google answered ${String(status)}.`
  );
}

const dayPattern = /^\d{4}-\d{2}-\d{2}$/u;

function taskOf(listId: string, task: z.infer<typeof taskSchema>): TaskItem {
  return {
    id: task.id,
    listId,
    title: task.title,
    notes: task.notes,
    due: task.due?.slice(0, 10),
    status: task.status === "completed" ? "done" : "open",
    completedAt: task.completed,
    url: task.webViewLink,
  };
}

export function createGoogleTasksPort(deps: AdapterDeps): TasksPort {
  /**
   * One request, tried again as `safety` allows (GRL2): reads, a task marked done or not and a
   * delete land once however often they run; a task added goes again only after a limit, or it
   * would be on their list twice.
   */
  async function call<T>(
    access: ConnectorAccess,
    path: string,
    ctl: Ctl,
    schema: z.ZodType<T>,
    init: {
      readonly method?: string;
      readonly body?: unknown;
      readonly safety?: RepeatSafety;
    } = {}
  ): Promise<T> {
    return withVendorRetries(() => callOnce(access, path, ctl, schema, init), {
      ctl,
      now: deps.now,
      safety: init.safety ?? "safe",
      policy: deps.vendorCalls,
    });
  }

  async function callOnce<T>(
    access: ConnectorAccess,
    path: string,
    ctl: Ctl,
    schema: z.ZodType<T>,
    init: { readonly method?: string; readonly body?: unknown }
  ): Promise<T> {
    const headers = new Headers({
      accept: "application/json",
      authorization: `Bearer ${access.accessToken}`,
    });
    if (init.body !== undefined)
      headers.set("content-type", "application/json");
    const response = await deps
      .fetch(`${apiRoot}${path}`, {
        method: init.method ?? "GET",
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("connector.unreachable", "Tasks did not answer.", {
          cause,
          retryable: true,
        });
      });
    if (!response.ok) throw await errorOf(response, deps.now());
    const text = await response.text();
    const parsed = schema.safeParse(text === "" ? undefined : JSON.parse(text));
    if (!parsed.success) {
      throw new PortError(
        "connector.unreadable",
        "Tasks' answer did not parse."
      );
    }
    return parsed.data;
  }

  const listPath = (listId: string | undefined) =>
    `/lists/${encodeURIComponent(listId ?? defaultList)}/tasks`;

  return {
    async lists(request, ctl) {
      const answer = await call(
        request.access,
        "/users/@me/lists?maxResults=100",
        ctl,
        z.looseObject({ items: z.array(listSchema).default([]) })
      );
      return answer.items.map((list) => ({
        id: list.id,
        title: list.title,
        updatedAt: list.updated,
      }));
    },
    async tasks(request, ctl) {
      const params = new URLSearchParams({
        maxResults: String(Math.min(Math.max(request.maxResults, 1), 100)),
        showCompleted: String(request.includeDone),
        showHidden: String(request.includeDone),
      });
      const answer = await call(
        request.access,
        `${listPath(request.listId)}?${params.toString()}`,
        ctl,
        z.looseObject({ items: z.array(taskSchema).default([]) })
      );
      return answer.items
        .filter((task) => task.deleted !== true)
        .map((task) => taskOf(request.listId ?? defaultList, task));
    },
    async add(request, ctl) {
      if (request.due !== undefined && !dayPattern.test(request.due)) {
        throw new PortError("connector.invalid", "A due day is YYYY-MM-DD.");
      }
      // JSON leaves out a field that is undefined, so an empty one never reaches Google.
      const body = {
        title: request.title,
        notes: request.notes,
        due:
          request.due === undefined
            ? undefined
            : `${request.due}T00:00:00.000Z`,
      };
      const task = await call(
        request.access,
        listPath(request.listId),
        ctl,
        taskSchema,
        { method: "POST", body, safety: "refused_only" }
      );
      return taskOf(request.listId ?? defaultList, task);
    },
    async setDone(request, ctl) {
      const task = await call(
        request.access,
        `${listPath(request.listId)}/${encodeURIComponent(request.taskId)}`,
        ctl,
        taskSchema,
        {
          method: "PATCH",
          body: request.done
            ? { status: "completed" }
            : { status: "needsAction", completed: null },
        }
      );
      return taskOf(request.listId ?? defaultList, task);
    },
    async remove(request, ctl) {
      await call(
        request.access,
        `${listPath(request.listId)}/${encodeURIComponent(request.taskId)}`,
        ctl,
        z.unknown(),
        { method: "DELETE" }
      );
    },
  };
}
