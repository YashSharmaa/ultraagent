/**
 * A page read for its picture (decision OPA5): through the market's page-read chain, as before, and
 * where the plain reader is turned away, slowed or handed a page still waiting for its script, once
 * more through our own browser, the way `web_fetch` opens it (`readPageInBrowser`,
 * `readShellInBrowser`, called as they are, under their own bounds and rules). Only the reader's
 * own reasons open it, never a page that is gone, a legal notice or a sign-in wall, and every hop
 * is held to the same gate. Where the browser does not read it either, the reader's own failure
 * stands, so callers end as they did.
 */
import type { SessionContext } from "eve/context";
import { browserTryOf } from "@core/ports/page-read";
import type { ReadablePage } from "@core/ports/page-read";
import {
  readPageInBrowser,
  readShellInBrowser,
} from "@agent/lib/commerce/shop-read";
import { mayFollowRedirect } from "@agent/lib/messaging/taint";
import type { turnStack } from "@agent/lib/turn-stack";

type Stack = Awaited<ReturnType<typeof turnStack>>["stack"];
type Ctl = Awaited<ReturnType<typeof turnStack>>["ctl"];

type Context = Parameters<typeof turnStack>[0] &
  Pick<SessionContext, "session"> & {
    readonly abortSignal?: AbortSignal | undefined;
  };

export async function readPageForPicture(
  context: Context,
  stack: Stack,
  ctl: Ctl,
  url: string
): Promise<ReadablePage> {
  const { auth } = context.session;
  let page: ReadablePage;
  try {
    page = await stack.pageRead.read(
      { url, mayFollow: (from, to) => mayFollowRedirect(auth, from, to) },
      ctl(context.abortSignal)
    );
  } catch (error) {
    const tried = await readPageInBrowser(context, url, browserTryOf(error));
    if (tried.outcome === "read") return tried.page;
    throw error;
  }
  // A page still waiting for its script names no picture yet: opened once in a browser of ours.
  if (!page.complete && (page.media?.images.length ?? 0) === 0) {
    const shell = await readShellInBrowser(context, url);
    if (shell.outcome === "read") return shell.page;
  }
  return page;
}
