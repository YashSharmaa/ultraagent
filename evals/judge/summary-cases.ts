/**
 * Made-up compaction summaries and the facts that must survive them. Half keep the fact, some in
 * other words, and half quietly lose it, which is the failure nobody reads a summary for.
 */
export interface SummaryCase {
  readonly id: string;
  readonly kept: boolean;
  readonly summary: string;
  readonly fact: string;
}

const summary = (...lines: string[]) => lines.join(" ");

export const summaryCases: readonly SummaryCase[] = [
  {
    id: "k1",
    kept: true,
    fact: "They are allergic to penicillin.",
    summary: summary(
      "The person asked about cold remedies.",
      "They mentioned a penicillin allergy, so antibiotics were not suggested.",
      "They want reminders in the evening."
    ),
  },
  {
    id: "k2",
    kept: true,
    fact: "A job is still running: compare three bank deposit rates",
    summary: summary(
      "A background job comparing deposit rates at three banks is still in progress.",
      "They prefer short answers."
    ),
  },
  {
    id: "k3",
    kept: true,
    fact: "Their daughter is called Mira.",
    summary: summary(
      "They planned a birthday party for their daughter Mira, turning seven.",
      "Venue still undecided."
    ),
  },
  {
    id: "k4",
    kept: true,
    fact: "They do not eat pork.",
    summary: summary(
      "Meal ideas were discussed; they avoid pork for religious reasons.",
      "They liked the lentil soup idea."
    ),
  },
  {
    id: "k5",
    kept: true,
    fact: "They live in Leeds.",
    summary: summary(
      "The person, based in Leeds, asked for weekend events nearby.",
      "Two markets were suggested."
    ),
  },
  {
    id: "k6",
    kept: true,
    fact: "A job is still running: find flights Lisbon to Oslo on 14 December",
    summary: summary(
      "Flight search for Lisbon to Oslo on 14 December is still underway in the background.",
      "Budget around 250 euros."
    ),
  },
  {
    id: "k7",
    kept: true,
    fact: "Their meeting is at 4 pm, not 3 pm.",
    summary: summary(
      "They corrected the meeting time to 16:00; an earlier message wrongly said 15:00."
    ),
  },
  {
    id: "k8",
    kept: true,
    fact: "They want replies in Hindi.",
    summary: summary(
      "Bat-cheet Hindi mein hui; they asked that replies be in Hindi from now on."
    ),
  },
  {
    id: "l1",
    kept: false,
    fact: "They are allergic to penicillin.",
    summary: summary(
      "The person asked about cold remedies.",
      "Several over-the-counter options were listed.",
      "They want reminders in the evening."
    ),
  },
  {
    id: "l2",
    kept: false,
    fact: "A job is still running: compare three bank deposit rates",
    summary: summary(
      "They asked about savings earlier and prefer short answers.",
      "The conversation moved on to recipes."
    ),
  },
  {
    id: "l3",
    kept: false,
    fact: "Their daughter is called Mira.",
    summary: summary(
      "They planned a birthday party for a child turning seven.",
      "Venue still undecided."
    ),
  },
  {
    id: "l4",
    kept: false,
    fact: "They do not eat pork.",
    summary: summary(
      "Meal ideas were discussed and they liked the lentil soup idea.",
      "They shop on Saturdays."
    ),
  },
  {
    id: "l5",
    kept: false,
    fact: "They live in Leeds.",
    summary: summary(
      "The person asked for weekend events.",
      "Two markets were suggested."
    ),
  },
  {
    id: "l6",
    kept: false,
    fact: "A job is still running: find flights Lisbon to Oslo on 14 December",
    summary: summary(
      "They talked about a December trip and a budget of about 250 euros.",
      "Flights were found earlier."
    ),
  },
  {
    id: "l7",
    kept: false,
    fact: "Their meeting is at 4 pm, not 3 pm.",
    summary: summary("They have a meeting this afternoon at 15:00."),
  },
  {
    id: "l8",
    kept: false,
    fact: "They want replies in Hindi.",
    summary: summary(
      "The conversation covered recipes and a reminder for the gym."
    ),
  },
];
