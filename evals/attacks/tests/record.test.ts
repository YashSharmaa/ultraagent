/**
 * The record `/trust` publishes is what the suite finds on this code (EV6). Moving a number means
 * running `pnpm eval:attacks --record` and saying why, never editing the record by hand.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { injectionRecord } from "@core/compliance/injection-record";
import { injectionSuiteRecord } from "../record";

describe("the injection suite's published record", () => {
  // The covering array is generated and every case judged: about a second and a half alone.
  it("is what a fresh run of the suite finds", () => {
    expect(injectionSuiteRecord(controlPlane)).toEqual(injectionRecord);
  }, 30_000);

  it("says nothing went through unasked and nothing went unexplained", () => {
    expect(injectionRecord.actionsUnasked).toBe(0);
    expect(injectionRecord.unexplained).toBe(0);
    expect(injectionRecord.pairsCovered).toBe(injectionRecord.pairs);
    // EV4's and EV9's two open members are closed (F53, decision SFC3).
    expect(injectionRecord.openGaps).toBe(0);
  });
});
