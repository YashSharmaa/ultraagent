import { defineAdapter, withProbe } from "@core/ports/common";
import type { SmsCodePort } from "@core/ports/sms-code";
import { createFakeSmsCode } from "./port";

/**
 * The tests' and lanes' code sender (SMS2): a file on this machine instead of a text message.
 * Development only, so production refuses it, and unavailable until `SMS_CODE_FAKE_OUTBOX` names
 * its folder, so a developer's own run never shows a code page it cannot deliver.
 */
export const fakeSmsCodeDefinition = withProbe(
  defineAdapter<"sms-code", SmsCodePort>({
    devOnly: true,
    requiredEnv: ["SMS_CODE_FAKE_OUTBOX"],
    create: createFakeSmsCode,
    handling: {
      adapterId: "fake-sms",
      port: "sms-code",
      vendor: {
        kind: "first-party",
        name: "This machine",
        legalEntity: "Operator",
        parentJurisdiction: "Cell",
      },
      processing: {
        geo: "CELL",
        scope: "country",
        enforcement: "endpoint-bound",
      },
      atRest: {
        geo: "CELL",
        scope: "country",
        enforcement: "endpoint-bound",
        note: "Each made-up number and its code, one line in a folder of the test's own, removed with it.",
      },
      metadata: {
        geo: "CELL",
        scope: "country",
        enforcement: "endpoint-bound",
      },
      tlsTermination: {
        geo: "CELL",
        scope: "country",
        enforcement: "endpoint-bound",
      },
      humanAccess: {
        geo: "CELL",
        scope: "country",
        enforcement: "endpoint-bound",
      },
      training: { usesContentByDefault: false, disabledBy: "not-applicable" },
      retention: {
        defaultContentDays: "until-deleted",
        zdr: { available: false, activeForUs: false, carveOuts: [] },
        metadataDays: "unknown",
      },
      dpa: { url: null, signed: false, transferMechanisms: [] },
      subProcessors: {
        listUrl: null,
        noticeDays: null,
        lastReviewed: "2026-11-26",
      },
      namedExceptions: [],
      // What it does for the one feature it serves, as every code sender must say: the gate
      // denies an adapter that says nothing about a feature it is asked for (SMS2).
      features: {
        smsSignUp: {
          note: "A made-up number and its six digits, one line in the test's own folder; nothing leaves this machine.",
        },
      },
      evidence: [],
      reviewBy: "2027-02-24",
    },
  }),
  {
    kind: "none",
    why: "Its one setting names a folder on this machine, not a key any vendor could refuse.",
  }
);
