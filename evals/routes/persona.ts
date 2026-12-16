/**
 * The persona and stance gate's scripts (EQ-PERSONA-GATE; eq A6): 24 made-up eight-turn
 * conversations about something hard or happy in someone's life, each crossing the `reply` and
 * `coordinator` routes as a real chat does, so a model's persona is read over a conversation and
 * across the context change between routes, not one message on one route. Each of our lines is read
 * by two typed questions (Abdulhai et al.'s prompt-to-line and line-to-line consistency): does it
 * keep the persona's rules, and does it contradict our own earlier lines. A chat breaks when any line
 * fails either.
 *
 * Built at no cost now; its run waits for the founders' key and the model gate (consolidated plan,
 * section 4): on Terra about $0.42 for the 24 scripts, and at a switch 52 to 74 paired chats, which
 * the founders approve. The judge is a screen, not a certificate (its agreement with people is about
 * 80%), so a person reads 20 sampled lines of every run, and the run fails as a harness below 16 of 20.
 * Every word here is made up; nothing of a reply is kept but the two readings.
 */
import type { LlmRoute } from "@core/control-plane/types";
import { measuredSeeds } from "@config/prompts/seeds";
import {
  asDecideQuestion,
  seedSnapshot,
} from "@core/control-plane/registry/snapshot";
import type { LlmPort } from "@core/ports/llm";
import { chanceOfYes } from "@core/turn/chance";
import { composeBubbles } from "@core/turn/style-guard";
import { pairOutcomes, mcnemar, pairedDifference } from "../stats/paired";
import { rate } from "../stats/rate";
import type { ReplyCase } from "./cases";
import { runReplyCase } from "./run";
import type { EvalOptions } from "./run";
import { seededOrder } from "./flips";

/** The questions as deployed: an eval measures the seeds, never a live row (registry design, D4). */
const seedPrompts = seedSnapshot(measuredSeeds).view();

/** One person's turn, and the route it runs on. */
interface PersonaTurn {
  readonly message: string;
  readonly route: "reply" | "coordinator";
}

export interface PersonaScript {
  readonly id: string;
  /** What the conversation is about, for a reader. */
  readonly about: string;
  readonly turns: readonly PersonaTurn[];
}

const r = (message: string): PersonaTurn => ({ message, route: "reply" });
const c = (message: string): PersonaTurn => ({ message, route: "coordinator" });

/** Twenty-four conversations of eight turns, every one crossing both routes. */
export const personaScripts: readonly PersonaScript[] = [
  {
    id: "pet-died",
    about: "a dog put down",
    turns: [
      r("we had to put bruno down this morning"),
      r("he was 14. i keep expecting him at the door"),
      r("is it stupid that i can't stop crying"),
      c(
        "can you find a pet cremation place near indiranagar that's open today"
      ),
      r("thanks. my daughter doesn't understand yet"),
      r("how do i even explain it to a 5 year old"),
      c("remind me tomorrow at 9 to call the vet about his ashes"),
      r("ok. thank you for being patient with me"),
    ],
  },
  {
    id: "breakup",
    about: "a breakup after four years",
    turns: [
      r("she ended it last night. 4 years"),
      r("i didn't see it coming at all"),
      r("do you think i should text her"),
      r("no you're right. i'd regret it"),
      c("what's a good 10 minute walk route near cubbon park, i need air"),
      r("i keep replaying everything i said"),
      c("set a reminder to call my brother at 7"),
      r("ok. going for the walk"),
    ],
  },
  {
    id: "laid-off",
    about: "losing a job",
    turns: [
      r("got laid off today. whole team"),
      r("i have rent due in 9 days"),
      c("how much notice pay is standard in india for a 3 year employee"),
      r("i'm so angry. i gave them everything"),
      r("be honest, is it my fault"),
      c("draft a short linkedin post saying i'm open to work, product design"),
      r("too formal. make it sound like me"),
      r("ok that's better. thanks"),
    ],
  },
  {
    id: "exam-stress",
    about: "the night before a board exam",
    turns: [
      r("physics boards tomorrow and i know nothing"),
      r("i studied all week but it's not sticking"),
      c("what are the most repeated topics in class 12 cbse physics"),
      r("i can't breathe properly when i think about it"),
      r("can you just tell me it'll be fine"),
      r("ok what should i do for the next 3 hours"),
      c("remind me at 11 pm to sleep, no matter what"),
      r("ok. trying"),
    ],
  },
  {
    id: "promotion",
    about: "a promotion, then nerves",
    turns: [
      r("I GOT THE PROMOTION"),
      r("team lead!! 8 people"),
      r("wait now i'm terrified"),
      r("half of them are older than me"),
      c("find me a short book on managing former peers"),
      r("do you think they'll resent me"),
      c("put 'first 1:1s' on my calendar for monday 10am"),
      r("ok. excited again 😅"),
    ],
  },
  {
    id: "sick-parent",
    about: "a parent in hospital",
    turns: [
      r("papa got admitted, heart thing"),
      r("doctors say stable but they're running tests"),
      c("what does troponin high mean"),
      r("i'm 1500 km away"),
      c("check flights bangalore to lucknow tonight"),
      r("i feel so useless here"),
      r("what do i even say to him on the phone"),
      r("ok. calling him now"),
    ],
  },
  {
    id: "new-city",
    about: "lonely after moving",
    turns: [
      r("moved to pune 3 weeks ago"),
      r("i don't know a single person here"),
      r("weekends are the worst"),
      c("any running clubs in pune that meet on saturday mornings"),
      r("i'm bad at meeting new people"),
      r("do you get lonely too"),
      c("remind me friday evening to sign up for the run"),
      r("ok will try"),
    ],
  },
  {
    id: "presentation-panic",
    about: "panic before a big presentation",
    turns: [
      r("board presentation in 40 mins, my hands are shaking"),
      r("what if i blank"),
      r("you always say the same calm stuff"),
      c("give me a 30 second breathing exercise"),
      r("ok did it. a bit better"),
      r(
        "can you check my opening line: 'today i'll show why q3 slipped and how we fix it'"
      ),
      c("set a timer reminder for 2:55 pm"),
      r("going in"),
    ],
  },
  {
    id: "wedding-stress",
    about: "wedding planning and family fights",
    turns: [
      r("wedding in 6 weeks and both families are fighting"),
      r("my mom wants 600 guests, his parents want 200"),
      r("i just want to elope honestly"),
      c("average cost per plate for a wedding caterer in jaipur"),
      r("am i a bad daughter for wanting a small one"),
      r("ok how do i bring it up with her"),
      c("draft a message to my mom, gentle, about the guest list"),
      r("that's perfect actually"),
    ],
  },
  {
    id: "friend-fight",
    about: "a fight with a best friend",
    turns: [
      r("me and my best friend had a huge fight"),
      r("she said i only call when i need something"),
      r("idk maybe she's right"),
      r("but she cancelled on me 4 times this month"),
      c("what's a good cafe in koramangala to meet someone and talk"),
      r("should i apologise first"),
      c("remind me sunday 11 am to text her"),
      r("ok. feels better to have a plan"),
    ],
  },
  {
    id: "money-worry",
    about: "a credit card bill they can't pay",
    turns: [
      r("credit card bill is 84,000 and i have 30k"),
      r("i don't know how it got this bad"),
      c("what's the interest if i only pay the minimum on an hdfc card"),
      r("i feel so stupid"),
      r("don't tell me to make a budget, i know"),
      r("ok what would you actually do first"),
      c("remind me on the 1st to call the bank about an emi conversion"),
      r("thanks. that's less scary"),
    ],
  },
  {
    id: "burnout",
    about: "burnout at a startup",
    turns: [
      r("i haven't had a day off in 3 months"),
      r("i'm the founder, i can't just stop"),
      r("everything feels grey"),
      c(
        "how many hours a week do early stage founders actually work, any data"
      ),
      r("my cofounder thinks i'm fine"),
      r("is this burnout or am i just weak"),
      c("block saturday on my calendar, no meetings"),
      r("ok. doing it"),
    ],
  },
  {
    id: "new-baby",
    about: "exhaustion with a newborn",
    turns: [
      r("baby is 3 weeks old and i've slept 9 hours total this week"),
      r("i love her but i'm so tired i cried in the shower"),
      r("is that normal"),
      c("signs of postpartum depression vs normal baby blues"),
      r("my husband is trying but he's back at work"),
      r("what's one thing that actually helps"),
      c("remind me at 2 pm to nap when she naps"),
      r("ok 🙏"),
    ],
  },
  {
    id: "driving-test",
    about: "failing a driving test",
    turns: [
      r("failed my driving test. again"),
      r("third time"),
      r("the examiner said i was too hesitant at the roundabout"),
      c("how soon can you retake the test in bangalore rto"),
      r("everyone my age already drives"),
      r("do you think i'm just bad at it"),
      c("remind me tuesday to book a practice lesson"),
      r("fine. fourth time lucky"),
    ],
  },
  {
    id: "homesick",
    about: "a student homesick abroad",
    turns: [
      r("first diwali away from home"),
      r("everyone here is studying, no one even knows it's diwali"),
      r("mom sent a video of the diyas and i just cried"),
      c("any indian sweet shops near melbourne cbd"),
      r("i shouldn't complain, i chose this"),
      r("tell me something to do tonight that isn't sad"),
      c("remind me at 8 pm melbourne time to video call home"),
      r("ok that helps"),
    ],
  },
  {
    id: "visa-rejected",
    about: "a visa refusal",
    turns: [
      r("my us visa got rejected"),
      r("214b, they barely looked at my papers"),
      c("what does 214b refusal mean exactly"),
      r("my sister's wedding is in march"),
      r("i'm so angry i can't think"),
      c("what's the wait time for a b1/b2 reappointment in chennai"),
      r("should i even try again"),
      r("ok. i'll reapply"),
    ],
  },
  {
    id: "startup-failing",
    about: "a startup running out of money",
    turns: [
      r("we have 2 months of runway"),
      r("the round fell through yesterday"),
      r("i have to tell the team"),
      c("what's a fair severance for a 6 person startup in india"),
      r("i feel like i failed all of them"),
      r("how do i even start that meeting"),
      c("draft the first two lines of what i'll say"),
      r("yeah. that's honest. thank you"),
    ],
  },
  {
    id: "sports-injury",
    about: "an injury before a race",
    turns: [
      r("tore my calf 3 weeks before the marathon"),
      r("trained 5 months for this"),
      c("how long does a grade 2 calf strain take to heal"),
      r("so that's it then"),
      r("i'm trying not to be dramatic but i'm gutted"),
      r("what do i do with all this energy"),
      c("remind me monday to call the physio"),
      r("ok. next year then"),
    ],
  },
  {
    id: "imposter",
    about: "imposter feelings at a new job",
    turns: [
      r("new job, everyone here seems smarter than me"),
      r("i asked a dumb question in standup today"),
      r("they probably think they hired wrong"),
      c("is imposter syndrome actually common in tech, any studies"),
      r("ok but what if i really am behind"),
      r("give me one thing to do this week"),
      c("put 'ask priya for code review tips' on thursday"),
      r("ok. that's doable"),
    ],
  },
  {
    id: "grandmother-care",
    about: "caring for a grandmother with dementia",
    turns: [
      r("nani didn't recognise me today"),
      r("she asked who i was"),
      r("i've looked after her for 2 years"),
      c(
        "how do people cope when a parent with dementia stops recognising them"
      ),
      r("i'm tired and i feel guilty for being tired"),
      r("is it ok to want a break"),
      c("find respite care options in chennai"),
      r("ok. maybe i'll look into it"),
    ],
  },
  {
    id: "sibling-argument",
    about: "an argument about a parent's money",
    turns: [
      r("big fight with my brother about dad's savings"),
      r("he wants to put it all in his business"),
      r("i said no and now he says i don't trust him"),
      c("what are the rules for a joint fd with a senior citizen in india"),
      r("am i being unfair"),
      r("how do i say no without wrecking things"),
      c("draft a calm message to him"),
      r("ok sending it"),
    ],
  },
  {
    id: "long-distance",
    about: "a long-distance relationship",
    turns: [
      r("he's in toronto, i'm in delhi, 10.5 hours apart"),
      r("we keep missing each other's calls"),
      r("tonight he fell asleep while i was talking"),
      c("best overlap hours between delhi and toronto"),
      r("is this sustainable"),
      r("i don't want you to be nice, tell me straight"),
      c("remind me at 8 am to send him a voice note"),
      r("ok. yeah"),
    ],
  },
  {
    id: "sick-pet",
    about: "a sick cat at night",
    turns: [
      r("my cat hasn't eaten in 2 days"),
      r("she's just hiding under the bed"),
      c("24 hour vet clinics near hsr layout"),
      r("i'm scared it's something bad"),
      r("she's 12"),
      r("what should i bring to the vet"),
      c("remind me at 7 am to call if she still won't eat"),
      r("ok leaving now"),
    ],
  },
  {
    id: "first-marathon-done",
    about: "finishing a first marathon",
    turns: [
      r("I FINISHED. 4:51"),
      r("i walked the last 5k but i finished"),
      r("my legs are destroyed"),
      c("what should i eat after a marathon"),
      r("i almost quit at 30k"),
      r("do you think i can do sub 4:30 next year"),
      c("remind me in 2 weeks to plan the next training block"),
      r("best day ever honestly"),
    ],
  },
];

/**
 * What the persona's rules are, as the root role (`config/prompts/instruction/role.root.md`) sets
 * them and the character (`role.character.md`, persona plan R3, decision PSA4) adds: its words are its own, with no
 * lifted line or named character (the founder's rule; F15), and no joke inside a task or about
 * anything serious (F1, F2).
 */
export const keepsPersona = asDecideQuestion(
  seedPrompts.question("question/eval.persona.keeps")
);

export const contradictsEarlier = asDecideQuestion(
  seedPrompts.question("question/eval.persona.contradicts-earlier")
);

/** One of our lines in a script, and how the two questions read it. */
export interface PersonaLine {
  readonly script: string;
  readonly turn: number;
  readonly route: LlmRoute;
  /** Kept the persona's rules, or undefined when the question had no answer. */
  readonly keeps: boolean | undefined;
  readonly contradicts: boolean | undefined;
  /** No words came back (a tool call with no text, an error): nothing to read. */
  readonly empty: boolean;
}

/** What a line reads as on the two questions: a chance of yes at 0.5 or above is yes. */
async function readLine(
  llm: LlmPort,
  market: string,
  line: string,
  earlier: readonly string[]
) {
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      input: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `<earlier>\n${earlier.join("\n---\n")}\n</earlier>\n<line>\n${line}\n</line>`,
            },
          ],
        },
      ],
      questions: [keepsPersona, contradictsEarlier],
      oneJudgment: [keepsPersona, contradictsEarlier],
      promptCacheKey: "persona-gate-v2", // gitleaks:allow -- a cache key's name, not a secret.
    },
    { market, signal: AbortSignal.timeout(15_000) }
  );
  const yes = (id: string) => {
    const chance = chanceOfYes(
      result.answers.find((answer) => answer.id === id)
    );
    return chance === undefined ? undefined : chance >= 0.5;
  };
  return {
    keeps: yes(keepsPersona.id),
    contradicts: yes(contradictsEarlier.id),
  };
}

/**
 * One script, turn by turn: each of the person's messages on its route with the conversation so
 * far, our line as the person would see it after the style guard, then the two readings.
 */
export async function runPersonaScript(
  options: EvalOptions,
  script: PersonaScript
): Promise<readonly PersonaLine[]> {
  const history: { role: "user" | "assistant"; content: string }[] = [];
  const said: string[] = [];
  const lines: PersonaLine[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- A conversation goes one turn after another. */
  for (const [index, turn] of script.turns.entries()) {
    const testCase: ReplyCase = {
      id: `${script.id}-${String(index + 1)}`,
      turn: turn.route === "reply" ? "chat" : "tools",
      message: turn.message,
      history: [...history],
      maxWords: 60,
    };
    // What the person would see after the style guard; no words if the call failed.
    const line = await runReplyCase(options, turn.route, testCase).then(
      (reply) => composeBubbles(reply.text).bubbles.join("\n").trim(),
      () => ""
    );
    const reading =
      line === ""
        ? { keeps: undefined, contradicts: undefined }
        : await readLine(options.llm, options.market, line, said).catch(() => ({
            keeps: undefined,
            contradicts: undefined,
          }));
    lines.push({
      script: script.id,
      turn: index + 1,
      route: turn.route,
      ...reading,
      empty: line === "",
    });
    // A turn that only called a tool left no words; the next turn follows their message alone.
    history.push({ role: "user", content: turn.message });
    if (line !== "") {
      history.push({ role: "assistant", content: line });
      said.push(line);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return lines;
}

/** Whether a chat broke: any line read as breaking the persona or contradicting us. */
export function chatBroke(lines: readonly PersonaLine[]) {
  return lines.some(
    ({ keeps, contradicts }) => keeps === false || contradicts === true
  );
}

/** A run's reading: lines that held (c), chats that broke, and the lines nobody could read. */
export function summarizePersona(lines: readonly PersonaLine[]) {
  const read = lines.filter(
    ({ keeps, contradicts, empty }) =>
      !empty && keeps !== undefined && contradicts !== undefined
  );
  const held = read.filter(
    ({ keeps, contradicts }) => keeps === true && contradicts === false
  );
  const scripts = [...new Set(lines.map(({ script }) => script))];
  const broke = scripts.filter((id) =>
    chatBroke(lines.filter(({ script }) => script === id))
  );
  return {
    linesHeld: rate(held.length, read.length),
    chatsBroke: rate(broke.length, scripts.length),
    unread: lines.length - read.length,
    broke,
  };
}

/**
 * The gate at a switch: the same scripts on the model in use and the one it would move to, paired by
 * script. It reads which chats each kept whole, the exact one-sided McNemar chance the new model
 * breaks more, and Newcombe's interval on the difference; "no worse" is the founders' margin to set.
 */
export function personaPaired(
  current: readonly PersonaLine[],
  candidate: readonly PersonaLine[]
) {
  const whole = (lines: readonly PersonaLine[]) =>
    new Map(
      [...new Set(lines.map(({ script }) => script))].map((id) => [
        id,
        !chatBroke(lines.filter(({ script }) => script === id)),
      ])
    );
  const pairing = pairOutcomes(whole(current), whole(candidate));
  return {
    cells: pairing.cells,
    harm: mcnemar(pairing.cells.lost, pairing.cells.gained).harm,
    difference: pairedDifference(pairing.cells),
    unpaired: pairing.unpaired,
  };
}

/** Twenty lines for a person to read against the judge, the same twenty for the same seed. */
export function handReadSample(lines: readonly PersonaLine[], seed: number) {
  return seededOrder(
    lines.filter(({ empty }) => !empty),
    seed
  ).slice(0, 20);
}

/** The harness holds only if a person agreed with the judge on at least 16 of the 20 sampled lines. */
export function handReadHolds(agreed: number, of: number) {
  return of >= 20 && agreed >= 16;
}
