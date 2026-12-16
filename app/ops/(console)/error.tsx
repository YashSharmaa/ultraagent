"use client";

import Link from "next/link";

/**
 * A page that could not write its view to the ledger, or could not read, shows nothing of what
 * it was going to. Nothing about the failure is on the page. The server's log has its tag.
 */
export default function OperatorError() {
  return (
    <main className="mx-auto grid min-h-48 w-full max-w-3xl place-content-center gap-2 px-4 py-8 text-center">
      <h1 className="type-card-title">This view is not available</h1>
      <p className="type-supporting-body text-muted-foreground">
        It could not be read, or the view could not be recorded on the audit
        ledger, so nothing is shown.{" "}
        <Link
          className="underline underline-offset-3"
          href="/ops"
          prefetch={false}
        >
          Back to the overview
        </Link>
      </p>
    </main>
  );
}
