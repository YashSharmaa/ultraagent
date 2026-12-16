/**
 * The share gate's reading of what a value is (decision BW42): a calendar day going into a field
 * that is a date's is no detail of theirs, and a phone is read as phones are written, without
 * swallowing dates, order numbers, postcodes and prices. Fails closed both ways: anything that
 * could be their phone, a card's number, or a day that could be their date of birth stays gated.
 */
import { describe, expect, it } from "vitest";
import { scanForCards } from "../../safety/card-guard";
import { personalKindOf, readsAsDay, readsAsPhone } from "../steps";

describe("values that are no detail of theirs pass (BW42)", () => {
  const dates = [
    "2027-01-15",
    "2027/01/15",
    "15/01/2027",
    "01-15-27",
    "15.01.2027",
    "15 01 2027",
    "1/2/2027",
  ];
  for (const day of dates) {
    it(`a day into a date's field: ${day}`, () => {
      expect(readsAsDay(day)).toBe(true);
      expect(personalKindOf("date", day)).toBeUndefined();
    });
  }

  const others = [
    // Order numbers and references.
    "#100234567",
    "ORD-2027-00042",
    "112-3456789-1234567",
    "A1B2C3D4E5",
    "QF401",
    // Postcodes.
    "2000",
    "110001",
    "560 001",
    "SW1A 1AA",
    "94105",
    // Prices.
    "12999.00",
    "12 999.00",
    "1,299.00",
    "₹2,499",
    "$12.50",
    // A party, a time, a seat.
    "2",
    "10:30",
    "12A",
  ];
  for (const value of others) {
    it(`no detail of theirs: ${value}`, () => {
      expect(personalKindOf("text", value)).toBeUndefined();
      expect(personalKindOf(undefined, value)).toBeUndefined();
    });
  }

  it("counts twenty and more", () => {
    expect(dates.length + others.length).toBeGreaterThanOrEqual(20);
  });
});

describe("every shape of their phone, a card's number and their date of birth stays gated (BW42)", () => {
  const phones = [
    "+61 412 345 678",
    "0412 345 678",
    "0412345678",
    "(02) 9374 4000",
    "+1 415-555-0100",
    "415.555.0100",
    "+91 98765 43210",
    "98765-43210",
    "01 23 45 67 89",
    "555-1234",
    "+442079460958",
    "0011 61 412 345 678",
    "00 91 98765 43210",
    "011 44 20 7946 0958",
  ];
  for (const phone of phones) {
    it(`a phone: ${phone}`, () => {
      expect(readsAsPhone(phone)).toBe(true);
      expect(personalKindOf("text", phone)).toBe("phone");
      expect(personalKindOf(undefined, phone)).toBe("phone");
      // A phone is no day, whatever field it goes into.
      expect(personalKindOf("date", phone)).toBe("phone");
    });
  }

  it("a phone field takes a phone whatever is typed", () => {
    expect(personalKindOf("tel", "2027-01-15")).toBe("phone");
    expect(personalKindOf("tel", "anything")).toBe("phone");
  });

  for (const birth of ["1990-05-12", "12/05/1990", "12.05.1990", "5-12-90"]) {
    it(`a date of birth in a field that asks for one: ${birth}`, () => {
      expect(personalKindOf("bday", birth)).toBe("birthday");
    });
    it(`a day in a field that says nothing of dates could be theirs: ${birth}`, () => {
      expect(personalKindOf(undefined, birth)).toBe("birthday");
      expect(personalKindOf("text", birth)).toBe("birthday");
    });
  }

  it("each part of a date of birth, by the field's own kind", () => {
    expect(personalKindOf("bday-year", "1990")).toBe("birthday");
    expect(personalKindOf("bday-month", "05")).toBe("birthday");
    expect(personalKindOf("bday-day", "12")).toBe("birthday");
  });

  it("a day that does not exist is not a day, and stays gated as a phone could be", () => {
    expect(readsAsDay("2027-02-30")).toBe(false);
    expect(personalKindOf("date", "2027-13-45")).toBe("phone");
  });

  for (const card of [
    "4111 1111 1111 1111",
    "4111111111111111",
    "5555-5555-5555-4444",
    "378282246310005",
    "3782 822463 10005",
  ]) {
    it(`a card's number is found to refuse: ${card}`, () => {
      expect(scanForCards(card).findings).toContain("card_number");
    });
  }
});

describe("a day is judged by its value as well as its field (BW46)", () => {
  // 4 December 2026, so the bound is 4 December 2016.
  const today = Date.UTC(2026, 11, 4);

  for (const birth of [
    "1990-05-12",
    "12/05/1990",
    "05-12-1990",
    "12.05.1990",
    "5-12-90",
    "12 May 1990",
    "12th May, 1990",
    "May 12, 1990",
    "12-May-1990",
    "2016-12-03",
  ]) {
    it(`a day that could be a date of birth is gated, in a date's field too: ${birth}`, () => {
      expect(personalKindOf("date", birth, today)).toBe("birthday");
      expect(personalKindOf(undefined, birth, today)).toBe("birthday");
    });
  }

  for (const plain of [
    "2027-01-15",
    "15/01/2027",
    "01-15-27",
    "2026-12-04",
    "2025-06-30",
    "2016-12-05",
    "15 January 2027",
  ]) {
    it(`a day ahead, or a recent one, into a date's field is a plain date: ${plain}`, () => {
      expect(personalKindOf("date", plain, today)).toBeUndefined();
    });
  }

  it("a recent day with its month in words is no detail anywhere, as before; in numbers outside a date's field it stays gated, as before", () => {
    expect(personalKindOf(undefined, "15 January 2027", today)).toBeUndefined();
    expect(personalKindOf("text", "2027-01-15", today)).toBe("birthday");
  });

  it("a two-digit year means this century up to ten years ahead, the last one before that", () => {
    expect(personalKindOf("date", "01-15-36", today)).toBeUndefined();
    expect(personalKindOf("date", "01-15-37", today)).toBe("birthday");
  });

  it("the field's own kind still decides first", () => {
    expect(personalKindOf("bday", "2027-01-15", today)).toBe("birthday");
    expect(personalKindOf("email", "2027-01-15", today)).toBe("email");
  });
});
