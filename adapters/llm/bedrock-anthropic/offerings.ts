/**
 * Which calls each declaration can honestly speak for. On Bedrock the model id and the
 * source Region together are the boundary: `eu.` from London adds London, and from Zurich
 * adds Zurich, so the same id means two different promises depending on where it is sent
 * from. Tables from the model cards, read 2026-11-04.
 */
export interface BedrockOffering {
  readonly name: string;
  /** Undefined means any Region: the plain adapter promises nothing about place. */
  readonly sourceRegions?: readonly string[];
  readonly models: RegExp;
}

/** `eu.` stays in the EU only from these. London and Zurich each add themselves. */
export const euOffering: Readonly<BedrockOffering> = {
  name: "the eu. profile from an EU Region",
  sourceRegions: [
    "eu-central-1",
    "eu-north-1",
    "eu-south-1",
    "eu-south-2",
    "eu-west-1",
    "eu-west-3",
  ],
  models: /^eu\.anthropic\.claude-/u,
};

/** Only the bare Opus 5.5 id stays in London. Nothing else has an in-Region cell there. */
export const ukOffering: Readonly<BedrockOffering> = {
  name: "the bare Opus 5.5 id in London",
  sourceRegions: ["eu-west-2"],
  models: /^anthropic\.claude-opus-5-5$/u,
};

/** `au.` routes only between Sydney and Melbourne. */
export const auOffering: Readonly<BedrockOffering> = {
  name: "the au. profile from Sydney or Melbourne",
  sourceRegions: ["ap-southeast-2", "ap-southeast-4"],
  models: /^au\.anthropic\.claude-/u,
};

export const anyOffering: Readonly<BedrockOffering> = {
  name: "any Claude model from any Region",
  models: /^(?:[a-z]+\.)?anthropic\.claude-/u,
};

export function modelRefusal(offering: BedrockOffering, modelId: string) {
  return offering.models.test(modelId)
    ? undefined
    : `"${modelId}" is outside ${offering.name}.`;
}

export function regionUsable(offering: BedrockOffering, region: string) {
  return (
    /^[a-z]{2}(?:-[a-z]+)+-\d$/u.test(region) &&
    (offering.sourceRegions === undefined ||
      offering.sourceRegions.includes(region))
  );
}
