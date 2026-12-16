import Link from "next/link";
import { redirect } from "next/navigation";
import { db } from "@db";
import { listRecentTraces } from "@db/services/operator-console";
import { findTraceId } from "@db/services/telemetry";
import { Alert, AlertDescription } from "@web/components/ui/alert";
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
import { Instant, NothingHere } from "../../_components/cells";
import { Filters } from "../../_components/filters";
import { queryText } from "../../_lib/query";
import { openOperatorView } from "../../_lib/view";

/** Finds a trace from whatever someone has: its id, a turn key or a provider's message id. */
export default async function OperatorTracesPage({
  searchParams,
}: PageProps<"/ops/traces">) {
  await openOperatorView("traces");
  const reference = queryText((await searchParams).reference)?.slice(0, 200);
  if (reference !== undefined && /^[a-f0-9]{32}$/u.test(reference)) {
    redirect(`/ops/traces/${reference}`);
  }
  const found =
    reference === undefined ? undefined : await findTraceId(db, reference);
  if (found) redirect(`/ops/traces/${found}`);
  // A trace id is 32 hex characters, and anything else in that column does not get shown.
  const recent = (await listRecentTraces(db)).filter(({ traceId }) =>
    /^[a-f0-9]{32}$/u.test(traceId)
  );
  return (
    <OperatorFrame
      current="traces"
      note="One trace per inbound message, from the webhook to what was delivered. It holds no words."
      title="Traces"
    >
      <Filters
        fields={[
          {
            name: "reference",
            label: "Trace, turn or message id",
            value: reference,
          },
        ]}
      />
      {reference === undefined ? null : (
        <Alert>
          <AlertDescription>Nothing is on record for that.</AlertDescription>
        </Alert>
      )}
      <Table>
        <TableCaption>The newest 50.</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Trace</TableHead>
            <TableHead scope="col">Started</TableHead>
            <TableHead scope="col">Spans</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {recent.length === 0 ? (
            <NothingHere columns={3}>No traces on record.</NothingHere>
          ) : null}
          {recent.map((trace) => (
            <TableRow key={trace.traceId}>
              <TableCell>
                <Link
                  className="type-compact-code underline underline-offset-3"
                  href={`/ops/traces/${trace.traceId}`}
                  prefetch={false}
                >
                  {trace.traceId}
                </Link>
              </TableCell>
              <TableCell>
                <Instant at={trace.startedAt} />
              </TableCell>
              <TableCell>{trace.spans}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </OperatorFrame>
  );
}
