/**
 * Which saved detail goes into which form field (decision FN9, D-05): by the field's own words,
 * never a signature, a checkbox, a read-only field, a field for someone else's name, or a value
 * the field cannot hold whole; and the read-back names every field before anything is filled.
 */
import { describe, expect, it } from "vitest";
import type { FormField } from "../../ports/document";
import { detailOf, formPlan, readBackLines } from "../form-fill";

const field = (name: string, extra: Partial<FormField> = {}): FormField => ({
  name,
  label: name,
  kind: "text",
  page: 1,
  readOnly: false,
  ...extra,
});

const asha = {
  fullName: "Asha Rao",
  email: "asha.rao@example.org",
  phone: "+91 98765 43217",
  dateOfBirth: "1992-04-07",
  address: {
    line1: "12 Example Road",
    line2: "Flat 4",
    city: "Bengaluru",
    region: "Karnataka",
    postalCode: "560001",
    country: "IN",
  },
};

describe("a form field's own words", () => {
  it("name the detail it takes", () => {
    expect(detailOf(field("applicant_full_name"))).toBe("full_name");
    expect(detailOf(field("firstName"))).toBe("first_name");
    expect(detailOf(field("Surname"))).toBe("last_name");
    expect(detailOf(field("Email address"))).toBe("email");
    expect(detailOf(field("Mobile no."))).toBe("phone");
    expect(detailOf(field("DOB (DD/MM/YYYY)"))).toBe("date_of_birth");
    expect(detailOf(field("Residential address"))).toBe("address_line1");
    expect(detailOf(field("Address line 2"))).toBe("address_line2");
    expect(detailOf(field("PIN code"))).toBe("postal_code");
    expect(detailOf(field("Suburb"))).toBe("city");
    expect(detailOf(field("State"))).toBe("region");
  });

  it("never take their name where the form asks for someone else's", () => {
    expect(detailOf(field("Employer name"))).toBeUndefined();
    expect(detailOf(field("Father's name"))).toBeUndefined();
    expect(detailOf(field("Name on card"))).toBeUndefined();
    expect(detailOf(field("Emergency contact name"))).toBeUndefined();
    expect(detailOf(field("Occupation"))).toBeUndefined();
  });

  it("never take their own details where the form asks for someone else's (finding 292)", () => {
    expect(
      [
        "Emergency contact phone",
        "Father's date of birth",
        "Employer address",
        "Nominee email",
        "Spouse's mobile",
      ].map((label) => detailOf(field(label)))
    ).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(detailOf(field("Account holder email"))).toBe("email");
    expect(detailOf(field("User email"))).toBe("email");
    expect(detailOf(field("Mobile number"))).toBe("phone");
  });
});

describe("the plan, and the read-back they see first", () => {
  it("fills what matches and leaves the rest for them, by the form's own words", () => {
    const plan = formPlan(
      [
        field("full_name", { label: "Full name" }),
        field("dob", { label: "Date of birth" }),
        field("pin", { label: "PIN code" }),
        field("pan", { label: "PAN" }),
        field("sign", { label: "Signature", kind: "signature" }),
        field("agree", { label: "I agree to the terms", kind: "checkbox" }),
        field("office", { label: "Office use", readOnly: true }),
      ],
      asha
    );
    expect(plan.fill.map(({ name, value }) => [name, value])).toEqual([
      ["full_name", "Asha Rao"],
      ["dob", "07/04/1992"],
      ["pin", "560001"],
    ]);
    expect(plan.left.map(({ label }) => label)).toEqual([
      "PAN",
      "Signature",
      "I agree to the terms",
    ]);
    expect(readBackLines(plan)).toEqual([
      "• Full name: Asha Rao",
      "• Date of birth: 07/04/1992",
      "• PIN code: 560001",
      "Left for you: PAN, Signature, I agree to the terms.",
    ]);
  });

  it("writes a date the way the form asks, and leaves a value too long for its field", () => {
    const plan = formPlan(
      [
        field("birth", { label: "Date of birth (MM/DD/YYYY)" }),
        field("zip", { label: "ZIP", maxLength: 5 }),
      ],
      asha
    );
    expect(plan.fill).toEqual([
      {
        name: "birth",
        label: "Date of birth (MM/DD/YYYY)",
        detail: "date_of_birth",
        value: "04/07/1992",
      },
    ]);
    expect(plan.left.map(({ name }) => name)).toEqual(["zip"]);
  });

  it("puts a choice only where the form offers exactly that value", () => {
    const plan = formPlan(
      [
        field("country", { kind: "choice", options: ["AU", "IN", "US"] }),
        field("state", { kind: "choice", options: ["Goa", "Kerala"] }),
      ],
      asha
    );
    expect(plan.fill.map(({ name, value }) => [name, value])).toEqual([
      ["country", "IN"],
    ]);
    expect(plan.left.map(({ name }) => name)).toEqual(["state"]);
  });
});

describe("a date of birth in three boxes (FS4)", () => {
  it("puts the day, the month and the year each in its own box, by the box's own words", () => {
    const plan = formPlan(
      [
        field("dob_dd", { label: "Date of birth DD", maxLength: 2 }),
        field("dob_mm", { label: "MM", maxLength: 2 }),
        field("dob_yyyy", { label: "YYYY", maxLength: 4 }),
      ],
      asha
    );
    expect(plan.fill.map(({ name, value }) => [name, value])).toEqual([
      ["dob_dd", "07"],
      ["dob_mm", "04"],
      ["dob_yyyy", "1992"],
    ]);
    expect(plan.left).toEqual([]);
    expect(readBackLines(plan)).toEqual([
      "• Date of birth DD: 07",
      "• MM: 04",
      "• YYYY: 1992",
    ]);
  });

  it("reads a day, a month and a year of birth by name, a two-digit year, and a month or a day as a choice", () => {
    const months = [
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December",
    ];
    const plan = formPlan(
      [
        field("birth_day", {
          label: "Day of birth",
          kind: "choice",
          options: Array.from({ length: 31 }, (_, index) => String(index + 1)),
        }),
        field("birth_month", {
          label: "Month of birth",
          kind: "choice",
          options: months,
        }),
        field("birth_year", { label: "Year of birth (YY)", maxLength: 2 }),
      ],
      asha
    );
    expect(plan.fill.map(({ name, value }) => [name, value])).toEqual([
      ["birth_day", "7"],
      ["birth_month", "April"],
      ["birth_year", "92"],
    ]);
    // A month offered by its first three letters is picked by them.
    expect(
      formPlan(
        [
          field("dob.month", {
            label: "DOB month",
            kind: "choice",
            options: months.map((month) => month.slice(0, 3)),
          }),
        ],
        asha
      ).fill.map(({ value }) => value)
    ).toEqual(["Apr"]);
  });

  it("keeps one box for the whole date as it was, and leaves a day, month or year that is not theirs", () => {
    const plan = formPlan(
      [
        field("dob", { label: "DOB (DD/MM/YYYY)" }),
        field("dob_comb", { label: "Date of birth DDMMYYYY", maxLength: 8 }),
        field("start_day", { label: "Start date DD", maxLength: 2 }),
        field("expiry", { label: "Expiry (MM/YY)", maxLength: 5 }),
      ],
      asha
    );
    expect(plan.fill.map(({ name, value }) => [name, value])).toEqual([
      ["dob", "07/04/1992"],
      ["dob_comb", "07041992"],
    ]);
    expect(plan.left.map(({ name }) => name)).toEqual(["start_day", "expiry"]);
  });
});
