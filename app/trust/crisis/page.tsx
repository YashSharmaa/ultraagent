import type { Metadata } from "next";
import Link from "next/link";
import { readCrisisCounts } from "@app/_lib/agent-record";
import controlPlane from "@config/control-plane";
import { publicPages } from "@config/public-pages";
import { named } from "../_components/policy";

const { crisis, crisisProtocol } = controlPlane.copy;

export const metadata: Metadata = {
  title: named(crisisProtocol.heading),
};

// The count is last year's as this server reads it now, so it cannot be an older copy of itself.
export const dynamic = "force-dynamic";

/**
 * What it says about last year, or that it cannot say yet. It never shows a number it did not read
 * or one nobody has looked at.
 */
async function countLine() {
  try {
    const counts = await readCrisisCounts();
    return counts.reviewed
      ? named(crisis.publishedCount)
          .replaceAll("{{year}}", String(counts.year))
          .replaceAll("{{count}}", String(counts.total))
      : named(crisis.countUnderReview).replaceAll(
          "{{year}}",
          String(counts.year)
        );
  } catch {
    return named(crisis.countUnavailable);
  }
}

/** What it does when someone may be in danger, as it does it. See `core/safety/crisis.ts`. */
export default async function CrisisProtocolPage() {
  return (
    <main className="mx-auto max-w-3xl space-y-6 bg-background px-4 py-8 text-foreground">
      <h1 className="type-page-title">{named(crisisProtocol.heading)}</h1>
      <section className="space-y-2">
        {crisisProtocol.body.map((paragraph) => (
          <p className="type-supporting-body" key={paragraph}>
            {named(paragraph)}
          </p>
        ))}
        <p className="type-supporting-body">{await countLine()}</p>
      </section>
      <p className="type-caption text-muted-foreground">
        <Link className="underline underline-offset-3" href="/trust">
          {publicPages.policies.links.back}
        </Link>
      </p>
    </main>
  );
}
