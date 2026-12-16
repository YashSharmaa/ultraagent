/**
 * Memory search's rules, on a fake embedder and reranker (MX3 to MX9): dates on facts, the
 * forgetting of vectors, the document as the only source, the supersede check failing closed, and
 * a vendor failure degrading ranking and never the filter. $0, no model.
 */
import { describe, expect, it } from "vitest";
import { factsOf, holdsOn } from "@core/memory-search/facts";
import { foldReplaced } from "@core/memory-search/fold";
import { bm25Scores } from "@core/memory-search/lexical";
import { createMemorySearch } from "@core/memory-search/search";
import type { MemorySearchDeps } from "@core/memory-search/search";
import { createDecideJudge, replacesFrom } from "@core/memory-search/supersede";
import type { SupersedeJudge } from "@core/memory-search/supersede";
import { wordingKey, wordsOf } from "@core/memory-search/text";
import { createVectorIndexInMemory } from "@core/memory-search/vectors";
import type { DecideResult, LlmPort } from "@core/ports/llm";
import type { EmbedderPort, RerankerPort } from "@core/ports/memory-search";
import { parseMemoryDocument } from "@core/rights/memory";
import type { MemoryEntry } from "@core/rights/memory";
import { seedPrompts } from "@tests/helpers/prompts";

const dims = 64;

/** Words hashed into a vector, with a few synonyms folded together, so meaning is testable. */
const same: ReadonlyMap<string, string> = new Map([
  ["based", "live"],
  ["city", "live"],
  ["reside", "live"],
  ["moved", "live"],
  ["job", "work"],
  ["employer", "work"],
]);

function fakeVector(text: string) {
  const vector = new Float32Array(dims);
  for (const word of wordsOf(text)) {
    const folded = same.get(word) ?? word;
    let hash = 7;
    for (const char of folded) hash = (hash * 31 + char.charCodeAt(0)) % dims;
    vector[hash] = (vector[hash] ?? 0) + 1;
  }
  return vector;
}

function fakeEmbedder(): EmbedderPort & { calls: number; texts: number } {
  const embedder = {
    model: "fake-embed-1",
    calls: 0,
    texts: 0,
    embed(texts: readonly string[]) {
      embedder.calls += 1;
      embedder.texts += texts.length;
      return Promise.resolve(texts.map(fakeVector));
    },
  };
  return embedder;
}

const brokenEmbedder: EmbedderPort = {
  model: "fake-embed-1",
  embed: () => Promise.reject(new Error("down")),
};

const brokenReranker: RerankerPort = {
  model: "fake-rerank",
  rerank: () => Promise.reject(new Error("down")),
};

function entry(
  index: number,
  text: string,
  extra: Partial<MemoryEntry> = {}
): MemoryEntry {
  return {
    index,
    text,
    until: undefined,
    kind: "said",
    reliesOn: [],
    earlier: [],
    ...extra,
  };
}

const tuning = {
  fuseDepth: 20,
  rerankDepth: 10,
  rrfK: 60,
  supersedeFloor: 0.3,
  supersedeAsked: 3,
  embedBatch: 2,
};

function searchWith(overrides: Partial<MemorySearchDeps> = {}) {
  const index = overrides.index ?? createVectorIndexInMemory();
  const deps: MemorySearchDeps = {
    embedder: fakeEmbedder(),
    reranker: undefined,
    index,
    judge: undefined,
    isFixed: (one) => one.kind === "rule" || one.until !== undefined,
    today: () => "2026-11-14",
    tuning,
    ...overrides,
  };
  return { search: createMemorySearch(deps), index, deps };
}

const moved = entry(1, "I moved to Sydney", {
  earlier: [{ until: "2026-03-01", text: "I live in Bangalore" }],
});
const doc: readonly MemoryEntry[] = [
  moved,
  entry(2, "My wife Priya is a doctor"),
  entry(3, "I work at Canva as an engineer"),
  entry(4, "Pay invoices over $5,000 only after my accountant sees them", {
    kind: "rule",
  }),
];

describe("facts with dates (MX3)", () => {
  it("makes each wording a fact, the old one ending the day the new began", () => {
    const facts = factsOf([moved], () => false);
    expect(
      facts.map((fact) => [fact.text, fact.validFrom, fact.validTo])
    ).toEqual([
      ["I live in Bangalore", undefined, "2026-03-01"],
      ["I moved to Sydney", "2026-03-01", undefined],
    ]);
    expect(
      holdsOn(
        facts[0] ?? { validFrom: undefined, validTo: undefined },
        "2026-02-28"
      )
    ).toBe(true);
    expect(
      holdsOn(
        facts[0] ?? { validFrom: undefined, validTo: undefined },
        "2026-03-01"
      )
    ).toBe(false);
    expect(
      holdsOn(
        facts[1] ?? { validFrom: undefined, validTo: undefined },
        "2026-03-01"
      )
    ).toBe(true);
  });

  it("holds a line with an until through that day and not after", () => {
    const [fact] = factsOf(
      [entry(1, "Trip to Goa", { until: "2026-12-05" })],
      () => true
    );
    expect(fact?.validTo).toBe("2026-12-06");
    expect(fact?.fixed).toBe(true);
    expect(
      holdsOn(
        fact ?? { validFrom: undefined, validTo: undefined },
        "2026-12-05"
      )
    ).toBe(true);
    expect(
      holdsOn(
        fact ?? { validFrom: undefined, validTo: undefined },
        "2026-12-06"
      )
    ).toBe(false);
  });

  it("gives the same wording the same key whatever its spacing", () => {
    expect(wordingKey("I live  in\nBangalore")).toBe(
      wordingKey("I live in Bangalore")
    );
    expect(wordingKey("I live in Bangalore")).not.toBe(
      wordingKey("I live in Sydney")
    );
  });

  it("keeps a Devanagari word whole, marks and all", () => {
    expect(wordsOf("मेरी बेटी को मूंगफली से एलर्जी है")).toEqual([
      "मेरी",
      "बेटी",
      "को",
      "मूंगफली",
      "से",
      "एलर्जी",
      "है",
    ]);
  });
});

describe("search (MX5, MX6)", () => {
  it("finds the new home and leaves the old one out as of today", async () => {
    const { search } = searchWith();
    await search.sync("p1", doc);
    const hits = await search.search("p1", "which city am I based in", doc);
    expect(hits[0]?.text).toBe("I moved to Sydney");
    expect(hits.some((hit) => hit.text === "I live in Bangalore")).toBe(false);
  });

  it("gives the old home back when history is asked for, marked as ended", async () => {
    const { search } = searchWith();
    await search.sync("p1", doc);
    const hits = await search.search(
      "p1",
      "where did I live in Bangalore",
      doc,
      {
        history: true,
      }
    );
    const old = hits.find((hit) => hit.text === "I live in Bangalore");
    expect(old).toMatchObject({
      current: false,
      holds: false,
      validTo: "2026-03-01",
    });
  });

  it("answers as of an earlier day with what held then", async () => {
    const { search } = searchWith();
    await search.sync("p1", doc);
    const hits = await search.search("p1", "where do I live", doc, {
      asOf: "2026-01-10",
    });
    expect(hits[0]?.text).toBe("I live in Bangalore");
  });

  it("falls back to keywords when the embedder is down, with the filter intact", async () => {
    const { search } = searchWith({ embedder: brokenEmbedder });
    const hits = await search.search("p1", "Bangalore Sydney", doc);
    expect(hits.map((hit) => hit.text)).toEqual(["I moved to Sydney"]);
  });

  it("keeps the fused order when the reranker is down", async () => {
    const { search } = searchWith({ reranker: brokenReranker });
    await search.sync("p1", doc);
    const hits = await search.search("p1", "what does my wife do", doc);
    expect(hits[0]?.text).toBe("My wife Priya is a doctor");
  });

  it("orders by the reranker's scores when it answers", async () => {
    const reranker: RerankerPort = {
      model: "fake-rerank",
      rerank: (_query, documents) =>
        Promise.resolve(
          documents.map((text) => (text.includes("Canva") ? 9 : 0))
        ),
    };
    const { search } = searchWith({ reranker });
    await search.sync("p1", doc);
    const hits = await search.search("p1", "my wife Priya", doc);
    expect(hits[0]?.text).toBe("I work at Canva as an engineer");
  });

  it("ranks by keywords alone the way BM25 does: shared rare words first", () => {
    const scores = bm25Scores(
      "Priya doctor",
      doc.map((one) => one.text)
    );
    expect(scores.indexOf(Math.max(...scores))).toBe(1);
    expect(scores[0]).toBe(0);
  });
});

describe("forgetting vectors (MX7, MX8)", () => {
  it("embeds only new wordings, and removes the vectors of a line that went", async () => {
    const embedder = fakeEmbedder();
    const { search, index } = searchWith({ embedder });
    const first = await search.sync("p1", doc);
    expect(first.embedded).toBe(5);
    expect(await index.count("p1")).toBe(5);
    const again = await search.sync("p1", doc);
    expect(again.embedded).toBe(0);
    const without = doc.filter((one) => one.index !== 1);
    const swept = await search.sync("p1", without);
    expect(swept.removed).toBe(2);
    expect(await index.keys("p1")).not.toContain(
      wordingKey("I live in Bangalore")
    );
    expect(await index.count("p1")).toBe(3);
  });

  it("forgets every vector of a person at once and proves it with a zero", async () => {
    const { search, index } = searchWith();
    await search.sync("p1", doc);
    await search.sync("p2", doc);
    expect(await search.forget("p1")).toEqual({ removed: 5, left: 0 });
    expect(await index.count("p1")).toBe(0);
    expect(await index.count("p2")).toBe(5);
  });

  it("forgets one line's vectors, every wording of it", async () => {
    const { search } = searchWith();
    await search.sync("p1", doc);
    const keys = [
      wordingKey("I moved to Sydney"),
      wordingKey("I live in Bangalore"),
    ];
    expect(await search.forget("p1", keys)).toEqual({ removed: 2, left: 0 });
  });

  it("never returns a fact whose line is gone, even with its vector left behind", async () => {
    const { search, index } = searchWith();
    await search.sync("p1", doc);
    // A delete that failed: the line is out of the document, its vector is still kept.
    const without = doc.filter((one) => one.index !== 2);
    expect(await index.count("p1")).toBe(5);
    const hits = await search.search(
      "p1",
      "my wife Priya is a doctor",
      without,
      { limit: 10 }
    );
    expect(hits.some((hit) => hit.text.includes("Priya"))).toBe(false);
  });

  it("removes vectors another model made when their line goes", async () => {
    const index = createVectorIndexInMemory();
    await index.put([
      {
        subject: "p1",
        key: wordingKey("My wife Priya is a doctor"),
        model: "old-model",
        vector: new Float32Array(dims),
        firstSeen: "2026-01-01",
      },
    ]);
    const { search } = searchWith({ index });
    await search.sync(
      "p1",
      doc.filter((one) => one.index !== 2)
    );
    expect(await index.keys("p1")).not.toContain(
      wordingKey("My wife Priya is a doctor")
    );
  });
});

function judgeSaying(
  say: (newer: string, older: string) => "replaces" | "both-hold"
) {
  const asked: [string, string][] = [];
  const judge: SupersedeJudge = {
    judge(newer, older) {
      asked.push([newer, older]);
      return Promise.resolve(say(newer, older));
    },
  };
  return { judge, asked };
}

function decideReturning(
  result: { readonly answers: DecideResult["answers"] } | Error
): Pick<LlmPort, "decide"> {
  return {
    decide: () =>
      result instanceof Error
        ? Promise.reject(result)
        : Promise.resolve({
            answers: result.answers,
            usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
          }),
  };
}

function ctl() {
  return { market: "dev", signal: new AbortController().signal };
}

describe("the supersede check (MX4)", () => {
  const phone = entry(5, "My phone plan is with Telstra");
  const switched = entry(6, "I switched my phone plan to Optus");

  it("ends the older line when a newer one replaces it, and search then finds only the new", async () => {
    const { judge, asked } = judgeSaying((newer, older) =>
      newer === switched.text && older === phone.text ? "replaces" : "both-hold"
    );
    const { search } = searchWith({ judge });
    await search.sync("p1", [...doc, phone]);
    const result = await search.sync("p1", [...doc, phone, switched]);
    expect(result.ended).toEqual([
      { key: wordingKey(phone.text), by: wordingKey(switched.text) },
    ]);
    expect(asked).toContainEqual([switched.text, phone.text]);
    const hits = await search.search("p1", "which phone plan", [
      ...doc,
      phone,
      switched,
    ]);
    expect(hits[0]?.text).toBe(switched.text);
    expect(hits.some((hit) => hit.text === phone.text)).toBe(false);
    const past = await search.search(
      "p1",
      "which phone plan",
      [...doc, phone, switched],
      {
        history: true,
      }
    );
    expect(past.find((hit) => hit.text === phone.text)).toMatchObject({
      holds: false,
      validTo: "2026-11-14",
    });
  });

  it("keeps both when the judge says both hold", async () => {
    const { judge } = judgeSaying(() => "both-hold");
    const { search } = searchWith({ judge });
    await search.sync("p1", [...doc, phone]);
    const result = await search.sync("p1", [...doc, phone, switched]);
    expect(result.ended).toEqual([]);
  });

  it("never asks about a rule or a dated line", async () => {
    const { judge, asked } = judgeSaying(() => "replaces");
    const { search } = searchWith({ judge });
    await search.sync("p1", doc);
    await search.sync("p1", [
      ...doc,
      entry(7, "Pay invoices over $9,000 only after my accountant sees them", {
        kind: "rule",
      }),
    ]);
    expect(asked).toEqual([]);
  });

  it("reads only a confident yes from the quick-decision chain as a replacement", async () => {
    const sure = createDecideJudge({
      prompts: () => seedPrompts,
      llm: decideReturning({
        answers: [{ id: "replaces", value: true, probability: replacesFrom }],
      }),
      route: "judge",
      ctl,
    });
    const unsure = createDecideJudge({
      prompts: () => seedPrompts,
      llm: decideReturning({
        answers: [{ id: "replaces", value: true, probability: 0.6 }],
      }),
      route: "judge",
      ctl,
    });
    const bare = createDecideJudge({
      prompts: () => seedPrompts,
      llm: decideReturning({ answers: [{ id: "replaces", value: true }] }),
      route: "judge",
      ctl,
    });
    const failed = createDecideJudge({
      prompts: () => seedPrompts,
      llm: decideReturning(new Error("down")),
      route: "judge",
      ctl,
    });
    expect(await sure.judge("a", "b")).toBe("replaces");
    expect(await unsure.judge("a", "b")).toBe("both-hold");
    expect(await bare.judge("a", "b")).toBe("both-hold");
    expect(await failed.judge("a", "b")).toBe("both-hold");
  });
});

describe("folding an ended line into its replacement (MX9)", () => {
  const document = [
    "<!-- eve-memory-file-v1 lastAllocatedIndex=4 -->",
    "1: My phone plan is with Telstra",
    "2: [relies 1] Telstra bill is paid by card",
    "3: I switched my phone plan to Optus",
    "4: [rule] Ask before any bill over $500",
    "",
  ].join("\n");

  it("moves the old words into the new line's history, and points what leaned on it there", () => {
    const { document: after, folded } = foldReplaced(document, {
      older: 1,
      newer: 3,
      today: "2026-11-14",
    });
    expect(folded).toBe(true);
    const entries = parseMemoryDocument(after).entries;
    expect(entries.map((one) => one.index)).toEqual([2, 3, 4]);
    expect(entries.find((one) => one.index === 3)?.earlier).toEqual([
      { until: "2026-11-14", text: "My phone plan is with Telstra" },
    ]);
    expect(entries.find((one) => one.index === 2)?.reliesOn).toEqual([3]);
    // And search reads the change from the document alone, with no judge.
    const facts = factsOf(entries, () => false);
    const old = facts.find(
      (fact) => fact.text.includes("Telstra") && !fact.current
    );
    expect(old?.validTo).toBe("2026-11-14");
  });

  it("refuses to fold a rule, or two lines of different kinds", () => {
    expect(
      foldReplaced(document, { older: 4, newer: 3, today: "2026-11-14" }).folded
    ).toBe(false);
    const mixed = document.replace("3: I switched", "3: [inferred] I switched");
    expect(
      foldReplaced(mixed, { older: 1, newer: 3, today: "2026-11-14" }).folded
    ).toBe(false);
  });
});
