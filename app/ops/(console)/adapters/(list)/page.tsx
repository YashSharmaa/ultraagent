import Link from "next/link";
import { readAdapterRecords } from "@app/_lib/agent-record";
import { Alert, AlertDescription } from "@web/components/ui/alert";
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
import { OperatorFrame } from "../../_components/frame";
import { openOperatorView } from "../../_lib/view";

/**
 * Only the agent's server knows its adapters. If it is down the rest of the console still
 * works, because everything else reads the database, and this page says what it cannot show.
 */
export default async function OperatorAdaptersPage() {
  await openOperatorView("adapters");
  const records = await readAdapterRecords().catch(() => undefined);
  return (
    <OperatorFrame
      current="adapters"
      note={
        records
          ? `As the agent's server holds them, under policy version ${records.policyVersion}. Available is about its keys and nothing else.`
          : undefined
      }
      title="Adapters"
    >
      {records ? (
        <Table>
          <TableCaption>{records.adapters.length} adapters.</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Adapter</TableHead>
              <TableHead scope="col">Port</TableHead>
              <TableHead scope="col">Vendor</TableHead>
              <TableHead scope="col">State</TableHead>
              <TableHead scope="col">Available</TableHead>
              <TableHead scope="col">Listed by</TableHead>
              <TableHead scope="col">Last reviewed</TableHead>
              <TableHead scope="col">Review by</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {records.adapters.map((adapter) => (
              <TableRow key={adapter.id}>
                <TableCell>
                  <Link
                    className="underline underline-offset-3"
                    href={`/ops/adapters/${encodeURIComponent(adapter.id)}`}
                    prefetch={false}
                  >
                    {adapter.id}
                  </Link>
                </TableCell>
                <TableCell>{adapter.port}</TableCell>
                <TableCell>{adapter.handling?.vendor.name ?? "-"}</TableCell>
                <TableCell className="space-x-1">
                  <Badge
                    variant={
                      adapter.status === "built" ? "secondary" : "outline"
                    }
                  >
                    {adapter.status}
                  </Badge>
                  {adapter.devOnly ? (
                    <Badge variant="outline">dev only</Badge>
                  ) : null}
                  {adapter.killed ? (
                    <Badge variant="destructive">killed</Badge>
                  ) : null}
                </TableCell>
                <TableCell className="whitespace-normal">
                  {adapter.available
                    ? "Yes"
                    : adapter.missingEnv.length > 0
                      ? `Needs ${adapter.missingEnv.join(", ")}`
                      : "No"}
                </TableCell>
                <TableCell>
                  {adapter.listedBy}{" "}
                  {adapter.listedBy === 1 ? "market" : "markets"}
                </TableCell>
                <TableCell>
                  {adapter.handling?.subProcessors.lastReviewed ?? "-"}
                </TableCell>
                <TableCell>{adapter.handling?.reviewBy ?? "-"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <Alert variant="warning">
          <AlertDescription>
            The agent&apos;s server did not answer, so its adapters cannot be
            shown. Everything else in this console reads the database directly.
          </AlertDescription>
        </Alert>
      )}
    </OperatorFrame>
  );
}
