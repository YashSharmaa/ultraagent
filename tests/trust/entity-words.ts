/**
 * What would name a company, or wait on one, in public words (round PP; the cold verifier's
 * finding 1, that a list of the old bracket's phrases let a company bracket in other words pass).
 * The founder, 2026-11-19: name no company.
 *
 * Shapes, not the old wording: a legal form or a registration number, a registered address, a
 * placeholder that waits on something ("TBC", "to be confirmed"), and the company spoken of as
 * ours. A generic word stays usable: "the companies this deployment can send your data to" (the
 * vendors) and the footer's "Company" label name nobody.
 */
const entityPatterns: readonly RegExp[] = [
  // A legal form or a registration number, as written in a company's name.
  /\b(?:Pty|Ltd|LLC|LLP|PLC|Inc|Corp|GmbH|SARL|B\.V\.|Pvt|ABN|ACN|EIN|CIN|GSTIN)\b/u,
  /\b(?:limited|incorporated|proprietary) company\b/iu,
  /\bregistered (?:address|office|number|in)\b/iu,
  /\blegal (?:entity|name)\b/iu,
  // A placeholder that waits on something.
  /\bTB[CDA]\b/u,
  /\bto be (?:confirmed|determined|formed)\b/iu,
  /\bnot (?:yet )?(?:formed|incorporated|registered)\b/iu,
  /\bplaceholder\b/iu,
  // The company spoken of as ours, or as the one behind this.
  /\b(?:our|the|this|a) (?:company|entity)\b(?! of\b)/iu,
  /\bcompany (?:behind|that runs|running|operating)\b/iu,
];

/** Each pattern the text matches, in the words it was found; empty when it names no company. */
export function entityWords(text: string): string[] {
  return entityPatterns.flatMap((pattern) => {
    const found = pattern.exec(text);
    return found === null ? [] : [found[0]];
  });
}
