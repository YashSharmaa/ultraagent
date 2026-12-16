import { notFound } from "next/navigation";
import { sanitizeAttributes } from "@core/telemetry/sanitize";
import { db } from "@db";
import { listAuditEventsForTrace } from "@db/services/audit/ledger";
import { traceOwner } from "@db/services/observability/traces";
import { readTraceTimeline } from "@db/services/telemetry";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@web/components/ui/table";
import { OperatorFrame } from "../../_components/frame";
import { NothingHere, ShownCode } from "../../_components/cells";
import { openOperatorView } from "../../_lib/view";

/** A column's name and what it holds, which goes on the page only through `ShownCode`. */
type Detail = readonly [name: string, value: string | null];

/**
 * One timeline, as `pnpm ctl trace` prints it. A span's attributes go back through the same
 * closed list and value check they were written through, so a row that somehow holds something
 * else does not get onto the screen.
 */
export default async function OperatorTracePage({
  params,
}: PageProps<"/ops/traces/[id]">) {
  const { id } = await params;
  if (!/^[a-f0-9]{32}$/u.test(id)) notFound();
  // Whose trace it is, read first, so the operator's read is on their own record (finding 255).
  const owner = await traceOwner(db, id);
  await openOperatorView("trace", id, { subject: owner });
  const [timeline, audit] = await Promise.all([
    readTraceTimeline(db, id),
    listAuditEventsForTrace(db, id),
  ]);
  const lines = [
    ...timeline.spans.map((span) => ({
      at: span.startedAt.getTime(),
      kind: "span",
      what: span.name,
      outcome: span.outcome,
      duration: `${String(Math.round(span.durationMs))} ms`,
      details: [
        ...Object.entries(sanitizeAttributes(span.attributes).clean).map(
          ([name, value]): Detail => [name, String(value)]
        ),
        ["error", span.errorTag],
      ] satisfies readonly Detail[],
    })),
    ...timeline.delivered.map((row) => ({
      at: row.at.getTime(),
      kind: "delivery",
      what: row.kind,
      outcome: row.outcome,
      duration: "",
      details: [
        ["channel", row.channel],
        ["adapter", row.adapter],
        ["message", row.providerMessageId],
        ["reason", row.reason],
      ] satisfies readonly Detail[],
    })),
    ...timeline.sources.map((row) => ({
      at: row.fetchedAt.getTime(),
      kind: "source",
      what: row.sourceKind,
      outcome: row.tainted === 1 ? "tainted" : "",
      duration: "",
      details: [
        ["ref", row.sourceRef],
        ["call", row.toolCallId],
      ] satisfies readonly Detail[],
    })),
    ...timeline.decisions.map((row) => ({
      at: row.createdAt.getTime(),
      kind: "decision",
      what: row.reason,
      outcome: row.outcome,
      duration: "",
      details: [
        ["market", row.market],
        ["port", row.port],
        ["adapter", row.adapter],
        ["rule", row.rule],
      ] satisfies readonly Detail[],
    })),
    ...audit.map((row) => ({
      at: row.at.getTime(),
      kind: "audit",
      what: row.type,
      outcome: row.decision ?? "",
      duration: "",
      details: [
        ["seq", String(row.seq)],
        ["reason", row.reasonCode],
      ] satisfies readonly Detail[],
    })),
  ].toSorted((left, right) => left.at - right.at);
  const first = lines[0]?.at ?? 0;
  return (
    <OperatorFrame current="traces" title={`Trace ${id}`}>
      <Table>
        <TableCaption>
          Times are from the first thing on record. This holds no words: a
          reference is a keyed hash.
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">After</TableHead>
            <TableHead scope="col">Kind</TableHead>
            <TableHead scope="col">What</TableHead>
            <TableHead scope="col">Outcome</TableHead>
            <TableHead scope="col">Took</TableHead>
            <TableHead scope="col">Details</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {lines.length === 0 ? (
            <NothingHere columns={6}>Nothing is on record.</NothingHere>
          ) : null}
          {lines.map((line, position) => (
            // By place and never by a value, because a key reaches the page too.
            // oxlint-disable-next-line react/no-array-index-key -- A timeline's rows do not move.
            <TableRow key={position}>
              <TableCell>+{line.at - first} ms</TableCell>
              <TableCell>{line.kind}</TableCell>
              <TableCell>
                <ShownCode value={line.what} />
              </TableCell>
              <TableCell>
                <ShownCode value={line.outcome} />
              </TableCell>
              <TableCell>{line.duration}</TableCell>
              <TableCell className="min-w-72 whitespace-normal">
                <ul className="flex flex-wrap gap-x-2">
                  {line.details.flatMap(([name, value]) =>
                    value === null ? (
                      []
                    ) : (
                      // Named by the column and never by its value: a key reaches the page too.
                      <li key={name}>
                        <span className="text-muted-foreground">{name}=</span>
                        <ShownCode value={value} />
                      </li>
                    )
                  )}
                </ul>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </OperatorFrame>
  );
}
