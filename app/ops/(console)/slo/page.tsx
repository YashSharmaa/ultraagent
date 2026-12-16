import { groupsFor, sloAnswer } from "@app/ops/api/v1/answers/views";
import { sloTargets } from "@core/telemetry/slo";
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
import { Choices } from "../_components/filters";
import { readAnswer } from "../_lib/answers";
import { queryCode, sinceFrom } from "../_lib/query";
import { openOperatorView } from "../_lib/view";

const windows = ["24h", "7d", "30d"] as const;

/**
 * A percentile as the API answers it (OV2, F29): `null` under 20 samples for a p90 or a p95, or
 * 100 for a p99, and wherever the market's floor holds it back. No value is not the same as zero.
 */
function percentileCell(
  value: number | null,
  samples: number,
  unit: string,
  held: boolean
) {
  if (value === null) return held || samples > 0 ? "too few" : "-";
  return `${String(Math.round(value))} ${unit}`;
}

/**
 * The certificate's word (SPEED-CERT): undecided and not enough are never shown as met, which the
 * old reading did from one sample (decision B2X4).
 */
const verdictVariants = {
  certified: "success",
  missed: "destructive",
  undecided: "warning",
  not_enough: "outline",
  no_data: "outline",
} as const;

/**
 * Measured against section 6, through the operator API's own answer (F29, decision OPS3-7): the
 * same exact counts `pnpm ctl slo` reads, and the same floors as `/ops/api/v1/slo`, so a market
 * under 5 testers and public is "no data" here as it is there, and never one person's speed.
 */
export default async function OperatorSloPage({
  searchParams,
}: PageProps<"/ops/slo">) {
  const now = await openOperatorView("slo");
  const params = await searchParams;
  const market = queryCode(params.market);
  const { choice, since } = sinceFrom(params.since, windows, now);
  const { answer } = await readAnswer(now, "aggregate", (database, context) =>
    sloAnswer(database, context, {
      since,
      market,
      populations: groupsFor(context.plane, market, undefined),
    })
  );
  const held = answer.meta.small === true;
  const rows = answer.data.targets.map((row) => ({
    row,
    what: sloTargets.find((target) => target.id === row.id)?.what ?? row.id,
  }));
  return (
    <OperatorFrame
      current="slo"
      note="Against docs/architecture.md section 6: each target is a p50 on a warm path. The verdict is certified from exact counts by hour at 95%, as pnpm ctl slo reads it; percentiles come from merged histograms, within about 4.5%."
      title="Service levels"
    >
      <Choices
        label="Since"
        options={windows.map((option) => ({
          label: option,
          href: `/ops/slo?since=${option}${market ? `&market=${market}` : ""}`,
          current: option === choice,
        }))}
      />
      <Table>
        <TableCaption>
          {market ? `Market ${market}, ` : ""}since{" "}
          {since.toISOString().slice(0, 16).replace("T", " ")} UTC. Undecided,
          not enough and no samples are not the same as met. A market under 5
          testers and public says no data, as the API does.
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Stage</TableHead>
            <TableHead scope="col">Target p50</TableHead>
            <TableHead scope="col">Measured p50</TableHead>
            <TableHead scope="col">p90</TableHead>
            <TableHead scope="col">p95</TableHead>
            <TableHead scope="col">p99</TableHead>
            <TableHead scope="col">Samples</TableHead>
            <TableHead scope="col">Verdict</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(({ row, what }) => (
            <TableRow key={row.row}>
              <TableCell className="whitespace-normal">{what}</TableCell>
              <TableCell>
                {row.targetP50} {row.unit}
              </TableCell>
              <TableCell>
                {row.p50 === null
                  ? percentileCell(null, row.samples, row.unit, held)
                  : `${String(Math.round(row.p50))} ${row.unit}${row.estimated ? " (estimated from older hourly rows)" : ""}`}
              </TableCell>
              <TableCell>
                {percentileCell(row.p90, row.samples, row.unit, held)}
              </TableCell>
              <TableCell>
                {percentileCell(row.p95, row.samples, row.unit, held)}
              </TableCell>
              <TableCell>
                {percentileCell(row.p99, row.samples, row.unit, held)}
              </TableCell>
              <TableCell>{held ? "too few" : row.samples}</TableCell>
              <TableCell>
                <Badge variant={verdictVariants[row.verdict]}>
                  {row.verdict.replace("_", " ")}
                </Badge>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </OperatorFrame>
  );
}
