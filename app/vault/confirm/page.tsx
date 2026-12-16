import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { getAuthSession } from "@db/services/auth/session";
import { sessionConfirmed } from "@db/services/confirmations";
import { WorldFrame } from "@web/components/world/frame";
import { CodeView, landingOf } from "./code-view";

export const metadata: Metadata = {
  title: fillName(controlPlane, controlPlane.copy.webLink.confirmHeading),
  robots: { index: false, follow: false },
};

/**
 * For a place a link lands that cannot show a page itself, such as the wallet's start: the code,
 * until it is confirmed, and then on to where the link was going.
 */
export default async function ConfirmPage({
  searchParams,
}: PageProps<"/vault/confirm">) {
  const { next } = await searchParams;
  const landing = landingOf(z.string().optional().catch(undefined).parse(next));
  const session = await getAuthSession(await headers());
  if (!session) redirect("/vault/expired");
  if (await sessionConfirmed(db, session.session.id)) redirect(landing);
  return (
    <WorldFrame>
      <CodeView userId={session.user.id} next={landing} />
    </WorldFrame>
  );
}
