import type { Metadata } from "next";
import { Button } from "@web/components/ui/button";
import controlPlane from "@config/control-plane";
import { maskedChatOf } from "@core/rights/copy";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { chatOfUser } from "@db/services/messaging";
import { webGrantOwner } from "@db/services/web-grants";
import { isMemoryPage, isWalletLink } from "@app/vault/confirm/code-view";

const page = controlPlane.copy.webLink;

export const metadata: Metadata = {
  title: fillName(controlPlane, page.heading),
  robots: { index: false, follow: false },
  // A form needs its Origin header to pass the route's check, and another site still hears
  // nothing of an address that holds a token.
  referrer: "same-origin",
};

/**
 * Where a one-time link lands. A link preview fetches every link it sees, so this uses nothing
 * up: only the button does. It says whose chat the link opens the vault for, by channel and the
 * end of the number, so someone sent another person's link can tell it is not theirs.
 */
export default async function GrantPage({
  params,
}: PageProps<"/grant/[token]">) {
  const { token } = await params;
  const owner = await webGrantOwner(db, token, new Date()).catch(
    () => undefined
  );
  const chat = owner
    ? await chatOfUser(db, owner.userId).catch(() => undefined)
    : undefined;
  // The memory page and a wallet link say what they open; every other link opens the vault
  // (decision MS1, cold audit 253).
  const body =
    owner && isMemoryPage(owner.target)
      ? page.bodyMemory
      : owner && isWalletLink(owner.target)
        ? page.bodyWallet
        : page.body;
  if (!chat) {
    return (
      <main className="flex min-h-svh items-center justify-center bg-background px-4 py-8 text-foreground">
        <section className="w-full max-w-sm space-y-6">
          <h1 className="type-page-title">
            {fillName(controlPlane, page.goneHeading)}
          </h1>
          <p className="type-supporting-body text-muted-foreground">
            {fillName(controlPlane, page.goneBody)}
          </p>
        </section>
      </main>
    );
  }
  return (
    <main className="flex min-h-svh items-center justify-center bg-background px-4 py-8 text-foreground">
      <section className="w-full max-w-sm space-y-6">
        <h1 className="type-page-title">
          {fillName(controlPlane, page.heading)}
        </h1>
        <p className="type-supporting-body text-muted-foreground">
          {fillName(controlPlane, body).replaceAll(
            "{{chat}}",
            maskedChatOf(chat)
          )}
        </p>
        <form action={`/grant/${encodeURIComponent(token)}/open`} method="post">
          <Button type="submit">{page.button}</Button>
        </form>
      </section>
    </main>
  );
}
