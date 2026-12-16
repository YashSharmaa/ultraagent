import { seeOther } from "@app/_lib/public-form";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import { getInstallationSecrets } from "@db/services/installation-secrets";
import { leaveStatusEmails } from "@db/services/status";

/**
 * The leave button, and a mail client's one-click leave (RFC 8058), which posts from no page of
 * ours: the token is what says it is theirs, and leaving can only take someone off. Whether they
 * were on the list, the answer is the same; a token that is not ours says it has run out.
 */
export async function POST(
  _request: Request,
  { params }: RouteContext<"/status/leave/[token]/open">
) {
  const { token } = await params;
  try {
    const { secretEncryptionKey, previousSecretEncryptionKey } =
      await getInstallationSecrets();
    // A link that is not ours takes nobody off, so it never says "Done" (cold audit 257); one
    // mailed before a key rotation still does while the previous key is set (152's sibling).
    const ours = await leaveStatusEmails(db, token, [
      secretEncryptionKey,
      previousSecretEncryptionKey,
    ]);
    if (!ours) return seeOther("/status?result=gone");
    return seeOther("/status?result=left");
  } catch (cause) {
    console.error(`[status] could not leave: ${errorTagOf(cause)}`);
    return seeOther("/status?result=busy");
  }
}
