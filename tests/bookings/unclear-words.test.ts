/**
 * When a booking, an appointment, a ticket or a travel booking may or may not have gone through,
 * nothing reads it back on its own yet (the read-back job is a later round), so no tool tells the
 * model to say "I'm checking" (cold audit 78, and its siblings; 243 for travel).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const tools = [
  "agent/tools/reservations.ts",
  "agent/tools/appointments.ts",
  "agent/tools/tickets.ts",
  "agent/tools/booking.ts",
  "agent/tools/travel_desk.ts",
];

describe("an unclear outcome's words", () => {
  it.each(tools)("%s promises no check that nothing runs", (path) => {
    expect(readFileSync(path, "utf8")).not.toMatch(/I'm checking/u);
  });
});
