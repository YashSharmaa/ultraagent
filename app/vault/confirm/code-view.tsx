import { cookies } from "next/headers";
import { Button } from "@web/components/ui/button";
import controlPlane from "@config/control-plane";
import { maskedChatOf } from "@core/rights/copy";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { confirmMinutes, shownCode } from "@db/services/confirmations";
import { chatOfUser } from "@db/services/messaging";
import { confirmCodeCookie } from "@web/auth/request-scope";

const page = controlPlane.copy.webLink;

/** Where a session goes once it is confirmed: one of the places a link can land, and no other. */
export function landingOf(next: string | undefined) {
  return next !== undefined &&
    /^\/(?:vault(?:[/?]|$)|memory(?:[/?]|$)|api\/link\?)/u.test(next) &&
    !next.startsWith("//")
    ? next
    : "/vault";
}

/** The memory and activity page, which a link names as itself (decision MS1). */
export function isMemoryPage(path: string) {
  return /^\/memory(?:[/?]|$)/u.test(path);
}

/** A wallet link's own step (`agent/lib/link-auth.ts`), which opens no vault (cold audit 253). */
export function isWalletLink(path: string) {
  return path.startsWith("/api/link?");
}

/**
 * What a session a link opened shows until its owner sends the code from their chat: the code,
 * whose chat it goes in, and a warning for someone who was sent another person's link. The code
 * came to this browser alone, in a cookie the button set, and is kept nowhere else.
 */
export async function CodeView({
  userId,
  next,
}: {
  readonly userId: string;
  readonly next: string;
}) {
  const code = (await cookies()).get(confirmCodeCookie)?.value ?? "";
  const shown = /^\d{6}$/u.test(code) ? shownCode(code) : undefined;
  const chat = await chatOfUser(db, userId).catch(() => undefined);
  const fill = (words: string) =>
    fillName(controlPlane, words)
      .replaceAll("{{chat}}", chat ? maskedChatOf(chat) : "yours")
      .replaceAll("{{code}}", shown ?? "the one shown when you opened it")
      .replaceAll("{{minutes}}", String(confirmMinutes));
  return (
    // On the one left edge every signed-in page shares (WEB-5): the first screen a /memory or
    // /vault link shows starts under the mark, never centred (the fix stage, UIV7).
    <main className="world-column min-w-0 text-foreground">
      <section className="space-y-6">
        <h1 className="type-page-title">{fill(page.confirmHeading)}</h1>
        <p className="type-supporting-body text-muted-foreground">
          {fill(
            isMemoryPage(next)
              ? page.confirmBodyMemory
              : isWalletLink(next)
                ? page.confirmBodyWallet
                : page.confirmBody
          )}
        </p>
        {/* The code again, large, for the eye to copy from: the sentence above says it to a reader. */}
        {shown === undefined ? null : (
          <p aria-hidden="true" className="world-code">
            {shown.split(" ").map((part, at) => (
              // A code's groups can repeat ("123 123"), and they never move, so place keys them.
              // oxlint-disable-next-line react/no-array-index-key -- Fixed order, never reordered.
              <span key={at}>{part}</span>
            ))}
          </p>
        )}
        <p className="type-supporting-body text-muted-foreground">
          {fill(page.confirmWarning)}
        </p>
        <form action={landingOf(next)} method="get">
          <Button type="submit">{page.confirmButton}</Button>
        </form>
      </section>
    </main>
  );
}
