/**
 * One plain line in chat when something a person is using is down (decision MS11), so a reply
 * that is slow or fails is not met with silence. What they use is what a turn on their channel
 * goes through, replies, that channel and the models, and the browser when a job starts one. The
 * incident is one our status page has open, still being worked on: investigating or identified,
 * not monitoring, which means it has recovered. Its words are config's. Pure.
 */
import type { IncidentStatus, StatusComponent } from "./model";

/** What a turn on this channel goes through, in the order a line names them. */
export function componentsOfTurn(channel: string): readonly StatusComponent[] {
  if (channel === "telegram") return ["messaging", "telegram", "models"];
  if (channel === "imessage" || channel === "linq-imessage") {
    return ["messaging", "imessage", "models"];
  }
  return ["messaging", "models"];
}

export interface IncidentSeen {
  readonly id: string;
  readonly status: IncidentStatus;
  readonly components: readonly string[];
}

/** The open incident to tell them of, and the component of theirs it names first. */
export function incidentToTell(
  incidents: readonly IncidentSeen[],
  using: readonly StatusComponent[]
) {
  for (const incident of incidents) {
    if (
      incident.status !== "investigating" &&
      incident.status !== "identified"
    ) {
      continue;
    }
    const component = using.find((each) => incident.components.includes(each));
    if (component !== undefined) return { id: incident.id, component };
  }
  return undefined;
}

/** The line, in config's words, with the component's public name. */
export function incidentLine(template: string, componentName: string) {
  return template.replaceAll("{{component}}", componentName);
}
