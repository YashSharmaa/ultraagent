/**
 * The person's own voice in email (GAP-85, W-13): a short style note made from their own sent
 * mail, after their yes, and kept as something they can read, change in their own words and
 * forget. It holds how they write, never what they wrote: the greeting, the sign-off, the usual
 * length, whether they use exclamation marks, and stock lines they never use. A draft is held to
 * it in code after the model writes it. Pure.
 */

export interface StyleNote {
  /** How they open, with `{first name}` where the name goes: "Hi {first name},". */
  readonly greeting: string | undefined;
  /** How they close, on one line: "Cheers, Yash". */
  readonly signOff: string | undefined;
  /** The middle of how long their replies run, in words. */
  readonly medianWords: number | undefined;
  readonly exclamations: "never" | "sometimes" | "often";
  /** Stock lines a draft leaves out, because they never write them. */
  readonly avoid: readonly string[];
  /** Anything else they asked for, in their own words ("less formal with clients"). */
  readonly asked: readonly string[];
  /** How many sent emails it was learnt from. */
  readonly learntFrom: number;
}

/** Lines that make a draft read like a bot, and that most people never write. */
export const stockPhrases = [
  "I hope this email finds you well",
  "I hope this finds you well",
  "I hope you are doing well",
  "Please do not hesitate",
  "Please don't hesitate",
  "Thank you for reaching out",
  "I wanted to reach out",
  "I trust this message finds you",
  "As per my last email",
  "Kindly do the needful",
  "I look forward to hearing from you",
] as const;

const quoteStarts: readonly RegExp[] = [
  /^On .{4,200}wrote:\s*$/iu,
  /^-{2,}\s*Original Message\s*-{2,}/iu,
  /^From:\s.+/iu,
  /^Sent from my /iu,
  /^Get Outlook for /iu,
];

/** What they wrote themselves in one sent message: no quoted thread, no signature block. */
export function ownWords(body: string) {
  const kept: string[] = [];
  for (const raw of body.replaceAll("\r\n", "\n").split("\n")) {
    const line = raw.trimEnd();
    if (line.trim() === "--" || line === "-- ") break;
    if (quoteStarts.some((start) => start.test(line.trim()))) break;
    if (line.trimStart().startsWith(">")) continue;
    kept.push(line);
  }
  return kept.join("\n").trim();
}

const wordsIn = (text: string) =>
  text.split(/\s+/u).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;

function median(values: readonly number[]) {
  if (values.length === 0) return undefined;
  const sorted = values.toSorted((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2);
}

/** The most common value, when it is at least a third of them. */
function usual(values: readonly string[]) {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  const [best] = [...counts.entries()].toSorted(
    (left, right) => right[1] - left[1]
  );
  return best && best[1] * 3 >= values.length ? best[0] : undefined;
}

const greetingLine =
  /^(hi|hey|hello|dear|good (?:morning|afternoon|evening)|namaste|hiya|g'day)\b[ ,]*([\p{L}'.-]+)?[ ,!:]*$/iu;

/** "Hi Ana," as a pattern: "Hi {first name},". */
function greetingPattern(line: string) {
  const match = greetingLine.exec(line.trim());
  if (!match?.[1]) return undefined;
  const word =
    match[1].charAt(0).toUpperCase() + match[1].slice(1).toLowerCase();
  const punctuation = /[,!:]\s*$/u.exec(line.trim())?.[0].trim() ?? "";
  return match[2]
    ? `${word} {first name}${punctuation}`
    : `${word}${punctuation}`;
}

const closings =
  /^(cheers|thanks|thank you|many thanks|best|best regards|regards|kind regards|warm regards|warmly|talk soon|speak soon|ta|thx|rgds)\b[ ,.!]*$/iu;

/** The last lines they wrote, if they close the way people do: "Cheers,\nYash" as one line. */
function signOffOf(lines: readonly string[]) {
  const last = lines.filter((line) => line.trim() !== "").slice(-2);
  const [first, second] = last;
  if (
    first !== undefined &&
    second !== undefined &&
    closings.test(first.trim())
  ) {
    const name = second.trim();
    if (name.length <= 30 && wordsIn(name) <= 3) {
      return `${first.trim().replace(/[,.!]*$/u, "")}, ${name}`;
    }
  }
  const only = last.at(-1)?.trim();
  if (only && /^(.{2,30}),\s*([\p{L}'.-]{2,20})$/u.test(only)) {
    const [word] = only.split(",");
    if (word && closings.test(word.trim())) return only;
  }
  return undefined;
}

/** A style note from the bodies of their own sent mail. Needs a handful to say anything. */
export function learnStyle(bodies: readonly string[]): StyleNote {
  const own = bodies.map(ownWords).filter((text) => wordsIn(text) >= 3);
  // Too few to say anything about them, so nothing is said.
  if (own.length < 3) {
    return {
      greeting: undefined,
      signOff: undefined,
      medianWords: undefined,
      exclamations: "sometimes",
      avoid: [...stockPhrases],
      asked: [],
      learntFrom: own.length,
    };
  }
  const lines = own.map((text) =>
    text.split("\n").filter((line) => line.trim() !== "")
  );
  const greetings = lines.flatMap((each) => {
    const pattern =
      each[0] === undefined ? undefined : greetingPattern(each[0]);
    return pattern === undefined ? ["(none)"] : [pattern];
  });
  const signOffs = lines.flatMap((each) => signOffOf(each) ?? "(none)");
  const greeting = usual(greetings);
  const signOff = usual(signOffs);
  // Their length is what they wrote between the greeting and the sign-off.
  const lengths = lines.map((each) => {
    const body = each.filter(
      (line, at) =>
        !(at === 0 && greetingPattern(line) !== undefined) &&
        !(at >= each.length - 2 && closings.test(line.trim())) &&
        !(at === each.length - 1 && wordsIn(line) <= 2)
    );
    return wordsIn(body.join(" "));
  });
  const withMarks = own.filter((text) => text.includes("!")).length;
  const share = own.length === 0 ? 0 : withMarks / own.length;
  const lower = own.map((text) => text.toLowerCase());
  return {
    greeting: greeting === "(none)" ? undefined : greeting,
    signOff: signOff === "(none)" ? undefined : signOff,
    medianWords: median(lengths),
    exclamations: share < 0.05 ? "never" : share < 0.4 ? "sometimes" : "often",
    avoid: stockPhrases.filter(
      (phrase) => !lower.some((text) => text.includes(phrase.toLowerCase()))
    ),
    asked: [],
    learntFrom: own.length,
  };
}

/** The note in words they can read and change: what is shown, and kept, as the memory. */
export function styleNoteText(note: StyleNote) {
  const parts = [
    note.greeting ? `you open with "${note.greeting}"` : undefined,
    note.signOff ? `sign off "${note.signOff}"` : undefined,
    note.medianWords === undefined
      ? undefined
      : `keep replies to about ${String(note.medianWords)} words`,
    note.exclamations === "never"
      ? "don't use exclamation marks"
      : note.exclamations === "often"
        ? "use exclamation marks freely"
        : undefined,
  ].filter((part): part is string => part !== undefined);
  const said =
    parts.length === 0 || note.learntFrom < 3
      ? "I couldn't see a pattern yet"
      : parts.length === 1
        ? (parts[0] ?? "")
        : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1) ?? ""}`;
  const learnt =
    note.learntFrom > 0
      ? ` (from your last ${String(note.learntFrom)} sent emails)`
      : "";
  const asked =
    note.asked.length > 0 ? ` You also asked: ${note.asked.join("; ")}.` : "";
  return `How you write email${learnt}: ${said}. I leave out stock lines like "${note.avoid[0] ?? stockPhrases[0]}".${asked}`;
}

interface DraftCheck {
  readonly greeting: boolean;
  readonly signOff: boolean;
  readonly length: boolean;
  readonly exclamations: boolean;
  readonly stock: readonly string[];
}

/** How a draft stands against the note, for the harness and for the tool's own fixes. */
export function checkDraft(body: string, note: StyleNote, firstName?: string) {
  const lines = body.split("\n").filter((line) => line.trim() !== "");
  const wanted = note.greeting?.replace("{first name}", firstName ?? "").trim();
  const words = wordsIn(
    lines.slice(note.greeting ? 1 : 0, note.signOff ? -2 : undefined).join(" ")
  );
  const lower = body.toLowerCase();
  return {
    greeting: wanted === undefined || lines[0]?.trim() === wanted,
    signOff:
      note.signOff === undefined ||
      lines.slice(-2).join(", ").replace(/,\s*,/u, ",").trim() ===
        note.signOff ||
      lines.at(-1)?.trim() === note.signOff,
    length:
      note.medianWords === undefined ||
      (words <= Math.max(note.medianWords * 1.6, note.medianWords + 25) &&
        words >= Math.min(8, note.medianWords)),
    exclamations: note.exclamations !== "never" || !body.includes("!"),
    stock: note.avoid.filter((phrase) => lower.includes(phrase.toLowerCase())),
  } satisfies DraftCheck;
}

/** A sentence holding a stock line goes; nothing else of theirs is rewritten. */
function withoutStock(text: string, avoid: readonly string[]) {
  return text
    .split(/(?<=[.!?])\s+/u)
    .filter(
      (sentence) =>
        !avoid.some((phrase) =>
          sentence.toLowerCase().includes(phrase.toLowerCase())
        )
    )
    .join(" ");
}

/**
 * The draft held to the note in code: their greeting with the first name, their sign-off, stock
 * lines out, and full stops for exclamation marks where they never use one. What the model wrote
 * between stays its own. `fixed` names what changed, for the tool to say.
 */
export function fitDraft(
  draft: string,
  note: StyleNote,
  firstName: string | undefined
) {
  const fixed: string[] = [];
  let lines = draft
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((line) => line.trimEnd());
  while (lines[0]?.trim() === "") lines = lines.slice(1);
  while (lines.at(-1)?.trim() === "") lines = lines.slice(0, -1);
  if (note.greeting) {
    const wanted = note.greeting
      .replace("{first name}", firstName ?? "")
      .replace(/\s+,/u, ",")
      .trim();
    if (lines[0] !== undefined && greetingPattern(lines[0]) !== undefined) {
      if (lines[0].trim() !== wanted) fixed.push("greeting");
      lines = [wanted, ...lines.slice(1)];
    } else {
      fixed.push("greeting");
      lines = [wanted, "", ...lines];
    }
  }
  if (note.signOff) {
    const tail = lines.filter((line) => line.trim() !== "");
    const closing = tail.at(-2);
    const lastLine = tail.at(-1);
    const hadClosing =
      (closing !== undefined && closings.test(closing.trim())) ||
      (lastLine !== undefined && signOffOf([lastLine]) !== undefined);
    if (hadClosing) {
      const cut =
        closing !== undefined && closings.test(closing.trim()) ? 2 : 1;
      let removed = 0;
      while (removed < cut && lines.length > 0) {
        const last = lines.at(-1);
        lines = lines.slice(0, -1);
        if (last?.trim() !== "") removed += 1;
      }
      while (lines.at(-1)?.trim() === "") lines = lines.slice(0, -1);
    }
    const [word, ...name] = note.signOff.split(", ");
    const signOff =
      name.length > 0 ? [`${word ?? ""},`, name.join(", ")] : [note.signOff];
    if (!hadClosing || closing?.trim().replace(/,$/u, "") !== word) {
      fixed.push("sign-off");
    }
    lines = [...lines, "", ...signOff];
  }
  let body = lines.join("\n");
  const stock = note.avoid.filter((phrase) =>
    body.toLowerCase().includes(phrase.toLowerCase())
  );
  if (stock.length > 0) {
    body = body
      .split("\n")
      .map((line) => withoutStock(line, note.avoid))
      .join("\n")
      .replaceAll(/\n{3,}/gu, "\n\n");
    fixed.push("stock lines");
  }
  if (note.exclamations === "never" && body.includes("!")) {
    body = body.replaceAll(/!+/gu, ".").replaceAll("..", ".");
    fixed.push("exclamation marks");
  }
  return { body: body.trim(), fixed };
}

/** The first name in a From header or a name, for the greeting. */
export function firstNameOf(nameOrHeader: string | undefined) {
  const name = (nameOrHeader ?? "")
    .replace(/<[^>]*>/u, "")
    .replaceAll('"', "")
    .trim();
  if (name === "" || name.includes("@")) return undefined;
  const [first] = name.split(/\s+/u);
  return first && /^[\p{L}'-]{2,}$/u.test(first) ? first : undefined;
}
