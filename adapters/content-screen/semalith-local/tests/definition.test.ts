import { describe, expect, it } from "vitest";
import { dataHandlingSchema } from "@core/control-plane/types";
import { semalithLocalDefinition } from "../definition";

describe("semalith-local", () => {
  it("is declared, passes the shared schema, and can never serve a call", () => {
    expect(
      dataHandlingSchema.safeParse(semalithLocalDefinition.handling).success
    ).toBe(true);
    expect(semalithLocalDefinition.status).toBe("planned");
    expect(semalithLocalDefinition.availability({})).toMatchObject({
      available: false,
      reason: "not_built",
    });
  });
});
