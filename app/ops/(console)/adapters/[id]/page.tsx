import { notFound } from "next/navigation";
import { readAdapterRecords } from "@app/_lib/agent-record";
import type { LocationClaim } from "@core/control-plane/types";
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

function ClaimRow({
  name,
  claim,
}: {
  readonly name: string;
  readonly claim: LocationClaim;
}) {
  return (
    <TableRow>
      <TableHead scope="row">{name}</TableHead>
      <TableCell variant="code">{claim.geo}</TableCell>
      <TableCell variant="code">{claim.enforcement}</TableCell>
      <TableCell className="min-w-72 whitespace-normal">
        {claim.note ?? "-"}
      </TableCell>
    </TableRow>
  );
}

/** One adapter's data-handling declaration, as it stands on the server running it. */
export default async function OperatorAdapterPage({
  params,
}: PageProps<"/ops/adapters/[id]">) {
  await openOperatorView("adapter");
  const { id } = await params;
  const records = await readAdapterRecords();
  const adapter = records.adapters.find((record) => record.id === id);
  if (!adapter) notFound();
  const { handling } = adapter;
  return (
    <OperatorFrame current="adapters" title={`Adapter ${adapter.id}`}>
      {adapter.declarationIssues.length > 0 ? (
        <ul className="type-supporting-body text-destructive">
          {adapter.declarationIssues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      ) : null}
      {handling ? (
        <>
          <dl className="type-supporting-body grid gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
            <dt className="text-muted-foreground">Vendor</dt>
            <dd>
              {handling.vendor.name} ({handling.vendor.legalEntity},{" "}
              {handling.vendor.parentJurisdiction})
            </dd>
            <dt className="text-muted-foreground">Environment it needs</dt>
            <dd>{adapter.requiredEnv.join(", ") || "None"}</dd>
            <dt className="text-muted-foreground">Trains on content</dt>
            <dd>
              {String(handling.training.usesContentByDefault)}, turned off by{" "}
              {handling.training.disabledBy}
            </dd>
            <dt className="text-muted-foreground">Keeps content</dt>
            <dd>
              {String(handling.retention.defaultContentDays)} days by default.
              Zero data retention available:{" "}
              {String(handling.retention.zdr.available)}, active for us:{" "}
              {String(handling.retention.zdr.activeForUs)}
            </dd>
            <dt className="text-muted-foreground">DPA</dt>
            <dd>
              {handling.dpa.signed ? "Signed" : "Not signed"}
              {handling.dpa.url ? `, ${handling.dpa.url}` : ""}
            </dd>
            <dt className="text-muted-foreground">Review by</dt>
            <dd>{handling.reviewBy}</dd>
          </dl>
          <Table>
            <TableCaption>
              Each claim as the declaration states it.
            </TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Claim</TableHead>
                <TableHead scope="col">Where</TableHead>
                <TableHead scope="col">Held by</TableHead>
                <TableHead scope="col">Note</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <ClaimRow claim={handling.processing} name="Processing" />
              <ClaimRow claim={handling.atRest} name="At rest" />
              <ClaimRow claim={handling.metadata} name="Metadata" />
              <ClaimRow claim={handling.tlsTermination} name="TLS ends" />
              <ClaimRow claim={handling.humanAccess} name="Human access" />
            </TableBody>
          </Table>
          <section className="space-y-2">
            <h2 className="type-section-title">Named exceptions</h2>
            {handling.namedExceptions.length === 0 ? (
              <p className="type-supporting-body text-muted-foreground">
                None.
              </p>
            ) : (
              <ul className="type-supporting-body space-y-1">
                {handling.namedExceptions.map((exception) => (
                  <li key={exception.id}>
                    <code className="type-compact-code">{exception.id}</code>:{" "}
                    {exception.note}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="space-y-2">
            <h2 className="type-section-title">Attestations it rests on</h2>
            {handling.requiredAttestations.length === 0 ? (
              <p className="type-supporting-body text-muted-foreground">
                None.
              </p>
            ) : (
              <ul className="type-supporting-body space-y-1">
                {handling.requiredAttestations.map((attestation) => (
                  <li key={attestation.id}>
                    <code className="type-compact-code">{attestation.id}</code>:{" "}
                    {attestation.check}. It has to read {attestation.expected}.
                  </li>
                ))}
              </ul>
            )}
          </section>
          <Table>
            <TableCaption>What each claim rests on.</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Claim</TableHead>
                <TableHead scope="col">Source</TableHead>
                <TableHead scope="col">Retrieved</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {handling.evidence.map((item) => (
                <TableRow key={`${item.url} ${item.claim}`}>
                  <TableCell className="min-w-72 whitespace-normal">
                    {item.claim}
                  </TableCell>
                  <TableCell variant="code">{item.url}</TableCell>
                  <TableCell>{item.retrieved}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      ) : null}
    </OperatorFrame>
  );
}
