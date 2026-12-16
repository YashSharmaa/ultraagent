/**
 * Memory search's ranking as the turn is told it (WMS7): the numbers of their memory's lines that
 * best answer the message, best first, each once, as digits joined by a comma and a space. A read
 * of what memory search ranked for the trusted slot of `note/turn.ranked` (the registry release,
 * decision PRG210): whatever it is handed, only whole numbers come out, so the slot it fills can
 * hold no words. Pure.
 */
export function lineNumbersOf(lines: readonly number[]) {
  return [...new Set(lines)]
    .filter((line) => Number.isSafeInteger(line))
    .map(String)
    .join(", ");
}
