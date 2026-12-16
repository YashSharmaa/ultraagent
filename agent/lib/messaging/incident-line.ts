/**
 * The incident line in a person's chat (decision MS11). When our own status page has an incident
 * open on something their turn goes through, they hear one plain line, once per incident, rather
 * than waiting on silence. Open incidents are read at most every 30 seconds in a process, since
 * this runs on every turn and the line is a courtesy: a replica that has not read them yet says it
 * on the next turn. It never holds a turn up, and nothing it fails at reaches the person.
 */
import { productionComposition } from "@compose/production";
import type { ConversationRef } from "@core/ports/channel";
import { componentNames } from "@core/status/copy";
import {
  componentsOfTurn,
  incidentLine,
  incidentToTell,
} from "@core/status/in-chat";
import type { IncidentSeen } from "@core/status/in-chat";
import type { StatusComponent } from "@core/status/model";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { statusIncidentsSince } from "@db/services/status";
import { sendOwed } from "./delivery";
import { logFailure } from "./trace";

const freshMs = 30_000;

let cached:
  | {
      readonly at: number;
      readonly incidents: Promise<readonly IncidentSeen[]>;
    }
  | undefined;

/** The incidents open now, read again once what was read is 30 seconds old. */
function openIncidents(now: number) {
  if (cached && now - cached.at < freshMs) return cached.incidents;
  const incidents = statusIncidentsSince(db, now).then((rows) =>
    rows.map((row) => ({
      id: row.id,
      status: row.status,
      components: row.components,
    }))
  );
  const reading = { at: now, incidents };
  cached = reading;
  // A read that failed is not kept, so the next turn reads again.
  incidents.catch(() => {
    if (cached === reading) cached = undefined;
  });
  return incidents;
}

export async function tellOfIncident(input: {
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly subjectHash: string;
  readonly turnKey?: string | undefined;
  /** What this is about to use. Left out, what a turn on their channel goes through. */
  readonly using?: readonly StatusComponent[] | undefined;
}) {
  try {
    const found = incidentToTell(
      await openIncidents(Date.now()),
      input.using ?? componentsOfTurn(input.conversation.channel)
    );
    if (!found) return;
    const { plane } = await productionComposition.source.effective();
    const copy = plane.copy.statusPage;
    const text = fillName(
      plane,
      incidentLine(copy.inChat, componentNames(copy)[found.component])
    );
    await sendOwed({
      conversationId: input.conversationId,
      conversation: input.conversation,
      market: input.market,
      subjectHash: input.subjectHash,
      // Once per incident in a conversation, whichever turn or job comes to it first.
      key: `incident:${found.id}`,
      turnKey: input.turnKey,
      body: text,
      bubbles: [text],
    });
  } catch (cause) {
    logFailure("incident line", cause);
  }
}
