import type { Metadata } from "next";
import { readPublicStatement } from "@app/_lib/agent-record";
import { privacyPolicy, whereKeptOf } from "@config/public-pages";
import { landingSite } from "@config/settings";
import { countryName } from "@web/components/trust/statement";
import { named, PolicyPage } from "../_components/policy";

export const metadata: Metadata = {
  title: named(privacyPolicy("").title),
  robots: { index: false, follow: true },
};

// Where its own database is comes from the record as it is written now, from what is running, so
// the page moves with the deployment (ruling R10).
export const dynamic = "force-dynamic";

/** The record's host, or none where the record cannot be asked: the page then points to it. */
async function recordHost() {
  try {
    return (await readPublicStatement()).host;
  } catch {
    return undefined;
  }
}

export default async function PrivacyPage() {
  const policy = privacyPolicy(whereKeptOf(await recordHost(), countryName));
  return (
    <PolicyPage
      sections={policy.sections}
      datedAs={landingSite.privacyPath}
      title={policy.title}
    />
  );
}
