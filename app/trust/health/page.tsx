import type { Metadata } from "next";
import controlPlane from "@config/control-plane";
import { named, PolicyPage } from "../_components/policy";

// Rendered per request, so Next.js can put the nonce the proxy drew for this answer on its own
// scripts: the public pages run no script without one (LND11).
export const dynamic = "force-dynamic";

const { healthPolicy } = controlPlane.copy;

export const metadata: Metadata = {
  title: named(healthPolicy.heading),
  robots: { index: false, follow: true },
};

/** The words are the control plane's, which say only what the code does. */
export default function HealthPage() {
  return (
    <PolicyPage
      sections={[{ paragraphs: healthPolicy.body }]}
      title={healthPolicy.heading}
    />
  );
}
