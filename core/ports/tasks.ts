/**
 * The person's own to-do lists at a vendor: Google Tasks first (wave 9, 9E, decision WA6). Their
 * lists and tasks are read on demand, and a task is added, ticked off or deleted only on their
 * word. Nobody else sees their lists, so adding and ticking off are things they can undo; a
 * deletion is asked about with the task named. A task's words were written by them or by whatever
 * made it, so they reach a model as data.
 */
import type { Ctl } from "./common";
import type { ConnectorAccess } from "./connector";

export interface TaskList {
  readonly id: string;
  readonly title: string;
  /** RFC 3339. */
  readonly updatedAt: string | undefined;
}

export interface TaskItem {
  readonly id: string;
  readonly listId: string;
  readonly title: string;
  readonly notes: string | undefined;
  /** The day it is due, `YYYY-MM-DD`. A vendor that keeps no time of day keeps none here either. */
  readonly due: string | undefined;
  readonly status: "open" | "done";
  /** RFC 3339. */
  readonly completedAt: string | undefined;
  /** Where it opens, the vendor's own address, where the vendor gave one. */
  readonly url: string | undefined;
}

export interface TasksPort {
  lists(
    request: { readonly access: ConnectorAccess },
    ctl: Ctl
  ): Promise<readonly TaskList[]>;
  /** One list's tasks (their default list unless named), open ones unless `includeDone`. */
  tasks(
    request: {
      readonly access: ConnectorAccess;
      readonly listId: string | undefined;
      readonly includeDone: boolean;
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<readonly TaskItem[]>;
  add(
    request: {
      readonly access: ConnectorAccess;
      readonly listId: string | undefined;
      readonly title: string;
      readonly notes: string | undefined;
      /** `YYYY-MM-DD`. */
      readonly due: string | undefined;
    },
    ctl: Ctl
  ): Promise<TaskItem>;
  /** Ticked off, or open again. */
  setDone(
    request: {
      readonly access: ConnectorAccess;
      readonly listId: string | undefined;
      readonly taskId: string;
      readonly done: boolean;
    },
    ctl: Ctl
  ): Promise<TaskItem>;
  remove(
    request: {
      readonly access: ConnectorAccess;
      readonly listId: string | undefined;
      readonly taskId: string;
    },
    ctl: Ctl
  ): Promise<void>;
}
