/**
 * What a Google tool hands a model. Mail, calendar invites and contact notes are written by
 * other people, so all of it goes through the same choke point as a web page, a card number in
 * it is taken out, and the session counts as having read something nobody here wrote. See
 * docs/architecture.md section 8.
 */
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { scanForCards } from "@core/safety/card-guard";
import { cutKeepingHold } from "@core/content-screen/screen";
import { connectorReadSource, withListedWhole } from "@core/compute/work-out";
import { asUntrustedData, untrustedFields } from "@core/safety/untrusted";
import { noteConnectorRead, noteIfSmuggled } from "@agent/lib/messaging/taint";
import type { ConnectorReadFields } from "@agent/lib/messaging/taint";
import { screenedJson } from "@agent/lib/messaging/screen";
import type { ScreenSource } from "@core/ports/content-screen";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { scheduledRunIdentity } from "@agent/lib/schedules/identity";
import { noteScheduledRunTool } from "@db/services/scheduled-agent-run-reads";

/** A read handed over as one object, which a worker's evidence id can go beside. */
const readRecord = z.record(z.string(), z.json());

/** Mail is screened as mail; every other connector's rows as a tool's result (WGD1). */
function sourceOfTool(toolName: string | undefined): ScreenSource {
  return toolName !== undefined && /mail|outlook|inbox|repl/iu.test(toolName)
    ? "email"
    : "tool_result";
}

function cleaned(text: string) {
  return scanForCards(asUntrustedData(text)).scrubbed;
}

/**
 * `read` is what a Google call handed back, as the JSON it is by the time a model reads it, and
 * `fields` is what the code that made the call can say for certain about it.
 */
export async function asConnectorRead(
  ctx: Pick<ToolContext, "session"> & Partial<Pick<ToolContext, "toolName">>,
  read: string,
  fields?: ConnectorReadFields,
  /**
   * The paths of the lists in it our own code knows are whole (fd-close, OWN196): a mail search
   * with no next page and every message read. Kept beside the read on its record, as the only
   * proof a count of one is a count of all of it; left out, none is.
   */
  whole: readonly string[] = []
) {
  const cleanedRead = untrustedFields(
    z.json().parse(JSON.parse(read)),
    cleaned
  );
  // The content screen reads each item of a list alone (SCI1): one that gives an assistant orders is
  // held back whole, named by its sender's site, and the session's commits ask from here on (WGD1).
  // A held item stays a row by the ids this read issued, with none of its words (SXS3-11). Off, it
  // is the read as before.
  const { value: shown, read: screened } = await screenedJson(
    ctx,
    cleanedRead,
    sourceOfTool(ctx.toolName),
    fields?.senders,
    fields?.issued
  );
  noteIfSmuggled(ctx.session.auth, read, "connector");
  await noteConnectorRead(ctx.session.auth, JSON.stringify(shown), fields);
  // A routine's run notes which connector it read through, so a disconnect finds it (F49).
  const run = scheduledRunIdentity(ctx.session.auth);
  if (run) await noteScheduledRunTool(run.runId, ctx.toolName ?? "*");
  // A worker's read goes on its record, so its claims and its items are held to it (8A, CH9), as
  // something read (SXS3-13): a fact from their own mail can stand, where a `tool_result` never could.
  // Its source stays `connector_read`, which a disconnect deletes by.
  const evidenceId = await recordEvidence(ctx, {
    kind: "connector",
    source: connectorReadSource,
    // An item the screen held keeps its notice through the cut (TF25). Our own word on which of its
    // lists are whole goes beside it, any such key a vendor wrote taken out first (OWN196).
    text: cutKeepingHold(JSON.stringify(withListedWhole(shown, whole)), 20_000),
  });
  const record = readRecord.safeParse(shown);
  const screen = screened.note === undefined ? {} : { screen: screened.note };
  if (evidenceId === undefined) {
    return record.success ? { ...record.data, ...screen } : shown;
  }
  return record.success
    ? { ...record.data, ...screen, evidence_id: evidenceId }
    : shown;
}
