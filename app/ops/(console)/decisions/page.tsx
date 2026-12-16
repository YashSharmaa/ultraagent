import Link from "next/link";
import { db } from "@db";
import { controlPlaneDecisions } from "@db/schema/control-plane";
import {
  consoleRowLimit,
  listRecentDecisions,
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
import { Choices, Filters } from "../_components/filters";
import { queryCode, queryText, sinceFrom } from "../_lib/query";
import { openOperatorView } from "../_lib/view";

const outcomes = controlPlaneDecisions.outcome.enumValues;
const windows = ["7d", "1d", "30d"] as const;

function hrefWith(
  params: Readonly<Record<string, string | undefined>>,
  since: string
) {
  const query = new URLSearchParams({ since });
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) query.set(name, value);
  }
  return `/ops/decisions?${query.toString()}`;
}

/** Each deny, approval asked for, exception used and adapter failure. Codes, and no words. */
export default async function OperatorDecisionsPage({
  searchParams,
}: PageProps<"/ops/decisions">) {
  const now = await openOperatorView("decisions");
  const params = await searchParams;
  const market = queryCode(params.market);
  const adapter = queryCode(params.adapter);
  const givenOutcome = queryText(params.outcome);
  const outcome = outcomes.find((option) => option === givenOutcome);
  const { choice, since } = sinceFrom(params.since, windows, now);
  const rows = await listRecentDecisions(db, {
    market,
    adapter,
    outcome,
    since,
  });
  return (
    <OperatorFrame
      current="decisions"
      note="What the policy engine refused, asked about or let through by a named exception."
      title="Policy decisions"
    >
      <Choices
        label="Since"
        options={windows.map((option) => ({
          label: option,
          href: hrefWith({ market, adapter, outcome }, option),
          current: option === choice,
        }))}
      />
      <Filters
        fields={[
          { name: "market", label: "Market", value: market },
          { name: "adapter", label: "Adapter", value: adapter },
          {
            name: "outcome",
            label: "Outcome",
            value: outcome,
            options: outcomes,
          },
        ]}
        kept={{ since: choice }}
      />
      <Table>
        <TableCaption>
          The newest {consoleRowLimit} at most, newest first.
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">At</TableHead>
            <TableHead scope="col">Outcome</TableHead>
            <TableHead scope="col">Reason</TableHead>
            <TableHead scope="col">Market</TableHead>
            <TableHead scope="col">Port</TableHead>
            <TableHead scope="col">Adapter</TableHead>
            <TableHead scope="col">Rule</TableHead>
            <TableHead scope="col">Policy</TableHead>
            <TableHead scope="col">Trace</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <NothingHere columns={9}>Nothing in this window.</NothingHere>
          ) : null}
          {rows.map((row) => (
            <TableRow key={row.id}>
              <TableCell>
                <Instant at={row.createdAt} />
              </TableCell>
              <TableCell>{row.outcome}</TableCell>
              <TableCell>
                <ShownCode value={row.reason} />
              </TableCell>
              <TableCell>
                <ShownCode value={row.market} />
              </TableCell>
              <TableCell>
                <ShownCode value={row.port} />
              </TableCell>
              <TableCell>
                <ShownCode value={row.adapter} />
              </TableCell>
              <TableCell>
                <ShownCode value={row.rule} />
              </TableCell>
              <TableCell>
                <ShownCode value={row.policyVersion} />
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
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </OperatorFrame>
  );
}
