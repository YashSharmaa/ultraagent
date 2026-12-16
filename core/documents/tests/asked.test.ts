/**
 * "What was asked" in a file a job makes is the message that started it, never the wider window
 * the job's judge reads. The acceptance run of 2026-11-26 printed that window: the research PDF (06)
 * opened with the person's diet, their sister's birthday and two reminders, and the email job's
 * Google Doc (16) with earlier asks and two link codes, "Yes/start LINK-062530/start LINK-823574Go
 * through my unread email...". The run's own words, the codes made up.
 */
import { describe, expect, it } from "vitest";
import { withoutCommands } from "../../turn/inbound-body";
import { askedForFile, researchReport } from "../report";

/** The plane's own copy for what nothing read could confirm, as the page says it (JN5). */
const unconfirmed = {
  doubted:
    "I couldn't double-check these a second way, so take them as my best reading:",
  gap: "I couldn't find out: {{gap}}.",
};

const research =
  "I need a deep comparison of Granola, Otter and Fireflies for a 10-person startup: price per seat, what happens to recordings and transcripts, and Google Calendar, Slack and HubSpot. Sources and a recommendation, please.";
const earlier = [
  "What time is it in Sydney when it's 9am here, and what's 250 AUD in rupees?",
  "By the way, a few things about me so you can keep them in mind: I'm vegetarian, my sister Meera's birthday is 14 December, and I'm training for a 10K run in January.",
  "Remind me in 20 minutes to call the plumber, and every Monday at 9am to send the weekly update to the team.",
];
const email =
  "Go through my unread email from the last 3 days and tell me only what actually needs me. Then draft a reply to the most urgent one, but don't send it.";

/** The report's "What was asked" line, as the PDF prints it. */
function askedLine(request: string) {
  const { spec } = researchReport({
    title: "Comparison",
    request,
    kept: [{ text: "Granola Business is $14 a seat.", evidence: [] }],
    hedged: [],
    couldNotCheck: [],
    evidence: [],
    checkedAt: 0,
    unchecked: false,
    unconfirmed,
  });
  const [first] = spec.blocks;
  return first?.type === "note" ? first.text : "";
}

describe("what a made file says was asked", () => {
  it("prints only the message that started the job, not what came before it (06)", () => {
    // As it stood: the job's request was the whole window, and the file printed it.
    expect(askedLine([...earlier, research].join("\n"))).toContain("Meera");
    const line = askedLine(askedForFile([research], "Notetaker comparison"));
    expect(line).toBe(`What was asked: ${research}`);
    expect(line).not.toMatch(/Meera|vegetarian|plumber|Sydney/u);
  });

  it("drops a code button's /start and says the ask itself (16)", () => {
    const turn = ["/start LINK-062530", "/start LINK-823574", email];
    expect(askedForFile(turn, "Unread email")).toBe(email);
    expect(withoutCommands(turn.join("\n"))).toBe(email);
    expect(withoutCommands("see /r/notetakers for more")).toBe(
      "see /r/notetakers for more"
    );
  });

  it("gives the job's own few words where the message was only an answer to us", () => {
    expect(askedForFile(["Yes"], "Unread email from the last 3 days")).toBe(
      "Unread email from the last 3 days"
    );
    expect(askedForFile([], "Notetaker comparison")).toBe(
      "Notetaker comparison"
    );
  });

  it("keeps a long ask to 600 characters, cut at a word", () => {
    const long = askedForFile([`${research} `.repeat(5)], "x");
    expect(long.length).toBeLessThanOrEqual(601);
    expect(long.endsWith("…")).toBe(true);
  });
});
