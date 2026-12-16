import {
  costAnswer,
  groupsFor,
  isPersonGrouping,
} from "@app/ops/api/v1/answers/views";
import { describeSpend } from "@core/telemetry/spend";
import { populations } from "@core/telemetry/population";
import type { Population } from "@core/telemetry/population";
import { costGroupings } from "@db/services/observability/cost";
import type { CostGrouping } from "@db/services/observability/cost";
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
import { NothingHere, ShownCode } from "../_components/cells";
import { Choices } from "../_components/filters";
import { readAnswer } from "../_lib/answers";
import { queryCode, queryText, sinceFrom } from "../_lib/query";
import { openOperatorView } from "../_lib/view";

const windows = ["30d", "7d", "1d"] as const;
const ports = ["llm", "search", "voice", "image", "browser", "page-read"];

/**
 * What was spent, and how much of it nobody could price, through the operator API's own answer
 * (F29, decision OPS3-7), so a row holds the same floors as `/ops/api/v1/cost`: one with fewer
 * than 5 testers and public behind it says "too few", never a number, and a lone hidden row takes
 * the next smallest with it. Unknown is never counted as zero. A person or an identity shows as
 * an alias scoped to this sitting, as the API's is (decision OV27, B7). The founders' own use is
 * left out by default once a market stands at `beta`, and appears when asked for.
 */
export default async function OperatorCostPage({
  searchParams,
}: PageProps<"/ops/cost">) {
  const now = await openOperatorView("cost");
  const params = await searchParams;
  const givenBy = queryText(params.by);
  const by: CostGrouping =
    costGroupings.find((grouping) => grouping === givenBy) ?? "market";
  const market = queryCode(params.market);
  const port = ports.find((option) => option === queryText(params.port));
  const askedPopulation = populations.find(
    (option) => option === queryText(params.population)
  );
  const { choice, since } = sinceFrom(params.since, windows, now);
  const asked: readonly Population[] | undefined = askedPopulation
    ? [askedPopulation]
    : undefined;
  const { answer, plane } = await readAnswer(
    now,
    isPersonGrouping(by) ? "person" : "aggregate",
    (database, context, sitting) =>
      costAnswer(database, context, {
        since,
        by,
        market,
        port,
        populations: groupsFor(context.plane, market, asked),
        sitting,
      })
  );
  const counted = groupsFor(plane, market, asked);
  const people = isPersonGrouping(by);
  const rows = answer.data.rows;
  const unknown = rows.reduce((sum, row) => sum + (row.unknownCalls ?? 0), 0);
  const held = rows.filter((row) => row.small).length;
  const query = (next: { readonly by: string; readonly since: string }) =>
    `/ops/cost?by=${next.by}&since=${next.since}${market ? `&market=${market}` : ""}${port ? `&port=${port}` : ""}${askedPopulation ? `&population=${askedPopulation}` : ""}`;
  return (
    <OperatorFrame
      current="cost"
      note={`${
        unknown > 0 || answer.meta.floor === true
          ? `Calls that could not be priced: ${String(unknown)}. So every total here is a floor, not a bill.`
          : "Every call shown could be priced."
      }${held > 0 ? ` ${String(held)} ${held === 1 ? "row is" : "rows are"} too few to show.` : ""}`}
      title="Cost"
    >
      <Choices
        label="By"
        options={costGroupings.map((grouping) => ({
          label: grouping,
          href: query({ by: grouping, since: choice }),
          current: grouping === by,
        }))}
      />
      <Choices
        label="Since"
        options={windows.map((option) => ({
          label: option,
          href: query({ by, since: option }),
          current: option === choice,
        }))}
      />
      <Table>
        <TableCaption>
          {people
            ? `Spend per ${by === "user" ? "person, across every channel they have linked" : "channel identity"}. Each is an alias for this sitting only, and nothing here turns one back into anyone.`
            : `Spend per ${by}, counting ${counted.join(", ")}. A row with fewer than 5 testers and public behind it says too few.`}
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead className="capitalize" scope="col">
              {by === "user" ? "person" : by}
            </TableHead>
            <TableHead scope="col">Spend</TableHead>
            <TableHead scope="col">Calls</TableHead>
            <TableHead scope="col">Unpriced calls</TableHead>
            <TableHead scope="col">Tokens in</TableHead>
            <TableHead scope="col">Cached</TableHead>
            <TableHead scope="col">Tokens out</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <NothingHere columns={7}>
              {answer.meta.small === true
                ? "Nothing to show: fewer than 5 testers and public in this window."
                : "Nothing in this window."}
            </NothingHere>
          ) : null}
          {rows.map((row, position) => (
            // By place and never by its value, because a key reaches the page too.
            // oxlint-disable-next-line react/no-array-index-key -- A report's rows do not move.
            <TableRow key={position}>
              <TableCell>
                {people ? (
                  (row.group ?? "someone")
                ) : (
                  <ShownCode value={row.group ?? "other"} />
                )}
              </TableCell>
              <TableCell>
                {row.knownMicros === null || row.unknownCalls === null
                  ? "too few"
                  : describeSpend({
                      knownMicros: row.knownMicros,
                      unknownCalls: row.unknownCalls,
                    })}
              </TableCell>
              <TableCell>{row.calls ?? "too few"}</TableCell>
              <TableCell>{row.unknownCalls ?? "too few"}</TableCell>
              <TableCell>{row.inputTokens ?? "too few"}</TableCell>
              <TableCell>{row.cachedTokens ?? "too few"}</TableCell>
              <TableCell>{row.outputTokens ?? "too few"}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </OperatorFrame>
  );
}
