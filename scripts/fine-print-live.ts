/**
 * `pnpm test:live-fine-print <store origin>`: one read-only run of the fine-print check on a real
 * store (wave 3d, U; decisions FP1 to FP6). Through the market's own gated stack, as a worker
 * reads: our page reader (no cookies, the site's rate limit, every redirect checked), robots.txt
 * obeyed, the store's front page, one product page, and the policy pages it links, then the
 * decision layer for what code cannot settle, under the live budget. It never adds to a cart,
 * signs in, or fills anything, and it prints what it found and what the person would read.
 *
 *   pnpm test:live-fine-print https://store.example
 *   pnpm test:live-fine-print https://store.example/products/item   a product page of its own
 */
import { adapterRegistry } from "@compose/registry";
import { pinnedEgress } from "@compose/egress";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import {
  checkFinePrint,
  finePrintInput,
  finePrintLines,
  policyLinksOf,
  statementsOf,
  storePageOf,
} from "@core/commerce/fine-print";
import type { Ctl } from "@core/ports/common";
import { isSameSiteHop } from "@core/research/read-set";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";
import { robotsAllows } from "./lib/real-sites";
import { promptSeeds } from "@config/prompts/seeds";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";

const start = process.argv[2];
if (start === undefined || !start.startsWith("https://")) {
  throw new Error("Give a store's https address.");
}
const budget = startLiveBudget({
  label: "test:live-fine-print",
  estimateUsd: 0.02,
});
const composition = createComposition({
  file: controlPlane,
  registry: adapterRegistry,
  readEnv: readEnvironmentVariable,
  production: false,
  fetch: budget.guard(fetch),
  // A name resolved once, and connected to only at the address that was checked, as in production.
  pinnedEgress: pinnedEgress({
    production: false,
    traceProxy: undefined,
    fetch: budget.guard(fetch),
  }),
});
const market = "dev";
const stack = composition.stackFor(market, { asDeployment: true });
const ctl = (ms: number): Ctl => ({
  market,
  signal: AbortSignal.timeout(ms),
  correlationHash: "live-fine-print",
});
const mayFollow = (from: string, to: string) => isSameSiteHop(from, to);
const startedAt = Date.now();

const origin = new URL(start).origin;
const robots = await stack.pageRead
  .read({ url: `${origin}/robots.txt`, mayFollow }, ctl(8000))
  .then((page) => page.text)
  .catch(() => undefined);
// Our reader says who it is in its user agent; robots.txt is read for that agent and for `*`.
const allowed = (url: string) =>
  robotsAllows(robots, "PageReader/1.0", new URL(url).pathname);

async function read(url: string) {
  if (!allowed(url)) throw new Error(`robots.txt disallows ${url}`);
  return stack.pageRead.read({ url, mayFollow }, ctl(12_000));
}

let productUrl = start;
if (!/\/products\//u.test(new URL(start).pathname)) {
  const front = await read(start);
  const product = (front.links ?? []).find((link) => {
    const target = new URL(link.href);
    return (
      target.origin === origin &&
      /^\/(?:[a-z-]+\/)?products\/[^/]+$/u.test(target.pathname)
    );
  });
  if (!product) throw new Error("The front page links no product page.");
  productUrl = product.href;
}
const page = await read(productUrl);
const kind = storePageOf(page.url, page.text);
const links = policyLinksOf(page.url, page.links ?? []);
process.stdout.write(
  `${JSON.stringify(
    {
      product: page.url,
      title: page.title,
      kind,
      links_on_page: page.links?.length ?? 0,
      policy_links: links,
      page_terms: statementsOf(page.text).map(
        ({ topic, kind: termKind, quote }) => ({
          topic,
          kind: termKind,
          quote,
        })
      ),
    },
    null,
    2
  )}\n`
);
let asked = 0;
const result = await checkFinePrint(
  { pageUrl: page.url, pageText: page.text, page: kind ?? "product", links },
  {
    read: async (url) => {
      const policy = await read(url).catch((cause: unknown) => {
        process.stdout.write(
          `could not read ${url}: ${cause instanceof Error ? cause.message : "unknown"}\n`
        );
        return undefined;
      });
      if (policy) {
        process.stdout.write(
          `read ${policy.url}: ${String(policy.text.length)} characters, terms ${JSON.stringify(
            statementsOf(policy.text).map(
              ({ topic, kind: termKind, quote }) => [topic, termKind, quote]
            )
          )}\n`
        );
      }
      return policy;
    },
    // The question as deployed: a script reads the seeds, never a live row (registry design, D4).
    prompts: () => seedSnapshot(promptSeeds).view(),
    ask: async (questions, promptCacheKey, prompts) => {
      asked += questions.length;
      const answered = await stack.llm.decide(
        {
          route: "judge",
          family: "judge",
          input: finePrintInput(prompts),
          questions,
          oneJudgment: questions,
          promptCacheKey,
          holdsNoPersonWords: true,
        },
        ctl(4000)
      );
      process.stdout.write(
        `decision layer (${answered.model ?? "unnamed"}): ${JSON.stringify(answered.answers)}\n`
      );
      return answered.answers;
    },
  }
);
const fill = (template: string, values: Readonly<Record<string, string>>) =>
  template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );
process.stdout.write(
  `${JSON.stringify({ result, asked, ms: Date.now() - startedAt }, null, 2)}\n`
);
process.stdout.write(
  `what they would read:\n${
    result
      ? finePrintLines(controlPlane.copy.tasks, [result], fill).join("\n") ||
        "(nothing: the page and its policies agree)"
      : "(nothing: no policy page linked)"
  }\n${budget.summary()}\n`
);
