import Link from "next/link";
import { auditEventTypes, isAuditEventType } from "@core/audit/events";
import { db } from "@db";
import { auditEvents } from "@db/schema/audit";
import {
  consoleRowLimit,
  searchAuditEvents,
} from "@db/services/operator-console";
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
import { Instant, NothingHere, ShownCode } from "../_components/cells";
import { Filters } from "../_components/filters";
import { queryCode, queryText } from "../_lib/query";
import { openOperatorView } from "../_lib/view";

const actorKinds = auditEvents.actorKind.enumValues;

function dateFrom(raw: string | undefined) {
  if (raw === undefined) return undefined;
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? undefined : new Date(parsed);
}

/**
 * Searching the audit ledger. Its columns are codes and keyed hashes by a check in the database,
 * and a detail row stays sealed, so nothing here can say what anyone wrote or paid. This view
 * is itself a row on the ledger, as you will see at the top of the list.
 */
export default async function OperatorAuditPage({
  searchParams,
}: PageProps<"/ops/audit">) {
  await openOperatorView("audit");
  const params = await searchParams;
  const givenType = queryText(params.type);
  const type =
    givenType !== undefined && isAuditEventType(givenType)
      ? givenType
      : undefined;
  const market = queryCode(params.market);
  const traceId = queryCode(params.trace);
  const reasonCode = queryCode(params.reason);
  const givenActor = queryText(params.actor);
  const actorKind = actorKinds.find((kind) => kind === givenActor);
  const givenSince = queryText(params.since);
  const givenUntil = queryText(params.until);
  const rows = await searchAuditEvents(db, {
    type,
    market,
    traceId,
    reasonCode,
    actorKind,
    since: dateFrom(givenSince),
    until: dateFrom(givenUntil),
  });
  return (
    <OperatorFrame
      current="audit"
      note="The hash chain itself is checked by pnpm ctl audit verify."
      title="Audit ledger"
    >
      <Filters
        fields={[
          {
            name: "type",
            label: "Type",
            value: type,
            options: auditEventTypes,
          },
          { name: "market", label: "Market", value: market },
          {
            name: "actor",
            label: "Actor",
            value: actorKind,
            options: actorKinds,
          },
          { name: "trace", label: "Trace id", value: traceId },
          { name: "reason", label: "Reason", value: reasonCode },
          {
            name: "since",
            label: "Since",
            value: givenSince,
            hint: "2026-11-01",
          },
          {
            name: "until",
            label: "Until",
            value: givenUntil,
            hint: "2026-11-30",
          },
        ]}
      />
      <Table>
        <TableCaption>
          The newest {consoleRowLimit} at most, newest first.
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">At</TableHead>
            <TableHead scope="col">Type</TableHead>
            <TableHead scope="col">Actor</TableHead>
            <TableHead scope="col">Subject</TableHead>
            <TableHead scope="col">Target</TableHead>
            <TableHead scope="col">Market</TableHead>
            <TableHead scope="col">Channel</TableHead>
            <TableHead scope="col">Adapter</TableHead>
            <TableHead scope="col">Decision</TableHead>
            <TableHead scope="col">Reason</TableHead>
            <TableHead scope="col">Trace</TableHead>
            <TableHead scope="col">Chain</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <NothingHere columns={12}>Nothing matches.</NothingHere>
          ) : null}
          {rows.map((row) => (
            <TableRow key={row.id}>
              <TableCell>
                <Instant at={row.at} />
              </TableCell>
              <TableCell>
                <ShownCode value={row.type} />
              </TableCell>
              <TableCell>
                {row.actorKind}{" "}
                {row.actorRef ? (
                  <span className="type-compact-code text-muted-foreground">
                    {row.actorRef.slice(0, 10)}
                  </span>
                ) : null}
              </TableCell>
              <TableCell>
                {row.subjectRef ? (
                  <span className="type-compact-code">
                    {row.subjectRef.slice(0, 10)}
                  </span>
                ) : (
                  "-"
                )}
              </TableCell>
              <TableCell>
                {row.targetKind ? <ShownCode value={row.targetKind} /> : "-"}
              </TableCell>
              <TableCell>
                <ShownCode value={row.market} />
              </TableCell>
              <TableCell>
                <ShownCode value={row.channel} />
              </TableCell>
              <TableCell>
                <ShownCode value={row.adapter} />
              </TableCell>
              <TableCell>
                <ShownCode value={row.decision} />
              </TableCell>
              <TableCell>
                <ShownCode value={row.reasonCode} />
              </TableCell>
              <TableCell>
                {row.traceId && /^[a-f0-9]{32}$/u.test(row.traceId) ? (
                  <Link
                    className="type-compact-code underline underline-offset-3"
                    href={`/ops/traces/${row.traceId}`}
                    prefetch={false}
                  >
                    {row.traceId.slice(0, 12)}
                  </Link>
                ) : (
                  "-"
                )}
              </TableCell>
              <TableCell>
                <span className="type-compact-code">
                  {row.tier} {row.seq}
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </OperatorFrame>
  );
}
