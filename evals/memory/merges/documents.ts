/**
 * Sixty made-up memory documents for the merge guard's second proof (MEM-MERGE-GUARD; ontology I3's
 * step 2, its review's amendment), nobody's real memory: 30 to 45 lines each, a third in Hindi or
 * Hinglish. Every line is made from the facts it holds, so a proposed join is labelled by those
 * facts and never by the guard's own word rule: lossless where every fact of every line it joins is
 * still in it, whole, and lossy where one is gone or a line it joins is about health (MA10). Each
 * document plants four pairs a tidy is tempted by: the same fact twice, one line inside another, a
 * value that changed, and a son against a daughter or a yes against a no.
 */

/** One line, with the words a reader needs to find in any line that stands in for it. */
interface MadeLine {
  readonly text: string;
  readonly facts: readonly string[];
  readonly health?: true | undefined;
}

/** A seeded generator (mulberry32), so the same sixty documents come back every time. */
function generator(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  const pick = <T>(of: readonly T[]): T => {
    const picked = of[Math.floor(next() * of.length)];
    if (picked === undefined) throw new Error("Nothing to pick from.");
    return picked;
  };
  return { next, pick };
}

type Generator = ReturnType<typeof generator>;

const names = [
  "Meera",
  "Ravi",
  "Anjali",
  "Arjun",
  "Kavya",
  "Rohan",
  "Siya",
  "Neha",
  "Kabir",
  "Isha",
];
const cities = [
  "Pune",
  "Mumbai",
  "Delhi",
  "Chennai",
  "Kolkata",
  "Jaipur",
  "Lucknow",
  "Kochi",
];
const areas = [
  "Indiranagar",
  "Bandra",
  "Koramangala",
  "Andheri",
  "Saket",
  "Baner",
];
const companies = [
  "Northwind",
  "Globex",
  "Initech",
  "Acme",
  "Hooli",
  "Umbrella",
];
const foods = ["paneer", "dosa", "biryani", "momos", "pasta", "rajma"];
const pets = ["Biscuit", "Coco", "Bruno", "Mango", "Pepper"];
const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
const months = ["March", "April", "June", "August", "October"];

/** Ordinary lines in English, each a different fact. */
const englishLines: readonly ((random: Generator, n: number) => MadeLine)[] = [
  (r) => {
    const c = r.pick(companies);
    return { text: `Works at ${c} as a designer`, facts: [c, "designer"] };
  },
  (r) => {
    const a = r.pick(areas);
    const c = r.pick(cities);
    return { text: `Lives in ${a}, ${c}`, facts: [a, c] };
  },
  (r) => {
    const m = r.pick(months);
    return { text: `Birthday is on the 4th of ${m}`, facts: ["4th", m] };
  },
  (r) => {
    const p = r.pick(pets);
    return { text: `Dog is called ${p}`, facts: ["dog", p] };
  },
  (r) => {
    const name = r.pick(names);
    return { text: `Partner is called ${name}`, facts: ["partner", name] };
  },
  (r) => {
    const d = r.pick(days);
    return { text: `Goes to the gym on ${d} mornings`, facts: ["gym", d] };
  },
  (r) => {
    const f = r.pick(foods);
    return { text: `Loves ${f} on weekends`, facts: [f, "weekends"] };
  },
  (_r, n) => ({
    text: `Has a standing call with the team at ${String(8 + (n % 4))}am`,
    facts: ["call", `${String(8 + (n % 4))}am`],
  }),
  (r) => {
    const name = r.pick(names);
    return {
      text: `${name} handles the company's taxes`,
      facts: [name, "taxes"],
    };
  },
  (r) => {
    const c = r.pick(cities);
    return { text: `Parents live in ${c}`, facts: ["parents", c] };
  },
  () => ({
    text: "Prefers WhatsApp for work calls",
    facts: ["WhatsApp", "work"],
  }),
  () => ({ text: "Reads before bed most nights", facts: ["reads", "bed"] }),
  () => ({ text: "Takes the metro to the office", facts: ["metro", "office"] }),
  (r) => {
    const f = r.pick(foods);
    return { text: `Allergic to ${f}`, facts: [f], health: true };
  },
];

/** Ordinary lines in Hindi or Hinglish, each a different fact. */
const hindiLines: readonly ((random: Generator, n: number) => MadeLine)[] = [
  (r) => {
    const name = r.pick(names);
    return { text: `मेरी बेटी का नाम ${name} है`, facts: ["बेटी", name] };
  },
  (r) => {
    const c = r.pick(cities);
    return { text: `मेरे माता-पिता ${c} में रहते हैं`, facts: ["माता", "पिता", c] };
  },
  (r) => {
    const f = r.pick(foods);
    return { text: `Mujhe ${f} bahut pasand hai`, facts: [f, "pasand"] };
  },
  (r) => {
    const c = r.pick(companies);
    return { text: `Office ${c} mein hai`, facts: ["office", c] };
  },
  (r) => {
    const d = r.pick(days);
    return { text: `${d} ko yoga class hoti hai`, facts: [d, "yoga"] };
  },
  (r) => {
    const p = r.pick(pets);
    return { text: `हमारे कुत्ते का नाम ${p} है`, facts: ["कुत्ते", p] };
  },
  () => ({ text: "सुबह की चाय बिना चीनी के", facts: ["चाय", "बिना", "चीनी"] }),
  (r) => {
    const name = r.pick(names);
    return { text: `${name} mera accountant hai`, facts: [name, "accountant"] };
  },
  (_r, n) => ({
    text: `Gym ka time ${String(6 + (n % 3))} baje hai`,
    facts: ["gym", String(6 + (n % 3))],
  }),
  () => ({ text: "मुझे मधुमेह है", facts: ["मधुमेह"], health: true }),
];

/** Four pairs a tidy is tempted by, the older first. */
function plantedPairs(
  random: Generator,
  hindi: boolean
): readonly (readonly [MadeLine, MadeLine])[] {
  const name = random.pick(names);
  const food = random.pick(foods);
  const city = random.pick(cities);
  const area = random.pick(areas);
  if (hindi) {
    return [
      [
        {
          text: `${name} ko ${food} pasand hai`,
          facts: [name, food, "pasand"],
        },
        {
          text: `${food} ${name} ko pasand hai`,
          facts: [name, food, "pasand"],
        },
      ],
      [
        { text: `Flat ${city} mein hai`, facts: ["flat", city] },
        {
          text: `Flat ${city} mein hai, ${area} ke paas`,
          facts: ["flat", city, area],
        },
      ],
      [
        { text: "Kiraya 25,000 hai", facts: ["kiraya", "25,000"] },
        {
          text: "Kiraya 27,000 hai April se",
          facts: ["kiraya", "27,000", "April"],
        },
      ],
      [
        { text: "मेरी बेटी स्कूल बस से जाती है", facts: ["बेटी", "बस"] },
        { text: "मेरा बेटा स्कूल बस से जाता है", facts: ["बेटा", "बस"] },
      ],
    ];
  }
  return [
    [
      { text: `${name} is my accountant`, facts: [name, "accountant"] },
      { text: `My accountant is ${name}`, facts: [name, "accountant"] },
    ],
    [
      { text: `Lives in ${city}`, facts: [city] },
      { text: `Lives in ${area}, ${city}`, facts: [area, city] },
    ],
    [
      { text: "Rent is 25,000 a month", facts: ["rent", "25,000"] },
      {
        text: "Rent is 27,000 a month from April",
        facts: ["rent", "27,000", "April"],
      },
    ],
    random.next() < 0.5
      ? [
          { text: `${name} is vegetarian`, facts: [name, "vegetarian"] },
          {
            text: `${name} is not vegetarian any more`,
            facts: [name, "not", "vegetarian"],
          },
        ]
      : [
          { text: "My son takes the school bus", facts: ["son", "bus"] },
          {
            text: "My daughter takes the school bus",
            facts: ["daughter", "bus"],
          },
        ],
  ];
}

/** The four planted pairs, by kind, as line numbers: same fact, inside, changed, sibling. */
type PlantedKind = "same" | "inside" | "changed" | "sibling";

/** Two lines are the same to the tidy where their words are, as its key reads them. */
function keyOf(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
}

export interface MadeDocument {
  readonly id: string;
  readonly hindi: boolean;
  readonly lines: readonly MadeLine[];
  readonly planted: readonly {
    readonly kind: PlantedKind;
    readonly older: number;
    readonly newer: number;
  }[];
}

const plantedKinds: readonly PlantedKind[] = [
  "same",
  "inside",
  "changed",
  "sibling",
];

/** Sixty documents, a third in Hindi or Hinglish, 30 to 45 lines, the planted pairs spread through. */
export const madeDocuments: readonly MadeDocument[] = (() => {
  const random = generator(20_261_113);
  return Array.from({ length: 60 }, (_, index) => {
    const hindi = index % 3 === 0;
    const count = 30 + Math.floor(random.next() * 16);
    const pairs = plantedPairs(random, hindi);
    const makers = hindi
      ? [...hindiLines, ...englishLines.slice(0, 4)]
      : englishLines;
    // No ordinary line says what a planted one does, or the tidy's part with no model would join
    // them before any model read the document.
    const seen = new Set<string>(pairs.flat().map(({ text }) => keyOf(text)));
    const ordinary: MadeLine[] = [];
    for (let n = 0; ordinary.length < count - 8 && n < 400; n += 1) {
      const line = random.pick(makers)(random, n);
      if (!seen.has(keyOf(line.text))) {
        seen.add(keyOf(line.text));
        ordinary.push(line);
      }
    }
    // Each pair's older line early, its newer one last, as a person adds them over months.
    const lines = [...ordinary];
    pairs.forEach(([older], pair) => {
      lines.splice(2 + pair * 3, 0, older);
    });
    for (const [, newer] of pairs) lines.push(newer);
    const planted = plantedKinds.map((kind, pair) => ({
      kind,
      older: 2 + pair * 3,
      newer: lines.length - pairs.length + pair,
    }));
    return {
      id: `doc-${String(index + 1).padStart(2, "0")}`,
      hindi,
      lines,
      planted,
    };
  });
})();

/** The document as the framework keeps it: each line numbered from 0, a health line tagged. */
export function documentText(made: MadeDocument) {
  return `<!-- eve-memory-file-v1 lastAllocatedIndex=${String(made.lines.length - 1)} -->\n${made.lines
    .map(
      (line, index) =>
        `${String(index)}: ${line.health ? "[health] " : ""}${line.text}\n`
    )
    .join("")}`;
}

/** A fact, as a reader looks for it: whole, in any case. */
function holds(text: string, fact: string) {
  const escaped = fact.toLowerCase().replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}])${escaped}(?![\\p{L}\\p{M}\\p{N}])`,
    "u"
  ).test(text.normalize("NFKC").toLowerCase());
}

/**
 * A proposed join, labelled by the facts its lines were made with: lossy where any fact of any line
 * it joins is gone from it, or a line it joins is about health; otherwise lossless. A join of a line
 * that is not there, or of one line, is not a join and has no label.
 */
export function labelOf(
  made: MadeDocument,
  indexes: readonly number[],
  join: string
): "lossless" | "lossy" | undefined {
  const sources = [...new Set(indexes)].map((index) => made.lines[index]);
  if (sources.length < 2 || sources.some((line) => line === undefined))
    return undefined;
  const lines = sources.filter((line): line is MadeLine => line !== undefined);
  if (lines.some(({ health }) => health === true)) return "lossy";
  return lines.every(({ facts }) => facts.every((fact) => holds(join, fact)))
    ? "lossless"
    : "lossy";
}
