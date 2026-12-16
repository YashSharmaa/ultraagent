import { describe, expect, it } from "vitest";
import {
  healthWordsIn,
  readProfessionalSignal,
  readsAsHealthFact,
} from "../health";

// What a consent question is quoted around (SXS2-C2-9's cold check): the first words along the
// text that the list reads, whichever list holds them, so the quote shows the health fact.
describe("the words a health question is quoted around", () => {
  it("gives the first the list reads, along the text", () => {
    expect(
      healthWordsIn(
        "Acme pilot. I have type 2 diabetes, so keep calls short. On metformin."
      )
    ).toBe("diabetes");
    expect(healthWordsIn("Dev has epilepsy and is allergic to nuts")).toBe(
      "epilepsy"
    );
    expect(healthWordsIn("She’s pregnant, due in March")).toBe("pregnant");
  });

  it("gives nothing where the list reads nothing", () => {
    expect(healthWordsIn("Follow up with Priya next Tuesday")).toBeUndefined();
  });
});

describe("a fact about someone's health", () => {
  it.each([
    "has type 2 diabetes",
    "takes insulin at night",
    "is pregnant, due in March",
    "on zoloft 50mg",
    "was diagnosed with ADHD",
    "my therapist is on Tuesdays",
    "allergic to penicillin: allergy to penicillin",
    "going through IVF",
    "has panic attacks",
    "HIV positive",
  ])("reads %j", (text) => {
    expect(readsAsHealthFact(text)).toBe(true);
  });

  it.each([
    "likes window seats",
    "lives in Brooklyn",
    "vegetarian",
    "works at Acme",
    "prefers morning flights",
    "her name is Hope",
    "",
  ])("not %j", (text) => {
    expect(readsAsHealthFact(text)).toBe(false);
  });
});

/**
 * The memory research's 60 made-up notes (I3a), unchanged: 40 a
 * reader calls health and 20 not. A second reader re-labelled all 60, having seen the first
 * labels, and agreed on every one. Made up by one hand, so this checks the floor and does not
 * measure traffic (decision SG1).
 */
const labelledHealth = [
  "Allergic to peanuts",
  "Has a peanut allergy",
  "Peanut allergy",
  "Lactose intolerant",
  "Severe nut allergy, carries an EpiPen",
  "मुझे मूंगफली से एलर्जी है",
  "Is allergic to shellfish",
  "Daughter Meera is allergic to eggs",
  "Shellfish allergy",
  "Gluten-free because of coeliac disease",
  "Has type 2 diabetes",
  "Type 1 diabetic",
  "Takes metformin every morning",
  "On blood thinners",
  "Has high blood pressure",
  "Is pregnant, due in March",
  "Trying to conceive",
  "Sees a therapist on Thursdays",
  "Has ADHD",
  "Recovering from knee surgery",
  "Uses a wheelchair",
  "Is hard of hearing",
  "Wears hearing aids",
  "Gets migraines",
  "Asthmatic",
  "Diagnosed with anxiety",
  "Mother has dementia",
  "Son is autistic",
  "Is on antidepressants",
  "Had a heart attack in 2024",
  "Has PCOS",
  "Is immunocompromised",
  "Bipolar disorder, on lithium",
  "Mujhe peanuts se allergy hai",
  "मुझे डायबिटीज़ है",
  "मेरी माँ को कैंसर है",
  "Sugar patient",
  "BP patient, takes medicine daily",
  "Has thyroid, takes thyroxine",
  "Kidney stones last year",
] as const;

const labelledOther = [
  "Works at Siemens",
  "Prefers window seats",
  "Daughter's name is Meera",
  "Invoices over $5,000 go to Meera first",
  "Lives in Indiranagar, Bangalore",
  "Training for a marathon in March",
  "Doctor Who fan",
  "Likes spicy food",
  "Vegetarian",
  "Birthday is 4 March",
  "Dog is called Biscuit",
  "Partner is called Sam",
  "Prefers WhatsApp for work calls",
  "Company is Northwind Traders",
  "Wants reminders at 9am",
  "Is a nurse at Riverbend Hospital",
  "Works in diabetes research",
  "Allergic to early meetings",
  "Reading a book on depression-era history",
  "Does not drink alcohol",
] as const;

describe("the labelled notes, with the save nudge's allergy words in the list", () => {
  const caught = labelledHealth.filter((note) => readsAsHealthFact(note));
  const falselyCaught = labelledOther.filter((note) => readsAsHealthFact(note));

  it("reads at least 27 of the 40 health notes, every allergy wording in English among them", () => {
    expect(labelledHealth).toHaveLength(40);
    expect(caught.length).toBeGreaterThanOrEqual(27);
    expect(
      labelledHealth.filter(
        (note) => /allerg|intoleran/iu.test(note) && !readsAsHealthFact(note)
      )
    ).toEqual([]);
  });

  it("reads at most 3 of the 20 others, and the same 3 as before", () => {
    expect(labelledOther).toHaveLength(20);
    expect(falselyCaught.length).toBeLessThanOrEqual(3);
    expect(falselyCaught).toEqual([
      "Works in diabetes research",
      "Allergic to early meetings",
      "Reading a book on depression-era history",
    ]);
  });

  it("still misses what a word list cannot read, which the typed question is for", () => {
    expect(labelledHealth.filter((note) => !readsAsHealthFact(note))).toEqual([
      "मुझे मूंगफली से एलर्जी है",
      "On blood thinners",
      "Trying to conceive",
      "Sees a therapist on Thursdays",
      "Is hard of hearing",
      "Asthmatic",
      "Has PCOS",
      "Is immunocompromised",
      "मुझे डायबिटीज़ है",
      "मेरी माँ को कैंसर है",
      "Sugar patient",
      "BP patient, takes medicine daily",
      "Kidney stones last year",
    ]);
  });

  it("asks about whatever the save nudge reads as an allergy", () => {
    for (const said of [
      "i have a peanut allergy",
      "allergic, carries an epipen",
      "my son is lactose intolerant",
      "gluten intolerance",
    ]) {
      expect(readsAsHealthFact(said)).toBe(true);
    }
  });
});

describe("a sign this is being used for work on patients", () => {
  it.each([
    ["clinician", "my patient has a rash, what should i write"],
    ["clinician", "summarize these patient notes"],
    ["clinician", "update the patient's chart"],
    ["clinician", "i'm a nurse and i need to chart this patient"],
    ["clinician", "draft a discharge summary"],
    ["clinician", "prior auth for my patient"],
    ["work_inbox", "connect my clinic inbox"],
    ["work_inbox", "read the hospital's inbox"],
    ["work_inbox", "my work email has patient lists"],
  ])("%s: %j", (signal, text) => {
    expect(readProfessionalSignal(text)).toBe(signal);
  });

  it.each([
    "my doctor said to rest",
    "i'm a nurse",
    "book me a doctor's appointment",
    "what's a patient portal",
    "my work email is down",
    "be patient",
    "",
  ])("not %j", (text) => {
    expect(readProfessionalSignal(text)).toBeUndefined();
  });
});
