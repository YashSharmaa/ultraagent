/**
 * Twilio Verify, from its Verification resource and customization pages (read 2026-11-26). A
 * verification is created by a form POST to `/v2/Services/{VA…}/Verifications` with `To`,
 * `Channel=sms` and our own six digits in `CustomCode`, which Verify sends in its own one-time-code
 * template; that needs the service's "Enable Custom Verification Code" switch, without which Verify
 * answers 60204 and nothing is sent. No `Locale`: Verify reads the text's language from the
 * number's country, and the number and the code are all it is told (SMS3). Verify keeps one pending
 * verification per number for 10 minutes, and its page says to "mark the verification as canceled
 * to start a new verification session with a different code before the previous code expires",
 * which a custom code needs: so a code that replaces one sent before cancels that one first, by its
 * own address, and should Verify still answer with the one it was told to let go, the new code is
 * refused rather than the old digits texted (SMS11). Once the code is typed back right, Verify asks
 * for feedback: a POST of `Status=approved` to the verification's own address. Basic auth with the
 * account SID and auth token.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { isSixDigitCode } from "@core/ports/sms-code";
import type { SmsCodePort, SmsCodeSent } from "@core/ports/sms-code";

const host = "verify.twilio.com";

const verificationSchema = z.looseObject({ sid: z.string() });
const errorSchema = z.looseObject({ code: z.number().optional() });

/** Verify's error codes that mean this number will not be texted, whatever we do. */
const numberRefusals: ReadonlySet<number> = new Set([
  // Invalid parameter `To`.
  60_200,
  // SMS is not supported by landline phone number.
  60_205,
  // The delivery was blocked by Verify's own fraud guard for this number's prefix.
  60_410,
]);

/** The service does not take a code of ours: the founders' one switch on the Verify service. */
const setupRefusals: ReadonlySet<number> = new Set([60_204]);

/** A verification's own SID, which is all its address may carry. */
const verificationSid = /^VE[0-9a-f]{32}$/u;

function config(deps: AdapterDeps) {
  const sid = deps.env.TWILIO_ACCOUNT_SID?.trim();
  const token = deps.env.TWILIO_AUTH_TOKEN?.trim();
  const service = deps.env.TWILIO_VERIFY_SERVICE_SID?.trim();
  if (!sid || !token || !service) {
    throw new PortError(
      "sms_code.missing_key",
      "TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_VERIFY_SERVICE_SID are needed.",
      { retryable: false }
    );
  }
  return { sid, token, service };
}

async function post(
  deps: AdapterDeps,
  ctl: Ctl,
  path: string,
  form: URLSearchParams
) {
  const { sid, token, service } = config(deps);
  return deps.fetch(
    `https://${host}/v2/Services/${encodeURIComponent(service)}${path}`,
    {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(15_000)]),
    }
  );
}

async function refusalOf(response: Response): Promise<SmsCodeSent> {
  const body = errorSchema.safeParse(await response.json().catch(() => ({})));
  const code = body.success ? body.data.code : undefined;
  if (code !== undefined && setupRefusals.has(code)) {
    return { kind: "refused", reason: "setup" };
  }
  if (code !== undefined && numberRefusals.has(code)) {
    return { kind: "refused", reason: "number" };
  }
  return { kind: "refused", reason: "vendor" };
}

export function createTwilioVerify(deps: AdapterDeps): SmsCodePort {
  return {
    async sendCode(request, ctl) {
      if (!/^\+[1-9]\d{7,14}$/u.test(request.to)) {
        return { kind: "refused", reason: "number" };
      }
      if (!isSixDigitCode(request.code)) {
        throw new PortError("sms_code.bad_code", "A code is six digits.");
      }
      const replaces =
        request.replaces !== undefined && verificationSid.test(request.replaces)
          ? request.replaces
          : undefined;
      // The code sent before goes first, best effort: whatever Verify answers, the check below
      // keeps its digits from being what this number is texted.
      if (replaces !== undefined) {
        const canceled = await post(
          deps,
          ctl,
          `/Verifications/${replaces}`,
          new URLSearchParams({ Status: "canceled" })
        ).catch((cause: unknown) => {
          if (ctl.signal.aborted) throw cause;
          return undefined;
        });
        await canceled?.body?.cancel();
      }
      const response = await post(
        deps,
        ctl,
        "/Verifications",
        new URLSearchParams({
          To: request.to,
          Channel: "sms",
          CustomCode: request.code,
        })
      );
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel();
        throw new PortError("sms_code.key_refused", "Twilio refused the key.");
      }
      if (response.status === 429 || response.status >= 500) {
        await response.body?.cancel();
        throw new PortError(
          "sms_code.status",
          `Twilio answered ${String(response.status)}.`,
          { retryable: true }
        );
      }
      if (!response.ok) return refusalOf(response);
      const body = verificationSchema.safeParse(await response.json());
      const reference =
        body.success && verificationSid.test(body.data.sid)
          ? body.data.sid
          : undefined;
      // The one it was told to let go, still pending: its text carries the old digits.
      if (replaces !== undefined && reference === replaces) {
        return { kind: "refused", reason: "vendor" };
      }
      return { kind: "sent", reference };
    },
    async codeConfirmed(request, ctl) {
      const reference = request.reference;
      if (reference === undefined || !verificationSid.test(reference)) return;
      const response = await post(
        deps,
        ctl,
        `/Verifications/${reference}`,
        new URLSearchParams({ Status: "approved" })
      );
      await response.body?.cancel();
    },
  };
}
