import type { Metadata } from "next";
import { Button } from "@web/components/ui/button";
import controlPlane from "@config/control-plane";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { confirmationOpen } from "@db/services/status";

const page = controlPlane.copy.statusPage;
const named = (text: string) => fillName(controlPlane, text);

export const metadata: Metadata = {
  title: named(page.confirmHeading),
  robots: { index: false, follow: false },
  referrer: "same-origin",
};

/**
 * The link in a confirmation mail. A mail scanner fetches every link it sees, so this spends
 * nothing: only the button does (decision MS7).
 */
export default async function ConfirmStatusPage({
  params,
}: PageProps<"/status/confirm/[token]">) {
  const { token } = await params;
  const asOf = new Date();
  const open = await confirmationOpen(db, token, asOf.getTime()).catch(
    () => false
  );
  return (
    <main className="flex min-h-svh items-center justify-center bg-background px-4 py-8 text-foreground">
      <section className="w-full max-w-sm space-y-6">
        <h1 className="type-page-title">{named(page.confirmHeading)}</h1>
        {open ? (
          <form
            action={`/status/confirm/${encodeURIComponent(token)}/open`}
            method="post"
          >
            <Button type="submit">{page.confirmButton}</Button>
          </form>
        ) : (
          <p className="type-supporting-body text-muted-foreground">
            {named(page.results.gone)}
          </p>
        )}
      </section>
    </main>
  );
}
