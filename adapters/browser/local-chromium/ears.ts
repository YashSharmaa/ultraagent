/**
 * The hear channel (wave 3c L): what each page of one browser sends and logs, in a ring held in
 * this process's memory for as long as the browser lives, and nowhere else. It is never stored,
 * logged, traced or sent: an action takes a mark before it acts and is handed only what came after
 * it, as method, host, kind, status and role. The ring holds the path without its query, and only
 * to decide the role (`heardRoleOf`: telemetry, or a GraphQL-style endpoint that answers 200 with
 * errors in the body); the path itself never crosses the port. A console line's words are the
 * page's own and are only counted.
 *
 * The idea is a reference coding harness's ears (rings of network and console events since a
 * mark); nothing is copied. Listening starts when a page is
 * adopted, so a request a press sets off at once is not missed.
 */
import type { ConsoleMessage, Page, Request, Response } from "playwright-core";
import { heardRoleOf } from "@core/ports/browser";
import type { Heard, HeardRequest } from "@core/ports/browser";

/** What the ring holds at most. The oldest go first. */
const ringSize = 2000;

type Kind = HeardRequest["kind"];

interface Entry {
  readonly seq: number;
  readonly method: string;
  readonly host: string;
  /** The path without its query, held in this ring only. */
  readonly path: string;
  readonly kind: Kind;
  /** A load of the tab's own top document: a navigation on its way. */
  readonly top: boolean;
  status: number | undefined;
  failed: boolean;
}

interface Logged {
  readonly seq: number;
  readonly kind: "console" | "page";
}

function kindOf(request: Request): Kind {
  const type = request.resourceType();
  if (type === "document") return "document";
  return type === "fetch" || type === "xhr" ? "fetch" : "other";
}

function placeOf(request: Request) {
  try {
    const url = new URL(request.url());
    return { host: url.hostname, path: url.pathname };
  } catch {
    return { host: "", path: "" };
  }
}

const reads: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

export function newEars() {
  let seq = 0;
  const requests: Entry[] = [];
  const logged: Logged[] = [];
  const open = new WeakMap<Request, Entry>();
  const keep = <T>(ring: T[], item: T) => {
    ring.push(item);
    if (ring.length > ringSize) ring.shift();
  };

  return {
    /** Start hearing a page. Called once for each tab the browser adopts. */
    listen(page: Page) {
      page.on("request", (request: Request) => {
        seq += 1;
        const { host, path } = placeOf(request);
        const entry: Entry = {
          seq,
          method: request.method().toUpperCase(),
          host,
          path,
          kind: kindOf(request),
          top:
            request.isNavigationRequest() &&
            request.frame() === page.mainFrame(),
          status: undefined,
          failed: false,
        };
        open.set(request, entry);
        keep(requests, entry);
      });
      page.on("response", (response: Response) => {
        const entry = open.get(response.request());
        if (entry) entry.status = response.status();
      });
      page.on("requestfailed", (request: Request) => {
        const entry = open.get(request);
        if (entry) entry.failed = true;
      });
      page.on("console", (message: ConsoleMessage) => {
        if (message.type() !== "error") return;
        seq += 1;
        keep(logged, { seq, kind: "console" });
      });
      page.on("pageerror", () => {
        seq += 1;
        keep(logged, { seq, kind: "page" });
      });
    },

    /** A mark: everything heard after it is what the next action set off, or happened beside it. */
    mark() {
      return seq;
    },

    /** What came after the mark, without any path, query or words: a role stands for the path. */
    since(mark: number): Heard {
      const after = requests.filter((entry) => entry.seq > mark);
      const errors = logged.filter((entry) => entry.seq > mark);
      return {
        requests: after.map((entry): HeardRequest => ({
          method: entry.method,
          host: entry.host,
          kind: entry.kind,
          status: entry.status,
          failed: entry.failed ? true : undefined,
          role: heardRoleOf(entry.path),
        })),
        consoleErrors: errors.filter(({ kind }) => kind === "console").length,
        pageErrors: errors.filter(({ kind }) => kind === "page").length,
      };
    },

    /** A write sent after the mark that has had no answer yet: a form post or a script's save. */
    writeOut(mark: number) {
      return requests.some(
        (entry) =>
          entry.seq > mark &&
          entry.kind !== "other" &&
          !reads.has(entry.method) &&
          heardRoleOf(entry.path) !== "telemetry" &&
          entry.status === undefined &&
          !entry.failed
      );
    },

    /**
     * A load of the top document sent after the mark: `out` while it has no answer, `answered`
     * once it has one that will be shown (not a 204 or 205, which leave the page as it is).
     */
    navigation(mark: number): "out" | "answered" | undefined {
      const loads = requests.filter(
        (entry) => entry.seq > mark && entry.top && !entry.failed
      );
      if (loads.some((entry) => entry.status === undefined)) return "out";
      return loads.some((entry) => entry.status !== 204 && entry.status !== 205)
        ? "answered"
        : undefined;
    },
  };
}

export type Ears = ReturnType<typeof newEars>;
