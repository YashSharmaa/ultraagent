/**
 * A failure's tag for a log line and `ops.failure` (R19): only what our own code or the platform
 * names. An exception class or a code a person's own code made up reads as a code, so a shape
 * check lets it through; the closed list says `unexpected` instead. Made-up errors only.
 */
import { describe, expect, it } from "vitest";
import { PortError } from "../../ports/common";
import { failureTagOf } from "../sanitize";

const coded = (code: string | number) =>
  Object.assign(new Error("words that never print"), { code });

describe("a failure's tag", () => {
  it("is our own port error's code", () => {
    expect(failureTagOf(new PortError("telegram.server", "words"))).toBe(
      "telegram.server"
    );
  });

  it("is what the platform names: a SQLSTATE, a system code, a built-in error", () => {
    expect(failureTagOf(coded("22001"))).toBe("22001");
    expect(failureTagOf(coded("40P01"))).toBe("40P01");
    expect(failureTagOf(coded("ECONNRESET"))).toBe("ECONNRESET");
    expect(failureTagOf(coded("UND_ERR_SOCKET"))).toBe("UND_ERR_SOCKET");
    expect(failureTagOf(coded("ERR_STREAM_PREMATURE_CLOSE"))).toBe(
      "ERR_STREAM_PREMATURE_CLOSE"
    );
    expect(failureTagOf(new TypeError("words"))).toBe("TypeError");
    expect(failureTagOf(new DOMException("timed out", "TimeoutError"))).toBe(
      "TimeoutError"
    );
  });

  it("never names a person's own exception class or code, however much it reads as one", () => {
    class PlantedClinicError extends Error {
      override name = "PlantedClinicError";
    }
    expect(failureTagOf(new PlantedClinicError("boom"))).toBe("unexpected");
    // A code off the list leaves the platform's own name for the error, and nothing of the code.
    expect(failureTagOf(coded("planted.person"))).toBe("Error");
    expect(failureTagOf(coded("plantedoneword"))).toBe("Error");
    expect(failureTagOf(new PortError("planted sentence", "words"))).toBe(
      "unexpected"
    );
    expect(failureTagOf("a thrown string")).toBe("unexpected");
  });
});
