import type { Metadata } from "next";
import controlPlane from "@config/control-plane";
import { fillName } from "@core/turn/entry";
import { WorldFrame } from "@web/components/world/frame";

const page = controlPlane.copy.webLink;

// Rendered per answer, so the framework's scripts carry the nonce the page's policy asks for (RAP7).
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: fillName(controlPlane, page.goneHeading),
  robots: { index: false, follow: false },
};

/** Where anything lands that has no session and no good link. The other way in is `/account/signin`, for someone already chatting. */
export default function ExpiredPage() {
  return (
    <WorldFrame>
      <main className="flex min-h-svh items-center justify-center bg-background px-4 py-8 text-foreground">
        <section className="w-full max-w-sm space-y-4">
          <h1 className="type-page-title">
            {fillName(controlPlane, page.goneHeading)}
          </h1>
          <p className="type-supporting-body text-muted-foreground">
            {fillName(controlPlane, page.goneBody)}
          </p>
        </section>
      </main>
    </WorldFrame>
  );
}
