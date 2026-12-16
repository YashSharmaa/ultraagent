/**
 * The public status feed (decision MS8): what the later status page front end reads, and the
 * only thing it reads. Our own components, their state now from our own checks, 90 days of bars,
 * and the incidents of the last 14 days with their timelines. Nothing in it is about a person, no
 * vendor is named, and who posted an update is left out.
 */
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { componentNames } from "@core/status/copy";
import {
  componentState,
  statusComponentSchema,
  staleAfterMs,
  uptimeBars,
  uptimeDays,
} from "@core/status/model";
import type { ComponentState, StatusComponent } from "@core/status/model";
import { incidentStatusSchema } from "@core/status/model";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  recentStatusChecks,
  statusDaysSince,
  statusIncidentsSince,
} from "@db/services/status";

const dayMs = 24 * 60 * 60 * 1000;
/** A component whose checks stopped longer ago than this is no longer in service here. */
const listedForMs = dayMs;

/**
 * The overall state is the worst a listed component is. A component not checked recently ranks
 * above working, so the page never says everything works while a check has stopped, and below a
 * fault a fresh check has seen, which is still known now.
 */
const stateRank: Readonly<Record<ComponentState, number>> = {
  operational: 0,
  unknown: 1,
  degraded_performance: 2,
  partial_outage: 3,
  major_outage: 4,
};

const componentStateSchema = z.enum([
  "operational",
  "unknown",
  "degraded_performance",
  "partial_outage",
  "major_outage",
]);
const severitySchema = z.enum(["ok", "degraded", "partial", "down"]);
const isoTime = z.iso.datetime();

/**
 * The feed's whole shape, version 1 (MS8). The public page (`app/status/route.ts`) reads the feed
 * through this and nothing else, so what it can show is exactly what any origin can read here,
 * and a field added to the feed is not on the page until this says so.
 */
export const statusFeedSchema = z.strictObject({
  version: z.literal(1),
  name: z.string(),
  generatedAt: isoTime,
  state: componentStateSchema,
  components: z.array(
    z.strictObject({
      id: statusComponentSchema,
      name: z.string(),
      state: componentStateSchema,
      checkedAt: isoTime.nullable(),
      current: z.boolean(),
      uptime: z.number().min(0).max(100).nullable(),
      days: z
        .array(
          z.strictObject({
            day: z.iso.date(),
            uptime: z.number().min(0).max(100).nullable(),
            worst: severitySchema.nullable(),
          })
        )
        .length(uptimeDays),
    })
  ),
  incidents: z.array(
    z.strictObject({
      id: z.string(),
      status: incidentStatusSchema,
      impact: z.enum([
        "degraded_performance",
        "partial_outage",
        "major_outage",
      ]),
      components: z.array(statusComponentSchema),
      openedAt: isoTime,
      resolvedAt: isoTime.nullable(),
      updates: z.array(
        z.strictObject({
          at: isoTime,
          status: incidentStatusSchema,
          body: z.string(),
        })
      ),
    })
  ),
});
export type StatusFeed = z.infer<typeof statusFeedSchema>;

export async function statusFeed(now: number): Promise<StatusFeed> {
  const copy = controlPlane.copy.statusPage;
  const names = componentNames(copy);
  const [days, incidents] = await Promise.all([
    statusDaysSince(db, now - uptimeDays * dayMs),
    statusIncidentsSince(db, now - 14 * dayMs),
  ]);
  const components = (
    await Promise.all(
      statusComponentSchema.options.map(async (id) => {
        const checks = await recentStatusChecks(db, id, now - listedForMs);
        if (checks.length === 0) return [];
        const newest = checks[0];
        const bars = uptimeBars(days.get(id) ?? [], now);
        return [
          {
            id,
            name: names[id],
            state: componentState(checks, now),
            checkedAt:
              newest === undefined ? null : new Date(newest.at).toISOString(),
            current: newest !== undefined && now - newest.at <= staleAfterMs,
            uptime: bars.uptime,
            days: bars.bars,
          },
        ];
      })
    )
  ).flat();
  const worst = components.reduce<ComponentState>(
    (state, component) =>
      stateRank[component.state] > stateRank[state] ? component.state : state,
    "operational"
  );
  return {
    version: 1,
    name: fillName(controlPlane, "{{name}}"),
    generatedAt: new Date(now).toISOString(),
    state: worst,
    components,
    incidents: incidents.map((incident) => ({
      id: incident.id,
      status: incident.status,
      impact: incident.impact,
      components: incident.components.filter(
        (component): component is StatusComponent =>
          statusComponentSchema.safeParse(component).success
      ),
      openedAt: incident.openedAt.toISOString(),
      resolvedAt: incident.resolvedAt?.toISOString() ?? null,
      updates: incident.updates.map((update) => ({
        at: update.at.toISOString(),
        status: update.status,
        body: update.body,
      })),
    })),
  };
}
