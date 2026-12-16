/**
 * SPDX licence expressions, as package metadata and the image's SBOM write them:
 * `MIT`, `Apache-2.0 OR BSD-3-Clause`, `(MIT OR GPL-3.0-or-later) AND Zlib`,
 * `GPL-3.0-or-later WITH GCC-exception-3.1`. Operators are read in any case, as
 * real metadata writes them both ways. Anything else is a parse error, which the
 * licence gate treats as an unknown licence (decision HX11).
 */

export type LicenceExpression =
  | { readonly kind: "id"; readonly id: string }
  | {
      readonly kind: "with";
      readonly licence: LicenceExpression;
      readonly exception: string;
    }
  | {
      readonly kind: "and" | "or";
      readonly items: readonly LicenceExpression[];
    };

type Token =
  | { readonly kind: "open" | "close" }
  | { readonly kind: "and" | "or" | "with" }
  | { readonly kind: "word"; readonly text: string };

function tokens(text: string): Token[] {
  const found: Token[] = [];
  for (const [part] of text.matchAll(/\(|\)|[^\s()]+/gu)) {
    if (part === "(") found.push({ kind: "open" });
    else if (part === ")") found.push({ kind: "close" });
    else {
      const upper = part.toUpperCase();
      if (upper === "AND" || upper === "OR" || upper === "WITH") {
        found.push({
          kind: upper === "AND" ? "and" : upper === "OR" ? "or" : "with",
        });
      } else if (/^[A-Za-z0-9][A-Za-z0-9.+:-]*$/u.test(part)) {
        found.push({ kind: "word", text: part });
      } else {
        throw new Error(`Not a licence id: "${part}"`);
      }
    }
  }
  return found;
}

/** Parse an expression, or throw saying where it stopped making sense. */
export function parseLicence(text: string): LicenceExpression {
  const list = tokens(text);
  let at = 0;
  const peek = () => list[at];

  const atom = (): LicenceExpression => {
    const token = list[at];
    if (token?.kind === "open") {
      at += 1;
      const inner = orExpression();
      if (list[at]?.kind !== "close")
        throw new Error(`Unclosed "(" in "${text}"`);
      at += 1;
      return inner;
    }
    if (token?.kind === "word") {
      at += 1;
      return { kind: "id", id: token.text };
    }
    throw new Error(`Expected a licence id in "${text}"`);
  };

  const withExpression = (): LicenceExpression => {
    const licence = atom();
    if (peek()?.kind !== "with") return licence;
    at += 1;
    const exception = list[at];
    if (exception?.kind !== "word")
      throw new Error(`Expected an exception after WITH in "${text}"`);
    at += 1;
    return { kind: "with", licence, exception: exception.text };
  };

  const joined = (
    kind: "and" | "or",
    next: () => LicenceExpression
  ): LicenceExpression => {
    const first = next();
    const items = [first];
    while (peek()?.kind === kind) {
      at += 1;
      items.push(next());
    }
    return items.length === 1 ? first : { kind, items };
  };
  const andExpression = () => joined("and", withExpression);
  const orExpression = (): LicenceExpression => joined("or", andExpression);

  if (list.length === 0) throw new Error("An empty licence expression");
  const parsed = orExpression();
  if (at !== list.length)
    throw new Error(
      `Unexpected text after position ${String(at)} in "${text}"`
    );
  return parsed;
}

/** Every licence id an expression names, exceptions left out. */
export function licenceIds(expression: LicenceExpression): string[] {
  switch (expression.kind) {
    case "id":
      return [expression.id];
    case "with":
      return licenceIds(expression.licence);
    default:
      return expression.items.flatMap(licenceIds);
  }
}

/** The expression written back in canonical form, for reports. */
export function formatLicence(
  expression: LicenceExpression,
  nested = false
): string {
  switch (expression.kind) {
    case "id":
      return expression.id;
    case "with":
      return `${formatLicence(expression.licence, true)} WITH ${expression.exception}`;
    default: {
      const joined = expression.items
        .map((item) => formatLicence(item, true))
        .join(expression.kind === "and" ? " AND " : " OR ");
      return nested ? `(${joined})` : joined;
    }
  }
}
