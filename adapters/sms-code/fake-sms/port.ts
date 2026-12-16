/**
 * A code sender that sends nothing: each code it is handed goes on one line of `sent.jsonl` in the
 * folder `SMS_CODE_FAKE_OUTBOX` names, for a test or a lane to read back as a phone would (SMS2).
 * Off production, and off wherever that folder is not named. A number ending in `0000` is refused
 * as a vendor refuses a landline, so a lane can walk the fallback. Each send answers a reference of
 * its own, and its line names the reference it was told to let go (SMS11), so a lane can see a new
 * code to a number replace the one before.
 */
import { randomUUID } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import { isSixDigitCode } from "@core/ports/sms-code";
import type { SmsCodePort } from "@core/ports/sms-code";

export function createFakeSmsCode(deps: AdapterDeps): SmsCodePort {
  const outbox = () => {
    const folder = deps.env.SMS_CODE_FAKE_OUTBOX?.trim();
    if (!folder) {
      throw new PortError(
        "sms_code.missing_key",
        "SMS_CODE_FAKE_OUTBOX names no folder."
      );
    }
    return resolve(folder);
  };
  return {
    async sendCode(request) {
      if (!isSixDigitCode(request.code)) {
        throw new PortError("sms_code.bad_code", "A code is six digits.");
      }
      if (request.to.endsWith("0000")) {
        return { kind: "refused", reason: "number" };
      }
      const folder = outbox();
      const reference = `fake-${randomUUID()}`;
      await mkdir(folder, { recursive: true });
      await appendFile(
        join(folder, "sent.jsonl"),
        `${JSON.stringify({
          to: request.to,
          code: request.code,
          at: deps.now(),
          reference,
          replaces: request.replaces,
        })}\n`
      );
      return { kind: "sent", reference };
    },
  };
}
