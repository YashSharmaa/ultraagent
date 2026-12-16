/**
 * The doctor's origin check (decision RH8): every kind of link we send, whether it opens on a
 * phone from this deployment, and what goes in its place where it does not. `pnpm dev:telegram`
 * prints the same before the bot answers anyone. With `--public-url`, it also asks the address
 * from outside, route by route, the way a phone, a vendor and a preview fetcher would.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { fileStores } from "@config/settings";
import type { PublicOrigins } from "../../core/net/origin.ts";

/** Which of our addresses a kind of link needs. */
type Needs = keyof PublicOrigins;

interface LinkKind {
  readonly what: string;
  readonly needs: Needs;
  /** What a person gets in its place. */
  readonly otherwise: string;
}

/** Every link we send a person, from the reachability audit of 2026-11-09. */
export const linkKinds: readonly LinkKind[] = [
  {
    what: "pages and research pages",
    needs: "files",
    otherwise: "sent as pictures of the page, and a research result as its PDF",
  },
  {
    what: "share links",
    needs: "files",
    otherwise: "the shared view sent as pictures to forward",
  },
  {
    what: "a file too big for the chat",
    needs: "files",
    otherwise: "not sent, and they are told",
  },
  {
    what: "the live view",
    needs: "app",
    otherwise: "no link: the step waits for them on the site itself",
  },
  {
    what: "connect links (Google, Outlook, Slack, Notion)",
    needs: "connect",
    otherwise:
      "a line saying connecting needs a fixed address, and no link that would fail",
  },
  {
    what: "the data export and the deletion receipt",
    needs: "app",
    otherwise:
      "the export sent as its file, and the receipt kept until they ask for it in chat",
  },
  {
    what: "the iMessage webhook (Linq)",
    needs: "connect",
    otherwise: "nothing from iMessage reaches this run",
  },
  {
    what: "the memory page",
    needs: "web",
    otherwise: "a picture of it, with its copy as a file",
  },
  {
    what: "the /trust link in the first message, and the waitlist page",
    needs: "web",
    otherwise: "the sentence with the link is left out",
  },
  {
    what: "the vault",
    needs: "vault",
    otherwise:
      "a line saying it needs our own address, since what is typed there is a secret",
  },
];

export interface ReachFacts extends PublicOrigins {
  /** A quick tunnel: a new name on every start, so a link sent before a restart is dead after. */
  readonly linksDieOnRestart: boolean;
}

/** One line per kind of link: where it opens, or what goes in its place. */
export function reachLines(facts: ReachFacts) {
  const lines = linkKinds.map(({ what, needs, otherwise }) => {
    const at = facts[needs];
    return at === undefined
      ? `link.degraded: ${what}: ${otherwise}`
      : `link.opens: ${what}, at ${at}`;
  });
  if (facts.linksDieOnRestart && facts.app !== undefined) {
    lines.push(
      `link.dies_on_restart: ${facts.app} is a quick tunnel's name, new on every start, so every link sent before a restart stops opening. A named tunnel or the droplet edge keeps one name.`
    );
  }
  return lines;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** What a runtime says of a request that never got an answer. */
const networkErrorSchema = z.looseObject({
  code: z.string().optional(),
  message: z.string().optional(),
});

interface Probe {
  readonly name: string;
  readonly method: "GET" | "POST";
  readonly path: string;
  /**
   * What a good answer is. `guarded`: a page that stands behind a sign-in of its own, so an empty
   * 404 (closed, or its token unset) or a redirect to that sign-in.
   */
  readonly expect: "agent" | "web" | "refused" | "guarded";
  /** A miss here fails the doctor. Others are named and do not. */
  readonly required: boolean;
}

/** Whether an answer sends a browser on to the page's own sign-in (`/ops` to `/ops/login`). */
function sendsToSignIn(answer: Response, probe: Probe) {
  const location = answer.headers.get("location") ?? "";
  return (
    answer.status >= 300 &&
    answer.status < 400 &&
    pathOfLocation(location) === `${probe.path}/login`
  );
}

function pathOfLocation(location: string) {
  try {
    return new URL(location, "http://probe.invalid").pathname;
  } catch {
    return "";
  }
}

/** Whether an answer is the ingress's own empty 404, rather than a page of ours. */
function isEmptyRefusal(answer: Response, body: string) {
  return answer.status === 404 && body.length === 0;
}

/**
 * Ask the public address what each kind of route answers, from outside. A route of ours passes
 * when the agent or the web app answers it, even with a "gone" page, and the routes nobody
 * outside may reach pass when they are refused.
 */
export async function probeReach(origin: string, fetcher: Fetch) {
  const token = randomBytes(32).toString("base64url");
  const probes: readonly Probe[] = [
    {
      name: "the agent",
      method: "GET",
      path: "/eve/v1/health",
      expect: "agent",
      required: true,
    },
    {
      name: "a page or file link",
      method: "GET",
      path: `/files/${token}`,
      expect: "agent",
      required: true,
    },
    {
      name: "a connect link",
      method: "GET",
      path: `/connect/link/${token}`,
      expect: "agent",
      required: true,
    },
    {
      name: "Google's return, with its query",
      method: "GET",
      path: "/connect/google/callback?state=doctor-probe&code=doctor-probe",
      expect: "agent",
      required: true,
    },
    // The route the ingress once missed, so nothing picked on a phone came back (DX3).
    {
      name: "the Drive Picker's return",
      method: "GET",
      path: `${fileStores.pickerPath}?state=doctor-probe`,
      expect: "agent",
      required: true,
    },
    {
      name: "the web app's /trust",
      method: "GET",
      path: "/trust",
      expect: "web",
      required: false,
    },
    {
      name: "the vault",
      method: "GET",
      path: "/vault",
      expect: "web",
      required: false,
    },
    {
      name: "the operator console",
      method: "GET",
      path: "/ops",
      expect: "guarded",
      required: false,
    },
    {
      name: "the sweep",
      method: "POST",
      path: "/internal/messaging/sweep",
      expect: "refused",
      required: true,
    },
    {
      name: "the framework's own routes",
      method: "GET",
      path: "/eve/v1/info",
      expect: "refused",
      required: true,
    },
  ];
  const results = await Promise.all(
    probes.map(async (probe) => {
      try {
        const answer = await fetcher(`${origin}${probe.path}`, {
          method: probe.method,
          redirect: "manual",
          signal: AbortSignal.timeout(10_000),
        });
        const body = await answer.text();
        const refused = isEmptyRefusal(answer, body) || answer.status === 404;
        const ok =
          probe.expect === "refused"
            ? refused
            : probe.expect === "guarded"
              ? isEmptyRefusal(answer, body) || sendsToSignIn(answer, probe)
              : !isEmptyRefusal(answer, body) && answer.status < 500;
        return { probe, ok, status: answer.status, code: undefined };
      } catch (cause) {
        // What the network said, such as ECONNREFUSED, where the runtime gives it.
        const inner: unknown =
          cause instanceof Error ? (cause.cause ?? cause) : cause;
        const read = networkErrorSchema.safeParse(inner).data;
        const message =
          read?.message === undefined || read.message === ""
            ? undefined
            : read.message;
        const code = read?.code ?? message ?? "error";
        return { probe, ok: false, status: undefined, code };
      }
    })
  );
  const lines = results.map(({ probe, ok, status, code }) => {
    const said =
      status === undefined
        ? `no answer (${code})`
        : `answered ${String(status)}`;
    if (probe.expect === "guarded") {
      return ok
        ? `reach.guarded: ${probe.name} needs its own sign-in`
        : `reach.open: ${probe.name} ${said} from outside, and should need its own sign-in`;
    }
    if (probe.expect === "refused") {
      return ok
        ? `reach.refused: ${probe.name} is refused from outside`
        : `reach.open: ${probe.name} ${said} from outside, and should be refused`;
    }
    return ok
      ? `reach.ok: ${probe.name} opens from outside`
      : `reach.missing: ${probe.name} ${said} from outside`;
  });
  const untouched = await probeUntouched(origin, fetcher, token);
  return {
    lines: [...lines, ...untouched.lines],
    failed:
      results.some(({ probe, ok }) => probe.required && !ok) ||
      untouched.failed,
  };
}

/**
 * What a network edge adds to a page it was let rewrite (the site audit of 2026-11-28, LND11): its
 * analytics script, the address it posts to, and its e-mail rewriting with the script that undoes
 * it. Any of these in a page of ours means something between us and the browser changed it.
 */
const edgeMarks = [
  "cloudflareinsights",
  "/cdn-cgi/",
  "email-protection",
  "__cf_email__",
] as const;

/** Whether a Cache-Control value tells everything between to leave the body as it is. */
function saysNoTransform(value: string | null) {
  return /(?:^|,)\s*no-transform\s*(?:,|$)/iu.test(value ?? "");
}

/**
 * Ask for the app's public pages as a browser does, an HTML page and not whatever a plain fetch
 * gets, and fail on any page that comes back changed by something in front of us, or that does
 * not say no-transform, which is what keeps it from being changed (LND11).
 */
async function probeUntouched(origin: string, fetcher: Fetch, token: string) {
  const pages = [
    ["the public record", "/trust"],
    ["the privacy policy", "/trust/privacy"],
    ["the terms", "/trust/terms"],
    ["the waitlist", "/waitlist"],
    ["a page that does not exist", `/doctor-probe-${token.slice(0, 12)}`],
  ] as const;
  const results = await Promise.all(
    pages.map(async ([name, path]) => {
      try {
        const answer = await fetcher(`${origin}${path}`, {
          method: "GET",
          redirect: "manual",
          headers: {
            accept:
              "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "user-agent": "Mozilla/5.0 (compatible; doctor)",
          },
          signal: AbortSignal.timeout(10_000),
        });
        const body = await answer.text();
        const added = edgeMarks.filter((mark) => body.includes(mark));
        const kept = saysNoTransform(answer.headers.get("cache-control"));
        return { name, added, kept, status: answer.status, code: undefined };
      } catch (cause) {
        const inner: unknown =
          cause instanceof Error ? (cause.cause ?? cause) : cause;
        const read = networkErrorSchema.safeParse(inner).data;
        return {
          name,
          added: [],
          kept: false,
          status: undefined,
          code: read?.code ?? read?.message ?? "error",
        };
      }
    })
  );
  const lines = results.map(({ name, added, kept, status, code }) => {
    if (status === undefined) {
      return `reach.untouched_unknown: ${name} gave no answer (${code}) from outside`;
    }
    if (added.length > 0) {
      return `reach.rewritten: ${name} reaches a browser with ${added.join(", ")} added by something in front of us`;
    }
    return kept
      ? `reach.untouched: ${name} reaches a browser as we sent it`
      : `reach.transformable: ${name} does not say no-transform, so an edge in front may rewrite it`;
  });
  return {
    lines,
    failed: results.some(
      ({ added, kept, status }) =>
        status === undefined || added.length > 0 || !kept
    ),
  };
}
