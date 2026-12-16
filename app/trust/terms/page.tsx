import type { Metadata } from "next";
import controlPlane from "@config/control-plane";
import { termsPolicy } from "@config/public-pages";
import { landingSite } from "@config/settings";
import { named, PolicyPage } from "../_components/policy";

// Rendered per request, so Next.js can put the nonce the proxy drew for this answer on its own
// scripts: the public pages run no script without one (LND11).
export const dynamic = "force-dynamic";

const terms = termsPolicy(controlPlane.copy.terms);

export const metadata: Metadata = {
  title: named(terms.title),
  robots: { index: false, follow: true },
};

/**
 * The terms' own words with the control plane's, which say only what the code does, and where to
 * write, assembled once by `termsPolicy` (the cold verifier's finding 2).
 */
export default function TermsPage() {
  return (
    <PolicyPage
      sections={terms.sections}
      datedAs={landingSite.termsPath}
      title={terms.title}
    />
  );
}
