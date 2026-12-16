import { readRunningPlane } from "@app/_lib/running-plane";
import { regimeTable } from "@config/regimes";
import { incidentClocks, whoMustBeTold } from "@core/compliance/incident";
import { ownEntry } from "@core/control-plane/decide";
import { db } from "@db";
import { listIncidents } from "@db/services/compliance";
import { Badge } from "@web/components/ui/badge";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@web/components/ui/table";
import { OperatorFrame } from "../_components/frame";
import { Instant, timeLeft } from "../_components/cells";
import { openOperatorView } from "../_lib/view";

/** `pnpm ctl incident open` refuses these in a note, so one here got in some other way. */
const namesSomeone = /\d[\d\s().-]{6,}\d|[^\s@]+@[^\s@]+\.[^\s@]+/u;

function shownNote(note: string) {
  return namesSomeone.test(note)
    ? "(Held back: it reads as if it names someone.)"
    : note;
}

/**
 * Every incident, and for an open one its clocks, read from the seeds each time. This lists and
 * sends nothing. Opening and closing one is `pnpm ctl incident`. Research readings for counsel.
 */
export default async function OperatorIncidentsPage() {
  const now = await openOperatorView("incidents");
  const [world, incidents] = await Promise.all([
    readRunningPlane(now),
    listIncidents(db),
  ]);
  return (
    <OperatorFrame
      current="incidents"
      note="Deadlines come from each regime's seed. Research readings for counsel, not legal advice, and nothing is sent from here."
      title="Incidents"
    >
      {incidents.length === 0 ? (
        <p className="type-supporting-body text-muted-foreground">
          No incidents on record.
        </p>
      ) : null}
      {incidents.map((incident) => {
        const clocks =
          incident.closedAt || incident.kind !== "breach"
            ? []
            : incidentClocks({
                regimes: regimeTable,
                markets: incident.markets.flatMap((id) => {
                  const market = ownEntry(world.plane.markets, id);
                  return market ? [{ id, regimes: market.regimes }] : [];
                }),
                noticedAt: incident.noticedAt.getTime(),
              });
        const people = whoMustBeTold(clocks);
        return (
          <section className="space-y-2" key={incident.id}>
            <h2 className="type-section-title flex flex-wrap items-center gap-2">
              <span>Markets {incident.markets.join(", ")}</span>
              <Badge variant={incident.closedAt ? "outline" : "destructive"}>
                {incident.closedAt ? "closed" : "open"}
              </Badge>
            </h2>
            <p className="type-supporting-body">
              {shownNote(incident.summary)}
            </p>
            <p className="type-caption text-muted-foreground">
              Noticed <Instant at={incident.noticedAt} />, opened by{" "}
              {shownNote(incident.openedBy)}.{" "}
              {incident.closedAt ? (
                <>
                  Closed <Instant at={incident.closedAt} />
                  {incident.closedReason
                    ? `: ${shownNote(incident.closedReason)}`
                    : "."}
                </>
              ) : null}
              {people.length > 0
                ? ` To think about telling: ${people.join("; ")}.`
                : ""}
            </p>
            {clocks.length > 0 ? (
              <Table>
                <TableCaption>
                  Soonest first, with those that give no number ahead of them.
                </TableCaption>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">Who</TableHead>
                    <TableHead scope="col">Deadline</TableHead>
                    <TableHead scope="col">Left</TableHead>
                    <TableHead scope="col">The seed&apos;s words</TableHead>
                    <TableHead scope="col">Obligation</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {clocks.map((clock) => (
                    <TableRow key={`${clock.obligation} ${clock.to}`}>
                      <TableCell className="whitespace-normal">
                        {clock.to}
                      </TableCell>
                      <TableCell>
                        {clock.deadlineAt === null ? (
                          "No number"
                        ) : (
                          <Instant at={clock.deadlineAt} />
                        )}
                      </TableCell>
                      <TableCell>
                        {clock.deadlineAt === null
                          ? "-"
                          : timeLeft(clock.deadlineAt, now)}
                      </TableCell>
                      <TableCell className="min-w-56 whitespace-normal">
                        {clock.words}
                      </TableCell>
                      <TableCell variant="code">{clock.obligation}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : null}
          </section>
        );
      })}
    </OperatorFrame>
  );
}
