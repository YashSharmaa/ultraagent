/**
 * What the app result's own checks allocate on a numeric answer (RLY3, RLY7; the cold check of
 * 2026-12-04): a sheet's values of 20,000 rows, about 2.7 MB on the wire, where a failed
 * `z.string()` parse on every number and container allocated 525 MB in `carriesStagedFile` alone.
 * Each check still finds what it found: a staged key or a link to the service's storage anywhere,
 * and the first 50 telltales.
 */
import { describe, expect, it } from "vitest";
import type { JsonValue } from "@core/control-plane/types";
import { isJsonValue } from "@core/ports/json-walk";
import { allocatedAcross } from "@tests/helpers/headers-listing";
import { carriesStagedFile } from "./port";
import { telltalesOf } from "./proof";

function numericAnswer(extra?: JsonValue): JsonValue {
  const value: unknown = JSON.parse(
    JSON.stringify({
      values: Array.from({ length: 20_000 }, (_, row) => [
        ...Array.from(
          { length: 10 },
          (_cell, column) => row * 10 + column + 0.5
        ),
        row % 2 === 0,
        null,
      ]),
      extra: extra ?? null,
    })
  );
  if (!isJsonValue(value)) throw new Error("not JSON");
  return value;
}

describe("an app result of numbers", () => {
  it("is checked for a staged file under 64 MB allocated, and the check still finds one", async () => {
    const value = numericAnswer();
    let carries = true;
    const allocated = await allocatedAcross(() => {
      carries = carriesStagedFile(value);
    });
    expect(carries).toBe(false);
    expect(allocated).toBeLessThan(64 * 1024 * 1024);
    expect(
      carriesStagedFile(numericAnswer({ at: "https://files.composio.dev/x" }))
    ).toBe(true);
    expect(carriesStagedFile(numericAnswer([{ S3Key: 1 }]))).toBe(true);
  });

  it("gives its telltales under 64 MB allocated, the text leaves alone", async () => {
    const value = numericAnswer(["abcd", "ab", 12_345, "efgh"]);
    let found: string[] = [];
    const allocated = await allocatedAcross(() => {
      found = telltalesOf(value);
    });
    expect(found).toEqual(["abcd", "efgh"]);
    expect(allocated).toBeLessThan(64 * 1024 * 1024);
  });
});
