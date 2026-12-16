/**
 * `pnpm ctl status`: our own status page from the operator's side (decisions MS4 to MS7). It shows
 * each component's last check and the open incidents, lets a person post an update, open or
 * resolve one, and puts a founder's address on the alert list, which still confirms by a link in
 * its mail before anything is sent. It sends nothing itself: the status job does, once a minute.
 */
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { ControlPlane } from "@core/control-plane/types";
import {
  componentState,
  incidentStatusSchema,
  statusComponentSchema,
} from "@core/status/model";
import type { StatusComponent } from "@core/status/model";
import { fillName } from "@core/turn/entry";
import type { ControlPlaneDatabase } from "@db/services/control-plane";
import { consentWordingDigest } from "@db/services/waitlist";
import {
  moveStatusIncident,
  openStatusIncident,
  recentStatusChecks,
  removeStatusEmail,
  requestStatusEmails,
  statusIncidentsSince,
  statusListCounts,
  typedEmail,
} from "@db/services/status";
import { RefusedError, refusedIfUnreachable, UsageError } from "./errors";

export const statusUsage = `  status                            Each component's last check and the open incidents
  status open --components <a,b> --summary "..."   Open an incident as investigating
  status update <id> [--status <s>] --summary "..." Post an update (identified, monitoring)
  status resolve <id> --summary "..."              Resolve an incident
  status alerts add|remove <email>  The founders' alert list. Each address confirms by email first`;

export interface StatusContext<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> {
  readonly file: ControlPlane;
  readonly database?: ControlPlaneDatabase<TQuery, TSchema> | undefined;
  readonly readEnv: (name: string) => string | undefined;
  readonly actor: string;
  readonly now: () => number;
  print(line: string): void;
}

function needsDatabase<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: StatusContext<TQuery, TSchema>) {
  if (!context.database) {
    throw new RefusedError(
      "No database is configured, so nothing can be read. Set DATABASE_URL."
    );
  }
  return context.database;
}

function words(summary: string | undefined) {
  const said = summary?.trim();
  if (!said) {
    throw new UsageError("This needs --summary, in plain words for the page.");
  }
  if (said.length > 2000)
    throw new UsageError("--summary is over 2,000 characters.");
  return said;
}

function componentsOf(raw: string | undefined): readonly StatusComponent[] {
  const named = (raw ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (named.length === 0) {
    throw new UsageError(
      `Name the components with --components, from: ${statusComponentSchema.options.join(", ")}.`
    );
  }
  return named.map((part) => {
    const parsed = statusComponentSchema.safeParse(part);
    if (!parsed.success) {
      throw new UsageError(
        `"${part}" is not a component. They are: ${statusComponentSchema.options.join(", ")}.`
      );
    }
    return parsed.data;
  });
}

export async function runStatus<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: StatusContext<TQuery, TSchema>,
  action: string | undefined,
  options: {
    readonly id: string | undefined;
    readonly third: string | undefined;
    readonly components: string | undefined;
    readonly status: string | undefined;
    readonly summary: string | undefined;
    readonly json: boolean;
  }
) {
  const database = needsDatabase(context);
  const now = context.now();
  const by = `operator:${context.actor}`;
  switch (action) {
    case undefined:
    case "list": {
      const components = await refusedIfUnreachable(
        Promise.all(
          statusComponentSchema.options.map(async (component) => {
            const checks = await recentStatusChecks(
              database,
              component,
              now - 60 * 60 * 1000
            );
            return {
              component,
              state:
                checks.length === 0
                  ? "not_checked"
                  : componentState(checks, now),
              last: checks[0],
            };
          })
        )
      );
      const incidents = (
        await refusedIfUnreachable(statusIncidentsSince(database, now))
      ).filter((incident) => incident.status !== "resolved");
      const lists = await refusedIfUnreachable(statusListCounts(database));
      if (options.json) {
        context.print(
          JSON.stringify({ components, incidents, lists }, null, 2)
        );
        return;
      }
      for (const { component, state, last } of components) {
        context.print(
          `${component}: ${state}${last ? ` (last check ${new Date(last.at).toISOString()}: ${last.severity}, ${last.code})` : ""}`
        );
      }
      context.print(
        incidents.length === 0
          ? "No open incidents."
          : `${String(incidents.length)} open:`
      );
      for (const incident of incidents) {
        context.print(
          `  ${incident.id} ${incident.status} ${incident.components.join(",")} ${incident.automatic ? "opened by our checks" : "opened by a person"} at ${incident.openedAt.toISOString()}`
        );
      }
      for (const list of lists) {
        context.print(
          `${list.list} list: ${String(list.confirmed)} confirmed, ${String(list.waiting)} waiting to confirm`
        );
      }
      return;
    }
    case "open": {
      const components = componentsOf(options.components);
      const opened = await refusedIfUnreachable(
        openStatusIncident(database, {
          components,
          impact: "partial_outage",
          automatic: false,
          body: words(options.summary),
          by,
          at: now,
        })
      );
      context.print(`incident ${opened.id}: open, investigating.`);
      return;
    }
    case "update":
    case "resolve": {
      if (!options.id)
        throw new UsageError(`status ${action} needs an incident id.`);
      const to =
        action === "resolve"
          ? "resolved"
          : incidentStatusSchema.safeParse(options.status ?? "").data;
      const current = (
        await refusedIfUnreachable(statusIncidentsSince(database, now))
      ).find((incident) => incident.id === options.id);
      if (!current || current.status === "resolved") {
        throw new RefusedError("No open incident has that id.");
      }
      const moved = await refusedIfUnreachable(
        moveStatusIncident(database, {
          id: options.id,
          to: to ?? current.status,
          body: words(options.summary),
          by,
          at: now,
        })
      );
      if (!moved) throw new RefusedError("No open incident has that id.");
      context.print(
        `incident ${options.id}: ${to ?? current.status}, update posted.`
      );
      return;
    }
    case "alerts": {
      const email = typedEmail(options.third ?? null);
      if (options.id !== "add" && options.id !== "remove") {
        throw new UsageError(
          "status alerts takes add or remove, then an address."
        );
      }
      if (!email) throw new UsageError("That is not an email address.");
      if (options.id === "remove") {
        await refusedIfUnreachable(
          removeStatusEmail(database, { email, list: "operators" })
        );
        context.print("If it was on the alert list, it is not now.");
        return;
      }
      const key = context.readEnv("SECRET_ENCRYPTION_KEY");
      if (!key) {
        throw new RefusedError(
          "SECRET_ENCRYPTION_KEY is not set, so no address can be sealed."
        );
      }
      await refusedIfUnreachable(
        requestStatusEmails(database, {
          email,
          list: "operators",
          consentWording: consentWordingDigest(
            fillName(context.file, context.file.copy.statusPage.consent)
          ),
          secretEncryptionKey: key,
          now,
        })
      );
      context.print(
        "Added to the alert list. A link goes to that address on the next minute's run, and nothing else goes until it is pressed."
      );
      return;
    }
    default:
      throw new UsageError(
        "status takes list, open, update <id>, resolve <id> or alerts add|remove <email>."
      );
  }
}
