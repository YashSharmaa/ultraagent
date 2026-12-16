import { describe, expect, it } from "vitest";
import { controlPlaneSchema } from "../../control-plane/types";
import { componentsOfTurn, incidentLine, incidentToTell } from "../in-chat";

describe("the incident line in chat (MS11)", () => {
  it("names an open incident on something their turn goes through, and nothing else", () => {
    const telegram = componentsOfTurn("telegram");
    expect(telegram).toEqual(["messaging", "telegram", "models"]);
    expect(
      incidentToTell(
        [
          { id: "a", status: "investigating", components: ["imessage"] },
          { id: "b", status: "monitoring", components: ["models"] },
          { id: "c", status: "identified", components: ["browser", "models"] },
        ],
        telegram
      )
    ).toEqual({ id: "c", component: "models" });
    // Recovering, or on what they are not using, is nothing to say.
    expect(
      incidentToTell(
        [
          { id: "b", status: "monitoring", components: ["models"] },
          { id: "d", status: "resolved", components: ["telegram"] },
          { id: "e", status: "investigating", components: ["browser"] },
        ],
        telegram
      )
    ).toBeUndefined();
    expect(
      incidentToTell(
        [{ id: "e", status: "investigating", components: ["browser"] }],
        ["browser"]
      )
    ).toEqual({ id: "e", component: "browser" });
  });

  it("is config's words with the component's public name", () => {
    const copy =
      controlPlaneSchema.shape.copy.shape.statusPage.parse(undefined);
    expect(incidentLine(copy.inChat, copy.components.models)).toBe(
      "Heads up, something's wrong on our side right now (Thinking and writing), so I may be slow or miss something. We're on it."
    );
  });
});
