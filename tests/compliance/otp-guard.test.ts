/**
 * One-time codes and PINs kept out of chat where a market says so (India). Made-up codes and
 * messages, worded as banks and sites word them. Decision LB8.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import {
  codesKeptOutOfChat,
  guardCodeText,
  holdsCode,
} from "@core/safety/otp-guard";

describe("the one-time code guard", () => {
  it.each([
    "my otp is 482913",
    "OTP: 4829",
    "482913 is your OTP for a transaction of Rs 5,000 at Example Store. Do not share it.",
    "Your verification code is 771204",
    "upi pin 1234",
    "here's the one-time password - 90817263",
    "otp aaya hai 552910",
    "ओटीपी 552910 है",
    "atm pin 8812",
  ])("refuses %s in India, and tells them why", (text) => {
    expect(holdsCode(text)).toBe(true);
    const guarded = guardCodeText(text, controlPlane, "in");
    expect(guarded).toMatchObject({
      outcome: "refuse",
      storedBody: "[Message deleted: it held a one-time code or PIN.]",
    });
    expect(guarded.outcome === "refuse" ? guarded.reply : "").toContain(
      "I deleted that"
    );
  });

  it.each([
    "call me at 4 pm",
    "my flight is AI 302 on 12 march",
    "the pin code for my area is 560001",
    "the order number is 48291345",
    "book a table for 2 at 8",
    "is 2027 a leap year",
  ])("leaves %s alone", (text) => {
    expect(guardCodeText(text, controlPlane, "in").outcome).toBe("pass");
  });

  it("only runs where a market keeps codes out of chat", () => {
    expect(codesKeptOutOfChat(controlPlane, "in")).toBe(true);
    expect(codesKeptOutOfChat(controlPlane, "us")).toBe(false);
    expect(codesKeptOutOfChat(controlPlane, "au")).toBe(false);
    expect(guardCodeText("my otp is 482913", controlPlane, "us").outcome).toBe(
      "pass"
    );
  });
});
