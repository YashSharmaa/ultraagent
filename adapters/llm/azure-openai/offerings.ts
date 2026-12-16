/**
 * Which deployments each declaration can honestly speak for. A hostname here says nothing
 * about where a call runs: the deployment type does, and the data plane cannot see that,
 * which is why the regional declarations rest on an attestation. What the code can do is
 * refuse a route naming a model that has no such deployment type in that region at all.
 *
 * A deployment has to carry the name of its model, so a route's model is on the wire as
 * written. Tables from the vendor's own pages, read 2026-11-04.
 */
export interface AzureOffering {
  readonly name: string;
  /** Undefined means any deployment: the plain adapter promises nothing about place. */
  readonly models?: readonly string[];
}

/** Data Zone Standard or Provisioned in an EU region. No GPT-6.x has a Regional cell. */
export const euOffering: Readonly<AzureOffering> = {
  name: "Data Zone in the EU",
  models: [
    "gpt-6.1-sol",
    "gpt-6.1-terra",
    "gpt-6-astra",
    "gpt-6-sol",
    "gpt-6-luna",
    "gpt-5.6-sol",
    "gpt-5.6-terra",
    "gpt-5.6-luna",
    "gpt-5.5",
    "gpt-5.4",
    "gpt-5.4-mini",
    "gpt-5.1",
    "gpt-5",
    "gpt-4.1",
    "gpt-4.1-mini",
    "gpt-4o",
  ],
};

/** Standard or Regional Provisioned in Australia East, the only in-geography types. */
export const auOffering: Readonly<AzureOffering> = {
  name: "Regional in Australia East",
  models: [
    "gpt-5.6-sol",
    "gpt-5.4",
    "gpt-5.4-mini",
    "gpt-5.2",
    "gpt-5.1",
    "gpt-5",
    "gpt-4.1",
    "gpt-4.1-mini",
    "gpt-4o",
  ],
};

export const anyOffering: Readonly<AzureOffering> = { name: "Any deployment" };

export function offeringRefusal(offering: AzureOffering, modelId: string) {
  if (!offering.models || offering.models.includes(modelId)) return undefined;
  return `"${modelId}" has no deployment under "${offering.name}".`;
}

const azureHost =
  /\.(?:openai\.azure\.com|cognitiveservices\.azure\.com|services\.ai\.azure\.com)$/u;

/** The resource's own origin. Anything else is refused rather than sent somewhere odd. */
export function endpointOrigin(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && azureHost.test(url.hostname)
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
}
