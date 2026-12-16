import type { Metadata } from "next";
import { readPublicStatement } from "@app/_lib/agent-record";
import controlPlane from "@config/control-plane";
import { publicPages } from "@config/public-pages";
import { fillName } from "@core/turn/entry";
import { TrustStatement } from "@web/components/trust/statement";

export const metadata: Metadata = {
  title: fillName(controlPlane, publicPages.trust.title),
};

// Written for each request, from what is running, so it cannot be an older copy of itself.
export const dynamic = "force-dynamic";

/** Public, with no account, and it never shows anything but what the server says right now. */
export default async function TrustPage() {
  return <TrustStatement statement={await readPublicStatement()} />;
}
