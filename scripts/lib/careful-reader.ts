/**
 * The judge's relation question as a careful reader answers it, for a lane whose judge is scripted
 * (OWN58, OWN65): a claim is supported where every figure in it, a money amount, a per cent, a
 * count, a date or a clock time, is one the evidence it was shown states, and silent otherwise. A
 * lane's default reads every claim as supported, which no real judge does for a figure nothing it
 * was shown holds, so a scenario about figures no read states asks this instead.
 */

/** Each figure as a claim writes it, with a trailing stop or comma left off. */
function figuresIn(text: string) {
  return (text.match(/(?:[A-Z]{0,3}\$)?\d[\d,.:]*%?/gu) ?? []).map((figure) =>
    figure.replace(/[.,:]+$/u, "")
  );
}

/**
 * The relation of the claim in a judge's input to the evidence beside it. The input is the
 * question's wire body, its quotes and line breaks escaped once or more, with the claim in
 * `<claim>` and each read in its own `<evidence>`.
 */
export function relationByFigures(input: string): "supported" | "silent" {
  const plain = input.replaceAll("\\", "");
  const claim = /<claim>([\s\S]*?)<\/claim>/u.exec(plain)?.[1] ?? "";
  const shown = [...plain.matchAll(/<evidence\b[^>]*>([\s\S]*?)<\/evidence>/gu)]
    .map(([, text]) => text ?? "")
    .join(" ");
  return figuresIn(claim).every((figure) => shown.includes(figure))
    ? "supported"
    : "silent";
}

/**
 * The gap question's chance (OWN51, `question/gap.of-their-ask`): gap n of the `<gaps>` list it was
 * handed names something they asked for where `theirs` matches it, as a reader of their ask would
 * say. Undefined where the question is no gap question.
 */
export function gapOfTheirAsk(name: string, input: string, theirs: RegExp) {
  const place = /^gap_of_their_ask_(\d+)$/u.exec(name)?.[1];
  if (place === undefined) return undefined;
  const gaps =
    /<gaps>([\s\S]*?)<\/gaps>/u.exec(input.replaceAll("\\n", "\n"))?.[1] ?? "";
  const line = gaps
    .split("\n")
    .find((each) => each.trim().startsWith(`${place}. `));
  return line !== undefined && theirs.test(line) ? 0.95 : 0.05;
}
