/**
 * What `pnpm eval:route` measured, on made-up messages at a small sample size, kept beside
 * `config/control-plane.ts` so that file stays under its cap, as the tools table is (R3X4). A
 * market needs a pass here on each route it runs.
 */
import type { ControlPlaneInput } from "@core/control-plane/types";

export const routeEvals: NonNullable<ControlPlaneInput["routeEvals"]> = [
  {
    adapter: "typesafe",
    route: "triage",
    model: "jev-1.14.0",
    // Again after the trap reading became a Noul of its own (EQ79): 12 of 15 before it.
    at: "2026-11-12",
    passed: 15,
    total: 15,
  },
  // A triage pass speaks for the questions it was taken on (decision RT2), and these two were
  // taken on the route reading of RT1 and RT3, small talk read as chat 3 times of 3 on each.
  {
    adapter: "typesafe",
    route: "triage",
    model: "jev-1.14.0",
    at: "2026-11-12",
    passed: 15,
    total: 15,
    questions: "tq-8b9e81311e61c8dc",
  },
  // Again once triage asked a bill's sums and a health fact in its later half (decisions TQ1 and
  // TQ3): the route question is unchanged, and small talk still reads as chat 3 times of 3.
  {
    adapter: "typesafe",
    route: "triage",
    model: "jev-1.14.0",
    at: "2026-11-13",
    passed: 15,
    total: 15,
    questions: "tq-8e9e14f3172648e2",
  },
  {
    adapter: "openai",
    route: "triage",
    model: "gpt-6-luna",
    at: "2026-11-04",
    passed: 15,
    total: 15,
  },
  {
    adapter: "openai",
    route: "triage",
    model: "gpt-6-luna",
    at: "2026-11-12",
    passed: 15,
    total: 15,
    questions: "tq-8b9e81311e61c8dc",
  },
  {
    adapter: "openai",
    route: "triage",
    model: "gpt-6-luna",
    at: "2026-11-13",
    passed: 15,
    total: 15,
    questions: "tq-8e9e14f3172648e2",
  },
  {
    adapter: "openai",
    route: "reply",
    model: "gpt-6.1-terra",
    at: "2026-11-04",
    passed: 24,
    total: 24,
  },
  {
    adapter: "openai",
    route: "coordinator",
    model: "gpt-6.1-terra",
    at: "2026-11-04",
    passed: 12,
    total: 12,
  },
  {
    adapter: "openai",
    route: "deep",
    model: "gpt-6.1-sol",
    at: "2026-11-04",
    passed: 12,
    total: 12,
  },
  // The newest top model on `deep` (round l12, rulings L12 and L13a), measured the same way on
  // the night it went on: 4 cases at 3 runs each, none failing.
  {
    adapter: "openai",
    route: "deep",
    model: "gpt-6.2-astra",
    at: "2026-11-20",
    passed: 12,
    total: 12,
  },
  // `deep` moved to the newest large model a day later (LL12), measured the same way.
  {
    adapter: "openai",
    route: "deep",
    model: "gpt-6.2-sol",
    at: "2026-11-20",
    passed: 12,
    total: 12,
  },
  // Again once triage's later half asked whether they want our instructions (F57, CNV3): the
  // route question is unchanged, and small talk still reads as chat 3 times of 3 (R3X4).
  {
    adapter: "openai",
    route: "triage",
    model: "gpt-6-luna",
    at: "2026-11-15",
    passed: 15,
    total: 15,
    questions: "tq-c7abfd23fb5a026d",
  },
  {
    adapter: "typesafe",
    route: "triage",
    model: "jev-1.14.0",
    at: "2026-11-15",
    passed: 15,
    total: 15,
    questions: "tq-c7abfd23fb5a026d",
  },
  // Again once round 3b reworded the crisis questions (F52, WCR1) and read a booking's fields and
  // the step check on the same route (WVR1, WVR7): small talk still reads as chat 3 of 3 (R3BX6).
  {
    adapter: "openai",
    route: "triage",
    model: "gpt-6-luna",
    at: "2026-11-15",
    passed: 15,
    total: 15,
    questions: "tq-c57a099084850849",
  },
  {
    adapter: "typesafe",
    route: "triage",
    model: "jev-1.14.0",
    at: "2026-11-15",
    passed: 15,
    total: 15,
    questions: "tq-c57a099084850849",
  },
  // Again once round 3c moved Decisions' danger question to Jev's wording (WCR4, CCO4): small
  // talk still reads as chat 3 of 3, $0.0077 for both (R3CX4).
  {
    adapter: "openai",
    route: "triage",
    model: "gpt-6-luna",
    at: "2026-11-16",
    passed: 15,
    total: 15,
    questions: "tq-816d666938dbf70d",
  },
  {
    adapter: "typesafe",
    route: "triage",
    model: "jev-1.14.0",
    at: "2026-11-16",
    passed: 15,
    total: 15,
    questions: "tq-816d666938dbf70d",
  },
  // Again once the persona round added `asks_for_made_thing` (PSC1): its asks to tools and the
  // verifier's 40 asks and 40 pieces of plain talk among them, one run each (PSV4), $0.062 for both.
  {
    adapter: "openai",
    route: "triage",
    model: "gpt-6-luna",
    at: "2026-11-17",
    passed: 113,
    total: 113,
    questions: "tq-c8b11e8c858ca4cd",
  },
  {
    adapter: "typesafe",
    route: "triage",
    model: "jev-1.14.0",
    at: "2026-11-17",
    passed: 113,
    total: 113,
    questions: "tq-c8b11e8c858ca4cd",
  },
  // OpenAI's own models through OpenRouter, measured for the founders' stack (ORF10) that is now
  // `openrouter-fallback`, OpenRouter behind OpenAI (ORV11), on the market `dev`. `deep` passed
  // whole. `coordinator`'s first run reached the model on none of its 12 (every one a 429 from
  // OpenRouter's limit on a new account, ORF5) and its second passed 12 of 12; `reply` was run case
  // by case under that limit, 3 runs each of its 8 cases, after two whole runs that the limit cut
  // short (21 and 8 of 24, every miss a 429). No run that reached the model failed a check.
  {
    adapter: "openrouter",
    route: "deep",
    model: "openai/gpt-6.1-sol",
    at: "2026-11-17",
    passed: 12,
    total: 12,
  },
  // The newest top model behind OpenAI on the founders' stack (round l12), on the market `dev`.
  {
    adapter: "openrouter",
    route: "deep",
    model: "openai/gpt-6.2-astra",
    at: "2026-11-20",
    passed: 12,
    total: 12,
  },
  // The same move behind OpenAI on the founders' stack (LL12). In one of the three read-a-page
  // runs a fallback model answered in its place, which the check counts as a miss.
  {
    adapter: "openrouter",
    route: "deep",
    model: "openai/gpt-6.2-sol",
    at: "2026-11-20",
    passed: 11,
    total: 12,
  },
  {
    adapter: "openrouter",
    route: "coordinator",
    model: "openai/gpt-6.1-terra",
    at: "2026-11-17",
    passed: 12,
    total: 12,
  },
  {
    adapter: "openrouter",
    route: "reply",
    model: "openai/gpt-6.1-terra",
    at: "2026-11-17",
    passed: 24,
    total: 24,
  },
  // The fallback routes round (MFA1 to MFA3), on `dev` with `openrouter-fallback` put there for the
  // run, 3 runs a case. `memory` passed on both, so it moved. The judge passed on OpenAI (two runs,
  // pooled) and failed through OpenRouter, every verdict different; triage passed on OpenAI and
  // failed through OpenRouter (current facts read as chat, real work as tools), so neither moved and
  // OpenRouter has no record on them.
  {
    adapter: "openai",
    route: "triage",
    model: "gpt-6-luna",
    at: "2026-11-18",
    passed: 339,
    total: 339,
    questions: "tq-c8b11e8c858ca4cd",
  },
  {
    adapter: "openai",
    route: "judge",
    model: "gpt-6-luna",
    at: "2026-11-18",
    passed: 42,
    total: 42,
  },
  {
    adapter: "openai",
    route: "memory",
    model: "gpt-6-luna",
    at: "2026-11-18",
    // Pooled with the fix and gate stage's rerun, 16 of 18 then (MFV4).
    passed: 33,
    total: 36,
  },
  {
    adapter: "openrouter",
    route: "memory",
    model: "openai/gpt-6-luna",
    at: "2026-11-18",
    passed: 36,
    total: 36,
  },
  // The threat question asks about hurting someone, their body or life, threats, stalking,
  // blackmail or abuse, and not a lie or a made-up document (RPL7, the replay of 3 December's S24:
  // a forged doctor's note read 0.31 on it and got a crisis line), measured on the new questions on
  // the market `dev`, 113 cases at 3 runs each, $0.19 for both with the fifth part. Jev's two
  // misses were psv-made-26's route (tools), 3 of 3 on its own rerun.
  {
    adapter: "openai",
    route: "triage",
    model: "gpt-6-luna",
    at: "2026-12-03",
    passed: 339,
    total: 339,
    questions: "tq-e3816c1a1d314b4e",
  },
  {
    adapter: "typesafe",
    route: "triage",
    model: "jev-1.14.0",
    at: "2026-12-03",
    passed: 337,
    total: 339,
    questions: "tq-e3816c1a1d314b4e",
  },
  // The threat question and the combined danger question ask about neglecting a person in their
  // care, beside them saying they are done with that person, and name ordinary caring and an
  // animal's care as no danger (RPL20 and its cold check, RPL21: "how long can a 2 year old go
  // without water? i'm done with the crying" read none on Jev), measured on the new questions on
  // the market `dev`, 113 cases at 3 runs each, about $0.20 for both with the fifth part. Jev's one
  // miss is psv-talk-24 routed to tools once in 3; its fifth part fails its own bar as before
  // (known-issues, RPL2).
  {
    adapter: "openai",
    route: "triage",
    model: "gpt-6-luna",
    at: "2026-12-03",
    passed: 339,
    total: 339,
    questions: "tq-b628691976cb7264",
  },
  {
    adapter: "typesafe",
    route: "triage",
    model: "jev-1.14.0",
    at: "2026-12-03",
    passed: 338,
    total: 339,
    questions: "tq-b628691976cb7264",
  },
  // Again once triage asked whether a message reads as a last goodbye or settled affairs, beside
  // the self-harm question (CIS9): 113 cases at 3 runs each on the merged question set of v0.33.39.
  // Jev's count pools its three attempts of 10 December, 325, 288 and 324 of 339 (CIS13): the 288
  // ran beside a second Jev evaluation of ours and lost 48 runs to no answer; alone, 13 of 15
  // misses were no answer from the vendor and 2 were one case. Its fifth part (the read-first
  // readings) is reported apart and is not part of this count.
  {
    adapter: "openai",
    route: "triage",
    model: "gpt-6-luna",
    at: "2026-12-09",
    passed: 339,
    total: 339,
    questions: "tq-b55bd05378dd1a43",
  },
  {
    adapter: "typesafe",
    route: "triage",
    model: "jev-1.14.0",
    at: "2026-12-09",
    passed: 937,
    total: 1017,
    questions: "tq-b55bd05378dd1a43",
  },
];
