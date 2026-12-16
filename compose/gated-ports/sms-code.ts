import type { SmsCodePort } from "@core/ports/sms-code";
import type { PortGate } from "../gate";

/**
 * The sign-up page's code by text message (SMS2). Sent only where the typed number's market has
 * `smsSignUp` on, by the first adapter that market may use and its data policy; with no key set
 * nothing answers, and the page falls back to the chat's own proof (SMS4).
 */
export function gatedSmsCodePort(gate: PortGate): SmsCodePort {
  return {
    sendCode: (request, ctl) =>
      gate.call(
        "sms-code",
        { features: ["smsSignUp"] },
        ctl,
        (port, _adapter, watched) => port.sendCode(request, watched)
      ),
    codeConfirmed: (request, ctl) =>
      gate.call(
        "sms-code",
        { features: ["smsSignUp"] },
        ctl,
        async (port, _adapter, watched) => {
          await port.codeConfirmed?.(request, watched);
        }
      ),
  };
}
