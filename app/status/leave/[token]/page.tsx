import type { Metadata } from "next";
import { Button } from "@web/components/ui/button";
import controlPlane from "@config/control-plane";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { getInstallationSecrets } from "@db/services/installation-secrets";
import { leaveOpen } from "@db/services/status";

const page = controlPlane.copy.statusPage;
const named = (text: string) => fillName(controlPlane, text);

export const metadata: Metadata = {
  title: named(page.leaveHeading),
  robots: { index: false, follow: false },
  referrer: "same-origin",
};

/** The leave link every status mail carries. One press and they are off (decision MS7). */
export default async function LeaveStatusPage({
  params,
}: PageProps<"/status/leave/[token]">) {
  const { token } = await params;
  // Only a link of ours whose subscriber is off every list says "Done": a read that failed says to
  // try again, and a link that is not ours says it has run out (cold audit 257).
  const found = await getInstallationSecrets()
    .then(({ secretEncryptionKey, previousSecretEncryptionKey }) =>
      leaveOpen(db, token, [secretEncryptionKey, previousSecretEncryptionKey])
    )
    .catch(() => "busy" as const);
  const line = {
    busy: page.results.busy,
    invalid: page.results.gone,
    absent: page.results.left,
  };
  return (
    <main className="flex min-h-svh items-center justify-center bg-background px-4 py-8 text-foreground">
      <section className="w-full max-w-sm space-y-6">
        <h1 className="type-page-title">{named(page.leaveHeading)}</h1>
        {found === "open" ? (
          <form
            action={`/status/leave/${encodeURIComponent(token)}/open`}
            method="post"
          >
            <Button type="submit">{page.leaveButton}</Button>
          </form>
        ) : (
          <p className="type-supporting-body text-muted-foreground">
            {named(line[found])}
          </p>
        )}
      </section>
    </main>
  );
}
